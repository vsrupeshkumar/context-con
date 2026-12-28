import { mekoFromEnv } from '../src/meko/client.ts';
import {
  AGENTS,
  openConversation,
  openDatapack,
  putArtifact,
  getArtifact,
  contextHits,
  findMemory,
  sha256,
  SERVICE_CONVERSATION,
} from '../src/meko/desk.ts';
import { Journal } from './journal.mjs';
import { transport, promote } from './transport.mjs';
import { audit, execute, snapshot, git } from './proof.mjs';
import { init, commit, code, packs } from './fixtures.mjs';
import { join, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const args = process.argv;
assert(args.includes('--live'), 'Requires --live and dedicated local Meko');
const endpoint = new URL(process.env.MEKO_MCP_URL);
assert(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
const writer = mekoFromEnv(),
  reader = mekoFromEnv();
const server = (await writer.initialize()).serverInfo;
assert.equal(server.name, 'Meko');
assert.equal((await reader.initialize()).serverInfo.name, 'Meko');
const log = [],
  canary = 'synthetic-case-71@example.invalid';
function track(client) {
  const call = client.call.bind(client);
  client.call = async (tool, params) => {
    const text =
      JSON.stringify(params) +
      (params.content_base64 ? Buffer.from(params.content_base64, 'base64').toString() : '');
    assert(!text.includes(canary));
    log.push(tool);
    return call(tool, params);
  };
}
track(writer);
track(reader);
const worker = args.indexOf('--worker');
const scope = (id) => ({ tenant: 'north', datapack: id, rule: 'R17' });
if (worker !== -1) {
  const [path, id, mode] = args.slice(worker + 1);
  const j = new Journal(path, scope(id), new Map());
  const provider = transport(reader, id);
  if (mode === 'interrupt') {
    const send = provider.send;
    provider.send = async (r) => {
      await send(r);
      process.exit(73);
    };
  }
  const status = await j.deliver('case-71', provider, async () => mode !== 'revoked');
  j.close();
  process.stdout.write(JSON.stringify({ status, log }) + '\n');
} else {
  const work = mkdtempSync(join(tmpdir(), 'court-shared-'));
  try {
    const { id } = await openDatapack(writer, 'court-review-' + randomUUID());
    const path = join(work, 'journal.db');
    const j = new Journal(path, scope(id), new Map());
    const payload = { request: 'refund', private: canary };
    const token = j.claim('case-71', payload, 0);
    assert(j.finish('case-71', token, 'STOP'));
    assert.throws(() => j.claim('case-71', { ...payload, request: 'other' }, 0), /Intent changed/);
    const run = (mode) => {
      const child = spawnSync(
        process.execPath,
        [
          resolve('node_modules/vite-node/dist/cli.mjs'),
          'backend/connected.mjs',
          '--live',
          '--worker',
          path,
          id,
          mode,
        ],
        { encoding: 'utf8', timeout: 50000 },
      );
      assert.equal(child.status, mode === 'interrupt' ? 73 : 0, child.stderr);
      return child.status === 73 ? 73 : JSON.parse(child.stdout.trim().split('\n').at(-1));
    };
    const exit = run('interrupt');
    assert.equal(j.job('case-71').state, 'inflight');
    const revoked = run('revoked');
    assert.deepEqual(revoked, { status: 'hold', log: [] });
    const start = performance.now(),
      recovered = run('recover'),
      recoveryMs = performance.now() - start;
    assert.equal(recovered.status, 'verified');
    assert(!recovered.log.includes('conversation_add_message'));
    const receipts = await transport(writer, id).lookup(j.job('case-71').delivery);
    assert.equal(receipts.length, 1);
    j.close();
    const agent = AGENTS.clerk;
    const channel = async (m) => ({
      agent,
      datapackId: id,
      conversation: await openConversation(m, {
        agent,
        datapackId: id,
        key: 'replay',
        title: 'Verified code',
      }),
    });
    const where = await channel(writer),
      other = await channel(reader);
    const body = readFileSync('docs/contextcon/replay/proofs.json', 'utf8');
    const artifact = await putArtifact(writer, { ...where, filename: 'proof.json', text: body });
    const read = async (m) => getArtifact(m, { ...other, hash: artifact });
    const replay = JSON.parse((await read(reader)).text);
    assert.equal(sha256(body), artifact);
    audit(replay.entries, JSON.parse(body).root);
    const disconnected = mekoFromEnv({ MEKO_MCP_URL: 'http://127.0.0.1:49991/mcp' });
    await assert.rejects(() => disconnected.initialize());
    assert.equal((await read(reader)).text, body);
    const method =
      'Probe equality and both adjacent values at the new limit. Never reuse the earlier verdict.';
    let additions = 0;
    const failing = {
      call: async (t, x) => {
        if (t === 'memory_promote') throw Error('Injected interruption');
        if (t === 'memory_add') additions++;
        return writer.call(t, x);
      },
    };
    await assert.rejects(() => promote(failing, where, method, false, () => true), /Injected/);
    const index = log.length;
    assert.equal(await promote(writer, where, method, true, () => true), 'verified');
    assert(!log.slice(index).includes('memory_add'));
    assert.equal(additions, 1);
    assert(
      await findMemory(reader, id, { agent, query: method, promoted: true, is: (x) => x.text === method }),
    );
    const transfer = join(work, 'credit');
    init(transfer);
    const policy = {
      ...packs(187531)[0][1],
      rule: 'N55',
      revision: 'N55',
      previous: null,
      source: 'credit#N55',
      quote: 'Production credits require approval at 187531 USD cents',
    };
    const checks = [true, false].map((wrong) => {
      commit(transfer, code(policy, wrong));
      const proof = execute(snapshot(transfer), policy, { trusted: true });
      for (const x of [187530, 187531, 187532]) assert(proof.rows.some((r) => r.value === x));
      return proof;
    });
    assert.deepEqual(
      checks.map((c) => c.status),
      ['fail', 'pass'],
    );
    const owner = join(work, 'owner'),
      consumer = join(work, 'consumer');
    const [old, next] = packs(341789)[0];
    for (const root of [owner, consumer]) {
      init(root);
      commit(root, code(old));
    }
    git(consumer, 'branch', 'copied');
    const rows = [],
      hits = [];
    for (const p of [old, next]) {
      if (p === next) commit(owner, code(p));
      await writer.call('memory_add', {
        agent_id: agent,
        datapack_id: id,
        conversation_id: where.conversation,
        text: p.quote,
      });
      const saved = await putArtifact(writer, {
        ...where,
        filename: p.revision + '.json',
        text: JSON.stringify(p),
      });
      const sync = performance.now();
      git(consumer, 'switch', '-q', 'main');
      if (p === next) commit(consumer, readFileSync(join(owner, 'rule.mjs'), 'utf8'));
      const syncMs = performance.now() - sync;
      for (const arm of ['copied', 'current', 'retrieval', 'record']) {
        git(consumer, 'switch', '-q', arm === 'current' ? 'main' : 'copied');
        const begin = performance.now(),
          offset = log.length;
        const threshold = (root) => Number(readFileSync(join(root, 'rule.mjs'), 'utf8').match(/>=(\d+)/)[1]);
        let choice = threshold(consumer),
          found = null;
        if (arm === 'record') {
          const r = await getArtifact(reader, { ...other, hash: saved });
          assert.equal(sha256(r.text), saved);
          choice = JSON.parse(r.text).limit;
        }
        if (arm === 'retrieval') {
          const results = contextHits(
            await reader.call('context_search', {
              query: 'Production refund requires review if amount',
              datapack_id: id,
              agent_id: AGENTS.judge,
              conversation_id: SERVICE_CONVERSATION,
              force_source: 'memory',
              limit: 5,
            }),
          );
          const values = results
            .filter((h) => h.agentId === agent)
            .map((h) => h.text.match(/>= (\d+) USD-cent/)?.[1])
            .filter(Boolean)
            .map(Number);
          hits.push(values);
          found = values[0] ?? null;
          choice = found ?? choice;
        }
        const attempt = (limit) => {
          const snap = snapshot(consumer);
          snap.files['rule.mjs'] = code({ ...p, limit });
          return execute(snap, p, { trusted: true }).status === 'pass';
        };
        const first = attempt(choice),
          final = first || attempt(threshold(owner));
        assert(final);
        const overhead = arm === 'current' ? syncMs : 0;
        rows.push({
          phase: p === old ? 'stable' : 'divergent',
          arm,
          choice,
          found,
          first,
          final,
          rounds: first ? 1 : 2,
          calls: log.length - offset,
          syncMs: overhead,
          elapsedMs: performance.now() - begin + overhead,
        });
      }
    }
    assert.equal(rows[4].first, false);
    assert(rows[5].first && rows[7].first);
    const report = {
      server,
      time: new Date().toISOString(),
      artifact,
      exit,
      revoked,
      recovered,
      recoveryMs,
      receipts,
      method,
      additions,
      checks,
      rows,
      hits,
      log,
      canaryLeaked: false,
    };
    assert(!JSON.stringify(report).includes(canary));
    if (args.includes('--save'))
      writeFileSync(args[args.indexOf('--save') + 1], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    process.stdout.write(JSON.stringify({ server, recoveryMs, rows }) + '\n');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
