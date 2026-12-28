// Trusted host API only. Neither the JSON stream nor a stored case can choose
// a destination, supply approval or trigger an external write.
import { transport } from '../transport.mjs';
import { hash } from '../policy.mjs';

export async function deliverReview(live, { id, receipt }, meko, approved) {
  if (typeof approved !== 'function' || typeof receipt !== 'string' || !/^[a-f0-9]{64}$/.test(receipt))
    return 'hold';
  const journal = live.journal;
  const { tenant, datapack, rule } = journal.scope;
  const read = () => live.run({ op: 'get', id }).item;
  if (live.run({ op: 'verify' }).mismatches.length) return 'hold';
  const item = read();
  if (item?.receipt !== receipt || item.blockedBy.length || !['STOP', 'CLEAR'].includes(item.verdict))
    return 'hold';

  const { verdict, version } = item;
  const intent = Object.freeze({ tenant, datapack, rule, id, version, receipt, verdict });
  // Check after awaiting permission as another worker can update this case,
  // an upstream dependency, or one of its signed policies while we wait.
  const active = async () => {
    if ((await approved(intent)) !== true) return false;
    const current = read();
    return current?.receipt === receipt && current.verdict === verdict && !current.blockedBy.length;
  };
  if (!(await active())) return 'hold';

  const jobId = 'live:' + receipt;
  const generation = journal.generation();
  const existing = journal.job(jobId);
  if (existing && (existing.generation !== generation || existing.payload !== hash(intent))) return 'hold';
  if (!existing?.result) {
    const token = journal.claim(jobId, intent, generation);
    if (!token || !journal.finish(jobId, token, verdict)) return 'hold';
  } else if (existing.result !== verdict) return 'hold';

  // The adapter may make several calls for one logical write. Recheck at
  // each boundary and expose only Journal's opaque effect and verdict.
  const revoked = new Error('Receipt no longer authorized');
  let attempted = false;
  const guarded = {
    async call(tool, args) {
      if (args.datapack_id !== datapack || !(await active())) throw revoked;
      if (tool === 'conversation_add_message') attempted = true;
      return meko.call(tool, args);
    },
  };
  const adapter = transport(guarded, datapack);
  const provider = {
    lookup: adapter.lookup,
    async send(message) {
      // Only the winner of Journal's pending-to-inflight transition enters
      // send. A lookup on a concurrent worker must never undo that transition.
      try {
        return await adapter.send(message);
      } catch (error) {
        if (!attempted) {
          journal.db.prepare(`UPDATE jobs SET state='pending'
            WHERE scope=? AND id=? AND generation=? AND state='inflight' AND delivery IS NULL`)
            .run(journal.id, jobId, generation);
        }
        throw error;
      }
    },
  };
  try {
    return await journal.deliver(jobId, provider, active);
  } catch (error) {
    if (error === revoked) return 'hold';
    throw error;
  }
}
