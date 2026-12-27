/**
 * Doing a thing once, however many processes set out to do it at the same
 * moment, with nothing between them but Meko.
 *
 * `memory_add` cannot say "only once". A saved turn can: Meko keeps the first
 * turn with a given seed and gives everyone else that one. So a process first
 * saves a claim under a fixed seed with a name only it knows, and reads back
 * whose claim was kept. The one who holds it does the work and saves the
 * outcome beside it; the others wait for the outcome and use it.
 *
 * A claim is a lease, not a lock. When its holder is gone, the next claim has
 * the next number, and again only one is kept. The work is told that it may
 * have been done already, so that it looks before it writes. What this cannot
 * rule out: a holder that stalls for longer than the lease between looking and
 * writing, and then carries on.
 */
import { randomUUID } from 'node:crypto';
import type { Json, MekoTools } from './client';
import { MekoError } from './client';
import { asJson, openConversation, readTurns, saveTurn, type SavedTurn } from './desk';

/** How long a claim stands with no outcome before another process may take it over. */
export const LEASE_MS = 120_000;
const WAIT_MS = 3_000;
const LOOK_EVERY_MS = 100;

export interface OnceAt {
  datapackId: string;
  agent: string;
  /** Names the thing to be done once. */
  key: string;
  leaseMs?: number;
  /** How long to wait for the outcome of whoever holds the claim. */
  waitMs?: number;
  now?: () => number;
}
/** `value` is null when somebody else holds the claim and has not finished. */
export type Once<T> = { value: T; mine: boolean } | { value: null; mine: false };

const roundOf = (t: SavedTurn) => Number(t.metadata.round ?? 0);

/** `work` gets true when an earlier holder may have done some of it. */
export async function once<T extends Json>(
  meko: MekoTools,
  at: OnceAt,
  work: (again: boolean) => Promise<T>,
): Promise<Once<T>> {
  const me = randomUUID();
  const now = at.now ?? Date.now;
  const conversation = await openConversation(meko, {
    ...at,
    key: `once-${at.key}`,
    title: 'Claims, so that one thing is saved once',
  });
  const where = { ...at, conversation };
  const note = (kind: 'claim' | 'claim-done' | 'claim-failed', round: number, extra: Json, output: string) =>
    saveTurn(meko, where, {
      input: 'Save this once.',
      output,
      reasoning: 'Several processes may set out to save the same thing at once. Meko keeps one claim.',
      plan: ['save the claim', 'read back whose claim was kept'],
      metadata: { kind, key: at.key, round, ...extra },
      seed: `once:${at.key}:${kind}:${round}`,
    });

  const stopAt = performance.now() + (at.waitMs ?? WAIT_MS);
  for (;;) {
    const turns = await readTurns(meko, where);
    const done = turns.find((t) => t.metadata.kind === 'claim-done');
    if (done) return { value: asJson(done.metadata.value) as T, mine: false };
    const claims = turns.filter((t) => t.metadata.kind === 'claim');
    const last = claims.reduce<SavedTurn | null>((a, b) => (!a || roundOf(b) > roundOf(a) ? b : a), null);

    if (last?.metadata.by === me) {
      const round = roundOf(last);
      let value: T;
      try {
        value = await work(round > 1);
      } catch (e) {
        // Meko answered and refused, so this process is alive and gives the claim up. If that fails too, it runs out.
        if (e instanceof MekoError)
          await note('claim-failed', round, {}, 'It could not be saved.').catch(() => {});
        throw e;
      }
      await note('claim-done', round, { value }, 'Saved.');
      return { value, mine: true };
    }
    const free =
      !last ||
      turns.some((t) => t.metadata.kind === 'claim-failed' && roundOf(t) === roundOf(last)) ||
      now() - Date.parse(last.createdAt) >= (at.leaseMs ?? LEASE_MS);
    if (free) await note('claim', last ? roundOf(last) + 1 : 1, { by: me }, 'Claimed.');
    else if (performance.now() >= stopAt) return { value: null, mine: false };
    else await new Promise((r) => setTimeout(r, LOOK_EVERY_MS));
  }
}
