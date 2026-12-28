import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Journal } from './journal.mjs';
import { attest, key, cents, closure, evaluate, decide } from './policy.mjs';
import { audit, execute, probes } from './proof.mjs';
import { packs, after } from './fixtures.mjs';
const [old, p] = packs()[0];
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const start = () =>
  new Journal(':memory:', p, new Map([['owner', { publicKey, scopes: [key(p)], role: 'maintainer' }]]));
const query = {
  caseId: 'one',
  event: after,
  known: '2099-01-01T00:00:00Z',
  input: 300000,
  proposal: false,
  facts: { currency: 'USD', env: 'production' },
};
test('exact amounts, missing context, end-exclusive exception', () => {
  assert.equal(cents('3417.89'), 341789);
  for (const x of ['-1', '3.001', '1e3', '9007199254740993']) assert.throws(() => cents(x));
  assert.equal(evaluate(p, { env: 'production' }, after, 300000).missing, 'currency');
  assert.equal(evaluate(p, { env: 'production', currency: 'EUR' }, after, 300000).reason, 'outside');
  const v = packs()[3][0],
    facts = { visibility: 'public', client: v.client };
  assert.equal(evaluate(v, facts, v.from, 'v1').reason, 'exception');
  assert.equal(evaluate(v, facts, v.expiry, 'v1').expected, false);
  assert.equal(evaluate(v, { visibility: 'internal' }, v.expiry, 'v1').reason, 'outside');
  assert.equal(evaluate(v, { visibility: 'public' }, v.expiry, 'v1').missing, 'client');
  assert.equal(evaluate(v, facts, v.expiry, 'v3').reason, 'unknown version');
});
test('policy read tolerates out of order delivery, retains historical cutoffs', () => {
  const j = start();
  const a = { signed: attest('policy', old, privateKey), seen: old.from },
    b = { signed: attest('policy', p, privateKey), seen: after };
  assert.equal(decide([b, a], query, j.keys, p).verdict, 'STOP');
  assert.equal(decide([b, a], { ...query, known: old.from }, j.keys, p).verdict, 'CLEAR');
  assert.equal(decide([b, { ...a, seen: '2026-12-14T00:00:00Z' }], query, j.keys, p).verdict, 'STOP');
  j.close();
});
test('preview and append treat the same signed grant as a no-op', (t) => {
  const j = start();
  t.after(() => j.close());
  j.append(attest('policy', p, privateKey), 0);
  const grant = attest('grant', {
    tenant: p.tenant, rule: p.rule, datapack: p.datapack, actor: p.actor, revision: p.revision,
    merchant: 'east', expected: false, reason: 'pilot', from: p.from, until: '2099-01-01T00:00:00Z',
  }, privateKey);
  const q = { ...query, facts: { ...query.facts, merchant: 'east' } };
  assert(j.append(grant, 1));
  const { generation, changes: [change] } = j.preview(grant, [q]);
  assert.deepEqual(change.after, change.before);
  assert.equal(j.append(grant, generation), false);
  assert.equal(j.query(q).binding, change.after.binding);
});
test('API proof exercises the signed target and only applicable exception boundaries', () => {
  const api = { ...packs()[3][0], target: 'v3' };
  const facts = { visibility: 'public', client: 'other' };
  assert.equal(evaluate(api, facts, api.from, 'v3').expected, true);
  assert.equal(evaluate(api, facts, api.from, 'v4').reason, 'unknown version');
  assert.equal(probes(api).filter((r) => r.want === true && r.value === api.target).length, 2);
  const check = (source) => execute({ files: { 'rule.mjs': source } }, api, { trusted: true });
  assert.equal(check('export const check=()=>false').status, 'fail');
  assert.equal(check("export const check=x=>x==='v3'").status, 'pass');
  for (const policy of [
    { ...api, client: 'normal', until: api.expiry },
    { ...api, expiry: '2020-01-01T00:00:00Z' },
  ]) {
    const rows = probes(policy);
    assert(rows.some((r) => r.want === true));
    assert(rows.every((r) => typeof r.want === 'boolean'));
  }
});
test('stale policy and invalid signatures cannot authorize work', async () => {
  const j = start();
  const a = attest('policy', old, privateKey),
    b = attest('policy', p, privateKey);
  assert.equal(j.preview(a, [query]).generation, 0);
  assert(j.append(a, 0));
  assert.throws(() => j.append(b, 0), /Stale/);
  const t = j.claim('one', {}, 1);
  assert(j.finish('one', t, 'CLEAR'));
  assert(j.append(b, 1));
  assert.equal(await j.deliver('one', {}, () => true), 'hold');
  const prior = j.query(query);
  assert.equal(prior.verdict, 'STOP');
  j.keys.clear();
  assert.equal(j.query(query).verdict, 'UNCHECKED');
  assert.throws(() => j.append(b, 2), /Untrusted/);
  j.close();
});
test('revoking only the author of a replacement cannot restore an earlier CLEAR', (t) => {
  const j = start();
  t.after(() => j.close());
  const other = generateKeyPairSync('ed25519');
  j.keys.set('other', { role: 'maintainer', publicKey: other.publicKey, scopes: [key(p)] });
  j.append(attest('policy', old, privateKey), 0);
  const initial = j.query(query);
  assert.equal(initial.verdict, 'CLEAR');
  j.append(attest('policy', { ...p, actor: 'other' }, other.privateKey), 1);
  assert.equal(j.query(query).verdict, 'STOP');
  j.keys.delete('other');
  const revoked = j.query(query);
  assert.equal(revoked.invalid.length, 1);
  assert.equal(revoked.verdict, 'UNCHECKED');
  assert.equal(revoked.expected, undefined);
  assert.notEqual(revoked.binding, initial.binding);
  assert.equal(revoked.reused, false);
  assert.equal(j.query(query).reused, true);
});
test('each missing fact can be answered from the previous resume result exactly once', (t) => {
  const j = start();
  t.after(() => j.close());
  j.append(attest('policy', p, privateKey), 0);
  const q = { ...query, facts: {} };
  const answer = (r, value) => attest('answer', {
    tenant: p.tenant, rule: p.rule, datapack: p.datapack, actor: p.actor,
    checkpoint: r.binding, field: r.missing, value,
  }, privateKey);
  const first = j.query(q);
  assert.equal(first.missing, 'env');
  const next = j.resume(q, answer(first, 'production')).result;
  assert.equal(next.missing, 'currency');
  const updated = { ...q, facts: { env: 'production' } };
  const usd = answer(next, 'USD');
  const completed = j.resume(updated, usd);
  assert.equal(completed.result.verdict, 'STOP');
  assert.equal(completed.reused, false);
  assert.equal(j.resume(updated, usd).reused, true);
  assert.throws(() => j.resume(updated, answer(next, 'EUR')), /conflicting/);
});
test('failed lookups and permission changes before sending leave a job retryable', async (t) => {
  const j = start();
  t.after(() => j.close());
  assert(j.finish('retry', j.claim('retry', {}, 0), 'STOP'));
  const rows = [];
  const remote = { lookup: async () => rows, send: async (r) => rows.push(r) };
  await assert.rejects(() => j.deliver('retry', {
    lookup: async () => { throw Error('offline'); },
  }, () => true), /offline/);
  assert.equal(j.job('retry').state, 'pending');
  let checks = 0;
  assert.equal(await j.deliver('retry', remote, () => ++checks === 1), 'hold');
  assert.equal(j.job('retry').state, 'pending');
  assert.equal(await j.deliver('retry', remote, () => ({ approved: false })), 'hold');
  assert.equal(rows.length, 0);
  const results = await Promise.all([1, 2].map(() => j.deliver('retry', remote, () => true)));
  assert(results.includes('verified'));
  assert.equal(rows.length, 1);
  assert.equal(j.job('retry').state, 'verified');
});
test('ambiguous delivery never resends, changed intent and duplicate receipts fail closed', async () => {
  const j = start();
  const token = j.claim('one', {}, 0);
  assert.equal(j.claim('one', {}, 0), null);
  assert.throws(() => j.claim('one', { change: true }, 0));
  assert(j.finish('one', token, 'STOP'));
  let sends = 0,
    rows = [];
  const remote = {
    lookup: async () => rows,
    send: async (r) => {
      sends++;
      rows = [r];
      throw Error('lost');
    },
  };
  await assert.rejects(() => j.deliver('one', remote, () => true), /lost/);
  const receipt = rows[0];
  for (const set of [[], [receipt, receipt], [{ ...receipt, verdict: 'CLEAR' }]]) {
    rows = set;
    assert.equal(await j.deliver('one', remote, () => true), 'hold');
  }
  rows = [receipt];
  assert.equal(await j.deliver('one', remote, () => false), 'hold');
  assert.equal(await j.deliver('one', remote, () => true), 'verified');
  assert.equal(sends, 1);
  j.close();
});
test('chain binds source, code and helper. No execution by default', () => {
  const d = JSON.parse(readFileSync(new URL('../docs/contextcon/replay/proofs.json', import.meta.url)));
  assert(audit(d.entries, d.root));
  assert.throws(() => execute(d.entries[0].snapshot, p));
  for (const change of [
    (x) => (x.snapshot.files['helper.mjs'] = ''),
    (x) => (x.source.quote = 'wrong'),
    (x) => (x.rows[0].want = !x.rows[0].want),
  ]) {
    const altered = structuredClone(d.entries);
    change(altered[0]);
    assert.throws(() => audit(altered, d.root));
  }
  assert.deepEqual(
    closure(
      [
        ['a', 'b'],
        ['b', 'a'],
        ['x', 'c'],
      ],
      ['a'],
    ),
    ['a', 'b'],
  );
});
import { interpret } from './clauses.mjs';
test('restricted clauses retain offsets, units, polarity and gaps', () => {
  const rules = packs()
    .slice(0, 3)
    .map((x) => x[1]);
  const read = (text) => interpret(text, rules);
  assert.equal(read('Production refunds require approval at least $2500 USD').verdict, 'CLEAR');
  assert.equal(read('Production refunds require approval above $2500 USD').clauses[0].witness, 250000);
  assert.equal(read('Production refunds reject approval above $2500 USD').verdict, 'UNCHECKED');
  assert.equal(read('Production refund evidence upload cap 10 MiB').verdict, 'STOP');
  assert.equal(read('Production refund evidence upload cap 9 MB').verdict, 'CLEAR');
  assert.equal(read('Production export link valid for less than fifteen minutes').verdict, 'CLEAR');
  assert.equal(read('Production export link valid for less than 901 seconds').verdict, 'STOP');
  const text = 'Production export link valid for less than 900 seconds; session timeout 9 minutes';
  const result = read(text);
  assert.equal(result.verdict, 'UNCHECKED');
  assert.equal(result.unresolved, 1);
  assert.equal(text.slice(result.clauses[1].offset), result.clauses[1].quote);
});
