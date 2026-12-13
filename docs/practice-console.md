# Kiln Cloud practice console

Follow one workload across placement, identity, events, monitoring, data, and credits. Each exercise names the form fields and the result to inspect. The simulation stores resource state in your browser and uses Bricks as its practice credits.

## Open the workshop

In PowerShell from the project directory, start the loopback server and open the console at `http://127.0.0.1:8765/`.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\serve.ps1
```

Use the region selector to choose **Cedar Reach**. Open a service from **Service catalog**, search, or a link in **Guided labs**. Keep what you create until its downstream exercise is complete. Use a different suffix on the example names if you have run the workshop before. [Project startup and storage details](../README.md)

### Placement and visibility

| View | What you see |
| --- | --- |
| **Region directory** | The eight fictional regions, their zone identifiers, and the active region. |
| **Machines**, **Private Networks**, **Functions**, **Monitor**, **Key Tables** | Resources in the active region. A machine's zone follows its subnet. |
| **Object Vaults** | The workspace-wide list. Each vault keeps its own home region. |
| **Service Identities** | The workspace directory. Identities retain the same reference when you switch regions. |
| **Inventory** | Filter by the active region plus workspace-scoped resources or select **All regions**. Inspect **Placement** and **Resource reference** on a detail page. |

The region directory includes Cedar Reach, Ember Basin, Mist Harbor, Opal Ridge, Lumen Delta, Saffron Coast, Silver Steppe, and Aurora Fjord. Cedar Reach has zones such as `cedar-reach-1` and `cedar-reach-2`. Each region has a starter network and subnet in a fresh workshop. [Kiln placement and service model](platform.md)

## 1. Create a network and two subnets

1. In **Private Networks**, choose **Create network**. Set **Network name** to `guide-network` and **Private IPv4 range** to `10.60.0.0/16`.
2. Open the network and choose **Create subnet**. Enter `guide-front` for **Subnet name**, `10.60.1.0/24` for **Subnet IPv4 range**, and `cedar-reach-1` for **Zone**.
3. Create `guide-back` with `10.60.2.0/24` in `cedar-reach-2`. Both subnets belong to the regional parent network and have independent zone assignments.
4. Try adding `10.60.1.128/25`. The form reports an overlap with `guide-front`. Try `10.61.0.0/24` and observe the different error for a range outside the parent network. Review the two accepted subnets after closing the form.

## 2. Launch a machine on the front subnet

1. In **Machines**, choose **Launch machine**. Enter `guide-web` for **Machine name**. Select **Sprout** for **Machine plan**, **Debian 12** for **System image**, and the entry for `guide-front` in `guide-network` for **Subnet**.
2. Open the machine and inspect its **Running** state, zone, 8 GiB boot disk, and generated resource reference. The machine's zone follows the subnet without a separate zone input.
3. Switch to **Lumen Delta** and open **Machines**. Find `delta-example` if you are using the sample inventory. Switch **Inventory** to **All regions** and locate `guide-web` with Cedar Reach as its placement. Return to Cedar Reach.
4. Keep `guide-web` running for the monitor exercise. Use **Stop machine** and **Start machine** there to see what the subscriber observes.

All three plans are available in the simulator. Sprout has 1 vCPU and 1 GiB, Grove has 2 vCPUs and 4 GiB, and Canopy has 4 vCPUs and 8 GiB. Each can use Debian 12 or Ubuntu 24.04 LTS.

## 3. Evaluate a CPU alert

1. In **Monitor**, choose **Create alert rule**. Enter `guide-load` as **Alert rule name**, choose `guide-web` for **Machine**, and set **CPU threshold (%)** to `70`.
2. The initial state is **Waiting**. Use **Evaluate sample metric** and enter `55` for **Average CPU (%)**. The state becomes **Within range**. A value of `70` also stays within range.
3. Enter `85`. The rule becomes **Triggered** because the comparison is strictly greater than the threshold. Enter `55` again to return it to **Within range**.
4. Stop `guide-web`. The rule returns to **Waiting** and clears its last sample. An evaluation attempt now asks you to start the machine. Start it again and supply a new reading.

This exercise models one manually supplied value per evaluation. The recorded alert rule state and activity show the effect of each sample.

## 4. Create a service identity

1. In **Service Identities**, choose **Create identity**. Set **Identity name** to `guide-runtime`, **Trusted service** to **Functions**, and **Permission preset** to **Write runtime logs**.
2. Inspect the identity's workspace placement and generated reference. Switch to Lumen Delta and verify that the identity still appears. Return to Cedar Reach for the function.
3. Notice that **Trusted service** also offers **Machines**. The function form lists only identities trusted by Functions. The permission preset controls whether an invocation records a runtime log in this exercise.

## 5. Invoke a function and compare permissions

1. In **Functions**, choose **Create function**. Enter `guide-handler` for **Function name**, select **JavaScript 22** for **Runtime**, choose `guide-runtime` for **Execution identity**, and keep **Memory (MB)** at `128`.
2. Open the function and choose **Test invocation**. Confirm the 2-Brick action. Inspect the incremented invocation count, the successful sample, and the corresponding log.
3. Return to `guide-runtime`. Choose **Set permission preset** and select **No permissions**. Invoke `guide-handler` again. The invocation count and usage ledger advance, and the activity describes the missing runtime log permission.
4. Restore **Write runtime logs** for the vault exercise. You can test removing `guide-runtime` while the function uses it. The dependency check keeps the identity in the directory.

The runtime selection is a resource setting in the simulation. Test invocations use a fixed event and produce a sample result. The console keeps up to 20 runtime log entries per function.

## 6. Connect an object vault to the function

1. In **Object Vaults**, choose **Create vault**. Enter `guide-incoming` for **Vault name** and **Cedar Reach** for **Home region**. The details show managed encryption and blocked public access as properties of the mock.
2. Open the vault and choose **Connect function**. Pick `guide-handler` as **Destination function**. The event type is `object.written`. The destination menu offers functions in the vault's home region.
3. Choose **Upload object**. Enter `incoming/sample.txt` as **Object key** and `2048` for **Size (bytes)**. The upload stores metadata and invokes the destination in the same operation.
4. Inspect `guide-handler` for the new invocation and a sample log naming the vault object. Open **Activity log** for the two operations and **Bricks wallet** for a 1-Brick object write and a 2-Brick invocation.
5. Upload `incoming/sample.txt` again at `4096` bytes. The size changes in the existing key's record and the function receives another event. Switch to Lumen Delta and re-open **Object Vaults**. The listing still includes `guide-incoming` with Cedar Reach as its home.

An object key is the full text identifier including its prefix. The browser stores its size, key, and modification time. The upload form models an object write without accepting file content.

## 7. Store, replace, and retrieve a record

1. In Cedar Reach, open **Key Tables** and choose **Create key table**. Set **Table name** to `GuideSessions`, **Key attribute** to `sessionId`, **Key type** to **String**, and **Capacity profile** to **Elastic**.
2. Choose **Put record**. Enter `session-001` in the **sessionId** field and `Ready` for **Record value**.
3. Choose **Get record** and enter the same key. Check the returned value. Use **Put record** again with `Processed`, then retrieve it again. The table has one record for that key.
4. Choose **Delete record** and select `session-001`. Try **Get record** again. The console reports the record is absent and still records the read. The wallet bills 1 Brick per read, write, or record delete.

The **Number** key type accepts whole numbers up to 15 digits and normalizes leading zeros. Both capacity profiles meter record operations at the same rates. **Reserved** additionally consumes 3 Bricks per simulated hour.

## 8. Work through the Bricks wallet

### Read the rates and the ledger

Open **Bricks wallet**. **Available balance** is the sum of grants minus posted debits. **Current projection** is the workspace-wide hourly rate of the current inventory, and stays independent of the active region filter. The usage clock moves only when you choose **Advance usage**. Each accepted advance applies the current rate to the selected number of simulated hours.

| Hourly meter | Bricks per simulated hour |
| --- | --- |
| Running Sprout, Grove, or Canopy compute | 4, 8, or 16 respectively |
| Retained machine boot disk | 1 per machine, including stopped machines |
| Object Vault storage | 1 per started GiB of total objects in each vault. An empty vault has a zero storage rate. |
| Monitor alert rule | 1 per rule, including rules in **Waiting** |
| Reserved Key Table | 3 per table |

| Immediate operation | Bricks per operation |
| --- | --- |
| Object write | 1, plus any invocation caused by a connected function |
| Function invocation | 2, whether caused by a test or by a vault event |
| Key Table read, write, or record delete | 1 each |

A running Sprout consumes 5 Bricks per simulated hour including its disk. Stopping it drops the projection by 4. Deleting it also removes the remaining disk rate. Forecast changes appear immediately in the projection. Ledger debits post when the clock advances or a metered operation succeeds.

### Test an insufficient balance

Use a fresh workshop or a separate browser profile for the exact example below. A fresh sample inventory has an hourly projection of **9 Bricks** and starts with a grant of **1,000 Bricks**. If you have already created resources, multiply your displayed projection by the requested hours to calculate the expected debit.

1. Choose **Add practice credits**, enter `8` in **Bricks to add**, and submit. In the **Transaction ledger**, locate the +8 grant. The balance is `1008`. The form accepts whole grants from `1` to `10000` Bricks.
2. Choose **Advance usage** and enter `1` in **Simulated hours**. The clock reaches `1` and the balance reaches `999`. The ledger records the compute and disks, vault storage, and alert rules as separate service debits.
3. Try advancing `168` hours. At 9 Bricks per hour this needs `1512` Bricks. The console reports insufficient credit, and the clock and ledger retain their previous state. Close the form.
4. Advance `111` hours. Exactly `999` Bricks are consumed and the usage clock reaches `112`. Open the seeded `workshop-events` function in Cedar Reach and try **Test invocation**. It requires 2 Bricks and leaves the invocation count unchanged when the balance is zero.
5. Add a new grant and retry **Test invocation**. A grant of 10 Bricks followed by one accepted invocation leaves 8 Bricks. Confirm the grant and debit in **Transaction ledger**.

Use `1` through `168` hours per clock advance. Metered actions and time advances either complete with the required debit or preserve the prior state when the wallet has insufficient Bricks. Bricks are local, fictional units used only for this workshop. [Kiln metering model](platform.md) · [Comparison with real cloud credits](cloud-research.md)

## Clean up your resources

1. In **Object Vaults**, select `guide-incoming`, choose **Disconnect function**, then **Delete object** for `incoming/sample.txt` and **Delete vault**.
2. In **Functions**, choose **Delete function** for `guide-handler`. In **Service Identities**, choose **Delete identity** for `guide-runtime`.
3. In **Monitor**, delete `guide-load`. In **Machines**, choose **Delete machine** for `guide-web`. In **Private Networks**, delete the two subnets and then `guide-network`. Removing a machine first releases its subnet dependency.
4. In **Key Tables**, delete `GuideSessions`. Stored records disappear with the table.
5. Check **Inventory** for remaining resources and **Bricks wallet** for previously posted usage. Cleanup changes future usage and leaves prior debits visible.

**Reset workshop** in the workshop account menu restores the starter inventory, starter credit grant, and initial clock. It clears the current resources, activity, ledger, favorites, and lab progress. Use individual cleanup actions to preserve the workshop history. The activity view keeps up to 100 entries and the wallet shows up to 160 ledger entries. State is specific to the browser profile and server origin.
