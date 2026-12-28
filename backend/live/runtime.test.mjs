import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Journal } from '../journal.mjs';
import { attest, key } from '../policy.mjs';
import { LiveReview } from './runtime.mjs';

const future = '2100-01-01T00:00:00.000Z';
const scope = { tenant: 'gallery', datapack: 'files', rule: 'attachments' };
const tag = { ...scope, rule: 'exports' };
const base = {
  ...scope, actor: 'lead', revision: 'a', previous: null, source: 'operations',
  quote: 'Allow at most 700 bytes', unit: 'byte', op: '<=', limit: 700,
  from: '2001-01-01T00:00:00.000Z', until: null,
};
const smaller = { ...base, limit: 300, revision: 'b', previous: 'a', quote: 'Allow at most 300 bytes' };
const duration = {
  ...base, ...tag, unit: 'ms', op: '<', limit: 100, quote: 'Allow less than 100 ms',
};
const read = (id) => ({ op: 'get', id });
const put = (id, value, needs = [], version = 0, source = base) => ({
  op: 'put', id, version, needs,
  checks: [{ rule: source.rule, unit: source.unit, input: value, proposal: true, facts: { env: 'production' } }],
});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'court-live-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const database = join(dir, 'host.sqlite');
  const registry = [{ actor: 'lead', role: 'maintainer', scopes: [scope, tag],
    publicKey: publicKey.export({ format: 'pem', type: 'spki' }) }];
  const host = { database, scope, rules: [scope.rule, tag.rule], keys: registry };
  const handles = new Set();
  let now = Date.parse(future);
  const open = (config = host) => {
    const runtime = new LiveReview(config, { clock: () => now });
    handles.add(runtime);
    return runtime;
  };
  const append = (body, type = 'policy') => {
    const keys = new Map([['lead', { role: 'maintainer', scopes: registry[0].scopes.map(key), publicKey }]]);
    const journal = new Journal(database, body, keys);
    try {
      journal.append(attest(type, body, privateKey), journal.generation());
    } finally {
      journal.close();
    }
  };
  t.after(() => {
    for (const runtime of handles) runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, append, host, dir, privateKey, tick: (ms) => { now += ms; } };
}

test('empty journal abstains, a real append activates tracked work, new limits invalidate only affected cases', (t) => {
  const { open, append } = setup(t);
  const live = open();
  assert.equal(live.run(put('invoice', 400)).item.verdict, 'UNCHECKED');
  append(base);
  append(duration);
  assert.equal(live.run(read('invoice')).item.verdict, 'CLEAR');
  live.run(put('unrelated', 5, [], 0, duration));
  live.run(put('delivery', 5, ['invoice'], 0, duration));
  live.run(put('package', 5, ['delivery'], 0, duration));
  assert.deepEqual(live.run({ op: 'sync' }).evaluated, []);
  append(smaller);
  const result = live.run(read('package'));
  assert.deepEqual(result.evaluated, ['invoice']);
  assert.deepEqual(result.propagated, ['delivery', 'package']);
  assert.equal(result.item.verdict, 'CLEAR');
  assert.deepEqual(result.item.blockedBy, ['delivery']);
  assert.equal(live.run(read('invoice')).item.verdict, 'STOP');
  const repair = live.run(put('invoice', 290, [], 1));
  assert.equal(repair.item.state, 'satisfied');
  assert.equal(live.run(read('package')).item.state, 'satisfied');
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, []);
});

test('readiness detects a stale decision without updating the store or consuming a change', (t) => {
  const { open, host, append } = setup(t);
  const check = (config = host) => LiveReview.inspect(config, { clock: () => Date.parse(future) });
  assert.throws(() => check());
  assert.equal(existsSync(host.database), false);
  const live = open();
  assert.deepEqual(check().issues, ['missing_policy']);
  append(base);
  append(duration);
  const item = live.run(put('private-case-id', 450));
  assert.equal(check().ok, true);
  append(smaller);
  const before = readFileSync(host.database);
  const stale = check();
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.issues, ['stale_policy_index', 'replay_mismatch']);
  assert.equal(stale.mismatches, 1);
  assert.equal(stale.cursor, item.cursor);
  assert.equal(JSON.stringify(stale).includes('private-case-id'), false);
  assert.equal(JSON.stringify(stale).includes(base.quote), false);
  assert.deepEqual(readFileSync(host.database), before);
  const refreshed = live.run(read('private-case-id'));
  assert.equal(refreshed.item.verdict, 'STOP');
  assert.equal(refreshed.cursor, item.cursor + 1);
  assert.equal(check().ok, true);
  assert(check({ ...host, keys: [] }).issues.includes('unverified_authority'));
  assert.equal(check().ok, true);
});

