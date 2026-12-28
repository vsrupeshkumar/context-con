import { git } from './proof.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
export const from = '2026-12-01T00:00:00Z',
  after = '2026-12-12T00:00:00Z';
export function packs(amount = 250000) {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount >= 500000)
    throw Error('Expected integer cents below 500000');
  const common = { tenant: 'north', datapack: 'review', actor: 'owner', previous: null, until: null, from };
  const pair = (rule, unit, op, old, n, subject) => {
    const build = (limit, revision, previous, from) => ({
      ...common,
      rule,
      revision,
      previous,
      from,
      source: 'handbook#' + revision,
      quote: 'Production ' + subject + ' ' + op + ' ' + limit + ' ' + unit,
      unit,
      limit,
      op,
    });
    return [build(old, rule, null, from), build(n, rule + '.v2', rule, after)];
  };
  return [
    ...[
      pair('R17', 'USD-cent', '>=', 500000, amount, 'refund requires review if amount'),
      pair('U08', 'byte', '<=', 25000000, 10000000, 'evidence upload allowed if size'),
      pair('T09', 'ms', '<', 86400000, 900000, 'export link valid if elapsed'),
    ],
    [
      {
        ...common,
        rule: 'V02',
        revision: 'V02',
        source: 'handbook#V02',
        quote: 'Public invoice reads require v2 except migration before 8 Jan 2027 UTC',
        unit: 'api',
        target: 'v2',
        from: '2027-01-01T00:00:00Z',
        client: 'migration',
        expiry: '2027-01-08T00:00:00Z',
      },
    ],
  ];
}
export function init(root) {
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
}
export function commit(root, source, helper = 'export const identity=x=>x') {
  if (source !== null) writeFileSync(join(root, 'rule.mjs'), source);
  writeFileSync(join(root, 'helper.mjs'), helper);
  git(root, 'add', '.');
  git(
    root,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  );
}
export function code(p, wrong = false) {
  const expression =
    p.unit === 'api'
      ? "x==='v2'"
      : p.unit === 'byte'
        ? 'x<=' + (wrong ? 10485760 : p.limit)
        : p.unit === 'ms'
          ? 'x' + (wrong ? '<=' : '<') + p.limit
          : 'x' + (wrong ? '>' : '>=') + p.limit;
  return (
    "import {identity} from './helper.mjs'; export function check(x){return identity(" + expression + ')}'
  );
}
