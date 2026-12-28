import { ReviewIndex } from './index.mjs';
import { packs, after } from './fixtures.mjs';
import { evaluate } from './policy.mjs';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const [old, p] = packs()[0];
const scope = 'north/review';
const cases = [
  { id: 'cited', input: 300000, cites: ['R17'] },
  { id: 'summary', input: 300000, cites: [] },
  { id: 'low', input: 100000, cites: ['R17'] },
  { id: 'outside', input: 300000, cites: ['R17'], env: 'staging' },
];
const edges = [
  ['R17', 'cited'],
  ['R17', 'copy'],
  ['copy', 'summary'],
  ['R17', 'low'],
];
const run = (c, rules) => {
  const enabled = rules.filter((r) => r.rule === 'R17');
  if (!enabled.length) return 'UNCHECKED';
  const result = evaluate(enabled[0], { currency: 'USD', env: c.env ?? 'production' }, after, c.input);
  return result.expected === undefined ? 'UNCHECKED' : result.expected ? 'STOP' : 'CLEAR';
};
const state = { scope, cases, edges, version: 1, rules: [old] };
const index = new ReviewIndex(scope);
const before = index.refresh(state, run);
const repeat = index.refresh(state, run);
assert.equal(repeat.checked.length, 0);
const next = { ...state, rules: [p] };
const afterReplay = index.refresh(next, run);
const full = new ReviewIndex(scope).refresh(next, run);
assert.deepEqual(full.results, afterReplay.results);
const changes = cases.filter((c) => before.results[c.id] !== full.results[c.id]).map((c) => c.id);
const hits = cases.filter((c) => c.cites.includes('R17')).map((c) => c.id);
const found = hits.filter((x) => changes.includes(x));
assert.deepEqual(changes, ['cited', 'summary']);
assert.deepEqual(found, ['cited']);
const support = [p, packs()[1][1], packs()[2][1]];
const removals = [
  support,
  support.slice(1),
  support.slice(0, 2),
  [p],
  [p, { ...p, source: 'copy' }],
  [{ ...p, source: 'copy' }],
  [],
].map((list) => ({
  retrieved: list.map((x) => x.source),
  cited: list.find((x) => x.rule === 'R17')?.source ?? null,
  result: run(cases[0], list),
}));
assert.deepEqual(
  removals.map((x) => x.result),
  ['STOP', 'UNCHECKED', 'STOP', 'STOP', 'STOP', 'STOP', 'UNCHECKED'],
);
const copies = [[old, { ...old, source: 'copy' }], [{ ...old, source: 'copy' }], []].map((list) => {
  const wrong = run(cases[0], list),
    control = run(cases[0], [p]);
  return {
    supports: list.length,
    wrong,
    control,
    corrected: Number(wrong === 'STOP'),
    reopened: Number(control !== 'STOP'),
  };
});
const report = { before, repeat, afterReplay, full, changes, hits, found, removals, copies };
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(JSON.stringify(report) + '\n');
