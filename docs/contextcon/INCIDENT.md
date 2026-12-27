# The refund incident

One plan, one rule change, and everything that change touched. Open it at `#/app/incident`; no sign-in.

The recorded run used a **local Meko server** (1.20261215.0), with Meko's own search. A local server stores in SQLite; Meko Cloud, on
YugabyteDB, has not been run yet. With no address given, the same command uses a stand-in, and the page then says so. To run it on Meko:

```bash
MEKO_MCP_URL=... MEKO_TOKEN=... npm run demo:judge
```

That makes new datapacks named `contextcon-incident-…`, one for the story and about twenty small ones for the recovery test,
and rewrites `incident.json`. The page then says it was recorded on Meko.

## What happens

1. The rule asks for a second approval from $5,000. Eleven plans are checked, each by its own process.
2. The rule changes to $2,500. Three more changes follow: a rewording, a raised limit and a rule nobody had written before.
   Each is previewed first; the run checks that the preview wrote nothing and matched what then happened.
3. Another agent, in a process that has never seen the record, submits the $5,000 plan. It is stopped.
4. A reviewer process, knowing only the server's address, reads every ruling back and tries it again.
5. The code is tested apart from the plan, in its own process, against amounts written down by hand from the policy.
6. A check is killed (`SIGKILL`) after each call it makes, and finished by another process.

## Which code did the change break?

`npm run build:cli && npm run demo:code` runs the built command line on a small git repository made for the run, and writes `code.json`, shown
under **Find outdated code**. The function is approved under $5,000 and that is filed. The limit drops to $2,500. The same file, untouched, is
now **out of date**: it gives the old rule's answer at every amount tried, and is wrong at $3,000. The command writes a test that fails;
the repair makes it pass; the three results stay on file for any later process. How to use it: [GATE.md](../GATE.md#2c-check-the-code-itself).

## Three outcomes, not one

| Plan                         | Before | After | Why                                              |
| ---------------------------- | ------ | ----- | ------------------------------------------------ |
| Approval from $5,000         | CLEAR  | STOP  | The rule it rested on was replaced               |
| The ledger is owned by @mei  | CLEAR  | CLEAR | Nothing it rests on changed                      |
| Records are kept for 7 years | CLEAR  | CLEAR | Same ruling, but it now rests on different words |

A gate that lists only changed verdicts would miss the third.

## What it does not show

- **No coding agent took part.** The names on the plans are labels on processes this script started.
- **One ruling from many checks at once rests on Meko's `seed`.** Two checks of one plan at the same moment used to leave two copies
  of the ruling. Now each first saves a claim under the same seed, and the one Meko keeps does the saving. That held for 2 processes
  here and 50 in `npm run demo:code`, on a local Meko server. It has not been tried on Meko Cloud.
- **The code tests cover one function.** They say nothing about other code.
- **One expectation was corrected after the first run.** Work under an expired exception was written down as STOP; the gate
  gives it to a person (REVIEW), as it did before this incident existed. The fixture says so under `revised`.
- **One gap was found by the run and fixed.** "Raise the batch limit to 200" came back UNCHECKED once the limit was 200, and is
  now CLEAR.
