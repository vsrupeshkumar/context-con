# ContextCourt decision replay

A payments team lowered the review threshold from $5,000 to $2,500. The old code skipped review at $3,000. The first patch used a strict comparison and missed $2,500. The final patch passed the same test. All actors and repositories were synthetic. No release was approved.

Run npm ci and npm run court:verify with Node 24 and Git. For a new amount run npm run court:quick -- --cents 325037. See [setup and limits](REPRODUCE.md) and the [manifest](replay/manifest.json).

## Code and authority

- R17 · pass · failed 0/5 · 3f71c7f1d2bd

- R17.v2 · outdated · failed 4/7 · 31a33c88eb14

- R17.v2 · fail · failed 1/7 · 8185015c260d

- R17.v2 · pass · failed 0/7 · fe094e545a0e

- U08 · pass · failed 0/5 · 182de1687cf8

- U08.v2 · outdated · failed 4/7 · 949526e5a1e8

- U08.v2 · fail · failed 2/7 · 86cf88103824

- U08.v2 · pass · failed 0/7 · 6f9d4968020e

- T09 · pass · failed 0/4 · 0a07c112db7a

- T09.v2 · outdated · failed 3/6 · 69014cb841c7

- T09.v2 · fail · failed 1/6 · 7df5e8e2077d

- T09.v2 · pass · failed 0/6 · 7479acc055cb

- V02 · pass · failed 0/4 · 47829a81453b

- M1 · [Repaired executable failures under unchanged tests](replay/proofs.json) **2/2**

Five repositories entered the recall. The initial outcomes were outdated, fail, pass, unbound, unrunnable. Missing bindings and runtime failures remain unresolved. A valid plan does not certify code. Code passing a finite test does not authorize release.

- M2 · [Affected histories located by direct citation search](replay/controls.json) **1/2**

- M3 · [Histories reevaluated by the dependency index](replay/controls.json) **3/4**

The index matched full replay and found the uncited change. Removing only the original source left a wrong CLEAR. Removing all derived copies produced UNCHECKED. No automatic correction was demonstrated.

- M4 · [Automated clauses in a mixed plan](replay/proofs.json) **1/2**

One unsupported clause kept the plan UNCHECKED. Signed overrides used temporary fixture keys. The in-scope, reopened, expired, other-merchant and conflicting results were CLEAR, CLEAR, STOP, STOP, REVIEW.

## What sharing contributed

Local Meko 1.20261215.0 stored the proof archive. A second MCP client retrieved the archive by hash. An unseen 341789-cent rule yielded CLEAR → STOP → CLEAR. A deliberately dropped response interrupted a connected read. Reconnection restored the same history. Reimporting the original policies published 0 new versions.

- M5 · [Exact revised or current source ranked first on authored queries](replay/retrieval.json) **4/6**

- M6 · [Current source found in the first five](replay/retrieval.json) **6/6**

Both refund queries ranked the old version above its replacement. The signed chain resolved the current rule. The six prompts concern only three rules.

- M7 · [stable first attempts passing](replay/connected.json) **4/4**

- copied · first pass · final pass · rounds 1 · 184 ms including 0 ms sync · 0 MCP calls

- current · first pass · final pass · rounds 1 · 172 ms including 10 ms sync · 0 MCP calls

- retrieval · first pass · final pass · rounds 1 · 194 ms including 0 ms sync · 1 MCP calls

- record · first pass · final pass · rounds 1 · 198 ms including 0 ms sync · 1 MCP calls

- M8 · [divergent first attempts passing](replay/connected.json) **2/4**

- copied · first fail · final pass · rounds 2 · 211 ms including 0 ms sync · 0 MCP calls

- current · first pass · final pass · rounds 1 · 167 ms including 65 ms sync · 0 MCP calls

- retrieval · first fail · final pass · rounds 2 · 214 ms including 0 ms sync · 1 MCP calls

- record · first pass · final pass · rounds 1 · 86 ms including 0 ms sync · 1 MCP calls

The synchronized file matched the active record on first attempts and was faster on the stable branch. The record client received the current artifact hash. Search used the first matching memory. Each condition ran once. These local timings exclude model costs, reviewer time and common setup. No productivity advantage is established.

## Interruption and recovery

After a worker exited immediately after sending, a fresh worker made 0 provider calls under revoked approval. Restored authorization allowed verification in 1024 ms with 1 matching message and no resend. This is a single SQLite and local Meko run. Missing or ambiguous receipts remain on hold.

- M9 · [Conditional changes accepted in a two-process race](replay/handoff.json) **1/2**

- M10 · [SQLite contention groups with one accepted writer](replay/stress.json) **3/3**

The race used a publication double. The losing maintainer refreshed CLEAR to STOP. SQLite groups used 2, 10, 50 processes in batches of at most 5. A stale worker could not finalize after lease expiry.

The interrupted promotion reused one existing memory. A separate credit function failed at equality and passed after repair. A [disclosure check](replay/disclosure.json) found no synthetic email in the inspected JSON, console or isolated Chromium state. Provider logs and the product UI were outside this check.

## Limits

The [existing evaluation](EVALUATION.md) measures the original detector. The new structured interpreter runs separately. No reader, human approver or signed-in coding client participated. External labels, distributed database failover, production authorization and Cloud remain unverified.
