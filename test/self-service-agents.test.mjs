import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync,randomBytes,createHash,publicEncrypt,createDecipheriv,constants } from 'node:crypto';
import { enrolledClients } from '../deploy/mobilecloud/agents/enrollment.mjs';
import worker from '../deploy/cloudflare/agents/worker.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const rsa=generateKeyPairSync('rsa',{modulusLength:3072});
const privatePem=rsa.privateKey.export({type:'pkcs8',format:'pem'});
function packet(role='agent-b') {
  const request=randomBytes(32),response=randomBytes(32);
  const id=hash(Buffer.concat([Buffer.from(role+'|'),request,response])).slice(0,32);
  const body={v:1,id,role,request:request.toString('base64url'),response:response.toString('base64url')};
  const box=publicEncrypt({key:rsa.publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING,
    oaepLabel:Buffer.from('memorykit-enroll-v1|'+role+'|'+id)},Buffer.from(JSON.stringify(body))).toString('base64url');
  return {id,box,request,response,claim:randomBytes(32).toString('base64url')};
}

test('self-enrollment exchanges only the approved claim and keeps transport/refresh keys encrypted at rest',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mk-enroll-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'clients.sqlite'),input=packet(),credential=randomBytes(32).toString('base64url'),uid='u_'+'1'.repeat(20);
  let calls=0;
  const env={AGENT_ID:'agent-b',PAIRING_KEY:'server-only-fixture',MEMORYKIT:{async fetch(url,init){
    assert.equal(new URL(url).pathname,'/v1/enroll/exchange');
    const body=JSON.parse(init.body);assert.equal(body.pairing_key,env.PAIRING_KEY);
    assert.equal(body.claim,input.claim);assert.equal(body.install_id,input.id);assert.equal(body.box_digest,hash(input.box));
    return ++calls===1?Response.json({credential,userId:uid,expiresAt:Date.now()+10000}):Response.json({code:'MK_ENROLLMENT_DENIED'},{status:401});
  }}};
  let clients=enrolledClients(env,privatePem,file,{});
  const result=await clients.enroll(input);assert.equal(result.status,201);
  const encrypted=await result.json(),bytes=Buffer.from(encrypted.box,'base64url');
  const dec=createDecipheriv('aes-256-gcm',input.response,Buffer.from(encrypted.iv,'base64url'));
  dec.setAAD(Buffer.from(['memorykit-enroll-v1','agent-b',input.id,hash(input.box)].join('|')));dec.setAuthTag(bytes.subarray(-16));
  const receipt=JSON.parse(Buffer.concat([dec.update(bytes.subarray(0,-16)),dec.final()]));
  assert.equal(receipt.userId,uid);assert.equal(receipt.credential,undefined);
  assert.equal(clients.client(input.id).credential,credential);clients.close();
  const disk=readFileSync(file).toString('latin1');
  for(const secret of [credential,input.request.toString('base64url'),input.response.toString('base64url')])assert.equal(disk.includes(secret),false);
  clients=enrolledClients(env,privatePem,file,{});
  assert.equal(clients.client(input.id).userId,uid);
  assert.equal((await clients.enroll(input)).status,401);
  assert.equal((await clients.enroll(packet('agent-a'))).status,401);
  assert.equal(calls,2,'Wrong-role ciphertext is rejected before exchanging its claim');
  clients.close();
  const sql=new DatabaseSync(file),row=sql.prepare('SELECT box FROM registered WHERE id=?').get(input.id);
  const damaged=Buffer.from(row.box,'base64url');damaged[0]^=1;sql.prepare('UPDATE registered SET box=?').run(damaged.toString('base64url'));sql.close();
  clients=enrolledClients(env,privatePem,file,{});assert.equal(clients.client(input.id),null);clients.close();
});

test('user-bound Agent sessions cannot be replayed by another enrolled installation',async()=>{
  const a={AGENT_ID:'agent-b',PAIRING_KEY:'backend-secret',INVOKE_KEY:'invoke',USER_ID:'u_'+'1'.repeat(20),USER_CREDENTIAL:'refresh-one',VERSION:{id:'fixture'}};
  const b={...a,USER_ID:'u_'+'2'.repeat(20),USER_CREDENTIAL:'refresh-two'};
  const live=new Set();
  const client={async fetch(url,init){
    const path=new URL(url).pathname;
    if(path==='/v1/auth/device-login'){
      const body=JSON.parse(init.body),token=randomBytes(32).toString('base64url');live.add(token);
      return Response.json({token,userId:body.credential===a.USER_CREDENTIAL?a.USER_ID:b.USER_ID});
    }
    const token=init.headers.Authorization?.slice(7);assert(live.has(token));
    if(path==='/v1/auth/logout'){live.delete(token);return Response.json({ok:true});}
    return Response.json({items:[]});
  }};
  a.MEMORYKIT=b.MEMORYKIT=client;
  const call=(env,session)=>worker.fetch(new Request('https://fixture.invalid/plan',{method:'POST',headers:{Authorization:'Bearer invoke','Content-Type':'application/json',...(session&&{'X-Agent-Session':session})},body:JSON.stringify({task:'合成行程',keepSession:true})}),env);
  const first=await call(a),body=await first.json();assert.equal(first.status,200);assert(body.session);
  assert.equal((await call(b,body.session)).status,401);
  assert.equal((await call(a,body.session)).status,200);
});
