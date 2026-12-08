const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const { SelfService, digest } = require('../lib/self-service');
const { EnvelopeVault } = require('../lib/envelope-vault');
const envelope = require('../lib/cloud-envelope');

const type = 'mk.type.preference.travel';
const pair = { 'agent-a': randomBytes(32).toString('base64url'), 'agent-b': randomBytes(32).toString('base64url') };
const content = generateKeyPairSync('rsa', { modulusLength: 3072 });
const publicPem = content.publicKey.export({ type: 'spki', format: 'pem' });
const privatePem = content.privateKey.export({ type: 'pkcs8', format: 'pem' });
function device(label = 'Synthetic device') {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = keys.publicKey.export({ type: 'spki', format: 'der' });
  return { private: keys.privateKey, id: digest(der).slice(0,32), key: der.toString('base64url'), label };
}
function fixture(enabled = true) {
  let now = Date.now();
  const sql = new DatabaseSync(':memory:'), databases = [], tenants = new Map(), deliveries = [];
  const tenant = userId => {
    if (!tenants.has(userId)) {
      const db = new DatabaseSync(':memory:'); databases.push(db);
      tenants.set(userId, new EnvelopeVault({ userId, env: { PAIRING_HASHES: '{}' },
        db: { schema: q=>db.exec(q), rows: (q,...a)=>db.prepare(q).all(...a), run: (q,...a)=>db.prepare(q).run(...a).changes },
        transaction(fn) { db.exec('BEGIN');try {const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;} },
      }));
    }
    return tenants.get(userId);
  };
  const api = new SelfService({ db: sql, tenant, legacy: { fetch:()=>Response.json({code:'MK_LOGIN_REQUIRED'},{status:401}) },
    secret: randomBytes(32), pairingHashes: Object.fromEntries(Object.entries(pair).map(([k,v])=>[k,digest(v)])), now:()=>now,
    sendSms: enabled ? async input=>deliveries.push(input) : null });
  const request = (path, method='POST', body, token, d, extra={}) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const headers = { ...(body!==undefined&&{'Content-Type':'application/json'}), ...(token&&{Authorization:'Bearer '+token}), ...extra };
    if (d) {
      const nonce=randomBytes(16).toString('base64url');
      const message=['memorykit-device-v1',method,path,digest(Buffer.from(raw)),String(now),nonce,digest(token||'')].join('\n');
      Object.assign(headers,{'X-MK-Time':String(now),'X-MK-Nonce':nonce,'X-MK-Device':d.id,'X-MK-Proof':sign('sha256',Buffer.from(message),d.private).toString('base64url')});
    }
    return new Request('https://fixture.invalid'+path,{method,headers,...(!['GET','HEAD'].includes(method)&&{body:raw})});
  };
  const call=async(...args)=>{const response=await api.fetch(request(...args));return {...await response.json(),status:response.status};};
  const login=async(phone,d)=>{
    const {private:_private,...publicData}=d;
    const c=await call('/v1/phone/challenges','POST',{phone,device:publicData},null,d);
    assert.equal(c.status,200);
    const code=deliveries.at(-1).code;
    const r=await call('/v1/phone/verify','POST',{challenge:c.challenge,code},null,d);
    assert.equal(r.status,200);return r;
  };
  const enroll=async(owner,d,agent)=>{
    const install=randomBytes(16).toString('hex'),box=digest(randomBytes(32));
    const c=await call('/v1/enroll','POST',{agent_id:agent,install_id:install,box_digest:box,type,operations:[agent==='agent-a'?'write':'read']},owner.token,d);
    assert.equal(c.status,201);
    const args={agent_id:agent,pairing_key:pair[agent],claim:c.claim,install_id:install,box_digest:box};
    const e=await call('/v1/enroll/exchange','POST',args);assert.equal(e.status,200);
    const login=await call('/v1/auth/device-login','POST',{agent_id:agent,pairing_key:pair[agent],credential:e.credential});
    assert.equal(login.status,200);return {credential:e.credential,token:login.token,args};
  };
  return {sql,api,tenant,request,call,login,enroll,deliveries,advance:ms=>{now+=ms;},close(){sql.close();databases.forEach(db=>db.close());}};
}

