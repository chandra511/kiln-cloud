'use strict';

const { lookup } = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const { isIP } = require('node:net');
const { availableParallelism, arch, platform, totalmem } = require('node:os');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { isMainThread, parentPort, Worker, workerData } = require('node:worker_threads');
const { runTask, MAX_LIMIT, MAX_RANGE_END, MAX_RANGE_SPAN } = require('./compute-task.js');

// The coordinator releases any job that runs longer than 15 minutes.
const MAX_RUNTIME_MS = 900_000;

const defaultOrigin = 'http://127.0.0.1:8765';

if (isMainThread) {
  main().catch(error => {
    console.error(`Compute worker stopped. ${error.message}`);
    process.exitCode = 1;
  });
} else {
  const start = performance.now();
  const primeCount = runTask(workerData);
  parentPort.postMessage({ primeCount, elapsedMs: Math.round(performance.now() - start) });
}

function isLoopback(address) {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

function isPrivate(address) {
  if (isLoopback(address)) return true;
  if (isIP(address) !== 4) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function parseOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter the worker URL shown in Connected compute.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password || !['/', '/compute-worker.html'].includes(url.pathname) || url.search || url.hash) {
    throw new Error('Use the coordinator origin or its compute-worker.html address.');
  }
  if (url.protocol === 'http:' && (host === 'localhost' || isLoopback(host))) return url;
  if (url.protocol === 'https:' && (!isIP(host) || isPrivate(host))) return url;
  throw new Error('Use loopback HTTP on this computer or a trusted HTTPS worker address on the private network.');
}

class HttpError extends Error {
  constructor(status) {
    super(`Coordinator returned HTTP ${status}.`);
    this.status = status;
  }
}

function postJson(origin, path, body, { token, signal, timeoutMs = 8000 } = {}) {
  const secure = origin.protocol === 'https:';
  const transport = secure ? https : http;
  const permittedAddress = secure ? isPrivate : isLoopback;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  headers['Content-Length'] = payload.length;
  const deadline = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const request = transport.request(new URL(`/api/compute/${path}`, origin), {
      method: 'POST', headers, agent: false, signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      rejectUnauthorized: true,
      autoSelectFamily: false,
      lookup(host, options, callback) {
        lookup(host, { family: 4 }, (error, address, family) => {
          if (error) callback(error);
          else if (!permittedAddress(address)) callback(new Error('Coordinator name resolved outside the allowed network.'));
          else if (options.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        });
      },
    }, response => {
      const status = response.statusCode;
      response.on('error', reject);
      if (status < 200 || status >= 300) {
        response.resume();
        reject(new HttpError(status));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size <= 32768) chunks.push(chunk);
        else request.destroy(new Error('Coordinator response exceeded the size limit.'));
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('Coordinator returned an unreadable response.')); }
      });
    });
    request.on('error', reject);
    request.end(payload);
  });
}

function parameters() {
  const { values } = parseArgs({ options: {
    url: { type: 'string', default: defaultOrigin }, name: { type: 'string' }, slots: { type: 'string' },
    kind: { type: 'string', default: 'desktop' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return null;
  const name = values.name?.trim();
  const logicalCores = Math.min(256, availableParallelism());
  const slots = Number(values.slots);
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Choose a 1–60 character device name with --name.');
  if (!/^[1-4]$/.test(values.slots || '') || slots > logicalCores) {
    throw new Error(`Set --slots to a whole number between 1 and ${Math.min(4, logicalCores)} for this device.`);
  }
  if (!['desktop', 'laptop'].includes(values.kind)) throw new Error('Set --kind to desktop or laptop.');
  return { origin: parseOrigin(values.url), name, slots, kind: values.kind, logicalCores };
}

async function readPairCode(session) {
  let code = process.env.KILN_PAIR_CODE;
  delete process.env.KILN_PAIR_CODE;
  if (code === undefined) {
    if (!process.stdin.isTTY) throw new Error('Run in an interactive terminal or supply KILN_PAIR_CODE to this process.');
    const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const terminal = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
    const interrupt = () => session.abort();
    terminal.once('SIGINT', interrupt);
    terminal.once('close', interrupt);
    process.stdout.write('Enter the pairing code (input hidden). ');
    try { code = await terminal.question('', { signal: session.signal }); }
    finally {
      terminal.removeListener('close', interrupt);
      terminal.close();
      process.stdout.write('\n');
    }
  }
  const normalized = code.replace(/[-\s]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(normalized)) throw new Error('Use the 12-character code from Pair a device.');
  return normalized;
}

function runInThread(task, signal) {
  const worker = new Worker(__filename, { workerData: task, env: {} });
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('The CPU thread stopped before returning a result.')));
  }).finally(async () => {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  });
}

