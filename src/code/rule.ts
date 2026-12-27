/**
 * A decision's words as something code can be held to: one figure, and on which
 * side of it the words put an amount.
 *
 * Far stricter than the plan check, because a wrong reading here would become a
 * wrong test. One sentence with one figure, or it says why not. A limit is read
 * as the place where the answer changes, so both sides of it are tested.
 */
import { extractCondition, parseAmount, type ConditionOp } from '../core/conditions';
import { HEDGE, extractEnvironment, splitSentences } from '../core/normalizer';
import type { DecisionOnRecord } from '../meko/record';

export type Kind = 'usd' | 'eur' | 'gbp' | 'time' | 'months' | 'percent' | 'count';
export interface Figure {
  /** In the kind's own base: dollars, seconds, months, percent, or a bare count. */
  value: number;
  kind: Kind;
}
export interface CodeRule {
  figure: Figure;
  /** Where the words put an amount, or null when they only give a value ("the threshold is $5,000"). */
  op: Exclude<ConditionOp, '='> | null;
  environment: string | null;
}
export type Read = { rule: CodeRule; problem: null } | { rule: null; problem: string };

/** What a binding can hand to the code, and how much of the kind's base one of it is. */
const GIVEN: Record<string, { kinds: Kind[]; factor: number; step: number }> = {
  cents: { kinds: ['usd', 'eur', 'gbp'], factor: 0.01, step: 1 },
  amount: { kinds: ['usd', 'eur', 'gbp'], factor: 1, step: 0.01 },
  dollars: { kinds: ['usd'], factor: 1, step: 0.01 },
  euros: { kinds: ['eur'], factor: 1, step: 0.01 },
  pounds: { kinds: ['gbp'], factor: 1, step: 0.01 },
  ms: { kinds: ['time'], factor: 0.001, step: 1 },
  seconds: { kinds: ['time'], factor: 1, step: 1 },
  minutes: { kinds: ['time'], factor: 60, step: 1 },
  hours: { kinds: ['time'], factor: 3600, step: 1 },
  days: { kinds: ['time'], factor: 86_400, step: 1 },
  weeks: { kinds: ['time'], factor: 604_800, step: 1 },
  months: { kinds: ['months'], factor: 1, step: 1 },
  years: { kinds: ['months'], factor: 12, step: 1 },
  percent: { kinds: ['percent'], factor: 1, step: 1 },
  count: { kinds: ['count'], factor: 1, step: 1 },
};
export const GIVEN_WORDS = Object.keys(GIVEN);

const FIGURE =
  /(?<![\w.,-])([$€£]\s?)?(\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|thousand|million))?)(?![\w])(?:\s*(%|percent\b|usd\b|eur\b|gbp\b|dollars?\b|euros?\b|pounds?\b|[a-z]+))?/gi;
const TIME: Array<[RegExp, number]> = [
  [/^(?:ms|milliseconds?)$/, 0.001],
  [/^(?:s|secs?|seconds?)$/, 1],
  [/^(?:mins?|minutes?)$/, 60],
  [/^(?:h|hrs?|hours?)$/, 3600],
  [/^days?$/, 86_400],
  [/^(?:weeks?|wks?)$/, 604_800],
];
/** Floating point leaves 0.30000000000000004 behind, and a boundary has to be exact. */
const exact = (n: number): number => Math.round(n * 1e6) / 1e6;

function figureOf(m: RegExpMatchArray): Figure | string {
  const value = parseAmount(m[2]!);
  if (value === null) return 'its figure cannot be read';
  const unit = (m[3] ?? '').toLowerCase();
  if (m[1]?.includes('€') || /^eur/.test(unit)) return { value, kind: 'eur' };
  if (m[1]?.includes('£') || /^(?:gbp|pounds?)$/.test(unit)) return { value, kind: 'gbp' };
  if (m[1] || /^(?:usd|dollars?)$/.test(unit)) return { value, kind: 'usd' };
  if (unit === '%' || unit === 'percent') return { value, kind: 'percent' };
  if (/^(?:[kmgt]i?b|(?:kilo|mega|giga|tera)?bytes?)$/.test(unit))
    return 'a size can mean two numbers of bytes (1000 or 1024)';
  if (/^months?$/.test(unit)) return { value, kind: 'months' };
  if (/^years?$/.test(unit)) return { value: value * 12, kind: 'months' };
  const time = TIME.find(([re]) => re.test(unit));
  return time ? { value: exact(value * time[1]), kind: 'time' } : { value, kind: 'count' };
}

