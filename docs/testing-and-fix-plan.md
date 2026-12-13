# Kiln Cloud testing and fix plan

Tested on 10 December 2026. Core provisioning, scoped Object Vault operations, the staging release and rollback, and real device CPU execution passed. Testing confirmed **14 issues**. The first five affect data durability, retry charges, worker recovery, request responsiveness, or migration.

The strongest release blocker is a Shared Projects write that commits, loses its response, and is retried after a restart. The server supports replay with the original key. The browser drops that key on session recovery and can charge a second Brick for the user's original intent. The isolated browser reproduced both the failure across restart and the successful, single-charge control case within one session.

## Test scope and evidence

The test runs used separate loopback ports, temporary project, staging, and compute state, and clean Chromium profiles. The default Kiln server received read-only availability checks. The tests exercised the existing application build. This report records the work to implement.

| Surface | Executed checks and result |
| --- | --- |
| Workshop services | Created and operated all seven interactive services in Chromium. Verified Machines and subnet dependencies, vault-to-function delivery, identity permissions, monitor evaluation, keyed record operations, and resource visibility across regions. Insufficient Bricks left the rejected operation and balance intact. Normal browser storage persisted after reload. |
| Navigation and usability | 15 Workshop browser check groups passed, including search shortcut and arrow navigation, form validation and focus recovery, drawer Escape behavior, inventory filtering and sorting, and filtered CSV content. Checked 11 views at 320 px. No horizontal page overflow or uncaught browser exceptions were observed in those checks. |
| Catalog and documentation | Verified 57 catalog entries, with seven interactive services and 50 concepts. Registered guides returned Markdown. In-app section deep links and keyboard focus worked. An internal guide CTA failed to stay a link. |
| Shared Projects | The checked-in PowerShell suite passed. Additional isolated coverage verified role and project separation, concurrent conditional writes, UTF-8 limits, normalized keys, 41 objects across three pages, rejected stale edits, atomic metadata import, and persistence across restart. |
| Staging and Shell | Verified release preview, approval, apply, an actual role denial, the seeded permission failure, rollback, healthy verification, and two 3-Brick debits. Verified incident lifecycle and reset through the API. Shell Tab completion, history, failure exit status, and a same-ID read through the Node CLI passed. Staging and Shared Projects received 179 additional HTTP assertions across their combined matrix. |
| Physical execution | The checked-in compute integration passed using a real desktop worker. Trusted loopback HTTPS also carried a real job through the worker gateway and back. The verified result was **41,538 primes**. Tested worker slot caps, one-time pairing, expiry, cancellation, wrong results, revocation, restart requeue, and scoped device and job isolation. The worker gateway served its worker assets and routes and returned 404 for console and project routes. |
| Advisor | The live server discovered the installed local model. Chromium passed deterministic Workshop answers, model response rendering and exact evidence handoff against a local Ollama-compatible fixture, malformed response error, fallback, and cancellation. The project directory stayed responsive during a running generation. A separate slow discovery request delayed it. |
| Compatibility and syntax | Windows PowerShell 5.1 parsed five scripts. The Node 24 runtime parsed 16 JavaScript and CommonJS scripts. The live console, worker assets, staging and project actor endpoints, compute overview, and Ollama model discovery returned HTTP 200. |

Coverage includes the host CPU and trusted loopback HTTPS. Physical phones, a separate LAN host, LAN certificate installation, Safari and Firefox, and full accessibility conformance remain unverified. The real installed Ollama model, `qwen3:30b`, was discovered and was cold at the time of testing. Browser and server inference-path checks used the deterministic local fixture.

## P1 findings

### QA-01. Re-authentication can turn a retry into a second charge

In Chromium, a Shared Projects object write committed successfully. The test withheld the success response, restarted the server, and retried. The expired bearer produced HTTP 401. After signing in, the same write used a different request key and debited a second Brick. The equivalent same-session retry kept its key and produced one debit. The API restart replay itself passed. Relevant code is `projects-console.js:267`, `projects-console.js:278`, `projects-console.js:415`, and `projects-console.js:491`.

**Fix.** Keep pending write identity across re-authentication, scoped by actor, project, region, operation, and a canonical payload digest. Store the request key and outcome state with bounded retention. Keep bearer tokens and raw object contents out of persistent retry state. Present a way to retry the original request or explicitly start a new one. 

**Acceptance.** Drop a committed response, restart, re-authenticate, and retry. The server returns the original request ID, the object retains the original version, and the project ledger records one debit. Verify that a changed payload and a different actor remain distinct.

### QA-02. Workshop reports success when the browser cannot save

