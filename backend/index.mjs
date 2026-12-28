import { closure, hash } from './policy.mjs';
// A caller supplies the scoped rules that could apply, including uncited rules.
// Fall back to a full check on changes to dependencies, inputs or evaluator.
export class ReviewIndex {
  constructor(scope) {
    this.scope = scope;
    this.results = new Map();
    this.versions = new Map();
  }
  refresh({ scope, rules, cases, edges, version }, evaluate) {
    if (scope !== this.scope) throw Error('Scope mismatch');
    const next = new Map(rules.map((r) => [r.rule, hash(r)]));
    if (next.size !== rules.length || new Set(cases.map((c) => c.id)).size !== cases.length)
      throw Error('Duplicate identity');
    const signature = hash([cases, edges, version]);
    const changed = [...new Set([...this.versions.keys(), ...next.keys()])].filter(
      (k) => next.get(k) !== this.versions.get(k),
    );
    const affected = new Set(closure(edges, changed)),
      results = new Map(),
      checked = [];
    for (const c of cases) {
      if (this.signature !== signature || affected.has(c.id) || !this.results.has(c.id)) {
        checked.push(c.id);
        results.set(c.id, structuredClone(evaluate(c, rules)));
      } else results.set(c.id, this.results.get(c.id));
    }
    this.results = results;
    this.signature = signature;
    this.versions = next;
    return { changed, checked, results: structuredClone(Object.fromEntries(results)) };
  }
}
