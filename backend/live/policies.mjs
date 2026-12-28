// One set of authenticated, effective policies shared by all matching requests.
// The host owns both the scope and public keys. No request may supply either.
import { createPublicKey } from 'node:crypto';
import { z } from 'zod';
import { apiVersions, current, evaluate, hash, key, plan } from '../policy.mjs';

export const name = z.string().regex(/^[\w.:-]{1,100}$/);
const scope = z.object({ tenant: name, datapack: name, rule: name });

export function registry(host) {
  const home = scope.parse(host.scope);
  const rules = z.array(name).parse(host.rules ?? [home.rule]);
  const allowed = new Map(rules.map((rule) => [rule, { ...home, rule }]));
  if (!allowed.has(home.rule) || allowed.size !== rules.length) throw Error('Invalid host rules');
  const keys = new Map();
  for (const k of host.keys) {
    const actor = name.parse(k.actor);
    if (keys.has(actor)) throw Error('Duplicate actor');
    const scopes = k.scopes.map((s) => key(scope.parse(s)));
    keys.set(actor, { role: k.role, scopes, publicKey: createPublicKey(k.publicKey) });
  }
  return { home, keys, allowed };
}

// Units are explicit. A new revision switching dimensions cannot reinterpret old facts.
export const checkSchema = z.strictObject({
  rule: name,
  unit: z.enum(['USD-cent', 'byte', 'ms', 'api']),
  facts: z.strictObject({
    env: name.optional(),
    currency: name.optional(),
    merchant: name.optional(),
    visibility: name.optional(),
    client: name.optional(),
  }),
  input: z.union([z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), name]),
  proposal: z.boolean().optional(),
}).refine((c) => (c.unit === 'api') === (typeof c.input === 'string'));

export class ActiveRules {
  constructor(db, registry) {
    this.registry = registry;
    this.cache = new Map();
    this.generation = db.prepare('SELECT count(*) AS n FROM events WHERE scope=?');
    this.history = db.prepare('SELECT body,seen FROM events WHERE scope=? ORDER BY rowid');
  }

  resolve(rule, now, fresh = false) {
    const scope = this.registry.allowed.get(rule);
    if (!scope) return { digest: 'unavailable', error: 'Rule no longer authorized' };
    const id = key(scope);
    const generation = this.generation.get(id).n;
    const prior = this.cache.get(rule);
    // Journal events are append-only. Check both clock directions to handle rollback.
    if (!fresh && prior?.generation === generation && prior.from <= now && now < prior.until)
      return prior;
    const events = this.history.all(id).map((r) => ({ signed: JSON.parse(r.body), seen: r.seen }));
    const at = new Date(now).toISOString();
    const { candidates, grants, invalid } = current(events, { known: at, event: at }, this.registry.keys, scope);
    let until = Infinity;
    for (const { signed: { body }, seen } of events) {
      for (const iso of [seen, body.from, body.until, body.expiry]) {
        const boundary = Date.parse(iso);
        if (boundary > now && boundary < until) until = boundary;
      }
    }
    // Expiring an API exception changes applicability even with identical policy bytes.
    const validity = candidates.map((p) => {
      if (p.unit !== 'api') return false;
      const exempt = now < Date.parse(p.expiry);
      const versions = apiVersions(p);
      // Invalidate older cached abstentions for newly supported targets only.
      return versions.length > 2 ? { exempt, versions } : exempt;
    });
    const resolved = {
      digest: hash([id, candidates, grants, validity, invalid]),
      generation, from: now, until, candidates, grants,
      error: invalid.length ? 'Journal authority could not be verified' : null,
    };
    if (!fresh) this.cache.set(rule, resolved);
    return resolved;
  }
}

function inspect(check, active, at) {
  const row = { rule: check.rule, digest: active.digest, verdict: 'UNCHECKED' };
  if (active.error) return { ...row, reason: active.error };
  if (!active.candidates.length) return { ...row, reason: 'No active policy' };
  if (active.candidates.length > 1)
    return { ...row, verdict: 'REVIEW', reason: 'Multiple active policies' };
  const [p] = active.candidates;
  const source = { revision: p.revision, quote: p.quote, source: p.source };
  if (p.unit !== check.unit) return { ...row, ...source, reason: 'Unit changed' };
  const answer = evaluate(p, check.facts, at, check.input, active.grants);
  if (answer.conflict) return { ...row, ...source, ...answer, verdict: 'REVIEW' };
  if (typeof answer.expected !== 'boolean') return { ...row, ...source, ...answer };
  if (check.proposal === undefined) return { ...row, ...source, ...answer, missing: 'proposal' };
  return {
    ...row, ...source, ...answer,
    verdict: answer.expected === check.proposal ? 'CLEAR' : 'STOP',
  };
}

export function assess(checks, active, at) {
  const details = checks.map((check) => inspect(check, active.get(check.rule), at));
  return { verdict: plan(details).verdict, details };
}
