'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const workerAssets = new Set([
  '/',
  '/compute-worker.html',
  '/compute-worker.js',
  '/compute-worker.css',
  '/compute-task.js',
]);
const workerEndpoints = new Set([
  '/api/compute/pair',
  '/api/compute/worker/claim',
  '/api/compute/worker/result',
  '/api/compute/worker/disconnect',
  '/api/compute/worker/instances',
  '/api/compute/worker/command-result',
]);
// Devices that host instances reach the Kiln instance relay through these routes.
const tunnelEndpoints = new Set(['/tunnel/poll', '/tunnel/respond']);
const bodyLimits = {
  '/api/compute/worker/claim': 8192,
  '/api/compute/worker/instances': 32768,
  '/api/compute/worker/command-result': 98304,
  '/tunnel/poll': 4096,
  '/tunnel/respond': 12 * 1024 * 1024,
};
const responseHeaders = {
  'cache-control': 'no-store',
  'connection': 'close',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const maxBody = 4096;
const timeoutMs = 6000;
// Tunnel polls wait up to 25 seconds for visitor traffic, so tunnel connections may stay open longer.
const tunnelTimeoutMs = 40000;

function privateAddress(address) {
  if (net.isIP(address) !== 4) return false;
  const [first, second] = address.split('.').map(Number);
  return address === '127.0.0.1' || first === 10 ||
    (first === 192 && second === 168) || (first === 172 && second >= 16 && second <= 31);
}

function readPort(value, name) {
  if (!/^[0-9]{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(name + ' must be an integer from 1 to 65535.');
  }
  return Number(value);
}

function readOptions(argv) {
  const values = new Map();
  const flags = new Set(['--bind', '--port', '--pfx', '--workshop-port', '--hostname', '--relay-port']);
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flags.has(flag) || values.has(flag) || !value || value.startsWith('--')) {
      throw new Error('Use each supported option once and supply its value.');
    }
    values.set(flag, value);
  }

  const bind = values.get('--bind');
  if (!bind || !privateAddress(bind)) {
    throw new Error('Set --bind to 127.0.0.1 or an explicit private IPv4 address.');
  }
  const pfxPath = values.get('--pfx');
  if (!pfxPath) throw new Error('Set --pfx to the worker certificate and private key file.');

  const port = readPort(values.get('--port') ?? '8768', '--port');
  const workshopPort = readPort(values.get('--workshop-port') ?? '8765', '--workshop-port');
  if (port === workshopPort) throw new Error('Use separate worker and workshop ports.');
  const relayPort = readPort(values.get('--relay-port') ?? String(workshopPort <= 65525 ? workshopPort + 10 : workshopPort - 10), '--relay-port');

  const hostname = values.get('--hostname')?.toLowerCase();
  const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (hostname && (hostname.length > 253 || net.isIP(hostname) ||
      !hostname.split('.').every(label => dnsLabel.test(label)))) {
    throw new Error('Set --hostname to the DNS name on the worker certificate.');
  }
  const host = hostname || bind;
  const hosts = new Set([host + ':' + port]);
  if (port === 443) hosts.add(host);
  const origin = 'https://' + (port === 443 ? host : host + ':' + port);
  return { bind, port, pfxPath, workshopPort, relayPort, hosts, origin };
}

function headerValues(request, name) {
  const matches = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) matches.push(request.rawHeaders[index + 1]);
  }
  return matches;
}

function sendProblem(response, status, error, allowed) {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const json = JSON.stringify({ error });
  const headers = {
    ...responseHeaders,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(json),
  };
  if (allowed) headers.allow = allowed;
  response.writeHead(status, headers);
  response.end(json);
}

function relay(request, response, workshopPort, body, authorization) {
  const localHost = '127.0.0.1:' + workshopPort;
  const headers = { host: localHost, connection: 'close' };
  if (body) {
    headers.origin = 'http://' + localHost;
    headers['content-type'] = 'application/json';
    headers['content-length'] = body.length;
    if (authorization) headers.authorization = authorization;
  }
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: workshopPort,
    method: request.method,
    path: request.url === '/' ? '/compute-worker.html' : request.url,
    headers,
    agent: false,
  }, result => {
    const outgoing = { ...responseHeaders };
    for (const name of ['content-type', 'content-length', 'allow']) {
      if (result.headers[name]) outgoing[name] = result.headers[name];
    }
    response.writeHead(result.statusCode, outgoing);
    result.on('error', () => response.destroy());
    result.pipe(response);
  });

  upstream.setTimeout(timeoutMs, () => upstream.destroy());
  upstream.on('error', () => sendProblem(response, 502, 'The Kiln workshop is unavailable.'));
  response.on('close', () => upstream.destroy());
  upstream.end(body);
}

function relayTunnel(request, response, relayPort, body, authorization) {
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: relayPort,
    method: 'POST',
    path: request.url,
    headers: {
      host: '127.0.0.1:' + relayPort, connection: 'close', 'content-type': 'application/json',
      'content-length': body.length, authorization,
    },
    agent: false,
  }, result => {
    const outgoing = { ...responseHeaders };
    for (const name of ['content-type', 'content-length']) {
      if (result.headers[name]) outgoing[name] = result.headers[name];
    }
    response.writeHead(result.statusCode, outgoing);
    result.on('error', () => response.destroy());
    result.pipe(response);
  });
  upstream.setTimeout(tunnelTimeoutMs, () => upstream.destroy());
  upstream.on('error', () => sendProblem(response, 502, 'The Kiln instance relay is unavailable.'));
  response.on('close', () => upstream.destroy());
  upstream.end(body);
}

