/**
 * What the court knows about code, kept in Meko: each result as an artifact,
 * and a turn by the auditor that names it. Read in order they are the history
 * of one piece of code under one decision: right, out of date once the decision
 * changed, right again once somebody repaired it.
 */
import type { Proof, ProofOutcome } from '../code/prove';
import type { MekoTools } from './client';
import { AGENTS, getArtifact, openConversation, putArtifact, readTurns, saveTurn, sha256 } from './desk';

export interface ProofOnFile {
  at: string;
  file: string;
  decision: string;
  outcome: ProofOutcome;
  follows: string | null;
  receipt: string;
  /** Whether the stored result is there and says the same. */
  found: boolean;
}
const conversationFor = (meko: MekoTools, datapackId: string, repo: string) =>
  openConversation(meko, {
    datapackId,
    agent: AGENTS.auditor,
    key: `code-${sha256(repo).slice(0, 16)}`,
    title: `Code in ${repo}`,
  });

/** One piece of code under one decision, whichever version is in force and wherever the line stands. */
const about = (p: Proof) =>
  `${p.binding.file} ${p.binding.decision.replace(/\.v\d+$/, '')} ${p.binding.call}`;

/** Files each result that differs from the last one on file for the same code. Returns how many were new. */
export async function fileProofs(
  meko: MekoTools,
  datapackId: string,
  repo: string,
  proofs: Proof[],
): Promise<number> {
  const agent = AGENTS.auditor;
  const conversation = await conversationFor(meko, datapackId, repo);
  const where = { datapackId, agent, conversation };
  const before = (await readTurns(meko, where)).filter((t) => t.metadata.kind === 'code_proof');
  let filed = 0;
  for (const p of proofs) {
    const earlier = before.filter((t) => t.metadata.about === about(p));
    if (earlier.at(-1)?.metadata.receipt === p.receipt) continue;
    const hash = await putArtifact(meko, {
      ...where,
      filename: `${p.receipt}.json`,
      text: JSON.stringify(p, null, 2),
    });
    await saveTurn(meko, where, {
      input: `Run ${p.binding.file} against decision ${p.binding.decision}.`,
      output: `${p.outcome}${p.follows ? `: it still follows ${p.follows.id}` : ''}. Receipt ${p.receipt}.`,
      reasoning:
        'The code was run on both sides of every limit the decision has had. The result holds only for the files named in it, by their hashes.',
      plan: ['read the decision', 'run the code on the amounts', 'artifact_put the result'],
      metadata: {
        kind: 'code_proof',
        about: about(p),
        file: p.binding.file,
        decision: p.decision?.id ?? p.binding.decision,
        outcome: p.outcome,
        follows: p.follows?.id ?? null,
        receipt: p.receipt,
        artifact_hash: hash,
      },
      // The same code can come back to a state it was in before, and that is news too.
      seed: `code:${sha256(about(p)).slice(0, 16)}:${earlier.length}:${p.receipt}`,
    });
    filed++;
  }
  return filed;
}

/** Everything on file about a repository's code, oldest first, each checked against its stored result. */
export async function proofHistory(
  meko: MekoTools,
  datapackId: string,
  repo: string,
): Promise<ProofOnFile[]> {
  const agent = AGENTS.auditor;
  const conversation = await conversationFor(meko, datapackId, repo);
  const turns = (await readTurns(meko, { datapackId, agent, conversation })).filter(
    (t) => t.metadata.kind === 'code_proof',
  );
  const out: ProofOnFile[] = [];
  for (const { metadata: m, createdAt } of turns) {
    const got = await getArtifact(meko, { datapackId, agent, conversation, hash: String(m.artifact_hash) });
    let found = false;
    if (got.text !== null) {
      const p = JSON.parse(got.text) as Proof;
      found = p.receipt === m.receipt && p.outcome === m.outcome;
    }
    out.push({
      at: createdAt,
      file: String(m.file),
      decision: String(m.decision),
      outcome: m.outcome as ProofOutcome,
      follows: typeof m.follows === 'string' ? m.follows : null,
      receipt: String(m.receipt),
      found,
    });
  }
  return out;
}
