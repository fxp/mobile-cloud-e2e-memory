// Isolated Android integration fixture. Never import this module from a deployed service.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync,randomBytes } from 'node:crypto';
import { mkdirSync,readFileSync,writeFileSync,existsSync } from 'node:fs';
import { resolve,join } from 'node:path';
import service from '../../lib/self-service.js';
import tenants from '../../lib/tenant-vaults.js';
import worker from '../../deploy/cloudflare/agents/worker.mjs';
import { enrolledClients } from '../../deploy/mobilecloud/agents/enrollment.mjs';
import { mobileEndpoint } from '../../deploy/mobilecloud/agents/mobile.mjs';
import { schedulePlan,departureConstraint } from '../../deploy/mobilecloud/agents/generate.mjs';

if(process.env.MEMORYKIT_LOCAL_FIXTURE!=='1' || !process.argv[2])throw Error('Explicit local fixture opt-in and private directory required');
const directory=resolve(process.argv[2]);mkdirSync(directory,{recursive:true,mode:0o700});
process.umask(0o077);
const configFile=join(directory,'fixture.json');
const rsa=()=>generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
if(!existsSync(configFile))writeFileSync(configFile,JSON.stringify({capability:randomBytes(32).toString('base64url'),secret:randomBytes(32).toString('base64url'),
  content:rsa(),agents:Object.fromEntries(['agent-a','agent-b'].map(role=>[role,{...rsa(),pairing:randomBytes(32).toString('base64url')}]))}));
const config=JSON.parse(readFileSync(configFile));
const run=join(directory,'run-'+Date.now());mkdirSync(run,{mode:0o700});
const sql=new DatabaseSync(join(run,'identity.sqlite'));
const perUser=tenants.tenantVaults(join(run,'users')), deliveries=new Map(),receipts=[];
const allowedPhones=new Set(['13800000001','13800000002']);
const broker=new service.SelfService({db:sql,secret:Buffer.from(config.secret,'base64url'),tenant:perUser,
  pairingHashes:Object.fromEntries(Object.entries(config.agents).map(([id,c])=>[id,service.digest(c.pairing)])),
  legacy:{fetch:()=>Response.json({code:'MK_LOGIN_REQUIRED'},{status:401})},
  sendSms:async input=>{if(!allowedPhones.has(input.phone))throw Error('Synthetic phones only');deliveries.set(input.phone,input.code);},
});
const bridges={};
for(const [role,c] of Object.entries(config.agents)){
  const env={AGENT_ID:role,PAIRING_KEY:c.pairing,INVOKE_KEY:randomBytes(32).toString('base64url'),VERSION:{id:'isolated-fixture'},
    CONTENT_KEY:role==='agent-a'?config.content.publicKey:config.content.privateKey,
    MEMORYKIT:{fetch:(url,init)=>broker.fetch(new Request(url,init))},
    GENERATE:async(purpose,input)=>purpose==='compose'?{title:'西湖边的随记',body:input.journal}:
      schedulePlan({title:'杭州轻松两日行程',days:[{day:1,activities:[{minutes:90,activity:'根据实际出发地确认交通，前往杭州'},{minutes:90,activity:'沿湖游览并适当休息'}]},
        {day:2,activities:[{minutes:90,activity:'参观博物馆，按实际开放情况调整'}]}],notes:['确认车次、预约和实际交通耗时']},departureConstraint(input.task,input.preference)),
  };
  const clients=enrolledClients(env,c.privateKey,join(run,role+'-clients.sqlite'),{});
  const audited={async fetch(req,requestEnv){const response=await worker.fetch(req,requestEnv);
    receipts.push({actor:role,operation:new URL(req.url).pathname,status:response.status,mode:response.headers.get('X-Agent-Session-Mode')});return response;}};
  const mobile=mobileEndpoint(env,id=>clients.client(id),join(run,role+'-replay.sqlite'),audited);
  bridges[role]={env,clients,mobile};
}
const profile={vault:'http://127.0.0.1:19794',agents:{}};
for(const [index,role] of ['agent-a','agent-b'].entries())profile.agents[role]={origin:'http://127.0.0.1:'+(19795+index),
  enrollmentKey:generatePublic(config.agents[role].publicKey)};
