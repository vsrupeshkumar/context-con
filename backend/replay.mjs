import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { attest, key, decide, plan, closure } from './policy.mjs';
import { Journal } from './journal.mjs';
import { packs, code, init, commit, after } from './fixtures.mjs';
import { execute, snapshot, audit, releasePair, git } from './proof.mjs';
import { fileURLToPath } from 'node:url';
const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const out = (x) => process.stdout.write(JSON.stringify(x) + '\n');
const amount = Number(args[args.indexOf('--cents') + 1] ?? 250000);
const policies = packs(args.includes('--cents') ? amount : 250000);
function proofs(work) {
  const entries = [];
  for (const pair of policies) {
    const [initial, next] = pair,
      root = join(work, initial.rule);
    init(root);
    commit(root, code(initial));
    const run = (p, previous = null) => {
      const item = execute(snapshot(root), p, {
        trusted: true,
        previous,
        parent: entries.at(-1)?.receipt ?? null,
        actor: 'fixture-runner',
      });
      entries.push(item);
      return item;
    };
    assert.equal(run(initial).status, 'pass');
    if (next) {
      const stale = run(next, initial);
      assert.equal(stale.status, 'outdated');
      commit(root, code(next, true));
      const first = run(next, initial);
      assert(['fail', 'outdated'].includes(first.status));
      commit(root, code(next));
      const fixed = run(next, initial);
      assert.equal(fixed.status, 'pass');
      assert.equal(stale.test, first.test);
      assert.equal(first.test, fixed.test);
    }
  }
  return entries;
}
function authority(work) {
  const [old, p] = policies[0],
    db = join(work, 'private.sqlite');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keys = new Map([['owner', { role: 'maintainer', publicKey, scopes: [key(p)] }]]);
  const sign = (type, body) => attest(type, body, privateKey);
  const open = () => new Journal(db, p, keys);
  let j = open();
  const q = {
    caseId: 'refund',
    input: p.limit,
    proposal: false,
    facts: { env: 'production', currency: 'USD' },
    event: '2026-12-15T00:00:00Z',
    known: '2099-01-01T00:00:00Z',
  };
  const first = sign('policy', old),
    next = sign('policy', p);
  j.append(first, 0);
  const preview = j.preview(next, [q]);
  assert.equal(j.generation(), 1);
  const before = j.query(q);
  assert.equal(before.verdict, 'CLEAR');
  j.append(next, preview.generation);
  assert.equal(j.append(next, 1), false);
  const now = j.query(q);
  assert.equal(now.verdict, 'STOP');
  const history = j.history();
  const late = decide([...history].reverse(), q, keys, p);
  assert.equal(late.verdict, 'STOP');
  const altered = structuredClone(next);
  altered.body.limit++;
  assert.throws(() => j.append(altered, 2));
  const peer = sign('policy', { ...p, revision: 'R17.other', limit: 500000, quote: old.quote });
  assert.throws(() => j.append(peer, 1), /Stale/);
  const conflict = decide(
    [...history, { signed: peer, seen: after }, { signed: altered, seen: after }],
    q,
    keys,
    p,
  );
  assert.equal(conflict.verdict, 'REVIEW');
  assert.equal(conflict.invalid.length, 1);
  const grant = {
    tenant: p.tenant,
    datapack: p.datapack,
    rule: p.rule,
    revision: p.revision,
    actor: 'owner',
    merchant: 'east',
    expected: false,
    from: after,
    until: '2026-12-16T00:00:00Z',
    reason: 'pilot',
  };
  j.append(sign('grant', grant), 2);
  const held = j.query(q);
  assert.equal(held.question, 'What is the merchant?');
  const answer = sign('answer', {
    tenant: p.tenant,
    datapack: p.datapack,
    rule: p.rule,
    actor: 'owner',
    checkpoint: held.binding,
    field: 'merchant',
    value: 'east',
  });
  const resumed = j.resume(q, answer);
  j.close();
  j = open();
  assert(j.query(q).reused);
  assert(j.resume(q, answer).reused);
  const scoped = { ...q, facts: { ...q.facts, merchant: 'east' } };
  const states = [
    resumed.result,
    j.query(scoped),
    j.query({ ...scoped, event: grant.until }),
    j.query({ ...q, facts: { ...q.facts, merchant: 'west' } }),
  ].map((x) => x.verdict);
  j.append(sign('grant', { ...grant, expected: true }), 3);
  states.push(j.query(scoped).verdict);
  assert.deepEqual(states, ['CLEAR', 'CLEAR', 'STOP', 'STOP', 'REVIEW']);
  const mixed = plan([before, held]);
  assert.equal(mixed.verdict, 'UNCHECKED');
  const counterfactuals = [[first, first], [first], [], [next], [next, first], [next, peer]].map(
    (group) =>
      decide(
        group.map((signed) => ({ signed, seen: after })),
        q,
        keys,
        p,
      ).verdict,
  );
  assert.deepEqual(counterfactuals, ['CLEAR', 'CLEAR', 'UNCHECKED', 'STOP', 'STOP', 'REVIEW']);
  j.close();
  return {
    preview,
    before,
    now,
    late,
    conflict,
    states,
    question: held.question,
    mixed,
    counterfactuals,
    dirty: closure(
      [
        ['R17', 'summary'],
        ['summary', 'uploader'],
        ['T09', 'link'],
      ],
      ['R17'],
    ),
  };
}
function recalls(work) {
  const [old, p] = policies[0],
    links = [],
    results = [];
  for (const [i, src] of [
    code(old),
    code(p, true),
    code(p),
    null,
    'throw Error("offline");export const check=()=>true',
  ].entries()) {
    const root = join(work, 'consumer' + i);
    init(root);
    commit(root, src);
    const observed = execute(snapshot(root), p, { trusted: true, previous: old });
    const row = { before: observed };
    if (['fail', 'outdated'].includes(observed.status)) {
      commit(root, code(p));
      const proof = execute(snapshot(root), p, { trusted: true, previous: old, parent: observed.receipt });
      assert.equal(proof.test, observed.test);
      assert.equal(proof.status, 'pass');
      row.after = proof;
      links.push({ root, proof, policy: p });
    }
    results.push(row);
  }
  assert.deepEqual(
    results.map((r) => r.before.status),
    ['outdated', 'fail', 'pass', 'unbound', 'unrunnable'],
  );
  const approval = links.map((x) => x.proof.receipt);
  assert(releasePair(links, approval));
  assert(!releasePair([{ ...links[0], policy: old }, links[1]], approval));
  for (const l of links) {
    writeFileSync(join(l.root, 'helper.mjs'), 'export const identity=x=>!x');
    assert.throws(() => snapshot(l.root), /Dirty/);
    git(l.root, 'restore', 'helper.mjs');
    assert(releasePair(links, approval));
  }
  commit(links[1].root, code(p), 'export const identity=x=>!x');
  assert(!releasePair(links, approval));
  return results;
}
function reproduce(data) {
  audit(data.entries, data.root);
  for (const item of data.entries) {
    const previous = data.entries.find((e) => e.source.revision === item.source.previous)?.source;
    const run = execute(item.snapshot, item.source, {
      trusted: true,
      actor: item.actor,
      previous,
      parent: item.parent,
    });
    assert.deepEqual(run.rows, item.rows);
    assert.equal(run.status, item.status);
  }
  return data.root;
}
if (args[0] === '--replay-trusted') {
  out({ verified: reproduce(JSON.parse(readFileSync(args[1], 'utf8'))) });
} else {
  const dir = mkdtempSync(join(tmpdir(), 'court-lab-'));
  try {
    const entries = proofs(dir),
      root = entries.at(-1).receipt;
    const data = {
      backend: 'local Git and SQLite',
      time: new Date().toISOString(),
      root,
      entries,
      authority: authority(dir),
      recalls: recalls(dir),
    };
    const file = join(dir, 'replay.json');
    writeFileSync(file, JSON.stringify(data));
    assert.equal(JSON.parse(execFileSync(process.execPath, [self, '--replay-trusted', file])).verified, root);
    if (args.includes('--save'))
      writeFileSync(args[args.indexOf('--save') + 1], JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    for (const p of entries)
      out({
        revision: p.source.revision,
        status: p.status,
        failed: p.rows.filter((r) => r.want !== r.got).map((r) => r.value),
        approval: p.approval,
        receipt: p.receipt,
      });
    out({ root, verified: entries.length, authority: data.authority.states });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