function validLease(job) {
  if (typeof job?.id !== 'string' || job.id.length === 0 || job.id.length > 96
    || typeof job.leaseId !== 'string' || job.leaseId.length === 0 || job.leaseId.length > 96) return false;
  if (job.kind === 'prime-count') return Number.isInteger(job.limit) && job.limit >= 2 && job.limit <= MAX_LIMIT;
  return job.kind === 'prime-range' && Number.isSafeInteger(job.start) && Number.isSafeInteger(job.end)
    && job.start >= 0 && job.end >= job.start && job.end <= MAX_RANGE_END && job.end - job.start + 1 <= MAX_RANGE_SPAN;
}

function taskFor(job) {
  return job.kind === 'prime-range' ? { kind: job.kind, start: job.start, end: job.end } : { kind: job.kind, limit: job.limit };
}

function describe(job) {
  return job.kind === 'prime-range'
    ? `Counting primes from ${job.start.toLocaleString()} to ${job.end.toLocaleString()}.`
    : `Counting primes through ${job.limit.toLocaleString()}.`;
}

function transient(error) {
  return !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
}

async function awaitPoll(ms, signal) {
  try { await sleep(ms, undefined, { signal }); }
  catch (error) { if (!signal.aborted) throw error; }
}

async function main() {
  const settings = parameters();
  if (!settings) {
    console.log('Usage: node compute-desktop.cjs --name "My computer" --slots 1 [--kind desktop|laptop] [--url http://127.0.0.1:8765]');
    return;
  }
  const { origin, name, slots, kind, logicalCores } = settings;
  const session = new AbortController();
  const signal = session.signal;
  const active = new Map();
  let token;
  let failure;
  function stop() { session.abort(); }
  function fail(message) {
    if (signal.aborted) return;
    failure = message;
    stop();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  try {
    console.log(`Joining ${origin.origin} as ${name} with ${slots} CPU slot${slots === 1 ? '' : 's'}. Press Ctrl+C at any time to stop.`);
    const memoryGiB = Math.round(totalmem() / (1024 ** 3) * 100) / 100;
    const pairing = await postJson(origin, 'pair', {
      code: await readPairCode(session), name, slots, kind, logicalCores,
      platform: `${platform()} ${arch()} (Node.js)`, memoryGiB: memoryGiB >= 0.25 && memoryGiB <= 4096 ? memoryGiB : null,
    }, { signal });
    if (typeof pairing?.token !== 'string' || !/^[\w.-]{16,256}$/.test(pairing.token)) {
      throw new Error('The coordinator did not issue a valid worker session.');
    }
    token = pairing.token;
    const heartbeatMs = Math.min(10000, Math.max(2000, (Number(pairing.heartbeatSeconds) || 5) * 1000));
    const pool = pairing.projectId === 'sandbox' ? 'Sandbox project' : pairing.projectId === 'staging' ? 'Staging project' : 'Workshop device pool';
    console.log(`Paired to ${pool}. Waiting for work.`);

    function startJob(job) {
      const lease = new AbortController();
      // Heartbeats renew the lease while the thread runs, so only the coordinator's runtime limit applies.
      const budget = AbortSignal.timeout(MAX_RUNTIME_MS - 5000);
      const jobSignal = AbortSignal.any([lease.signal, signal, budget]);
      const entry = { lease, computing: true, done: null };
      active.set(job.leaseId, entry);
      entry.done = (async () => {
        try {
          console.log(describe(job));
          const result = await runInThread(taskFor(job), jobSignal);
          entry.computing = false;
          for (;;) {
            jobSignal.throwIfAborted();
            try {
              const reply = await postJson(origin, 'worker/result', {
                jobId: job.id, leaseId: job.leaseId, primeCount: result.primeCount, elapsedMs: result.elapsedMs,
              }, { token, signal: jobSignal });
              console.log(reply?.job?.status === 'completed'
                ? `Result accepted. ${result.primeCount.toLocaleString()} primes in ${result.elapsedMs} ms.`
                : 'The coordinator rejected the submitted result.');
              return;
            } catch (error) {
              if (error.status === 409 || error.status === 404) return;
              if (jobSignal.aborted || !transient(error)) throw error;
              await awaitPoll(1500, jobSignal);
            }
          }
        } catch (error) {
          if (signal.aborted || lease.signal.aborted) return;
          if (error.status === 401 || error.status === 403) fail('Device access was revoked. Pair again to reconnect.');
          else if (budget.aborted) console.log('The job reached the 15-minute runtime limit. The coordinator will handle retrying it.');
          else fail('A leased CPU job could not finish or report its result.');
        } finally { active.delete(job.leaseId); }
      })();
    }

    let connectionInterrupted = false;
    while (!signal.aborted) {
      try {
        const available = slots - active.size;
        for (let slot = 0; slot < Math.max(1, available); slot++) {
          const reply = await postJson(origin, 'worker/claim', available > 0 ? {} : { heartbeatOnly: true }, { token, signal });
          if (signal.aborted) break;
          if (Array.isArray(reply?.activeLeaseIds)) {
            for (const [id, entry] of active) {
              if (entry.computing && !reply.activeLeaseIds.includes(id)) entry.lease.abort();
            }
          }
          if (!reply?.job) break;
          if (available === 0 || active.size >= slots || !validLease(reply.job) || active.has(reply.job.leaseId)) {
            fail('The coordinator sent a lease outside this worker’s task or capacity limits.');
            break;
          }
          startJob(reply.job);
        }
        if (connectionInterrupted) console.log('Connected to the coordinator again.');
        connectionInterrupted = false;
      } catch (error) {
        if (signal.aborted) break;
        if (error.status === 401 || error.status === 403) fail('Device access was revoked. Pair again to reconnect.');
        else if (!transient(error)) fail(error.message);
        else if (!connectionInterrupted) {
          console.log('Coordinator temporarily unavailable. Retrying the connection.');
          connectionInterrupted = true;
        }
      }
      await awaitPoll(heartbeatMs, signal);
    }
  } catch (error) {
    if (!signal.aborted) {
      if (error.status === 400 || error.status === 401 || error.status === 403) throw new Error('Pairing was declined. Check the device name and generate a fresh code.');
      if (error.status === 409) throw new Error('The coordinator could not register another device. Check the device list.');
      if (error.code || error.cause) throw new Error('The coordinator connection failed. Check the worker URL and certificate trust.');
      throw error;
    }
  } finally {
    stop();
    await Promise.allSettled([...active.values()].map(entry => entry.done));
    if (token) {
      try { await postJson(origin, 'worker/disconnect', {}, { token, timeoutMs: 2500 }); }
      catch { /* The coordinator will expire remaining leases if it is unavailable. */ }
      token = undefined;
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  if (failure) throw new Error(failure);
  console.log('Disconnected. This process has stopped running jobs.');
}
