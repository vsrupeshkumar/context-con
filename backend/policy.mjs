// Only approved, structured input can determine a verdict. No expression evaluation.
import { z } from 'zod';
import { createHash, sign, verify } from 'node:crypto';
export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const name = z.string().regex(/^[\w.:-]{1,100}$/),
  iso = z.iso.datetime({ offset: true });
const scope = { tenant: name, datapack: name, rule: name };
const base = {
  ...scope,
  revision: name,
  previous: name.nullable(),
  actor: name,
  source: z.string().min(1),
  quote: z.string().min(1),
  from: iso,
  until: iso.nullable(),
};
const test = z.enum(['>=', '<=', '<']);
export const policy = z
  .discriminatedUnion('unit', [
    ...['USD-cent', 'byte', 'ms'].map((unit) =>
      z.strictObject({
        ...base,
        unit: z.literal(unit),
        op: test,
        limit: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER - 1),
      }),
    ),
    z.strictObject({ ...base, unit: z.literal('api'), target: name, client: name, expiry: iso }),
  ])
  .refine((p) => !p.until || Date.parse(p.until) > Date.parse(p.from));
const grant = z
  .strictObject({
    ...scope,
    actor: name,
    revision: name,
    merchant: name,
    expected: z.boolean(),
    from: iso,
    until: iso,
    reason: z.string().min(1),
  })
  .refine((g) => Date.parse(g.from) < Date.parse(g.until));
