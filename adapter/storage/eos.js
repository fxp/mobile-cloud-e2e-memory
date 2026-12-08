'use strict';
const { signV4 } = require('./eos-signing');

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
    const cQuery = canonicalQuery(query);
    const cUri = canonicalUri(pathname);
    return {
      headers: signV4({ method, host: this.host, path: cUri, query: cQuery, region, payload: payload || '', ak, sk }),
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

module.exports = { EosStore };
