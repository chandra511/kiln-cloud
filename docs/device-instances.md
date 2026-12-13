# Server instances on connected devices

A server instance is a Linux server that runs on a device you paired, much like a cloud virtual server. Kiln runs each instance as a Docker container with fixed vCPU and memory limits. You start, stop, reboot, and terminate it from the console. You run commands in it and open its web address through Kiln, even when the device sits behind a home router.

```mermaid
flowchart LR
    V[Your browser] -->|http://instance-id.localhost:relay port| R[Kiln instance relay]
    C[Kiln console] -->|Launch, stop, commands| K[Coordinator]
    A[Desktop agent on the device] -->|Heartbeat: desired state in, actual state out| K
    A -->|Long poll for visitor traffic| R
    A -->|docker run, stop, exec| D[Docker containers]
    A -->|Forward to 127.0.0.1 port| D
```

The coordinator keeps the state you asked for, such as running or stopped. On every heartbeat, the device agent compares it with Docker and creates, starts, stops, or removes containers to match. The agent reports what is actually running, including live CPU and memory use. The device never accepts inbound connections. It polls the relay, collects waiting visitor requests, forwards them to the container, and returns the reply.

## Before you start

- **Docker on the device.** Use Docker Desktop on Windows or macOS, or Docker Engine on Linux. Docker must run Linux containers.
- **Node.js 22** on the device and on the Kiln host. The Kiln server starts the relay with Node.js.
- A Kiln server started from this version. It prints the relay address when it starts:

  ```text
  Instance relay at http://localhost:8775/ (instances open at http://<instance-id>.localhost:8775/)
  ```

  The relay listens on the workshop port plus 10. Use `-RelayPort` to choose another port.

## Phase 1. Make a device an instance host

