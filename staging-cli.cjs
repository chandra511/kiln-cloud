'use strict';

const { request } = require('node:http');
const { parseArgs } = require('node:util');

const defaultUrl = 'http://127.0.0.1:8765';
const actors = new Set(['developer', 'approver', 'operator']);
const planId = /^[A-Za-z0-9_-]{1,100}$/;
const incidentId = /^incident-[0-9]{1,12}$/;
const commands = {
  actors: { method: 'GET', path: 'actors' },
  status: { method: 'GET', path: 'overview' },
  preview: { method: 'POST', path: 'preview', fields: { presetId: /^(healthy|regression)$/ } },
  approve: { method: 'POST', path: 'approve', fields: { planId } },
  apply: { method: 'POST', path: 'apply', fields: { planId } },
  run: { method: 'POST', path: 'run' },
  rollback: { method: 'POST', path: 'rollback' },
  incidents: { method: 'GET', path: 'overview', result: 'incidents' },
  acknowledge: { method: 'POST', path: 'incidents/acknowledge', fields: { incidentId } },
  close: { method: 'POST', path: 'incidents/close', fields: { incidentId, note: /^[^\p{Cc}\u2028\u2029]{3,240}$/u } },
};

const usage = `Kiln Cloud staging release lab

Usage

  node staging-cli.cjs [--url ${defaultUrl}] actors
  node staging-cli.cjs [--url ${defaultUrl}] --actor ROLE COMMAND

Training roles

  developer, approver, operator

Commands

  actors                      List the local training roles
  status                      Show the shared staging state and audit trail
  preview healthy|regression  Preview a release as the developer
  approve PLAN_ID             Approve a plan as the approver
  apply PLAN_ID               Apply an approved plan as the approver
  run                         Run a staging event as the operator
  rollback                    Restore the previous healthy release as the operator
  incidents                   List incident records and recovery evidence
  acknowledge INCIDENT_ID     Acknowledge an incident as the operator
  close INCIDENT_ID "NOTE"    Close an acknowledged and recovered incident as the operator`;

function parsePort(value) {
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::([0-9]{1,5}))?\/?$/i.exec(value);
  const port = Number(match?.[1] ?? 80);
  if (!match || port < 1 || port > 65535) {
    throw new Error('Use a loopback HTTP origin such as http://127.0.0.1:8765.');
  }
  return port;
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      actor: { type: 'string' },
      url: { type: 'string', default: defaultUrl },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return null;

  const [command, ...args] = positionals;
  if (!Object.hasOwn(commands, command)) throw new Error('Choose a command listed in --help.');
  const operation = commands[command];
  const fields = Object.entries(operation.fields || {});
  if (args.length !== fields.length || fields.some(([, pattern], index) => !pattern.test(args[index].trim()))) {
    throw new Error(`Check the arguments for ${command} in --help.`);
  }
  if (command === 'actors' ? values.actor !== undefined : !actors.has(values.actor)) {
    throw new Error(command === 'actors' ? 'List actors without --actor.' : 'Choose --actor developer, approver, or operator.');
  }
  const body = operation.method === 'POST' ? Object.fromEntries(fields.map(([field], index) => [field, args[index].trim()])) : undefined;
  return { command, operation, body, actorId: values.actor, port: parsePort(values.url) };
}

function redact(text, token) {
  return token ? text.replaceAll(token, '[redacted]') : text;
}

function jsonRequest(port, method, path, { body, token } = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers = { Accept: 'application/json' };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = payload.length;
  }
  if (token) headers.Authorization = `Bearer ${token}`;

  return new Promise((resolve, reject) => {
    const client = request({
      host: '127.0.0.1', port, method, path: `/api/staging/${path}`, headers, agent: false,
      signal: AbortSignal.timeout(10000),
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) client.destroy(new Error('The release lab response exceeded the size limit.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch {
          reject(new Error(`The local release lab returned an unreadable response (HTTP ${response.statusCode}).`));
          return;
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(data);
        } else {
          const detail = typeof data?.error === 'string' ? data.error : data?.error?.message || data?.message;
          const safeDetail = typeof detail === 'string' ? detail.slice(0, 400).replace(/[\x00-\x1f\x7f]/g, ' ') : '';
          reject(new Error(`Release lab returned HTTP ${response.statusCode}.${safeDetail ? ` ${redact(safeDetail, token)}` : ''}`));
        }
      });
    });
    client.on('error', error => {
      if (error.name === 'AbortError') reject(new Error('The local release lab request timed out.'));
      else if (error.code === 'ECONNREFUSED') reject(new Error(`Start the Kiln server on port ${port}, then retry.`));
      else reject(error);
    });
    client.end(payload);
  });
}

async function main() {
  const settings = options();
  if (!settings) {
    console.log(usage);
    return;
  }
  const { command, operation, body, actorId, port } = settings;
  let token;
  if (command !== 'actors') {
    const session = await jsonRequest(port, 'POST', 'session', { body: { actorId } });
    if (typeof session?.token !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/.test(session.token)) {
      throw new Error('The local release lab did not issue a valid training session.');
    }
    token = session.token;
  }
  const result = await jsonRequest(port, operation.method, operation.path, { body, token });
  const output = operation.result ? { [operation.result]: result[operation.result] } : result;
  console.log(redact(JSON.stringify(output, null, 2), token));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
