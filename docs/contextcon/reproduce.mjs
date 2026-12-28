// Portable replay. Only the reviewed synthetic capture is executable.
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const body = readFileSync(new URL('./replay/proofs.json', import.meta.url));
assert.equal(
  createHash('sha256').update(body).digest('hex'),
  '2b085a66e1ebde06db20f20929e0a2cc842cb451f618cff1502442b6abff7253',
);
const dir = mkdtempSync(join(tmpdir(), 'replay-'));
try {
  for (const entry of JSON.parse(body).entries) {
    const { source, rows, snapshot } = entry;
    const tests = rows.map(({ value, facts, event, want }) => ({ value, facts, event, want }));
    const script = `import {check} from './rule.mjs'
import assert from 'node:assert/strict'
const rows=${JSON.stringify(tests)}.map(r=>({...r,got:check(r.value,r.facts,r.event)}))
console.log(JSON.stringify(rows))
for(const r of rows) assert.equal(r.got,r.want)
`;
    assert.equal(createHash('sha256').update(JSON.stringify(script)).digest('hex'), entry.test);
    for (const name of ['rule.mjs', 'helper.mjs']) writeFileSync(join(dir, name), snapshot.files[name]);
    writeFileSync(join(dir, 'proof.mjs'), script);
    const result = spawnSync(process.execPath, ['proof.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      env: {},
      timeout: 6000,
    });
    assert.equal(result.status, entry.exit);
    assert.deepEqual(JSON.parse(result.stdout), rows);
    if (result.status === 1) assert.match(result.stderr, /ERR_ASSERTION/);
    process.stdout.write(
      source.revision +
        ' ' +
        entry.status +
        ' ' +
        JSON.stringify(rows.filter((x) => x.got !== x.want).map((x) => x.value)) +
        '\n',
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