test('phone OTP is random, single-use, device-bound and never persisted in plaintext', async t=>{
  const f=fixture();t.after(()=>f.close());const a=device();
  const {private:_private,...publicData}=a;
  const c=await f.call('/v1/phone/challenges','POST',{phone:'13800000001',device:publicData},null,a);
  assert.equal(c.status,200);assert.equal(c.code,undefined);assert.match(f.deliveries[0].code,/^\d{6}$/);
  const saved=JSON.stringify(f.sql.prepare('SELECT * FROM challenges').all());
  assert.equal(saved.includes('13800000001'),false);assert.equal(saved.includes('"code":'),false);
  const bad=await f.call('/v1/phone/verify','POST',{challenge:c.challenge,code:f.deliveries[0].code},null,device());
  assert.equal(bad.status,401);
  const req=f.request('/v1/phone/verify','POST',{challenge:c.challenge,code:f.deliveries[0].code},null,a);
  const cloned=req.clone();const ok=await f.api.fetch(req);assert.equal(ok.status,200);
  assert.equal((await f.api.fetch(cloned)).status,401);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM users').get().n,1);
});

test('OTP limits, expiry, missing SMS and unsigned requests fail closed',async t=>{
  const f=fixture();t.after(()=>f.close());const a=device();const {private:_private,...d}=a;
  assert.equal((await f.call('/v1/phone/challenges','POST',{phone:'13800000001',device:d})).status,401);
  const c=await f.call('/v1/phone/challenges','POST',{phone:'13800000001',device:d},null,a);
  assert.equal((await f.call('/v1/phone/challenges','POST',{phone:'13800000001',device:d},null,a)).status,429);
  const wrong=f.deliveries[0].code==='000000'?'000001':'000000';
  for(let i=0;i<5;i++) assert.equal((await f.call('/v1/phone/verify','POST',{challenge:c.challenge,code:wrong},null,a)).status,401);
  assert.equal((await f.call('/v1/phone/verify','POST',{challenge:c.challenge,code:f.deliveries[0].code},null,a)).status,401);
  f.advance(61000);
  const c2=await f.call('/v1/phone/challenges','POST',{phone:'13800000001',device:d},null,a);
  f.advance(301000);
  assert.equal((await f.call('/v1/phone/verify','POST',{challenge:c2.challenge,code:f.deliveries[1].code},null,a)).status,401);
  const off=fixture(false);t.after(()=>off.close());
  assert.equal((await off.call('/v1/phone/challenges','POST',{phone:'13800000001',device:d},null,a)).code,'MK_SMS_NOT_CONFIGURED');
});

test('two self-registered users have isolated memories, grants, requests and devices',async t=>{
  const f=fixture();t.after(()=>f.close());const d1=device('First'),d2=device('Second');
  const u1=await f.login('13800000001',d1),u2=await f.login('13800000002',d2);
  assert.notEqual(u1.userId,u2.userId);
  const a1=await f.enroll(u1,d1,'agent-a'),b1=await f.enroll(u1,d1,'agent-b'),b2=await f.enroll(u2,d2,'agent-b');
  const record=envelope.seal(type,'合成出行偏好：十一点后出发',publicPem,{provenance:{sourceKind:'user_statement',sourceRef:'synthetic:trip'}},u1.userId);
  assert.equal((await f.call('/v1/mk/memories','POST',record,a1.token)).status,201);
  const read=await f.call('/v1/mk/memories/'+record.id,'GET',undefined,b1.token);
  assert.equal(envelope.open(read,type,record.id,privatePem,u1.userId),'合成出行偏好：十一点后出发');
  assert.equal(envelope.openRecord(read,type,record.id,privatePem,u1.userId).annotations.provenance.sourceRef,'synthetic:trip');
  assert.throws(()=>envelope.open(read,type,record.id,privatePem,u2.userId),'Ciphertext cannot be transplanted to another user context');
  assert.equal((await f.call('/v1/mk/memories/'+record.id,'GET',undefined,b2.token)).status,404);
  assert.equal((await f.call('/v1/mk/memories','GET',undefined,b2.token)).items.length,0);
  assert.equal((await f.call('/v1/mk/memories','GET',undefined,u1.token,d1)).status,403);
  const pending=await f.call('/v1/mk/requests','POST',{type,operations:['read'],purpose:'Synthetic request'},b1.token);
  assert.equal((await f.call('/v1/mk/requests/'+pending.id,'GET',undefined,u2.token,d2)).status,404);
  const devices=await f.call('/v1/devices','GET',undefined,u2.token,d2);
  assert.deepEqual(devices.devices.map(x=>x.label),['Second']);
  assert.equal((await f.call('/v1/devices/'+d1.id,'DELETE',{},u2.token,d2)).status,404);
  assert.equal((await f.call('/v1/mk/agents','GET',undefined,u1.token)).status,401);
  assert.equal((await f.call('/v1/enroll/exchange','POST',b1.args)).status,401);
  assert.equal((await f.call('/v1/enroll','POST',{agent_id:'agent-a',install_id:'a'.repeat(32),box_digest:'a'.repeat(64),type,operations:['read']},u1.token,d1)).status,400);
  assert.equal((await f.call('/v1/mk/grants','DELETE',{agent_id:'agent-b',type},u1.token,d1)).status,200);
  assert.equal((await f.call('/v1/mk/memories?type='+type,'GET',undefined,b1.token)).status,403);
});

