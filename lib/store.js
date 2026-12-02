/**
 * 存储适配器：
 *  - local: 本地磁盘（默认，0 成本）
 *  - eos:   移动云对象存储，S3 兼容 + SigV4
 *
 * 注意：EOS 的 AK/SK 与移动云账号 AK/SK 不是同一套，
 * 需要在控制台 EOS -> AccessKey 管理 创建。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

/* ---------------- local ---------------- */

class LocalStore {
  constructor(baseDir) {
    this.base = path.join(baseDir, 'objects');
    ensureDir(this.base);
  }
  file(key) {
    const safe = key.split('/').map((s) => encodeURIComponent(s)).join(path.sep);
    return path.join(this.base, safe);
  }
  async put(key, body) {
    const f = this.file(key);
    ensureDir(path.dirname(f));
    const tmp = `${f}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, f);
  }
  async get(key) {
    return fs.readFileSync(this.file(key), 'utf8');
  }
  async delete(key) {
    try {
      fs.unlinkSync(this.file(key));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  async list(prefix) {
    const out = [];
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) walk(full);
        else {
          const rel = path.relative(this.base, full);
          const key = rel.split(path.sep).map(decodeURIComponent).join('/');
          if (key.startsWith(prefix)) out.push(key);
        }
      }
    };
    walk(this.base);
    return out.sort();
  }
  async headBucket() {
    return true;
  }
}

/* ---------------- EOS (S3 SigV4) ---------------- */

function rfc3986(s) {
  return encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%7E/g, '~');
}

function canonicalUri(pathname) {
  return pathname
    .split('/')
    .map((seg) => rfc3986(seg))
    .join('/');
}

function canonicalQuery(query) {
  return Object.keys(query)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(String(query[k]))}`)
    .join('&');
}

function sha256hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

class EosStore {
  constructor(cfg) {
    this.cfg = cfg;
    if (!cfg.ak || !cfg.sk || !cfg.bucket) {
      throw new Error('STORE=eos 需要配置 EOS_AK / EOS_SK / EOS_BUCKET');
    }
    this.host = new URL(cfg.endpoint).host;
  }

  sign(method, pathname, query, payload) {
    const { ak, sk, region } = this.cfg;
    const now = new Date();
    const amzDate = now
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256hex(payload || '');

    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalHeaders =
      `host:${this.host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;

    const cQuery = canonicalQuery(query);
    const cUri = canonicalUri(pathname);

    const canonicalRequest = [
      method,
      cUri,
      cQuery,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256hex(canonicalRequest),
    ].join('\n');

    let k = hmac(`AWS4${sk}`, dateStamp);
    k = hmac(k, region);
    k = hmac(k, 's3');
    k = hmac(k, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', k)
      .update(stringToSign)
      .digest('hex');

    return {
      headers: {
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        Authorization:
          `AWS4-HMAC-SHA256 Credential=${ak}/${scope}, ` +
          `SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      path: cUri,
      query: cQuery,
    };
  }

  async request(method, key = '', { query = {}, body = '', extraHeaders = {} } = {}) {
    const basePath = `/${this.cfg.bucket}${key ? '/' + key : ''}`;
    const { headers, path: cUri, query: cQuery } = this.sign(
      method,
      basePath,
      query,
      body
    );
    const url =
      this.cfg.endpoint.replace(/\/$/, '') + cUri + (cQuery ? '?' + cQuery : '');
    const res = await fetch(url, {
      method,
      headers: { ...headers, ...extraHeaders },
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
    });
    const text = await res.text();
    if (res.status >= 300) {
      throw new Error(`EOS ${method} ${key} -> ${res.status}: ${text.slice(0, 300)}`);
    }
    return { status: res.status, text, headers: res.headers };
  }

  async put(key, body) {
    await this.request('PUT', key, {
      body,
      extraHeaders: { 'Content-Type': 'application/json' },
    });
  }
  async get(key) {
    const r = await this.request('GET', key);
    return r.text;
  }
  async delete(key) {
    try {
      await this.request('DELETE', key);
    } catch (e) {
      if (!/-> 404/.test(e.message)) throw e;
    }
  }
  async list(prefix) {
    const keys = [];
    let token = '';
    do {
      const query = { 'list-type': '2', prefix };
      if (token) query['continuation-token'] = token;
      const r = await this.request('GET', '', { query });
      const xml = r.text;
      for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
        keys.push(
          m[1]
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
        );
      }
      const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
      token = next ? next[1] : '';
    } while (token);
    return keys.sort();
  }
  async headBucket() {
    await this.request('HEAD');
    return true;
  }
  async createBucket() {
    await this.request('PUT');
  }
  async listBuckets() {
    const { headers, path: cUri, query: cQuery } = this.sign('GET', '/', {}, '');
    const url =
      this.cfg.endpoint.replace(/\/$/, '') + cUri + (cQuery ? '?' + cQuery : '');
    const res = await fetch(url, { headers });
    const text = await res.text();
    if (res.status >= 300) {
      throw new Error(`EOS ListBuckets -> ${res.status}: ${text.slice(0, 300)}`);
    }
    return [...text.matchAll(/<Name>([\s\S]*?)<\/Name>/g)].map((m) => m[1]);
  }
}

/* ---------------- MySQL ---------------- */

class MysqlStore {
  constructor(cfg) {
    this.cfg = cfg;
    this.pool = null;
  }
  async getPool() {
    if (this.pool) return this.pool;
    let mysql;
    try {
      mysql = require('mysql2/promise');
    } catch {
      throw new Error('STORE=mysql 需要先执行 npm install mysql2');
    }
    const base = {
      waitForConnections: true,
      connectionLimit: 5,
      charset: 'utf8mb4',
      ...(this.cfg.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
      ...(this.cfg.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
    };
    this.pool = this.cfg.url
      ? mysql.createPool({ uri: this.cfg.url, ...base })
      : mysql.createPool({
          host: this.cfg.host,
          port: this.cfg.port,
          user: this.cfg.user,
          password: this.cfg.password,
          database: this.cfg.database,
          ...base,
        });
    return this.pool;
  }
  async put(key, body) {
    const pool = await this.getPool();
    await pool.execute(
      'INSERT INTO memory_objects (k, body) VALUES (?, ?) ' +
        'ON DUPLICATE KEY UPDATE body = VALUES(body)',
      [key, body]
    );
  }
  async get(key) {
    const pool = await this.getPool();
    const [rows] = await pool.execute(
      'SELECT body FROM memory_objects WHERE k = ? LIMIT 1',
      [key]
    );
    if (!rows.length) {
      const e = new Error(`object not found: ${key}`);
      e.code = 'ENOENT';
      throw e;
    }
    return rows[0].body;
  }
  async delete(key) {
    const pool = await this.getPool();
    await pool.execute('DELETE FROM memory_objects WHERE k = ?', [key]);
  }
  async list(prefix) {
    const pool = await this.getPool();
    const escaped = prefix.replace(/[\\%_]/g, (c) => '\\' + c);
    const [rows] = await pool.execute(
      'SELECT k FROM memory_objects WHERE k LIKE ? ORDER BY k',
      [`${escaped}%`]
    );
    return rows.map((r) => r.k);
  }
  async headBucket() {
    const pool = await this.getPool();
    await pool.query('SELECT 1');
    return true;
  }
  async close() {
    if (this.pool) await this.pool.end();
  }
}

function createStore() {
  if (config.store === 'eos') return new EosStore(config.eos);
  if (config.store === 'mysql') return new MysqlStore(config.mysql);
  return new LocalStore(config.dataDir);
}

module.exports = { createStore, LocalStore, EosStore, MysqlStore };