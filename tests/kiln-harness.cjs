'use strict';

// Shared helpers for tests that start an isolated Kiln server on free local ports.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, realpath } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const repo = resolve(__dirname, '..');

async function localPort() {
  const listener = createServer();
  await new Promise((done, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', done);
  });
  const { port } = listener.address();
  await new Promise((done, reject) => listener.close(error => error ? reject(error) : done()));
  return port === 11434 ? localPort() : port;
}

function start(file, argumentsList, options = {}) {
  const child = spawn(file, argumentsList, { cwd: repo, windowsHide: true, ...options });
  let logs = '';
  let finished;
  const closed = new Promise(done => {
    const finish = result => {
      finished = result;
      done();
    };
    child.once('error', error => finish(error.message));
    child.once('close', (code, signal) => finish('Process exited with ' + (code ?? signal)));
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk.toString('utf8')).slice(-8192); });
  }
  return {
    child,
    get finished() { return finished; },
    get logs() { return logs; },
    // Ctrl+C is not available to a windowless child on Windows, so a graceful stop sends a newline-free
    // SIGINT where supported and otherwise kills the process.
    async stop() {
      if (!finished && child.pid) child.kill();
      await closed;
    },
    closed,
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
  return async (path, { body, token, status = 200, headers: extra = {} } = {}) => {
    const headers = { Accept: 'application/json', ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || 'unexpected response'));
    return data;
  };
}

// Starts serve.ps1 with state files in a fresh temporary folder. Returns the server process and helpers.
async function startKiln(prefix, extraArgs = []) {
  const temp = await mkdtemp(join(await realpath(tmpdir()), prefix));
  const port = await localPort();
  let relayPort = await localPort();
  while (relayPort === port) relayPort = await localPort();
  const origin = 'http://127.0.0.1:' + port;
  const request = createClient(origin);
  const server = start('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(repo, 'serve.ps1'),
    '-Port', String(port), '-RelayPort', String(relayPort), '-ProjectsStatePath', join(temp, 'projects.json'),
    '-StagingStatePath', join(temp, 'staging.json'), '-ComputeStatePath', join(temp, 'compute.json'), ...extraArgs,
  ]);
  await waitFor(async () => {
    if (!server.logs.includes('Kiln Cloud at http://127.0.0.1:')) return false;
    try { return await request('/api/compute/overview'); }
    catch (error) {
      if (error instanceof TypeError) return false;
      throw error;
    }
  }, [server], 'starting the isolated Kiln server');
  const relayOrigin = 'http://127.0.0.1:' + relayPort;
  await waitFor(async () => {
    try { return (await fetch(relayOrigin + '/health', { signal: AbortSignal.timeout(2000) })).ok; }
    catch { return false; }
  }, [server], 'starting the instance relay');
  return { temp, port, relayPort, origin, relayOrigin, request, server };
}

module.exports = { repo, localPort, start, waitFor, createClient, startKiln, delay };
