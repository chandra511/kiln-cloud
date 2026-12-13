# Connected compute

Connected compute runs real CPU jobs on devices you choose to pair. To run long-lived Linux servers on a paired computer instead, see [Server instances on devices](device-instances.md). The coordinator schedules work using the slots those devices offer, splits large prime ranges into chunks across devices, and verifies each result by a known answer or by a second device. Devices can join the Workshop device pool or the pool for a Shared Project. A completed practice CPU job uses 0 Bricks.

```mermaid
flowchart LR
    A[Kiln console on the host] -->|Pairing and jobs| B[Coordinator]
    C[Phone, laptop, or desktop browser] --> H[Worker HTTPS gateway]
    D[Desktop terminal worker] --> H
    H -->|Pair, claim, and report| B
    C -. same-host worker .-> B
    C --> E[Local browser CPU worker]
    D --> F[Local Node.js CPU thread]
    B --> G[Local device and job state]
```

## Phase 1. Pair a device and check capacity

1. Start the server from the project directory. Open [Shared Projects](http://127.0.0.1:8765/#projects), enter Sandbox as Developer, and expand **Connected devices**. Use [Connected compute](http://127.0.0.1:8765/#compute) for the Workshop device pool.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\serve.ps1
   ```

2. Under **Pair a device**, select **New pairing code**. Each code is single-use and expires in five minutes. The code enrolls the device into the pool that issued it. A Shared Project uses the same pool across its region selections.
3. Open the worker page on the device. For the first test on the server computer, use [the loopback worker page](http://127.0.0.1:8765/compute-worker.html). To use another device, start the worker gateway in Phase 4 and open its HTTPS address on that device.
4. Enter the code and a recognizable device name. Choose how many CPU work slots to contribute and start the worker. Each slot runs one job at a time, up to four per device within the capacity reported by the device. The hardware counts are estimates reported by the browser or operating system.
5. Check that the device is online in the pool on the host. The worker shows which pool it joined. For phones and browser workers, keep the page visible while jobs are running. A locked screen, suspended browser, or sleeping computer can interrupt a job. Use the worker's stop control when you want to stop contributing.

### Desktop and laptop terminal worker

The terminal worker uses Node.js 22+ and the two local files `compute-desktop.cjs` and `compute-task.js`. From their directory, run the following command and enter the pairing code at the hidden prompt. Use `--kind desktop` for a desktop device. [Node.js worker threads](https://nodejs.org/api/worker_threads.html)

```powershell
node compute-desktop.cjs --name "Studio laptop" --kind laptop --slots 1
```

For another computer, add `--url` with the HTTPS worker address from Phase 4. Ctrl+C stops the worker threads and reports the device as disconnected when the coordinator is reachable. Each new process pairs with a fresh code.

## Phase 2. Queue a test job and verify the result

1. In the device pool on the host, choose the prime-count preset for 500,000 and queue one job. A job can go to the next available device in that pool or to a selected device.
2. Watch the job move from queued to running and then completed. The device uses its CPU to count primes through the limit. The coordinator checks the result against the expected **41,538**. A second device or a second slot can handle another queued job at the same time.
3. To test recovery, cancel an active job in the console or stop the device while work is in progress. A disconnect releases unfinished work. A lost connection lets the lease expire before a retry (see [Leases and runtime limits](#leases-and-runtime-limits)). A device normally reports in every five seconds and goes offline after 35 seconds without contact.

The three test presets have known answers, so they check that a device works. Because the answers are published, they cannot prove that a device did the work. Use a prime range for real distributed work. Each job record keeps its device, result, and execution time. Devices offer CPU slots voluntarily and can be revoked from the console.

| Preset | Inclusive limit | Expected primes |
| --- | --- | --- |
| Small | 500,000 | 41,538 |
| Standard | 2,000,000 | 148,933 |
| Large | 8,000,000 | 539,777 |

## Phase 3. Split a prime range across devices

1. Pair at least two devices. Cross-checking never sends both copies of a chunk to the same device.
2. Under **Queue a CPU job**, choose **Prime range · split across devices**. The default counts primes from 1 through 10,000,000,000 in 16 chunks. The correct total is 455,052,511, which makes the default a convenient first run.
3. Keep **Cross-check each chunk on two different devices** selected and queue the batch. **Batches** shows chunk progress, the running total, elapsed time, and the CPU time the devices spent.

| Limit | Value |
| --- | --- |
| Range | 0 through 1,000,000,000,000 |
| Chunks per batch | 1 to 32 |
| Numbers per chunk | Up to 1,000,000,000 |
| Runtime per job | 15 minutes |

A chunk of one billion numbers takes about one second on a desktop near the bottom of the range and about six seconds near 10¹². Phones are typically several times slower.

### How cross-checking works

The coordinator does not know the answer for a custom range, so it compares devices:

1. Each chunk is queued twice. Each copy goes to a different device.
2. When both copies report the same count, both are marked **Completed**. Their count is added to the batch total.
3. When the copies disagree, the coordinator queues another copy for a third device. The first two devices that match settle the chunk. A result that disagrees is marked **Failed**, and its device's **rejected results** count goes up in the device list. A chunk without two matching results after four copies fails.

A known-answer preset that reports the wrong count also counts as a rejected result. Clear **Cross-check** to run each chunk once. Those results show as *Not cross-checked*. You can target a single device only when cross-checking is off.

Cancelling one copy cancels the rest of its chunk. Use **Cancel** in **Batches** to stop every unfinished chunk in a batch. Completed chunks keep their results.

### Leases and runtime limits

A claimed job gets a 75-second lease. Every heartbeat from the device, about every five seconds, renews the leases of the jobs it is still running. Long jobs keep running for as long as the device keeps reporting in. If a device goes silent for 75 seconds, its leases expire and the job is retried on another device, up to three attempts. A job that runs past 15 minutes is released even if its device is still reporting in.

A browser worker in a hidden tab claims no new jobs. It keeps sending heartbeats while its running jobs finish. A locked phone or a sleeping computer stops the heartbeats, and the leases then expire.

## Phase 4. Connect a phone or second computer over HTTPS

The console and its management APIs stay on loopback. A separate Node.js 22+ gateway on the coordinator offers the worker page and the device pairing, job claim, result, and disconnect endpoints over HTTPS. Phones can use the worker page in a browser.

1. Run `.\new-worker-cert.ps1` to create the certificate for this computer's private address. It prints the commands for the next steps. [Server instances on devices](device-instances.md#host-instances-on-another-computer) explains the files it creates. To use your own certificate instead, use a private IPv4 address assigned to the host and a valid PKCS#12 (`.pfx`) file containing its TLS private key. The certificate must cover the exact IP or DNS address that devices open. Each device needs to trust the issuing CA.
2. Keep the Kiln server running. In a separate terminal, start the gateway with your host's private address and certificate path. When the PFX is protected, supply its password to the gateway process through `KILN_WORKER_PFX_PASSWORD`.

   ```powershell
   node compute-gateway.cjs --bind 192.168.1.20 --port 8768 `
     --pfx C:\Certificates\kiln-worker.pfx --workshop-port 8765
   ```

   If your certificate uses a DNS name, add `--hostname <name-on-certificate>`. That name should resolve to the selected private interface from each worker device.
3. On the phone or computer, open the HTTPS worker address printed by the gateway. Pair with a fresh code and verify the 500,000 preset again. The desktop terminal worker accepts the same address through `--url`.

To show the HTTPS worker address in **Connected devices** and **Connected compute**, start the Kiln server with the optional `-WorkerUrl` setting. Run the gateway and the console in separate terminal sessions.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\serve.ps1 `
  -WorkerUrl 'https://192.168.1.20:8768/compute-worker.html'
```

Node.js can read a PEM file with the private CA through `NODE_EXTRA_CA_CERTS` at startup. Provide the CA certificate to the worker and keep the PFX private key on the coordinator. [Node.js certificate configuration](https://nodejs.org/api/cli.html#node_extra_ca_certsfile)

## What the coordinator stores

The coordinator sends the task kind, its limit or range, and the lease identifier. A worker reports the device label, platform, offered capacity, and a numeric result with its elapsed time. The service writes local device and job state under `.kiln-local/compute.json` on the default port. Alternate ports get separate state files. `-ComputeStatePath` selects a specific file for testing. Worker credentials are hashed in that file, and workers hold their session token in memory. Revoke a lost device from its pool to end its access.

Project-scoped device management uses the project training role. The Approver can review the Staging pool. Roles with write access can pair devices, queue and cancel jobs, and revoke credentials. To place a previously paired worker in a different pool, stop sharing and pair again using a code from the new pool. The pool measures CPU work slots and records verified job results. The connected compute tests are `tests/project-compute.integration.cjs` and `tests/compute-crosscheck.integration.cjs`. The second test uses a scripted device that reports a wrong count and checks that two honest desktop workers outvote it. Simulated Machines account for their own virtual allocations. [Shared Projects roles](shared-projects.md)
