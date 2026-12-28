import { MekoClient } from '../src/meko/client.ts';
import {
  AGENTS,
  openConversation,
  openDatapack,
  putArtifact,
  getArtifact,
  contextHits,
  findMemory,
  SERVICE_CONVERSATION,
  readTurns,
  saveTurn,
} from '../src/meko/desk.ts';
import { attest, decide, key, hash } from './policy.mjs';
import { packs, after } from './fixtures.mjs';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const opts = { url: process.env.MEKO_MCP_URL, token: process.env.MEKO_TOKEN };
assert(process.argv.includes('--live') && new URL(opts.url).hostname === '127.0.0.1');
const writer = new MekoClient(opts);
let interrupted = false,
  drops = 0;
const reader = new MekoClient({
  ...opts,
  fetchImpl: async (...args) => {
    const response = await fetch(...args);
    if (interrupted) {
      await response.body?.cancel();
      drops++;
      throw Error('Injected response loss');
    }
    return response;
  },
});
const server = (await writer.initialize()).serverInfo;
assert.equal(server.name, 'Meko');
assert.equal((await reader.initialize()).serverInfo.name, 'Meko');
const { id } = await openDatapack(writer, 'court-recall-' + randomUUID());
const agent = AGENTS.clerk;
const channel = async (m) => ({
  agent,
  datapackId: id,
  conversation: await openConversation(m, {
    agent,
    datapackId: id,
    key: 'corrections',
    title: 'Signed source records',
  }),
});
const w = await channel(writer),
  r = await channel(reader);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const ps = packs(341789);
const [old, p] = ps[0].map((x) => ({ ...x, datapack: id }));
const keys = new Map([['owner', { role: 'maintainer', publicKey, scopes: [key(p)] }]]);
const query = {
  caseId: 'one',
  event: after,
  known: '2099-01-01T00:00:00Z',
  facts: { env: 'production', currency: 'USD' },
  input: p.limit,
  proposal: false,
};
async function publish(rules) {
  let writes = 0;
  for (const source of rules) {
    const body = JSON.stringify(attest('policy', source, privateKey));
    const seed = hash(JSON.parse(body));
    if ((await readTurns(writer, w)).some((x) => x.input === seed)) {
      const existing = await getArtifact(writer, {
        ...w,
        hash: (await readTurns(writer, w)).find((x) => x.input === seed).output,
      });
      assert.equal(existing.text, body);
      continue;
    }
    const artifact = await putArtifact(writer, { ...w, filename: source.revision + '.json', text: body });
    const text = source.revision + ' ' + source.quote;
    if (!(await findMemory(writer, id, { agent, query: text, is: (x) => x.text === text, promoted: false })))
      await writer.call('memory_add', {
        agent_id: agent,
        conversation_id: w.conversation,
        datapack_id: id,
        text,
      });
    await saveTurn(writer, w, {
      input: seed,
      output: artifact,
      metadata: { revision: source.revision },
      seed,
      reasoning: 'Signed policy',
      plan: ['Read current policy'],
    });
    writes++;
  }
  return writes;
}
async function history() {
  const records = [];
  for (const row of await readTurns(reader, r)) {
    const result = await getArtifact(reader, { ...r, hash: row.output });
    assert(result.text);
    const signed = JSON.parse(result.text);
    assert.equal(hash(signed), row.input);
    if (signed.body.rule === p.rule) records.push({ signed, seen: new Date(row.createdAt).toISOString() });
  }
  return records;
}
const original = [old, ...ps.slice(1, 3).map((x) => ({ ...x[1], datapack: id }))];
const initial = await publish(original),
  repeat = await publish(original);
assert.equal(initial, 3);
assert.equal(repeat, 0);
const baseline = decide(await history(), query, keys, p);
const changed = await publish([p]);
assert.equal(changed, 1);
const now = await history();
const result = decide(now, query, keys, p),
  fixed = decide(now, { ...query, proposal: true }, keys, p);
const outcomes = [baseline.verdict, result.verdict, fixed.verdict];
assert.deepEqual(outcomes, ['CLEAR', 'STOP', 'CLEAR']);
interrupted = true;
await assert.rejects(() => history());
interrupted = false;
assert(drops > 0);
assert.equal(hash(await history()), hash(now));
const tests = [
  ['R17.v2', 'Which production refund amount requires review?'],
  ['R17.v2', 'When must a refund be reviewed?'],
  ['U08.v2', 'Evidence attachment upload byte limit'],
  ['U08.v2', 'How big may an evidence upload be?'],
  ['T09.v2', 'How long is an export link valid?'],
  ['T09.v2', 'Export link expiry time in milliseconds'],
];
const rows = [];
for (const [expected, query] of tests) {
  const hits = contextHits(
    await reader.call('context_search', {
      agent_id: AGENTS.judge,
      conversation_id: SERVICE_CONVERSATION,
      datapack_id: id,
      query,
      limit: 5,
      force_source: 'memory',
    }),
  )
    .slice(0, 5)
    .map((x) => x.text.split(' ')[0]);
  rows.push({ expected, query, hits, rank: hits.includes(expected) ? hits.indexOf(expected) + 1 : null });
}
const report = {
  server,
  time: new Date().toISOString(),
  initial,
  repeat,
  changed,
  limit: p.limit,
  outcomes,
  drops,
  restored: true,
  rows,
};
if (process.argv.includes('--save'))
  writeFileSync(process.argv[process.argv.indexOf('--save') + 1], JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
  });
process.stdout.write(JSON.stringify(report) + '\n');
