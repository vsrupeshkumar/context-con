// Restricted affirmative grammar. Ambiguous polarity, subjects and mixed units abstain.
import { cents, plan } from './policy.mjs';
export function interpret(text, policies) {
  const clauses = [];
  for (const match of text.matchAll(/[^;\n]+/g)) {
    const quote = match[0],
      s = quote.trim().replace(/\.$/, '').toLowerCase();
    const row = { quote, offset: match.index, verdict: 'UNCHECKED', reason: 'unsupported' };
    let found = s.match(
      /^production refunds (require|reject) approval (at least|above) \$(\d+(?:\.\d{1,2})?) usd$/,
    );
    let unit, limit;
    if (found) {
      unit = 'USD-cent';
      try {
        limit = cents(found[3]) + (found[2] === 'above' ? 1 : 0);
      } catch {
        limit = null;
      }
      if (found[1] === 'reject') {
        row.reason = 'rejected alternative';
        limit = null;
      }
    } else if ((found = s.match(/^production refund evidence upload cap (\d+) (mb|mib|bytes)$/))) {
      unit = 'byte';
      limit = Number(found[1]) * { mb: 1000000, mib: 1048576, bytes: 1 }[found[2]];
    } else if (
      (found = s.match(/^production export link valid for less than (\d+|fifteen) (minutes|seconds|ms)$/))
    ) {
      unit = 'ms';
      limit =
        (found[1] === 'fifteen' ? 15 : Number(found[1])) * { minutes: 60000, seconds: 1000, ms: 1 }[found[2]];
    }
    const eligible = policies.filter((p) => p.unit === unit);
    if (Number.isSafeInteger(limit) && limit > 0) {
      if (eligible.length > 1) Object.assign(row, { verdict: 'REVIEW', reason: 'multiple active sources' });
      else if (eligible.length === 1) {
        const p = eligible[0];
        if (p.op === { 'USD-cent': '>=', byte: '<=', ms: '<' }[unit]) {
          const ok = unit === 'byte' ? limit <= p.limit : limit === p.limit;
          Object.assign(row, {
            verdict: ok ? 'CLEAR' : 'STOP',
            reason: ok ? 'compatible' : 'boundary differs',
            limit,
            unit,
            revision: p.revision,
            source: p.quote,
            witness: ok ? null : unit === 'byte' ? p.limit + 1 : Math.min(p.limit, limit),
          });
        }
      }
    }
    clauses.push(row);
  }
  return { ...plan(clauses), clauses };
}
