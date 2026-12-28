import { Journal } from './journal.mjs';
import { attest, key } from './policy.mjs';
import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { packs, after, init, commit, code } from './fixtures.mjs';
import { snapshot, execute } from './proof.mjs';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const [old, p] = packs()[0];
const self = fileURLToPath(import.meta.url);
const q = {
  caseId: 'purchase',
  facts: { merchant: 'east', env: 'production', currency: 'USD' },
  event: after,
  known: '2099-01-01T00:00:00Z',
  input: 400000,
  proposal: false,
};
const open = (d) =>
  new Journal(
    join(d, 'db'),
    p,
    new Map(
      ['owner', 'reviewer'].map((actor) => [
        actor,
        { role: 'maintainer', publicKey: createPublicKey(readFileSync(join(d, actor))), scopes: [key(p)] },
      ]),
    ),
  );
const output = (x) => process.stdout.write(JSON.stringify(x) + '\n');
if (process.argv[2] === 'worker') {
  const d = process.argv[3],
    actor = process.argv[4],
    j = open(d);
  if (actor === 'interrupt') {
    assert.equal(j.query(q).verdict, 'CLEAR');
    process.exit(74);
  }
  if (actor === 'resume') output(j.query(q));
  else {
    try {
      output({ won: j.append(JSON.parse(readFileSync(join(d, actor + '.json'))), 1) });
    } catch (error) {
      if (error.message !== 'Stale preview') throw error;
      output({ won: false, refresh: j.query(q).verdict });
    }
  }
  j.close();
} else {
  const d = mkdtempSync(join(tmpdir(), 'court-handoff-'));
  try {
    const owners = ['owner', 'reviewer'].map((actor) => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      writeFileSync(join(d, actor), publicKey.export({ type: 'spki', format: 'pem' }));
      writeFileSync(join(d, actor + '.json'), JSON.stringify(attest('policy', { ...p, actor }, privateKey)));
      return privateKey;
    });
    const j = open(d);
    j.append(attest('policy', old, owners[0]), 0);
    const before = j.query(q).verdict;
    const oldToken = j.claim('prior', q, 1);
    assert(j.finish('prior', oldToken, before));
    const race = await Promise.all(
      ['owner', 'reviewer'].map(async (actor) =>
        JSON.parse((await promisify(execFile)(process.execPath, [self, 'worker', d, actor])).stdout),
      ),
    );
    assert.equal(race.filter((x) => x.won).length, 1);
    assert.equal(race.find((x) => !x.won).refresh, 'STOP');
    const remote = [],
      provider = {
        lookup: async (id) => remote.filter((x) => x.effect === id),
        send: async (x) => remote.push(x),
      };
    const stale = await j.deliver('prior', provider, () => true);
    assert.equal(stale, 'hold');
    const next = j.claim('revised', q, 2);
    assert(j.finish('revised', next, j.query(q).verdict));
    const publication = await j.deliver('revised', provider, () => true);
    assert.equal(publication, 'verified');
    j.append(
      attest(
        'grant',
        {
          actor: 'owner',
          tenant: p.tenant,
          datapack: p.datapack,
          rule: p.rule,
          revision: p.revision,
          merchant: 'east',
          from: after,
          until: '2026-12-19T00:00:00Z',
          expected: false,
          reason: 'test',
        },
        owners[0],
      ),
      2,
    );
    const child = (mode) => spawnSync(process.execPath, [self, 'worker', d, mode], { encoding: 'utf8' });
    const exit = child('interrupt').status;
    assert.equal(exit, 74);
    const resumed = JSON.parse(child('resume').stdout);
    assert(resumed.reused);
    assert.deepEqual(resumed, j.query(q));
    assert.equal(remote.length, 1);
    j.close();
    const repo = join(d, 'case');
    init(repo);
    const traces = [code(p), code(p).replace('x>=250000', '250000<=x'), code(p, true)].map((src) => {
      commit(repo, src);
      return execute(snapshot(repo), p, { trusted: true });
    });
    assert.deepEqual(
      traces.map((t) => t.status),
      ['pass', 'pass', 'fail'],
    );
    assert.equal(new Set(traces.map((t) => t.test)).size, 1);
    assert.equal(new Set(traces.map((t) => t.receipt)).size, 3);
    const result = {
      time: new Date().toISOString(),
      before,
      race,
      stale,
      publication,
      provider: 'array test double',
      effects: remote.length,
      exit,
      resumed,
      traces,
    };
    if (process.argv[2])
      writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    output(result);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
