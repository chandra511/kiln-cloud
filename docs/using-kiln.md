# Using Kiln Cloud

Use **Guided labs** for a first visit. Start with **Launch a machine on a private network**, open the resource links in each step, and mark the steps you finish. If you already know what you need, go directly to a service using search, or open **Inventory** to work across services. In documentation, use **On this page** to jump to a section.

## Find a service or resource

- **Search** finds services, resources, regions, labs, and guides. Press **Ctrl+K** or **Command+K** to open search. Use the arrow keys to move through results, **Enter** to open a result, and **Escape** to close the results. Opening a regional resource sets its home region in the selector.
- **Service catalog** groups tools by category. Select **Interactive only** to find services with resource lists and forms. A concept page explains where a service fits and links to related tools. Favorite a service with its star button to keep it in the sidebar.
- **Inventory** starts with the active region plus workspace-scoped resources. Choose **All regions** if you are unsure where a resource lives. Filter by name, ID, or category. Select a sortable column heading to change the order. Open a resource by its name to see placement, status, actions, and related activity.
- **Region directory** lists each fictional region and its zones. Use **Switch here** to change where you work, or **View inventory** to inspect resources in that region. Object Vaults keep their home region and remain visible in the vault list. Service Identities live in the workspace directory.

## Keep your place

Inventory and service resource views keep their filters and sorting as you move through the console in the same session. Use **Clear filters** to widen the results. In **Inventory**, **Export CSV** saves the currently visible rows for review.

## Follow changes and resolve errors

Open **Activity log** to check what happened after a change. Search by resource name, service, or operation. Resource details also list activity for that resource. Check the result and timestamp if you are following a sequence of changes across services.

Read the placement and dependencies before deleting a resource. For example, remove a machine before deleting the subnet it uses. Forms start at the first field, and destructive confirmations start at **Cancel**. If an operation fails, the form retains your entries and moves focus to the error. Correct the input or check the named dependency, then try again. [Step-by-step practice guide](practice-console.md)

## Check Bricks and recover from a rejected charge

Open **Bricks wallet** from the sidebar or the balance at the top of the console. **Hourly projection** shows what current allocations will cost when you choose **Advance usage**. The **Transaction ledger** records grants, each debit, and the resulting balance. Look for a debit there after a metered action.

If available Bricks are too low, the action leaves resources and your balance unchanged. Add practice credits and retry, or choose fewer simulated hours for an advance. [How metering works](platform.md)

## Start over safely

Kiln saves the workshop in this browser profile at this server address. **Workshop → Reset workshop** replaces local resources, credits, activity, favorites, and lab progress with the starting state. Review the confirmation when you intend to start over. To try a clean workshop while keeping this one available, use a separate browser profile or run the local server on a different port. [Launch instructions](../README.md)