test('readiness checks scope, policy overlaps, reverse links and change sequence gaps', (t) => {
  const { open, host, append } = setup(t);
  const live = open();
  const check = (config = host) => LiveReview.inspect(config, { clock: () => Date.parse(future) });
  append(base);
  append(duration);
  live.run(put('x', 4));
  live.run(put('y', 5, ['x']));
  assert.equal(check().ok, true);
  assert.deepEqual(check({ ...host, scope: { ...scope, tenant: 'other' } }).issues, ['missing_policy']);
  live.journal.db.exec("DELETE FROM live_links WHERE kind='case'");
  assert(check().issues.includes('damaged_index_or_cache'));
  live.run({ op: 'rebuild' });
  assert.equal(check().ok, true);
  live.journal.db.exec('DELETE FROM live_changes WHERE seq=1');
  assert.deepEqual(check().issues, ['damaged_change_log']);
  append({ ...base, revision: 'competing' });
  assert(check().issues.includes('ambiguous_policy'));
});

test('preserves state across processes, refuses stale updates, cycles and silent ID reuse', (t) => {
  const { open, append } = setup(t);
  append(base);
  const a = open(), b = open();
  a.run(put('a', 500, ['b']));
  assert.equal(b.run(read('a')).item.state, 'held');
  assert.throws(() => b.run(put('b', 456, ['a'])), /cycle/i);
  assert.equal(a.run(read('b')).item, null);
  b.run(put('b', 555));
  assert.equal(a.run(read('a')).item.state, 'satisfied');
  assert.throws(() => a.run(put('b', 900)), /stale/i);
  b.run({ op: 'drop', id: 'b', version: 1 });
  assert.equal(a.run(read('a')).item.state, 'held');
  assert.throws(() => a.run(put('b', 1)), /stale/i);
  assert.equal(b.run(read('b')).version, 2);
  a.close();
  b.close();
  const c = open();
  c.run(put('b', 42, [], 2));
  assert.equal(c.run(read('a')).item.state, 'satisfied');
});

test('effective time changes without a write, including same-verdict source replacements', (t) => {
  const { open, append, tick } = setup(t);
  const live = open();
  append(base);
  append({ ...smaller, from: '2100-01-01T00:00:01.000Z', until: '2100-01-01T00:00:03.000Z' });
  const before = live.run(put('equal', 300)).item;
  assert.equal(before.verdict, 'CLEAR');
  tick(999);
  assert.deepEqual(live.run({ op: 'sync' }).evaluated, []);
  tick(1);
  const after = live.run(read('equal'));
  assert.equal(after.item.verdict, 'CLEAR');
  assert.notEqual(after.item.receipt, before.receipt);
  assert.equal(after.changes[0].kind, 'evidence');
  tick(2000);
  assert.equal(live.run(read('equal')).item.verdict, 'UNCHECKED');
  tick(-3000);
  assert.equal(live.run(read('equal')).item.receipt, before.receipt);
});

test('isolates tenant, enforces scoped allowlist, revalidates authority and unit changes', (t) => {
  const { open, append, host } = setup(t);
  append(base);
  const live = open();
  const restricted = open({ ...host, keys: [] });
  const other = open({ ...host, scope: { ...scope, tenant: 'other' } });
  assert.throws(() => live.run({ ...put('x', 20), tenant: 'other' }));
  assert.throws(() => live.run(put('x', 20, [], 0, { ...base, rule: 'foreign' })));
  assert.equal(live.run(put('x', 20)).item.verdict, 'CLEAR');
  assert.equal(other.run(read('x')).item, null);
  assert.equal(other.run(put('x', 20)).item.verdict, 'UNCHECKED');
  assert.notEqual(restricted.run(read('x')).item.verdict, 'CLEAR');
  assert.equal(live.run(read('x')).item.verdict, 'CLEAR');
  append({ ...smaller, unit: 'ms' });
  assert.equal(live.run(read('x')).item.verdict, 'UNCHECKED');
});

