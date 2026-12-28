// Integration check against the repository's HTTP stand-in only. No environment
// credentials are used. Run through vite-node like backend/connected.mjs.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MekoClient } from '../../src/meko/client.ts';
import { InMemoryMeko } from '../../src/meko/inMemory.ts';
import { standInServer } from '../../src/meko/standIn.ts';
import { openDatapack } from '../../src/meko/desk.ts';
import { Journal } from '../journal.mjs';
import { attest, key } from '../policy.mjs';
import { LiveReview } from './runtime.mjs';
import { inspectMeko, readiness } from './readiness.mjs';
import { deliverReview } from './receipts.mjs';

const dir = mkdtempSync(join(tmpdir(), 'court-mcp-check-'));
const meko = new InMemoryMeko();
const server = standInServer(meko, { loseReplyTo: { tool: 'conversation_add_message', after: 1 } });
let live;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/mcp';
  const client = () => new MekoClient({ url, timeoutMs: 4000 });
  const name = 'review-receipts';
  const env = { MEKO_MCP_URL: url, MEKO_TOKEN: 'offline-only', MEKO_DATAPACK: name };
  const { id: datapack } = await openDatapack(client(), name);
  const scope = { tenant: 'private-tenant', datapack, rule: 'private-rule' };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const host = {
    database: join(dir, 'journal.sqlite'), scope,
    keys: [{ actor: 'owner', role: 'maintainer', scopes: [scope],
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }],
  };
  const config = join(dir, 'host.json');
  writeFileSync(config, JSON.stringify(host));
  const writer = new Journal(host.database, scope,
    new Map([['owner', { publicKey, role: 'maintainer', scopes: [key(scope)] }]]));
  const policy = {
    ...scope, revision: 'first', previous: null, actor: 'owner',
    source: 'private-source', quote: 'private-quote', from: '2001-01-01T00:00:00Z',
    until: null, unit: 'byte', op: '<=', limit: 200,
  };
  try {
    writer.append(attest('policy', policy, privateKey), 0);
  } finally {
    writer.close();
  }
  live = new LiveReview(host);
  const put = (id, input, needs = [], version = 0) => live.run({
    op: 'put', id, needs, version,
    checks: [{ rule: scope.rule, unit: 'byte', input, proposal: true, facts: { env: 'production' } }],
  }).item;
  const id = 'private-item';
  const held = put(id, 150, ['private-parent']);
  const start = meko.calls.length;
  const untouched = readFileSync(host.database);
  assert.equal((await readiness([config], env)).ok, true);
  assert.equal((await readiness([config, '--meko'], {})).ok, false);
  assert.equal((await readiness([join(dir, 'missing')], env)).ok, false);
  assert.equal((await readiness([config, '--write'], env)).ok, false);
  const invalid = await inspectMeko(datapack, { ...env, MEKO_MCP_URL: 'http://remote.invalid/mcp' });
  assert.deepEqual(invalid.issues, ['meko_endpoint']);
  assert.equal(meko.calls.length, start);
  const report = await readiness([config, '--meko'], env);
  assert.equal(report.ok, false);
  assert.deepEqual(report.meko.issues, ['stand_in']);
  assert.equal(report.meko.checkedTools, 4);
  assert.equal(JSON.stringify(report).includes(env.MEKO_TOKEN), false);
  assert.equal(JSON.stringify(report).includes(datapack), false);
  assert((await inspectMeko('other', env)).issues.includes('datapack_mismatch'));
  assert((await inspectMeko(datapack, { ...env, MEKO_DATAPACK: 'absent' })).issues.includes('datapack_missing'));
  const tools = meko.listTools.bind(meko);
  meko.listTools = async () => (await tools()).filter((tool) => tool.name !== 'conversation_add_message');
  assert.deepEqual((await inspectMeko(datapack, env)).incompatible, ['conversation_add_message']);
  meko.listTools = tools;
  assert.deepEqual(meko.calls.slice(start).map((c) => c.tool), Array(4).fill('datapack_list'));
  assert.deepEqual(readFileSync(host.database), untouched);

  const before = meko.calls.length;
  const allow = (intent) => intent.id === id && intent.datapack === datapack;
  assert.equal(held.verdict, 'CLEAR');
  assert.equal(held.state, 'held');
  assert.equal(await deliverReview(live, held, client(), allow), 'hold');
  put('private-parent', 1);
  assert.equal(await deliverReview(live, held, client(), allow), 'hold');
  const current = live.run({ op: 'get', id }).item;
  assert.equal(current.state, 'satisfied');
  assert.equal(await deliverReview(live, current, client(), () => 'yes'), 'hold');
  assert.equal(meko.calls.length, before);

  // Meko stores the first turn but drops the HTTP reply. Reopen SQLite with
  // a separate MCP client and reconcile by digest without a second send.
  await assert.rejects(() => deliverReview(live, current, client(), allow));
  const writes = () => meko.calls.filter((c) => c.tool === 'conversation_add_message');
  assert.equal(writes().length, 1);
  live.close();
  live = new LiveReview(host);
  const afterFailure = meko.calls.length;
  assert.equal(await deliverReview(live, current, client(), () => false), 'hold');
  assert.equal(meko.calls.length, afterFailure);
  assert.equal(await deliverReview(live, current, client(), allow), 'verified');
  assert.equal(await deliverReview(live, current, client(), allow), 'verified');
  assert.equal(writes().length, 1);
  assert.equal(writes()[0].args.output, 'CLEAR');

  const stopped = put(id, 250, [], 1);
  assert.equal(await deliverReview(live, stopped, client(), async () => {
    put(id, 230, [], 2);
    return true;
  }), 'hold');
  assert.equal(writes().length, 1);
  const latest = live.run({ op: 'get', id }).item;
  // Permission can change between opening the conversation and submitting the
  // turn. A definite refusal before transmission must remain retryable.
  const conversations = () => meko.calls.filter((c) => c.tool === 'conversation_create').length;
  const opens = conversations();
  assert.equal(await deliverReview(live, latest, client(), () => conversations() < opens + 2), 'hold');
  assert.equal(writes().length, 1);
  assert.equal(await deliverReview(live, latest, client(), allow), 'verified');
  assert.equal(writes().length, 2);
  assert.equal(writes()[1].args.output, 'STOP');
  assert.notEqual(writes()[0].args.input, writes()[1].args.input);
  for (const { args } of writes()) {
    assert.match(args.input, /^[a-f0-9]{64}$/);
    assert.deepEqual(JSON.parse(args.metadata), { effect: args.input, verdict: args.output });
  }
  const outbound = JSON.stringify(meko.calls.slice(before));
  for (const secret of ['private-', host.database, current.receipt, latest.receipt, 'production'])
    assert(!outbound.includes(secret));
  process.stdout.write('MCP stand-in passed read-only checks, dependency holds, lost reply recovery and privacy checks.\n');
} finally {
  live?.close();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
