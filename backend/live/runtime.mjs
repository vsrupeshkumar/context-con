// A host-owned workspace. Only submitted cases exist. All graph reads, version
// comparisons and updates for a call share one SQLite transaction and one clock.
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Journal } from '../journal.mjs';
import { hash } from '../policy.mjs';
import { ActiveRules, assess, checkSchema, name, registry } from './policies.mjs';

const edit = { id: name, version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1) };
const mutation = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('put'), ...edit,
    checks: z.array(checkSchema).min(1).max(64),
    needs: z.array(name).max(128).default([]),
  }),
  z.strictObject({ op: z.literal('drop'), ...edit }),
]);
const request = z.union([
  mutation,
  z.strictObject({ op: z.literal('batch'), edits: z.array(mutation).min(1).max(256) }),
  z.strictObject({ op: z.literal('get'), id: name }),
  z.strictObject({ op: z.literal('sync') }),
  z.strictObject({
    op: z.literal('changes'), after: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(500).default(100),
  }),
  z.strictObject({
    op: z.literal('list'), after: name.optional(),
    limit: z.number().int().positive().max(500).default(100),
  }),
  z.strictObject({ op: z.literal('verify') }),
  z.strictObject({ op: z.literal('rebuild') }),
]);

// Bump when the interpretation of a persisted result changes.
const ENGINE = 'live-review/1';

function connect(db, space, initialize = true) {
  if (initialize) db.exec(`
    CREATE TABLE IF NOT EXISTS live_cases(
      space TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
      spec TEXT, result TEXT, PRIMARY KEY(space,id));
    CREATE TABLE IF NOT EXISTS live_changes(
      space TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(space,seq));
    CREATE TABLE IF NOT EXISTS live_heads(
      space TEXT NOT NULL, rule TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(space,rule));
    CREATE TABLE IF NOT EXISTS live_links(
      space TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
      PRIMARY KEY(space,kind,source,target));
    CREATE INDEX IF NOT EXISTS live_target ON live_links(space,target);
  `);
  const select = (sql) => {
    const st = db.prepare(sql);
    return (...args) => st.all(space, ...args);
  };
  const write = (sql) => {
    const st = db.prepare(sql);
    return (...args) => st.run(space, ...args);
  };
  const save = db.prepare('UPDATE live_cases SET result=? WHERE space=? AND id=?');
  const latest = db.prepare('SELECT coalesce(max(seq),0) AS n FROM live_changes WHERE space=?');
  const find = db.prepare('SELECT version,spec,result FROM live_cases WHERE space=? AND id=?');
  return {
    get(id, recovering = false) {
      const row = find.get(space, id);
      let item = null;
      try {
        item = JSON.parse(row?.result ?? 'null');
      } catch (error) {
        // Only diagnostic replay and repair can discard an unreadable cache.
        if (!recovering) throw error;
      }
      return { version: row?.version ?? 0, spec: JSON.parse(row?.spec ?? 'null'), item };
    },
    cursor: () => latest.get(space).n,
    record: write('INSERT INTO live_changes VALUES(?,?,?,?)'),
    changes: select('SELECT seq,at,body FROM live_changes WHERE space=? AND seq>? ORDER BY seq LIMIT ?'),
    page: select('SELECT id,result FROM live_cases WHERE space=? AND spec IS NOT NULL AND id>? ORDER BY id LIMIT ?'),
    all: select('SELECT id FROM live_cases WHERE space=? AND spec IS NOT NULL ORDER BY id'),
    // Check both directions against the submitted specifications. A missing
    // reverse link is invisible to a verdict-only comparison until a later edit.
    defects: select(`WITH
      specs AS (SELECT id,spec FROM live_cases WHERE space=?1 AND spec IS NOT NULL),
      expected(kind,source,target) AS (
        SELECT 'rule',json_extract(c.value,'$.rule'),s.id FROM specs s,json_each(s.spec,'$.checks') c
        UNION SELECT 'case',n.value,s.id FROM specs s,json_each(s.spec,'$.needs') n
      ),
      actual AS (SELECT kind,source,target FROM live_links WHERE space=?1),
      missing AS (SELECT * FROM expected EXCEPT SELECT * FROM actual),
      extra AS (SELECT * FROM actual EXCEPT SELECT * FROM expected)
      SELECT target AS id FROM missing UNION SELECT target AS id FROM extra
      UNION SELECT id FROM live_cases WHERE space=?1 AND spec IS NOT NULL
        AND (result IS NULL OR NOT json_valid(result)) ORDER BY id`),
    heads: select('SELECT rule,digest FROM live_heads WHERE space=?'),
    rules: select("SELECT DISTINCT source FROM live_links WHERE space=? AND kind='rule' ORDER BY source"),
    targets: select('SELECT target FROM live_links WHERE space=? AND kind=? AND source=? ORDER BY target'),
    setHead: write('INSERT OR REPLACE INTO live_heads VALUES(?,?,?)'),
    forgetHead: write('DELETE FROM live_heads WHERE space=? AND rule=?'),
    resetLinks: write('DELETE FROM live_links WHERE space=?'),
    clearLinks: write('DELETE FROM live_links WHERE space=? AND target=?'),
    link: write('INSERT INTO live_links VALUES(?,?,?,?)'),
    edit: write(`INSERT INTO live_cases(space,id,version,spec) VALUES(?,?,?,?)
      ON CONFLICT(space,id) DO UPDATE SET version=excluded.version,spec=excluded.spec`),
    save: (id, result) => save.run(result, space, id),
  };
}