test('atomic batches accept forward links, roll back stale edits and never invent absent cases', (t) => {
  const { open, append } = setup(t);
  const live = open();
  append(base);
  append(duration);
  assert.deepEqual(live.run({ op: 'list' }).items, []);
  const batch = (...edits) => live.run({ op: 'batch', edits });
  const first = batch(put('root', 30, ['later'], 0, duration), put('later', 706));
  assert.deepEqual(first.evaluated, ['later', 'root']);
  assert.equal(live.run(read('root')).item.state, 'held');
  assert.throws(() => batch(put('later', 4, [], 1), put('root', 0)), /Stale/);
  assert.equal(live.run(read('later')).item.version, 1);
  assert.equal(live.run({ op: 'sync' }).cursor, first.cursor);
  assert.throws(() => batch(put('new', 4), put('new', 5)), /Repeated/);
  assert.equal(live.run(read('new')).item, null);
  const page = live.run({ op: 'list', limit: 1 });
  assert.equal(page.next, 'later');
  assert.equal(live.run({ op: 'list', after: page.next }).items[0].id, 'root');
  const fix = live.run(put('later', 3, [], 1));
  const reader = open();
  const one = reader.run({ op: 'changes', after: first.cursor, limit: 1 });
  const two = reader.run({ op: 'changes', after: one.next });
  assert.equal(one.events[0].kind, 'verdict');
  assert.equal(two.events[0].kind, 'dependency');
  assert.equal(two.next, fix.cursor);
  assert.equal(reader.run({ op: 'changes', after: two.next }).events.length, 0);
  assert.throws(() => reader.run({ op: 'changes', after: two.next + 1 }), /ahead/);
});

test('handles simultaneous rules, missing facts, grants, expiry, conflicts, API exemptions and new policy IDs', (t) => {
  const { open, append, tick } = setup(t);
  const live = open();
  append(base);
  const grant = { ...scope, actor: base.actor, merchant: 'vendor', revision: base.revision,
    expected: false, from: future, until: '2100-01-01T00:00:02Z', reason: 'Vendor exception' };
  append(grant, 'grant');
  assert.equal(live.run(put('a', 1)).item.details[0].missing, 'merchant');
  const update = put('a', 1, [], 1);
  update.checks[0].facts.merchant = 'vendor';
  assert.equal(live.run(update).item.verdict, 'STOP');
  append({ ...grant, expected: true, reason: 'Conflicting exception' }, 'grant');
  assert.equal(live.run(read('a')).item.verdict, 'REVIEW');
  tick(2000);
  assert.equal(live.run(read('a')).item.verdict, 'CLEAR');
  const routing = { ...tag, unit: 'api', target: 'v2', actor: 'lead', client: 'old',
    source: 'api', quote: 'Use v2', from: future, until: null, previous: null, revision: 'api-7',
    expiry: '2100-01-01T00:00:03Z' };
  append(routing);
  const combined = put('two', 1);
  combined.checks.push({ rule: tag.rule, unit: 'api', facts: { visibility: 'public', client: 'old' },
    proposal: true, input: 'v1' });
  assert.equal(live.run(combined).item.verdict, 'UNCHECKED');
  tick(1000);
  assert.equal(live.run(read('two')).item.verdict, 'STOP');
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, []);
});

test('multi-parent propagation is deterministic and verification detects a broken index', (t) => {
  const { open, append } = setup(t);
  const live = open();
  append(base);
  append(duration);
  live.run({ op: 'batch', edits: [
    put('a', 499), put('b', 1, ['a'], 0, duration), put('c', 1, ['a'], 0, duration),
    put('d', 1, ['b', 'c'], 0, duration),
  ] });
  append(smaller);
  const delta = live.run(read('d'));
  assert.deepEqual(delta.item.blockedBy, ['b', 'c']);
  assert.deepEqual(delta.propagated, ['b', 'c', 'd']);
  assert.equal(delta.changes.length, 4);
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, []);
  live.journal.db.exec("DELETE FROM live_links WHERE kind='rule' AND target='a'");
  append({ ...base, previous: 'b', revision: 'c' });
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, ['a', 'b', 'c', 'd']);
  assert.deepEqual(live.run({ op: 'rebuild' }).mismatches, []);
  assert.equal(live.run(read('d')).item.state, 'satisfied');
});

