// Import through vite-node to reuse the project's MCP protocol implementation.
import { openConversation, AGENTS, saveTurn, readTurns, findMemory, firstId } from '../src/meko/desk.ts';
export function transport(m, datapackId) {
  const agent = AGENTS.auditor;
  const where = async () => ({
    agent,
    datapackId,
    conversation: await openConversation(m, {
      agent,
      datapackId,
      key: 'review-effects-v1',
      title: 'Scoped review receipts',
    }),
  });
  return {
    async lookup(effect) {
      const rows = (await readTurns(m, await where())).filter(
        (x) => x.input === effect || x.metadata.effect === effect,
      );
      return rows.map((x) => {
        if (x.input !== effect || x.metadata.effect !== effect || x.output !== x.metadata.verdict)
          throw Error('Remote receipt mismatch');
        return { effect, verdict: x.output };
      });
    },
    async send(receipt) {
      await saveTurn(m, await where(), {
        input: receipt.effect,
        output: receipt.verdict,
        metadata: receipt,
        reasoning: 'Scoped decision',
        plan: ['Verify receipt'],
        seed: 'decision:' + receipt.effect,
      });
    },
  };
}
export async function promote(m, where, method, resuming, authorize) {
  if (!(await authorize(method))) throw Error('Unauthorized procedure');
  const { agent, datapackId, conversation } = where;
  const lookup = (promoted) =>
    findMemory(m, datapackId, { agent, query: method, is: (x) => x.text === method, promoted });
  if (await lookup(true)) return 'verified';
  const base = { agent_id: agent, datapack_id: datapackId, conversation_id: conversation };
  let id = (await lookup(false))?.id;
  if (!id) {
    if (resuming) return 'hold';
    id = firstId(await m.call('memory_add', { ...base, text: method }));
  }
  if (!id || !(await authorize(method))) return 'hold';
  await m.call('memory_promote', { ...base, memory_ids: [id] });
  return (await lookup(true)) ? 'verified' : 'hold';
}
