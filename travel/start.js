const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fork, spawnSync } = require('node:child_process');
const { createDevice } = require('./device');
const { createVault } = require('./vault');
const { token, listen } = require('./http');

async function main() {
  if (process.platform !== 'darwin') throw Error('出行 Vault 使用 macOS 钥匙串，请在 Mac 上启动');
  const directory = path.resolve(process.env.TRAVEL_DEVICE_DIR || path.join(os.homedir(), 'Library/Application Support/Shared Agent Memory/device'));
  const entry = path.join(directory, 'open.html');
  let cloud, vault, gateway;
  const owner = token();
  const device = createDevice(() => vault, owner);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, 'writer.lock');
  const claim = spawnSync('/usr/bin/shlock', ['-f', lock, '-p', String(process.pid)]);
  if (claim.status !== 0) throw Error('此设备目录已有保险库打开，或目录无法加锁');
  // BSD shlock also recognizes an abandoned PID file after an unclean exit.
  process.once('exit', () => fs.rmSync(lock, { force: true }));
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    fs.rmSync(entry, { force: true });
    gateway?.close();
    gateway?.closeAllConnections();
    device.close();
    device.closeAllConnections();
    if (cloud && cloud.connected) cloud.disconnect();
  }
  try {
    const url = await listen(device);
    let cloudURL = process.env.TRAVEL_CLOUD_URL;
    let syncToken = process.env.TRAVEL_SYNC_TOKEN;
    if (cloudURL) {
      if (!/^[A-Za-z0-9_-]{43,128}$/.test(syncToken || '')) throw Error('远程模式需要配对的 TRAVEL_SYNC_TOKEN');
    } else {
      const cloudDir = path.resolve(process.env.TRAVEL_CLOUD_DIR || 'data/travel-cloud');
      fs.mkdirSync(cloudDir, { recursive: true, mode: 0o700 });
      const local = fs.realpathSync(directory), remote = fs.realpathSync(cloudDir);
      if (local === remote || local.startsWith(remote + path.sep) || remote.startsWith(local + path.sep)) {
        throw Error('设备目录与密文目录必须彼此独立');
      }
      syncToken = token();
      cloud = fork(path.join(__dirname, 'cloud.js'), [], { env: {
        TRAVEL_SYNC_TOKEN: syncToken, TRAVEL_CLOUD_PORT: '0',
        TRAVEL_CLOUD_DIR: cloudDir,
      }, execArgv: [] });
      cloudURL = await new Promise((resolve, reject) => {
        cloud.once('message', message => resolve(message.url));
        cloud.once('error', reject);
        cloud.once('exit', () => reject(Error('本机密文服务已退出')));
      });
    }
    const cloudAgentToken = process.env.TRAVEL_AGENT_TOKEN;
    if (cloudAgentToken && cloudAgentToken === syncToken) throw Error('助手和密文服务需要分别配对');
    vault = createVault({ directory, cloudURL, syncToken, cloudAgentToken });
    if (vault.cloudAgent) {
      gateway = vault.cloudAgent.gateway();
      const address = await listen(gateway, Number(process.env.TRAVEL_AGENT_PORT ?? 8793));
      console.log('云端助手专用任务入口 ' + address);
    }
    const target = url + '/#' + owner;
    const html = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>打开本机记忆权限</title><a href="' + target + '">打开我的记忆权限</a><script>location.replace(' + JSON.stringify(target) + ')</script>';
    fs.writeFileSync(entry, html, { mode: 0o600 });
    console.log('本机保险库已就绪。使用浏览器打开以下私有入口文件：\n' + entry);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (error) {
    stop();
    throw error;
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
