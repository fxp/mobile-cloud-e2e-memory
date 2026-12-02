const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createDelegation } = require('../travel/delegation');
const { createVault } = require('../travel/vault');
const { createCloud } = require('../travel/cloud');
const { createDevice } = require('../travel/device');
const { propose } = require('../travel/remote-agent');
const { token, listen } = require('../travel/http');

async function until(fn) {
  for (let i = 0; i < 200; i++) { if (await fn()) return; await delay(10); }
  assert.fail('没有收到预期的设备状态');
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
async function api(url, key, body) {
  const reply = await fetch(url, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, data: await reply.json() };
}
async function serve(t, server) {
  const url = await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return url;
}
test('云端 C 仅可委托本机使用出行偏好', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'travel-cloud-c-'));
  t.after(() => fs.rmSync(base, {recursive:true,force:true}));
  const c = token(), sync = token(), owner = token(), root = crypto.randomBytes(32);
  const deviceLog = [], relayLog = [];
  const cloudURL = await serve(t, createCloud(path.join(base,'relay'), sync, x => relayLog.push(x)));
  const options = { directory: path.join(base,'device'), cloudURL, syncToken:sync, cloudAgentToken:c,
    getRoot:()=>root, audit:x=>deviceLog.push(x) };
  const vault = createVault(options), bridge = vault.cloudAgent;
  const device = await serve(t, createDevice(()=>vault, owner));
  const url = await serve(t, bridge.gateway());
  const setGrant = enabled => api(device+'/control/cloud-agent', owner, { enabled, identity:bridge.status().identity });
  const submit = task => propose(task, {url,token:c});
  const note = 'QA-' + crypto.randomUUID();
  vault.grant('A','write',true);
  const A = vault.session('A');
  await vault.remember(A,'travel.preference',{mode:'air',note});
  await t.test('配对与授权独立；默认拒绝，B 的授权不影响 C', async () => {
    vault.grant('B','read',true);
    assert.equal(bridge.status().enabled,false);
    const r = await submit('去杭州');
    assert.deepEqual(Object.keys(r),['receipt']);
    await until(()=>deviceLog.some(x=>x.includes(r.receipt+' C select empty')));
    assert.equal(relayLog.filter(x=>x==='cloud GET 200').length,0);
    assert.equal(bridge.status().latest,null);
  });
  await t.test('授权 C 后在本机选中正确方案，C 只能看到回执', async () => {
    vault.grant('B','read',false);
    assert.equal((await setGrant(true)).status,200);
    const r = await submit('去杭州');
    await until(()=>bridge.status().latest?.ref===r.receipt);
    assert.equal(bridge.status().latest.outcome,'selected');
    assert.ok(bridge.status().latest.label.includes('航空'));
    assert.ok(!JSON.stringify([r,bridge.status().latest,deviceLog,relayLog]).includes(note));
    assert.equal(relayLog.filter(x=>x==='cloud GET 200').length,1);
    assert.equal((await api(device+'/control/cloud-agent',owner)).data.latest.ref,r.receipt);
  });
  await t.test('凭证、类别与远程路由隔离', async () => {
    assert.equal((await api(url+'/v2/tasks/travel',sync,{})).status,401);
    assert.equal((await api(url+'/control/grants',c,{})).status,404);
    assert.equal((await api(url+'/agent/recall',c,{type:'travel.preference'})).status,404);
    assert.equal((await api(url+'/v2/tasks/travel',c,{type:'other',candidates:[]})).status,400);
    assert.equal((await api(device+'/control/cloud-agent',c)).status,401);
    assert.equal((await api(cloudURL+'/v2/objects/'+'0'.repeat(32),c)).status,401);
    assert.equal((await api(device+'/control/cloud-agent',owner,{enabled:true,identity:'old'})).status,409);
  });
  await t.test('撤销清除本机结果，新旧任务均无额外密文读取；A 仍可更新', async () => {
    assert.equal((await setGrant(false)).status,200);
    assert.equal(bridge.status().latest,null);
    const before=relayLog.filter(x=>x==='cloud GET 200').length;
    for(const task of ['下一次任务','全新任务']) {
      const r=await submit(task);
      await until(()=>deviceLog.some(x=>x.includes(r.receipt+' C select empty')));
    }
    assert.equal(relayLog.filter(x=>x==='cloud GET 200').length,before);
    await vault.remember(A,'travel.preference',{mode:'car',note});
    await setGrant(true);
    const r=await submit('另一个城市');
    await until(()=>bridge.status().latest?.ref===r.receipt);
    assert.ok(bridge.status().latest.label.includes('自驾'));
  });
  await t.test('重启时同一身份保留授权，轮换凭证后需重新授权', async () => {
    assert.equal(createVault(options).cloudAgent.status().enabled,true);
    const rotated=createVault({...options,cloudAgentToken:token()}).cloudAgent.status();
    assert.equal(rotated.enabled,false);
    assert.notEqual(rotated.identity,bridge.status().identity);
    assert.equal(createVault(options).cloudAgent.status().enabled,false);
  });
});
test('在途撤销、重新授权与云存储失败都不会向 C 交付选择结果', async t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'travel-cloud-race-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const entered=deferred(),resume=deferred(),lines=[];
  let offline=false;
  const c=token();
  const access=createDelegation({directory,credential:c,audit:x=>lines.push(x),readCurrent:async()=>{
    if(offline)throw Error('relay offline');
    entered.resolve();await resume.promise;return {mode:'rail',note:'private'};
  }});
  const url=await serve(t,access.gateway());
  const id=access.status().identity;
  access.grant(true,id);
  const r=await propose('在途任务',{url,token:c});
  await entered.promise;
  access.grant(false,id);access.grant(true,id);resume.resolve();
  await until(()=>lines.some(x=>x.includes(r.receipt+' C select empty')));
  assert.equal(access.status().latest,null);
  offline=true;
  const failed=await propose('重试',{url,token:c});
  await until(()=>access.status().latest?.ref===failed.receipt);
  assert.equal(access.status().latest.outcome,'unavailable');
  assert.deepEqual(Object.keys(failed),['receipt']);
});
test('快速提交只保留最新待处理任务，结果按回执关联', async t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'travel-cloud-latest-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const entered=deferred(),resume=deferred();
  let reads=0;
  const c=token();
  const access=createDelegation({directory,credential:c,audit:()=>{},readCurrent:async()=>{
    reads++;
    if (reads===1) {entered.resolve();await resume.promise;}
    return {mode:'rail',note:''};
  }});
  const url=await serve(t,access.gateway());
  access.grant(true,access.status().identity);
  await propose('第一条',{url,token:c});await entered.promise;
  await propose('第二条',{url,token:c});
  const newest=await propose('第三条',{url,token:c});
  resume.resolve();
  await until(()=>access.status().latest?.ref===newest.receipt);
  assert.equal(reads,2);
  assert.match(access.status().latest.label,/第三条/);
});