1. Open [Connected compute](http://127.0.0.1:8765/#compute) and choose **New pairing code**.
2. On the device, start the desktop agent with `--host-instances`:

   ```powershell
   node compute-desktop.cjs --name "My desktop" --slots 1 --host-instances
   ```

   By default the device offers half its logical processors and half its memory. Set the limits yourself with `--max-vcpus` and `--max-memory-gib`:

   ```powershell
   node compute-desktop.cjs --name "My desktop" --slots 1 --host-instances --max-vcpus 8 --max-memory-gib 16
   ```

3. Enter the pairing code. **Device capacity** now shows how many vCPUs and GiB the device has free for instances.

A hosting device remembers its registration in `~/.kiln/agents`, so it resumes without a new pairing code. When you stop the agent with Ctrl+C, it stops the device's instances. They start again when the agent reconnects. To remove the registration and delete its containers, run the agent with `--forget`.

## Phase 2. Launch an instance

In **Server instances**, choose a name, image, and plan, then select **Launch instance**.

| Plan | vCPUs | Memory |
|---|---|---|
| Sprout | 1 | 1 GiB |
| Grove | 2 | 4 GiB |
| Canopy | 4 | 8 GiB |

| Image | What runs | Default port |
|---|---|---|
| `ubuntu:24.04`, `debian:12` | A general Linux server that stays up for your commands | None |
| `nginx:alpine`, `httpd:alpine` | A web server | 80 |
| `node:22-alpine` | Node.js 22, ready for your app | 3000 |
| `python:3.13-slim` | Python 3.13 serving files on port 8000 | 8000 |
| `redis:7-alpine` | Redis, reachable from other instances | 6379 |

Kiln places the instance on the online host with the most free vCPUs that fits the plan, or on the device you choose. The first launch of an image downloads it, which can take a minute. The instance shows **Pending** until it runs.

A **startup script** runs once with `sh` after the instance first starts, like cloud user data. Use it to install packages or write files. For example:

```sh
apt-get update && apt-get install -y curl
```

## Phase 3. Use the instance

- **Open** shows the instance's web address, `http://<instance-id>.localhost:<relay port>/`. It opens the port you set at launch. The same page is also at `http://127.0.0.1:<relay port>/i/<instance-id>/` for tools that cannot resolve `*.localhost`.
- **Connect** opens a command box. Commands run with `sh` inside the instance and must finish within 60 seconds. **Show logs** returns the last 200 lines the server printed.
- Instances in the same pool share a private network and reach each other by name. For example, an Ubuntu instance can run `curl http://web` to reach an instance named `web`.
- **Stop** keeps the container and its files. **Start** runs it again. **Reboot** restarts it.
- **Terminate** deletes the container and everything stored in it. You cannot undo it.

## Security model

Instances run code on someone's real computer, so both sides have limits.

**The device owner stays in control:**
- A device hosts instances only when its owner starts the agent with `--host-instances`. Browser workers never host instances.
- The owner sets the most vCPUs and memory Kiln may use.
- The agent runs only the images in its own list, with fixed start commands. A coordinator cannot make it run anything else.
- Every container is created with:
  - CPU, memory, and process limits;
  - all Linux capabilities dropped except a small set that package managers and web servers need;
  - `no-new-privileges`;
  - no host folders mounted and no privileged mode;
  - its port published on the device's loopback address only.
- The owner can list everything Kiln runs with `docker ps --filter label=kiln.managed=1`. Revoking the device in the console, or running the agent with `--forget`, deletes its containers.

**Visitors reach instances only through Kiln:**
- The relay listens on the Kiln computer's loopback address. Each instance opens on its own `*.localhost` origin, separate from the console.
- Request and response bodies are limited to 8 MiB. Requests wait at most 30 seconds.
- The relay accepts tunnel connections only from paired devices. It checks each device token with the coordinator, using a secret that changes every time the server starts.

> [!IMPORTANT]
> Containers are not virtual machines. They share the device's kernel. Only launch images and run commands you trust on devices whose owners agreed to host them. Instances see the device's total CPU and memory in tools like `nproc` and `free`, but Docker enforces the plan's limits.

## Host instances on another computer

A laptop or second desktop on your private network can host instances too. It connects to Kiln through the worker HTTPS gateway, which also carries the instance tunnel. The device still makes only outgoing connections.

1. **Create the certificate** on the Kiln computer:

   ```powershell
   .\new-worker-cert.ps1
   ```

   The script finds this computer's private IPv4 address, or takes `-Address`. It creates a private certificate authority (CA) and signs a certificate for that address with it. Then it deletes the CA's private key, so the CA can sign nothing else. It prints the exact commands for the next steps, and writes these files to `.kiln-local\certs`:

   | File | Where it goes |
   |---|---|
   | `kiln-worker.pfx` and `kiln-worker-pfx-password.txt` | Stay on the Kiln computer. The gateway uses them. |
   | `kiln-worker-ca.pem` | Copy it to each computer that runs the desktop agent. |
   | `kiln-worker-ca.cer` | Install it as a trusted certificate on a phone that uses the browser worker. |

2. **Start Kiln and the gateway** on the Kiln computer, in two terminals:

   ```powershell
   .\serve.ps1 -WorkerUrl 'https://192.168.1.20:8768/compute-worker.html' -RelayLanAddress auto
   ```

   ```powershell
   $env:KILN_WORKER_PFX_PASSWORD = Get-Content .\.kiln-local\certs\kiln-worker-pfx-password.txt
   node compute-gateway.cjs --bind 192.168.1.20 --port 8768 --pfx .\.kiln-local\certs\kiln-worker.pfx --workshop-port 8765
   ```

   Pass `--relay-port` to the gateway if you changed the relay port. Windows may ask whether Node.js can use private networks. Allow it for private networks only.

3. **Start the agent** on the other computer, with Docker running. It needs Node.js 22, `compute-desktop.cjs`, `compute-host.cjs`, and the CA file:

   ```powershell
   $env:NODE_EXTRA_CA_CERTS = 'C:\path\to\kiln-worker-ca.pem'
   node compute-desktop.cjs --url https://192.168.1.20:8768 --name "Laptop" --kind laptop --slots 1 --host-instances
   ```

   Enter a pairing code from the console. The agent refuses the gateway if it does not trust the certificate.

## Open instances from other devices

By default, instance addresses open only on the Kiln computer. To let phones and computers on your private network open them, start Kiln with `-RelayLanAddress`. Use `auto` to pick the connected network adapter's address, or give the address itself:

```powershell
.\serve.ps1 -RelayLanAddress auto
```

The console then shows a second address for each instance, `http://<Kiln computer's address>:<relay port>/i/<instance-id>/`. Anyone on that network can open it, so only enable this on a network you trust.

- The network listener serves instance pages only. Device tunnels stay on the Kiln computer and the HTTPS gateway, so device tokens never cross the network unencrypted.
- Instance pages use plain HTTP on the network. Don't enter passwords or other secrets in them.
- Pages open under the `/i/<instance-id>/` prefix. Relative links work, but an app that links to absolute paths such as `/style.css` breaks. The relay sends the prefix in the `X-Forwarded-Prefix` header for apps that support it.

## Limits

- 32 instances per pool. Startup scripts up to 16 KiB, commands up to 2,000 characters, and command output up to 40,000 characters.
- Command results are kept in memory until the Kiln server restarts. Instance records are saved with the compute state.
- If a host goes offline, its instances show **Unreachable**. Kiln does not move instances to another device.
- Instances are not reachable from the internet.
- Instances have no persistent volumes, snapshots, or Bricks charges yet.

## Troubleshooting

| What you see | What to do |
|---|---|
| The agent says Docker is not installed or not running | Start Docker Desktop and wait until it says it is running, then start the agent again. |
| Launch says no device has room | Choose a smaller plan, terminate an instance, or start the agent with a higher `--max-vcpus` or `--max-memory-gib`. |
| The instance shows **Failed** | Read the error under the status. Kiln retries after 30 seconds. Terminate the instance if the image or port is wrong. |
| **Open** shows "Instance unreachable" | The host agent is not running, or it cannot reach the relay. Check that the Kiln server printed the relay address. |
| **Open** shows "Instance timed out" | The server inside the instance is not listening on the port you set. Use **Connect** to check it. |

## Tests

- `node tests/instances.integration.cjs` checks launch rules, placement, the lifecycle, commands, and the relay with a scripted device. It does not need Docker.
- `node tests/instances-docker.e2e.cjs` uses real Docker:
  - launches nginx with a startup script;
  - opens it through the relay;
  - runs commands and reads logs;
  - stops, starts, and terminates it.

  It skips when Docker is not running.
- `node tests/remote-host.e2e.cjs` checks a device on the network:
  - creates a certificate with `new-worker-cert.ps1`;
  - pairs a hosting agent through the HTTPS gateway on this computer's private address;
  - opens its instance through the network listener;
  - checks that a device without the CA is refused.

  It skips without Docker or a private IPv4 address.
