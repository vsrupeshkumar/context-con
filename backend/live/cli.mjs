// Local, host-controlled transport. Read a single JSON job or stream NDJSON.
// stdout is strictly structured. No policy payloads or credentials in errors.
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { LiveReview } from './runtime.mjs';

const [hostFile, jobFile, ...extra] = process.argv.slice(2);
if (!hostFile || extra.length) {
  process.stderr.write('Usage: node backend/live/cli.mjs HOST.json [JOB.json | --watch]\n');
  process.exit(2);
}

const watch = jobFile === '--watch';
const maxRecord = 1024 * 1024;
let active, config, identity, timer, last, paused = false;
function session() {
  const next = readFileSync(hostFile, 'utf8');
  if (next !== config) {
    const host = JSON.parse(next);
    const id = JSON.stringify([host.database, host.scope.tenant, host.scope.datapack]);
    if (identity && id !== identity) throw Error('Restart for new workspace');
    const replacement = new LiveReview(host);
    active?.close();
    active = replacement;
    identity = id;
    config = next;
  }
  return active;
}
function write(message) {
  const writable = process.stdout.write(JSON.stringify(message) + '\n');
  if (!writable && !paused) {
    paused = true;
    process.stdout.once('drain', () => { paused = false; });
  }
}
function run(line) {
  try {
    const request = JSON.parse(line);
    const result = session().run(request);
    if (result.mismatches?.length) process.exitCode = 1;
    write({ ok: !result.mismatches?.length, ...result });
  } catch (error) {
    const safe = ['Stale case version', 'Dependency cycle', 'Repeated dependency', 'Unknown case',
      'Rule outside host scope', 'Cursor ahead of journal', 'Restart for new workspace', 'Repeated case in batch', 'Invalid live request'];
    const message = error instanceof SyntaxError ? 'Invalid JSON' :
      safe.includes(error.message) ? error.message : 'Review unavailable. Check the host and journal.';
    write({ ok: false, error: message });
    if (jobFile && !watch) process.exitCode = 1;
  }
}

// Changes are durable, so another worker refreshing a case cannot consume our notification.
function poll(until = Infinity) {
  if (paused) return;
  try {
    const result = session().run({ op: 'changes', after: last, limit: Math.min(500, until - last) });
    if (last < result.cursor && !result.events.length) throw Error('Missing change history');
    for (const event of result.events) {
      write({ event });
      last = event.seq;
      if (paused) break;
    }
    return result.cursor;
  } catch {
    write({ ok: false, error: 'Watch unavailable. Check the host and journal.' });
  }
}

// Bound the final drain to one snapshot, even when other workers keep writing.
async function finishWatch() {
  clearInterval(timer);
  if (paused) await once(process.stdout, 'drain');
  const through = poll();
  if (through === undefined) process.exitCode = 1;
  while (last < through) {
    if (paused) await once(process.stdout, 'drain');
    if (poll(through) === undefined) {
      process.exitCode = 1;
      break;
    }
  }
}

async function stream() {
  let partial = '', overflow = false;
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (!overflow) {
        partial += parts[i];
        overflow = Buffer.byteLength(partial) > maxRecord;
      }
      if (i + 1 === parts.length) break;
      if (overflow) write({ ok: false, error: 'Request exceeds 1 MiB' });
      else if (partial.trim()) run(partial);
      partial = '';
      overflow = false;
      if (paused) await once(process.stdout, 'drain');
    }
  }
  if (overflow) write({ ok: false, error: 'Request exceeds 1 MiB' });
  else if (partial.trim()) run(partial);
}

try {
  if (watch) {
    last = session().run({ op: 'sync' }).cursor;
    write({ ready: true, cursor: last });
    timer = setInterval(poll, 1000);
  }
  if (jobFile && !watch) run(readFileSync(jobFile, 'utf8'));
  else await stream();
  if (watch) await finishWatch();
} catch {
  process.stderr.write('Cannot open the host, journal or request stream.\n');
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  active?.close();
}
