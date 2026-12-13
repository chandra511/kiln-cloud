# Staging release lab

Practice a staged deployment with three roles. The stack pairs an **Object Vault** with a **Function** and a **Service Identity**. The developer proposes a change, the approver releases it, and the operator responds to a seeded fault. The console, Kiln Shell, and CLI share the same project, Bricks wallet, audit trail, and incident records.

## Start the lab

Start Kiln from the project directory and open the [Staging release lab](http://127.0.0.1:8765/#staging).

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\serve.ps1
```

Choose a **Training role** under **Training session**. Select **Enter lab** to start and **Switch role** when the exercise moves to another actor. The seeded project starts with a healthy release at revision 1 and a balance of 1,000 Bricks.

## Run the release exercise

| Role | What to do | What to verify |
| --- | --- | --- |
| Developer | In **Release plan**, choose **Permission regression** and select **Preview release**. | The plan records the current revision as its base and shows the proposed removal of the Service Identity's Object Vault read permission. |
| Approver | Switch to the approver, select **Approve plan**, then **Apply release**. | The approved plan produces a new revision. The deployment record identifies the plan and actor. |
| Operator | Switch to the operator and select **Run staging event**. Open **Incident response** and choose **Acknowledge incident**. | The object-read check fails and the health alert triggers. The incident captures the affected release, failed run, and acknowledgement. |
| Operator | Select **Restore previous release**, then run another staging event. | Rollback produces a new revision with the earlier healthy configuration. The event succeeds and the alert clears. |
| Operator | Return to **Incident response**, enter a **Resolution note**, then choose **Close incident**. | The closed incident references the successful verification run and keeps the resolution note. |

## Reconcile the evidence

- In **Release checks**, compare the failed run with the healthy verification run. Match each run to its deployment revision.
- In **Audit trail**, follow the preview, approval, deployment, failed check, acknowledgement, rollback, recovery, and closure. Use the incident ID to correlate entries.
- In **Bricks wallet**, match the two event runs to the two 3-Brick debits. From a fresh 1,000-Brick balance, the final balance is 994 Bricks. The failed run incurs the same charge because the simulated event was attempted.

The server enforces role permissions and binds each plan to the revision it previewed. An approved plan based on an earlier revision needs a fresh preview. The audit trail records denied release actions for the training actor. The project and wallet are shared for all training sessions on the same server.

To repeat the lab, switch to the Operator and open **Restart scenario**. **Reset scenario** restores a healthy release and resets the shared plans, runs, and Bricks balance. The audit trail and incident records span scenario cycles. Reset archives any unfinished incidents from the previous cycle.

## Run the flow in Kiln Shell

Open [Kiln Shell](http://127.0.0.1:8765/#shell) from the staging lab or the console toolbar. Switch training roles with `use` and inspect the same releases, checks, incidents, audit, and Bricks wallet. [Kiln Shell walkthrough](kiln-shell.md)

## Run the same flow from the command line

The CLI uses Node.js 22 or later and the local Kiln server. Start from the fresh lab state for the example balance above.

```powershell
node staging-cli.cjs actors
$releasePlan = node staging-cli.cjs --actor developer preview regression | ConvertFrom-Json
$releasePlanId = $releasePlan.plan.id

node staging-cli.cjs --actor approver approve $releasePlanId
node staging-cli.cjs --actor approver apply $releasePlanId
node staging-cli.cjs --actor operator run
$incidentId = (node staging-cli.cjs --actor operator incidents | ConvertFrom-Json).incidents[0].id
node staging-cli.cjs --actor operator acknowledge $incidentId
node staging-cli.cjs --actor operator rollback
node staging-cli.cjs --actor operator run
node staging-cli.cjs --actor operator close $incidentId "Restored vault-read permission and verified a healthy event."
node staging-cli.cjs --actor operator status
```

To practice a permission denial, run `node staging-cli.cjs --actor developer apply $releasePlanId` after approval and before the approver applies it. Expect HTTP 403 and check **Audit trail** for the denied action. Successful commands print JSON. A denied action exits with a nonzero status and prints the server's error to standard error.

Use `--url http://127.0.0.1:8766` when Kiln is running on that port. Each command starts a session for the specified training persona and keeps its token in memory for that invocation.

## Lab scope

The staging project uses server-owned state, typed release presets, and simulated service checks. The local server makes the training personas available on loopback. On the default port, release, audit, and Bricks records are stored in `.kiln-local/staging.json`. A server started with `-Port 8766` uses `.kiln-local/staging-8766.json`. Use `-StagingStatePath` to select a dedicated state file for an isolated exercise.
