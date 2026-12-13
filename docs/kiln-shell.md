# Kiln Shell

Kiln Shell is the browser command line for Shared Projects and the staging release lab. Open it from the toolbar or workspace navigation once the local Kiln server is running. Start with `project help` for scoped Object Vaults or `help` for release commands. The project and release commands use separate training sessions. [Open Kiln Shell](http://127.0.0.1:8765/#shell)

## Enter commands

- Type `help` to list commands and `help preview` for command syntax. Use **Enter** or **Run** to submit.
- Use **Up** or **Down** in the command field to recall a command. **Tab** can complete a partial command, role, or a known record ID. You can also choose a displayed completion.
- Use `actors` to list training roles, `use operator` to switch, and `whoami` to check the current role.
- Use `clear` to clear the transcript. The role session and transcript live in the current page's memory. A full reload starts a new shell session.

## Deploy and recover a release

Run one command at a time. Replace `PLAN_ID` with the ID shown by `preview` and `INCIDENT_ID` with the ID shown by `incidents`.

```text
use developer
status
resources
preview regression
use approver
plans PLAN_ID
approve PLAN_ID
apply PLAN_ID
use operator
run
alert
logs
incidents
incident acknowledge INCIDENT_ID
rollback
run
incidents INCIDENT_ID
incident close INCIDENT_ID "Restored vault-read permission and verified a healthy event."
audit
bricks
```

The first event fails at the Object Vault permission check. Kiln Shell reports exit code 3 for the failed check, and the staging server records the attempted run and its 3-Brick charge. Rollback creates a new release revision. The next healthy event clears the alert and supplies the recovery evidence needed to close the incident. From the starting grant, the two events leave **994 Bricks**. [Staging release lab walkthrough](staging-release.md)

## Read outcomes

| Exit code | Meaning |
| --- | --- |
| `0` | Command completed. |
| `1` | The API rejected the action or the server was unavailable. Look for an HTTP status or recovery message. |
| `2` | The command or arguments need correction. Use `help` for syntax. |
| `3` | Staging recorded an event, and its runtime checks failed. Use `logs` to diagnose it. |

To practice authorization, attempt `apply PLAN_ID` while using the Developer role. The staging server returns HTTP 403 and adds the denied action to the shared audit trail.

The browser accepts registered Kiln commands and dispatches each one to a fixed local action. Use the console's **Restart scenario** action to reset a practice cycle. [Training roles and reset behavior](staging-release.md)

## Operate Object Vaults in Shared Projects

Enter `project use developer`, `project select sandbox`, and `project region cedar-reach`. Use `project vaults` to list vault IDs, `project create NAME` to create a vault, and `project vault VAULT_ID` to inspect the objects. `project audit` and `project bricks` show the scoped evidence. For a retry exercise, supply the same request key and arguments to both writes. [Shared Projects walkthrough](shared-projects.md)
