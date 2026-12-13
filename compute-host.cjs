'use strict';

// Runs Kiln server instances as Docker containers on this device. The coordinator sends the desired state
// with every claim reply; this module makes Docker match it, reports what is actually running, runs
// commands, and carries visitor traffic from the Kiln relay to each container's loopback port.

const { execFile } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');

// Kept in step with $script:KilnInstanceImages in compute-instances.ps1. The device trusts only this list,
// so a coordinator cannot make it run other images or other start commands.
const IMAGES = new Map([
  ['ubuntu:24.04', ['sleep', 'infinity']],
  ['debian:12', ['sleep', 'infinity']],
  ['nginx:alpine', null],
  ['httpd:alpine', null],
  ['node:22-alpine', ['sleep', 'infinity']],
  ['python:3.13-slim', ['python', '-m', 'http.server', '8000']],
  ['redis:7-alpine', null],
]);
const CAPABILITIES = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID', 'NET_BIND_SERVICE', 'KILL'];
const MAX_OUTPUT_CHARS = 40_000;
const MAX_PROXY_BODY = 8 * 1024 * 1024;
const RETRY_FAILED_MS = 30_000;
const STATS_EVERY = 3;
const instancePattern = /^i-[0-9a-f]{16}$/;
const commandPattern = /^cmd-[0-9a-f]{16}$/;
const networkPattern = /^kiln-[a-z][a-z0-9-]{0,62}$/;
const namePattern = /^[a-z0-9][a-z0-9-]{0,39}$/;

function docker(args, { timeoutMs = 60_000, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else resolve({ stdout, stderr });
    });
  });
}

async function detectDocker() {
  try {
    const { stdout } = await docker(['version', '--format', '{{.Server.Version}}|{{.Server.Os}}'], { timeoutMs: 15_000 });
    const [version, os] = stdout.trim().split('|');
    if (os !== 'linux') return { ok: false, reason: 'Docker must run Linux containers.' };
    return { ok: true, version };
  } catch {
    return { ok: false, reason: 'Docker is not installed or not running.' };
  }
}

function cleanText(text) {
  // Strip terminal colour codes and control characters other than tab and newline.
  const plain = String(text || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  if (plain.length <= MAX_OUTPUT_CHARS) return { text: plain, truncated: false };
  return { text: plain.slice(plain.length - MAX_OUTPUT_CHARS), truncated: true };
}

function shortError(error) {
  const detail = String(error?.stderr || error?.message || 'Docker failed.').trim().split('\n').pop();
  return detail.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 380);
}

function parsePercent(value) {
  const number = Number.parseFloat(String(value).replace('%', ''));
  return Number.isFinite(number) && number >= 0 ? Math.min(number, 25600) : null;
}

function parseMiB(value) {
  const match = /^([0-9.]+)\s*([KMGT]?i?B)/i.exec(String(value).trim());
  if (!match) return null;
  const amount = Number.parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  const scale = { B: 1 / 1048576, KB: 1 / 1024, KIB: 1 / 1024, MB: 1, MIB: 1, GB: 1024, GIB: 1024, TB: 1048576, TIB: 1048576 }[unit];
  return scale === undefined ? null : Math.round(amount * scale * 10) / 10;
}

class InstanceHost {
  constructor({ deviceId, log }) {
    this.deviceId = deviceId;
    this.log = log;
    this.desired = new Map();
    this.ports = new Map(); // instanceId -> host port on 127.0.0.1
    this.failures = new Map(); // instanceId -> { at, message }
    this.applied = new Map(); // instanceId -> reboot count already applied
    this.busy = new Map(); // instanceId -> promise for a pull or create in progress
    this.runningCommands = new Set();
    this.reconciling = null;
    this.rounds = 0;
    this.stats = new Map();
    this.networks = new Set();
  }

  containerName(id) { return `kiln-${id}`; }