test('removing a device revokes its existing sessions and agent refresh credential immediately',async t=>{
  const f=fixture();t.after(()=>f.close());const first=device(),second=device();
  const owner=await f.login('13800000001',first),a=await f.enroll(owner,first,'agent-a');
  f.advance(61000);const newer=await f.login('13800000001',second);assert.equal(newer.userId,owner.userId);
  assert.equal((await f.call('/v1/devices/'+first.id,'DELETE',{},newer.token,second)).status,200);
  assert.equal((await f.call('/v1/mk/agents','GET',undefined,owner.token,first)).status,401);
  assert.equal((await f.call('/v1/mk/status','GET',undefined,a.token)).status,401);
  const fresh=await f.call('/v1/auth/device-login','POST',{agent_id:'agent-a',pairing_key:pair['agent-a'],credential:a.credential});
  assert.equal(fresh.status,401);
});

test('revocation during asynchronous session issuance cannot leave a usable token',async t=>{
  const f=fixture();t.after(()=>f.close());const d=device();
  const owner=await f.login('13800000001',d),a=await f.enroll(owner,d,'agent-a');
  const vault=f.tenant(owner.userId),original=vault.session.bind(vault);
  let resume,started;
  const paused=new Promise(resolve=>{started=resolve;});
  vault.session=(...args)=>{
    const response=original(...args),read=response.json.bind(response);
    response.json=async()=>{const body=await read();started();await new Promise(resolve=>{resume=resolve;});return body;};
    return response;
  };
  const issuing=f.call('/v1/auth/device-login','POST',{agent_id:'agent-a',pairing_key:pair['agent-a'],credential:a.credential});
  await paused;
  assert.equal((await f.call('/v1/devices/'+d.id,'DELETE',{},owner.token,d)).status,200);
  resume();assert.equal((await issuing).status,401);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM access').get().n,0);
});

test('device removal while an owner request yields blocks its later grant mutation',async t=>{
  const f=fixture();t.after(()=>f.close());const d=device(),other=device();
  const first=await f.login('13800000001',d);f.advance(61000);
  const second=await f.login('13800000001',other),owner=f.api.owner.bind(f.api);
  let resume,started;const paused=new Promise(resolve=>{started=resolve;});
  f.api.owner=async(...args)=>{
    const result=await owner(...args);
    if(new URL(args[0].url).pathname==='/v1/mk/grants'){
      started();await new Promise(resolve=>{resume=resolve;});
    }
    return result;
  };
  const mutation=f.call('/v1/mk/grants','PUT',{agent_id:'agent-b',type,read:true},first.token,d);
  await paused;
  assert.equal((await f.call('/v1/devices/'+d.id,'DELETE',{},second.token,other)).status,200);
  resume();assert.equal((await mutation).status,401);
  const grants=await f.call('/v1/mk/agents','GET',undefined,second.token,other);
  assert.equal(grants.status,200);
  assert.equal(f.tenant(first.userId).grant('agent-b',type)?.read||0,0);
});

