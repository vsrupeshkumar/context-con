/** Code held to a decision by running it. Every case here starts real Node processes on a real git repository. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bindingsIn } from '../../src/code/binding';
import { exitFor, proofWords, prove, type Proof } from '../../src/code/prove';
import { boundIn, codeFiles, oldFigures, testFor, writeTests } from '../../src/code/repo';
import { probes, readRule } from '../../src/code/rule';
import { runCode } from '../../src/code/run';
import { fileProofs, proofHistory } from '../../src/meko/codeProof';
import { openDatapack } from '../../src/meko/desk';
import { InMemoryMeko } from '../../src/meko/inMemory';
import { amendRecord, type DecisionOnRecord } from '../../src/meko/record';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
function repo(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'prove-')));
  made.push(dir);
  execFileSync('git', ['init', '-q', dir]);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const at = '2026-12-10';
const d = (text: string, id = 'R17'): DecisionOnRecord => ({ id, text, source: 'confluence' });
const V1 = d('Refunds of at least $5,000 require a second approval in production.');
const V2 = 'Refunds of at least $2,500 require a second approval in production.';
const amended = amendRecord([V1], { kind: 'amend', id: 'R17', text: V2 }, new Date('2026-12-08'));
const run = async (files: Record<string, string>, record: DecisionOnRecord[]): Promise<Proof[]> => {
  const { root, files: all } = codeFiles(repo(files));
  return prove(root, boundIn(all), record, at);
};
const variant = (name: string) =>
  readFileSync(
    resolve(import.meta.dirname, `../../benchmarks/contextcon/fixtures/refund-service/variants/${name}.ts`),
    'utf8',
  ).replace('export function', '// @decision R17 needsSecondApproval(cents, env)\nexport function');

describe('reading a decision as one limit', () => {
  const read = (text: string) => readRule(d(text));
  it.each([
    [V2, { figure: { value: 2500, kind: 'usd' }, op: '>=', environment: 'production' }],
    ['Refunds over $10,000 require finance approval.', { figure: { value: 10000, kind: 'usd' }, op: '>' }],
    ['Discounts must not exceed 20%.', { figure: { value: 20, kind: 'percent' }, op: '>' }],
    ['Refund batches are capped at 100 refunds.', { figure: { value: 100, kind: 'count' }, op: '<=' }],
    ['Refund records are kept for 7 years.', { figure: { value: 84, kind: 'months' }, op: null }],
    ['The session timeout is 15 minutes.', { figure: { value: 900, kind: 'time' }, op: null }],
    ['Passwords must be at least 12 characters.', { figure: { value: 12, kind: 'count' }, op: '>=' }],
  ])('%s', (text, rule) => expect(read(text).rule).toMatchObject(rule));
  it.each([
    ['Refunds of at least $2,500 and under $9,000 require a second approval.', 'more than one figure'],
    ['Refunds of at least $2,500 require approval, except for gift cards.', 'exception'],
    ['Refunds need a second approval.', 'no figure'],
    ['Uploads are limited to 25 MB.', 'two numbers of bytes'],
    ['Refunds over $500 need approval. Chargebacks never do.', 'more than one thing'],
    ['Maybe refunds over $500 should probably need approval.', 'not firm'],
  ])('refuses: %s', (text, why) => expect(read(text).problem).toContain(why));
  it('does not read a stale or restricted decision', () => {
    expect(readRule({ ...V1, stale: true }).rule).toBeNull();
    expect(readRule({ ...V1, restricted: true }).rule).toBeNull();
  });
  it('tries both sides of every limit, and a round amount between them', () => {
    const p = probes([250000, 500000], 'cents');
    expect(p.between).toEqual([300000]);
    for (const n of [249999, 250000, 250001, 300000, 499999, 500000, 500001]) expect(p.points).toContain(n);
  });
});

describe('the line that ties code to a decision', () => {
  const one = (l: string) => bindingsIn('a.ts', l)[0];
  it('reads an answer, its opposite, an object argument and a value', () => {
    expect(one('// @decision R17 needs(cents, env)')!.binding).toMatchObject({ decision: 'R17', call: 'needs(cents, env)', given: 'cents', kind: 'answer' }); // prettier-ignore
    expect(one(' * @decision R17 !ok({ total: cents, currency: "usd" })')!.binding.given).toBe('cents');
    expect(one('/** @decision R30 RETENTION = years */')!.binding).toMatchObject({ call: 'RETENTION', given: 'years', kind: 'value' }); // prettier-ignore
  });
  it('says so when it is not told what the amount is, and ignores prose', () => {
    expect(one('// @decision R17 needs(amt)')!.problem).toContain('has to pass one of');
    expect(one('// @decision R17 needs(cents, days)')!.problem).toContain('not cents and days');
    expect(one('// See the @decision line below.')).toBeUndefined();
  });
});

