const fs = require('node:fs');
const path = require('node:path');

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

module.exports = { LocalStore };
