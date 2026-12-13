'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const repo = resolve(__dirname, '..');
const testPrefix = 'kiln-project-compute-';

async function localPort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port === 11434 ? localPort() : port;
}

function start(file, argumentsList, options = {}) {
  const child = spawn(file, argumentsList, { cwd: repo, windowsHide: true, ...options });
  let logs = '';
  let finished;
  const closed = new Promise(resolve => {
    const finish = result => {
      finished = result;
      resolve();
    };
    child.once('error', error => finish(error.message));
    child.once('close', (code, signal) => finish('Process exited with ' + (code ?? signal)));
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk.toString('utf8')).slice(-4096); });
  }
  return {
    get finished() { return finished; },
    get logs() { return logs; },
    async stop() {
      if (!finished && child.pid) child.kill();
      await closed;
    },
  };
}

async function waitFor(check, process, description) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (process?.finished) throw new Error(process.finished + ' while ' + description + '\n' + process.logs);
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw new Error('Timed out while ' + description + '\n' + (process?.logs || ''));
}

function createClient(origin) {
  return async (path, { body, token, status = 200 } = {}) => {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || 'unexpected response'));
    return data;
  };
}

async function ready(request, server) {
  await waitFor(async () => {
    if (!server.logs.includes('Kiln Cloud at http://127.0.0.1:')) return false;
    try { return await request('/api/projects/v1/actors'); }
    catch (error) {
      if (error instanceof TypeError && error.cause?.code === 'ECONNREFUSED') return false;
      throw error;
    }
  }, server, 'starting the isolated Kiln server');
}

async function main() {
  const tempRoot = await realpath(tmpdir());
  const temp = await mkdtemp(join(tempRoot, testPrefix));
  let server;
  let worker;
  try {
    const port = await localPort();
    const origin = 'http://127.0.0.1:' + port;
    const request = createClient(origin);
    const args = [
      '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(repo, 'serve.ps1'),
      '-Port', String(port), '-ProjectsStatePath', join(temp, 'projects.json'),
      '-StagingStatePath', join(temp, 'staging.json'), '-ComputeStatePath', join(temp, 'compute.json'),
    ];
    server = start('powershell.exe', args);
    await ready(request, server);

    const session = async actorId => (await request('/api/projects/v1/session', { body: { actorId } })).token;
    const projectCompute = (action, projectId, token, body = {}, status) =>
      request('/api/projects/v1/compute/' + action, { body: { ...body, projectId }, token, status });
    const developer = await session('developer');
    const approver = await session('approver');
    let operator = await session('operator');
    await projectCompute('overview', 'sandbox', undefined, {}, 401);
    const denied = await projectCompute('overview', 'sandbox', approver, {}, 403);
    await projectCompute('pairing', 'staging', approver, {}, 403);
    const initial = await projectCompute('overview', 'sandbox', developer);
    assert.equal(initial.access, 'write');
    assert.equal(initial.projectId, 'sandbox');
    assert.equal(initial.remoteWorkerAccess, false);
    const presetId = initial.jobPresets.find(entry => entry.limit === 500_000)?.id;
    assert.ok(presetId, 'the small real CPU preset is available');
    await projectCompute('jobs', 'staging', developer, { presetId }, 403);
    const standalone = (await request('/api/compute/jobs', { body: { presetId }, status: 201 })).job;
    const staging = (await projectCompute('jobs', 'staging', operator, { presetId }, 201)).job;
    const sandbox = (await projectCompute('jobs', 'sandbox', developer, { presetId }, 201)).job;

    const pairing = await projectCompute('pairing', 'sandbox', developer, {}, 201);
    worker = start(process.execPath, [
      join(repo, 'compute-desktop.cjs'), '--url', origin, '--name', 'Sandbox acceptance worker',
      '--slots', '1', '--kind', 'desktop',
    ], { env: { ...process.env, KILN_PAIR_CODE: pairing.code } });
    const complete = await waitFor(async () => {
      const pool = await projectCompute('overview', 'sandbox', developer);
      const job = pool.jobs.find(item => item.id === sandbox.id);
      return job?.status === 'completed' && { pool, job };
    }, worker, 'running the real desktop CPU job');
    const { pool, job } = complete;
    assert.equal(job.primeCount, 41_538);
    assert.ok(Number.isInteger(job.elapsedMs) && job.elapsedMs >= 0);
    assert.equal(pool.capacity.onlineDevices, 1);
    assert.equal(pool.capacity.slots, 1);
    assert.equal(pool.devices[0].kind, 'desktop');
    assert.equal(job.deviceId, pool.devices[0].id);
    assert.deepEqual(pool.jobs.map(item => item.id), [sandbox.id]);
    assert.ok(!Object.hasOwn(pool.devices[0], 'tokenDigest'));
    assert.ok(!JSON.stringify(pool).includes(pairing.code));
    await waitFor(() => worker.logs.includes('Result accepted'), worker, 'confirming the worker accepted the result');

    const readOnlyPool = await projectCompute('overview', 'staging', approver);
    assert.equal(readOnlyPool.access, 'read');
    assert.equal(readOnlyPool.devices.length, 0);
    assert.deepEqual(readOnlyPool.jobs.map(item => [item.id, item.status]), [[staging.id, 'queued']]);
    await projectCompute('jobs/cancel', 'staging', approver, { jobId: staging.id }, 403);
    await projectCompute('jobs/cancel', 'staging', operator, { jobId: sandbox.id }, 404);
    await projectCompute('jobs', 'staging', operator, { presetId, deviceId: job.deviceId }, 404);
    await projectCompute('devices/revoke', 'staging', operator, { deviceId: job.deviceId }, 404);

    const oldPool = await request('/api/compute/overview');
    assert.equal(oldPool.devices.length, 0);
    assert.deepEqual(oldPool.jobs.map(item => [item.id, item.status]), [[standalone.id, 'queued']]);
    await request('/api/compute/devices/revoke', { body: { deviceId: job.deviceId }, status: 404 });
    await request('/api/compute/worker/claim', { body: {}, token: developer, status: 401 });

    const account = await request('/api/projects/v1/overview', {
      body: { projectId: 'sandbox', region: 'cedar-reach' }, token: developer,
    });
    assert.equal(account.wallet.balance, 1000);
    assert.ok(account.audit.some(entry =>
      entry.requestId === denied.requestId && entry.region === 'project' && entry.outcome === 'denied'));
    await projectCompute('devices/revoke', 'sandbox', developer, { deviceId: job.deviceId });
    await worker.stop();
    worker = null;
    await server.stop();
    server = start('powershell.exe', args);
    await ready(request, server);

    await projectCompute('overview', 'sandbox', developer, {}, 401);
    operator = await session('operator');
    const persisted = await projectCompute('overview', 'sandbox', operator);
    assert.equal(persisted.devices.length, 0);
    assert.deepEqual(persisted.jobs.map(item => [item.id, item.status, item.primeCount]), [
      [sandbox.id, 'completed', 41_538],
    ]);
    console.log('Project compute verified with a real desktop worker, 41,538 primes, isolated pools, and persistent results.');
  } finally {
    await worker?.stop();
    await server?.stop();
    const verified = await realpath(temp);
    assert.ok(dirname(verified) === tempRoot && basename(verified).startsWith(testPrefix), 'test directory is under the temporary root');
    await rm(verified, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