With a modeled `QuotaExceededError` on the Workshop storage key, **Add practice credits** closed normally and showed 1,007 Bricks. Reload showed the original 1,000 Bricks. The same persistence method serves the Workshop's resource and usage changes. Relevant code is `simulator.js:1031`, `simulator.js:1047`, and `app.js:1144`.

**Fix.** Propagate a save result before announcing a successful persistent change. Keep the last saved state and provide a clear recovery message. When a session is able to operate only in memory, identify that state in the workspace and distinguish its actions from saved changes.

**Acceptance.** Model unavailable storage and quota exhaustion during a grant and a resource change. Verify visible failure or explicit temporary-state feedback, consistent in-view and reloaded balances for saved changes, and successful recovery after storage is writable again.

### QA-03. Explicitly targeted jobs can stay queued after a device re-pairs

Target a job at a worker, stop the worker while the job is assigned, then pair that device again with a new code. The fresh enrollment is online with a new ID. The job remains **Queued** against the old offline ID, and the new enrollment receives no work from that job. Relevant code is `compute-coordinator.ps1:274`, `compute-coordinator.ps1:516`, `compute-coordinator.ps1:588`, and `compute-worker.js:78`.

**Fix.** Show a blocked target state, the old device, and actions to retarget or cancel. Preserve the explicit target until an operator changes it. Keep automatic jobs eligible for other capable workers in the same pool.

**Acceptance.** Exercise stop, expired lease, disconnected same-token resume, fresh re-pair, and revocation. Targeted jobs expose a resolvable status, retargeting stays inside the project, and a stale result cannot change a terminal job.

### QA-04. Slow Ollama discovery blocks unrelated requests

With a 2,200 ms model-list response from the local fixture, a project actor request started while discovery was in progress took **2,117 ms**. A separate project actor request during model generation took **22 ms** in the same run. Discovery and model validation wait synchronously on the server request loop. Actual generation is tracked asynchronously. Relevant code is `serve.ps1:200`, `serve.ps1:225`, `serve.ps1:255`, and `serve.ps1:634`.

**Fix.** Move discovery and metadata validation off the shared request loop. Cache and coalesce model catalog lookups, bound their wait, and expose loading and stale states in Advisor. Keep project, staging, and worker requests independent of slow model metadata.

**Acceptance.** Repeat the delayed model fixture with project inventory, staging actors, and worker heartbeats during the delay. On the isolated host, aim for unrelated requests to complete within 500 ms while the delayed discovery is still outstanding. Verify refresh and offline recovery.

### QA-05. A valid Workshop vault can be selected but cannot be imported

A vault named `qa.import-vault` was accepted by Workshop and offered by the Shared Projects import UI. Preview rejected the selection. Workshop names allow periods and up to 80 characters. Shared Projects accepts up to 63 characters and its name rules exclude periods. The preview reports a generic invalid-vault message. Relevant code is `simulator.js:90`, `simulator.js:374`, `projects-coordinator.ps1:323`, and `projects-console.js:185`.

**Fix.** Return per-vault compatibility results and allow a proposed destination name. Bind the approved name and original source alias to the preview. Preserve metadata, duplicate protection, and the reviewed apply contract.

**Acceptance.** Import a mixed selection with a dotted name, a 64–80 character name, a valid name, and a destination collision. Each row gets a specific result. Valid reviewed rows import once for 0 Bricks. Changed input or a new conflict requires a fresh preview.

## P2 findings