const answer = z.strictObject({
  ...scope,
  actor: name,
  checkpoint: z.string().length(64),
  field: name,
  value: name,
});
const schemas = { policy, grant, answer };
export const key = (p) => JSON.stringify([p.tenant, p.datapack, p.rule]);
// Retain the original comparison set and include the actual contract target.
export const apiVersions = (p) => [...new Set(['v2', 'v1', p.target])];
export function cents(text) {
  if (!/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) throw Error('Expected decimal dollars');
  const [w, f = ''] = text.split('.'),
    v = Number(w + f.padEnd(2, '0'));
  if (!Number.isSafeInteger(v)) throw Error('Unsafe amount');
  return v;
}
function bytes(type, body) {
  return Buffer.from(JSON.stringify(['court-v1', type, body]));
}
export function attest(type, input, secret) {
  const body = schemas[type].parse(input);
  return { type, body, signature: sign(null, bytes(type, body), secret).toString('base64') };
}
export function authenticate(envelope, keys, scope) {
  const { type, signature } = envelope;
  if (!Object.hasOwn(schemas, type)) throw Error('Unsupported message');
  const body = schemas[type].parse(envelope.body),
    owner = keys.get(body.actor);
  if (
    key(body) !== key(scope) ||
    owner?.role !== 'maintainer' ||
    !owner.scopes.includes(key(body)) ||
    owner.publicKey.asymmetricKeyType !== 'ed25519' ||
    !verify(null, bytes(type, body), owner.publicKey, Buffer.from(signature, 'base64'))
  )
    throw Error('Untrusted assertion');
  return body;
}
export function current(records, query, keys, scope) {
  const known = Date.parse(iso.parse(query.known)),
    at = Date.parse(iso.parse(query.event));
  const observed = records.filter((r) => Date.parse(iso.parse(r.seen)) <= known);
  const rules = [],
    grants = new Map(),
    invalid = [];
  for (const { signed } of observed) {
    let body;
    try {
      body = authenticate(signed, keys, scope);
    } catch {
      invalid.push(hash(signed));
      continue;
    }
    if (signed.type === 'policy') rules.push(body);
    if (signed.type === 'grant' && Date.parse(body.from) <= at && at < Date.parse(body.until))
      grants.set(hash(body), body);
  }
  const active = rules.filter((p) => Date.parse(p.from) <= at);
  const superseded = new Set(active.map((p) => p.previous));
  const candidates = [
    ...new Map(
      active
        .filter((p) => !superseded.has(p.revision) && (!p.until || at < Date.parse(p.until)))
        .map((p) => [hash(p), p]),
    ).values(),
  ];
  return { candidates, grants: [...grants.values()], invalid };
}
export function evaluate(input, facts, event, value, grants = []) {
  const p = policy.parse(input),
    at = Date.parse(iso.parse(event));
  if (at < Date.parse(p.from) || (p.until && at >= Date.parse(p.until))) return { reason: 'inactive' };
  if (p.unit === 'api') {
    if (!facts.visibility) return { missing: 'visibility' };
    if (facts.visibility !== 'public') return { reason: 'outside' };
    if (!facts.client) return { missing: 'client' };
    if (facts.client === p.client && at < Date.parse(p.expiry)) return { reason: 'exception' };
    if (!apiVersions(p).includes(value)) return { reason: 'unknown version' };
    return { expected: value === p.target };
  }
  if (!facts.env) return { missing: 'env' };
  if (facts.env !== 'production') return { reason: 'outside' };
  if (p.unit === 'USD-cent') {
    if (!facts.currency) return { missing: 'currency' };
    if (facts.currency !== 'USD') return { reason: 'outside' };
  }
  if (!Number.isSafeInteger(value) || value < 0) return { reason: 'invalid quantity' };
  const applicable = grants.filter(
    (g) =>
      key(g) === key(p) && g.revision === p.revision && at >= Date.parse(g.from) && at < Date.parse(g.until),
  );
  if (applicable.length && !facts.merchant) return { missing: 'merchant' };
  const choices = new Set(applicable.filter((g) => g.merchant === facts.merchant).map((g) => g.expected));
  if (choices.size > 1) return { conflict: true };
  return {
    expected: choices.size
      ? [...choices][0]
      : p.op === '>='
        ? value >= p.limit
        : p.op === '<='
          ? value <= p.limit
          : value < p.limit,
  };
}
export function decide(records, q, keys, scope) {
  const { candidates, grants, invalid } = current(records, q, keys, scope);
  const sources = candidates.map((p) => ({
    revision: p.revision,
    quote: p.quote,
    source: p.source,
    digest: hash(p),
  }));
  const evidence = [key(scope), q, sources, grants.map(hash).sort()];
  if (candidates.length === 1 && candidates[0].unit === 'api') {
    const versions = apiVersions(candidates[0]);
    if (versions.length > 2) evidence.push({ versions });
  }
  // Preserve established checkpoints for verified histories. Never bind a
  // partly unverifiable journal to a previously valid, older decision.
  if (invalid.length) evidence.push([...invalid].sort());
  const binding = hash(evidence);
  const check = invalid.length
    ? { reason: 'Journal authority could not be verified' }
    : candidates.length === 1
      ? evaluate(candidates[0], q.facts, q.event, q.input, grants)
      : {};
  const verdict =
    candidates.length > 1 || check.conflict
      ? 'REVIEW'
      : typeof check.expected !== 'boolean' || typeof q.proposal !== 'boolean'
        ? 'UNCHECKED'
        : check.expected === q.proposal
          ? 'CLEAR'
          : 'STOP';
  return {
    binding,
    verdict,
    sources,
    invalid,
    ...check,
    question: check.missing ? 'What is the ' + check.missing + '?' : null,
  };
}
export function plan(results) {
  const automated = results.filter((r) => ['CLEAR', 'STOP'].includes(r.verdict)).length;
  return {
    total: results.length,
    automated,
    human: 0,
    unresolved: results.length - automated,
    verdict: results.some((r) => r.verdict === 'STOP')
      ? 'STOP'
      : results.some((r) => r.verdict === 'REVIEW')
        ? 'REVIEW'
        : automated && automated === results.length
          ? 'CLEAR'
          : 'UNCHECKED',
  };
}
export function closure(edges, roots) {
  const dirty = new Set(roots);
  const index = new Map();
  for (const [from, to] of edges) {
    if (!index.has(from)) index.set(from, []);
    index.get(from).push(to);
  }
  for (const node of dirty) for (const next of index.get(node) ?? []) dirty.add(next);
  return [...dirty];
}
