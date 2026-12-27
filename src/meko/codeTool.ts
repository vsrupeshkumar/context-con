/**
 * The code check as an agent asks for it: the code in the agent's own working
 * copy, run against the decisions on the shared record. An agent can ask what
 * a rewording would break before anyone makes it; that is never filed.
 */
import { proofWords, prove, exitFor, type ProofOutcome } from '../code/prove';
import { boundIn, codeFiles, oldFigures, repoName, testFor } from '../code/repo';
import { readRecord } from './clerk';
import type { Json } from './client';
import { fileProofs } from './codeProof';
import { openRecord, type GateOptions } from './gate';
import { amendRecord } from './record';

/** What the agent does about each result. Only `holds` lets the work go on. */
const NEXT: Record<Exclude<ProofOutcome, 'holds'>, string> = {
  outdated:
    'The code was right until the decision changed. Change the code to do what the decision says now, then check again.',
  wrong:
    'Change the code to do what the decision says, then check again. Do not change the decision to fit it.',
  ended: 'The decision ended and nothing replaced it. Ask a person what this code should do.',
  'not-run': 'Some code could not be tested. That is not a pass: say so, and do not report it as checked.',
};
const ORDER = ['outdated', 'wrong', 'ended', 'not-run'] as const;
const VERDICT = { 0: 'HOLDS', 2: 'BROKEN', 3: 'ASK A PERSON', 4: 'NOT TESTED' } as const;

export async function checkCode(
  o: GateOptions & { code: string },
  change?: { id: string; text: string },
): Promise<{ text: string; data: Json }> {
  const { root, files } = codeFiles(o.code);
  const { datapackId } = await openRecord(o);
  const now = o.now ?? new Date();
  const onFile = (await readRecord(o.meko, datapackId))?.decisions ?? [];
  const record = change ? amendRecord(onFile, { kind: 'amend', ...change }, now) : onFile;
  const at = now.toISOString().slice(0, 10);
  const found = boundIn(files);
  const proofs = await prove(root, found, record, at);
  const old = oldFigures(files, found, record, at);
  const filed = change ? 0 : await fileProofs(o.meko, datapackId, repoName(root), proofs);
  const verdict = VERDICT[exitFor(proofs)];
  const broken = proofs.filter((p) => p.outcome === 'outdated' || p.outcome === 'wrong');
  const lines = [
    `${verdict}${change ? ', if the decision changed to these words. Nothing was changed.' : '.'}`,
    ...proofs.map(proofWords),
    ...(proofs.length
      ? ORDER.filter((x) => proofs.some((p) => p.outcome === x)).map((x) => NEXT[x])
      : ['No code here is tied to a decision with an @decision line, so nothing was tested.']),
    ...old
      .slice(0, 20)
      .map(
        (m) => `Not tested, but still has the old figure of ${m.decision}: ${m.file}:${m.line} (${m.figure})`,
      ),
  ];
  return {
    text: lines.join('\n\n'),
    data: {
      verdict,
      hypothetical: change !== undefined,
      filed,
      results: proofs.map((p) => ({
        file: p.binding.file,
        line: p.binding.line,
        decision: p.decision?.id ?? p.binding.decision,
        outcome: p.outcome,
        follows: p.follows?.id ?? null,
        receipt: p.receipt,
      })),
      // To save as a file in tests/: each fails now and passes once the code is right.
      tests: broken.map((p) => ({ file: p.binding.file, test: testFor(p, `../${p.binding.file}`) })),
      untested: old,
    },
  };
}
