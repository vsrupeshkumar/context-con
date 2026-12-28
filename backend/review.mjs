import { interpret } from './clauses.mjs';
import { current } from './policy.mjs';
import { Journal } from './journal.mjs';
import { key } from './policy.mjs';
import { snapshot, execute } from './proof.mjs';
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const [host, job] = process.argv.slice(2);
const h = read(host),
  request = read(job);
if (!isAbsolute(h.database)) throw Error('Provide an absolute private journal path');
const keys = new Map(
  h.keys.map((k) => [
    k.actor,
    { role: k.role, publicKey: createPublicKey(k.publicKey), scopes: k.scopes.map(key) },
  ]),
);
if (keys.size !== h.keys.length) throw Error('Duplicate actor');
const j = new Journal(h.database, h.scope, keys);
try {
  const run = () => {
    switch (request.op) {
      case 'preview':
        return j.preview(request.signed, request.queries);
      case 'append':
        return { inserted: j.append(request.signed, request.generation) };
      case 'plan': {
        const active = current(j.history(), request.query, keys, h.scope);
        if (active.invalid.length)
          return { verdict: 'UNCHECKED', reason: 'Journal authority could not be verified' };
        if (active.grants.length)
          return { verdict: 'UNCHECKED', reason: 'Evaluate merchant exception with a scoped query' };
        return interpret(request.text, active.candidates);
      }
      case 'query':
        return j.query(request.query);
      case 'resume':
        return j.resume(request.query, request.answer);
      case 'prove': {
        if (!h.trustedRoot || !isAbsolute(h.trustedRoot) || !h.policy || key(h.policy) !== key(h.scope))
          throw Error('Host must bind a trusted repository and contract');
        return execute(snapshot(h.trustedRoot), h.policy, { trusted: true });
      }
      default:
        throw Error('Unknown operation');
    }
  };
  process.stdout.write(JSON.stringify(run()) + '\n');
} finally {
  j.close();
}