  validInstance(item) {
    return item && instancePattern.test(item.id) && IMAGES.has(item.image) && namePattern.test(item.name) &&
      ['running', 'stopped', 'terminated'].includes(item.desired) && networkPattern.test(item.network) &&
      Number.isInteger(item.vcpus) && item.vcpus >= 1 && item.vcpus <= 64 &&
      Number.isInteger(item.memoryMiB) && item.memoryMiB >= 256 && item.memoryMiB <= 262144 &&
      (item.port === null || (Number.isInteger(item.port) && item.port >= 1 && item.port <= 65535)) &&
      Number.isInteger(item.rebootCount) && item.rebootCount >= 0;
  }

  setDesired(list) {
    if (!Array.isArray(list)) return false;
    const next = new Map();
    for (const item of list) {
      if (!this.validInstance(item)) return false;
      next.set(item.id, item);
      if (!this.applied.has(item.id)) this.applied.set(item.id, item.rebootCount);
    }
    this.desired = next;
    return true;
  }

  async listContainers() {
    const { stdout } = await docker(['ps', '-a', '--filter', 'label=kiln.managed=1', '--format',
      '{{.Names}}|{{.State}}|{{.Label "kiln.instance"}}|{{.Label "kiln.device"}}'], { timeoutMs: 20_000 });
    const containers = new Map();
    for (const line of stdout.split('\n')) {
      const [name, state, instanceId, deviceId] = line.trim().split('|');
      if (name && instancePattern.test(instanceId || '')) containers.set(instanceId, { name, state, deviceId });
    }
    return containers;
  }

  async ensureNetwork(network) {
    if (this.networks.has(network)) return;
    try { await docker(['network', 'inspect', network], { timeoutMs: 15_000 }); }
    catch { await docker(['network', 'create', '--label', 'kiln.managed=1', network], { timeoutMs: 30_000 }); }
    this.networks.add(network);
  }

  async create(item) {
    const name = this.containerName(item.id);
    try { await docker(['image', 'inspect', item.image], { timeoutMs: 15_000 }); }
    catch {
      this.log(`Downloading ${item.image} for ${item.name}.`);
      await docker(['pull', item.image], { timeoutMs: 15 * 60_000 });
    }
    await this.ensureNetwork(item.network);
    const args = ['run', '-d', '--name', name,
      '--label', 'kiln.managed=1', '--label', `kiln.instance=${item.id}`, '--label', `kiln.device=${this.deviceId}`,
      // The alias lets instances in the same pool reach each other by name, like private DNS.
      '--hostname', item.name, '--network', item.network, '--network-alias', item.name,
      '--cpus', String(item.vcpus), '--memory', `${item.memoryMiB}m`, '--memory-swap', `${item.memoryMiB}m`,
      '--pids-limit', '512', '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
      ...CAPABILITIES.flatMap(cap => ['--cap-add', cap]), '--restart', 'no'];
    if (item.port) args.push('-p', `127.0.0.1::${item.port}`);
    args.push(item.image, ...(IMAGES.get(item.image) || []));
    await docker(args, { timeoutMs: 120_000 });
    this.log(`Started instance ${item.name} (${item.image}).`);
  }

  async hostPort(item, name) {
    if (!item.port) return null;
    try {
      const { stdout } = await docker(['port', name, `${item.port}/tcp`], { timeoutMs: 10_000 });
      const match = /127\.0\.0\.1:(\d+)/.exec(stdout);
      return match ? Number(match[1]) : null;
    } catch { return null; }
  }

  async refreshStats() {
    const names = [...this.desired.values()].filter(item => item.desired === 'running').map(item => this.containerName(item.id));
    if (!names.length) return;
    try {
      const { stdout } = await docker(['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}', ...names], { timeoutMs: 20_000 });
      for (const line of stdout.split('\n')) {
        const [name, cpu, memory] = line.trim().split('|');
        if (name) this.stats.set(name, { cpuPercent: parsePercent(cpu), memoryUsedMiB: parseMiB((memory || '').split('/')[0]) });
      }
    } catch { /* Stats are optional. */ }
  }

  // Makes Docker match the desired list and returns one report per desired instance.
  reconcile() {
    if (!this.reconciling) {
      this.reconciling = this.reconcileOnce().finally(() => { this.reconciling = null; });
    }
    return this.reconciling;
  }

