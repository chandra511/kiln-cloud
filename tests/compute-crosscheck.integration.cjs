'use strict';

// Verifies range batches, cross-checking between devices, rejection of a dishonest device, and lease renewal.
// Run from the project directory: node tests/compute-crosscheck.integration.cjs

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { countPrimesInRange } = require('../compute-task.js');

const repo = resolve(__dirname, '..');
const testPrefix = 'kiln-compute-crosscheck-';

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

async function waitFor(check, processes, description, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const process of processes) {
      if (process?.finished) throw new Error(process.finished + ' while ' + description + '\n' + process.logs);
    }
    const result = await check();
    if (result) return result;
    await delay(250);
  }
  throw new Error('Timed out while ' + description + '\n' + processes.map(process => process?.logs || '').join('\n'));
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
      signal: AbortSignal.timeout(5_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || 'unexpected response'));
    return data;
  };
}

async function main() {
  const tempRoot = await realpath(tmpdir());
  const temp = await mkdtemp(join(tempRoot, testPrefix));
  const workers = [];
  let server;
  try {
    const port = await localPort();
    const origin = 'http://127.0.0.1:' + port;
    const request = createClient(origin);
    server = start('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(repo, 'serve.ps1'),
      '-Port', String(port), '-ProjectsStatePath', join(temp, 'projects.json'),
      '-StagingStatePath', join(temp, 'staging.json'), '-ComputeStatePath', join(temp, 'compute.json'),
    ]);
    await waitFor(async () => {
      if (!server.logs.includes('Kiln Cloud at http://127.0.0.1:')) return false;
      try { return await request('/api/compute/overview'); }
      catch (error) {
        if (error instanceof TypeError) return false;
        throw error;
      }
    }, [server], 'starting the isolated Kiln server');

    const overview = () => request('/api/compute/overview');
    const queue = (body, status = 201) => request('/api/compute/jobs', { body, status });
    const code = async () => (await request('/api/compute/pairing', { body: {}, status: 201 })).code;
    const startWorker = async name => {
      const worker = start(process.execPath, [join(repo, 'compute-desktop.cjs'), '--url', origin, '--name', name, '--slots', '2', '--kind', 'desktop'],
        { env: { ...process.env, KILN_PAIR_CODE: await code() } });
      workers.push(worker);
      return worker;
    };

    // Requests the coordinator must refuse.
    await queue({ presetId: 'prime-range', start: 0, end: 2_000_000_000 }, 400);
    await queue({ presetId: 'prime-range', start: 10, end: 5 }, 400);
    await queue({ presetId: 'prime-range', start: 0, end: 1e13, chunks: 32 }, 400);
    await queue({ presetId: 'prime-range', start: 1, end: 100, chunks: 33 }, 400);

    // A scripted device that will report a wrong count.
    const fake = await request('/api/compute/pair', {
      body: { code: await code(), name: 'Dishonest device', kind: 'native', logicalCores: 4, slots: 2 }, status: 201,
    });
    const claim = body => request('/api/compute/worker/claim', { body, token: fake.token });

    const first = await queue({ presetId: 'prime-range', start: 1, end: 2_000_000, chunks: 1, crossCheck: true });
    assert.equal(first.jobs.length, 2, 'cross-checking queues two copies of the chunk');
    assert.equal(first.jobs[0].checkId, first.jobs[1].checkId);
    const batchId = first.batch.id;

    const leased = await claim({});
    assert.equal(leased.job.kind, 'prime-range');
    assert.deepEqual([leased.job.start, leased.job.end], [1, 2_000_000]);
    const second = await claim({});
    assert.equal(second.job, null, 'a device never receives both copies of one chunk');

    const leaseBefore = (await overview()).jobs.find(job => job.id === leased.job.id).leaseExpiresAt;
    await delay(1_200);
    await claim({ heartbeatOnly: true });
    const leaseAfter = (await overview()).jobs.find(job => job.id === leased.job.id).leaseExpiresAt;
    assert.ok(Date.parse(leaseAfter) > Date.parse(leaseBefore), 'a heartbeat renews the running lease');

    const wrong = await request('/api/compute/worker/result', {
      body: { jobId: leased.job.id, leaseId: leased.job.leaseId, primeCount: 12_345, elapsedMs: 10 }, token: fake.token,
    });
    assert.equal(wrong.job.status, 'checking', 'one result waits for a second device');

    // Two honest desktop workers outvote the dishonest device.
    const honestA = await startWorker('Honest worker A');
    const disputed = await waitFor(async () => {
      const pool = await overview();
      const copies = pool.jobs.filter(job => job.checkId === first.jobs[0].checkId);
      return copies.length === 3 && copies;
    }, [server, honestA], 'adding a tie-breaker copy after the results disagreed');
    assert.equal(disputed.find(job => job.replica === 3).status, 'queued');
    const honestB = await startWorker('Honest worker B');
    const settled = await waitFor(async () => {
      const pool = await overview();
      const batch = pool.batches.find(item => item.id === batchId);
      return batch?.status === 'completed' && pool;
    }, [server, honestA, honestB], 'settling the disputed chunk');
    const copies = settled.jobs.filter(job => job.checkId === first.jobs[0].checkId);
    const accepted = copies.filter(job => job.status === 'completed');
    assert.equal(accepted.length, 2);
    assert.ok(accepted.every(job => job.primeCount === 148_933));
    assert.notEqual(accepted[0].deviceId, accepted[1].deviceId, 'agreeing copies come from different devices');
    assert.equal(copies.find(job => job.deviceId === fake.deviceId).status, 'failed');
    assert.equal(settled.devices.find(device => device.id === fake.deviceId).rejectedResults, 1);
    assert.equal(settled.batches.find(item => item.id === batchId).primeCount, 148_933);

    // A range whose answer the coordinator does not know, split across the honest devices.
    await request('/api/compute/devices/revoke', { body: { deviceId: fake.deviceId } });
    const low = 100_000_000_000;
    const high = low + 40_000_000 - 1;
    const big = await queue({ presetId: 'prime-range', start: low, end: high, chunks: 4, crossCheck: true });
    assert.equal(big.jobs.length, 8);
    const finished = await waitFor(async () => {
      const pool = await overview();
      const batch = pool.batches.find(item => item.id === big.batch.id);
      return batch?.status === 'completed' && pool;
    }, [server, honestA, honestB], 'running the distributed range batch', 120_000);
    const batch = finished.batches.find(item => item.id === big.batch.id);
    assert.equal(batch.primeCount, countPrimesInRange(low, high), 'the combined count matches a local recount');
    assert.equal(batch.completedChunks, 4);
    for (let chunk = 1; chunk <= 4; chunk++) {
      const pair = finished.jobs.filter(job => job.batchId === big.batch.id && job.chunkIndex === chunk && job.status === 'completed');
      assert.equal(pair.length, 2);
      assert.notEqual(pair[0].deviceId, pair[1].deviceId);
    }

    // Cancel a whole batch that no device can take.
    await queue({ presetId: 'prime-range', start: 1, end: 1_000, crossCheck: true, deviceId: finished.devices[0].id }, 400);
    await Promise.all(workers.map(worker => worker.stop()));
    const idle = await queue({ presetId: 'prime-range', start: 1, end: 1_000_000, chunks: 3, crossCheck: false });
    const cancelled = await request('/api/compute/jobs/cancel', { body: { batchId: idle.batch.id } });
    assert.equal(cancelled.cancelledJobs, 3);
    assert.equal((await overview()).batches.find(item => item.id === idle.batch.id).status, 'cancelled');
    await request('/api/compute/jobs/cancel', { body: { batchId: idle.batch.id }, status: 409 });

    console.log(`Cross-check verified: dishonest device outvoted, ${batch.primeCount.toLocaleString()} primes in [${low.toLocaleString()}, ${high.toLocaleString()}] agreed by two devices per chunk, leases renewed by heartbeat.`);
  } finally {
    await Promise.all(workers.map(worker => worker.stop()));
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
