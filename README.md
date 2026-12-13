# Kiln Cloud

Kiln Cloud is a fictional cloud platform for practicing infrastructure and service integration. The local Workshop includes 57 service catalog entries, seven interactive services, eight fictional regions, nine guided labs, and a Bricks wallet.

## Run locally

From this project directory, start the loopback server in PowerShell and open [Kiln Cloud](http://127.0.0.1:8765/).

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\serve.ps1
```

Press `Ctrl+C` in the server terminal to stop it. Use `-Port 8766` after the script path to change ports. Opening `index.html` directly also runs the console. The loopback server enables the in-app Markdown reader.

The console uses plain HTML, CSS, and JavaScript. Workshop inventory belongs to the browser profile and origin. Staging and connected compute keep shared state on the local PowerShell server. A different port starts a separate Workshop with its own state files by default. The simulation requires no package installation, cloud credentials, or payment processing.

## Practice the workflows

| Service | Interactive operations |
| --- | --- |
| Machines | Choose a plan and system image, place a machine in a subnet, stop it, and restart it. |
| Private Networks | Allocate a private IPv4 range and create zonal subnets with overlap and dependency checks. |
| Object Vaults | Manage object metadata and connect object creation to a same-region function. |
| Functions | Assign an execution identity and inspect simulated invocations and logs. |
| Service Identities | Set a trusted service and change its permission preset. |
| Monitor | Attach a CPU alert rule to a machine and evaluate sample readings. |
| Key Tables | Choose a key and capacity profile, then put, get, or delete records. |

The **Bricks wallet** starts with 1,000 fictional credits. Grants and usage appear in the transaction ledger. Resource allocations accrue only when you advance the usage clock. Metered object operations, invocations, and record operations debit the wallet when performed. The wallet shows projected cost and available balance before clock changes. The **Workshop** menu restores the starting state.

The **Advisor** shows evidence-based workshop insights locally. To ask an AI model, run Ollama on this machine, open the console through its loopback server, and choose a model from the Advisor's **Response source**. The [advisor guide](docs/advisor.md) describes the evidence and Ollama connection.

**Connected compute** pairs device workers, measures available job slots, and splits prime-range batches across participating phones, laptops, or desktops. Two different devices cross-check each chunk, and the coordinator rejects results that disagree. Enroll a device from **Connected devices** in Shared Projects to place it in that project's pool. Start with the local worker, then enable the worker-only HTTPS listener for another device. The [connected compute guide](docs/connected-compute.md) covers browser and desktop workers and private-network setup.

**Server instances** turn a paired computer into a host for real Linux servers. Start the desktop agent with `--host-instances` on a device with Docker. Then launch Ubuntu, Debian, nginx, Node.js, Python, or Redis instances with vCPU and memory limits. Each instance opens at its own Kiln address through the instance relay, even behind a home router. You can run commands in it, read its logs, and stop, start, or terminate it from the console. A laptop on your private network can host instances too: `new-worker-cert.ps1` sets up the HTTPS certificate it needs, and `-RelayLanAddress auto` lets other devices on the network open instance pages. The [server instances guide](docs/device-instances.md) covers setup and the security model.

The **Staging release lab** uses a shared project and three training roles. Preview a versioned event-processing stack, approve and deploy it, then acknowledge the resulting incident, roll back, and close it with recovery evidence. The console, Kiln Shell, and CLI share the staging API, incident records, audit trail, and practice Bricks ledger. [Staging release guide](docs/staging-release.md)

**Shared Projects** gives Object Vaults a server-owned inventory, training access, audit, and Bricks. Sandbox and Staging use distinct project scopes. You can operate the same vault from the console, Kiln Shell, or the local CLI. [Shared Projects guide](docs/shared-projects.md)

**Kiln Shell** is a browser command line for Shared Projects and the staging release lab. Open it from the toolbar or workspace navigation and try `project help` or `help`. [Kiln Shell guide](docs/kiln-shell.md)

## Read the guides

| Guide | Coverage |
| --- | --- |
| [Using Kiln Cloud](docs/using-kiln.md) | Keyboard search, inventory sorting and export, form recovery, and workspace navigation. |
| [Workshop advisor](docs/advisor.md) | Resource and Bricks analysis, activity and session evidence, and local Ollama setup. |
| [Connected compute](docs/connected-compute.md) | Device pairing, CPU capacity, distributed range batches, cross-checked results, lease renewal, and worker-only HTTPS. |
| [Server instances on devices](docs/device-instances.md) | Docker-backed Linux servers on paired computers, the instance relay, Run Command, and the hosting security model. |
| [Staging release lab](docs/staging-release.md) | Shared project state, training roles, approvals, incident response, rollback, and cost reconciliation. |
| [Kiln Shell](docs/kiln-shell.md) | Browser commands, training sessions, release operations, and incident evidence. |
| [Shared Projects](docs/shared-projects.md) | Project access, scoped Object Vaults, Workshop import, audit, and durable Bricks charges. |
| [Cloud capability gap assessment](docs/cloud-gap-assessment.md) | AWS comparison, pending actions across the Kiln catalog, and a dependency-ordered implementation backlog. |
| [Platform handbook](docs/platform.md) | Placement, naming, resource references, dependencies, and the Bricks model. |
| [Comparative cloud research](docs/cloud-research.md) | Google Cloud, Azure, OCI, DigitalOcean, and OpenStack, with documented design influences from six public Git repositories. |
| [Practice console guide](docs/practice-console.md) | Seven service walkthroughs, dependency cleanup, Bricks exercises, and a rejected charge example. |

Earlier source research is available in the [infrastructure](docs/foundations.md), [engineering](docs/engineering.md), and [reference architectures](docs/services-and-architectures.md) guides. Current console conventions are documented in the Kiln guides above.
