import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { audit } from './proof.mjs';
const base = 'docs/contextcon/',
  dir = base + 'replay/';
const read = (f) => readFileSync(f, 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const files = JSON.parse(read('backend/captures.json'));
for (const [name, digest] of Object.entries(files)) assert.equal(sha(read(dir + name)), digest, name);
const load = (name) => JSON.parse(read(dir + name + '.json'));
const p = load('proofs'),
  m = load('connected'),
  r = load('retrieval'),
  s = load('stress'),
  c = load('controls'),
  h = load('handoff'),
  d = load('disclosure');
audit(p.entries, p.root);
assert.equal(m.artifact, files['proofs.json']);
assert.equal(m.server.name, 'Meko');
assert.deepEqual(r.server, m.server);
assert.equal(m.exit, 73);
assert.equal(m.revoked.status, 'hold');
assert.equal(m.recovered.status, 'verified');
assert(!m.recovered.log.includes('conversation_add_message'));
assert.equal(m.receipts.length, 1);
assert.equal(new Set(m.rows.map((x) => x.phase + x.arm)).size, 8);
assert.deepEqual(c.afterReplay.results, c.full.results);
assert.deepEqual(r.outcomes, ['CLEAR', 'STOP', 'CLEAR']);
assert.equal(p.entries.length, 13);
assert.equal(h.exit, 74);
assert(h.resumed.reused);
assert.equal(h.stale, 'hold');
assert.equal(s.stale, false);
assert.equal(d.leaks, 0);
const claims = [];
function measure(title, source, n, total) {
  assert(total > 0 && n >= 0 && n <= total);
  const id = 'M' + (claims.length + 1);
  claims.push({ id, title, source: source + '.json', n, total });
  return '- ' + id + ' · [' + title + '](replay/' + source + '.json) **' + n + '/' + total + '**';
}
const repairs = p.recalls.filter((x) => x.after);
const lines = [
  '# ContextCourt decision replay',
  'A payments team lowered the review threshold from $5,000 to $2,500. The old code skipped review at $3,000. The first patch used a strict comparison and missed $2,500. The final patch passed the same test. All actors and repositories were synthetic. No release was approved.',
  'Run npm ci and npm run court:verify with Node 24 and Git. For a new amount run npm run court:quick -- --cents 325037. See [setup and limits](REPRODUCE.md) and the [manifest](replay/manifest.json).',
  '## Code and authority',
  ...p.entries.map(
    (x) =>
      '- ' +
      x.source.revision +
      ' · ' +
      x.status +
      ' · failed ' +
      x.rows.filter((row) => row.want !== row.got).length +
      '/' +
      x.rows.length +
      ' · ' +
      x.receipt.slice(0, 12),
  ),
  measure(
    'Repaired executable failures under unchanged tests',
    'proofs',
    repairs.filter((x) => x.after.status === 'pass' && x.before.test === x.after.test).length,
    repairs.length,
  ),
  'Five repositories entered the recall. The initial outcomes were ' +
    p.recalls.map((x) => x.before.status).join(', ') +
    '. Missing bindings and runtime failures remain unresolved. A valid plan does not certify code. Code passing a finite test does not authorize release.',
  measure(
    'Affected histories located by direct citation search',
    'controls',
    c.found.length,
    c.changes.length,
  ),
  measure(
    'Histories reevaluated by the dependency index',
    'controls',
    c.afterReplay.checked.length,
    c.full.checked.length,
  ),
  'The index matched full replay and found the uncited change. Removing only the original source left a wrong CLEAR. Removing all derived copies produced UNCHECKED. No automatic correction was demonstrated.',
  measure(
    'Automated clauses in a mixed plan',
    'proofs',
    p.authority.mixed.automated,
    p.authority.mixed.total,
  ),
  'One unsupported clause kept the plan UNCHECKED. Signed overrides used temporary fixture keys. The in-scope, reopened, expired, other-merchant and conflicting results were ' +
    p.authority.states.join(', ') +
    '.',
  '## What sharing contributed',
  'Local Meko ' +
    m.server.version +
    ' stored the proof archive. A second MCP client retrieved the archive by hash. An unseen ' +
    r.limit +
    '-cent rule yielded ' +
    r.outcomes.join(' → ') +
    '. A deliberately dropped response interrupted a connected read. Reconnection restored the same history. Reimporting the original policies published ' +
    r.repeat +
    ' new versions.',
  measure(
    'Exact revised or current source ranked first on authored queries',
    'retrieval',
    r.rows.filter((x) => x.rank === 1).length,
    r.rows.length,
  ),
  measure(
    'Current source found in the first five',
    'retrieval',
    r.rows.filter((x) => x.rank && x.rank <= 5).length,
    r.rows.length,
  ),
  'Both refund queries ranked the old version above its replacement. The signed chain resolved the current rule. The six prompts concern only three rules.',
  ...['stable', 'divergent'].flatMap((phase) => {
    const rows = m.rows.filter((x) => x.phase === phase);
    return [
      measure(
        phase + ' first attempts passing',
        'connected',
        rows.filter((x) => x.first).length,
        rows.length,
      ),
      ...rows.map(
        (x) =>
          '- ' +
          x.arm +
          ' · first ' +
          (x.first ? 'pass' : 'fail') +
          ' · final ' +
          (x.final ? 'pass' : 'fail') +
          ' · rounds ' +
          x.rounds +
          ' · ' +
          Math.round(x.elapsedMs) +
          ' ms including ' +
          Math.round(x.syncMs) +
          ' ms sync · ' +
          x.calls +
          ' MCP calls',
      ),
    ];
  }),
  'The synchronized file matched the active record on first attempts and was faster on the stable branch. The record client received the current artifact hash. Search used the first matching memory. Each condition ran once. These local timings exclude model costs, reviewer time and common setup. No productivity advantage is established.',
  '## Interruption and recovery',
  'After a worker exited immediately after sending, a fresh worker made ' +
    m.revoked.log.length +
    ' provider calls under revoked approval. Restored authorization allowed verification in ' +
    Math.round(m.recoveryMs) +
    ' ms with ' +
    m.receipts.length +
    ' matching message and no resend. This is a single SQLite and local Meko run. Missing or ambiguous receipts remain on hold.',
  measure(
    'Conditional changes accepted in a two-process race',
    'handoff',
    h.race.filter((x) => x.won).length,
    h.race.length,
  ),
  measure(
    'SQLite contention groups with one accepted writer',
    'stress',
    s.races.filter((x) => x.accepted === 1).length,
    s.races.length,
  ),
  'The race used a publication double. The losing maintainer refreshed CLEAR to STOP. SQLite groups used ' +
    s.races.map((x) => x.count).join(', ') +
    ' processes in batches of at most ' +
    s.maxWorkers +
    '. A stale worker could not finalize after lease expiry.',
  'The interrupted promotion reused one existing memory. A separate credit function failed at equality and passed after repair. A [disclosure check](replay/disclosure.json) found no synthetic email in the inspected JSON, console or isolated Chromium state. Provider logs and the product UI were outside this check.',
  '## Limits',
  'The [existing evaluation](EVALUATION.md) measures the original detector. The new structured interpreter runs separately. No reader, human approver or signed-in coding client participated. External labels, distributed database failover, production authorization and Cloud remain unverified.',
];
const md = lines.join('\n\n') + '\n';
const html =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>ContextCourt decision replay</title><body><main>' +
  lines
    .map((x) => {
      const tag = x.startsWith('## ') ? 'h2' : x.startsWith('# ') ? 'h1' : 'p';
      return (
        '<' +
        tag +
        '>' +
        x
          .replace(/^#+ /, '')
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replace(/\[([^\]]+)\]\(([\w./-]+)\)/g, '<a href="$2">$1</a>')
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>') +
        '</' +
        tag +
        '>'
      );
    })
    .join('\n') +
  '</main></body></html>\n';
const manifest = {
  version: 1,
  files,
  claims,
  environment: { node: p.entries[0].runtime, server: m.server, browser: d.browser },
  dates: [p.time, m.time, r.time, h.time, s.at],
  generatorSources: Object.fromEntries(
    readdirSync('backend')
      .filter((x) => x.endsWith('.mjs'))
      .sort()
      .map((f) => [f, sha(read('backend/' + f))]),
  ),
};
for (const [file, body] of [
  ['JUDGE_REPORT.md', md],
  ['JUDGE_REPORT.html', html],
  ['replay/manifest.json', JSON.stringify(manifest, null, 2) + '\n'],
]) {
  if (process.argv.includes('--render')) writeFileSync(base + file, body);
  else assert.equal(read(base + file), body, file);
}
process.stdout.write('Verified ' + claims.length + ' measures and ' + p.entries.length + ' executions\n');