  async reconcileOnce() {
    const containers = await this.listContainers();
    // Containers this device made for instances the coordinator no longer lists are removed.
    for (const [instanceId, container] of containers) {
      if (container.deviceId === this.deviceId && !this.desired.has(instanceId) && !this.busy.has(instanceId)) {
        await docker(['rm', '-f', container.name], { timeoutMs: 60_000 }).catch(() => {});
        this.ports.delete(instanceId);
        this.log(`Removed container ${container.name}.`);
      }
    }

    const reports = [];
    for (const item of this.desired.values()) {
      const name = this.containerName(item.id);
      const container = containers.get(item.id);
      const report = { id: item.id, state: 'missing' };
      reports.push(report);
      if (container && container.deviceId !== this.deviceId) {
        report.state = 'failed';
        report.error = 'A container for this instance belongs to another device registration.';
        continue;
      }
      if (this.busy.has(item.id)) {
        report.state = 'starting';
        continue;
      }
      try {
        if (item.desired === 'terminated') {
          if (container) {
            await docker(['rm', '-f', name], { timeoutMs: 60_000 });
            this.log(`Terminated instance ${item.name}.`);
          }
          this.ports.delete(item.id);
          report.state = 'missing';
          continue;
        }
        if (item.desired === 'stopped') {
          if (container && container.state === 'running') {
            await docker(['stop', '-t', '10', name], { timeoutMs: 60_000 });
            this.log(`Stopped instance ${item.name}.`);
          }
          this.ports.delete(item.id);
          report.state = container ? 'stopped' : 'missing';
          continue;
        }
        // Desired running.
        const failure = this.failures.get(item.id);
        if (failure && Date.now() - failure.at < RETRY_FAILED_MS) {
          report.state = 'failed';
          report.error = failure.message;
          continue;
        }
        if (!container) {
          report.state = 'starting';
          const task = this.create(item)
            .then(() => { this.failures.delete(item.id); this.applied.set(item.id, item.rebootCount); })
            .catch(error => {
              this.failures.set(item.id, { at: Date.now(), message: shortError(error) });
              this.log(`Instance ${item.name} could not start: ${shortError(error)}`);
            })
            .finally(() => this.busy.delete(item.id));
          this.busy.set(item.id, task);
          continue;
        }
        if (container.state !== 'running') {
          await docker(['start', name], { timeoutMs: 60_000 });
          this.applied.set(item.id, item.rebootCount);
          this.log(`Started instance ${item.name}.`);
        } else if (item.rebootCount > (this.applied.get(item.id) ?? item.rebootCount)) {
          await docker(['restart', '-t', '10', name], { timeoutMs: 90_000 });
          this.applied.set(item.id, item.rebootCount);
          this.log(`Rebooted instance ${item.name}.`);
        }
        this.failures.delete(item.id);
        const port = await this.hostPort(item, name);
        if (port) this.ports.set(item.id, port);
        report.state = 'running';
        const stats = this.stats.get(name);
        if (stats) Object.assign(report, stats);
      } catch (error) {
        this.failures.set(item.id, { at: Date.now(), message: shortError(error) });
        report.state = 'failed';
        report.error = shortError(error);
      }
    }
    this.rounds += 1;
    if (this.rounds % STATS_EVERY === 1) this.refreshStats();
    return reports;
  }

  validCommand(command) {
    return command && commandPattern.test(command.id) && instancePattern.test(command.instanceId) &&
      ['exec', 'logs', 'user-data'].includes(command.type) &&
      (command.type === 'logs' || (typeof command.command === 'string' && command.command.length <= 20_000)) &&
      Number.isInteger(command.timeoutSeconds) && command.timeoutSeconds >= 1 && command.timeoutSeconds <= 900;
  }

