(() => {
  'use strict';

  const roles = ['developer', 'approver', 'operator'];
  const presets = ['healthy', 'regression'];
  const outcomes = ['succeeded', 'denied', 'failed', 'unchanged'];
  const incidentActions = ['acknowledge', 'close'];
  const stagingMaxLine = 600;
  const maxLine = 2600;
  const recentCount = 8;
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const serviceNames = { objects: 'Object Vaults', functions: 'Functions', identities: 'Service Identities' };
  const commands = {
    help: { args: '[COMMAND]', maximum: 1, summary: 'List commands or show command usage.' },
    clear: { summary: 'Clear the transcript and keep the training role.' },
    actors: { summary: 'List the available training roles.' },
    use: { args: 'ROLE', minimum: 1, summary: 'Start a training session as developer, approver, or operator.' },
    whoami: { summary: 'Show the training role for this shell.' },
    status: { summary: 'Show the staging release, alert, and Bricks balance.' },
    resources: { summary: 'Inspect the resources and configuration in the active staging revision.' },
    alert: { summary: 'Show the health alert and the staging event that updated it.' },
    plans: { args: '[PLAN_ID]', maximum: 1, summary: 'List recent plans or inspect a plan and its changes.' },
    preview: { args: 'healthy|regression', minimum: 1, summary: 'Preview a release as the Developer.' },
    approve: { args: 'PLAN_ID', minimum: 1, summary: 'Approve a preview as the Approver.' },
    apply: { args: 'PLAN_ID', minimum: 1, summary: 'Deploy an approved plan as the Approver.' },
    run: { summary: 'Process a staging event as the Operator and show its checks.' },
    rollback: { summary: 'Restore the last healthy configuration as the Operator.' },
    logs: { args: '[RUN_ID]', maximum: 1, summary: 'List recent runs or show the checks for one run.' },
    audit: { args: '[OUTCOME]', maximum: 1, summary: 'Show recent actions. Outcomes include succeeded, denied, failed, and unchanged.' },
    bricks: { summary: 'Reconcile the practice balance and recent event charges.' },
    incidents: { args: '[INCIDENT_ID]', maximum: 1, summary: 'List recent incidents or inspect their evidence.' },
    incident: {
      args: 'acknowledge INCIDENT_ID | close INCIDENT_ID "NOTE"', minimum: 2, maximum: 3,
      summary: 'Acknowledge or close a verified incident as the Operator. Use a 3 to 240 character note for closure.',
    },
    project: { args: 'COMMAND [ARGUMENTS]', minimum: 1, maximum: 6, summary: 'Operate Shared Projects. Run project help for commands.' },
  };
  const projectCommands = {
    help: { args: '[COMMAND]', maximum: 1, summary: 'Show Shared Projects commands or usage.' },
    actors: { summary: 'List project training roles.' },
    regions: { summary: 'List regions and their identifiers.' },
    use: { args: 'ROLE', minimum: 1, summary: 'Start a Shared Projects training session.' },
    access: { summary: 'Show your permitted projects and access level.' },
    signout: { summary: 'End your Shared Projects session.' },
    select: { args: 'PROJECT_ID', minimum: 1, summary: 'Set the project for your next command.' },
    region: { args: 'REGION_ID', minimum: 1, summary: 'Set the region for your next command.' },
    status: { summary: 'Show the current project, region, and Bricks.' },
    vaults: { args: '[CURSOR]', maximum: 1, summary: 'List vaults in the current project and region.' },
    vault: { args: 'VAULT_ID [CURSOR]', minimum: 1, maximum: 2, summary: 'Show a vault, its version, labels, and object metadata.' },
    create: { args: 'NAME [REQUEST_KEY]', minimum: 1, maximum: 2, summary: 'Create a vault.' },
    labels: { args: 'VAULT_ID VERSION JSON_OBJECT [REQUEST_KEY]', minimum: 3, maximum: 4, summary: 'Set labels as a quoted JSON object.' },
    delete: { args: 'VAULT_ID VERSION [REQUEST_KEY]', minimum: 2, maximum: 3, summary: 'Remove an empty vault using its current version.' },
    put: { args: 'VAULT_ID KEY "TEXT" [REQUEST_KEY] [EXPECTED_VERSION]', minimum: 3, maximum: 5, summary: 'Write for 1 Brick. Use expected version 0 to require a new key.' },
    get: { args: 'VAULT_ID KEY', minimum: 2, summary: 'Read a text object.' },
    remove: { args: 'VAULT_ID KEY [REQUEST_KEY] [EXPECTED_VERSION]', minimum: 2, maximum: 4, summary: 'Remove an object, optionally requiring its current version.' },
    audit: { summary: 'Show recent project audit events.' },
    bricks: { summary: 'Reconcile the project balance and recent charges.' },
  };

  class UsageError extends Error {}
  class ApiError extends Error {
    constructor(message, status = 0, requestId = '') {
      super(message);
      this.status = status;
      this.requestId = requestId;
    }
  }

  function tokenize(line) {
    const limit = /^\s*project(?:[ \t]|$)/i.test(line) ? maxLine : stagingMaxLine;
    if (line.length > limit || /[\x00-\x08\x0a-\x1f\x7f]/.test(line)) {
      throw new UsageError(`Enter one line of up to ${limit} characters.`);
    }
    const words = [];
    let word = '';
    let started = false;
    let quote = '';
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      if (quote) {
        const next = line[index + 1];
        if (character === quote) quote = '';
        else if (character === '\\' && (next === quote || next === '\\')) word += line[++index];
        else word += character;
      } else if (character === '"' || character === "'") {
        quote = character;
        started = true;
      } else if (character === ' ' || character === '\t') {
        if (started) words.push(word);
        word = '';
        started = false;
      } else {
        word += character;
        started = true;
      }
    }
    if (quote) throw new UsageError('Close the quoted argument before running the command.');
    if (started) words.push(word);
    return words;
  }

  const usage = name => [name, commands[name].args].filter(Boolean).join(' ');
  const projectUsage = name => ['project', name, projectCommands[name].args].filter(Boolean).join(' ');
  const result = (text, exitCode = 0) => ({ text, exitCode });
  const recent = (records, empty, describe) => records.length
    ? records.slice(0, recentCount).map(describe).join('\n') + (records.length > recentCount ? `\nShowing ${recentCount} of ${records.length} records.` : '')
    : empty;
  const checkId = (value, prefix) => {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(value) || !value.startsWith(`${prefix}-`)) {
      throw new UsageError(`Enter a ${prefix} ID from the lab.`);
    }
    return value;
  };
  const scopeId = (value, label) => {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(value)) throw new UsageError(`Enter a ${label} ID.`);
    return value;
  };

  function versionNumber(value) {
    const version = Number(value);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(version)) throw new UsageError('Use the current numeric vault version.');
    return version;
  }

  function objectPrecondition(value, createOnly = false) {
    if (value === undefined) return {};
    if (createOnly && value === '0') return { expectedVersion: 0 };
    return { expectedVersion: versionNumber(value) };
  }

  function parseLabels(value) {
    try {
      const labels = JSON.parse(value);
      if (labels && typeof labels === 'object' && !Array.isArray(labels) && Object.values(labels).every(item => typeof item === 'string')) {
        return labels;
      }
    } catch {
      // Show the same usage message for invalid JSON and unsupported values.
    }
    throw new UsageError('Quote a JSON object containing label names and string values.');
  }

  function describeVault(vault) {
    return `${vault.id} · ${vault.name} · version ${vault.version} · ${vault.objectCount} objects`;
  }

  const describeObject = object => `${object.key} · version ${object.version} · ${object.size} bytes`;
  const describeWallet = wallet => `${wallet.balance} Bricks available · ${wallet.spent} spent · ${wallet.grant} granted`;
  const page = (records, empty, describe, cursor) => [
    records.length ? records.map(describe).join('\n') : empty,
    cursor && `Next cursor · ${cursor}`,
  ].filter(Boolean).join('\n');

  async function sendRequest(base, path, body, accessToken, label) {
    if (location.protocol === 'file:') throw new ApiError('Open Kiln Shell from the running Kiln server.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const headers = { Accept: 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const options = { headers, signal: controller.signal, mode: 'same-origin', redirect: 'error', credentials: 'omit', cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.method = 'POST';
      options.body = JSON.stringify(body);
    }
    try {
      const response = await fetch(`${base}${path}`, options);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message = typeof data?.error === 'string' ? data.error : `The ${label} server rejected the request.`;
        throw new ApiError(message, response.status, data?.requestId);
      }
      if (!data || typeof data !== 'object') throw new ApiError(`The ${label} server returned an unreadable response.`);
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) throw new ApiError(`The ${label} server timed out. Check status before retrying a change.`);
      throw new ApiError(`The ${label} server could not be reached. Open Kiln Shell from the running Kiln server.`);
    } finally {
      clearTimeout(timeout);
    }
  }

  function time(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? dateFormat.format(date) : '';
  }

  function planDetails(plan) {
    return [
      `${plan.id} · ${plan.name} · ${plan.status}`,
      `Base revision ${plan.baseRevision} · ${plan.bricksPerRun} Bricks per event`,
      ...plan.diff.map(change => `  ${change.path} · ${change.before} → ${change.after}`),
      ...(plan.appliedRevision ? [`Deployed to revision ${plan.appliedRevision}.`] : []),
    ].join('\n');
  }

  function runDetails(run) {
    return [
      `${run.id} · ${run.outcome} · revision ${run.revision} · ${time(run.at)}`,
      ...run.checks.map(check => `  ${serviceNames[check.serviceId] || check.serviceId} · ${check.status} · ${check.message}`),
      `${run.bricksCharged} Bricks charged · ${run.balanceAfter} Bricks available`,
    ].join('\n');
  }

  function incidentDetails(incident) {
    return [
      `${incident.id} · ${incident.status} · ${incident.title}`,
      `Impact · ${incident.impact}`,
      `Opened · revision ${incident.openedRevision} · ${incident.openedRunId} · ${time(incident.openedAt)}`,
      `Failed events · ${incident.failureCount} · latest ${incident.lastFailedRunId}`,
      incident.acknowledgedAt && `Acknowledged · ${incident.acknowledgedBy} · ${time(incident.acknowledgedAt)}`,
      incident.recoveredRunId && `Recovery verified · revision ${incident.recoveredRevision} · ${incident.recoveredRunId} · ${time(incident.recoveredAt)}`,
      incident.closedAt && `Closed · ${incident.closedBy} · ${time(incident.closedAt)}`,
      incident.resolutionNote && `Resolution · ${incident.resolutionNote}`,
      incident.archivedAt && `Archived · ${time(incident.archivedAt)}`,
    ].filter(Boolean).join('\n');
  }

  function create() {
    let actor = null;
    let token = '';
    let busy = false;
    let projectMode = false;
    let projectSession = null;
    let projectId = 'sandbox';
    let region = 'cedar-reach';
    let projectIds = ['sandbox', 'staging'];
    let regionIds = ['cedar-reach'];
    let vaultIds = [];
    const known = { plans: [], runs: [], incidents: [] };
    const remember = (group, record) => {
      if (record?.id) known[group] = [record.id, ...known[group].filter(id => id !== record.id)].slice(0, recentCount);
    };

    async function api(path, body, requiresRole = true) {
      if (requiresRole && !token) throw new UsageError('Start with use developer, use approver, or use operator.');
      try {
        return await sendRequest('/api/staging/', path, body, requiresRole ? token : '', 'staging');
      } catch (error) {
        if (requiresRole && error.status === 401) {
          actor = null;
          token = '';
          throw new ApiError('Your training session ended. Start a new one with use ROLE.', error.status);
        }
        throw error;
      }
    }

    async function projectApi(path, body, requiresRole = true) {
      if (requiresRole && !projectSession) throw new UsageError('Start with project use ROLE.');
      try {
        return await sendRequest('/api/projects/v1/', path, body, requiresRole ? projectSession.token : '', 'projects');
      } catch (error) {
        if (requiresRole && error.status === 401) {
          projectSession = null;
          vaultIds = [];
          throw new ApiError('Your project session ended. Start a new one with project use ROLE.', error.status, error.requestId);
        }
        throw error;
      }
    }

    const scope = fields => ({ projectId, region, ...fields });
    const rememberVaults = records => {
      vaultIds = [...new Set([...records.map(vault => vault.id), ...vaultIds])].slice(0, 40);
    };

    async function projectOverview(cursor) {
      const data = await projectApi('overview', scope(cursor ? { cursor } : {}));
      rememberVaults(data.vaults);
      return data;
    }

    async function projectDirectory() {
      const data = await projectApi('actors', undefined, false);
      projectIds = data.projects.map(project => project.id);
      regionIds = data.regions.map(item => item.id);
      return data;
    }

    async function projectWrite(path, fields, suppliedKey, describe) {
      if (suppliedKey !== undefined && !/^[A-Za-z0-9_-]{16,80}$/.test(suppliedKey)) {
        throw new UsageError('Use a request key with 16 to 80 letters, digits, hyphens, or underscores.');
      }
      const requestKey = suppliedKey ?? crypto.randomUUID();
      try {
        const data = await projectApi(path, scope({ ...fields, requestKey }));
        if (data.vault) rememberVaults([data.vault]);
        return result([
          describe(data),
          data.replayed && 'Replayed the original result.',
          data.requestId && `Request ID · ${data.requestId}`,
          `Request key · ${requestKey}`,
        ].filter(Boolean).join('\n'));
      } catch (error) {
        if (error instanceof ApiError) error.requestKey = requestKey;
        throw error;
      }
    }

    const projectHandlers = {
      help: ([name]) => {
        if (name) {
          if (!Object.hasOwn(projectCommands, name)) throw new UsageError('Run project help for available commands.');
          return result(`${projectUsage(name)}\n${projectCommands[name].summary}`);
        }
        return result(['Shared Projects commands', ...Object.keys(projectCommands).map(command =>
          `  ${projectUsage(command)}\n    ${projectCommands[command].summary}`),
        'Retry a write with the same request key and arguments to reuse its result.'].join('\n'));
      },
      actors: async () => {
        const { actors } = await projectDirectory();
        return result(['Project training roles', ...actors.map(item => `  ${item.id} · ${item.name}`), 'Start with project use ROLE.'].join('\n'));
      },
      regions: async () => {
        const { regions } = await projectDirectory();
        return result(regions.map(item => `${item.id} · ${item.name}`).join('\n'));
      },
      use: async ([role]) => {
        const id = role.toLowerCase();
        if (!roles.includes(id)) throw new UsageError('Choose developer, approver, or operator.');
        const session = await projectApi('session', { actorId: id }, false);
        if (!/^[A-Za-z0-9_-]{43}$/.test(session.token) || session.actor?.id !== id || !Array.isArray(session.projects)) {
          throw new ApiError('The projects server did not issue a valid training session.');
        }
        const previous = projectSession;
        projectSession = session;
        projectId = session.projects.some(item => item.id === projectId) ? projectId : session.projects[0]?.id || 'sandbox';
        vaultIds = [];
        if (previous) {
          await sendRequest('/api/projects/v1/', 'signout', {}, previous.token, 'projects').catch(() => {});
        }
        return result(`Training as ${session.actor.name} · ${projectId} / ${region}. Run project access to review project access.`);
      },
      access: () => {
        if (!projectSession) throw new UsageError('Start with project use ROLE.');
        return result([`Project access · ${projectSession.actor.name}`, ...projectSession.projects.map(item =>
          `  ${item.id} · ${item.name} · ${item.access}`)].join('\n'));
      },
      signout: async () => {
        await projectApi('signout', {});
        projectSession = null;
        vaultIds = [];
        return result('Signed out of Shared Projects.');
      },
      select: ([id]) => {
        projectId = scopeId(id, 'project');
        vaultIds = [];
        return result(`Project selected · ${projectId}. Run project status to check access.`);
      },
      region: ([id]) => {
        region = scopeId(id, 'region');
        vaultIds = [];
        return result(`Region selected · ${region}. Run project status to check access.`);
      },
      status: async () => {
        const data = await projectOverview();
        return result([`${data.project.name} · ${data.region.name}`, `${data.actor.name} · ${data.project.access} access`,
          describeWallet(data.wallet)].join('\n'));
      },
      vaults: async ([cursor]) => {
        const data = await projectOverview(cursor);
        return result(page(data.vaults, 'This project has no vaults in the selected region.', describeVault, data.nextCursor));
      },
      vault: async ([id, cursor]) => {
        const data = await projectApi('vault/get', scope({ vaultId: checkId(id, 'vault'), ...(cursor ? { cursor } : {}) }));
        rememberVaults([data.vault]);
        return result([describeVault(data.vault), `Labels · ${JSON.stringify(data.vault.labels)}`,
          page(data.objects, 'This vault is empty.', describeObject, data.nextCursor)].join('\n'));
      },
      create: ([name, requestKey]) => projectWrite('vault/create', { name }, requestKey, data => describeVault(data.vault)),
      labels: ([id, version, value, requestKey]) => projectWrite('vault/update', {
        vaultId: checkId(id, 'vault'), expectedVersion: versionNumber(version), labels: parseLabels(value),
      }, requestKey, data => describeVault(data.vault)),
      delete: ([id, version, requestKey]) => projectWrite('vault/delete', {
        vaultId: checkId(id, 'vault'), expectedVersion: versionNumber(version),
      }, requestKey, data => {
        vaultIds = vaultIds.filter(item => item !== data.vaultId);
        return `${data.vaultId} · deleted`;
      }),
      put: ([id, key, content, requestKey, expectedVersion]) => projectWrite('object/put', {
        vaultId: checkId(id, 'vault'), key, content, ...objectPrecondition(expectedVersion, true),
      }, requestKey, data => [describeObject(data.object), describeWallet(data.wallet)].join('\n')),
      get: async ([id, key]) => {
        const { object } = await projectApi('object/get', scope({ vaultId: checkId(id, 'vault'), key }));
        const content = object.metadataOnly ? 'This imported object retains its metadata. Write a new version to add text content.' : object.content;
        return result(`${describeObject(object)}\n\n${content}`);
      },
      remove: ([id, key, requestKey, expectedVersion]) => projectWrite('object/delete', {
        vaultId: checkId(id, 'vault'), key, ...objectPrecondition(expectedVersion),
      }, requestKey, data => `${data.key} · deleted from ${data.vault.id}`),
      audit: async () => {
        const { audit } = await projectOverview();
        return result(recent(audit, 'There are no recent project audit events.', entry => [
          [time(entry.at), entry.actor?.name || entry.actor?.id || entry.actor, entry.action, entry.outcome, entry.targetId, entry.requestId].filter(Boolean).join(' · '),
          entry.reason && `  ${entry.reason}`,
        ].filter(Boolean).join('\n')));
      },
      bricks: async () => {
        const { wallet } = await projectOverview();
        return result(`${describeWallet(wallet)}\n${recent(wallet.ledger, 'There are no project charges yet.', entry =>
          [time(entry.at), entry.vaultId, `${entry.delta} Bricks`, entry.reason, entry.requestId].filter(Boolean).join(' · '))}`);
      },
    };

    async function overview() {
      const data = await api('overview');
      for (const group of Object.keys(known)) known[group] = (data[group] || []).slice(0, recentCount).map(item => item.id);
      return data;
    }

    function find(records, id, label) {
      const found = records.find(item => item.id === checkId(id, label));
      if (!found) throw new UsageError(`That ${label} is unavailable in the current records.`);
      return found;
    }

    const handlers = {
      help: ([name]) => {
        if (!name) {
          const list = Object.keys(commands).map(command => `  ${usage(command)}\n    ${commands[command].summary}`);
          return result(['Kiln Shell commands', ...list, 'Start with actors, then use a training role.'].join('\n'));
        }
        if (!Object.hasOwn(commands, name)) throw new UsageError('Unknown command. Run help for the available commands.');
        return result(`${usage(name)}\n${commands[name].summary}`);
      },
      clear: () => ({ ...result(''), clear: true }),
      actors: async () => {
        const data = await api('actors', undefined, false);
        return result(['Training roles', ...data.actors.map(item => `  ${item.id} · ${item.name}`), 'Select a role with use ROLE.'].join('\n'));
      },
      use: async ([role]) => {
        const id = role.toLowerCase();
        if (!roles.includes(id)) throw new UsageError('Choose developer, approver, or operator.');
        const session = await api('session', { actorId: id }, false);
        if (!/^[A-Za-z0-9_-]{43}$/.test(session.token) || session.actor?.id !== id || session.actor.role !== id) {
          throw new ApiError('The staging server did not issue a valid training session.');
        }
        actor = { id, name: session.actor.name, role: session.actor.role };
        token = session.token;
        return result(`Training session started as ${actor.name}. Run status to review staging.`);
      },
      whoami: () => result(actor ? `${actor.name} · ${actor.role}` : 'Choose a training role with use ROLE.'),
      status: async () => {
        const { project, activeRelease, alert, wallet, incidents = [] } = await overview();
        const unfinished = incidents.filter(item => ['open', 'acknowledged', 'recovered'].includes(item.status));
        return result([
          `${project.name} · ${project.regionName} · cycle ${project.cycle}`,
          `Role · ${actor.name}`,
          `Release · revision ${activeRelease.revision} · ${activeRelease.name}`,
          `Health alert · ${alert.status} · ${alert.message}`,
          `Bricks · ${wallet.balance} available · ${wallet.spent} spent`,
          `Unfinished incidents · ${unfinished.length}`,
        ].join('\n'));
      },
      resources: async () => {
        const { activeRelease } = await overview();
        return result([
          `Revision ${activeRelease.revision} · ${activeRelease.name}`,
          ...activeRelease.resources.map(resource =>
            `  ${serviceNames[resource.serviceId] || resource.serviceId} · ${resource.name}\n    ${resource.configuration}`),
        ].join('\n'));
      },
      alert: async () => {
        const { alert, runs } = await overview();
        const run = runs.find(entry => entry.id === alert.runId);
        return result([
          `Health alert · ${alert.status} · ${alert.message}`,
          run && `Updated by ${run.id} · revision ${run.revision} · ${time(alert.updatedAt)}`,
        ].filter(Boolean).join('\n'));
      },
      plans: async ([id]) => {
        const { plans } = await overview();
        return result(id ? planDetails(find(plans, id, 'plan')) : recent(plans, 'There are no release plans. The Developer can start with preview regression.',
          plan => `${plan.id} · ${plan.status} · base revision ${plan.baseRevision} · ${plan.name}`));
      },
      preview: async ([presetId]) => {
        if (!presets.includes(presetId)) throw new UsageError('Choose the healthy or regression preset.');
        const { plan } = await api('preview', { presetId });
        remember('plans', plan);
        return result(planDetails(plan));
      },
      approve: async ([id]) => {
        const { plan } = await api('approve', { planId: checkId(id, 'plan') });
        remember('plans', plan);
        return result(planDetails(plan));
      },
      apply: async ([id]) => {
        const { plan, deployment } = await api('apply', { planId: checkId(id, 'plan') });
        remember('plans', plan);
        return result(`${plan.id} · applied to revision ${deployment.revision} · ${deployment.name}`);
      },
      run: async () => {
        const { run, incident } = await api('run', {});
        remember('runs', run);
        remember('incidents', incident);
        const failed = run.outcome === 'failed';
        const text = failed ? `\nAlert triggered. Review incidents and logs ${run.id}.` : '';
        return result(runDetails(run) + text, failed ? 3 : 0);
      },
      rollback: async () => {
        const { deployment } = await api('rollback', {});
        return result(`Restored ${deployment.name} as revision ${deployment.revision}. Run a staging event to verify recovery.`);
      },
      logs: async ([id]) => {
        const { runs } = await overview();
        return result(id ? runDetails(find(runs, id, 'run')) : recent(runs, 'There are no staging events yet.',
          run => `${run.id} · ${run.outcome} · revision ${run.revision} · ${time(run.at)}`));
      },
      audit: async ([filter]) => {
        if (filter && !outcomes.includes(filter)) throw new UsageError('Choose succeeded, denied, failed, or unchanged.');
        const { audit } = await overview();
        const entries = filter ? audit.filter(entry => entry.outcome === filter) : audit;
        return result(recent(entries, 'There are no matching audit entries.', entry => [
          [time(entry.at), entry.actor, entry.action, entry.outcome, entry.incidentId || entry.runId || entry.planId].filter(Boolean).join(' · '),
          `  ${entry.reason}`,
        ].join('\n')));
      },
      bricks: async () => {
        const { wallet } = await overview();
        const summary = `${wallet.balance} Bricks available · ${wallet.spent} spent · ${wallet.grant} granted\n`;
        return result(summary + recent(wallet.ledger, 'There are no event charges yet.',
          entry => `${entry.runId} · ${entry.delta} Bricks · ${entry.balanceAfter} available · ${time(entry.at)}`));
      },
      incidents: async ([id]) => {
        const { incidents = [] } = await overview();
        return result(id ? incidentDetails(find(incidents, id, 'incident')) : recent(incidents, 'There are no recorded incidents.',
          incident => `${incident.id} · ${incident.status} · ${incident.title} · ${time(incident.openedAt)}`));
      },
      incident: async ([action, id, note]) => {
        const incidentId = checkId(id, 'incident');
        let data;
        if (action === 'acknowledge' && note === undefined) {
          data = await api('incidents/acknowledge', { incidentId });
        } else if (action === 'close' && note !== undefined) {
          const trimmed = note.trim();
          if (trimmed.length < 3 || trimmed.length > 240 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(trimmed)) {
            throw new UsageError('Enter a 3 to 240 character single-line resolution note in quotes.');
          }
          data = await api('incidents/close', { incidentId, note: trimmed });
        } else {
          throw new UsageError(`Usage\n  ${usage('incident')}`);
        }
        remember('incidents', data.incident);
        return result(incidentDetails(data.incident));
      },
      project: async ([word, ...args]) => {
        const name = word.toLowerCase();
        if (!Object.hasOwn(projectCommands, name)) throw new UsageError('Unknown project command. Run project help.');
        const { minimum = 0, maximum = minimum } = projectCommands[name];
        if (args.length < minimum || args.length > maximum) throw new UsageError(projectUsage(name));
        return projectHandlers[name](args);
      },
    };

    async function run(line) {
      if (busy) return result('Wait for the current command to finish.', 1);
      busy = true;
      const currentTokens = [token, projectSession?.token];
      const redact = value => [...currentTokens, token, projectSession?.token].filter(Boolean)
        .reduce((text, value) => text.replaceAll(value, '[redacted]'), value);
      try {
        const [word, ...args] = tokenize(String(line ?? ''));
        if (!word) return result('');
        const name = word.toLowerCase();
        if (!Object.hasOwn(commands, name)) throw new UsageError('Unknown command. Run help for the available commands.');
        if (name === 'project') projectMode = true;
        else if (name !== 'help' && name !== 'clear') projectMode = false;
        const { minimum = 0, maximum = minimum } = commands[name];
        if (args.length < minimum || args.length > maximum) throw new UsageError(`Usage\n  ${usage(name)}`);
        const output = await handlers[name](args);
        output.text = redact(output.text);
        return output;
      } catch (error) {
        if (error instanceof UsageError) return result(error.message, 2);
        if (!(error instanceof ApiError)) return result('Kiln received an unexpected response. Check status before retrying.', 1);
        const message = error.message.slice(0, 400).replace(/[\x00-\x1f\x7f]/g, ' ');
        const details = [error.status ? `HTTP ${error.status} · ${message}` : message,
          error.requestId && `Request ID · ${error.requestId}`, error.requestKey && `Request key · ${error.requestKey}`];
        return result(redact(details.filter(Boolean).join('\n')), 1);
      } finally {
        busy = false;
      }
    }

    function complete(line) {
      if (line.length > maxLine || /['"\r\n]/.test(line)) return [];
      const words = line.trimStart().split(/[ \t]+/);
      const prefix = words.pop().toLowerCase();
      const first = words[0]?.toLowerCase();
      if (first === 'project') {
        const [, command, ...args] = words;
        const options = {
          help: Object.keys(projectCommands), use: roles, select: projectIds, region: regionIds,
          vault: vaultIds, labels: vaultIds, delete: vaultIds, put: vaultIds, get: vaultIds, remove: vaultIds,
        };
        const candidates = command ? (!args.length && Object.hasOwn(options, command) ? options[command] : []) : Object.keys(projectCommands);
        return candidates.filter(candidate => candidate.startsWith(prefix)).map(candidate => {
          const needsAnother = command ? projectCommands[command].minimum > 1 : Boolean(projectCommands[candidate].args);
          return [...words, candidate].join(' ') + (needsAnother ? ' ' : '');
        });
      }
      const options = {
        help: Object.keys(commands),
        use: roles,
        preview: presets,
        approve: known.plans,
        apply: known.plans,
        plans: known.plans,
        logs: known.runs,
        audit: outcomes,
        incidents: known.incidents,
        incident: incidentActions,
      };
      let candidates = [];
      if (!words.length) candidates = Object.keys(commands);
      if (words.length === 1 && Object.hasOwn(options, first)) candidates = options[first];
      if (words.length === 2 && first === 'incident' && incidentActions.includes(words[1])) candidates = known.incidents;
      return candidates.filter(candidate => candidate.startsWith(prefix)).map(candidate => {
        const remaining = (!words.length && Boolean(commands[candidate].args)) ||
          (words.length === 1 && first === 'incident') || (words.length === 2 && first === 'incident' && words[1] === 'close');
        return [first, ...words.slice(1), candidate].filter(Boolean).join(' ') + (remaining ? ' ' : '');
      });
    }

    function getContext(line) {
      const isNeutral = line === undefined || /^(?:help|clear)(?:[ \t]|$)/i.test(line);
      const isProject = isNeutral ? projectMode : /^project(?:[ \t]|$)/i.test(line);
      const selectedActor = isProject ? projectSession?.actor : actor;
      return { actor: selectedActor ? { ...selectedActor } : null,
        scope: isProject ? `${projectId} / ${region}` : 'Staging / Cedar Reach' };
    }

    return { run, complete, getContext, getActor: () => actor ? { ...actor } : null };
  }

  window.KilnShellCommands = { create, maxLine };
})();