describe('code that was right when the decision was made', () => {
  it('holds, then is out of date once the decision changes, then holds again when repaired', async () => {
    const [before] = await run({ 'src/refund.ts': variant('unchanged') }, [V1]);
    expect([before!.outcome, before!.problem]).toEqual(['holds', null]);
    const [after] = await run({ 'src/refund.ts': variant('unchanged') }, amended);
    expect(after).toMatchObject({
      outcome: 'outdated',
      decision: { id: 'R17.v2' },
      follows: { id: 'R17', until: '2026-12-08' },
      witness: { words: '$3,000', want: true, got: false },
    });
    expect(proofWords(after!)).toContain('The code still follows R17, in force until 2026-12-08: from $5,000 in production.'); // prettier-ignore
    const [fixed] = await run({ 'src/refund.ts': variant('compliant') }, amended);
    expect(fixed!.outcome).toBe('holds');
    expect(new Set([before!.receipt, after!.receipt, fixed!.receipt]).size).toBe(3);
  });

  it('tells a near miss from code that is out of date, and never passes what did not run', async () => {
    const of = async (name: string) => (await run({ 'src/refund.ts': variant(name) }, amended))[0]!;
    const [off, env, broken, refactored] = await Promise.all(
      ['equality-missed', 'wrong-environment', 'does-not-load', 'refactored'].map(of),
    );
    expect([off!.outcome, off!.witness!.words]).toEqual(['wrong', '$2,500']);
    expect(env!.outcome).toBe('wrong');
    expect(broken!.outcome).toBe('not-run');
    expect(broken!.problem).toBeTruthy();
    expect(refactored!.outcome).toBe('holds');
    expect([exitFor([off!]), exitFor([broken!]), exitFor([refactored!]), exitFor([])]).toEqual([2, 4, 0, 4]);
  });

  it('follows a value, an opposite answer and an import without an extension', async () => {
    const record = [
      ...amendRecord([d('Refund records are kept for 7 years.', 'R30')], { kind: 'amend', id: 'R30', text: 'Refund records are kept for 10 years.' }, new Date('2026-12-08')), // prettier-ignore
      d('Discounts must not exceed 20%.', 'R9'),
    ];
    const proofs = await run(
      {
        'src/keep.ts': '// @decision R30 KEEP_YEARS = years\nexport const KEEP_YEARS = 7;\n',
        'src/limits.ts': 'export const MAX = 20;\n',
        'src/discount.ts':
          "import { MAX } from './limits';\n// @decision R9 !allowed({ percent })\nexport const allowed = (x: { percent: number }): boolean => x.percent <= MAX;\n",
      },
      record,
    );
    const by = Object.fromEntries(proofs.map((p) => [p.binding.file, p]));
    expect(by['src/discount.ts']!.outcome).toBe('holds');
    // The limit is in the other file, so the result is tied to both.
    expect(Object.keys(by['src/discount.ts']!.sources)).toEqual(['src/discount.ts', 'src/limits.ts']);
    expect(by['src/keep.ts']).toMatchObject({ outcome: 'outdated', witness: { want: 10, got: 7 } });
  });

  it('asks a person when the decision ended, and says when there is none', async () => {
    const code = { 'a.ts': '// @decision R17 f(cents)\nexport const f = (c: number) => c >= 500000;\n' };
    const gone = amendRecord([V1], { kind: 'withdraw', id: 'R17' }, new Date('2026-12-08'));
    const [ended] = await run(code, gone);
    expect([ended!.outcome, exitFor([ended!])]).toEqual(['ended', 3]);
    const [none] = await run(code, []);
    expect(none!.problem).toBe('there is no decision R17 on record');
  });

  it('does not accept an answer that is neither yes nor no', async () => {
    const [p] = await run({ 'a.ts': '// @decision R17 f(cents)\nexport const f = (c: number) => c >= 500000 || undefined;\n' }, [V1]); // prettier-ignore
    expect(p).toMatchObject({ outcome: 'not-run', problem: 'it does not answer with true or false' });
  });
});

