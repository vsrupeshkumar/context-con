/** Checks by clients that share nothing but the server, as separate processes do. */
import { describe, expect, it } from 'vitest';
import { putOnRecord } from '../../src/meko/clerk';
import { MekoError, type Json, type MekoTools } from '../../src/meko/client';
import { memoriesOn, openDatapack } from '../../src/meko/desk';
import { auditDocket, readCourtTurns } from '../../src/meko/docket';
import { checkOnePlan } from '../../src/meko/gate';
import { InMemoryMeko } from '../../src/meko/inMemory';
import { once } from '../../src/meko/once';
import { resumeChecks, unfinished } from '../../src/meko/resume';

const DATAPACK = 'once-tests';
const RULE = 'Refunds of at least $2,500 require a second approval in production.';
const PLAN = 'Refunds of at least $5,000 require a second approval in production.';

/** A client of its own: every call takes a little time, as over a network, so checks interleave. */
const client = (server: InMemoryMeko, before?: (tool: string, args: Json) => void): MekoTools => ({
  endpoint: 'test',
  async call(tool, args) {
    await new Promise((r) => setTimeout(r, Math.random() * 3));
    before?.(tool, args);
    return server.call(tool, args);
  },
});
async function court() {
  const server = new InMemoryMeko();
  const { id } = await openDatapack(server, DATAPACK);
  await putOnRecord(server, id, [{ id: 'R17', text: RULE, source: 'confluence' }], new Date());
  return { server, id };
}
const rulings = async (server: InMemoryMeko, id: string) => {
  const own = await memoriesOn(server, id, false);
  const shared = await memoriesOn(server, id, true);
  const of = (m: typeof own) => [...m.texts.values()].filter((t) => t.startsWith('[ruling '));
  return { own: of(own), shared: of(shared) };
};

describe('one ruling, however many clients', () => {
  it('fifty independent clients check one plan and leave one ruling', async () => {
    const { server, id } = await court();
    const all = await Promise.all(
      Array.from({ length: 50 }, () =>
        checkOnePlan({ meko: client(server), datapack: DATAPACK }, { text: PLAN, author: 'cursor' }),
      ),
    );
    expect(new Set(all.map((r) => `${r.verdict} ${r.receipt}`)).size).toBe(1);
    expect(all[0]!.verdict).toBe('STOP');
    const left = await rulings(server, id);
    expect([left.own.length, left.shared.length]).toEqual([0, 1]);
    const audit = await auditDocket(server, id);
    expect(audit.problems).toEqual([]);
    expect(audit.cases.map((c) => c.outcome)).toEqual(['reproduced']);
    expect(unfinished(await readCourtTurns(server, id))).toEqual([]);
  });

  it('two agents stopped for the same reason at once share one ruling', async () => {
    const { server, id } = await court();
    await Promise.all(
      ['cursor', 'codex', 'claude-code'].map((author) =>
        checkOnePlan({ meko: client(server), datapack: DATAPACK }, { text: PLAN, author }),
      ),
    );
    expect((await rulings(server, id)).shared).toHaveLength(1);
    expect((await auditDocket(server, id)).cases).toHaveLength(3);
  });

  it('a client that dies while saving holds nothing up: resume saves the ruling, once', async () => {
    for (const dies of ['memory_add', 'memory_promote']) {
      const { server, id } = await court();
      let dead = false;
      const dying = client(server, (tool) => {
        if (dead || tool === dies) {
          dead = true;
          throw new Error('killed');
        }
      });
      const o = { datapack: DATAPACK };
      await expect(checkOnePlan({ ...o, meko: dying }, { text: PLAN, author: 'cursor' })).rejects.toThrow(
        'killed',
      );
      const done = await resumeChecks({ ...o, meko: client(server) }, { idleMs: 0 });
      expect(done.map((d) => d.problem)).toEqual([null]);
      const left = await rulings(server, id);
      expect([left.own.length, left.shared.length]).toEqual([0, 1]);
      expect(unfinished(await readCourtTurns(server, id))).toEqual([]);
    }
  });

  it('a check that finds a dead claim leaves its ruling for resume and does not lose it', async () => {
    const { server, id } = await court();
    let dead = false;
    const dying = client(server, (tool) => {
      if (dead || tool === 'memory_add') {
        dead = true;
        throw new Error('killed');
      }
    });
    const plan = { text: PLAN, author: 'cursor' };
    await expect(checkOnePlan({ meko: dying, datapack: DATAPACK }, plan)).rejects.toThrow('killed');
    const r = await checkOnePlan({ meko: client(server), datapack: DATAPACK }, plan);
    expect(r.verdict).toBe('STOP');
    expect((await rulings(server, id)).shared).toHaveLength(0);
    expect(unfinished(await readCourtTurns(server, id))).toHaveLength(1);
    await resumeChecks({ meko: client(server), datapack: DATAPACK }, { idleMs: 0 });
    expect((await rulings(server, id)).shared).toHaveLength(1);
    expect(unfinished(await readCourtTurns(server, id))).toEqual([]);
    expect((await auditDocket(server, id)).cases.map((c) => c.outcome)).toEqual(['reproduced']);
  }, 15_000);
});

describe('once', () => {
  const setup = async () => {
    const server = new InMemoryMeko();
    const { id } = await openDatapack(server, DATAPACK);
    return { server, at: { datapackId: id, agent: 'contextcourt-auditor', key: 'k', waitMs: 200 } };
  };
  it('runs the work once and gives everyone its value', async () => {
    const { server, at } = await setup();
    let ran = 0;
    const got = await Promise.all(
      Array.from({ length: 20 }, () =>
        once(client(server), at, async () => {
          ran++;
          return { n: 7 };
        }),
      ),
    );
    expect(ran).toBe(1);
    expect(got.map((g) => g.value)).toEqual(Array.from({ length: 20 }, () => ({ n: 7 })));
    expect(got.filter((g) => g.mine)).toHaveLength(1);
  });
  it('lets the next one try at once when Meko refused the work, and says it is a second try', async () => {
    const { server, at } = await setup();
    await expect(once(server, at, () => Promise.reject(new MekoError('no', 'rate_limited')))).rejects.toThrow(
      'no',
    );
    const tries: boolean[] = [];
    const g = await once(server, at, async (again) => {
      tries.push(again);
      return { ok: true };
    });
    expect([tries, g.value]).toEqual([[true], { ok: true }]);
  });
  it('takes over a claim only once it is older than the lease, and only one client does', async () => {
    const { server, at } = await setup();
    void once(server, at, () => new Promise<Json>(() => {})).catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
    expect(await once(server, at, async () => ({ n: 1 }))).toEqual({ value: null, mine: false });
    let ran = 0;
    const later = { ...at, leaseMs: 10_000, now: () => Date.now() + 11_000 };
    // The clock says the first claim is old; the second claim is then as old by the same clock, so ask one at a time.
    const g = await once(server, later, async (again) => ({ n: ++ran, again }));
    expect(g).toEqual({ value: { n: 1, again: true }, mine: true });
    expect((await once(server, later, async () => ({ n: ++ran }))).value).toEqual({ n: 1, again: true });
  });
});