| ID | Reproduced behavior | Proposed change and regression check |
| --- | --- | --- |
| QA-06 | Deleting a monitored machine leaves its alert **Waiting** and billed at 1 Brick per simulated hour. Removing the orphaned alert lowered the projection by exactly 1. Evaluate told the learner to start the deleted machine. `simulator.js:480`, `simulator.js:644`, `simulator.js:651`, `simulator.js:735`. | Surface the dependency before deletion. Offer an explicit linked-alert retirement that updates projection and activity in the same operation. Test stop and resume, confirmed deletion, and the no-orphan projection. |
| QA-07 | A deterministic visibility-change harness hid a tab with an active browser Worker. The badge said **Paused while tab is hidden** while the existing Worker completed and reported its result. `compute-worker.js:33`, `compute-worker.js:108`, `compute-worker.js:271`. | Show **Finishing current jobs** while active work remains, then show the paused state. Test that hidden tabs avoid claiming new work and that **Stop sharing** still terminates active Workers. Confirm the behavior on an actual phone. |
| QA-08 | A successful model answer remained under the next question after the next request returned an incomplete reply. Chromium displayed the previous answer beside the new error. `app.js:614`, `app.js:642`, `app.js:644`. | Attach the original question and request identity to the result. Clear the active answer on submission or display prior results in explicitly labeled history. Test success followed by failure and success followed by cancellation. |
| QA-09 | After 42 accepted project writes, the wallet correctly reported 42 Bricks spent and displayed 40 debit rows. The project ledger has no continuation. `projects-coordinator.ps1:457`, `projects-console.js:161`. | Label the visible rows as recent entries. Add ledger paging or a scoped export that reconciles against the lifetime total. Use stable paging when new writes land. |
| QA-10 | The Staging CLI returned process exit 0 when the seeded event returned `run.outcome = failed`. The shell returned exit 3 for the same workload failure. `staging-cli.cjs:132`, `staging-cli.cjs:147`, `shell-commands.js:498`. | Align the failure exit code while preserving the JSON run result on stdout. Keep transport and validation failures distinct. Verify the healthy and seeded-failure commands in a script. |
| QA-11 | Staging displayed **7 of 7** after rollback and healthy verification with the incident neither acknowledged nor closed. Closing that incident returned HTTP 409 because acknowledgement was required. `staging-coordinator.ps1:363`, `staging-console.js:108`. | Count the operator's acknowledgement and closure in the complete incident exercise, or label the release goals separately from the incident goals. Test rollback, partial completion, closure, and reset. |
| QA-12 | With two tabs in the same browser profile, a new vault created by one tab appeared after reload in the other's open Inventory. The first view stayed stale while it remained open. `app.js:1376`, `simulator.js:1015`. | Refresh affected views on Workshop storage changes. Preserve active filters, sorting, and unfinished modal drafts, and surface possible stale edits. Test create, update, and delete across two tabs. |

## P3 findings

| ID | Reproduced behavior | Proposed change and regression check |
| --- | --- | --- |
| QA-13 | The Shared Projects guide's **Open Shared Projects** CTA rendered as plain text inside the console. The Markdown renderer recognizes HTTPS links and registered guide paths and drops the current localhost HTTP link. `app.js:668`, `docs/shared-projects.md:3`. | Support approved same-console route links resolved against the current origin. Check the CTA on the default and an alternate port and keep the external-link rules. |
| QA-14 | A fresh Advisor automatically selected the first installed model after discovery. That changed the default action from Workshop insights to Ollama. `app.js:465`, `app.js:480`, `docs/advisor.md:8`. | Keep Workshop insights as the fresh default and keep an explicitly selected local model for that session. Check discovery, repeated discovery, model removal, and the user-selected source on submission. |

## Proposed implementation order

1. **Reliable writes and recovery.** Fix QA-01 and QA-02 together with their fault-injection regressions. A UI success message, durable state, resource version, and Bricks ledger should agree. Use the existing API restart replay as a control case.
2. **Worker lifecycle and dependency responsiveness.** Resolve QA-03 and QA-07, then stage the Advisor metadata change in QA-04. Re-run the desktop worker and the loopback HTTPS gateway while holding a model metadata response open. Verify target state, lease renewal, and recovery with a real browser Worker.
3. **Migration and metering.** Implement the per-row migration preview in QA-05 and the deletion and usage behavior in QA-06. Add QA-09 ledger access in this group so the operator can reconcile import, cleanup, and metered actions from the same evidence.
4. **Consistent workflow outcomes.** Fix QA-08, QA-10, QA-11, and QA-14. Verify answer attribution, CLI exit status, incident completion, and deliberate model selection. Clear source and status labels make the failure paths testable in both browser and scripts.
5. **Browser synchronization and documentation.** Fix QA-12 and QA-13. Re-run keyboard and mobile layouts, documentation deep links, and filtered CSV after the state refresh change.

## Release gates for the fixes

- Keep the checked-in Shared Projects and project compute integration suites passing. Add automated browser regressions for lost write response and restart, failed local persistence, and the stale answer transition.
- Verify the pinned-job lifecycle under explicit stop, offline recovery, lease expiry, revocation, and an operator-selected new target. Verify the existing scoped HTTP and trusted HTTPS worker paths.
- Reconcile both a fresh wallet and a history longer than 40 entries. Exercise one denied or stale operation, one accepted write, and one duplicate retry. Inspect request IDs and ledger amounts.
- Run the Chromium smoke suite at desktop width and 320 px. Add a real phone/browser checkout on a configured private network with its certificate trusted before relying on off-host use. Test background, sleep, and reconnect on a participating phone or laptop.
- Run a short real Ollama answer on a suitably available local model and record cold and warm timings. Keep the deterministic fixture for latency, malformed response, and cancellation assertions.

Repeat the current durable suites from the repository root with the following commands.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\tests\projects.integration.ps1
node .\tests\project-compute.integration.cjs
```

Queue delivery, managed networks, backups, and broader cloud capabilities remain implementation work in the [cloud capability gap assessment](cloud-gap-assessment.md). The issues above describe observed behavior in the workflows that already exist.
