# Kiln Cloud platform handbook

Kiln Cloud is a fictional cloud that runs in a browser. The Workshop is its single resource ownership boundary. It has a directory for service identities, an inventory of resources with different placement scopes, and a Bricks wallet shared across all regions. The [cross-cloud research](cloud-research.md) records the cloud and open-source precedents for those design choices.

## Placement and resource identity

| Display name | Region ID | Zones |
| --- | --- | --- |
| Cedar Reach | `cedar-reach` | `cedar-reach-1` through `cedar-reach-6` |
| Ember Basin | `ember-basin` | `ember-basin-1` through `ember-basin-3` |
| Mist Harbor | `mist-harbor` | `mist-harbor-1` through `mist-harbor-4` |
| Opal Ridge | `opal-ridge` | `opal-ridge-1` through `opal-ridge-3` |
| Lumen Delta | `lumen-delta` | `lumen-delta-1` through `lumen-delta-3` |
| Saffron Coast | `saffron-coast` | `saffron-coast-1` through `saffron-coast-3` |
| Silver Steppe | `silver-steppe` | `silver-steppe-1` through `silver-steppe-3` |
| Aurora Fjord | `aurora-fjord` | `aurora-fjord-1` through `aurora-fjord-3` |

**Region directory** shows each location, its zones, and the number of resources placed there. The active region controls regional service lists and the default placement for new resources. The inventory starts with the active region plus workspace-wide services. Choose **All regions** to see resources across the workshop. Opening a regional resource from search sets its home region in the selector.

An identifier such as `machine_00000a` locates a specific resource in the workshop. A resource reference makes the ownership and placement explicit, for example `kiln://workspace-demo/cedar-reach/machines/machine_00000a`. Directory identities use `directory` in the placement segment. These are browser-local references displayed in the details pane.

| Service | Ownership and placement | What the workshop models |
| --- | --- | --- |
| Private Networks | Workshop-owned and listed by region. Each subnet is placed in one zone. | Private IPv4 ranges, contained non-overlapping subnets, and dependency checks on removal. |
| Machines | Listed by home region. A machine takes its zone from its chosen subnet. | System image and plan selection, running or stopped compute, and an attached disk allocation. |
| Object Vaults | Listed across the workshop. Each vault has a home region. | Private object metadata, replacement by key, and one same-region function connection. |
| Service Identities | Workspace directory. | Trusted service and a selectable permission preset. |
| Functions | Listed by home region. | Execution identities, test invocations, event routing, and sample runtime logs. |
| Monitor | Listed by home region. An alert rule targets a machine there. | A CPU threshold, manually submitted samples, and alert state transitions. |
| Key Tables | Listed by home region. | A key attribute with a string or numeric type, a text value per record, and elastic or reserved capacity. |

The catalog also describes concept services for delivery, automation, governance, applied AI, and other cloud families. Each concept page gives examples and related services. Interactive services have resource lists and operation forms.

## Follow the dependencies

```mermaid
flowchart LR
    Region --> Network[Private Network]
    Network --> Subnet[Zonal subnet]
    Subnet --> Machine
    Machine --> Rule[CPU alert rule]
    Vault[Object Vault] -->|Object created| Function
    Identity[Service Identity] -->|Runtime permissions| Function
    Function --> Logs[Runtime logs]
    Vault -->|Object write| Wallet[Bricks ledger]
    Function -->|Invocation| Wallet
    Table[Key Table] -->|Record operation| Wallet
```

**Network placement.** The workshop validates network and subnet CIDRs and their relationship. A machine can attach to a subnet in its active region. The machine inherits the subnet’s zone. A referenced subnet must remain present while machines use it. Rule creation offers a machine from the active region, and a stopped machine leaves its CPU rule waiting for data.

**Event routing.** A vault can route object creation to a function in its home region. A connected upload first validates the object and available credits, then writes metadata, records the invocation, and applies both debits in one local operation. The destination function must have an identity that trusts Functions. The identity’s **Write runtime logs** permission controls whether the invocation writes a sample log. Function and object activity have separate records.

**Key access.** A record is located by one key. Writing again at that key replaces its value. Numeric keys use the simulator’s supported whole-number range. Choosing reserved capacity adds a standing hourly allocation. Both elastic and reserved tables also use the same per-operation rates in the workshop.

## Understand the Bricks wallet

Bricks are whole-number practice credits. The workshop opens with a grant of 1,000 Bricks. **Add practice credits** issues a local grant between 1 and 10,000 Bricks. The wallet separates credited and spent totals, current balance, transaction history, and an hourly projection. Grants have no payment or exchange workflow.

| Meter | Trigger | Bricks |
| --- | --- | --- |
| Running machine compute | Simulated hour, depending on plan | Sprout 4, Grove 8, Canopy 16 |
| Allocated machine disk | Simulated hour, including stopped machines | 1 per machine |
| Stored vault objects | Simulated hour | 1 per started GiB per vault |
| Monitor alert rule | Simulated hour | 1 per rule |
| Reserved Key Table | Simulated hour | 3 per reserved table |
| Object upload | Successful metadata write | 1 |
| Function invocation | Manual test or connected object event | 2 |
| Key Table put, get, or delete | Each metered record operation | 1 |

**Advance usage** applies the current allocation to a chosen interval of 1–168 simulated hours. The dialog shows the projected debit and available balance. Changes to the current resource inventory affect the next advance. Waiting in real time adds no simulated hours. Metered operations post a debit when they run, and a connected upload can require enough credits for the write and the resulting invocation. If a transaction needs more than the available balance, the operation leaves resources, simulated time, and the wallet unchanged.

For example, a running Sprout machine with its allocated disk uses `4 + 1 = 5` Bricks per simulated hour. Advancing that workload by two hours spends 10 Bricks. Stopping the machine leaves its disk allocation at 1 Brick per hour. Add vault usage, alerts, or reserved tables through the projection to see the rest of the workspace’s hourly allocation. The [practice guide](practice-console.md) has an exact exercise using the seeded workload.

## Control surface and local execution

The browser holds the inventory, activity, usage ledger, and lab progress. A create or action form is validated against a copy of the current workspace, including dependency checks and any required debit. The simulator saves the new state after the action succeeds. The static loopback server provides the files and Markdown reader. All workload behavior is simulated, including machine execution, object contents, function events, metric samples, and alert states.

The current and previous workspace formats use different browser storage keys. On first use in the same browser origin, the simulator can map a valid earlier workspace to Kiln names, placements, and resource references. It retains the older snapshot for recovery. New workshops and migrated workspaces start with a fresh local credit grant. The **Workshop** menu can reset the active workspace and lab progress. The activity log provides recent resource operations, and the wallet provides recent grant and usage entries.
