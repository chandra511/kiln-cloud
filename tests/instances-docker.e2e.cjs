'use strict';

// End-to-end check with real Docker: a desktop agent hosts an nginx instance, the relay serves its page,
// commands run inside it, and stop, start, and terminate change the real container.
// Skips when Docker is not running. Run from the project directory: node tests/instances-docker.e2e.cjs

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const http = require('node:http');
const { rm } = require('node:fs/promises');
const { join } = require('node:path');
const { repo, start, waitFor, startKiln } = require('./kiln-harness.cjs');
const { detectDocker } = require('../compute-host.cjs');

function docker(args) {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { windowsHide: true, timeout: 120_000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
  });
}

function get(port, host, path) {
  return new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers: { host }, agent: false, timeout: 35_000 }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end();
  });
}

async function main() {
  const runtime = await detectDocker();
  if (!runtime.ok) {
    console.log(`SKIPPED: ${runtime.reason}`);
    return;
  }
  let kiln;
  let agent;
  let deviceId;
  try {
    kiln = await startKiln('kiln-instances-docker-');
    const { request, origin, relayPort } = kiln;
    const code = (await request('/api/compute/pairing', { body: {}, status: 201 })).code;
    agent = start(process.execPath, [join(repo, 'compute-desktop.cjs'), '--url', origin, '--name', 'E2E host', '--slots', '1',
      '--host-instances', '--max-vcpus', '2', '--max-memory-gib', '2'],
    { env: { ...process.env, KILN_PAIR_CODE: code, KILN_AGENT_STATE_DIR: join(kiln.temp, 'agent') } });

    const device = await waitFor(async () => {
      const overview = await request('/api/compute/overview');
      return overview.devices.find(item => item.online && item.instanceHost);
    }, [kiln.server, agent], 'pairing the hosting agent');
    deviceId = device.id;
    assert.equal(device.instanceHost.maxVcpus, 2);
    assert.equal(device.instanceHost.maxMemoryMiB, 2048);

    // A plan larger than the device allows is refused.
    await request('/api/compute/instances', { body: { name: 'too-big', image: 'nginx:alpine', plan: 'canopy' }, status: 409 });

    const launched = await request('/api/compute/instances', {
      body: { name: 'web', image: 'nginx:alpine', plan: 'sprout', userData: 'echo hello-from-user-data > /usr/share/nginx/html/hello.txt' },
      status: 201,
    });
    const id = launched.instance.id;
    assert.equal(launched.instance.deviceId, deviceId);

    const running = await waitFor(async () => {
      const overview = await request('/api/compute/overview');
      const instance = overview.instances.find(item => item.id === id);
      if (instance?.status === 'failed') throw new Error('Instance failed: ' + instance.error);
      return instance?.status === 'running' ? instance : null;
    }, [kiln.server, agent], 'starting the nginx instance', 240_000);
    assert.equal(running.port, 80);

    // The container really exists with the limits Kiln asked for.
    const inspect = JSON.parse(await docker(['inspect', `kiln-${id}`]))[0];
    assert.equal(inspect.HostConfig.NanoCpus, 1e9);
    assert.equal(inspect.HostConfig.Memory, 1024 * 1048576);
    assert.equal(inspect.HostConfig.Privileged, false);
    assert.deepEqual(inspect.HostConfig.CapDrop, ['ALL']);
    assert.equal(inspect.Config.Labels['kiln.device'], deviceId);

    // The relay serves the instance page by subdomain and by path.
    const page = await waitFor(async () => {
      const reply = await get(relayPort, `${id}.localhost:${relayPort}`, '/');
      return reply.status === 200 ? reply : null;
    }, [kiln.server, agent], 'opening the instance through the relay', 60_000);
    assert.match(page.body, /Welcome to nginx/);
    const byPath = await get(relayPort, `127.0.0.1:${relayPort}`, `/i/${id}/`);
    assert.equal(byPath.status, 200);
    const unknown = await get(relayPort, `i-0000000000000000.localhost:${relayPort}`, '/');
    assert.equal(unknown.status, 502);

    // The startup script ran inside the instance.
    const hello = await waitFor(async () => {
      const reply = await get(relayPort, `${id}.localhost:${relayPort}`, '/hello.txt');
      return reply.status === 200 ? reply : null;
    }, [kiln.server, agent], 'waiting for the startup script', 60_000);
    assert.equal(hello.body.trim(), 'hello-from-user-data');

    // Run Command and logs.
    const runCommand = async (body) => {
      const queued = await request('/api/compute/instances/command', { body: { instanceId: id, ...body }, status: 202 });
      return waitFor(async () => {
        const { command } = await request('/api/compute/instances/command/result', { body: { commandId: queued.command.id } });
        return ['completed', 'failed', 'timed-out'].includes(command.status) ? command : null;
      }, [kiln.server, agent], 'running a command', 60_000);
    };
    const version = await runCommand({ type: 'exec', command: 'nginx -v 2>&1; uname -s' });
    assert.equal(version.status, 'completed');
    assert.match(version.output, /nginx version: nginx\//);
    assert.match(version.output, /Linux/);
    const failing = await runCommand({ type: 'exec', command: 'exit 3' });
    assert.equal(failing.status, 'failed');
    assert.equal(failing.exitCode, 3);
    const logs = await runCommand({ type: 'logs' });
    assert.equal(logs.status, 'completed');
    assert.match(logs.output, /GET \/ HTTP/);

    // Stop and start the real container.
    await request('/api/compute/instances/action', { body: { instanceId: id, action: 'stop' } });
    await waitFor(async () => (await request('/api/compute/overview')).instances.find(item => item.id === id).status === 'stopped',
      [kiln.server, agent], 'stopping the instance', 60_000);
    assert.equal(await docker(['inspect', '-f', '{{.State.Running}}', `kiln-${id}`]), 'false');
    await request('/api/compute/instances/command', { body: { instanceId: id, type: 'exec', command: 'true' }, status: 409 });
    await request('/api/compute/instances/action', { body: { instanceId: id, action: 'start' } });
    await waitFor(async () => (await request('/api/compute/overview')).instances.find(item => item.id === id).status === 'running',
      [kiln.server, agent], 'starting the instance again', 60_000);
    await waitFor(async () => (await get(relayPort, `${id}.localhost:${relayPort}`, '/hello.txt')).status === 200,
      [kiln.server, agent], 'serving files after the restart', 60_000);

    // Terminate removes the container.
    await request('/api/compute/instances/action', { body: { instanceId: id, action: 'terminate' } });
    await waitFor(async () => (await request('/api/compute/overview')).instances.find(item => item.id === id).status === 'terminated',
      [kiln.server, agent], 'terminating the instance', 60_000);
    assert.equal(await docker(['ps', '-a', '-q', '--filter', `label=kiln.instance=${id}`]), '');
    await request('/api/compute/instances/action', { body: { instanceId: id, action: 'start' }, status: 409 });

    console.log('Docker instance end-to-end test passed.');
  } finally {
    if (agent) await agent.stop();
    if (deviceId) {
      const left = await docker(['ps', '-a', '-q', '--filter', `label=kiln.device=${deviceId}`]).catch(() => '');
      if (left) await docker(['rm', '-f', ...left.split(/\s+/)]).catch(() => {});
    }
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
