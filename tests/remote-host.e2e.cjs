'use strict';

// End-to-end check of a device that reaches Kiln over the private network, as a laptop would:
// new-worker-cert.ps1 creates the certificate, the agent trusts only that CA and connects through the
// HTTPS gateway on this computer's private address, hosts a real nginx instance, and devices on the
// network open it through the relay's LAN listener.
// Skips when Docker is not running or this computer has no private IPv4 address.
// Run from the project directory: node tests/remote-host.e2e.cjs

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const { networkInterfaces } = require('node:os');
const { readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { repo, localPort, start, waitFor, startKiln } = require('./kiln-harness.cjs');
const { detectDocker } = require('../compute-host.cjs');
const { isPrivateIPv4 } = require('../kiln-relay.cjs');

function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 120_000, ...options }, (error, stdout, stderr) =>
      error ? reject(new Error(`${file} failed: ${stderr || error.message}`)) : resolve(stdout.trim()));
  });
}

function get(url, options = {}) {
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(target, { method: options.method || 'GET', agent: false, timeout: 35_000, ...options }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end(options.body);
  });
}

function privateAddress() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateIPv4(entry.address)) return entry.address;
    }
  }
  return null;
}

async function main() {
  const runtime = await detectDocker();
  if (!runtime.ok) return console.log(`SKIPPED: ${runtime.reason}`);
  const address = privateAddress();
  if (!address) return console.log('SKIPPED: this computer has no private IPv4 address.');

  let kiln;
  let gateway;
  let agent;
  let deviceId;
  try {
    kiln = await startKiln('kiln-remote-host-', ['-RelayLanAddress', address]);
    const { request, port, relayPort, temp } = kiln;
    const lanRelay = `http://${address}:${relayPort}`;

    // 1. The certificate script writes a PFX for the gateway and the public CA for devices.
    const certs = join(temp, 'certs');
    await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(repo, 'new-worker-cert.ps1'),
      '-Address', address, '-OutputPath', certs]);
    const password = (await readFile(join(certs, 'kiln-worker-pfx-password.txt'), 'utf8')).trim();
    const ca = join(certs, 'kiln-worker-ca.pem');

    // 2. The gateway listens on the private address with that certificate.
    const gatewayPort = await localPort();
    gateway = start(process.execPath, [join(repo, 'compute-gateway.cjs'), '--bind', address, '--port', String(gatewayPort),
      '--pfx', join(certs, 'kiln-worker.pfx'), '--workshop-port', String(port), '--relay-port', String(relayPort)],
    { env: { ...process.env, KILN_WORKER_PFX_PASSWORD: password } });
    const gatewayOrigin = `https://${address}:${gatewayPort}`;
    const caText = await readFile(ca);
    await waitFor(async () => {
      try { return (await get(gatewayOrigin + '/compute-worker.html', { ca: caText })).status === 200; }
      catch { return false; }
    }, [kiln.server, gateway], 'starting the HTTPS gateway');

    // A device that does not trust the Kiln CA cannot connect.
    await assert.rejects(get(gatewayOrigin + '/compute-worker.html'), /self-signed|unable to verify|certificate/i);

    // 3. The agent connects through the gateway, trusting the CA through NODE_EXTRA_CA_CERTS.
    const code = (await request('/api/compute/pairing', { body: {}, status: 201 })).code;
    agent = start(process.execPath, [join(repo, 'compute-desktop.cjs'), '--url', gatewayOrigin, '--name', 'Remote laptop',
      '--kind', 'laptop', '--slots', '1', '--host-instances', '--max-vcpus', '2', '--max-memory-gib', '2'],
    { env: { ...process.env, KILN_PAIR_CODE: code, NODE_EXTRA_CA_CERTS: ca, KILN_AGENT_STATE_DIR: join(temp, 'agent') } });
    const device = await waitFor(async () => {
      const overview = await request('/api/compute/overview');
      return overview.devices.find(item => item.online && item.instanceHost);
    }, [kiln.server, gateway, agent], 'pairing the remote agent through the gateway');
    deviceId = device.id;
    assert.equal(device.kind, 'laptop');

    const overview = await request('/api/compute/overview');
    assert.equal(overview.relay.lanOrigin, lanRelay);

    // 4. Launch a real web server on the remote device.
    const launched = await request('/api/compute/instances', {
      body: { name: 'lan-web', image: 'nginx:alpine', plan: 'sprout', userData: 'echo remote-host-ok > /usr/share/nginx/html/check.txt' },
      status: 201,
    });
    const id = launched.instance.id;
    await waitFor(async () => {
      const instance = (await request('/api/compute/overview')).instances.find(item => item.id === id);
      if (instance?.status === 'failed') throw new Error('Instance failed: ' + instance.error);
      return instance?.status === 'running';
    }, [kiln.server, gateway, agent], 'starting the instance on the remote device', 240_000);

    // 5. Devices on the network open the instance through the LAN listener; its tunnel ran through the gateway.
    const check = await waitFor(async () => {
      const reply = await get(`${lanRelay}/i/${id}/check.txt`);
      return reply.status === 200 ? reply : null;
    }, [kiln.server, gateway, agent], 'opening the instance on the private network', 90_000);
    assert.equal(check.body.trim(), 'remote-host-ok');
    const home = await get(`${lanRelay}/i/${id}/`);
    assert.match(home.body, /Welcome to nginx/);
    const bare = await get(`${lanRelay}/i/${id}`);
    assert.equal(bare.status, 308);
    assert.equal(bare.headers.location, `/i/${id}/`);

    // The LAN listener serves instance pages only. Tunnel and health routes stay on loopback.
    assert.equal((await get(`${lanRelay}/health`)).status, 404);
    assert.equal((await get(`${lanRelay}/tunnel/poll`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 404);
    assert.equal((await get(`http://127.0.0.1:${relayPort}/health`)).status, 200);

    // 6. Run Command reaches the remote device through the gateway too.
    const queued = await request('/api/compute/instances/command', { body: { instanceId: id, type: 'exec', command: 'cat /usr/share/nginx/html/check.txt' }, status: 202 });
    const command = await waitFor(async () => {
      const { command: result } = await request('/api/compute/instances/command/result', { body: { commandId: queued.command.id } });
      return ['completed', 'failed', 'timed-out'].includes(result.status) ? result : null;
    }, [kiln.server, gateway, agent], 'running a command on the remote device', 60_000);
    assert.equal(command.status, 'completed');
    assert.equal(command.output.trim(), 'remote-host-ok');

    // 7. Terminate removes the container.
    await request('/api/compute/instances/action', { body: { instanceId: id, action: 'terminate' } });
    await waitFor(async () => (await request('/api/compute/overview')).instances.find(item => item.id === id).status === 'terminated',
      [kiln.server, gateway, agent], 'terminating the instance', 60_000);
    assert.equal(await run('docker', ['ps', '-a', '-q', '--filter', `label=kiln.instance=${id}`]), '');

    console.log(`Remote host verified: agent paired through HTTPS on ${address}, instance opened at ${lanRelay}/i/<id>/.`);
  } finally {
    if (agent) await agent.stop();
    if (deviceId) {
      const left = await run('docker', ['ps', '-a', '-q', '--filter', `label=kiln.device=${deviceId}`]).catch(() => '');
      if (left) await run('docker', ['rm', '-f', ...left.split(/\s+/)]).catch(() => {});
    }
    if (gateway) await gateway.stop();
    if (kiln) {
      await kiln.server.stop();
      await rm(kiln.temp, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
