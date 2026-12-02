/**
 * 初始化：生成本地主密钥、会话密钥、Agent 注册表。
 * 运行：node scripts/init.js
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const agentsFile = path.join(config.dataDir, 'agents.json');
if (!fs.existsSync(agentsFile)) {
  const agents = {
    'agent-a': {
      id: 'agent-a',
      name: 'Agent A',
      scopes: ['memory:rw'],
      spaces: ['private:agent-a', 'shared:demo'],
    },
    'agent-b': {
      id: 'agent-b',
      name: 'Agent B',
      scopes: ['memory:rw'],
      spaces: ['private:agent-b', 'shared:demo'],
    },
  };
  fs.writeFileSync(agentsFile, JSON.stringify(agents, null, 2));
}

console.log('data dir :', config.dataDir);
console.log('store    :', config.store);
console.log('auth     :', config.authMode);
console.log('agents   :', agentsFile);
console.log('master   :', path.join(config.dataDir, 'master.key'), '(0600, 不要提交)');
console.log('OK');