/** On which side of the figure the words put an amount. */
function sideOf(text: string): CodeRule['op'] {
  if (/\bexceed(?:s|ed|ing)?\b/i.test(text)) return '>';
  if (/\b(?:capped\s+at|limited\s+to|(?:a\s+)?max(?:imum)?(?:\s+of)?)\s+[$€£]?\s?\d/i.test(text)) return '<=';
  if (/\bmin(?:imum)?(?:\s+of)?\s+[$€£]?\s?\d/i.test(text)) return '>=';
  const c = extractCondition(text)?.condition;
  return c && c.op !== '=' ? c.op : null;
}

export function readRule(d: DecisionOnRecord): Read {
  const no = (problem: string): Read => ({ rule: null, problem });
  if (d.restricted) return no('it is marked restricted');
  if (d.stale) return no('it is marked stale');
  if (splitSentences(d.text).length !== 1) return no('it says more than one thing');
  if (HEDGE.test(d.text)) return no('its words are not firm');
  if (/\b(?:except|unless|apart\s+from|other\s+than|excluding|only\s+(?:if|when))\b/i.test(d.text))
    return no('it has an exception, which one figure cannot test');
  const figures = [...d.text.matchAll(FIGURE)];
  if (figures.length === 0) return no('it has no figure to test');
  if (figures.length > 1) return no('it has more than one figure');
  const figure = figureOf(figures[0]!);
  if (typeof figure === 'string') return no(figure);
  return {
    rule: { figure, op: sideOf(d.text), environment: extractEnvironment(d.text) },
    problem: null,
  };
}

/** A figure in the words a binding uses, or why it cannot be put that way. */
export function inWords(f: Figure, word: string): number | string {
  const g = GIVEN[word]!;
  if (!g.kinds.includes(f.kind)) return `the decision's figure cannot be given in ${word}`;
  const n = exact(f.value / g.factor);
  return Math.abs(n / g.step - Math.round(n / g.step)) < 1e-6
    ? n
    : `the decision's figure is not a whole number of ${word}`;
}

export const holds = (op: NonNullable<CodeRule['op']>, limit: number, n: number): boolean =>
  op === '>' ? n > limit : op === '>=' ? n >= limit : op === '<' ? n < limit : n <= limit;

/**
 * The amounts to try: each side of every limit the decision has had, one round
 * amount between neighbours, and half and double the limit in force.
 */
export function probes(limits: number[], word: string): { points: number[]; between: number[] } {
  const { step } = GIVEN[word]!;
  const sorted = [...new Set(limits)].sort((a, b) => a - b);
  const between = sorted.slice(1).flatMap((hi, i) => {
    const lo = sorted[i]!;
    const round = 10 ** Math.floor(Math.log10(hi - lo));
    const n = exact((Math.floor(lo / round) + 1) * round);
    return n > lo && n < hi ? [n] : [];
  });
  const now = limits[0]!;
  const all = [
    ...sorted.flatMap((t) => [t - step, t, t + step]),
    ...between,
    Math.floor(now / 2 / step) * step,
    now * 2,
  ];
  return {
    points: [...new Set(all.map(exact))].filter((n) => n >= 0).sort((a, b) => a - b),
    between,
  };
}

const MONEY: Partial<Record<Kind, string>> = { usd: '$', eur: '€', gbp: '£' };
/** An amount as a person would write it: 250000 cents as $2,500. */
export function amountWords(n: number, word: string, kind: Kind): string {
  const sign = MONEY[kind];
  if (!sign) return `${n.toLocaleString('en-US')} ${word === 'count' ? '' : word}`.trim();
  const v = exact(n * GIVEN[word]!.factor);
  return `${sign}${v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2 })}`;
}
const SIDE = { '>=': 'from', '>': 'above', '<=': 'up to', '<': 'below' } as const;
export const ruleWords = (r: CodeRule, word: string, limit: number): string =>
  `${r.op ? `${SIDE[r.op]} ` : ''}${amountWords(limit, word, r.figure.kind)}${r.environment ? ` in ${r.environment}` : ''}`;
