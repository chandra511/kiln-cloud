(function (root) {
  'use strict';

  const platform = typeof module === 'object' && module.exports ? require('./simulator.js') : root.KilnCloud;
  const services = platform.SERVICES;
  const regions = platform.REGIONS;
  const rates = platform.RATES;
  const servicesById = new Map(services.map(service => [service.id, service]));
  const regionsById = new Map(regions.map(region => [region.id, region.name]));
  const planOptions = servicesById.get('machines').fields.find(field => field.name === 'plan').options;
  const plans = new Map(planOptions.map(option => {
    const [name] = option.label.split(' · ');
    return [option.value, {
      name,
      vcpus: Number(option.label.match(/(\d+) vCPU/)?.[1]) || 0,
      memoryGiB: Number(option.label.match(/(\d+) GiB/)?.[1]) || 0,
    }];
  }));
  const statuses = ['Running', 'Stopped', 'Available', 'Active', 'Waiting', 'Triggered', 'Within range'];
  const actionLabels = new Map([
    ['create', 'Provisioned resource'], ['delete', 'Deleted resource'],
    ['start', 'Started machine'], ['stop', 'Stopped machine'],
    ['add-subnet', 'Created subnet'], ['delete-subnet', 'Deleted subnet'],
    ['upload-object', 'Wrote object'], ['delete-object', 'Deleted object'],
    ['connect-function', 'Connected object event'], ['disconnect-function', 'Disconnected object event'],
    ['invoke', 'Tested function'], ['event-invoke', 'Invoked function from object event'],
    ['set-policy', 'Updated permission preset'], ['sample-metric', 'Evaluated CPU sample'],
    ['put-item', 'Wrote table record'], ['get-item', 'Read table record'], ['delete-item', 'Deleted table record'],
  ]);
  const gib = 1024 ** 3;
  const limits = { resourcesPerService: 3, activity: 14, ledger: 14, logs: 10, alerts: 6, bytes: 18 * 1024 };
  const encoder = new TextEncoder();

  function safeText(value, limit = 64) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .replace(/\b(?:Bearer\s+[\w.-]+|(?:ghp_|gho_|github_pat_|sk-|AKIA)[\w-]{8,})/gi, '[redacted]')
      .replace(/\b(?:password|secret|token|api.?key)\s*[:=]\s*[^\s]+/gi, '[redacted]')
      .replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  function localId(value) {
    return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(value) ? value : null;
  }

  function timestamp(value) {
    if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  function number(value) {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  function count(value) { return Math.floor(number(value)); }

  function cpu(value) { return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null; }

  function known(value, choices) { return choices.includes(value) ? value : null; }

  function regionName(id) { return regionsById.get(id) || (id === 'directory' ? 'Workspace directory' : 'Unknown region'); }

  function regionId(id) { return regionsById.has(id) || id === 'directory' ? id : null; }

  function byNewest(left, right) { return (right.time || right.createdAt || '').localeCompare(left.time || left.createdAt || ''); }

  function totals(entries, by) { return entries.reduce((sum, entry) => sum + number(by(entry)), 0); }

  function groupBy(entries, by) {
    const groups = new Map();
    for (const entry of entries) {
      const key = by(entry);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    return groups;
  }

  function summarizeResource(resource, identities) {
    const { serviceId, properties = {} } = resource;
    let details;
    switch (serviceId) {
      case 'machines': {
        const plan = plans.has(properties.plan) ? properties.plan : null;
        details = {
          plan, systemImage: known(properties.image, ['Debian 12', 'Ubuntu 24.04 LTS']),
          zone: localId(properties.zone), subnetId: localId(properties.subnetId), diskGiB: count(properties.bootDiskGiB),
          projectedBricksPerHour: rates.machineDiskPerHour + (resource.status === 'Running' ? number(rates.machineComputePerHour[plan]) : 0),
        };
        break;
      }
      case 'objects': {
        const objects = properties.objects || [];
        const bytes = totals(objects, object => object.size);
        details = {
          objects: objects.length, bytes, functionId: localId(properties.trigger?.functionId),
          encryption: known(properties.encryption, ['Managed']), publicAccess: known(properties.publicAccess, ['Blocked']),
          projectedBricksPerHour: Math.ceil(bytes / gib) * rates.vaultPerGibHour,
        };
        break;
      }
      case 'networks':
        details = { subnets: properties.subnets?.length || 0, starter: properties.starterNetwork === true };
        break;
      case 'functions': {
        const identity = identities.get(properties.identityId);
        details = {
          runtime: known(properties.runtime, ['javascript-22', 'python-3-13']), memoryMB: count(properties.memory),
          identityId: localId(properties.identityId), invocations: count(properties.invocations), logsRetained: properties.logs?.length || 0,
          runtimeLogPermission: identity ? identity.properties.policy === 'write-logs' : null,
        };
        break;
      }
      case 'signals':
        details = { machineId: localId(properties.machineId), threshold: cpu(properties.threshold), lastValue: cpu(properties.lastValue), projectedBricksPerHour: rates.alertRulePerHour };
        break;
      case 'identities':
        details = { trustedService: known(properties.trustedService, ['functions', 'machines']), runtimeLogPermission: properties.policy === 'write-logs' };
        break;
      case 'tables':
        details = {
          records: properties.items?.length || 0, capacity: known(properties.capacity, ['elastic', 'reserved']),
          projectedBricksPerHour: properties.capacity === 'reserved' ? rates.reservedTablePerHour : 0,
        };
        break;
    }
    return { id: localId(resource.id), name: safeText(resource.name), serviceId, region: regionId(resource.region), status: known(resource.status, statuses), createdAt: timestamp(resource.createdAt), details };
  }

  function summarizeCompute(machines) {
    const running = machines.filter(machine => machine.status === 'Running');
    const stopped = machines.filter(machine => machine.status === 'Stopped');
    return {
      machines: machines.length, running: running.length, stopped: stopped.length,
      runningVcpus: totals(running, item => plans.get(item.details.plan)?.vcpus),
      runningMemoryGiB: totals(running, item => plans.get(item.details.plan)?.memoryGiB),
      allocatedDiskGiB: totals(machines, machine => machine.details.diskGiB),
      stoppedDiskBricksPerHour: stopped.length * rates.machineDiskPerHour,
      plans: [...plans].map(([id, plan]) => ({
        id, name: plan.name, vcpusPerMachine: plan.vcpus, memoryGiBPerMachine: plan.memoryGiB,
        running: running.filter(machine => machine.details.plan === id).length,
        stopped: stopped.filter(machine => machine.details.plan === id).length,
      })),
    };
  }

  function summarizeTransaction(entry) {
    const serviceId = servicesById.has(entry.serviceId) ? entry.serviceId : null;
    const kind = known(entry.kind, ['grant', 'usage', 'clock']);
    const resourceId = localId(entry.resourceId);
    const description = typeof entry.description === 'string' ? entry.description : '';
    const hours = !resourceId ? Number(description.match(/\b(\d+) simulated hours?\b/)?.[1]) || null : null;
    let label = 'Wallet entry';
    if (kind === 'grant') label = description === 'Workshop starting credits' ? 'Starting grant' : 'Practice credit grant';
    if (kind === 'clock') label = 'Advanced usage clock';
    if (kind === 'usage') {
      if (!resourceId) label = 'Hourly resource allocation';
      else if (serviceId === 'objects') label = 'Object write';
      else if (serviceId === 'functions') label = 'Function invocation';
      else if (serviceId === 'tables') {
        label = description.startsWith('Read key ') ? 'Table read' : description.startsWith('Wrote record ') ? 'Table write' : description.startsWith('Deleted record ') ? 'Table delete' : 'Table operation';
      } else label = 'Resource operation';
    }
    return { time: timestamp(entry.time), kind, label, serviceId, resourceId, delta: Number.isFinite(entry.delta) ? entry.delta : 0, balance: count(entry.balance), hours };
  }

  function summarizeBilling(wallet, summary) {
    const ledger = wallet.ledger.map(summarizeTransaction).sort(byNewest);
    const debits = ledger.filter(entry => entry.delta < 0);
    const grouped = groupBy(debits, entry => entry.serviceId);
    const hourlyProjection = count(summary.hourlyEstimate);
    return {
      unit: 'Bricks', balance: count(wallet.balance), granted: count(wallet.granted), spent: count(wallet.spent),
      simulatedHours: count(wallet.simulatedHours), hourlyProjection,
      remainingProjectedHours: hourlyProjection > 0 ? Math.floor(wallet.balance / hourlyProjection) : null,
      projectionByService: services.map(service => ({ id: service.id, name: service.name, bricksPerHour: count(summary.estimateBreakdown?.[service.id]) })),
      ledgerEntriesRetained: ledger.length,
      retainedDebitsByService: [...grouped].map(([id, entries]) => ({
        id, name: servicesById.get(id)?.name || 'Other', bricks: totals(entries, entry => -entry.delta),
        hourlyBricks: totals(entries.filter(entry => !entry.resourceId), entry => -entry.delta),
        operationBricks: totals(entries.filter(entry => entry.resourceId), entry => -entry.delta), entries: entries.length,
      })).sort((left, right) => right.bricks - left.bricks),
      recentTransactions: ledger.slice(0, limits.ledger),
    };
  }

  function summarizeActivity(events, sessionOpenedAt) {
    const ordered = events.map(event => {
      const action = actionLabels.has(event.action) ? event.action : 'other';
      const message = typeof event.message === 'string' ? event.message : '';
      let outcome;
      if (action === 'invoke' || action === 'event-invoke') {
        if (message.endsWith(' · Log stored')) outcome = 'Runtime log stored';
        if (message.endsWith(' · The execution identity needs runtime log permissions')) outcome = 'Runtime log permission missing';
      } else if (action === 'sample-metric') {
        const sample = message.match(/ at (\d+(?:\.\d+)?)% CPU · (Triggered|Within range)$/);
        if (sample && cpu(Number(sample[1])) !== null) outcome = `${Number(sample[1])}% CPU · ${sample[2]}`;
      }
      return {
        time: timestamp(event.time), action, label: actionLabels.get(action) || 'Recorded operation',
        serviceId: servicesById.has(event.serviceId) ? event.serviceId : null,
        resourceId: localId(event.resourceId), resourceName: safeText(event.resourceName), region: regionId(event.region), outcome,
      };
    }).sort(byNewest);
    const byService = [...groupBy(ordered, event => event.serviceId)].map(([id, entries]) => ({ id, name: servicesById.get(id)?.name || 'Other', operations: entries.length }));
    const provisioning = event => event.action === 'create' || event.action === 'add-subnet';
    const sinceOpen = sessionOpenedAt ? ordered.filter(event => event.time && event.time >= sessionOpenedAt) : [];
    return {
      entriesRetained: ordered.length,
      provisioningEventsRetained: ordered.filter(provisioning).length,
      operationsSinceOpen: sinceOpen.length,
      provisioningSinceOpen: sinceOpen.filter(provisioning).length,
      latestAt: ordered[0]?.time ?? null,
      recent: ordered.slice(0, limits.activity),
      byService: byService.sort((left, right) => right.operations - left.operations),
    };
  }

  function runtimeLogs(functions) {
    const logs = [];
    for (const resource of functions) {
      for (const log of resource.properties.logs || []) {
        const runtime = String(log.message || '').match(/^Invocation (\d+) from (.*) completed with status (\d{3})$/s);
        const source = runtime?.[2] === 'test event' ? 'Manual test' : runtime?.[2]?.includes('/') ? 'Object event' : 'Unclassified';
        logs.push({
          time: timestamp(log.time), serviceId: 'functions', resourceId: localId(resource.id), resourceName: safeText(resource.name),
          region: regionId(resource.region), source, status: runtime ? Number(runtime[3]) : null, invocation: runtime ? Number(runtime[1]) : null,
        });
      }
    }
    return logs.sort(byNewest);
  }

  function summarizeSignals(resources, rawFunctions) {
    const grouped = groupBy(resources, resource => resource.serviceId);
    const [rules, machines, functions, networks, vaults, tables, identities] = ['signals', 'machines', 'functions', 'networks', 'objects', 'tables', 'identities'].map(id => grouped.get(id) || []);
    const monitored = new Set(rules.map(rule => rule.details.machineId));
    const connected = new Set(vaults.map(vault => vault.details.functionId).filter(Boolean));
    const logs = runtimeLogs(rawFunctions);
    const ruleSample = [...rules].sort((left, right) => Number(right.status === 'Triggered') - Number(left.status === 'Triggered') || byNewest(left, right));
    return {
      alerts: {
        total: rules.length, triggered: rules.filter(rule => rule.status === 'Triggered').length,
        waiting: rules.filter(rule => rule.status === 'Waiting').length, withinRange: rules.filter(rule => rule.status === 'Within range').length,
        runningWithoutRule: machines.filter(machine => machine.status === 'Running' && !monitored.has(machine.id)).length,
        sample: ruleSample.slice(0, limits.alerts).map(rule => ({
          id: rule.id, name: rule.name, region: rule.region, status: rule.status,
          machineId: rule.details.machineId, threshold: rule.details.threshold, lastValue: rule.details.lastValue,
        })),
      },
      functions: {
        total: functions.length, invocations: totals(functions, fn => fn.details.invocations), logsRetained: logs.length,
        loggedInvocations: logs.filter(log => log.invocation !== null).length,
        missingLogPermissions: functions.filter(fn => fn.details.runtimeLogPermission === false).length,
        missingExecutionIdentity: functions.filter(fn => fn.details.runtimeLogPermission === null).length,
        connected: functions.filter(fn => connected.has(fn.id)).length, recentLogs: logs.slice(0, limits.logs),
      },
      networks: { total: networks.length, subnets: totals(networks, network => network.details.subnets), starter: networks.filter(network => network.details.starter).length },
      objects: { vaults: vaults.length, objects: totals(vaults, vault => vault.details.objects), bytes: totals(vaults, vault => vault.details.bytes), connectedVaults: vaults.filter(vault => vault.details.functionId).length },
      tables: { total: tables.length, reserved: tables.filter(table => table.details.capacity === 'reserved').length, records: totals(tables, table => table.details.records) },
      identities: { total: identities.length, functionTrust: identities.filter(identity => identity.details.trustedService === 'functions').length },
    };
  }

  function summarizeLearning(labs, progress) {
    let completed = 0;
    const inProgress = [];
    for (const lab of labs) {
      if (!localId(lab.id) || !Array.isArray(lab.steps) || !lab.steps.length) continue;
      const checked = Array.isArray(progress[lab.id]) ? new Set(progress[lab.id].filter(step => Number.isInteger(step) && step >= 0 && step < lab.steps.length)).size : 0;
      if (checked === lab.steps.length) completed++;
      else if (checked > 0) inProgress.push({ id: lab.id, name: safeText(lab.title, 96), checked, steps: lab.steps.length });
    }
    return { completed, total: labs.length, inProgress: inProgress.slice(0, 6) };
  }

  function limitEvidence(snapshot, maxBytes) {
    const budget = Math.max(8 * 1024, Math.min(limits.bytes, count(maxBytes) || limits.bytes));
    const collections = [snapshot.inventory.sample, snapshot.signals.functions.recentLogs,
      snapshot.billing.recentTransactions, snapshot.activity.recent, snapshot.signals.alerts.sample, snapshot.learning.inProgress];
    while (encoder.encode(JSON.stringify(snapshot)).byteLength > budget) {
      const largest = [...collections].sort((left, right) => right.length - left.length)[0];
      if (!largest.length) break;
      largest.pop();
    }
    snapshot.inventory.sampleCount = snapshot.inventory.sample.length;
    return snapshot;
  }

  function matchesQuestion(resource, query) {
    return Boolean((resource.id && query.includes(resource.id.toLowerCase())) || (resource.name.length >= 4 && query.includes(resource.name.toLowerCase())));
  }

  function buildSnapshot({ store, catalog = [], labs = [], labProgress = {}, session = {}, now = Date.now(), question = '', maxBytes = limits.bytes }) {
    const all = store.list(undefined, 'all').filter(resource => servicesById.has(resource.serviceId));
    const activeRegion = regionId(store.getRegion());
    const rawGroups = groupBy(all, resource => resource.serviceId);
    const identities = new Map((rawGroups.get('identities') || []).map(identity => [identity.id, identity]));
    const resources = all.map(resource => summarizeResource(resource, identities));
    const grouped = groupBy(resources, resource => resource.serviceId);
    const query = String(question).toLowerCase();
    const relevance = (left, right) => Number(matchesQuestion(right, query)) - Number(matchesQuestion(left, query));
    const sample = services.flatMap(({ id }) => [...(grouped.get(id) || [])]
      .sort((left, right) => relevance(left, right) || byNewest(left, right)).slice(0, limits.resourcesPerService)).sort(relevance);
    const sessionOpenedAt = timestamp(session.openedAt);
    return limitEvidence({
      version: 1, capturedAt: timestamp(now),
      scope: {
        resources: 'Current simulated workshop inventory across all regions. Resource details are a bounded sample.',
        billing: 'Bricks are simulated credits. The hourly projection is based on current allocations. Retained debits cover the visible ledger window.',
        activity: 'Recent simulated workshop operations may include sample fixtures. The activity window has no authenticated user attribution.',
        logs: 'Runtime log samples contain time, source type, invocation sequence, and status. Object keys, table values, and raw log text are omitted.',
        session: 'Browser opens and foreground time are local workshop activity. Simulated usage hours are separate.',
      },
      inventory: {
        total: resources.length, activeRegion, activeRegionName: regionName(activeRegion),
        activeRegionResources: resources.filter(resource => resource.region === activeRegion).length,
        catalogEntries: services.length + catalog.filter(item => !servicesById.has(item.id)).length,
        services: services.map(service => {
          const items = grouped.get(service.id) || [];
          return { id: service.id, name: service.name, scope: service.scope, resources: items.length, activeRegionResources: items.filter(item => item.region === activeRegion).length };
        }),
        regions: regions.map(region => ({ id: region.id, name: region.name, resources: resources.filter(resource => resource.region === region.id).length })),
        sample, sampleCount: sample.length,
      },
      compute: summarizeCompute(grouped.get('machines') || []),
      billing: summarizeBilling(store.credits(), store.summary()),
      activity: summarizeActivity(store.activity(), sessionOpenedAt),
      signals: summarizeSignals(resources, rawGroups.get('functions') || []),
      session: { openedAt: sessionOpenedAt, lastSeenAt: timestamp(session.lastSeenAt), foregroundSeconds: count(session.foregroundSeconds), opens: count(session.opens) },
      learning: summarizeLearning(labs, labProgress),
    }, maxBytes);
  }

  function resourceLink(serviceId, id) { return `#service/${serviceId}${id ? `/${encodeURIComponent(id)}` : ''}`; }

  function plural(value, unit, multiple = `${unit}s`) { return `${value} ${value === 1 ? unit : multiple}`; }

  function buildInsights(snapshot, max = 6) {
    const { inventory, compute, billing, activity, signals, learning } = snapshot;
    const insights = [];
    const add = (title, detail, href, priority = 'info') => insights.push({ title, detail, href, priority });
    if (signals.alerts.triggered) {
      const rule = signals.alerts.sample.find(entry => entry.status === 'Triggered');
      const sample = rule && rule.lastValue !== null && rule.threshold !== null ? `${rule.name} has a ${rule.lastValue}% sample against a ${rule.threshold}% threshold. ` : '';
      add('Review triggered CPU samples', `Monitor shows ${plural(signals.alerts.triggered, 'triggered rule')}. ${sample}Compare samples before changing a machine plan.`, resourceLink('signals', rule?.id), 'high');
    }
    if (billing.hourlyProjection > 0 && billing.remainingProjectedHours < 3) {
      add('Check Bricks before advancing usage', `${billing.balance} Bricks remain against ${billing.hourlyProjection} Bricks per simulated hour. The current projection funds ${plural(billing.remainingProjectedHours, 'full simulated hour')} before operation debits.`, '#credits', 'high');
    }
    if (signals.functions.missingLogPermissions || signals.functions.missingExecutionIdentity) {
      const affected = signals.functions.missingLogPermissions + signals.functions.missingExecutionIdentity;
      const target = inventory.sample.find(resource => resource.serviceId === 'functions' && resource.details.runtimeLogPermission !== true);
      add('Check function logging', `Runtime log permission is missing for ${plural(affected, 'function')}. Inspect the execution identity before expecting new runtime log entries.`, resourceLink('functions', target?.id), 'medium');
    }
    if (compute.stoppedDiskBricksPerHour) {
      add('Review disks on stopped machines', `Disk allocations on ${plural(compute.stopped, 'stopped machine')} account for ${compute.stoppedDiskBricksPerHour} Bricks per simulated hour in the current projection. Check the machine details before cleaning up unused practice resources.`, '#service/machines', 'medium');
    }
    if (signals.alerts.runningWithoutRule) {
      add('Add a CPU sample rule where useful', `Monitor has no linked rule for ${plural(signals.alerts.runningWithoutRule, 'running machine')}. Practice threshold evaluation on a machine you want to observe.`, '#service/signals', 'medium');
    }
    if (signals.tables.reserved) {
      add('Review reserved table capacity', `The allocation for ${plural(signals.tables.reserved, 'reserved table')} is ${signals.tables.reserved * rates.reservedTablePerHour} Bricks per simulated hour. Compare the projected capacity charge and the retained operation debits in the wallet.`, '#credits', 'medium');
    }
    const activeLab = learning.inProgress[0];
    if (activeLab) add('Continue your guided lab', `${activeLab.name} has ${activeLab.checked} of ${activeLab.steps} steps checked.`, `#labs/${encodeURIComponent(activeLab.id)}`);
    const recentProvision = activity.recent.find(event => event.action === 'create' || event.action === 'add-subnet');
    if (recentProvision) {
      const sessionEvents = activity.provisioningSinceOpen ? `There ${activity.provisioningSinceOpen === 1 ? 'is' : 'are'} ${plural(activity.provisioningSinceOpen, 'provisioning event')} in the retained log since this tab opened. ` : '';
      add('Check recent provisioning', `${sessionEvents}The latest provisioning entry lists ${recentProvision.resourceName || 'a resource'} in ${regionName(recentProvision.region)}. Open Activity log to inspect its dependencies.`, '#activity');
    }
    if (signals.objects.connectedVaults) {
      add('Trace an object event', `Function triggers are connected to ${plural(signals.objects.connectedVaults, 'vault')}. Compare the object-write event, function invocation, and their operation debits.`, '#activity');
    } else if (signals.objects.vaults && signals.functions.total && !activeLab) {
      add('Try an object event workflow', 'The workshop has vaults and functions. A same-region connection lets you compare the write, invocation, and the two corresponding operation debits.', '#labs/object-events');
    }
    if (!insights.length) add('Explore the current inventory', 'Use Inventory to check resource placement. Guided labs offer a repeatable starting workflow.', '#resources');
    return insights.slice(0, Math.min(count(max), 10));
  }

  function localAnswer(question, snapshot, insights = buildInsights(snapshot)) {
    const query = String(question || '').toLowerCase();
    const { inventory, compute, billing, activity, signals, session } = snapshot;
    const specific = inventory.sample.find(item => matchesQuestion(item, query));
    if (specific) {
      const estimate = specific.details.projectedBricksPerHour;
      const detail = Number.isFinite(estimate) ? ` Its current allocation projects ${estimate} Bricks per simulated hour.` : '';
      return `${specific.name} is a ${servicesById.get(specific.serviceId).resource} in ${regionName(specific.region)}. Status: ${specific.status || 'unknown'}.${detail}${specific.createdAt ? ` Provisioned: ${specific.createdAt}.` : ''}`;
    }
    if (/\b(bill\w*|brick\w*|cost\w*|credit\w*|wallet|debit\w*|charge\w*|spend\w*|budget\w*)\b/.test(query)) {
      const drivers = billing.projectionByService.filter(item => item.bricksPerHour > 0).sort((left, right) => right.bricksPerHour - left.bricksPerHour);
      const breakdown = drivers.map(item => `${item.name}: ${item.bricksPerHour}`).join(', ');
      const advice = /\b(save|lower|reduce|optimi[sz]\w*|avoid)\b/.test(query) ? insights.filter(item => item.href === '#credits' || item.href === '#service/machines').slice(0, 2) : [];
      const detail = advice.length ? advice.map(item => item.detail).join('\n\n') : 'Use the wallet ledger to see recorded debits and the current allocation to estimate usage.';
      return `${billing.balance} Bricks available, ${billing.granted} granted, and ${billing.spent} used. The current inventory projects ${billing.hourlyProjection} Bricks per simulated hour.${breakdown ? ` Hourly breakdown: ${breakdown}.` : ''}${billing.remainingProjectedHours !== null ? ` The current balance covers ${plural(billing.remainingProjectedHours, 'full simulated hour')} before operation debits.` : ''}\n\n${detail}`;
    }
    if (/\b(login|log\s+in|session\w*|foreground|sign\s*in|browser|time spent|time here|how long|when (?:did )?i open)\b/.test(query)) {
      const minutes = Math.floor(session.foregroundSeconds / 60);
      const elapsed = session.foregroundSeconds < 60 ? plural(session.foregroundSeconds, 'second') : plural(minutes, 'minute');
      return session.openedAt ? `Browser workshop opened at ${session.openedAt}${session.lastSeenAt ? ` and was last seen at ${session.lastSeenAt}` : ''}. Foreground time recorded: ${elapsed}.\n\nThis workshop records browser activity and measures simulated usage hours separately.` : 'The current evidence has no browser session timestamp. Resource operations remain available through the Activity log.';
    }
    if (/\b(alert\w*|alarm\w*|cpu|metric\w*|monitor\w*)\b/.test(query)) {
      const triggered = signals.alerts.sample.find(rule => rule.status === 'Triggered');
      const sample = triggered && triggered.lastValue !== null && triggered.threshold !== null ? ` ${triggered.name} has a ${triggered.lastValue}% sample against a ${triggered.threshold}% threshold.` : '';
      return `Monitor shows ${plural(signals.alerts.total, 'rule')}: ${signals.alerts.triggered} triggered, ${signals.alerts.waiting} waiting, and ${signals.alerts.withinRange} within range.${sample} Monitor has no linked rule for ${plural(signals.alerts.runningWithoutRule, 'running machine')}.\n\nCompare workshop samples and resource state before deciding whether to change a plan.`;
    }
    if (/\b(function\w*|invok\w*|runtime|logs?|logg\w*|permission\w*|identit\w*)\b/.test(query) && !/\bactivity\b/.test(query)) {
      const latest = signals.functions.recentLogs[0];
      return `Functions shows ${plural(signals.functions.total, 'resource')}, ${plural(signals.functions.invocations, 'invocation')}, and ${plural(signals.functions.logsRetained, 'retained log')}. Runtime log permission is missing for ${plural(signals.functions.missingLogPermissions, 'function')}.${latest?.time ? ` Latest sampled runtime log: ${latest.resourceName || 'function'} at ${latest.time}${latest.status !== null ? `, status ${latest.status}` : ''}.` : ''}\n\nCheck the execution identity and the Activity log to compare recorded invocations with available runtime logs.`;
    }
    if (/\b(activity|provision\w*|commission\w*|changes?|history|recent|event\w*)\b/.test(query)) {
      const recent = activity.recent.slice(0, 4).map(event => `${event.label}: ${event.resourceName || 'resource'}${event.time ? ` (${event.time})` : ''}`).join('\n');
      const review = /\b(check|tips?|should|next|recommend\w*)\b/.test(query) && insights.length ? `\n\n${insights.slice(0, 2).map(item => `${item.title}\n${item.detail}`).join('\n\n')}` : '';
      return `${plural(activity.entriesRetained, 'retained operation')} and ${plural(activity.provisioningEventsRetained, 'provisioning event')} in the visible Activity log. ${plural(activity.operationsSinceOpen, 'operation')} occurred since this tab opened.${recent ? `\n\n${recent}` : ''}${review}`;
    }
    if (/\b(tips?|recommend\w*|improv\w*|next|optimi[sz]\w*|should)\b/.test(query)) {
      return insights.slice(0, 3).map(insight => `${insight.title}\n${insight.detail}`).join('\n\n');
    }
    if (/\b(network\w*|subnet\w*|placement)\b/.test(query)) {
      return `${plural(signals.networks.total, 'network')} and ${plural(signals.networks.subnets, 'subnet')} across the workshop, including ${plural(signals.networks.starter, 'starter network')}. The active region is ${inventory.activeRegionName}. Machine details show the attached subnet and zone.`;
    }
    const inventoryLine = `${inventory.total} resources across the workshop. The active region is ${inventory.activeRegionName}.`;
    const computeLine = `${compute.machines} machines: ${compute.running} running and ${compute.stopped} stopped. Running allocation is ${compute.runningVcpus} vCPUs and ${compute.runningMemoryGiB} GiB memory, with ${compute.allocatedDiskGiB} GiB disk retained across all machines.`;
    return `${inventoryLine}\n\n${computeLine}\n\n${billing.balance} Bricks available at a current projection of ${billing.hourlyProjection} Bricks per simulated hour. Ask about billing, recent activity, logs, or next steps for a more focused summary.`;
  }

  function modelContext(snapshot, question = '') {
    const { inventory, compute, billing, activity, signals, session, learning } = snapshot;
    const query = String(question).toLowerCase();
    const billingTopic = /\b(bricks?|bill\w*|cost\w*|spend\w*|charges?|credits?|wallet|ledger)\b/.test(query);
    const resourceTopic = /\b(resources?|provision\w*|commission\w*|inventory|machines?|compute|networks?|regions?)\b/.test(query);
    const recentTopic = /\b(activity|events?|logs?|alert\w*|recent|provision\w*|commission\w*|changes?)\b/.test(query);
    const named = inventory.sample.filter(resource => matchesQuestion(resource, query));
    const resourceSample = (named.length ? named : resourceTopic ? inventory.sample : []).slice(0, 3);
    const context = {
      capturedAt: snapshot.capturedAt,
      scope: 'Simulated workshop. Activity may include seeded fixtures. Logs and resource lists are samples.',
      inventory: { total: inventory.total, catalogEntries: inventory.catalogEntries, activeRegion: inventory.activeRegionName,
        serviceCounts: Object.fromEntries(inventory.services.map(item => [item.name, item.resources])),
        resourceSample },
      compute: { machines: compute.machines, running: compute.running, stopped: compute.stopped, runningVcpus: compute.runningVcpus,
        runningMemoryGiB: compute.runningMemoryGiB, allocatedDiskGiB: compute.allocatedDiskGiB, stoppedDiskBricksPerHour: compute.stoppedDiskBricksPerHour },
      billing: { unit: billing.unit, balance: billing.balance, spent: billing.spent, granted: billing.granted,
        simulatedHours: billing.simulatedHours, hourlyProjection: billing.hourlyProjection, remainingProjectedHours: billing.remainingProjectedHours,
        hourlyByService: Object.fromEntries(billing.projectionByService.filter(item => item.bricksPerHour).map(item => [item.name, item.bricksPerHour])),
        recentTransactions: billingTopic ? billing.recentTransactions.slice(0, 3) : [] },
      activity: { retainedOperations: activity.entriesRetained, retainedProvisioning: activity.provisioningEventsRetained,
        operationsSinceOpen: activity.operationsSinceOpen, provisioningSinceOpen: activity.provisioningSinceOpen, latestAt: activity.latestAt,
        recent: (recentTopic || !billingTopic ? activity.recent : []).slice(0, recentTopic ? 4 : 1) },
      signals: {
        alerts: { triggered: signals.alerts.triggered, waiting: signals.alerts.waiting, runningWithoutRule: signals.alerts.runningWithoutRule,
          samples: recentTopic ? signals.alerts.sample.slice(0, 2) : [] },
        functions: { invocations: signals.functions.invocations, logsRetained: signals.functions.logsRetained,
          missingLogPermissions: signals.functions.missingLogPermissions, recentLogs: recentTopic ? signals.functions.recentLogs.slice(0, 2) : [] },
      },
      session,
      learning: { completed: learning.completed, total: learning.total, inProgress: learning.inProgress.slice(0, 1) },
    };
    const optional = [context.activity.recent, context.billing.recentTransactions, context.signals.alerts.samples, context.signals.functions.recentLogs, context.inventory.resourceSample];
    for (const entries of optional) {
      while (entries.length && encoder.encode(JSON.stringify(context)).byteLength > 3900) entries.pop();
    }
    return context;
  }

  const api = Object.freeze({ buildSnapshot, buildInsights, localAnswer, modelContext });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KilnAdvisor = api;
}(typeof window === 'object' ? window : globalThis));
