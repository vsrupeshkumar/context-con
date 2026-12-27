/**
 * Runs a repository's own code on a few amounts, in a process of its own.
 *
 * The process gets no environment variables, so no token; it may read the
 * repository and nothing else, write nothing and start nothing (Node's
 * permission model, where this Node has it); and it is killed after ten
 * seconds. Node does not keep it off the network. Only ever run on code you
 * would run anyway.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export interface Ran {
  /** What came back for each amount, or for the value alone. Only yes, no and numbers are told apart. */
  got: unknown[];
  /** The file's exported names, for a test to import. */
  exports: string[];
  /** The repository files that were loaded, absolute. Null when this Node cannot say. */
  loaded: string[] | null;
}
export type RunResult = { ran: Ran; problem: null } | { ran: null; problem: string };

const LIMIT_MS = 10_000;
const RUNNER = `
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
const job = JSON.parse(process.argv.at(-1));
const print = process.stdout.write.bind(process.stdout);
const end = (r) => print('\\n' + job.mark + JSON.stringify(r) + '\\n', () => process.exit(0));
const loaded = [];
// TypeScript is mostly written with imports that name no extension. Node asks for one.
if (nodeModule.registerHooks) nodeModule.registerHooks({
  resolve(name, context, next) {
    const seen = (r) => { if (r.url.startsWith('file:')) loaded.push(fileURLToPath(r.url)); return r; };
    try { return seen(next(name, context)); } catch (e) {
      if (!/^\\.\\.?\\//.test(name)) throw e;
      const tries = [...['.ts', '.mts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js'].map((x) => name + x), name.replace(/\\.js$/, '.ts')];
      for (const t of tries) try { return seen(next(t, context)); } catch {}
      throw e;
    }
  },
});
try {
  const m = await import(job.url);
  const scope = { ...(m.default && typeof m.default === 'object' ? m.default : {}), ...m };
  delete scope.default;
  const names = Object.keys(scope).filter((n) => /^[A-Za-z_$][\\w$]*$/.test(n));
  const given = Object.keys(job.rows[0]);
  const f = new Function(...given, ...names, 'return (' + job.call + ')');
  const got = [];
  for (const row of job.rows) {
    const v = await f(...given.map((g) => row[g]), ...names.map((n) => scope[n]));
    got.push(typeof v === 'boolean' || typeof v === 'number' ? v : { other: v === null ? 'null' : typeof v });
  }
  await end({ got, exports: names, loaded: nodeModule.registerHooks ? [...new Set(loaded)] : null });
} catch (e) {
  await end({ problem: String((e && e.message) || e).split('\\n')[0].slice(0, 300) });
}
`;

const known = (flag: string) => process.allowedNodeEnvironmentFlags.has(flag);
export const TYPES_FLAG =
  ['--experimental-transform-types', '--experimental-strip-types'].find(known) ?? null;
const guard = (root: string): string[] => {
  const permission = ['--permission', '--experimental-permission'].find(known);
  return permission ? [permission, `--allow-fs-read=${root}`, `--allow-fs-read=${root}/*`] : [];
};

/** `root` must be the real path: Node compares paths as they are on disk. */
export function runCode(
  root: string,
  path: string,
  call: string,
  rows: Array<Record<string, unknown>>,
  limitMs = LIMIT_MS,
): Promise<RunResult> {
  const mark = `contextcourt-${randomUUID()} `;
  const job = JSON.stringify({ mark, url: pathToFileURL(path).href, call, rows });
  const args = [...(TYPES_FLAG ? [TYPES_FLAG] : []), ...guard(root)];
  return new Promise((done) => {
    const p = spawn(process.execPath, [...args, '--input-type=module', '-e', RUNNER, '--', job], {
      cwd: root,
      env: { NODE_NO_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const no = (problem: string) => done({ ran: null, problem });
    let out = '';
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      p.kill('SIGKILL');
    }, limitMs);
    p.stdout.on('data', (b: Buffer) => {
      // Code that prints without end must not fill this process's memory.
      out = (out + b.toString()).slice(-1_000_000);
    });
    p.on('error', () => no('Node could not be started'));
    p.on('close', () => {
      clearTimeout(timer);
      const line = out
        .split('\n')
        .reverse()
        .find((l) => l.startsWith(mark));
      if (!line) return no(late ? `it did not finish in ${limitMs / 1000} seconds` : 'it stopped without an answer'); // prettier-ignore
      const r = JSON.parse(line.slice(mark.length)) as Ran & { problem?: string };
      return r.problem ? no(r.problem) : done({ ran: r, problem: null });
    });
  });
}
