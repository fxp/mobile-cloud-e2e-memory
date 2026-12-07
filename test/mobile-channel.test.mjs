import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mobileEndpoint } from '../deploy/mobilecloud/agents/mobile.mjs';

test('mobile envelopes bind role, install and response; duplicate writes fail across restarts', async () => {
  const dir=mkdtempSync(join(tmpdir(),'mk-mobile-'));
  try {
    const id=randomBytes(16).toString('hex'), request=randomBytes(32), response=randomBytes(32);
    const clients={ [id]: {request: request.toString('base64url'), response: response.toString('base64url')} };
    let calls=0;
    const worker={async fetch(req) {
      assert.equal(req.headers.get('Authorization'),'Bearer backend-only');
      assert.equal(new URL(req.url).pathname,'/remember');
      assert.deepEqual(await req.json(),{preference:'高铁靠窗'});calls++;
      return Response.json({ok:true},{status:201});
    }};
    const endpoint=role=>mobileEndpoint({AGENT_ID:role,INVOKE_KEY:'backend-only'},clients,join(dir,'seen.sqlite'),worker);
    const encrypt=(path,time=Date.now())=>{
      const nonce=randomBytes(12), c=createCipheriv('aes-256-gcm',request,nonce);
      c.setAAD(Buffer.from('memorykit-mobile-v1|agent-a|'+id+'|request'));
      const box=Buffer.concat([c.update(JSON.stringify({path,time,body:{preference:'高铁靠窗'}})),c.final(),c.getAuthTag()]);
      return {id,iv:nonce.toString('base64url'),box:box.toString('base64url')};
    };
    const packet=encrypt('/remember'), a=endpoint('agent-a');
    assert.equal((await endpoint('agent-b')(packet)).status,401);
    assert.equal((await a({...packet,box:'broken'})).status,401);
    assert.equal((await a(encrypt('/plan'))).status,401);
    assert.equal((await a(encrypt('/remember',Date.now()-180000))).status,401);
    const encrypted=await (await a(packet)).json();
    assert.equal(calls,1);
    const open=iv=>{
      const buf=Buffer.from(encrypted.box,'base64url');
      const c=createDecipheriv('aes-256-gcm',response,Buffer.from(encrypted.iv,'base64url'));
      c.setAAD(Buffer.from('memorykit-mobile-v1|agent-a|'+id+'|response|'+iv));
      c.setAuthTag(buf.subarray(-16));return JSON.parse(Buffer.concat([c.update(buf.subarray(0,-16)),c.final()]));
    };
    assert.throws(()=>open(encrypt('/remember').iv));
    assert.deepEqual(open(packet.iv),{status:201,mode:null,body:{ok:true}});
    assert.equal((await endpoint('agent-a')(packet)).status,401);assert.equal(calls,1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
