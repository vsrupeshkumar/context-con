# ContextCourt submission draft

A developer lowers the production refund threshold to $2,500. The other repository still skips review at $3,000. A plausible patch passes that example and fails at exactly $2,500. ContextCourt keeps the old result, shows the failed input, and tests the repair against the same frozen assertions. No person approved the change.

[Read the measured results](JUDGE_REPORT.md) · [Run the evidence](REPRODUCE.md) · [Review the captures](replay/manifest.json)

Local Meko preserved the proof archive across processes. A second client read the signed correction even when search ranked the older rule first. After an interrupted publication, the recovering worker checked permission again and verified the original receipt without sending a duplicate.

A synchronized file also passed the first edit after the rule changed. In a team that can keep every copy current, this simpler option deserves consideration. The practical case for shared history is recovering earlier decisions and checking old code against later corrections. The experiments use synthetic repositories and scripted clients. Reader comprehension, productivity, cloud operation and real approvals remain open.

## One-minute demonstration

1. In the first 15 seconds, start with the $3,000 failure from npm run court:quick. Point out the rule change.
2. By 30 seconds show the remaining $2,500 failure and the passing repair. Keep approval visibly separate in the command output.
3. By 45 seconds compare the upload at 10,000,001 bytes and the export at 900,000 milliseconds.
4. Finish with the recorded recovery and synchronized-file control. Give the offline command node reproduce.mjs. The original incident is at /#/app/incident.

Confirm the portal deadline, permissions and required fields before submitting. This is an unpublished draft.