test('verification catches missing or extraneous links before the next rule changes', (t) => {
  const { open, append } = setup(t);
  append(base);
  const live = open();
  live.run({ op: 'batch', edits: [put('a', 1), put('b', 2, ['a']), put('c', 3)] });
  const before = live.run({ op: 'sync' }).cursor;
  live.journal.db.exec("DELETE FROM live_links WHERE target='b' AND kind='case'");
  live.journal.db.exec("DELETE FROM live_links WHERE target='a' AND kind='rule'");
  live.journal.db.exec("UPDATE live_links SET source='other' WHERE target='c' AND kind='rule'");
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, ['a', 'b', 'c']);
  const rebuilt = live.run({ op: 'rebuild' });
  assert.deepEqual(rebuilt.mismatches, []);
  assert.equal(rebuilt.cursor, before);
  assert.equal(live.run(read('b')).item.state, 'satisfied');
});

test('rebuild repairs damaged cached results without changing submitted versions', (t) => {
  const { open, append } = setup(t);
  append(base);
  const live = open();
  const original = live.run(put('root', 800));
  const child = live.run(put('child', 20, ['root']));
  const db = live.journal.db;
  db.exec("UPDATE live_cases SET result=json_set(result,'$.state','satisfied') WHERE id='root'");
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, ['root']);
  const repaired = live.run({ op: 'rebuild' });
  assert.deepEqual(repaired.mismatches, []);
  assert.equal(repaired.cursor, child.cursor);
  assert.deepEqual(live.run(read('root')).item, original.item);
  db.exec("UPDATE live_cases SET result='{' WHERE id='child'");
  assert.deepEqual(live.run({ op: 'verify' }).mismatches, ['child']);
  assert.deepEqual(live.run({ op: 'rebuild' }).mismatches, []);
  assert.deepEqual(live.run(read('child')).item, child.item);
});

test('watch drains all pages at EOF including the last unterminated batch', (t) => {
  const { host, dir } = setup(t);
  const config = join(dir, 'host.json');
  writeFileSync(config, JSON.stringify(host));
  const input = [0, 1, 2].map((batch) => JSON.stringify({
    op: 'batch', edits: Array.from({ length: 204 }, (_, i) => put('job-' + batch + '-' + i, i)),
  })).join('\n');
  const result = spawnSync(process.execPath,
    [...process.execArgv, 'backend/live/cli.mjs', config, '--watch'],
    { input, encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].cursor, 0);
  assert.equal(lines.filter((r) => r.ok).at(-1).cursor, 612);
  const seq = lines.filter((r) => r.event).map((r) => r.event.seq);
  assert.equal(seq.length, 612);
  assert.deepEqual(seq, Array.from({ length: 612 }, (_, i) => i + 1));
});

test('a revoked grant cannot silently authorize the legacy plan or live review', (t) => {
  const { open, append, host, dir } = setup(t);
  append(base);
  const other = generateKeyPairSync('ed25519');
  const keys = new Map([['finance', { role: 'maintainer', scopes: [key(scope)], publicKey: other.publicKey }]]);
  const writer = new Journal(host.database, scope, keys);
  try {
    writer.append(attest('grant', {
      ...scope, actor: 'finance', revision: base.revision, merchant: 'vendor', expected: false,
      from: base.from, until: '2101-01-01T00:00:00Z', reason: 'exception',
    }, other.privateKey), writer.generation());
  } finally {
    writer.close();
  }
  assert.equal(open().run(put('vendor', 2)).item.verdict, 'UNCHECKED');
  const config = join(dir, 'host.json'), job = join(dir, 'job.json');
  writeFileSync(config, JSON.stringify(host));
  writeFileSync(job, JSON.stringify({
    op: 'plan', query: { known: future, event: future }, text: 'Production refund evidence upload cap 700 bytes',
  }));
  const result = spawnSync(process.execPath, [...process.execArgv, 'backend/review.mjs', config, job],
    { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).verdict, 'UNCHECKED');
});

