import { DatabaseSync } from 'node:sqlite';
import { createPrivateKey, createHash, privateDecrypt, createCipheriv, createDecipheriv, randomBytes, constants } from 'node:crypto';

const hash = data => createHash('sha256').update(data).digest('hex');
const fail = status => Object.assign(new Error('ENROLLMENT_DENIED'), { status });
const context = (role,id,box) => Buffer.from(['memorykit-enroll-v1',role,id,hash(box)].join('|'));

export function enrolledClients(env, privatePem, database, legacy) {
  const key = createPrivateKey(privatePem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072) throw Error('Enrollment requires RSA-3072');
  const storageKey = createHash('sha256').update('memorykit-client-storage-v1').update(key.export({type:'pkcs8',format:'der'})).digest();
  const db = new DatabaseSync(database);
  let windowStart=Date.now(),attempts=0;
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS registered (id TEXT PRIMARY KEY, iv TEXT NOT NULL, box TEXT NOT NULL)');
  const seal = (id,value) => {
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',storageKey,iv);
    c.setAAD(Buffer.from('registered:'+id));
    return [iv.toString('base64url'),Buffer.concat([c.update(JSON.stringify(value)),c.final(),c.getAuthTag()]).toString('base64url')];
  };
  return {
    client(id) {
      const row=db.prepare('SELECT * FROM registered WHERE id=?').get(id);
      if (!row) return Object.hasOwn(legacy,id) ? legacy[id] : null;
      try {
        const bytes=Buffer.from(row.box,'base64url'),c=createDecipheriv('aes-256-gcm',storageKey,Buffer.from(row.iv,'base64url'));
        c.setAAD(Buffer.from('registered:'+id));c.setAuthTag(bytes.subarray(-16));
        return JSON.parse(Buffer.concat([c.update(bytes.subarray(0,-16)),c.final()]));
      } catch { return null; }
    },
    async enroll(input) {
      try {
        if (!input || !/^[0-9a-f]{32}$/.test(input.id||'') || !/^[A-Za-z0-9_-]{512}$/.test(input.box||'') ||
            !/^[A-Za-z0-9_-]{43}$/.test(input.claim||'') || Object.hasOwn(legacy,input.id)) throw fail(401);
        if(Date.now()-windowStart>=60000){windowStart=Date.now();attempts=0;}
        if(++attempts>60)return Response.json({code:'ENROLLMENT_LIMIT'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':'60'}});
        const content=JSON.parse(privateDecrypt({key,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING,
          oaepLabel:Buffer.from('memorykit-enroll-v1|'+env.AGENT_ID+'|'+input.id)},Buffer.from(input.box,'base64url')));
        if (content.v!==1 || content.role!==env.AGENT_ID || content.id!==input.id ||
            !/^[A-Za-z0-9_-]{43}$/.test(content.request||'') || !/^[A-Za-z0-9_-]{43}$/.test(content.response||'')) throw fail(401);
        const request=Buffer.from(content.request,'base64url'),response=Buffer.from(content.response,'base64url');
        if (request.length!==32 || response.length!==32 || request.equals(response) ||
            hash(Buffer.concat([Buffer.from(env.AGENT_ID+'|'),request,response])).slice(0,32)!==input.id) throw fail(401);
        const result=await env.MEMORYKIT.fetch('https://memorykit.internal/v1/enroll/exchange',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({agent_id:env.AGENT_ID,pairing_key:env.PAIRING_KEY,claim:input.claim,install_id:input.id,box_digest:hash(input.box)}),
        });
        if (!result.ok) throw fail(result.status===401?401:503);
        const registration=await result.json();
        if (!/^u_[0-9a-f]{20}$/.test(registration.userId||'') || !/^[A-Za-z0-9_-]{43}$/.test(registration.credential||'')) throw fail(503);
        const [iv,box]=seal(input.id,{request:content.request,response:content.response,credential:registration.credential,userId:registration.userId});
        db.prepare('INSERT OR REPLACE INTO registered VALUES(?,?,?)').run(input.id,iv,box);
        const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',response,nonce);
        cipher.setAAD(context(env.AGENT_ID,input.id,input.box));
        const bytes=Buffer.concat([cipher.update(JSON.stringify({registered:true,userId:registration.userId,expiresAt:registration.expiresAt})),cipher.final(),cipher.getAuthTag()]);
        return Response.json({iv:nonce.toString('base64url'),box:bytes.toString('base64url')},{status:201,headers:{'Cache-Control':'no-store'}});
      } catch (error) {
        return Response.json({code:error.status===503?'ENROLLMENT_UNAVAILABLE':'ENROLLMENT_DENIED'},
          {status:error.status===503?503:401,headers:{'Cache-Control':'no-store'}});
      }
    },
    close() { db.close(); },
  };
}