async function requestWorker(request, response, options) {
  const hosts = headerValues(request, 'host');
  if (hosts.length !== 1 || !options.hosts.has(hosts[0].toLowerCase())) {
    return sendProblem(response, 400, 'Open the worker using its configured HTTPS address.');
  }
  const asset = workerAssets.has(request.url);
  const tunnel = tunnelEndpoints.has(request.url);
  if (!asset && !tunnel && !workerEndpoints.has(request.url)) {
    return sendProblem(response, 404, 'This worker route was not found.');
  }
  const origins = headerValues(request, 'origin');
  if (origins.length > 1 || (origins.length === 1 && origins[0].toLowerCase() !== options.origin)) {
    return sendProblem(response, 403, 'Open the device worker from this Kiln address.');
  }

  if (asset) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return sendProblem(response, 405, 'Use GET or HEAD for worker files.', 'GET, HEAD');
    }
    const lengths = headerValues(request, 'content-length');
    if (lengths.length > 1 || lengths.some(length => length !== '0') ||
        headerValues(request, 'transfer-encoding').length) {
      return sendProblem(response, 400, 'Worker file requests do not use a body.');
    }
    return relay(request, response, options.workshopPort);
  }
  if (request.method !== 'POST') {
    return sendProblem(response, 405, 'Use POST for this worker endpoint.', 'POST');
  }

  const contentType = headerValues(request, 'content-type');
  if (contentType.length !== 1 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType[0])) {
    return sendProblem(response, 415, 'Send a JSON request.');
  }
  const contentLength = headerValues(request, 'content-length');
  if (contentLength.length !== 1 || !/^[0-9]{1,8}$/.test(contentLength[0]) ||
      headerValues(request, 'transfer-encoding').length) {
    return sendProblem(response, 400, 'Send a JSON body with one content length.');
  }
  const length = Number(contentLength[0]);
  const limit = bodyLimits[request.url] || maxBody;
  if (length < 2 || length > limit) {
    return sendProblem(response, 413, 'The compute request is too large for this route.');
  }
  const auth = headerValues(request, 'authorization');
  if (auth.length > 1 || (auth.length === 1 && !/^Bearer [A-Za-z0-9_-]{43}$/i.test(auth[0]))) {
    return sendProblem(response, 401, 'Pair this device to obtain a valid worker token.');
  }

  const parts = [];
  let received = 0;
  for await (const part of request) {
    received += part.length;
    if (received > length) return sendProblem(response, 400, 'Send the declared JSON body length.');
    parts.push(part);
  }
  if (received !== length) return sendProblem(response, 400, 'Send the declared JSON body length.');
  if (tunnel) {
    if (auth.length !== 1) return sendProblem(response, 401, 'Send the device token.');
    return relayTunnel(request, response, options.relayPort, Buffer.concat(parts, received), auth[0]);
  }
  return relay(request, response, options.workshopPort, Buffer.concat(parts, received), auth[0]);
}

function loadPfx(file) {
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size < 1 || info.size > 2097152) throw new Error('Invalid file size.');
    return fs.readFileSync(file);
  } catch {
    throw new Error('The worker PFX must be a readable file no larger than 2 MiB.');
  }
}

function startGateway(options) {
  let server;
  try {
    server = https.createServer({
      pfx: loadPfx(options.pfxPath),
      passphrase: process.env.KILN_WORKER_PFX_PASSWORD || '',
      minVersion: 'TLSv1.2',
      handshakeTimeout: timeoutMs,
      headersTimeout: timeoutMs,
      requestTimeout: tunnelTimeoutMs,
      connectionsCheckingInterval: 1000,
      maxHeaderSize: 8192,
    }, (request, response) => {
      requestWorker(request, response, options).catch(() => {
        sendProblem(response, 400, 'The worker request could not be read.');
      });
    });
  } catch (error) {
    if (error.message.startsWith('The worker PFX')) throw error;
    throw new Error('The worker certificate could not be opened. Check the PFX file and its password.');
  }
  server.maxConnections = 48;
  server.setTimeout(tunnelTimeoutMs, socket => socket.destroy());
  server.on('error', error => {
    process.stderr.write('Worker HTTPS listener could not start (' + (error.code || 'network error') + ').\n');
    process.exitCode = 1;
  });
  server.listen(options.port, options.bind, () => {
    process.stdout.write('Kiln device worker at ' + options.origin + '/compute-worker.html\n');
  });
}

const usage = 'node compute-gateway.cjs --bind <private IPv4> --pfx <file> [--port 8768] [--workshop-port 8765] [--relay-port <workshop port + 10>] [--hostname <certificate name>]';
if (process.argv.length === 3 && process.argv[2] === '--help') {
  process.stdout.write(usage + '\n');
} else {
  try {
    startGateway(readOptions(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(error.message + '\n' + usage + '\n');
    process.exitCode = 1;
  }
}