test('persists across CLI sessions, rejects bad input without stopping the stream', (t) => {
  const { host, dir } = setup(t);
  const hostFile = join(dir, 'host.json');
  writeFileSync(hostFile, JSON.stringify(host));
  const run = (input, extra = []) => {
    const r = spawnSync(process.execPath, [...process.execArgv, 'backend/live/cli.mjs', hostFile, ...extra],
      { encoding: 'utf8', input, timeout: 10000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n').map((line) => JSON.parse(line));
  };
  const result = run(['{', 'x'.repeat(1048577), JSON.stringify(put('aa', 1)), JSON.stringify(read('aa'))].join('\n'));
  assert.equal(result[0].error, 'Invalid JSON');
  assert.equal(result[1].error, 'Request exceeds 1 MiB');
  assert.equal(result[2].item.verdict, 'UNCHECKED');
  assert.equal(result[3].changes.length, 0);
  const [ready, reply, change] = run(JSON.stringify(put('bb', 1)), ['--watch']);
  assert.equal(ready.ready, true);
  assert.equal(reply.version, 1);
  assert.equal(change.event.id, 'bb');
  assert.equal(run(JSON.stringify(read('aa')))[0].version, 1);
});

test('accepted legacy append reaches a running watcher, revoked keys cannot reuse a cached success',
  { timeout: 20000 }, async (t) => {
    const { host, dir, privateKey } = setup(t);
    const config = join(dir, 'host.json'), file = join(dir, 'job.json');
    writeFileSync(config, JSON.stringify(host));
    const { spawn } = await import('node:child_process');
    const { createInterface } = await import('node:readline');
    const child = spawn(process.execPath, [...process.execArgv, 'backend/live/cli.mjs', config, '--watch']);
    t.after(() => child.kill());
    const input = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await input.next()).value);
    assert.equal((await next()).ready, true);
    child.stdin.write(JSON.stringify(put('live', 220)) + '\n');
    assert.equal((await next()).item.verdict, 'UNCHECKED');
    assert.equal((await next()).event.seq, 1);
    writeFileSync(file, JSON.stringify({ op: 'append', signed: attest('policy', base, privateKey), generation: 0 }));
    const writer = spawnSync(process.execPath, [...process.execArgv, 'backend/review.mjs', config, file],
      { encoding: 'utf8', timeout: 8000 });
    assert.equal(writer.status, 0, writer.stderr);
    assert.deepEqual(JSON.parse(writer.stdout), { inserted: true });
    const changed = await next();
    assert.equal(changed.event.verdict, 'CLEAR');
    assert.equal(changed.event.seq, 2);
    writeFileSync(config, JSON.stringify({ ...host, keys: [] }));
    assert.equal((await next()).event.verdict, 'UNCHECKED');
    child.stdin.end();
  });

test('no implicit approval for unsupported inputs, incomplete facts, contradictory revisions or invalid edits', (t) => {
  const { open, append } = setup(t);
  const live = open();
  const money = { ...base, op: '>=', unit: 'USD-cent', quote: 'Approval from 700 cents' };
  append(money);
  const job = put('money', 700, [], 0, money);
  assert.equal(live.run(job).item.details[0].missing, 'currency');
  job.checks[0].facts.currency = 'USD';
  job.version++;
  assert.equal(live.run(job).item.verdict, 'CLEAR');
  job.version++;
  delete job.checks[0].proposal;
  assert.equal(live.run(job).item.verdict, 'UNCHECKED');
  append({ ...money, revision: 'competing', limit: 800, quote: 'Approval from 800 cents' });
  assert.equal(live.run(read('money')).item.verdict, 'REVIEW');
  for (const bad of [-1, 1.4, '42', Number.MAX_SAFE_INTEGER + 1, null])
    assert.throws(() => live.run(put('bad', bad)), /Invalid/);
  assert.throws(() => live.run({ ...job, event: future }), /Invalid/);
  assert.throws(() => live.run({ op: 'put', id: 'empty', version: 0, checks: [] }), /Invalid/);
});
