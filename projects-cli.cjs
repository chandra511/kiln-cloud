'use strict';

const { randomUUID } = require('node:crypto');
const { request } = require('node:http');
const { parseArgs } = require('node:util');

const defaultUrl = 'http://127.0.0.1:8765';
const roles = ['developer', 'approver', 'operator'];
const requestKeyPattern = /^[A-Za-z0-9_-]{16,80}$/;
const scopeIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const commands = {
  actors: { public: true, path: 'actors', select: 'actors' },
  regions: { public: true, path: 'actors', select: 'regions' },
  access: { sessionOnly: true },
  status: { path: 'overview' },
  vaults: { path: 'overview', optional: ['cursor'], page: 'vaults' },
  vault: { path: 'vault/get', fields: ['vaultId'], optional: ['cursor'] },
  create: { path: 'vault/create', fields: ['name'], write: true },
  labels: { path: 'vault/update', fields: ['vaultId', 'expectedVersion', 'labels'], write: true },
  delete: { path: 'vault/delete', fields: ['vaultId', 'expectedVersion'], write: true },
  put: { path: 'object/put', fields: ['vaultId', 'key', 'content'], write: true },
  get: { path: 'object/get', fields: ['vaultId', 'key'] },
  remove: { path: 'object/delete', fields: ['vaultId', 'key'], write: true },
  audit: { path: 'overview', select: 'audit' },
  bricks: { path: 'overview', select: 'wallet' },
};

const usage = `Kiln Cloud Shared Projects

  node projects-cli.cjs [--url ${defaultUrl}] actors|regions
  node projects-cli.cjs [--url ${defaultUrl}] --actor ROLE COMMAND
  node projects-cli.cjs --actor ROLE --project ID --region ID [--request-key ID] COMMAND

  Roles          developer, approver, operator
  Project        Use --project to override your first permitted project
  Region         Defaults to cedar-reach

  actors                                List training roles
  regions                               List available regions
  access                                List your permitted projects
  status                                Show the project's vaults, Bricks, and audit
  vaults [CURSOR]                       List vaults and the next page cursor
  vault VAULT_ID [CURSOR]                Read a vault and list its objects
  create NAME                           Create a vault
  labels VAULT_ID VERSION JSON_OBJECT    Set labels from a quoted JSON object
  delete VAULT_ID VERSION               Delete an empty vault
  put VAULT_ID KEY "TEXT"                Write a text object for 1 Brick
  get VAULT_ID KEY                       Read a text object
  remove VAULT_ID KEY                    Remove a text object
  audit                                 Review recent project audit records
  bricks                                Review the Bricks balance and ledger

Successful commands print JSON. Errors print JSON to standard error.
Each scoped command starts and ends its own training session.
Retry a write with its original --request-key and arguments to reuse the result.
Use --expect-version with put or remove. Version 0 requires a new object key.`;

class ProjectError extends Error {
  constructor(message, code, status, requestId) {
    super(message);
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

const invalid = message => new ProjectError(message, 'INVALID_ARGUMENT');

function parsePort(value) {
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::([0-9]{1,5}))?\/?$/i.exec(value);
  const port = Number(match?.[1] ?? 80);
  if (!match || port < 1 || port > 65535) throw invalid('Use a loopback HTTP origin such as http://127.0.0.1:8765.');
  return port;
}

function parseField(field, value) {
  switch (field) {
    case 'vaultId':
      if (!/^vault-[A-Za-z0-9_-]{1,94}$/.test(value)) throw invalid('Enter a vault ID from the project.');
      return value;
    case 'expectedVersion': {
      const version = Number(value);
      if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(version)) throw invalid('Use the current numeric vault version.');
      return version;
    }
    case 'labels': {
      const labels = JSON.parse(value);
      if (!labels || typeof labels !== 'object' || Array.isArray(labels) || !Object.values(labels).every(item => typeof item === 'string')) {
        throw invalid('Quote a JSON object containing label names and string values.');
      }
      return labels;
    }
    case 'content':
      if (Buffer.byteLength(value, 'utf8') > 1024) throw invalid('Use a text object of at most 1,024 UTF-8 bytes.');
      return value;
    default:
      return value;
  }
}