  // Runs one command and resolves with the result body for worker/command-result.
  async runCommand(command) {
    const name = this.containerName(command.instanceId);
    const timeoutMs = command.timeoutSeconds * 1000;
    const args = command.type === 'logs'
      ? ['logs', '--tail', '200', name]
      : ['exec', name, 'sh', '-c', command.command];
    try {
      const { stdout, stderr } = await docker(args, { timeoutMs, maxBuffer: 8 * 1024 * 1024 });
      const output = cleanText(stdout + (stderr ? (stdout && !stdout.endsWith('\n') ? '\n' : '') + stderr : ''));
      return { commandId: command.id, exitCode: 0, output: output.text, truncated: output.truncated };
    } catch (error) {
      const output = cleanText((error.stdout || '') + (error.stderr || ''));
      if (error.killed || error.signal) {
        return { commandId: command.id, exitCode: null, output: output.text, truncated: output.truncated, error: `The command ran longer than ${command.timeoutSeconds} seconds and was stopped.` };
      }
      if (typeof error.code === 'number') {
        return { commandId: command.id, exitCode: error.code, output: output.text, truncated: output.truncated };
      }
      return { commandId: command.id, exitCode: null, output: output.text, truncated: output.truncated, error: shortError(error) };
    }
  }

  // Forwards one relayed request to the container and resolves with the reply for /tunnel/respond.
  forward(request) {
    const port = this.ports.get(request.instanceId);
    if (!port) return Promise.resolve({ rid: request.rid, status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from('This instance has no reachable port on its device.').toString('base64') });
    return new Promise(resolve => {
      const headers = { ...(request.headers || {}), host: `127.0.0.1:${port}` };
      const body = Buffer.from(request.body || '', 'base64');
      if (body.length) headers['content-length'] = body.length;
      const upstream = http.request({ hostname: '127.0.0.1', port, method: request.method, path: request.path, headers, agent: false, timeout: 25_000 }, response => {
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_PROXY_BODY) upstream.destroy(new Error('too large'));
          else chunks.push(chunk);
        });
        response.on('end', () => {
          const outgoing = {};
          for (const [key, value] of Object.entries(response.headers)) outgoing[key] = value;
          resolve({ rid: request.rid, status: response.statusCode, headers: outgoing, body: Buffer.concat(chunks).toString('base64') });
        });
        response.on('error', () => resolve({ rid: request.rid, status: 502, headers: null, body: '' }));
      });
      upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
      upstream.on('error', error => resolve({
        rid: request.rid, status: error.message === 'too large' ? 502 : 504,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: Buffer.from(error.message === 'too large' ? 'The instance response exceeded 8 MiB.' : 'The instance did not answer.').toString('base64'),
      }));
      upstream.end(body);
    });
  }

  async stopAll() {
    const names = [...this.desired.values()].map(item => this.containerName(item.id));
    await Promise.allSettled(names.map(name => docker(['stop', '-t', '10', name], { timeoutMs: 30_000 })));
  }

  async removeDevice(deviceId) {
    try {
      const containers = await this.listContainers();
      for (const container of containers.values()) {
        if (container.deviceId === deviceId) await docker(['rm', '-f', container.name], { timeoutMs: 60_000 }).catch(() => {});
      }
    } catch { /* Docker may be unavailable; leftover containers carry kiln.managed=1 for manual cleanup. */ }
  }
}

// POST JSON to the relay tunnel. Used with long timeouts and large bodies.
function tunnelPost(base, path, body, token, { signal, timeoutMs }) {
  const url = new URL(path, base);
  const transport = url.protocol === 'https:' ? https : http;
  const payload = Buffer.from(JSON.stringify(body));
  const deadline = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST', agent: false, signal: signal ? AbortSignal.any([signal, deadline]) : deadline, rejectUnauthorized: true,
      headers: { 'content-type': 'application/json', 'content-length': payload.length, authorization: `Bearer ${token}` },
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) request.destroy(new Error('Relay response too large.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(`Relay returned HTTP ${response.statusCode}.`);
          error.status = response.statusCode;
          return reject(error);
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('Relay returned an unreadable reply.')); }
      });
    });
    request.on('error', reject);
    request.end(payload);
  });
}

module.exports = { InstanceHost, detectDocker, tunnelPost, IMAGES, cleanText, parseMiB };
