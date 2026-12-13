'use strict';

// Kiln instance relay. Visitors open http://<instance-id>.localhost:<port>/ (or /i/<instance-id>/ on this port).
// With --lan-address, other devices on the private network open http://<lan address>:<port>/i/<instance-id>/.
// The LAN listener serves instance pages only: device tunnels stay on loopback and the HTTPS gateway.
// Each request waits in a queue for the device that hosts the instance. The device agent long-polls
// /tunnel/poll, forwards the request to the container on its own loopback port, and posts the reply to
// /tunnel/respond. Devices never accept inbound connections, so instances work behind home routers.

const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');

const MAX_REQUEST_BODY = 8 * 1024 * 1024;
const MAX_RESPONSE_BODY = 8 * 1024 * 1024;
const MAX_TUNNEL_BODY = 12 * 1024 * 1024;
const MAX_QUEUE = 64;
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_WAIT_MS = 25_000;
const AUTH_CACHE_MS = 10_000;
// A device counts as connected to the relay while it polled within this window.
const DEVICE_FRESH_MS = 40_000;
const BATCH = 8;
const instancePattern = /^i-[0-9a-f]{16}$/;
const hopHeaders = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'content-length', 'proxy-connection',
]);

function readOptions(argv) {
  const { values } = parseArgs({ args: argv, options: {
    port: { type: 'string' }, 'workshop-port': { type: 'string' }, bind: { type: 'string', default: '127.0.0.1' },
    'parent-pid': { type: 'string' }, 'lan-address': { type: 'string' },
  } });
  const parentPid = values['parent-pid'] === undefined ? null : Number(values['parent-pid']);
  if (parentPid !== null && (!Number.isInteger(parentPid) || parentPid < 1)) throw new Error('--parent-pid must be a process id.');
  const port = Number(values.port);
  const workshopPort = Number(values['workshop-port']);
  for (const [name, value] of [['--port', port], ['--workshop-port', workshopPort]]) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port from 1 to 65535.`);
  }
  if (values.bind !== '127.0.0.1') throw new Error('The relay listens on 127.0.0.1 only. Use compute-gateway.cjs for other devices.');
  const lanAddress = values['lan-address'] ?? null;
  if (lanAddress !== null && !isPrivateIPv4(lanAddress)) {
    throw new Error('--lan-address must be a private IPv4 address of this computer, such as 192.168.1.20.');
  }
  const secret = process.env.KILN_RELAY_SECRET;
  delete process.env.KILN_RELAY_SECRET;
  if (!secret || secret.length < 32) throw new Error('Start the relay from serve.ps1, which supplies its secret.');
  return { port, workshopPort, secret, parentPid, lanAddress };
}

function isPrivateIPv4(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(value));
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map(Number);
  if ([a, b, c, d].some(part => part > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Private-network visitors may only open instance pages. Tunnel and health routes stay on loopback, so
// device tokens never cross the network in plain HTTP.
function createLanListener(relay) {
  return http.createServer((request, response) => {
    if (/^\/i\/i-[0-9a-f]{16}(?:[/?]|$)/.test(request.url || '')) return relay.emit('request', request, response);
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    response.end('Open an instance at /i/<instance-id>/ on this address.');
  });
}

function createRelay({ workshopPort, secret, authorize: authorizeOverride }) {
  const devices = new Map(); // deviceId -> { queue, waiters, lastPollAt, pending: Map(rid -> entry) }
  const routes = new Map(); // instanceId -> deviceId
  const authCache = new Map(); // token -> { at, deviceId, instanceIds }

  function deviceState(deviceId) {
    let state = devices.get(deviceId);
    if (!state) {
      state = { queue: [], waiters: [], lastPollAt: 0, pending: new Map() };
      devices.set(deviceId, state);
    }
    return state;
  }

  function askWorkshop(token) {
    const payload = Buffer.from(JSON.stringify({ secret, token }));
    return new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1', port: workshopPort, path: '/api/compute/relay/authorize', method: 'POST', agent: false,
        headers: { host: `127.0.0.1:${workshopPort}`, 'content-type': 'application/json', 'content-length': payload.length },
        timeout: 5000,
      }, response => {
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > 65536) request.destroy(new Error('Authorization reply too large.'));
          else chunks.push(chunk);
        });
        response.on('end', () => {
          if (response.statusCode === 401) return resolve(null);
          if (response.statusCode !== 200) return reject(new Error(`Workshop returned ${response.statusCode}.`));
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ deviceId: data.deviceId, instanceIds: Array.isArray(data.instanceIds) ? data.instanceIds : [] });
          } catch { reject(new Error('Unreadable authorization reply.')); }
        });
      });
      request.on('timeout', () => request.destroy(new Error('Authorization timed out.')));
      request.on('error', reject);
      request.end(payload);
    });
  }

  async function authorize(token) {
    const cached = authCache.get(token);
    if (cached && Date.now() - cached.at < AUTH_CACHE_MS) return cached.result;
    const result = await (authorizeOverride || askWorkshop)(token);
    if (authCache.size > 512) authCache.clear();
    authCache.set(token, { at: Date.now(), result });
    if (result) {
      for (const [instanceId, deviceId] of routes) {
        if (deviceId === result.deviceId && !result.instanceIds.includes(instanceId)) routes.delete(instanceId);
      }
      for (const instanceId of result.instanceIds) {
        if (instancePattern.test(instanceId)) routes.set(instanceId, result.deviceId);
      }
    }
    return result;
  }

  function send(response, status, body, headers = {}) {
    if (response.headersSent || response.destroyed) return;
    const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers, 'content-length': data.length });
    response.end(data);
  }

  function sendJson(response, status, value) {
    send(response, status, JSON.stringify(value), { 'content-type': 'application/json; charset=utf-8' });
  }

  function page(response, status, title, message) {
    const escape = text => text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
    send(response, status, `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title>` +
      `<body style="font:16px system-ui;margin:3rem;max-width:40rem"><h1>${escape(title)}</h1><p>${escape(message)}</p>` +
      '<p style="color:#666">Kiln instance relay</p></body>', {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    });
  }

  function readBody(request, limit) {
    return new Promise((resolve, reject) => {
      const declared = Number(request.headers['content-length'] || 0);
      if (declared > limit) return reject(Object.assign(new Error('too large'), { status: 413 }));
      const chunks = [];
      let size = 0;
      request.on('data', chunk => {
        size += chunk.length;
        if (size > limit) {
          reject(Object.assign(new Error('too large'), { status: 413 }));
          request.destroy();
        } else chunks.push(chunk);
      });
      request.on('end', () => resolve(Buffer.concat(chunks)));
      request.on('error', reject);
    });
  }

  function bearer(request) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization || '');
    return match ? match[1] : null;
  }

  function flush(state) {
    while (state.waiters.length && state.queue.length) {
      const waiter = state.waiters.shift();
      clearTimeout(waiter.timer);
      const batch = state.queue.splice(0, BATCH);
      for (const item of batch) item.sentAt = Date.now();
      sendJson(waiter.response, 200, { requests: batch.map(item => item.wire) });
    }
  }

  async function handleTunnel(request, response, path) {
    if (request.method !== 'POST') return sendJson(response, 405, { error: 'Use POST for tunnel routes.' });
    const token = bearer(request);
    if (!token) return sendJson(response, 401, { error: 'Send the device token.' });
    let auth;
    try { auth = await authorize(token); }
    catch { return sendJson(response, 503, { error: 'The Kiln workshop is unavailable.' }); }
    if (!auth) return sendJson(response, 401, { error: 'This device token is not valid.' });
    const state = deviceState(auth.deviceId);
    state.lastPollAt = Date.now();

    if (path === '/tunnel/poll') {
      try { await readBody(request, 4096); } catch { return sendJson(response, 413, { error: 'Poll bodies must be small.' }); }
      // Only one waiting poll per device: a newer poll replaces an older one.
      for (const waiter of state.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        sendJson(waiter.response, 200, { requests: [] });
      }
      const waiter = { response, timer: null };
      waiter.timer = setTimeout(() => {
        state.waiters = state.waiters.filter(item => item !== waiter);
        sendJson(response, 200, { requests: [] });
      }, POLL_WAIT_MS);
      response.on('close', () => {
        clearTimeout(waiter.timer);
        state.waiters = state.waiters.filter(item => item !== waiter);
      });
      state.waiters.push(waiter);
      return flush(state);
    }

    if (path === '/tunnel/respond') {
      let reply;
      try { reply = JSON.parse((await readBody(request, MAX_TUNNEL_BODY)).toString('utf8')); }
      catch (error) { return sendJson(response, error.status || 400, { error: 'Send one JSON reply within 12 MiB.' }); }
      const entry = reply && typeof reply.rid === 'string' ? state.pending.get(reply.rid) : null;
      if (!entry) return sendJson(response, 404, { error: 'This request is no longer waiting.' });
      const status = Number(reply.status);
      let body;
      try { body = Buffer.from(typeof reply.body === 'string' ? reply.body : '', 'base64'); }
      catch { body = Buffer.alloc(0); }
      if (!Number.isInteger(status) || status < 100 || status > 599 || body.length > MAX_RESPONSE_BODY) {
        entry.finish(502, null, 'The instance returned a response the relay cannot pass on.');
      } else {
        entry.finish(status, reply.headers, body);
      }
      return sendJson(response, 200, { accepted: true });
    }
    return sendJson(response, 404, { error: 'This tunnel route was not found.' });
  }

  async function handleInstance(request, response, instanceId, path, prefix = '') {
    const deviceId = routes.get(instanceId);
    const state = deviceId ? devices.get(deviceId) : null;
    if (!state || Date.now() - state.lastPollAt > DEVICE_FRESH_MS) {
      return page(response, 502, 'Instance unreachable',
        'The device hosting this instance is not connected to Kiln right now, or the instance does not exist.');
    }
    if (state.queue.length >= MAX_QUEUE) {
      return page(response, 503, 'Instance busy', 'Too many requests are waiting for this device. Try again shortly.');
    }
    let body;
    try { body = await readBody(request, MAX_REQUEST_BODY); }
    catch { return page(response, 413, 'Request too large', 'Requests through the relay must fit within 8 MiB.'); }

    const headers = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (!hopHeaders.has(name)) headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    headers['x-forwarded-host'] = request.headers.host || '';
    headers['x-forwarded-proto'] = 'http';
    if (prefix) headers['x-forwarded-prefix'] = prefix;
    headers['x-forwarded-for'] = request.socket.remoteAddress || '';
    const rid = randomBytes(12).toString('hex');
    const wire = { rid, instanceId, method: request.method, path, headers, body: body.toString('base64') };

    await new Promise(resolve => {
      const entry = { wire, sentAt: 0 };
      const timer = setTimeout(() => entry.finish(504, null, 'The instance did not answer within 30 seconds.'), REQUEST_TIMEOUT_MS);
      entry.finish = (status, replyHeaders, payload) => {
        clearTimeout(timer);
        state.pending.delete(rid);
        state.queue = state.queue.filter(item => item !== entry);
        if (!replyHeaders) page(response, status, status === 504 ? 'Instance timed out' : 'Bad gateway', String(payload));
        else {
          const outgoing = { 'cache-control': 'no-store' };
          if (replyHeaders && typeof replyHeaders === 'object') {
            for (const [name, value] of Object.entries(replyHeaders)) {
              const key = name.toLowerCase();
              if (hopHeaders.has(key) || typeof value !== 'string' && !Array.isArray(value)) continue;
              outgoing[key] = value;
            }
          }
          if (response.headersSent || response.destroyed) return resolve();
          outgoing['content-length'] = payload.length;
          response.writeHead(status, outgoing);
          response.end(request.method === 'HEAD' ? undefined : payload);
        }
        resolve();
      };
      response.on('close', () => {
        if (state.pending.has(rid)) {
          clearTimeout(timer);
          state.pending.delete(rid);
          state.queue = state.queue.filter(item => item !== entry);
          resolve();
        }
      });
      state.pending.set(rid, entry);
      state.queue.push(entry);
      flush(state);
    });
  }

  return http.createServer((request, response) => {
    const url = request.url || '/';
    if (!url.startsWith('/')) return send(response, 400, 'Bad request');
    const host = String(request.headers.host || '').toLowerCase();
    const sub = /^(i-[0-9a-f]{16})\.localhost(?::\d+)?$/.exec(host);
    Promise.resolve().then(() => {
      if (sub) return handleInstance(request, response, sub[1], url);
      const prefixed = /^\/i\/(i-[0-9a-f]{16})(\/[^]*|\?[^]*)?$/.exec(url);
      if (prefixed) {
        const rest = prefixed[2] || '';
        // Relative links only resolve under the prefix when the address ends in a slash.
        if (!rest.startsWith('/')) {
          response.writeHead(308, { location: `/i/${prefixed[1]}/${rest}`, 'cache-control': 'no-store' });
          return response.end();
        }
        return handleInstance(request, response, prefixed[1], rest, `/i/${prefixed[1]}`);
      }
      if (url === '/tunnel/poll' || url === '/tunnel/respond') return handleTunnel(request, response, url);
      if (url === '/health') return sendJson(response, 200, { ok: true, devices: devices.size, routes: routes.size });
      return page(response, 404, 'Kiln instance relay', 'Open an instance at http://<instance-id>.localhost:<relay port>/.');
    }).catch(() => send(response, 500, 'The relay could not handle this request.'));
  });
}

if (require.main === module) {
  try {
    const options = readOptions(process.argv.slice(2));
    const server = createRelay(options);
    server.requestTimeout = 60_000;
    server.headersTimeout = 15_000;
    // A relay from a workshop that just stopped can hold the port for a few seconds, so retry briefly.
    const listen = (listener, address, required) => {
      let attempts = 0;
      listener.on('error', error => {
        if (error.code === 'EADDRINUSE' && ++attempts < 30) {
          setTimeout(() => listener.listen(options.port, address), 500);
          return;
        }
        if (!required) {
          console.error(`Instance relay could not listen on ${address}:${options.port} (${error.code || error.message}). Instances still open on this computer.`);
          return;
        }
        console.error(`Instance relay stopped. ${error.message}`);
        process.exit(1);
      });
      listener.on('listening', () => console.log(`Kiln instance relay listening on ${address}:${options.port}`));
      listener.listen(options.port, address);
    };
    listen(server, '127.0.0.1', true);
    if (options.lanAddress) {
      const lan = createLanListener(server);
      lan.requestTimeout = 60_000;
      lan.headersTimeout = 15_000;
      lan.maxConnections = 128;
      listen(lan, options.lanAddress, false);
    }
    // Exit with the workshop. serve.ps1 kills this process on a normal stop; this covers a crash.
    if (options.parentPid) {
      setInterval(() => {
        try { process.kill(options.parentPid, 0); }
        catch { process.exit(0); }
      }, 1000).unref();
    }
  } catch (error) {
    console.error(`Instance relay could not start. ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createRelay, createLanListener, isPrivateIPv4 };
