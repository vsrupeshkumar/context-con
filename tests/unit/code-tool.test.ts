import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { putOnRecord } from '../../src/meko/clerk';
import type { Json } from '../../src/meko/client';
import { proofHistory } from '../../src/meko/codeProof';
import { repoName } from '../../src/code/repo';
import { openDatapack } from '../../src/meko/desk';
import type { GateOptions } from '../../src/meko/gate';
import { InMemoryMeko } from '../../src/meko/inMemory';
import { answerMcp } from '../../src/meko/mcpServer';
import { changeRecord } from '../../src/meko/retrial';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const source = (cents: string) => `// @decision R17 needsSecondApproval(cents, env)
export function needsSecondApproval(cents, env) {
  return env === 'production' && cents >= ${cents};
}
`;
const NEW_WORDS = 'Refunds of at least $2,500 require a second approval in production.';

async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'code-tool-')));
  made.push(dir);
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, 'src'));
  const write = (cents: string) => writeFileSync(join(dir, 'src/refund.mjs'), source(cents));
  write('500_000');
  const meko = new InMemoryMeko({ extract: false });
  const { id } = await openDatapack(meko, 'code-tool');
  await putOnRecord(
    meko,
    id,
    [{ id: 'R17', text: NEW_WORDS.replace('2,500', '5,000'), source: 'confluence' }],
    new Date('2026-12-01T00:00:00Z'),
  );
  const o: GateOptions = { meko, datapack: 'code-tool', code: dir, now: new Date('2026-12-10T00:00:00Z') };
  const call = async (args: Json = {}, options = o) => {
    const r = (await answerMcp(options, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'contextcourt-check-code', arguments: args },
    })) as { result: { isError?: boolean; content: [{ text: string }]; structuredContent: Json } };
    return { ...r.result, text: r.result.content[0].text };
  };
  return { dir, write, meko, id, o, call, history: () => proofHistory(meko, id, repoName(dir)) };
}

describe('the code check, as a coding agent calls it', () => {
  it('follows one decision change to the repair, and files each state once', async () => {
    const { write, meko, id, o, call, history } = await setup();
    expect((await call()).structuredContent).toMatchObject({ verdict: 'HOLDS', filed: 1, tests: [] });

    await changeRecord(
      meko,
      id,
      { kind: 'amend', id: 'R17', text: NEW_WORDS },
      { record: true, now: o.now! },
    );
    const broken = await call();
    expect(broken.structuredContent).toMatchObject({
      verdict: 'BROKEN',
      results: [{ file: 'src/refund.mjs', outcome: 'outdated', decision: 'R17.v2', follows: 'R17' }],
    });
    expect(broken.text).toContain('The code was right until the decision changed.');
    const [{ test }] = broken.structuredContent.tests as [{ test: string }];
    expect(test).toContain('"../src/refund.mjs"');

    write('250_000');
    expect((await call()).structuredContent).toMatchObject({ verdict: 'HOLDS', filed: 1 });
    expect((await call()).structuredContent).toMatchObject({ verdict: 'HOLDS', filed: 0 });
    expect((await history()).map((h) => h.outcome)).toEqual(['holds', 'outdated', 'holds']);
  });

  it('returns a test that fails on the old code and passes on the repair', async () => {
    const { dir, write, call } = await setup();
    const r = await call({ id: 'R17', text: NEW_WORDS });
    const [{ test }] = r.structuredContent.tests as [{ test: string }];
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'tests/r17.test.mjs'), test);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = () =>
      execFileSync('node', ['--test', 'tests/r17.test.mjs'], { cwd: dir, stdio: 'pipe', env });
    expect(run).toThrow();
    write('250_000');
    expect(run).not.toThrow();
  });

  it('tries a new wording without changing or filing anything', async () => {
    const { call, history } = await setup();
    const r = await call({ id: 'R17', text: NEW_WORDS });
    expect(r.structuredContent).toMatchObject({ verdict: 'BROKEN', hypothetical: true, filed: 0 });
    expect(r.text).toContain('Nothing was changed.');
    expect(await history()).toEqual([]);
    expect((await call()).structuredContent).toMatchObject({ verdict: 'HOLDS' });
  });

  it('never calls untested code a pass', async () => {
    const { dir, call } = await setup();
    writeFileSync(join(dir, 'src/refund.mjs'), 'export const nothing = 1;\n');
    const r = await call();
    expect(r.structuredContent).toMatchObject({ verdict: 'NOT TESTED', results: [] });
    expect(r.text).toContain('nothing was tested');
  });

  it('is not offered, and runs nothing, unless a person named the repository', async () => {
    const { o, call, history } = await setup();
    const plain = { ...o };
    delete plain.code;
    const names = async (x: GateOptions) =>
      (
        (await answerMcp(x, { jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
          result: { tools: Array<{ name: string }> };
        }
      ).result.tools.map((t) => t.name);
    expect(await names(plain)).not.toContain('contextcourt-check-code');
    expect(await names(o)).toContain('contextcourt-check-code');
    expect(await call({}, plain)).toMatchObject({ isError: true });
    expect(await history()).toEqual([]);
  });

  it('refuses half a change', async () => {
    const { call } = await setup();
    expect((await call({ id: 'R17' })).text).toContain('Give id and text together');
  });
});
