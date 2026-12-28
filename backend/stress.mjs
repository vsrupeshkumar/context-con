import { Journal } from './journal.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
const self = fileURLToPath(import.meta.url);
const scope = { tenant: 'north', datapack: 'local', rule: 'R17' };
const open = (file) => new Journal(file, scope, new Map());
if (process.argv[2] === 'worker') {
  const j = open(process.argv[3]);
  const token = j.claim(process.argv[4], { case: 'refund' }, 0);
  const accepted = token && j.finish(process.argv[4], token, 'STOP');
  j.close();
  process.stdout.write(accepted ? '1' : '0');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'court-race-'));
  try {
    const file = join(dir, 'race.db'),
      j = open(file),
      races = [];
    for (const count of [2, 10, 50]) {
      const id = 'work-' + count;
      let accepted = 0;
      for (let i = 0; i < count; i += 5) {
        const results = await Promise.all(
          Array.from({ length: Math.min(5, count - i) }, () =>
            promisify(execFile)(process.execPath, [self, 'worker', file, id]),
          ),
        );
        accepted += results.filter((r) => r.stdout === '1').length;
      }
      assert.equal(accepted, 1);
      assert.equal(j.job(id).state, 'pending');
      races.push({ count, accepted });
    }
    const first = j.claim('expired', {}, 0, 1);
    assert(j.renew('expired', first, 1));
    await new Promise((done) => setTimeout(done, 1150));
    const second = open(file),
      fresh = second.claim('expired', {}, 0);
    assert(fresh > first);
    assert(second.finish('expired', fresh, 'STOP'));
    const stale = j.finish('expired', first, 'CLEAR');
    assert.equal(stale, false);
    assert.equal(j.job('expired').result, 'STOP');
    second.close();
    j.close();
    const result = {
      at: new Date().toISOString(),
      database: 'local SQLite',
      maxWorkers: 5,
      races,
      first,
      fresh,
      stale,
    };
    if (process.argv[2])
      writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
