const fs = require('node:fs');
const path = require('node:path');

const files = new Map(Object.entries({
  'index.html': 'text/html; charset=utf-8',
  'open.html': 'text/html; charset=utf-8',
  'open.js': 'text/javascript; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json',
  'sw.js': 'text/javascript; charset=utf-8',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
}));

function serveApp(route, res) {
  if (route === '/memorykit') {
    res.writeHead(308, { Location: '/memorykit/' });
    res.end();
    return true;
  }
  if (!route.startsWith('/memorykit/')) return false;
  const file = route.slice('/memorykit/'.length) || 'index.html';
  if (!files.has(file)) return false;
  const body = fs.readFileSync(path.join(__dirname, '../app/memorykit', file));
  res.writeHead(200, {
    'Content-Type': files.get(file),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(body);
  return true;
}
module.exports = { serveApp };
