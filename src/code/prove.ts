/**
 * Whether code that was right still is, after a decision changed.
 *
 * For each line that ties code to a decision, the code is run on both sides of
 * every limit that decision has had. What comes back is held against the words
 * in force now, and then against the words they replaced: code that fits the
 * old words exactly is not wrong, it is out of date, and that is a different
 * thing to tell the person who wrote it.
 *
 * A result that did not come from running the code is never a pass.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { sha256 } from '../meko/desk';
import { inForce, quoted, type DecisionOnRecord } from '../meko/record';
import { takesEnv, type Binding, type Found } from './binding';
import { runCode } from './run';
import { amountWords, holds, inWords, probes, readRule, ruleWords, type CodeRule } from './rule';

/** `ended`: the decision was withdrawn and nothing replaced it, so a person has to say what the code should do. */
export type ProofOutcome = 'holds' | 'outdated' | 'wrong' | 'ended' | 'not-run';

export interface ProofRow {
  /** The amount given, in the binding's words. */
  given: number;
  words: string;
  want: boolean | number;
  got: unknown;
}
export interface Proof {
  binding: Binding;
  outcome: ProofOutcome;
  decision: Pick<DecisionOnRecord, 'id' | 'text'> | null;
  /** How the words in force were read, so that a person can see a wrong reading. */
  reads: string | null;
  /** The version the code still follows. */
  follows: (Pick<DecisionOnRecord, 'id' | 'text' | 'until'> & { reads: string }) | null;
  rows: ProofRow[];
  /** The amount that shows it best. */
  witness: ProofRow | null;
  /** The names the file exports, for a test to import. */
  exports: string[];
  environment: string | null;
  /** Every repository file that was loaded, by SHA-256: the result holds for these bytes and no others. */
  sources: Record<string, string>;
  problem: string | null;
  receipt: string;
}

const baseOf = (id: string) => id.replace(/\.v\d+$/, '');
const versionOf = (id: string) => Number(/\.v(\d+)$/.exec(id)?.[1] ?? 1);

/** Every version of a decision, newest first, and the one in force. */
export function versionsOf(record: readonly DecisionOnRecord[], id: string, at: string) {
  const all = record
    .filter((d) => baseOf(d.id) === baseOf(id))
    .sort((a, b) => versionOf(b.id) - versionOf(a.id));
  return { all, now: all.find((d) => inForce(d, at)) ?? null };
}

const receiptOf = (p: Omit<Proof, 'receipt'>): string =>
  `cp_${sha256(JSON.stringify([p.binding.file, p.binding.decision, p.binding.call, p.outcome, p.decision, p.rows, p.sources, p.problem])).slice(0, 12)}`;

interface Read {
  decision: DecisionOnRecord;
  rule: CodeRule;
  limit: number;
}
const readFor = (d: DecisionOnRecord, b: Binding): Read | string => {
  const { rule, problem } = readRule(d);
  if (!rule) return problem;
  if (b.kind === 'answer' && !rule.op)
    return 'its words do not say on which side of the figure the answer changes';
  const limit = inWords(rule.figure, b.given);
  return typeof limit === 'string' ? limit : { decision: d, rule, limit };
};

