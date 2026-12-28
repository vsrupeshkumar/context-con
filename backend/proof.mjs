import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiVersions, evaluate, policy, hash } from './policy.mjs';
export const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
export function snapshot(root) {
  if (git(root, 'status', '--porcelain', '--untracked-files=all')) throw Error('Dirty repository');
  const commit = git(root, 'rev-parse', 'HEAD');
  const files = {};
  for (const path of ['rule.mjs', 'helper.mjs']) {
    const entry = git(root, 'ls-tree', commit, '--', path);
    if (!entry) continue;
    if (!entry.startsWith('100644 blob ')) throw Error('Expected regular file');
    const source = execFileSync('git', ['-C', root, 'show', commit + ':' + path], { encoding: 'utf8' });
    if (source !== readFileSync(join(root, path), 'utf8')) throw Error('File changed');
    files[path] = source;
  }
  return { commit, files };
}
function apiCases(p) {
  const versions = apiVersions(p);
  const normal = p.client === 'normal' ? 'other' : 'normal';
  const cases = versions.map((value) => [value, normal, p.from]);
  // Exercise the exceptional client only when the exception has ended and
  // the contract is still in force. Preserve the order of recorded probes.
  const boundary = Date.parse(p.expiry) < Date.parse(p.from) ? p.from : p.expiry;
  if (!p.until || Date.parse(boundary) < Date.parse(p.until))
    for (const value of versions.reverse()) cases.push([value, p.client, boundary]);
  return cases.map(([value, client, event]) => ({ value, facts: { client, visibility: 'public' }, event }));
}
export function probes(input) {
  const p = policy.parse(input);
  const facts = { env: 'production', currency: 'USD' };
  const cases =
    p.unit === 'api'
      ? apiCases(p)
      : [
          ...new Set([
            0,
            p.limit - 1,
            p.limit,
            p.limit + 1,
            ...{
              'USD-cent': [300000, 499999, 500000],
              byte: [10485760, 24999999, 25000000],
              ms: [86399999, 86400000],
            }[p.unit],
          ]),
        ]
          .sort((a, b) => a - b)
          .map((value) => ({ value, facts, event: p.from }));
  return cases.map((c) => ({ ...c, want: evaluate(p, c.facts, c.event, c.value).expected }));
}
export function frozen(input) {
  const rows = probes(input);
  if (rows.some((r) => typeof r.want !== 'boolean')) throw Error('Indeterminate test');
  return `import {check} from './rule.mjs'
import assert from 'node:assert/strict'
const rows=${JSON.stringify(rows)}.map(r=>({...r,got:check(r.value,r.facts,r.event)}))
console.log(JSON.stringify(rows))
for(const r of rows) assert.equal(r.got,r.want)
`;
}
// Caller must explicitly trust the implementation. A subprocess is not a sandbox.
export function execute(
  snapshot,
  input,
  { trusted = false, previous = null, actor = 'local', parent = null } = {},
) {
  if (!trusted) throw Error('Execution requires trusted code');
  const source = policy.parse(input),
    test = frozen(source);
  const root = mkdtempSync(join(tmpdir(), 'court-proof-'));
  try {
    for (const file of ['rule.mjs', 'helper.mjs'])
      if (Object.hasOwn(snapshot.files, file)) writeFileSync(join(root, file), snapshot.files[file]);
    writeFileSync(join(root, 'check.test.mjs'), test);
    let rows = [],
      status = 'unbound',
      exit = null;
    if (Object.hasOwn(snapshot.files, 'rule.mjs')) {
      const run = spawnSync(process.execPath, ['check.test.mjs'], {
        cwd: root,
        timeout: 6000,
        encoding: 'utf8',
        env: {},
      });
      exit = run.status;
      status = 'unrunnable';
      try {
        const actual = JSON.parse(run.stdout);
        if (
          actual.length === probes(source).length &&
          actual.every(
            (r, i) =>
              typeof r.got === 'boolean' && hash({ ...r, got: undefined }) === hash(probes(source)[i]),
          )
        ) {
          rows = actual;
          const failed = rows.filter((r) => r.want !== r.got);
          if (!failed.length && exit === 0) status = 'pass';
          if (failed.length && exit === 1 && run.stderr.includes('ERR_ASSERTION')) {
            status = 'fail';
            if (
              previous &&
              previous.revision === source.previous &&
              rows.every((r) => evaluate(previous, r.facts, source.from, r.value).expected === r.got)
            )
              status = 'outdated';
          }
        }
      } catch {
        status = 'unrunnable';
      }
    }
    const proof = {
      source,
      snapshot,
      actor,
      parent,
      test: hash(test),
      runtime: process.versions.node,
      rows,
      status,
      exit,
      approval: 'none',
    };
    return { ...proof, receipt: hash(proof) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
export function audit(entries, root) {
  let parent = null;
  for (const { receipt, ...item } of entries) {
    if (item.parent !== parent || receipt !== hash(item) || item.test !== hash(frozen(item.source)))
      throw Error('Broken proof chain');
    parent = receipt;
  }
  if (!parent || parent !== root) throw Error('Unexpected root');
  return true;
}
const normalize = (p) => policy.parse(p);
export function releasePair(links, approval) {
  if (!approval || links.length !== 2) return false;
  return links.every(({ root, policy, proof }, i) => {
    const { receipt, ...body } = proof;
    return (
      approval[i] === receipt &&
      receipt === hash(body) &&
      hash(snapshot(root)) === hash(proof.snapshot) &&
      hash(normalize(policy)) === hash(proof.source) &&
      proof.status === 'pass'
    );
  });
}