function options() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        actor: { type: 'string' },
        project: { type: 'string' },
        region: { type: 'string' },
        'request-key': { type: 'string' },
        'expect-version': { type: 'string' },
        url: { type: 'string', default: defaultUrl },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    throw invalid('Check the options and arguments in --help.');
  }
  const { values, positionals: [name, ...args] } = parsed;
  if (values.help || name === 'help') return null;
  if (!Object.hasOwn(commands, name)) throw invalid('Choose a command listed in --help.');
  const operation = commands[name];
  const required = operation.fields || [];
  const fields = [...required, ...(operation.optional || [])];
  if (args.length < required.length || args.length > fields.length) throw invalid(`Check the arguments for ${name} in --help.`);
  if (operation.public && values.actor !== undefined) throw invalid('List roles and regions without --actor.');
  if (!operation.public && !roles.includes(values.actor)) throw invalid('Choose --actor developer, approver, or operator.');
  if ((operation.public || operation.sessionOnly) && (values.project !== undefined || values.region !== undefined)) {
    throw invalid('Use --project and --region with project-scoped commands.');
  }
  if (values.project !== undefined && !scopeIdPattern.test(values.project)) throw invalid('Enter a project ID.');
  if (values.region !== undefined && !scopeIdPattern.test(values.region)) throw invalid('Enter a region ID.');
  const suppliedKey = values['request-key'];
  if (suppliedKey !== undefined && (!operation.write || !requestKeyPattern.test(suppliedKey))) {
    throw invalid('Use --request-key only for a write, with 16 to 80 letters, digits, hyphens, or underscores.');
  }
  let body;
  try {
    body = Object.fromEntries(args.map((value, index) => [fields[index], parseField(fields[index], value)]));
    const expectedObjectVersion = values['expect-version'];
    if (expectedObjectVersion !== undefined) {
      if (name !== 'put' && name !== 'remove') throw invalid('Use --expect-version with put or remove.');
      body.expectedVersion = name === 'put' && expectedObjectVersion === '0' ? 0 : parseField('expectedVersion', expectedObjectVersion);
    }
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    throw invalid('Quote a JSON object containing label names and string values.');
  }
  return {
    operation, actorId: values.actor, port: parsePort(values.url), projectId: values.project,
    region: values.region ?? 'cedar-reach', requestKey: operation.write ? suppliedKey ?? randomUUID() : undefined, body,
  };
}

function jsonRequest(port, path, { body, token, timeout = 8000 } = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers = { Accept: 'application/json' };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = payload.length;
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const client = request({
      host: '127.0.0.1', port, method: payload ? 'POST' : 'GET', path: `/api/projects/v1/${path}`,
      headers, agent: false, signal: AbortSignal.timeout(timeout),
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) {
          client.destroy(new ProjectError('The projects response exceeded the size limit.', 'RESPONSE_TOO_LARGE'));
        } else chunks.push(chunk);
      });
      response.on('end', () => {
        let data;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          reject(new ProjectError('The projects server returned an unreadable response.', 'INVALID_RESPONSE', response.statusCode));
          return;
        }
        if (response.statusCode >= 200 && response.statusCode < 300 && data && typeof data === 'object') {
          resolve(data);
          return;
        }
        const detail = typeof data?.error === 'string' ? data.error : 'The projects server rejected the request.';
        reject(new ProjectError(detail, data?.code || 'REQUEST_FAILED', response.statusCode, data?.requestId));
      });
    });
    client.on('error', error => {
      if (error.name === 'AbortError') reject(new ProjectError('The projects API request timed out.', 'TIMEOUT'));
      else if (error.code === 'ECONNREFUSED') reject(new ProjectError(`Start the Kiln server on port ${port}, then retry.`, 'SERVER_UNAVAILABLE'));
      else reject(error);
    });
    client.end(payload);
  });
}

let token;
const redact = text => token ? text.replaceAll(token, '[redacted]') : text;

async function execute(settings) {
  const { operation, port, body, region, actorId, requestKey } = settings;
  if (operation.public) {
    const data = await jsonRequest(port, operation.path);
    return { [operation.select]: data[operation.select] };
  }
  const session = await jsonRequest(port, 'session', { body: { actorId } });
  if (!tokenPattern.test(session.token) || session.actor?.id !== actorId || !Array.isArray(session.projects)) {
    throw new ProjectError('The projects server did not issue a valid training session.', 'INVALID_SESSION');
  }
  token = session.token;
  try {
    if (operation.sessionOnly) return { actor: session.actor, projects: session.projects };
    const projectId = settings.projectId ?? session.projects[0]?.id;
    if (!projectId) throw new ProjectError('Choose a project with --project ID.', 'PROJECT_REQUIRED');
    const data = await jsonRequest(port, operation.path, {
      token, body: { projectId, region, ...body, ...(requestKey ? { requestKey } : {}) },
    });
    if (operation.page) return { [operation.page]: data[operation.page], nextCursor: data.nextCursor, requestId: data.requestId };
    if (operation.select) return { [operation.select]: data[operation.select], requestId: data.requestId };
    return requestKey ? { ...data, requestKey } : data;
  } catch (error) {
    if (requestKey) error.requestKey = requestKey;
    throw error;
  } finally {
    await jsonRequest(port, 'signout', { token, body: {}, timeout: 1500 }).catch(() => {});
  }
}

async function main() {
  const settings = options();
  if (!settings) {
    console.log(usage);
    return;
  }
  console.log(redact(JSON.stringify(await execute(settings), null, 2)));
}

main().catch(error => {
  const message = error instanceof ProjectError ? error.message.slice(0, 400).replace(/[\x00-\x1f\x7f]/g, ' ') : 'Kiln could not complete the request.';
  console.error(redact(JSON.stringify({
    error: message, code: error instanceof ProjectError ? error.code : 'CLIENT_ERROR',
    status: error.status, requestId: error.requestId, requestKey: error.requestKey,
  })));
  process.exitCode = error.code === 'INVALID_ARGUMENT' ? 2 : 1;
});