function indexCase(store, id, { checks, needs }) {
  for (const rule of new Set(checks.map((c) => c.rule))) store.link('rule', rule, id);
  for (const parent of needs) store.link('case', parent, id);
}

function modify(store, job, allowed) {
  const prior = store.get(job.id);
  if (prior.version !== job.version) throw Error('Stale case version');
  let spec = null;
  store.clearLinks(job.id);
  if (job.op === 'put') {
    const needs = [...new Set(job.needs)].sort();
    if (needs.length !== job.needs.length) throw Error('Repeated dependency');
    if (job.checks.some((c) => !allowed.has(c.rule))) throw Error('Rule outside host scope');
    indexCase(store, job.id, { checks: job.checks, needs });
    spec = JSON.stringify({ checks: job.checks, needs });
  } else if (!prior.spec) throw Error('Unknown case');
  // Tombstones retain their version and incoming dependents continue to hold.
  store.edit(job.id, prior.version + 1, spec);
}

// Walk dependents, then visit each one once in dependency order. Missing cases
// are allowed as prerequisites but cannot satisfy another case.
function ordered(store, direct) {
  const graph = new Map();
  const degree = new Map([...direct].map((id) => [id, 0]));
  for (const id of degree.keys()) {
    const next = store.targets('case', id).map((r) => r.target);
    graph.set(id, next);
    for (const child of next) degree.set(child, (degree.get(child) ?? 0) + 1);
  }
  const queue = [...degree.keys()].filter((id) => degree.get(id) === 0).sort();
  for (const id of queue) {
    for (const child of graph.get(id)) {
      degree.set(child, degree.get(child) - 1);
      if (!degree.get(child)) queue.push(child);
    }
  }
  if (queue.length !== degree.size) throw Error('Dependency cycle');
  return queue;
}

function compose(id, space, record, local, lookup) {
  const blockedBy = [];
  const parents = record.spec.needs.map((dep) => {
    const item = lookup(dep);
    if (item?.state !== 'satisfied') blockedBy.push(dep);
    return [dep, item?.receipt ?? null];
  });
  const state = local.verdict === 'CLEAR' && !blockedBy.length ? 'satisfied' : 'held';
  const receipt = hash([ENGINE, space, id, record.version, record.spec, local, parents]);
  return { id, version: record.version, ...local, blockedBy, state, receipt };
}

function effect(before, after) {
  if (!after) return 'removed';
  if (!before) return 'added';
  if (before.verdict !== after.verdict) return 'verdict';
  if (before.state !== after.state) return 'dependency';
  return 'evidence';
}