describe('running somebody else’s code', () => {
  const go = (body: string, ms?: number) => {
    const dir = repo({ 'a.mjs': `${body}\nexport const f = () => true;\n` });
    return runCode(dir, join(dir, 'a.mjs'), 'f()', [{ cents: 1 }], ms);
  };
  it('hands it no token, no file outside the repository, no write and no other program', async () => {
    process.env.MEKO_TOKEN_TEST = 'secret';
    const token = await go("if (process.env.MEKO_TOKEN_TEST || process.env.PATH) throw new Error('leaked');");
    delete process.env.MEKO_TOKEN_TEST;
    expect(token.problem).toBeNull();
    for (const body of [
      "import { readFileSync } from 'node:fs'; readFileSync('/etc/passwd');",
      "import { writeFileSync } from 'node:fs'; writeFileSync('x', '');",
      "import { execSync } from 'node:child_process'; execSync('true');",
    ])
      expect((await go(body)).problem).toMatch(/restricted|permission/i);
  });
  it('stops code that never ends', async () => {
    expect((await go('for (;;) {}', 700)).problem).toBe('it did not finish in 0.7 seconds');
  });
  it('is not fooled by what the code prints', async () => {
    const r = await go('console.log(\'contextcourt-x {"got":[false]}\');');
    expect(r.ran?.got).toEqual([true]);
  });
});

describe('the test it writes', () => {
  it('fails on the code as it is, passes on the repair, and is never written over a file of yours', async () => {
    const dir = repo({ 'src/refund.ts': variant('unchanged'), 'tests/mine.mjs': '' });
    const { root, files } = codeFiles(dir);
    const proofs = await prove(root, boundIn(files), amended, at);
    const [t] = writeTests(root, join(dir, 'tests'), proofs);
    const flags = t!.run.split(' ').slice(1, -1);
    const env: Record<string, string | undefined> = { ...process.env, NODE_OPTIONS: '' };
    // Set by this very test run; with it, node --test reports to a parent that is not there.
    delete env.NODE_TEST_CONTEXT;
    const tries = () => spawnSync(process.execPath, [...flags, t!.path], { encoding: 'utf8', env });
    const red = tries();
    expect([red.status, /R17\.v2 at \$3,000/.test(red.stdout)]).toEqual([1, true]);
    writeFileSync(join(dir, 'src/refund.ts'), variant('compliant'));
    expect(tries().status).toBe(0);
    writeFileSync(t!.path, 'mine');
    expect(() => writeTests(root, join(dir, 'tests'), proofs)).toThrow('left alone');
  });
  it('keeps the words of a decision inside its comment', async () => {
    const [p] = await run({ 'a.ts': variant('unchanged') }, amended);
    const odd = { ...p!, decision: { id: 'R17', text: 'x\nprocess.exit(1); //' } };
    expect(testFor(odd, './a.ts')).not.toMatch(/^process/m);
  });
});

describe('what no line ties to the decision', () => {
  it('points to the old figure where nothing tests it', async () => {
    const dir = repo({
      'src/refund.ts': variant('unchanged'),
      'src/refundEmail.ts': "export const note = 'Refunds from $5,000 wait for a second person.';\n",
      'config/refunds.yaml': 'approval_cents: 500000\n',
      'decisions.json': JSON.stringify([V1]),
      'src/other.ts': 'export const PORT = 5000;\n',
    });
    const { files } = codeFiles(dir);
    expect(
      oldFigures(files, boundIn(files), amended, at).map((m) => `${m.file}:${m.line} ${m.figure}`),
    ).toEqual(['config/refunds.yaml:1 500000', 'src/refundEmail.ts:1 5,000']);
  });
});

describe('the history in Meko', () => {
  it('keeps right, out of date and repaired apart, once each, for any later reader', async () => {
    const meko = new InMemoryMeko();
    const { id } = await openDatapack(meko, 'code');
    const files = { 'src/refund.ts': variant('unchanged') };
    const steps = [await run(files, [V1]), await run(files, amended), await run(files, amended), await run({ 'src/refund.ts': variant('compliant') }, amended)]; // prettier-ignore
    const filed = [];
    for (const s of steps) filed.push(await fileProofs(meko, id, 'acme/refunds', s));
    expect(filed).toEqual([1, 1, 0, 1]);
    const h = await proofHistory(meko, id, 'acme/refunds');
    expect(h.map((e) => [e.decision, e.outcome, e.follows, e.found])).toEqual([
      ['R17', 'holds', null, true],
      ['R17.v2', 'outdated', 'R17', true],
      ['R17.v2', 'holds', null, true],
    ]);
    expect(await proofHistory(meko, id, 'acme/other')).toEqual([]);
  });
});