function generatePublic(pem){return pem.replace(/-----[^-]+-----/g,'').replace(/\s/g,'');}
writeFileSync(join(directory,'profile.json'),JSON.stringify(profile));
writeFileSync(join(directory,'phone-fixture.json'),JSON.stringify({capability:config.capability,control:'http://127.0.0.1:19794'}));
function evidence(){
  const users=sql.prepare('SELECT id FROM users ORDER BY created,id').all();
  return {kind:'isolated-local-fixture',realSms:false,realModel:false,userCount:users.length,
    devices:sql.prepare('SELECT active FROM devices').all().map(x=>({active:Boolean(x.active)})),
    users:users.map((u,index)=>{
      const db=new DatabaseSync(join(run,'users',u.id+'.sqlite'),{readOnly:true});
      try{return {label:'test-user-'+(index+1),memoryCount:db.prepare('SELECT count(*) n FROM memories').get().n,
        allEncrypted:db.prepare('SELECT envelope FROM memories').all().every(x=>JSON.parse(x.envelope).alg==='RSA-OAEP-256+A256GCM'),
        grants:db.prepare('SELECT agent,type,json FROM grants').all().map(x=>({agent:x.agent,type:x.type,read:JSON.parse(x.json).read,write:JSON.parse(x.json).write}))};}
      finally{db.close();}
    }),receipts};
}
const servers=[];
async function handle(req,res,role){
  try{
    if(!['127.0.0.1','::ffff:127.0.0.1','::1'].includes(req.socket.remoteAddress))throw Error('Loopback only');
    const chunks=[];let size=0;for await(const b of req){if((size+=b.length)>96*1024)throw Error('Too large');chunks.push(b);}
    const raw=Buffer.concat(chunks),url='http://127.0.0.1:'+req.socket.localPort+req.url;
    let result;
    if(req.url.startsWith('/__fixture/')){
      if(role || req.headers['x-fixture-capability']!==config.capability){res.writeHead(401).end();return;}
      if(req.url==='/__fixture/code'&&req.method==='POST'){
        const phone=JSON.parse(raw).phone;if(!allowedPhones.has(phone))throw Error('Synthetic phones only');
        result=Response.json({code:deliveries.get(phone)||null});
      }else if(req.url==='/__fixture/evidence')result=Response.json(evidence());
      else if(req.url==='/__fixture/shutdown'){
        result=Response.json({ok:true});setTimeout(()=>{writeFileSync(join(run,'evidence.json'),JSON.stringify(evidence(),null,2));servers.forEach(s=>s.close());},100);
      }else result=Response.json({code:'NOT_FOUND'},{status:404});
    }else if(!role){
      result=await broker.fetch(new Request(url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)&&{body:raw})}));
      receipts.push({actor:'kit',path:req.url.replace(/\/[a-f0-9]{32}/g,'/:id'),status:result.status});
    }else{
      const body=raw.length?JSON.parse(raw):null;
      result=req.url==='/enroll'?await bridges[role].clients.enroll(body):req.url==='/mobile'?await bridges[role].mobile(body):Response.json({code:'NOT_FOUND'},{status:404});
      receipts.push({actor:role,path:req.url,status:result.status});
    }
    res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
  }catch{res.writeHead(500,{'Cache-Control':'no-store'}).end('{}');}
}
for(const [port,role] of [[19794,null],[19795,'agent-a'],[19796,'agent-b']]){
  const server=createServer((req,res)=>handle(req,res,role));servers.push(server);server.listen(port,'127.0.0.1');
}
writeFileSync(join(directory,'pid'),String(process.pid));
console.log('LOCAL FIXTURE ONLY: synthetic SMS and model, loopback ports 19794-19796');