export async function proveOne(
  root: string,
  found: Found,
  record: readonly DecisionOnRecord[],
  at: string,
): Promise<Proof> {
  const { binding: b } = found;
  const { all, now } = versionsOf(record, b.decision, at);
  const blank: Omit<Proof, 'receipt'> = {
    binding: b,
    outcome: 'not-run',
    decision: now && { id: now.id, text: now.restricted ? '(restricted)' : now.text },
    reads: null,
    follows: null,
    rows: [],
    witness: null,
    exports: [],
    environment: null,
    sources: {},
    problem: null,
  };
  const end = (p: Partial<Proof>): Proof => {
    const proof = { ...blank, ...p };
    return { ...proof, receipt: receiptOf(proof) };
  };
  if (found.problem) return end({ problem: found.problem });
  const path = resolve(root, b.file);
  const own = { [b.file]: sha256(readFileSync(path)) };
  if (all.length === 0) return end({ sources: own, problem: `there is no decision ${b.decision} on record` });
  if (!now) {
    const last = all[0]!;
    const words =
      last.until && inForce({ until: last.until }, at)
        ? `${last.id} is not in force until ${last.from}`
        : `${last.id} ended on ${last.until}, and nothing replaced it`;
    return end({ outcome: 'ended', sources: own, problem: words });
  }
  const current = readFor(now, b);
  if (typeof current === 'string')
    return end({ sources: own, problem: `${now.id} cannot be tested: ${current}` });
  // The versions this one replaced, as far back as they can be read in the same way.
  const before = all
    .slice(all.indexOf(now) + 1)
    .map((d) => readFor(d, b))
    .filter((r): r is Read => typeof r !== 'string' && r.rule.figure.kind === current.rule.figure.kind);
  const environment = current.rule.environment;
  if (takesEnv(b) && !environment)
    return end({
      sources: own,
      problem: `${now.id} names no environment to pass as env: write the value in quotes instead`,
    });

  const { points, between } =
    b.kind === 'value'
      ? { points: [current.limit], between: [] }
      : probes([current.limit, ...before.map((r) => r.limit)], b.given);
  const { ran, problem } = await runCode(
    root,
    path,
    b.call,
    points.map((n) => ({ [b.given]: n, env: environment })),
  );
  if (!ran) return end({ sources: own, problem });
  const sources = Object.fromEntries(
    [path, ...(ran.loaded ?? [])]
      .filter((f) => f.startsWith(root + sep))
      .map((f): [string, string] => [relative(root, f).split(sep).join('/'), sha256(readFileSync(f))])
      .sort(([x], [y]) => (x < y ? -1 : 1)),
  );
  const kind = current.rule.figure.kind;
  const wanted = (r: Read, n: number) => (b.kind === 'value' ? r.limit : holds(r.rule.op!, r.limit, n));
  const rows = points.map((given, i): ProofRow => {
    const got = ran.got[i];
    return {
      given,
      words: amountWords(b.kind === 'value' && typeof got === 'number' ? got : given, b.given, kind),
      want: wanted(current, given),
      got,
    };
  });
  const said = {
    reads: ruleWords(current.rule, b.given, current.limit),
    rows,
    sources,
    environment,
    exports: ran.exports,
  };
  const type = b.kind === 'value' ? 'number' : 'boolean';
  if (rows.some((r) => typeof r.got !== type))
    return end({
      ...said,
      problem: `it does not answer with ${b.kind === 'value' ? 'a number' : 'true or false'}`,
    });
  const bad = rows.filter((r) => r.got !== r.want);
  if (bad.length === 0) return end({ ...said, outcome: 'holds' });
  const old = before.find(
    (r) => r.rule.environment === environment && rows.every((x) => x.got === wanted(r, x.given)),
  );
  return end({
    ...said,
    outcome: old ? 'outdated' : 'wrong',
    witness: bad.find((r) => between.includes(r.given)) ?? bad[0]!,
    follows: old
      ? {
          id: old.decision.id,
          text: old.decision.text,
          until: old.decision.until,
          reads: ruleWords(old.rule, b.given, old.limit),
        }
      : null,
  });
}

/** Four at a time: each is a Node of its own. */
export async function prove(
  dir: string,
  found: Found[],
  record: readonly DecisionOnRecord[],
  at: string,
): Promise<Proof[]> {
  const root = realpathSync(dir);
  const out: Proof[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, found.length) }, async () => {
      while (next < found.length) {
        const i = next++;
        out[i] = await proveOne(root, found[i]!, record, at);
      }
    }),
  );
  return out;
}

/** 0 when all of it holds, 2 when some code breaks a decision, 3 when a person has to say, 4 when nothing was shown. */
export function exitFor(proofs: Proof[]): 0 | 2 | 3 | 4 {
  const has = (...o: ProofOutcome[]) => proofs.some((p) => o.includes(p.outcome));
  return has('outdated', 'wrong') ? 2 : has('ended') ? 3 : proofs.length === 0 || has('not-run') ? 4 : 0;
}

const yes = (v: unknown) => (v === true ? 'yes' : v === false ? 'no' : String(v));
const LABEL: Record<ProofOutcome, string> = {
  holds: 'HOLDS',
  outdated: 'OUT OF DATE',
  wrong: 'WRONG',
  ended: 'DECISION ENDED',
  'not-run': 'NOT TESTED',
};
export function proofWords(p: Proof): string {
  const b = p.binding;
  const lines = [`${LABEL[p.outcome].padEnd(15)}${b.file}:${b.line}  ${b.call}`];
  const add = (s: string) => lines.push(`    ${s}`);
  if (p.problem) add(`${p.problem[0]!.toUpperCase()}${p.problem.slice(1)}.`);
  if (p.decision)
    add(`${p.decision.id} says: ${quoted(p.decision.text)}${p.reads ? ` Read as: ${p.reads}.` : ''}`);
  if (p.follows)
    add(
      `The code still follows ${p.follows.id}, in force until ${p.follows.until ?? 'it was replaced'}: ${p.follows.reads}.`,
    );
  const w = p.witness;
  if (w && b.kind === 'value')
    add(
      `The decision says ${amountWords(Number(w.want), b.given, 'count')} ${b.given}; the code has ${yes(w.got)}.`,
    );
  else if (w) add(`At ${w.words} the decision's answer is ${yes(w.want)}. The code says ${yes(w.got)}.`);
  if (p.environment && !takesEnv(b))
    add(`The decision speaks for ${p.environment}; this code is not told where it runs.`);
  if (p.rows.length)
    add(
      `${p.rows.filter((r) => r.got === r.want).length} of ${p.rows.length} amounts right. Receipt ${p.receipt}.`,
    );
  return lines.join('\n');
}
