'use strict';

// Checks instance launch rules, placement, the desired-state lifecycle, commands, and the relay with a
// scripted device. No Docker needed. Run from the project directory: node tests/instances.integration.cjs

const assert = require('node:assert/strict');
const { rm } = require('node:fs/promises');
const { startKiln, waitFor } = require('./kiln-harness.cjs');

async function main() {
  let kiln;
  try {
    kiln = await startKiln('kiln-instances-');
    const { request, relayOrigin } = kiln;
    const overview = () => request('/api/compute/overview');
    const code = async () => (await request('/api/compute/pairing', { body: {}, status: 201 })).code;
    const launch = (body, status = 201) => request('/api/compute/instances', { body, status });
    const act = (instanceId, action, status = 200) => request('/api/compute/instances/action', { body: { instanceId, action }, status });
    const find = async id => (await overview()).instances.find(item => item.id === id);

    // No host yet.
    const empty = await overview();
    assert.ok(empty.instanceCatalog.images.some(image => image.id === 'nginx:alpine'));
    assert.equal(empty.relay.available, true);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'sprout' }, 409);

    // A browser device cannot host instances.
    await request('/api/compute/pair', {
      body: { code: await code(), name: 'Tab', kind: 'browser', logicalCores: 4, slots: 1, instanceHost: { docker: true, maxVcpus: 2, maxMemoryMiB: 2048 } },
      status: 400,
    });
    const host = await request('/api/compute/pair', {
      body: { code: await code(), name: 'Fake host', kind: 'native', logicalCores: 8, slots: 1, instanceHost: { docker: true, maxVcpus: 4, maxMemoryMiB: 8192, runtime: 'Docker test' } },
      status: 201,
    });
    const worker = (path, body, status = 200) => request('/api/compute/worker/' + path, { body, token: host.token, status });
    const claim = () => worker('claim', { heartbeatOnly: true });
    const report = (instances, status = 200) => worker('instances', { instances }, status);

    // Launch validation.
    await launch({ name: 'Bad Name', image: 'nginx:alpine', plan: 'sprout' }, 400);
    await launch({ name: 'web', image: 'alpine:latest', plan: 'sprout' }, 400);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'giant' }, 400);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'sprout', port: 70000 }, 400);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'sprout', userData: 'x'.repeat(17000) }, 400);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'sprout', deviceId: 'dev-0000000000000000' }, 409);

    // Placement by capacity: two Grove instances fill 4 vCPUs.
    const web = (await launch({ name: 'web', image: 'nginx:alpine', plan: 'grove', userData: 'echo ready' })).instance;
    const app = (await launch({ name: 'app', image: 'ubuntu:24.04', plan: 'grove' })).instance;
    assert.equal(web.deviceId, host.deviceId);
    assert.equal(web.status, 'pending');
    assert.equal(app.port, null);
    await launch({ name: 'web', image: 'nginx:alpine', plan: 'sprout' }, 409);
    await launch({ name: 'extra', image: 'nginx:alpine', plan: 'sprout' }, 409);
    const hostView = (await overview()).devices.find(device => device.id === host.deviceId).instanceHost;
    assert.deepEqual([hostView.usedVcpus, hostView.usedMemoryMiB], [4, 8192]);

    // The device receives the desired state. The startup script waits until the instance runs.
    let reply = await claim();
    assert.equal(reply.instances.length, 2);
    const wire = reply.instances.find(item => item.id === web.id);
    assert.deepEqual([wire.desired, wire.vcpus, wire.memoryMiB, wire.port, wire.network], ['running', 2, 4096, 80, 'kiln-workshop']);
    assert.equal(reply.commands.length, 0);
    assert.equal(typeof reply.relayPort, 'number');

    await report([{ id: web.id, state: 'running', cpuPercent: 1.5, memoryUsedMiB: 12.3 }, { id: app.id, state: 'failed', error: 'pull access denied' }]);
    assert.equal((await find(web.id)).status, 'running');
    assert.equal((await find(web.id)).cpuPercent, 1.5);
    const failed = await find(app.id);
    assert.deepEqual([failed.status, failed.error], ['failed', 'pull access denied']);
    await report([{ id: web.id, state: 'exploded' }], 400);

    reply = await claim();
    assert.equal(reply.commands.length, 1);
    assert.equal(reply.commands[0].type, 'user-data');
    assert.equal(reply.commands[0].timeoutSeconds, 600);

    // Commands.
    await request('/api/compute/instances/command', { body: { instanceId: app.id, type: 'exec', command: 'ls' }, status: 409 });
    await request('/api/compute/instances/command', { body: { instanceId: web.id, type: 'exec', command: '' }, status: 400 });
    const queued = (await request('/api/compute/instances/command', { body: { instanceId: web.id, type: 'exec', command: 'uname -a' }, status: 202 })).command;
    reply = await claim();
    const sent = reply.commands.find(item => item.id === queued.id);
    assert.equal(sent.command, 'uname -a');
    assert.equal((await claim()).commands.length, 0, 'a command is sent once');
    await worker('command-result', { commandId: queued.id, exitCode: 0, output: 'Linux web 6.6.0', truncated: false });
    const result = (await request('/api/compute/instances/command/result', { body: { commandId: queued.id } })).command;
    assert.deepEqual([result.status, result.output, result.exitCode], ['completed', 'Linux web 6.6.0', 0]);
    await worker('command-result', { commandId: queued.id, exitCode: 0, output: 'x'.repeat(70000) }, 400);

    // Lifecycle.
    await act(web.id, 'reboot');
    assert.equal((await claim()).instances.find(item => item.id === web.id).rebootCount, 1);
    await act(web.id, 'stop');
    assert.equal((await find(web.id)).status, 'stopping');
    await act(web.id, 'reboot', 409);
    await report([{ id: web.id, state: 'stopped' }]);
    assert.equal((await find(web.id)).status, 'stopped');
    await act(web.id, 'start');
    assert.equal((await find(web.id)).status, 'pending');
    await report([{ id: web.id, state: 'running' }]);
    assert.equal((await find(web.id)).status, 'running');

    // Relay: authorization, routing, and limits.
    await request('/api/compute/relay/authorize', { body: { secret: 'wrong', token: host.token }, status: 403 });
    const tunnel = async (path, body, token = host.token) => {
      const response = await fetch(relayOrigin + path, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      });
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await tunnel('/tunnel/poll', {}, 'A'.repeat(43))).status, 401);
    const unreachable = await fetch(relayOrigin + '/i/' + web.id + '/');
    assert.equal(unreachable.status, 502, 'no poll yet means the device is not connected to the relay');

    const firstPoll = tunnel('/tunnel/poll', {});
    await waitFor(async () => (await (await fetch(relayOrigin + '/health')).json()).routes >= 1, [kiln.server], 'registering the device route');
    const visitor = fetch(relayOrigin + '/i/' + web.id + '/hello?x=1', { method: 'POST', body: 'ping', headers: { 'content-type': 'text/plain' } });
    const polled = await firstPoll;
    assert.equal(polled.status, 200);
    const forwarded = polled.data.requests[0];
    assert.deepEqual([forwarded.method, forwarded.path, forwarded.instanceId], ['POST', '/hello?x=1', web.id]);
    assert.equal(Buffer.from(forwarded.body, 'base64').toString(), 'ping');
    assert.equal(forwarded.headers.host, undefined);
    const responded = await tunnel('/tunnel/respond', {
      rid: forwarded.rid, status: 201, headers: { 'content-type': 'text/plain', 'x-instance': 'yes', connection: 'close' },
      body: Buffer.from('pong').toString('base64'),
    });
    assert.equal(responded.status, 200);
    const answer = await visitor;
    assert.equal(answer.status, 201);
    assert.equal(await answer.text(), 'pong');
    assert.equal(answer.headers.get('x-instance'), 'yes');
    assert.equal((await tunnel('/tunnel/respond', { rid: forwarded.rid, status: 200, body: '' })).status, 404, 'a reply is accepted once');

    const pollAgain = tunnel('/tunnel/poll', {});
    const tooLarge = await fetch(relayOrigin + '/i/' + web.id + '/upload', { method: 'POST', body: Buffer.alloc(9 * 1024 * 1024) });
    assert.equal(tooLarge.status, 413);
    const unknown = await fetch(relayOrigin + '/i/i-0000000000000000/');
    assert.equal(unknown.status, 502);
    await pollAgain;

    // A disconnected device makes its instances unreachable; revoking it terminates them.
    await worker('disconnect', {});
    assert.equal((await find(web.id)).status, 'unreachable');
    await request('/api/compute/devices/revoke', { body: { deviceId: host.deviceId } });
    const after = await overview();
    assert.ok(after.instances.every(item => item.status === 'terminated'));
    await act(web.id, 'start', 409);

    // Project-scoped instance routes need a project session.
    await request('/api/projects/v1/compute/instances', { body: { projectId: 'sandbox', name: 'web', image: 'nginx:alpine', plan: 'sprout' }, status: 401 });

    console.log('Instance integration test passed.');
  } finally {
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
