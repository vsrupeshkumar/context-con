# Reproduce the backend results

Use Node 24, Git and a disposable working directory. These commands work in PowerShell and Bash. From the repository root run

    npm ci
    npm run court:quick
    npm run court:quick -- --cents 325037
    npm run court:verify
    npm run court:controls
    npm run court:stress
    node backend/handoff.mjs

For the standalone evidence archive, extract it and run `node reproduce.mjs` in the extracted directory. This executes the pinned synthetic Git snapshots offline. It checks every test digest, exit code and row. It makes no provider calls. The [report](JUDGE_REPORT.md) distinguishes captured service experiments from this replay. The original incident remains at /#/app/incident.

## Read the experiment

The refund function returns whether approval is required. The uploader and link functions return eligibility. The API test checks whether a version satisfies the contract when applicable. An exempt request is outside the enforced decision. Tests are finite. A pass covers the declared inputs only. Each executable snapshot includes rule.mjs and its optional helper.mjs. The runner refuses dirty working trees. It copies those two tracked files into a temporary directory. Imported code executes with host privileges. Review all code and imports first, including the test runner. Never use untrusted submissions with this profile. The host must independently confirm the approval and both current dependency snapshots at release.

The dependency index requires complete scoped edges, including possible dependencies of previously uncited work. Changing the declared graph, cases or evaluator version forces full evaluation. The four-case language experiment uses structured facts. The optional plan interpreter recognizes a restricted grammar for production USD refund thresholds, evidence upload caps and export link durations. It reports unrecognized clauses as unresolved. It does not alter the original detector or its measured scores.

## Host setup and migration

The CLI is `npm run court:review -- host.json job.json`. Store the host configuration and SQLite journal outside the checkout with owner-only permissions. Keep both and the signing keys inaccessible to coding agents. The host supplies database (absolute path), scope ({tenant, datapack, rule}) and keys (array of actor, role, scopes and PEM publicKey). Only a maintainer can sign a policy, temporary grant or answer for a listed scope. Use the Ed25519 attest function in backend/policy.mjs from a trusted signer. The handoff script shows key generation and concurrent requests. Test keys are ephemeral.

- Preview a signed policy or grant with op set to preview, signed and queries. For append supply signed and the preview generation. A stale generation requires a fresh preview. Timestamps are offset-aware ISO strings. Policy intervals are half-open. The host records observation time.
- For query supply a query with caseId, facts, event, known, input and proposal. Input is an integer in the declared unit or an API version. Proposal is a boolean. Use plan with text and a query containing event and known for the restricted clause checker. Resume uses op resume, the original query and a signed answer bound to the original checkpoint. A historical query cannot release work.
- For prove, the host also supplies a trustedRoot absolute path containing a clean Git repository and a policy from the same scope. See [example policies](replay/proofs.json) under entries and source. A proof does not itself edit the target or grant permission.

This optional SQLite profile creates new tables in a separate file. Back up the closed database before upgrades. For rollback stop workers and retain the journal for reconciliation. Existing Meko records and CLI commands remain separate. No old receipt is promoted to new proof. Use a local filesystem with working SQLite locks. No multi-host database or production authorization integration was verified.

The Journal API claims work with a lease and increasing token, conditionally finalizes the local result, then dispatches a scoped digest and verdict through backend/transport.mjs. The host supplies a live permission callback. Reconciliation checks for one matching provider receipt. Inflight jobs with unknown outcomes stay held for operator review. Revoke permission before inspecting a disputed receipt. Do not blindly retry a write. Provider and SQLite commits are independent and authorization can change during a network call.

## Connected runs

Use a dedicated local Meko instance. Set MEKO_MCP_URL to http://127.0.0.1:7777/mcp and supply MEKO_TOKEN through a private environment variable. These commands create synthetic datapacks and retain them on that instance. Use a new private output path each time.

    npm run meko:check
    npm run court:connected -- --live --save ../delivery.json
    npm run court:retrieval -- --live --save ../search.json
    npm run court:disclosure

The last command uses Playwright Chromium. Install it with npx playwright install chromium or set CHROMIUM_PATH to a local executable. It opens an isolated JSON response only. A fresh private run does not replace reviewed evidence. The hash list in backend/captures.json pins reviewed inputs. After inspecting changes use npm run court:report, then npm run court:verify. The manifest lists the generator source hashes at report generation. Captures have their own timestamps and may predate subsequent fixes.

## Independent validation

Run npm run court:trials -- prepare ../study to create a private protocol and JSON schema. Obtain consent and use two signed-in clients with recorded versions. Start every assignment in a clean session. Use identical tickets, a separately written oracle and the prescribed order. Record both first and final results, including refusals, costs, synchronization and review. Use null for missing usage. The three primary arms cover 72 assignments. Copied instructions add 24 controls. Import once using npm run court:trials -- import ../study. Keep evidence private. For the reader comparison follow the [reader protocol](READER_TEST.md) and use npm run report:readers -- --sheet FOLDER followed by independent scoring and npm run report:readers -- FOLDER. No participant data was collected.
