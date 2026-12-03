const fs = require('fs');
const path = require('path');

let cached = null;

/** 读取并缓存 owner 控制台 HTML */
module.exports = function mkConsoleHtml() {
  if (cached == null) {
    cached = fs.readFileSync(path.join(__dirname, 'mk-console.html'), 'utf8');
  }
  return cached;
};