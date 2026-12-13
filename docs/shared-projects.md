# Shared Projects

Shared Projects is the first server-owned resource workflow in Kiln Cloud. A vault created in the console has the same ID, object contents, labels, audit records, and Bricks charges when read in Kiln Shell or the CLI. Sandbox and Staging have separate permissions and balances. [Open Shared Projects](http://127.0.0.1:8765/#projects)

## Choose a training role

Start the local server and select **Shared Projects** in the workspace navigation. Choose a **Training role** and select **Enter project**. Use the **Project** and **Region** selectors to set the scope for your actions. The session shows its expiry time and supports **Sign out**.

| Training role | Sandbox | Staging |
| --- | --- | --- |
| Developer | Read and write | No assignment |
| Approver | No assignment | Read |
| Operator | Read and write | Read and write |

The server checks scope and authorization on every resource action. These are selectable local training personas. Each project begins with 1,000 Bricks and provides scoped resources, usage, and recent audit records.

## Practice a project-scoped Object Vault

1. Enter as **Developer** in **Sandbox**, with **Cedar Reach** as the region. Expand **Create vault** and create a lowercase name such as `release-samples`. Keep the vault ID shown in the detail view.
2. Open **Edit labels** and save `owner=workshop`. Open **Write object**, enter `samples/ready.txt` as the key, and enter a short sample as text. The text limit is 1,024 UTF-8 bytes. Read the object from the vault detail view.
3. Check the **Bricks ledger** for the 1-Brick write linked to its request ID. A read leaves the balance at 999 on a fresh Sandbox project. Updating labels or deleting an object carries no charge in this exercise.
4. Switch to **Approver**. Use **Access check** to attempt to view Sandbox. Copy the request ID from the denial. The normal project selector lists your permitted scopes.
5. Switch to **Operator**, open Sandbox, and find the denied request in the project audit. Open Staging and check that it has its own vault inventory and balance.
6. To clean up, remove the object, then delete the empty vault. Cleanup preserves the charge and audit evidence.

The project API validates updates against the relevant resource version. If a label edit becomes stale, reload the current data and decide whether to apply your edit again. A vault with objects needs its contents removed before deletion.

## Run the same exercise in Kiln Shell

Open **Kiln Shell** and enter `project help` for the available commands. Replace `VAULT_ID` with the ID returned by `project vaults` or copied from the console.

```text
project use developer
project select sandbox
project region cedar-reach
project vaults
project vault VAULT_ID
project get VAULT_ID samples/ready.txt
project bricks
project use approver
project select sandbox
project status
project use operator
project select sandbox
project audit
```

The Approver's Sandbox status request produces a denial. In the Operator's audit, find its request ID and outcome. Use `project signout` to invalidate the Shell's project session. [Kiln Shell guide](kiln-shell.md)

## Retry a write safely

Issue a write with an explicit request key. A retry with the same actor, project, region, request key, and input returns the original result. Reusing the key with a different payload produces a conflict. Keep the key and the request ID so you can reconcile the charge.

```text
project put VAULT_ID samples/retry.txt "Retry me" practice-upload-retry-01
project put VAULT_ID samples/retry.txt "Retry me" practice-upload-retry-01
project bricks
```

Both write responses reference the same original request. The two submissions together use 1 Brick. You can also restart the local server, enter a new Developer session, and repeat the exact command. The project records and the original result persist on the server.

### Run from the local CLI

The Node.js CLI uses the same project API. Each scoped command starts and ends its own training session. Success and error records are JSON. Replace `VAULT_ID` with a real ID before running the examples.

```powershell
node projects-cli.cjs --actor developer --project sandbox --region cedar-reach vaults
node projects-cli.cjs --actor operator --project sandbox --region cedar-reach get VAULT_ID samples/retry.txt
node projects-cli.cjs --actor developer --project sandbox --region cedar-reach --request-key practice-upload-retry-01 put VAULT_ID samples/retry.txt "Retry me"
node projects-cli.cjs --actor operator --project sandbox --region cedar-reach bricks
```

Use `--help` for the full action list. Use `--url http://127.0.0.1:8766` to point at a local server on a different port. An optional `--expect-version` makes object writes conditional. Read the object with `get` to find its current version. For `put`, version `0` requires a new key.

## Copy existing Workshop vault metadata

In Shared Projects, enter a role with write access and choose the region containing your Workshop vaults. Open **Import Workshop vault metadata**, select the vaults, and preview the result. Review which vaults will be created, which already point to an imported vault, and any naming conflicts. Apply the reviewed snapshot to create project vaults with traceable Workshop source IDs.

The source entries remain in the Workshop. Object keys and recorded sizes are copied as metadata entries, because the Workshop stores object metadata. Open an imported object to inspect that metadata or write text to the key using the normal metered action. Import itself carries no Bricks charge.

## Local operation and scope

With a write role, expand **Connected devices** to enroll phones, laptops, or desktops in the current project. Generate a pairing code, open the worker on the device, and choose how many CPU slots to share. Queue a practice job to see its worker, verified result, and elapsed time. Jobs use 0 Bricks in this exercise. [Device setup and private HTTPS gateway](connected-compute.md)

The standard server writes Project records to `.kiln-local/projects.json`. A custom port uses `.kiln-local/projects-PORT.json` by default. Use `-ProjectsStatePath` on `serve.ps1` to isolate a practice run. The device coordinator stores project-scoped workers and jobs in its compute state file. The Staging release lab records its scenario in a separate release store. [Cloud capability gap assessment](cloud-gap-assessment.md)

Run the HTTP integration test from the workspace. It starts an isolated loopback server, exercises the role and billing contract, restarts the server, and removes its temporary test state.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\tests\projects.integration.ps1
```