test('per-user SQLite vaults persist independently and reject transplanted ciphertext',async t=>{
  const fs=require('node:fs'),{tmpdir}=require('node:os'),path=require('node:path');
  const {tenantVaults}=require('../lib/tenant-vaults');
  const directory=fs.mkdtempSync(path.join(tmpdir(),'mk-tenants-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const one='u_'+'1'.repeat(20),two='u_'+'2'.repeat(20),vaults=tenantVaults(directory),a=vaults(one),b=vaults(two);
  a.transaction(()=>a.update('agent-a',type,{write:true},false));
  a.transaction(()=>a.update('agent-b',type,{read:true},false));
  b.transaction(()=>b.update('agent-b',type,{read:true},false));
  const writer=(await a.session('agent-a','agent-a',900).json()).token;
  const reader=(await a.session('agent-b','agent-b',900).json()).token;
  const stranger=(await b.session('agent-b','agent-b',900).json()).token;
  const record=envelope.seal(type,'Synthetic private tenant content',publicPem,undefined,one);
  const req=(method,url,token,body)=>new Request('https://fixture.invalid'+url,{method,headers:{Authorization:'Bearer '+token,...(body&&{'Content-Type':'application/json'})},...(body&&{body:JSON.stringify(body)})});
  assert.equal((await a.fetch(req('POST','/v1/mk/memories',writer,record))).status,201);
  const restarted=tenantVaults(directory),loaded=await restarted(one).fetch(req('GET','/v1/mk/memories/'+record.id,reader));
  assert.equal(envelope.open(await loaded.json(),type,record.id,privatePem,one),'Synthetic private tenant content');
  assert.equal((await restarted(two).fetch(req('GET','/v1/mk/memories/'+record.id,stranger))).status,404);
  for(const file of fs.readdirSync(directory))assert.equal(fs.readFileSync(path.join(directory,file)).includes(Buffer.from('Synthetic private tenant content')),false);
  assert.throws(()=>restarted('../escape'));
});

test('self-service accepts expanded memorykit/2 envelopes without weakening other body limits',async t=>{
  const f=fixture();t.after(()=>f.close());const d=device(),owner=await f.login('13800000001',d),a=await f.enroll(owner,d,'agent-a');
  const content='\u0000'.repeat(65536),record=envelope.seal(type,content,publicPem,undefined,owner.userId);
  assert.ok(Buffer.byteLength(JSON.stringify(record))>96*1024);
  assert.equal((await f.call('/v1/mk/memories','POST',record,a.token)).status,201);
  assert.equal(envelope.open(record,type,record.id,privatePem,owner.userId),content);
  assert.equal((await f.call('/v1/enroll','POST',{padding:'x'.repeat(100*1024)},owner.token,d)).status,413);
});

test('CMCC SMS adapter requires TLS and returns only generic delivery failures',async()=>{
  const {smsSender}=require('../lib/sms-provider');
  const config={provider:'cmcc-oneapi',endpoint:'https://sms.fixture.invalid/oneapi/sms/v1/SendTemplate',appId:'fixture-app',appSecret:'fixture-secret',templateId:'fixture-template',message:'验证码 {code}，五分钟有效。'};
  assert.throws(()=>smsSender({...config,endpoint:'http://sms.fixture.invalid/send'}));
  const sender=smsSender(config,async(url,init)=>{
    assert.equal(url,config.endpoint);assert.equal(init.redirect,'error');
    const body=JSON.parse(init.body);assert.deepEqual(body.address,['8613800000001']);assert.deepEqual(body.params,['123456']);
    assert.equal(init.headers.Authorization,'Basic '+Buffer.from('fixture-app:fixture-secret').toString('base64'));
    return new Response(null,{status:201});
  });
  await sender({phone:'13800000001',code:'123456'});
  const failing=smsSender(config,async()=>Response.json({private:'provider detail'},{status:403}));
  await assert.rejects(()=>failing({phone:'13800000001',code:'123456'}),error=>error.message==='SMS_SEND_FAILED');
});
