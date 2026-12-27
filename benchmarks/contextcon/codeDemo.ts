/**
 * A decision changes after the code was approved. Which code is now wrong?
 *
 *   npm run build:cli && npm run demo:code
 *
 * Runs the built command line, as a person would, on a small git repository
 * made for the run. Every command is a process of its own; what they share is
 * the server. It is a stand-in started here, unless MEKO_MCP_URL names another.
 * Writes docs/contextcon/code.json, which the judge page shows as it is.
 * Exits non-zero when an outcome differs from the one written down here.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Proof } from '../../src/code/prove';
import { mekoFromEnv } from '../../src/meko/client';
import { findDatapack, memoriesOn } from '../../src/meko/desk';
import { auditDocket } from '../../src/meko/docket';
import { InMemoryMeko } from '../../src/meko/inMemory';
import { standInServer } from '../../src/meko/standIn';
import { serverOfRun } from './server';

const REPO = resolve(import.meta.dirname, '../..');
const CLI = resolve(REPO, 'cli/contextcourt.mjs');
const PROCESSES = 50;
const V1 = 'Refunds of at least $5,000 require a second approval in production.';
const V2 = 'Refunds of at least $2,500 require a second approval in production.';
const variant = (name: string) =>
  readFileSync(resolve(import.meta.dirname, `fixtures/refund-service/variants/${name}.ts`), 'utf8').replace(
    'export function',
    '// @decision R17 needsSecondApproval(cents, env)\nexport function',
  );

const own = process.env.MEKO_MCP_URL?.trim() ? null : standInServer(new InMemoryMeko({ extract: true }));
if (own) await new Promise<void>((ok) => own.listen(0, '127.0.0.1', ok));
const server = own
  ? { MEKO_MCP_URL: `http://127.0.0.1:${(own.address() as AddressInfo).port}/mcp`, MEKO_TOKEN: 'local' }
  : {};
const datapack = `contextcon-code-${Date.now().toString(36)}`;
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'refund-service-')));

interface Ran {
  exit: number | null;
  out: string;
}
function run(args: string[], input = '', env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((ok) => {
    const base: Record<string, string | undefined> = {
      ...process.env,
      ...server,
      MEKO_DATAPACK: datapack,
      ...env,
    };
    delete base.NODE_TEST_CONTEXT;
    const p = spawn(process.execPath, args, { cwd: dir, env: base });
    let out = '';
    p.stdout.on('data', (b: Buffer) => (out += b.toString()));
    p.stderr.on('data', (b: Buffer) => (out += b.toString()));
    p.on('close', (exit) => ok({ exit, out: out.trim() }));
    p.stdin.end(input);
  });
}
const expected: Array<{ what: string; want: unknown; got: unknown }> = [];
const expectThat = (what: string, want: unknown, got: unknown) => expected.push({ what, want, got });

try {
  await new Promise((ok) => spawn('git', ['init', '-q', dir]).on('close', ok));
  mkdirSync(join(dir, 'src'));
  const code = (name: string) => writeFileSync(join(dir, 'src/refund.ts'), variant(name));
  writeFileSync(join(dir, 'src/email.ts'), "export const refundNote = 'Refunds from $5,000 wait for a second person.';\n"); // prettier-ignore
  writeFileSync(join(dir, 'decisions.json'), JSON.stringify([{ id: 'R17', text: V1, source: 'confluence' }]));
  const steps: Array<{ title: string; command: string; exit: number | null; out: string }> = [];
  const step = async (title: string, want: number, args: string[], input?: string): Promise<Ran> => {
    const r = await run([CLI, ...args], input);
    const command = `contextcourt ${args.map((a) => (/[ =]/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
    steps.push({ title, command, exit: r.exit, out: r.out.replaceAll(`${dir}/`, '') });
    expectThat(`${title}: exit code`, want, r.exit);
    return r;
  };
  const proof = async (): Promise<Proof> => {
    const r = await run([CLI, 'prove', '.', '--json']);
    return (JSON.parse(r.out) as { proofs: Proof[] }).proofs[0]!;
  };

  code('unchanged');
  await step('The team decides', 0, ['record', 'decisions.json']);
  await step('An agent plans to it', 0, ['check', '--author', 'claude-code'], V1);
  await step('The code is run, and holds', 0, ['prove', '.']);
  const before = await proof();
  await step('What would a lower limit break?', 2, ['prove', '.', '--if', `R17=${V2}`]);
  await step('The decision changes', 0, ['change', 'amend', 'R17', V2]);
  await step('The same code is now out of date', 2, ['prove', '.', '--write-test', 'tests']);
  const after = await proof();
  expectThat('the code did not change, and what it is called did', [before.sources, 'holds', 'outdated'], [after.sources, before.outcome, after.outcome]); // prettier-ignore
  expectThat('the amount that shows it', '$3,000', after.witness?.words);

  const testPath = join(dir, 'tests/r17-refund.test.mjs');
  const flags = /^\s*node (.*)--test/m.exec(steps.at(-1)!.out)![1]!.trim().split(' ').filter(Boolean);
  const test = () => run([...flags, '--test', testPath]);
  const red = await test();
  code('compliant');
  const green = await test();
  expectThat('the written test fails on the old code', 1, red.exit);
  expectThat('and passes on the repair', 0, green.exit);
  await step('The repaired code holds', 0, ['prove', '.']);
  const repaired = await proof();
  const history = await step('Another process reads the history', 0, ['prove', '.', '--history']);
  expectThat('the history', ['holds', 'outdated', 'holds'], history.out.split('\n').map((l) => /\b(holds|outdated|wrong)\b/.exec(l)?.[1])); // prettier-ignore

  // Many processes with nothing between them but the server.
  const race = `${datapack}-race`;
  writeFileSync(join(dir, 'race.json'), JSON.stringify([{ id: 'R17', text: V2, source: 'confluence' }]));
  await run([CLI, 'record', 'race.json'], '', { MEKO_DATAPACK: race });
  const started = performance.now();
  const checks = await Promise.all(
    Array.from({ length: PROCESSES }, () => run([CLI, 'check', '--author', 'cursor'], V1, { MEKO_DATAPACK: race })), // prettier-ignore
  );
  const tookMs = Math.round(performance.now() - started);
  const meko = mekoFromEnv({ ...process.env, ...server })!;
  const id = (await findDatapack(meko, race))!;
  const rulingsIn = async (promoted: boolean) => [...(await memoriesOn(meko, id, promoted)).texts.values()].filter((t) => t.startsWith('[ruling ')).length; // prettier-ignore
  const audit = await auditDocket(meko, id);
  const raced = {
    processes: PROCESSES,
    stopped: checks.filter((c) => c.exit === 2).length,
    receipts: new Set(checks.map((c) => /pc_[0-9a-f]+/.exec(c.out)?.[0])).size,
    shared: await rulingsIn(true),
    unshared: await rulingsIn(false),
    cases: audit.cases.length,
    problems: audit.problems,
    tookMs,
  };
  expectThat(`${PROCESSES} processes at once: all stopped`, PROCESSES, raced.stopped);
  expectThat('and one ruling in memory', [1, 0], [raced.shared, raced.unshared]);
  expectThat('and nothing the audit objects to', [], raced.problems);

  const failed = expected.filter((e) => JSON.stringify(e.want) !== JSON.stringify(e.got));
  const out = {
    kind: 'contextcon-code-run',
    server: serverOfRun(meko.endpoint, (await meko.initialize()).serverInfo),
    node: process.version,
    ranAt: new Date().toISOString(),
    steps,
    before,
    after,
    repaired,
    test: { source: readFileSync(testPath, 'utf8'), red: red.exit, green: green.exit },
    race: raced,
    expected: { total: expected.length, failed },
  };
  writeFileSync(resolve(REPO, 'docs/contextcon/code.json'), `${JSON.stringify(out, null, 1)}\n`);
  for (const s of steps) console.log(`\n# ${s.title}\n$ ${s.command}\n${s.out}\n(exit ${s.exit})`);
  console.log(`\n${JSON.stringify(raced)}`);
  console.log(`${expected.length - failed.length} of ${expected.length} expected outcomes held.`);
  for (const f of failed) console.log(`  NOT AS EXPECTED: ${f.what}: want ${JSON.stringify(f.want)}, got ${JSON.stringify(f.got)}`); // prettier-ignore
  process.exitCode = failed.length ? 1 : 0;
} finally {
  own?.close();
  own?.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
}
