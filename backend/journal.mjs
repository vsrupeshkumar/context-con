// Single host SQLite profile. Keep the journal and public-key registry host-owned.
import { DatabaseSync } from 'node:sqlite';
import { authenticate, decide, hash, key } from './policy.mjs';
export class Journal {
  constructor(path, scope, keys) {
    this.scope = scope;
    this.id = key(scope);
    this.keys = keys;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=15000;
 CREATE TABLE IF NOT EXISTS events(scope TEXT,id TEXT,body TEXT,seen TEXT,PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS checks(scope TEXT,binding TEXT,body TEXT,answer TEXT,PRIMARY KEY(scope,binding));
 CREATE TABLE IF NOT EXISTS jobs(scope TEXT,id TEXT,payload TEXT,generation INTEGER,token INTEGER DEFAULT 0,expires INTEGER,state TEXT,result TEXT,delivery TEXT,PRIMARY KEY(scope,id));`);
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const x = fn();
      this.db.exec('COMMIT');
      return x;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close() {
    this.db.close();
  }
  history() {
    return this.db
      .prepare('select body,seen from events where scope=? order by rowid')
      .all(this.id)
      .map((r) => ({ signed: JSON.parse(r.body), seen: r.seen }));
  }
  generation() {
    return this.db.prepare('select count(*) as n from events where scope=?').get(this.id).n;
  }
  preview(signed, qs) {
    const body = authenticate(signed, this.keys, this.scope);
    if (signed.type === 'answer') throw Error('Use resume');
    const past = this.history();
    if (
      signed.type === 'policy' &&
      past.some(
        (r) =>
          r.signed.type === 'policy' &&
          r.signed.body.revision === body.revision &&
          hash(r.signed.body) !== hash(body),
      )
    )
      throw Error('Immutable revision');
    const proposed = [...past, { signed, seen: new Date().toISOString() }];
    return {
      generation: past.length,
      changes: qs.map((q) => ({
        before: decide(past, q, this.keys, this.scope),
        after: decide(proposed, q, this.keys, this.scope),
      })),
    };
  }
  append(signed, expected) {
    return this.tx(() => {
      const id = hash([signed.type, authenticate(signed, this.keys, this.scope)]);
      if (this.db.prepare('select 1 from events where scope=? and id=?').get(this.id, id)) return false;
      if (expected !== this.generation()) throw Error('Stale preview');
      this.preview(signed, []);
      this.db
        .prepare('insert into events values(?,?,?,?)')
        .run(this.id, id, JSON.stringify(signed), new Date().toISOString());
      return true;
    });
  }
  #checkpoint(result) {
    return this.db
      .prepare('insert or ignore into checks values(?,?,?,NULL)')
      .run(this.id, result.binding, JSON.stringify(result)).changes === 1;
  }
  query(q) {
    return this.tx(() => {
      const result = decide(this.history(), q, this.keys, this.scope);
      return { ...result, reused: !this.#checkpoint(result) };
    });
  }
  resume(q, signed) {
    return this.tx(() => {
      const a = authenticate(signed, this.keys, this.scope),
        past = this.history(),
        prior = decide(past, q, this.keys, this.scope);
      if (signed.type !== 'answer' || a.checkpoint !== prior.binding || prior.missing !== a.field)
        throw Error('Wrong case or fact');
      const x = this.db
        .prepare('select answer from checks where scope=? and binding=?')
        .get(this.id, prior.binding);
      if (!x || (x.answer && hash(JSON.parse(x.answer)) !== hash(a)))
        throw Error('Missing or conflicting checkpoint');
      this.db
        .prepare('update checks set answer=? where scope=? and binding=?')
        .run(JSON.stringify(a), this.id, prior.binding);
      const updated = { ...q, facts: { ...q.facts, [a.field]: a.value } };
      const result = decide(past, updated, this.keys, this.scope);
      // A second missing fact needs its own checkpoint in the same transaction.
      if (result.missing) this.#checkpoint(result);
      return { prior: prior.binding, reused: !!x.answer, result };
    });
  }
  job(id) {
    return this.db.prepare('select * from jobs where scope=? and id=?').get(this.id, id);
  }
  claim(id, payload, generation, lease = 60) {
    return this.tx(() => {
      if (!Number.isSafeInteger(lease) || lease < 1 || !id || generation !== this.generation())
        throw Error('Invalid or stale claim');
      this.db
        .prepare(
          "insert or ignore into jobs(scope,id,payload,generation,state,expires) values(?,?,?,?,'working',0)",
        )
        .run(this.id, id, hash(payload), generation);
      const j = this.job(id);
      if (j.payload !== hash(payload) || j.generation !== generation) throw Error('Intent changed');
      return (
        this.db
          .prepare(
            "update jobs set token=token+1,expires=unixepoch()+? where scope=? and id=? and state='working' and expires<=unixepoch() returning token",
          )
          .get(lease, this.id, id)?.token ?? null
      );
    });
  }
  renew(id, token, lease = 60) {
    if (!Number.isSafeInteger(lease) || lease < 1) throw Error('Invalid lease');
    return (
      this.db
        .prepare(
          "update jobs set expires=unixepoch()+? where scope=? and id=? and token=? and state='working' and expires>unixepoch() and generation=(select count(*) from events where scope=?)",
        )
        .run(lease, this.id, id, token, this.id).changes === 1
    );
  }
  finish(id, token, result) {
    if (!['STOP', 'CLEAR', 'REVIEW', 'UNCHECKED'].includes(result)) throw Error('Unknown verdict');
    return (
      this.db
        .prepare(
          "update jobs set result=?,state='pending' where scope=? and id=? and token=? and expires>unixepoch() and state='working' and generation=(select count(*) from events where scope=?)",
        )
        .run(result, this.id, id, token, this.id).changes === 1
    );
  }
  async deliver(id, provider, approved) {
    const j = this.job(id);
    if (!j || !j.result) return 'hold';
    const receipt = { effect: hash([this.id, id, j.payload, j.generation, j.result]), verdict: j.result };
    const active = async () => (await approved({ ...receipt })) === true && j.generation === this.generation();
    if (!(await active())) return 'hold';
    let rows = await provider.lookup(receipt.effect);
    if (!Array.isArray(rows)) return 'hold';
    if (j.state === 'pending') {
      // Do not strand a job on a failed read or pre-send revocation. Only the
      // worker winning this atomic transition may initiate a write. Once the
      // outcome is ambiguous, every retry is reconciliation only.
      if (!rows.length && !(await active())) return 'hold';
      const mine = this.db
        .prepare(
          "update jobs set state='inflight' where scope=? and id=? and state='pending' and generation=(select count(*) from events where scope=?)",
        )
        .run(this.id, id, this.id).changes;
      if (!mine) return 'hold';
      if (!rows.length) {
        await provider.send({ ...receipt });
        rows = await provider.lookup(receipt.effect);
      }
    }
    if (
      !Array.isArray(rows) ||
      rows.length !== 1 ||
      rows[0]?.effect !== receipt.effect ||
      rows[0].verdict !== receipt.verdict ||
      !(await active())
    )
      return 'hold';
    const updated = this.db
      .prepare(
        "update jobs set state='verified',delivery=? where scope=? and id=? and state in ('inflight','verified') and generation=(select count(*) from events where scope=?)",
      )
      .run(receipt.effect, this.id, id, this.id);
    return updated.changes ? 'verified' : 'hold';
  }
}
