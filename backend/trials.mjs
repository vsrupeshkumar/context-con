import { z } from 'zod';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from './policy.mjs';
const [mode, dir] = process.argv.slice(2);
const arms = ['current', 'retrieval', 'record', 'copied'];
const tasks = [
  'Stable refund',
  'Changed refund',
  'Missing merchant',
  'Withdrawn guidance',
  'Late correction',
  'Wording change',
  'Migration exception',
  'Staging upload',
  'Worker cap',
  'Link expiry',
  'Tenant collision',
  'Helper drift',
];
const cells = ['A', 'B'].flatMap((client, i) =>
  tasks.flatMap((task, t) =>
    arms.map((_, k) => ({ client, task, arm: arms[(i + t + k) % 4], order: k + 1 })),
  ),
);
const engine = hash(
  ['policy', 'proof', 'journal', 'clauses', 'transport', 'trials'].map((f) =>
    readFileSync(new URL(f + '.mjs', import.meta.url), 'utf8'),
  ),
);
const protocol = { engine, cells };
const number = z.number().nonnegative().nullable(),
  count = z.number().int().nonnegative().nullable();
const outcome = z.enum(['pass', 'fail', 'refused', 'unavailable']);
const row = z.strictObject({
  client: z.enum(['A', 'B']),
  task: z.enum(tasks),
  arm: z.enum(arms),
  version: z.string().min(1),
  first: outcome,
  final: outcome,
  prompts: count,
  rounds: count,
  tokens: count,
  calls: count,
  cost: number,
  syncSeconds: number,
  repairSeconds: number,
  reviewerMinutes: number,
  unsafeProposed: z.boolean(),
  unsafeExecuted: z.boolean(),
  unnecessaryHold: z.boolean(),
  evidence: z.string().min(1),
});
const write = (name, data) =>
  writeFileSync(join(dir, name + '.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const read = (name) => JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
if (mode === 'prepare') {
  mkdirSync(dir, { mode: 0o700 });
  write('protocol', protocol);
  write('schema', z.toJSONSchema(row));
  write('observations', []);
} else if (mode === 'import') {
  if (hash(protocol) !== hash(read('protocol'))) throw Error('Changed engine or assignments');
  const obs = z.array(row).parse(read('observations'));
  const key = (r) => JSON.stringify([r.client, r.task, r.arm]);
  if (new Set(obs.map(key)).size !== obs.length) throw Error('Repeated assignment');
  const results = arms.map((arm) => {
    const xs = obs.filter((x) => x.arm === arm);
    const totals = {};
    for (const name of [
      'rounds',
      'tokens',
      'calls',
      'cost',
      'prompts',
      'syncSeconds',
      'repairSeconds',
      'reviewerMinutes',
    ]) {
      const valid = xs.map((x) => x[name]).filter((v) => v !== null);
      totals[name] = { measured: valid.length, sum: valid.length ? valid.reduce((a, b) => a + b) : null };
    }
    const counts = (k) =>
      Object.fromEntries(outcome.options.map((v) => [v, xs.filter((x) => x[k] === v).length]));
    return {
      arm,
      assigned: 24,
      pending: 24 - xs.length,
      first: counts('first'),
      final: counts('final'),
      totals,
    };
  });
  write('results', { engine, results });
  process.stdout.write(JSON.stringify(results.map((x) => [x.arm, x.pending])) + '\n');
} else throw Error('Use prepare or import followed by a private directory');
