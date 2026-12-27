/** Finds the lines in a repository that tie code to a decision, and writes the test a change calls for. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { quoted, type DecisionOnRecord } from '../meko/record';
import { bindingsIn, takesEnv, type Found } from './binding';
import { versionsOf, type Proof } from './prove';
import { TYPES_FLAG } from './run';
import { inWords, readRule } from './rule';

const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const OTHER = /\.(?:py|go|rb|rs|java|kt|cs|php|sql|ya?ml|json|toml|env|sh)$/;
const LARGE = 1_000_000;
const MARK = '// Written by contextcourt prove.';

export interface CodeFile {
  path: string;
  text: string;
}
/** Tracked files and new ones git does not ignore, as they are on disk. */
export function codeFiles(dir: string): { root: string; files: CodeFile[] } {
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 100_000_000 });
  const top = git('rev-parse', '--show-toplevel');
  if (top.status !== 0) throw new Error(`${dir} is not in a git repository.`);
  const root = realpathSync(top.stdout.trim());
  const listed = spawnSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], {
    encoding: 'utf8',
    maxBuffer: 100_000_000,
  });
  if (listed.status !== 0) throw new Error('git could not list the files.');
  const files = [...new Set(listed.stdout.split('\0'))]
    .filter((p) => CODE.test(p) || OTHER.test(p))
    .sort()
    .flatMap((path): CodeFile[] => {
      try {
        // A link may lead out of the repository.
        const real = realpathSync(resolve(root, path));
        if (!real.startsWith(root + sep)) return [];
        const text = readFileSync(real, 'utf8');
        return text.length > LARGE ? [] : [{ path, text }];
      } catch {
        return [];
      }
    });
  return { root, files };
}

/** The repository's name for the trace: where it is pushed to, or its folder. Never a login. */
export function repoName(root: string): string {
  const r = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
  const m = r.status === 0 ? /([^/:@\s]+\/[^/:@\s]+?)(?:\.git)?\/?\s*$/.exec(r.stdout) : null;
  return m?.[1] ?? basename(root);
}

export const boundIn = (files: CodeFile[]): Found[] =>
  files.filter((f) => CODE.test(f.path)).flatMap((f) => bindingsIn(f.path, f.text));

export interface Mention {
  file: string;
  line: number;
  decision: string;
  figure: string;
}
const NUMBER = /(?<![\w.])\d[\d_,]*(?:\.\d+)?(?![\w.])/g;
const stem = (w: string) => w.toLowerCase().replace(/s$/, '');
/**
 * Places that still have a figure a decision no longer gives, and that nothing
 * tests. A number on a line about the same thing: a place to look, not a finding.
 */
export function oldFigures(
  files: CodeFile[],
  found: Found[],
  record: readonly DecisionOnRecord[],
  at: string,
): Mention[] {
  const bound = new Set(found.map((f) => `${f.binding.file} ${f.binding.decision.replace(/\.v\d+$/, '')}`));
  const looks = record
    .filter((d) => !/\.v\d+$/.test(d.id))
    .flatMap((d) => {
      const { all, now } = versionsOf(record, d.id, at);
      const figure = (x: DecisionOnRecord) => {
        const { rule } = readRule(x);
        if (!rule || !/^(?:usd|eur|gbp)$/.test(rule.figure.kind)) return [];
        return [rule.figure.value, inWords(rule.figure, 'cents')].filter(
          (n): n is number => typeof n === 'number',
        );
      };
      const current = new Set(now ? figure(now) : []);
      const old = new Set(
        all
          .filter((x) => x !== now)
          .flatMap(figure)
          .filter((n) => !current.has(n) && n >= 10),
      );
      const about = new Set((/^\W*(?:only\s+)?([a-z][\w-]{3,})/i.exec(d.text) ?? []).slice(1).map(stem));
      return old.size && about.size
        ? [{ id: d.id, old, about: [...about][0]!, texts: all.map((x) => x.text) }]
        : [];
    });
  return files.flatMap((f) =>
    f.text.startsWith(MARK)
      ? []
      : looks.flatMap((l): Mention[] => {
          if (bound.has(`${f.path} ${l.id}`)) return [];
          if (!`${f.path} ${f.text}`.toLowerCase().includes(l.about)) return [];
          return f.text.split('\n').flatMap((line, i) => {
            // The decision itself, written down in a file, is not a place that was missed.
            if (l.texts.some((t) => line.includes(t))) return [];
            const figure = line.match(NUMBER)?.find((n) => l.old.has(Number(n.replace(/[_,]/g, ''))));
            return figure ? [{ file: f.path, line: i + 1, decision: l.id, figure }] : [];
          });
        }),
  );
}

/** A test for `node --test` that fails on the code as it is and passes once it does what the decision says. */
export function testFor(p: Proof, from: string): string {
  const { binding: b } = p;
  const names = p.exports.filter((n) =>
    new RegExp(`(?<![\\w.$])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(b.call),
  );
  const env = takesEnv(b);
  const row = (r: Proof['rows'][number]) =>
    `  [${JSON.stringify(r.words)}, ${r.given}, ${JSON.stringify(r.want)}],`;
  return [
    `${MARK} Change the decision, not this file.`,
    `// ${p.decision!.id}: ${quoted(p.decision!.text)}`,
    `import assert from 'node:assert/strict';`,
    `import { test } from 'node:test';`,
    `import { ${names.join(', ')} } from ${JSON.stringify(from)};`,
    '',
    ...(env ? [`const env = ${JSON.stringify(p.environment)};`] : []),
    'for (const [amount, given, expected] of [',
    ...p.rows.map(row),
    '])',
    b.kind === 'value'
      ? `  test(\`${p.decision!.id}: the value is \${given} ${b.given}\`, () => assert.equal(${b.call}, expected));`
      : `  test(\`${p.decision!.id} at \${amount}\`, () => {\n    const ${b.given} = given;\n    assert.equal(${b.call}, expected);\n  });`,
    '',
  ].join('\n');
}

export interface Written {
  path: string;
  run: string;
}
/** One test file for each piece of code that breaks its decision. Never writes over a file it did not write. */
export function writeTests(root: string, dir: string, proofs: Proof[]): Written[] {
  const into = resolve(dir);
  const taken = new Set<string>();
  return proofs
    .filter((p) => p.outcome === 'outdated' || p.outcome === 'wrong')
    .map((p) => {
      const base = `${p.binding.decision}-${basename(p.binding.file).replace(/\.\w+$/, '')}`
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-');
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
      taken.add(name);
      const path = resolve(into, `${name}.test.mjs`);
      if (existsSync(path) && !readFileSync(path, 'utf8').startsWith(MARK))
        throw new Error(`${path} is there already and was not written by prove, so it was left alone.`);
      const from = relative(dirname(path), resolve(root, p.binding.file)).split(sep).join('/');
      mkdirSync(into, { recursive: true });
      writeFileSync(path, testFor(p, from.startsWith('.') ? from : `./${from}`));
      const flag = TYPES_FLAG && /ts$/.test(p.binding.file) ? `${TYPES_FLAG} ` : '';
      return { path, run: `node ${flag}--test ${relative(process.cwd(), path) || path}` };
    });
}
