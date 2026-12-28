# Live policy review

This backend consumes submitted checks and signed rules from the existing ContextCourt
SQLite journal. It starts empty. It never seeds cases, calls a model, runs user code,
writes policy, contacts Meko, or grants permission to release. No UI or public endpoint
is involved. A trusted local process must own the inputs and the database.

## Start

Use Node 24, the repository's locked dependencies and a private host configuration
as described in [host setup](../../docs/contextcon/REPRODUCE.md#host-setup-and-migration).
Use an absolute local SQLite path outside the checkout. Back up the closed journal
first. The runtime adds four tables prefixed with live_ and one index. Existing signed
events still come from the established court:review preview and append operations.

From the repository root run one of these commands.

    npm run -s court:live -- /private/host.json /private/job.json
    npm run -s court:live -- /private/host.json
    npm run -s court:live -- /private/host.json --watch

The first form processes a single JSON request file. The other forms read newline-delimited
JSON from stdin, one request per line, up to 1 MiB per line. They exit at EOF. Use the actual
host and request paths for your machine. The CLI reloads the host file on change at the next
request or watch tick. Replace the file atomically. Changing database, tenant or datapack
requires a restart. Invalid replacement configuration causes an error instead of reuse of
the prior credentials.

The original host scope authorizes one rule name. To track several rules, add a top-level
rules array of allowed rule names, including scope.rule. All belong to the host's tenant
and datapack. Each maintainer still needs the corresponding concrete entry in keys[].scopes.
Use a scope-specific host for each existing signed append to the same journal. All live
readers of a workspace must use the same authoritative registry and allowlist. Restrict
access at the host level. The JSON stream is for trusted operators, not tenant authentication.

## Check a running backend

Use a private host file pointing at an existing, initialized journal. Run the local
check from the repository root. It opens SQLite read-only and works within one snapshot.

    npm run -s court:ready -- /private/host.json

The JSON result includes counts and issue codes. Exit code 0 means the selected
checks passed. Exit code 1 means a check failed. An empty directory, missing schema,
or unreadable configuration returns `host_or_journal_unavailable`. The probe never
creates a journal, advances the cursor, repairs data or refreshes a decision.
Each allowed rule needs one active, verified policy. A correctly held case is healthy.

| Issue | Operator action |
| --- | --- |
| `unverified_authority`, `missing_policy`, `ambiguous_policy` | Check the host key registry, scope and effective policy dates. Resolve conflicting revisions with the maintainer. |
| `stale_policy_index`, `replay_mismatch` | Run `sync` through the normal host, then `verify`. Inspect any remaining mismatch before repair. |
| `damaged_index_or_cache` | Back up the journal, then use `rebuild` to restore derived data from the specifications. |
| `sqlite_integrity`, `damaged_change_log` | Stop writes and reconcile against a known good backup. Rebuilding case results cannot restore missing event history. |

### Optional Meko check

Set `MEKO_MCP_URL`, `MEKO_TOKEN` and `MEKO_DATAPACK` in the private host environment.
Use an HTTPS endpoint or HTTP on loopback. The datapack name must resolve to the exact
ID in `scope.datapack`. No token belongs in a request, the host JSON or a Git commit.

    npm run -s court:ready -- /private/host.json --meko

Only after the local checks pass does this mode perform the MCP handshake, list tools,
check the receipt adapter's argument names and types, and look up the named datapack.
The schema check records the adapter's calls locally. No case, receipt, conversation
or datapack is sent or created by that recorder. No remote tool other than
`datapack_list` is invoked. A stand-in, unlisted schema, mismatched ID or failed
connection keeps the result unready. Success establishes read access and schema
compatibility. Write permission, production uptime and release approval remain separate.

### Deliver an approved receipt

A trusted host using the repository's TypeScript loader can import `deliverReview`
from `backend/live/receipts.mjs`. Call it with an open LiveReview, the exact ID and
receipt returned by `get`, the scoped Meko client and a current permission callback.

    const result = await deliverReview(live, { id, receipt }, meko, approved)

Keep a stable host scope and rule across retries. The callback receives the local
intent and must explicitly return `true` each time it is checked. Check permission
against the current host registry. Recreate the runtime after a key change. The host
must be able to reach the configured datapack under its own credentials.
The normal review stream never calls this function. Only current CLEAR or STOP
decisions with satisfied prerequisites qualify. The adapter passes an opaque effect
digest and verdict with the normal routing fields. Case IDs, facts, signed source
text and dependency IDs stay local.

Treat `hold` as unresolved. A transport failure may throw after a write. Reopen
the same journal and retry the exact receipt to reconcile. An uncertain write is
never sent a second time. If no matching turn can be confirmed, keep the job held
for operator review. SQLite and Meko cannot commit atomically. A `verified`
result confirms one matching remote receipt and grants no release permission.

## Submitted data

Each operation is an object with an op field. IDs and rule names are 1–100 letters,
digits, underscores, dots, colons or hyphens. Request fields are strict.

| Operation | Fields and behavior |
| --- | --- |
| put | id, version, checks and optional needs. Supply the entire current specification. Version 0 creates a new ID. Later updates require the version returned by get. |
| drop | id, version. Removes the specification, retains a version tombstone and holds dependent work. |
| batch | edits containing 1–256 put/drop requests. One edit per ID. All commit or all roll back, including forward references. |
| get | id. Returns the current item and version, or a null item for an absent or dropped case. |
| list | Optional after (last ID) and limit (1–500). Continue from next until null. |
| sync | Refresh from signed events and current time, including scheduled activation, expiry and grant changes. All reads and writes also refresh. |
| changes | after (last consumed integer sequence, beginning at 0) and optional limit (1–500). Read events and continue from next up to cursor. |
| verify | Check stored links against the submitted checks and dependencies. Compare cached outcomes with an independent replay. Inspect mismatches for affected IDs. |
| rebuild | Restore links and cached results from persisted specifications, then verify. This does not change signed rules or case versions. |

Checks contain rule, unit, input, facts and an optional boolean proposal. Each case
needs 1–64 checks. The proposal is the actual boolean being evaluated against the rule.
Supply nonnegative safe integers for USD-cent, byte and ms, or a version string for api.
Use facts.env and facts.currency for production USD amounts, facts.env for size and time,
facts.merchant when applicable, and facts.visibility and facts.client for API checks.
API checks recognize v1, v2 and the exact target named by the signed policy.
Other version names remain unchecked. Omitting a proposal,
an applicable fact or a trusted rule cannot produce a CLEAR. Unknown units are refused.
No case can override the workspace, clock, signing keys or rule definitions.

The needs array names up to 128 distinct prerequisite case IDs in the same workspace.
Missing or held prerequisites keep the downstream state held without changing its local
verdict. Cycles and stale edits abort the transaction. A satisfied state only indicates
the submitted checks and declared prerequisites agree with current policy. It does not
certify software behavior, constitute approval, or authorize a release.

## Refresh and recovery

A rule is resolved once per effective state and shared by matching cases. The journal
must remain append-only. Use the normal signed writer, never edit event rows directly.
The evaluator compares the active source, grants and expiry state against persisted
digests. The evaluated array identifies directly checked cases. Propagated cases reuse
their own verdict and update dependency receipts. A reason change may replace a
receipt with the same verdict. No-op reads leave case versions and receipts unchanged.

Watch mode emits a ready message with the current cursor, then sends event messages
at one-second polling intervals while stdin remains open. At EOF it drains all remaining
pages through the cursor observed on the final poll. A concurrent reader can also
trigger a refresh. Save the last processed event.seq and use changes after disconnects.
Use next for page continuation, not the high-water cursor. Notifications describe
observed state transitions, not every intermediate policy revision between polls.
Use the existing historical journal queries for a specific event and knowledge time.
An ok response indicates request processing, not a policy verdict. Check item.state
on the returned item before treating a dependency as satisfied.

The service stores submitted facts, case identifiers, source excerpts and decisions
on disk. Use only the minimum facts needed. Drops preserve change metadata and are
not a secure erase. Backups and retention are the operator's responsibility. Use one
local filesystem with working SQLite locks. For rollback stop live readers and keep
the SQLite backup. Existing review operations ignore the additive tables.

The equivalent JavaScript entry is LiveReview in runtime.mjs. Construct it with the
parsed host object, call run(request) synchronously and call close() in a finally block.
A JavaScript caller should recreate the instance when rotating the host configuration.
Run npm run court:test to exercise the backend contract.
