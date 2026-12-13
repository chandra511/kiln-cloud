# Workshop advisor

Open **Advisor** from the sidebar. The summary shows resource counts, running compute capacity, available Bricks, and the current projection per simulated hour. **Suggested checks** uses the workshop state to surface things like retained disks, alert rules, function logging, or a relevant lab.

## Connect a local model

1. Start the Kiln server with the command in the [README](../README.md).
2. Open the Ollama application. You can check installed models with `ollama list` and start the local service with `ollama serve` if it is stopped. [Ollama CLI](https://docs.ollama.com/cli)
3. In **Advisor**, select **Check Ollama**. Choose a discovered local model from **Response source**, enter a question, and select **Ask Ollama**. A cold model may take time to load.

Kiln uses the loopback Ollama endpoint `127.0.0.1:11434` by default. Pass `-OllamaPort` to `serve.ps1` to use another local port. The bridge discovers installed models and generates a response using Ollama’s local API. [Model discovery](https://docs.ollama.com/api/tags) · [Chat API](https://docs.ollama.com/api/chat)

**Workshop insights** remains available without a model. Select it to get a deterministic answer based on the same evidence. Each response shows its source and snapshot time.

## Integration hook

The console server exposes `GET /api/advisor/models` for model discovery and `POST /api/advisor/chat` for a question. The question request contains `model`, `question`, and `context`. A successful reply contains `answer` and `model`. Kiln keeps one inference request active at a time and continues serving the console while it runs. The bridge verifies local model availability and reads the final answer from a structured reply. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)

## What the advisor can see

- **Inventory and compute.** It uses service and region counts, machine states and plans, allocated vCPUs, memory and disks, and a sample of resources with their creation times.
- **Bricks.** It uses the wallet balance, billed operations, the hourly allocation by service, and retained transactions. The hourly rate describes current resources. Actual simulated debits appear in the wallet.
- **Provisioning, alerts, and logs.** It uses counts and samples from the retained activity log, alert state, and function log summaries. Seeded data and manual metric samples represent practice activity.
- **Browser session.** It uses when this tab opened, foreground time, workspace opens in this browser profile, and current lab progress. Foreground time counts when the tab is visible. The recent-operation count covers the retained workshop events since this tab opened.

Open **Evidence shared with Ollama** to inspect the exact snapshot. Kiln sends it only when you ask the selected local model a question. The snapshot uses bounded metadata and summaries. Questions and responses stay in memory until you reload or reset the workshop. The advisor reads state and offers links to the relevant view. Resource changes still go through the normal console controls.

## Try a question

Ask which machines are running, what drives the hourly Bricks projection, or what changed in recent provisioning and logs. Follow a suggested check to the source view. If you stop a machine or make a new allocation, ask again to use a fresh snapshot.
