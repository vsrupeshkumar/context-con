/**
 * The line that ties a piece of code to a decision. It is a comment beside the
 * code, so it moves with it and shows in review:
 *
 *     @decision R17 needsSecondApproval(cents, env)
 *     @decision R30 RETENTION_YEARS = years
 *
 * The first says where the code answers yes: exactly where the decision's words
 * put an amount. A leading "!" is for code that answers the other way round.
 * The second says a value is the decision's figure.
 */
import { GIVEN_WORDS } from './rule';

export interface Binding {
  file: string;
  line: number;
  decision: string;
  /** What to evaluate, with the file's exports in scope. */
  call: string;
  /** The word the figure is given in: cents, days and so on. */
  given: string;
  kind: 'answer' | 'value';
}
export type Found = { binding: Binding; problem: null } | { binding: Binding; problem: string };

const LINE = /^\s*(?:\/\/|\/?\*+)\s*@decision\s+([A-Za-z0-9_.:-]{1,80})\s+(.+?)\s*(?:\*\/)?\s*$/;
const words = (list: string[]) => new RegExp(`(?<![\\w.$'"])(?:${list.join('|')})(?![\\w$'"]|\\s*:)`, 'g');
const VALUE = new RegExp(`^(.+?)\\s+=\\s+(${GIVEN_WORDS.join('|')})$`);

export function bindingsIn(file: string, text: string): Found[] {
  return text.split('\n').flatMap((l, i): Found[] => {
    const m = LINE.exec(l);
    if (!m) return [];
    const at = { file, line: i + 1, decision: m[1]! };
    const value = VALUE.exec(m[2]!);
    if (value)
      return [{ binding: { ...at, call: value[1]!, given: value[2]!, kind: 'value' }, problem: null }];
    const given = [...new Set(m[2]!.match(words(GIVEN_WORDS)) ?? [])];
    const binding: Binding = { ...at, call: m[2]!, given: given[0] ?? '', kind: 'answer' };
    return [
      given.length === 1
        ? { binding, problem: null }
        : {
            binding,
            problem: `its @decision line has to pass one of ${GIVEN_WORDS.join(', ')}${given.length ? `, not ${given.join(' and ')}` : ''}`,
          },
    ];
  });
}

/** Whether the call is told which environment it runs in. */
export const takesEnv = (b: Binding): boolean => words(['env']).test(b.call);