export class LiveReview {
  // A probe must never initialize an empty file, apply migrations, fix stale
  // decisions or consume the notifications it is supposed to check.
  static inspect(host, { clock = Date.now } = {}) {
    if (!isAbsolute(host.database)) throw Error('Expected an absolute journal path');
    const r = registry(host);
    const space = JSON.stringify([r.home.tenant, r.home.datapack]);
    const db = new DatabaseSync(host.database, { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN');
      if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok')
        return { ok: false, issues: ['sqlite_integrity'] };
      const now = clock(), at = new Date(now).toISOString();
      const store = connect(db, space, false);
      const rules = new ActiveRules(db, r);
      const issues = new Set();
      const heads = new Map(store.heads().map((row) => [row.rule, row.digest]));
      const tracked = new Set(store.rules().map((row) => row.source));
      let active = 0;
      for (const rule of new Set([...r.allowed.keys(), ...tracked])) {
        const current = rules.resolve(rule, now);
        if (current.error) issues.add('unverified_authority');
        else if (current.candidates.length === 0) issues.add('missing_policy');
        else if (current.candidates.length > 1) issues.add('ambiguous_policy');
        else active++;
        if (tracked.has(rule)) {
          if (heads.get(rule) !== hash([ENGINE, current.digest])) issues.add('stale_policy_index');
          heads.delete(rule);
        }
      }
      if (heads.size) issues.add('stale_policy_index');
      const defects = store.defects();
      if (defects.length) issues.add('damaged_index_or_cache');
      const replay = LiveReview.#replay({ store, space, rules }, now, at, defects);
      if (replay.mismatches.length) issues.add('replay_mismatch');
      const cursor = store.cursor();
      const log = db.prepare(`SELECT count(*) AS n,min(seq) AS first,
        count(CASE WHEN NOT json_valid(body) THEN 1 END) AS bad FROM live_changes WHERE space=?`).get(space);
      if (log.bad || log.n !== cursor || (log.n && log.first !== 1)) issues.add('damaged_change_log');
      return {
        ok: issues.size === 0, at, issues: [...issues], cursor,
        allowedRules: r.allowed.size, activeRules: active, cases: replay.compared,
        mismatches: replay.mismatches.length,
      };
    } finally {
      db.close();
    }
  }

  constructor(host, { clock = Date.now } = {}) {
    if (!isAbsolute(host.database)) throw Error('Expected an absolute journal path');
    const r = registry(host);
    this.space = JSON.stringify([r.home.tenant, r.home.datapack]);
    this.clock = clock;
    this.allowed = r.allowed;
    this.journal = new Journal(host.database, r.home, r.keys);
    try {
      this.store = connect(this.journal.db, this.space);
      this.rules = new ActiveRules(this.journal.db, r);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    if (!this.closed) this.journal.close();
    this.closed = true;
  }

  run(input) {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw Error('Invalid live request');
    const job = parsed.data;
    return this.journal.tx(() => {
      const now = this.clock();
      const at = new Date(now).toISOString();
      const store = this.store;
      const direct = new Set();
      if (job.op === 'verify') {
        const broken = store.defects();
        // Avoid refreshing through an incomplete graph or damaged cache.
        if (broken.length) return {
          at, cursor: store.cursor(), nextBoundary: null, evaluated: [], propagated: [], changes: [],
          ...this.full(now, at, broken),
        };
      }
      if (job.op === 'rebuild') {
        store.resetLinks();
        this.rules.cache.clear();
        for (const { id } of store.all()) {
          indexCase(store, id, store.get(id, true).spec);
          direct.add(id);
        }
      }
      const edits = job.op === 'batch' ? job.edits : ['put', 'drop'].includes(job.op) ? [job] : [];
      for (const change of edits) {
        if (direct.has(change.id)) throw Error('Repeated case in batch');
        modify(store, change, this.allowed);
        direct.add(change.id);
      }
      const heads = new Map(store.heads().map((r) => [r.rule, r.digest]));
      const active = new Map();
      let next = Infinity;
      for (const { source: rule } of store.rules()) {
        const resolved = this.rules.resolve(rule, now);
        active.set(rule, resolved);
        if (resolved.until < next) next = resolved.until;
        const digest = hash([ENGINE, resolved.digest]);
        if (heads.get(rule) !== digest) {
          store.setHead(rule, digest);
          for (const { target } of store.targets('rule', rule)) direct.add(target);
        }
        heads.delete(rule);
      }
      for (const rule of heads.keys()) store.forgetHead(rule);

      const evaluated = [], propagated = [], changes = [];
      let cursor = store.cursor();
      for (const id of ordered(store, direct)) {
        const record = store.get(id, job.op === 'rebuild');
        const before = record.item;
        let item = null;
        if (record.spec) {
          const recompute = direct.has(id) || !before;
          const local = recompute ? assess(record.spec.checks, active, at)
            : { verdict: before.verdict, details: before.details };
          (recompute ? evaluated : propagated).push(id);
          item = compose(id, this.space, record, local, (dep) => store.get(dep).item);
        }
        const changed = before?.receipt !== item?.receipt;
        // Rebuild must replace the entire cached body even if the stored
        // receipt is intact. Only a receipt change advances the event cursor.
        if (changed || job.op === 'rebuild') store.save(id, item && JSON.stringify(item));
        if (changed) {
          const change = {
            id, version: record.version, kind: effect(before, item),
            before: before?.receipt ?? null, after: item?.receipt ?? null,
            verdict: item?.verdict ?? null, state: item?.state ?? null,
          };
          store.record(++cursor, at, JSON.stringify(change));
          changes.push({ seq: cursor, ...change });
        }
      }
      const response = { at, cursor, nextBoundary: Number.isFinite(next) ? new Date(next).toISOString() : null,
        evaluated, propagated, changes };
      if (job.id) {
        const { version, item } = store.get(job.id);
        Object.assign(response, { version, item });
      }
      if (job.op === 'list') {
        const rows = store.page(job.after ?? '', job.limit + 1);
        response.items = rows.slice(0, job.limit).map((row) => JSON.parse(row.result));
        response.next = rows.length > job.limit ? response.items.at(-1).id : null;
      }
      if (job.op === 'changes') {
        if (job.after > cursor) throw Error('Cursor ahead of journal');
        const rows = store.changes(job.after, job.limit);
        response.events = rows.map(({ seq, at, body }) => ({ seq, at, ...JSON.parse(body) }));
        response.next = rows.at(-1)?.seq ?? job.after;
      }
      if (job.op === 'verify' || job.op === 'rebuild')
        Object.assign(response, this.full(now, at, job.op === 'rebuild' ? store.defects() : []));
      return response;
    });
  }

  // Full replay reads the stored specifications, ignoring both the reverse
  // index and all cached decisions, to detect missing invalidation edges.
  full(now, at, broken = []) {
    return LiveReview.#replay(this, now, at, broken);
  }

  static #replay({ store, space, rules }, now, at, broken) {
    const records = new Map(store.all().map(({ id }) => [id, store.get(id, true)]));
    const active = new Map(), results = new Map(), children = new Map(), pending = new Map();
    const queue = [], mismatches = new Set(broken.map((r) => r.id));
    for (const [id, { spec }] of records) {
      for (const { rule } of spec.checks)
        if (!active.has(rule)) active.set(rule, rules.resolve(rule, now, true));
      const parents = spec.needs.filter((dep) => records.has(dep));
      pending.set(id, parents.length);
      if (!parents.length) queue.push(id);
      for (const dep of parents) {
        if (!children.has(dep)) children.set(dep, []);
        children.get(dep).push(id);
      }
    }
    for (const id of queue) {
      const record = records.get(id);
      const local = assess(record.spec.checks, active, at);
      const result = compose(id, space, record, local, (dep) => results.get(dep));
      results.set(id, result);
      if (hash(result) !== hash(record.item)) mismatches.add(id);
      for (const child of children.get(id) ?? []) {
        pending.set(child, pending.get(child) - 1);
        if (!pending.get(child)) queue.push(child);
      }
    }
    if (results.size !== records.size) throw Error('Dependency cycle');
    return { compared: results.size, mismatches: [...mismatches].sort() };
  }
}
