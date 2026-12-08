import { mobileEndpoint } from './mobile.mjs';
import { textGenerator } from './generate.mjs';
import { enrolledClients } from './enrollment.mjs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import agent from '../../cloudflare/agents/worker.mjs';

const role = process.env.AGENT_ID;
const ports = { 'agent-a': 18791, 'agent-b': 18792 };
if (!Object.hasOwn(ports, role)) throw new Error('Expected agent-a or agent-b');
const credential = name => readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, name), 'utf8').trim();
const revision = createHash('sha256').update(role);
for (const file of ['./service.mjs', './mobile.mjs', './generate.mjs', './enrollment.mjs', '../../cloudflare/agents/worker.mjs', '../../../lib/cloud-envelope.js', '../../../lib/memory-schema.js', '../../../schemas/memorykit-2.schema.json']) {
  revision.update(readFileSync(new URL(file, import.meta.url)));
}

const modelKeyFile = path.join(process.env.CREDENTIALS_DIRECTORY, 'model.key');
let modelKey;
try { modelKey = readFileSync(modelKeyFile, 'utf8').trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const vaultOrigin = 'http://127.0.0.1:18789';
const env = {
  ...(modelKey && { GENERATE: textGenerator(modelKey, process.env.MEMORYKIT_TEXT_MODEL || 'glm-4.7-flash') }),
  AGENT_ID: role, VERSION: { id: revision.digest('hex').slice(0, 16) },
  PAIRING_KEY: credential('pairing.key'), INVOKE_KEY: credential('invoke.key'),
  CONTENT_KEY: credential('content.pem'),
  MEMORYKIT: {
    fetch(url, init) {
      const { pathname, search } = new URL(url);
      return fetch(vaultOrigin + pathname + search, { ...init, signal: AbortSignal.timeout(15000) });
    },
  },
};

// Only fixed operation names, response status and session mode may enter the journal.
const operations = new Set(['/authorize', '/remember', '/journal', '/compose', '/plan', '/session/close']);
const legacyClients = JSON.parse(credential('mobile.json'));
let enrollment;
try {
  const privateKey = credential('enrollment.pem');
  enrollment = enrolledClients(env, privateKey, path.join(process.env.STATE_DIRECTORY, 'clients.sqlite'), legacyClients);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const mobile = mobileEndpoint(env, enrollment ? id => enrollment.client(id) : legacyClients, path.join(process.env.STATE_DIRECTORY, 'replay.sqlite'), agent);
operations.add('/mobile');
operations.add('/enroll');
const maxBodyBytes = 512 * 1024;
const server = http.createServer(async (input, output) => {
  const operation = operations.has(input.url) ? input.url : 'unknown';
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of input) {
      size += chunk.length;
      if (size > maxBodyBytes) {
        output.writeHead(413, { 'Cache-Control': 'no-store', Connection: 'close' }).end();
        return;
      }
      chunks.push(chunk);
    }
    const headers = new Headers();
    for (const name of ['authorization', 'content-type', 'x-agent-session']) {
      if (typeof input.headers[name] === 'string') headers.set(name, input.headers[name]);
    }
    const req = new Request('http://agent.internal' + (operation === 'unknown' ? '/unknown' : operation), {
      method: input.method, headers, body: size ? Buffer.concat(chunks) : undefined,
    });
    let result;
    if (operation === '/mobile' || operation === '/enroll') {
      let packet;
      if (input.method === 'POST') {
        try { packet = await req.json(); } catch { /* Reject malformed envelopes. */ }
      }
      result = operation === '/mobile' ? await mobile(packet) : enrollment && input.method === 'POST' ? await enrollment.enroll(packet)
        : Response.json({code:'ENROLLMENT_UNAVAILABLE'},{status:503,headers:{'Cache-Control':'no-store'}});
    } else {
      result = await agent.fetch(req, env);
    }
    output.writeHead(result.status, { ...Object.fromEntries(result.headers), 'X-MemoryKit-Runtime': 'ecs-systemd' });
    output.end(Buffer.from(await result.arrayBuffer()));
    console.log(role, operation, result.status, result.headers.get('X-Agent-Session-Mode') || '-');
  } catch {
    if (!output.headersSent) output.writeHead(502, { 'Cache-Control': 'no-store' });
    output.end();
  }
});
server.headersTimeout = 10000;
server.requestTimeout = 60000;
server.listen(ports[role], '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
