/** Meko lists only the 20 newest memories. A datapack that holds more must lose nothing by it. */
import { beforeEach, describe, expect, it } from 'vitest';
import { putOnRecord } from '../../src/meko/clerk';
import { MekoError, type Json, type MekoTools } from '../../src/meko/client';
import { AGENTS, SERVICE_CONVERSATION, findMemory, memoriesOn, openDatapack } from '../../src/meko/desk';
import { auditDocket } from '../../src/meko/docket';
import { checkOnePlan } from '../../src/meko/gate';
import { InMemoryMeko } from '../../src/meko/inMemory';

const DATAPACK = 'busy-tests';
const RULE = 'Refunds of at least $2,500 require a second approval in production.';
const PLAN = 'Refunds of at least $5,000 require a second approval in production.';

let meko: InMemoryMeko;
let id: string;
const add = async (text: string, agent: string, share: boolean) => {
  const base = { datapack_id: id, agent_id: agent, conversation_id: SERVICE_CONVERSATION };
  const r = (await meko.call('memory_add', { ...base, text })) as { results: { id: string }[] };
  if (share) await meko.call('memory_promote', { ...base, memory_ids: [r.results[0]!.id] });
  return r.results[0]!.id;
};
/** Thirty newer memories, so that nothing written before them is on the list. */
const fill = async (share: boolean) => {
  for (let i = 0; i < 30; i++) await add(`note ${i} about the weekly report`, 'someone', share);
};
beforeEach(async () => {
  meko = new InMemoryMeko();
  id = (await openDatapack(meko, DATAPACK)).id;
});

describe('a datapack with more memories than Meko lists', () => {
  it.each([true, false])('finds an old memory by its words (shared: %s)', async (promoted) => {
    const text = '[ruling pc_0a STOP] The plan contradicts decision R17.';
    await add(text, 'someone', promoted);
    const kept = await add(text, AGENTS.auditor, promoted);
    await fill(promoted);
    const list = await memoriesOn(meko, id, promoted);
    expect([list.texts.size, list.complete, list.texts.has(kept)]).toEqual([20, false, false]);
    const look = (start: string) =>
      findMemory(meko, id, { promoted, agent: AGENTS.auditor, query: text, is: (m) => m.text.startsWith(start) }); // prettier-ignore
    // The other agent wrote the same words first. They are not the auditor's.
    expect(await look('[ruling pc_0a ')).toEqual({ id: kept, text });
    expect(await look('[ruling pc_0b ')).toBeNull();
  });

  it('searches only when the list stops short', async () => {
    await add('one memory', AGENTS.auditor, true);
    await findMemory(meko, id, { promoted: true, agent: AGENTS.auditor, query: 'x', is: () => false });
    expect(meko.calls.some((c) => c.tool === 'context_search')).toBe(false);
  });

  it('audits an old shared ruling as it stands', async () => {
    await putOnRecord(meko, id, [{ id: 'R17', text: RULE, source: 'confluence' }], new Date());
    await checkOnePlan({ meko, datapack: DATAPACK }, { text: PLAN, author: 'cursor' });
    await fill(true);
    const { cases, problems } = await auditDocket(meko, id);
    expect(problems).toEqual([]);
    expect(cases).toMatchObject([{ outcome: 'reproduced', findings: [] }]);
  });

  it('files a long record that failed halfway without adding any decision twice', async () => {
    const decisions = Array.from({ length: 40 }, (_, i) => ({
      id: `D${i}`,
      text: `Service number ${i} keeps its logs for ${i + 10} days.`,
      source: 'confluence' as const,
    }));
    let left = 35;
    const failing: MekoTools = {
      endpoint: 'test',
      call: async (tool: string, args: Json) => {
        if (tool === 'memory_add' && left-- === 0) throw new MekoError('Meko is away', 'http_503');
        return meko.call(tool, args);
      },
    };
    await expect(putOnRecord(failing, id, decisions, new Date())).rejects.toThrow('Meko is away');
    await putOnRecord(meko, id, decisions, new Date());
    const added = meko.calls.filter((c) => c.tool === 'memory_add').map((c) => c.args.text);
    expect([added.length, new Set(added).size]).toEqual([40, 40]);
  });
});
