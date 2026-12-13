(function () {
  'use strict';

  function create({ esc, timestamp, number, notify, confirm, requestApi, canManage = true }) {
    let panel = null;
    let listeners = null;
    let refreshTimer;
    let snapshot = null;
    let pairing = null;
    let requestPending = false;
    let refreshVersion = 0;
    let failure = '';
    let refreshFailure = '';
    let presetId = '';
    let targetId = '';
    // Instance launch choices survive the periodic refresh.
    const launchChoice = { image: '', plan: '', deviceId: '' };
    let consoleInstanceId = '';
    let commandState = null;
    let commandPending = false;

    const base = '/api/compute';
    const period = 2200;
    const rendered = new WeakMap();

    async function request(path, body) {
      if (requestApi) return requestApi(path, body);
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 6500);
      try {
        const options = { signal: controller.signal, cache: 'no-store' };
        if (body !== undefined) Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const response = await fetch(`${base}${path}`, options);
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new Error(data?.error || 'The compute coordinator is unavailable. Start the current Kiln server and try again.');
        return data;
      } catch (error) {
        if (error.name === 'AbortError' || error instanceof TypeError) throw new Error('Could not reach the compute coordinator. Try again.');
        throw error;
      } finally { clearTimeout(deadline); }
    }

    function view() {
      return `<div class="compute-console" data-compute-console>
        <p class="form-error" data-compute-error role="alert" hidden></p>
        ${canManage ? `<div class="compute-setup">
          <section class="panel compute-panel"><div class="panel-header"><div><h2>Pair a device</h2><p>Open the worker on a phone, laptop, or desktop and enter a one-time pairing code.</p></div><button type="button" class="button secondary" data-compute-action="pair" disabled>New pairing code</button></div><div class="compute-panel-body" data-compute-pair></div></section>
          <section class="panel compute-panel"><div class="panel-header"><div><h2>Queue a CPU job</h2><p>Run a quick known-answer test, or split a prime range into chunks across your devices.</p></div></div><form class="compute-panel-body compute-job-form" data-compute-queue><div class="form-field"><label for="compute-preset">Workload</label><select id="compute-preset" name="presetId" required disabled></select></div><div class="form-field"><label for="compute-target">Target</label><select id="compute-target" name="deviceId" disabled><option value="">Any available device</option></select></div><fieldset class="compute-range-fields" data-compute-range hidden><legend class="visually-hidden">Prime range</legend><div class="form-field"><label for="compute-start">From</label><input id="compute-start" name="start" type="number" min="0" step="1" value="1" inputmode="numeric" disabled></div><div class="form-field"><label for="compute-end">Through</label><input id="compute-end" name="end" type="number" min="0" step="1" value="10000000000" inputmode="numeric" disabled></div><div class="form-field"><label for="compute-chunks">Chunks</label><input id="compute-chunks" name="chunks" type="number" min="1" max="32" step="1" value="16" inputmode="numeric" disabled></div><label class="compute-check"><input type="checkbox" name="crossCheck" checked disabled> Cross-check each chunk on two different devices</label><p class="muted">Each chunk covers up to 1,000,000,000 numbers and must finish within 15 minutes. Cross-checking needs two online devices.</p></fieldset><button type="submit" class="button primary" disabled>Queue job</button></form></section>
        </div>` : ''}
        <section class="panel compute-panel"><div class="panel-header"><div><h2>Device capacity</h2><p data-compute-capacity role="status">Connecting to the coordinator…</p></div><button type="button" class="button secondary" data-compute-action="refresh">Refresh</button></div><div data-compute-devices></div></section>
        <section class="panel compute-panel instance-panel"><div class="panel-header"><div><h2>Server instances</h2><p>Run Linux servers as containers on devices that host instances. Each one gets its own address through Kiln.</p></div></div>
          <div data-instance-hosts></div>
          ${canManage ? `<form class="compute-panel-body instance-form" data-instance-launch><div class="form-field"><label for="instance-name">Name</label><input id="instance-name" name="name" required maxlength="40" pattern="[a-z0-9][a-z0-9\\-]{0,39}" placeholder="web-1" autocomplete="off" disabled><small class="muted">Lowercase letters, numbers, and hyphens.</small></div><div class="form-field"><label for="instance-image">Image</label><select id="instance-image" name="image" required disabled></select></div><div class="form-field"><label for="instance-plan">Plan</label><select id="instance-plan" name="plan" required disabled></select></div><div class="form-field"><label for="instance-port">Port</label><input id="instance-port" name="port" type="number" min="1" max="65535" step="1" inputmode="numeric" disabled><small class="muted">The port your server listens on inside the instance.</small></div><div class="form-field"><label for="instance-device">Device</label><select id="instance-device" name="deviceId" disabled><option value="">Any device with room</option></select></div><div class="form-field instance-userdata"><label for="instance-userdata">Startup script <span class="muted">(optional)</span></label><textarea id="instance-userdata" name="userData" rows="3" maxlength="16384" spellcheck="false" placeholder="apt-get update &amp;&amp; apt-get install -y curl" disabled></textarea><small class="muted">Runs once with sh after the instance first starts.</small></div><button type="submit" class="button primary" disabled>Launch instance</button></form>` : ''}
          <div data-instance-list></div>
          <div class="compute-panel-body instance-console" data-instance-console hidden></div>
        </section>
        <section class="panel compute-panel"><div class="panel-header"><div><h2>Batches</h2><p>Range totals combine verified chunk results from every device.</p></div></div><div data-compute-batches></div></section>
        <section class="panel compute-panel"><div class="panel-header"><div><h2>Jobs</h2><p>See allocations, actual results, and elapsed worker time.</p></div></div><div data-compute-jobs></div></section>
      </div>`;
    }

    function setMarkup(element, markup) {
      if (rendered.get(element) === markup) return;
      const focused = element.contains(document.activeElement) ? document.activeElement : null;
      const action = focused?.dataset.computeAction;
      const id = focused?.dataset.computeId;
      const oldTable = element.querySelector('.compute-table');
      const scrollLeft = oldTable?.scrollLeft || 0;
      element.innerHTML = markup;
      rendered.set(element, markup);
      const newTable = element.querySelector('.compute-table');
      if (newTable) newTable.scrollLeft = scrollLeft;
      if (action) {
        const replacement = [...element.querySelectorAll('[data-compute-action]')].find(button => button.dataset.computeAction === action && button.dataset.computeId === id);
        (replacement || panel?.querySelector('[data-compute-action="refresh"]'))?.focus({ preventScroll: true });
      } else if (focused && focused === oldTable) newTable?.focus({ preventScroll: true });
    }

    function pill(label, kind) {
      return `<span class="status ${kind === 'good' ? 'good' : kind === 'danger' ? 'danger' : 'neutral'}"><span></span>${esc(label)}</span>`;
    }

    function table(label, headers, rows) {
      return `<div class="table-wrap compute-table" tabindex="0" role="region" aria-label="${esc(label)}"><table><caption class="visually-hidden">${esc(label)}</caption><thead><tr>${headers.map(header => `<th scope="col">${esc(header)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    function duration(ms) {
      if (ms == null) return '—';
      return ms < 10_000 ? `${number(ms)} ms` : `${number(Math.round(ms / 100) / 10)} s`;
    }

    function rangeText(start, end) {
      return `${number(start)}–${number(end)}`;
    }

    function gib(mib) {
      return number(Math.round(mib / 102.4) / 10);
    }

    function hostText(host) {
      return host ? `Hosts instances: ${number(host.usedVcpus)} of ${number(host.maxVcpus)} vCPUs, ${gib(host.usedMemoryMiB)} of ${gib(host.maxMemoryMiB)} GiB` : '';
    }

    function deviceRows(devices) {
      return devices.map(device => `<tr><th scope="row"><strong>${esc(device.name)}</strong><small>${esc([device.kind, device.platform].filter(Boolean).join(' · '))}</small></th><td>${pill(device.online ? 'Online' : device.revoked ? 'Revoked' : 'Offline', device.online ? 'good' : device.revoked ? 'danger' : '')}${device.rejectedResults ? `<small>${number(device.rejectedResults)} rejected ${device.rejectedResults === 1 ? 'result' : 'results'}</small>` : ''}</td><td>${number(device.logicalCores)} threads${device.memoryGiB == null ? '' : `<br>${number(device.memoryGiB)} GiB RAM reported`}${device.instanceHost ? `<small>${esc(hostText(device.instanceHost))}</small>` : ''}</td><td>${number(device.busySlots)} / ${number(device.slots)}</td><td>${esc(timestamp(device.lastSeenAt, true))}</td>${canManage ? `<td><button type="button" class="button secondary" data-compute-action="revoke" data-compute-id="${esc(device.id)}" aria-label="Revoke ${esc(device.name)}"${device.revoked || requestPending ? ' disabled' : ''}>Revoke</button></td>` : ''}</tr>`).join('');
    }

    function jobRows(jobs, devices) {
      const names = new Map(devices.map(device => [device.id, device.name]));
      const labels = { queued: 'Queued', running: 'Running', checking: 'Awaiting check', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
      const checks = { 'known-answer': 'Matched the known answer', 'cross-check': 'Matched another device', unverified: 'Not cross-checked' };
      return jobs.map(job => {
        const state = labels[job.status] || 'Unknown';
        const workerName = job.deviceName || names.get(job.deviceId || job.targetDeviceId);
        const result = job.primeCount != null ? `${number(job.primeCount)} primes` : job.error || '—';
        const check = job.status === 'completed' ? checks[job.verification] : job.status === 'checking' ? 'Waiting for another device to confirm' : job.primeCount != null && job.error ? job.error : '';
        const scope = job.kind === 'prime-range'
          ? `${rangeText(job.start, job.end)} · chunk ${number(job.chunkIndex)}/${number(job.chunkCount)}${job.replica ? ` · copy ${number(job.replica)}` : ''}`
          : `Through ${number(job.limit)}`;
        const active = ['queued', 'running', 'checking'].includes(job.status);
        const controls = active ? `<button type="button" class="button secondary" data-compute-action="cancel" data-compute-id="${esc(job.id)}" aria-label="Cancel ${esc(job.label)}"${requestPending ? ' disabled' : ''}>Cancel</button>` : '—';
        return `<tr><th scope="row"><strong>${esc(job.label)}</strong><small>${esc(scope)}</small></th><td>${pill(state, ['completed', 'running'].includes(job.status) ? 'good' : job.status === 'failed' ? 'danger' : '')}</td><td>${esc(workerName || (job.deviceId ? 'Previously paired device' : 'Any available device'))}</td><td>${esc(result)}${check ? `<small>${esc(check)}</small>` : ''}${job.elapsedMs != null ? `<small>${esc(duration(job.elapsedMs))} worker time</small>` : ''}</td><td>${esc(timestamp(job.createdAt, true))}</td>${canManage ? `<td>${controls}</td>` : ''}</tr>`;
      }).join('');
    }

    function batchRows(batches) {
      const labels = { running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
      return batches.map(batch => {
        const total = batch.status === 'completed' ? `${number(batch.primeCount)} primes` : batch.completedChunks ? `${number(batch.primeCount)} primes so far` : '—';
        const time = batch.wallMs != null ? `${duration(batch.wallMs)} elapsed` : '—';
        const controls = batch.status === 'running' ? `<button type="button" class="button secondary" data-compute-action="cancel-batch" data-compute-id="${esc(batch.id)}" aria-label="Cancel batch ${esc(rangeText(batch.start, batch.end))}"${requestPending ? ' disabled' : ''}>Cancel</button>` : '—';
        return `<tr><th scope="row"><strong>${esc(rangeText(batch.start, batch.end))}</strong><small>${esc(`${number(batch.chunkCount)} ${batch.chunkCount === 1 ? 'chunk' : 'chunks'} · ${batch.crossCheck ? 'cross-checked on two devices' : 'one device per chunk, unverified'}`)}</small></th><td>${pill(labels[batch.status] || 'Unknown', batch.status === 'completed' ? 'good' : batch.status === 'failed' ? 'danger' : '')}</td><td>${number(batch.completedChunks)} / ${number(batch.chunkCount)} chunks</td><td>${esc(total)}</td><td>${esc(time)}<small>${esc(duration(batch.workerMs))} device CPU time</small></td>${canManage ? `<td>${controls}</td>` : ''}</tr>`;
      }).join('');
    }

    const instanceLabels = {
      pending: 'Pending', running: 'Running', stopping: 'Stopping', stopped: 'Stopped', 'shutting-down': 'Shutting down',
      terminated: 'Terminated', failed: 'Failed', unreachable: 'Unreachable',
    };

    function instanceUrl(instance) {
      const relay = snapshot?.relay;
      if (!relay?.available || !instance.port || instance.status !== 'running') return '';
      return `http://${instance.id}.localhost:${relay.port}/`;
    }

    function instanceLanUrl(instance) {
      const relay = snapshot?.relay;
      if (!relay?.lanOrigin || !instanceUrl(instance)) return '';
      return `${relay.lanOrigin}/i/${instance.id}/`;
    }

    function instanceRows(instances) {
      return instances.map(instance => {
        const plan = snapshot.instanceCatalog?.plans.find(item => item.id === instance.plan);
        const url = instanceUrl(instance);
        const usage = instance.status === 'running' && instance.cpuPercent != null
          ? `${number(instance.cpuPercent)}% CPU${instance.memoryUsedMiB != null ? ` · ${number(Math.round(instance.memoryUsedMiB))} MiB` : ''}` : '—';
        const live = instance.status !== 'terminated';
        const button = (action, label, enabled = true) => `<button type="button" class="button secondary" data-compute-action="instance-${action}" data-compute-id="${esc(instance.id)}" aria-label="${esc(label)} ${esc(instance.name)}"${!enabled || requestPending ? ' disabled' : ''}>${esc(label)}</button>`;
        const controls = !live ? '—' : `<div class="instance-actions">${instance.desired === 'stopped' ? button('start', 'Start') : button('stop', 'Stop', instance.desired === 'running')}${button('reboot', 'Reboot', instance.status === 'running')}${button('connect', 'Connect', instance.status === 'running')}${button('terminate', 'Terminate')}</div>`;
        const note = instance.error && ['failed', 'terminated'].includes(instance.status) ? `<small>${esc(instance.error)}</small>` : instance.status === 'unreachable' ? '<small>The host device is offline.</small>' : '';
        const lanUrl = instanceLanUrl(instance);
        const address = url ? `<a class="text-link" href="${esc(url)}" target="_blank" rel="noopener">Open</a><small><code>${esc(url)}</code></small>${lanUrl ? `<small>On your network: <code>${esc(lanUrl)}</code></small>` : ''}`
          : !live ? '—' : instance.port ? `<small>Port ${number(instance.port)}${instance.status === 'running' ? '' : ' · available while running'}</small>` : '<small>No port</small>';
        return `<tr><th scope="row"><strong>${esc(instance.name)}</strong><small>${esc(instance.image)} · ${esc(instance.id)}</small></th><td>${pill(instanceLabels[instance.status] || 'Unknown', instance.status === 'running' ? 'good' : ['failed', 'unreachable'].includes(instance.status) ? 'danger' : '')}${note}</td><td>${esc(instance.deviceName || 'Removed device')}</td><td>${esc(plan ? plan.label : instance.plan)}<small>${number(instance.vcpus)} vCPU · ${gib(instance.memoryMiB)} GiB</small></td><td>${esc(usage)}</td><td>${address}</td>${canManage ? `<td>${controls}</td>` : ''}</tr>`;
      }).join('');
    }

    function renderInstanceConsole() {
      const box = panel?.querySelector('[data-instance-console]');
      if (!box) return;
      const instance = snapshot?.instances?.find(item => item.id === consoleInstanceId);
      if (!instance || instance.status === 'terminated' || !canManage) {
        consoleInstanceId = '';
        box.hidden = true;
        setMarkup(box, '');
        return;
      }
      box.hidden = false;
      const state = commandState?.instanceId === instance.id ? commandState : null;
      const status = state ? { queued: 'Waiting for the device…', sent: 'Running on the device…', completed: 'Completed', failed: state.exitCode != null ? `Exited with code ${state.exitCode}` : 'Failed', 'timed-out': 'Timed out' }[state.status] || '' : '';
      const output = state ? `<div class="instance-output-head"><strong>${esc(state.label)}</strong><span class="muted" role="status">${esc(status)}</span></div><pre class="instance-output" tabindex="0">${esc(state.output || (state.error || (['queued', 'sent'].includes(state.status) ? '' : '(no output)')))}${state.truncated ? '\n… earlier output was cut to fit.' : ''}</pre>${state.error && state.output ? `<p class="form-error">${esc(state.error)}</p>` : ''}` : '<p class="muted">Commands run with sh inside the instance and must finish within 60 seconds.</p>';
      const busy = commandPending || ['queued', 'sent'].includes(state?.status);
      setMarkup(box, `<div class="instance-console-head"><h3>Connected to ${esc(instance.name)}</h3><button type="button" class="button secondary" data-compute-action="instance-close" data-compute-id="${esc(instance.id)}">Close</button></div><form class="instance-command" data-instance-command><label for="instance-command-input" class="visually-hidden">Command</label><input id="instance-command-input" name="command" maxlength="2000" autocomplete="off" spellcheck="false" placeholder="uname -a"${busy ? ' disabled' : ''}><button type="submit" class="button primary"${busy ? ' disabled' : ''}>Run</button><button type="button" class="button secondary" data-compute-action="instance-logs" data-compute-id="${esc(instance.id)}"${busy ? ' disabled' : ''}>Show logs</button></form>${output}`);
    }

    async function runInstanceCommand(instanceId, body, label) {
      if (commandPending || !canManage) return;
      commandPending = true;
      commandState = { instanceId, label, status: 'queued', output: '' };
      renderInstanceConsole();
      try {
        const { command } = await request('/instances/command', { instanceId, ...body });
        commandState = { ...commandState, ...command, label };
        commandPending = false;
        renderInstanceConsole();
        const deadline = Date.now() + 12 * 60_000;
        while (panel && commandState?.id === command.id && ['queued', 'sent'].includes(commandState.status) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          const reply = await request('/instances/command/result', { commandId: command.id });
          if (commandState?.id !== command.id) return;
          commandState = { ...commandState, ...reply.command, label };
          renderInstanceConsole();
        }
      } catch (error) {
        commandState = { ...commandState, status: 'failed', error: error.message };
      } finally {
        commandPending = false;
        renderInstanceConsole();
        panel?.querySelector('#instance-command-input')?.focus({ preventScroll: true });
      }
    }

    function renderInstances(devices) {
      const list = panel.querySelector('[data-instance-list]');
      const hostsBox = panel.querySelector('[data-instance-hosts]');
      const instances = snapshot.instances || [];
      const catalog = snapshot.instanceCatalog;
      const hosts = devices.filter(device => device.instanceHost);
      const onlineHosts = hosts.filter(device => device.online);
      const command = `node compute-desktop.cjs --name "My computer" --slots 1 --host-instances`;
      setMarkup(hostsBox, `<div class="compute-panel-body"><p class="muted">${onlineHosts.length
        ? `${number(onlineHosts.length)} ${onlineHosts.length === 1 ? 'device hosts' : 'devices host'} instances. ${esc(onlineHosts.map(device => `${device.name} has ${number(device.instanceHost.maxVcpus - device.instanceHost.usedVcpus)} of ${number(device.instanceHost.maxVcpus)} vCPUs and ${gib(device.instanceHost.maxMemoryMiB - device.instanceHost.usedMemoryMiB)} of ${gib(device.instanceHost.maxMemoryMiB)} GiB free`).join('; '))}. Instances in this pool reach each other by name, for example <code>curl http://web</code>.`
        : `No online device hosts instances yet. With Docker running on the device, start the desktop agent with <code>--host-instances</code>, for example <code>${esc(command)}</code>.`}${snapshot.relay && !snapshot.relay.available ? ' The instance relay is not running, so instance addresses are unavailable. Install Node.js 22 and restart Kiln.' : ''}</p></div>`);
      if (canManage && catalog) {
        const form = panel.querySelector('[data-instance-launch]');
        const { image, plan, deviceId, port } = form.elements;
        setMarkup(image, catalog.images.map(item => `<option value="${esc(item.id)}">${esc(item.label)} · ${esc(item.id)}</option>`).join(''));
        if (launchChoice.image && catalog.images.some(item => item.id === launchChoice.image)) image.value = launchChoice.image;
        setMarkup(plan, catalog.plans.map(item => `<option value="${esc(item.id)}">${esc(item.label)} · ${number(item.vcpus)} vCPU, ${gib(item.memoryMiB)} GiB</option>`).join(''));
        if (launchChoice.plan) plan.value = launchChoice.plan;
        setMarkup(deviceId, '<option value="">Any device with room</option>' + onlineHosts.map(device => `<option value="${esc(device.id)}">${esc(device.name)}</option>`).join(''));
        if (launchChoice.deviceId && onlineHosts.some(device => device.id === launchChoice.deviceId)) deviceId.value = launchChoice.deviceId;
        const selected = catalog.images.find(item => item.id === image.value);
        port.placeholder = selected?.port ? String(selected.port) : 'None';
        const ready = !requestPending && onlineHosts.length > 0;
        for (const field of form.elements) field.disabled = !ready;
      }
      const headers = ['Instance', 'Status', 'Device', 'Plan', 'Usage', 'Address'];
      if (canManage) headers.push('Actions');
      setMarkup(list, instances.length ? table('Server instances', headers, instanceRows(instances)) : `<p class="compute-panel-body">No instances yet.${canManage ? ' Launch one on a hosting device.' : ''}</p>`);
      renderInstanceConsole();
    }

    function syncRangeFields() {
      const form = panel?.querySelector('[data-compute-queue]');
      if (!form) return;
      const range = form.elements.presetId.value === 'prime-range';
      form.querySelector('[data-compute-range]').hidden = !range;
    }

    function refreshView() {
      if (!panel) return;
      const error = panel.querySelector('[data-compute-error]');
      const message = refreshFailure || failure;
      error.hidden = !message;
      if (error.textContent !== message) error.textContent = message;
      const ready = !!snapshot && !requestPending;
      if (canManage) {
        panel.querySelector('[data-compute-action="pair"]').disabled = !ready;
        for (const field of panel.querySelector('[data-compute-queue]').elements) field.disabled = !ready;
      }
      if (location.protocol === 'file:') {
        const pairPanel = panel.querySelector('[data-compute-pair]');
        if (pairPanel) setMarkup(pairPanel, '<p>Start the Kiln server to use connected compute.</p>');
        panel.querySelector('[data-compute-capacity]').textContent = 'Connected compute is available from the Kiln server.';
        panel.querySelector('[data-compute-action="refresh"]').disabled = true;
        return;
      }
      if (!snapshot) {
        if (refreshFailure) panel.querySelector('[data-compute-capacity]').textContent = 'Coordinator unavailable';
        return;
      }
      const { devices, jobs, capacity, jobPresets } = snapshot;
      const batches = snapshot.batches || [];
      const status = panel.querySelector('[data-compute-capacity]');
      const waitingForPeer = capacity.onlineDevices < 2 && jobs.some(job => job.status === 'queued' && job.verification === 'cross-check');
      const summary = `${number(capacity.onlineDevices)} online · ${number(capacity.busySlots)} of ${number(capacity.slots)} slots busy · ${number(capacity.queuedJobs)} queued${waitingForPeer ? ' · Cross-checked chunks need a second online device' : ''}`;
      if (status.textContent !== summary) status.textContent = summary;
      if (canManage) {
        const pairPanel = panel.querySelector('[data-compute-pair]');
        const workerUrl = snapshot.remoteWorkerAccess && snapshot.workerUrl ? snapshot.workerUrl : new URL('/compute-worker.html', location.origin).href;
        if (pairing && Date.parse(pairing.expiresAt) <= Date.now()) pairing = null;
        setMarkup(pairPanel, `<p><a class="text-link" href="${esc(workerUrl)}" target="_blank" rel="noopener">Open device worker</a></p><p class="compute-address"><code>${esc(workerUrl)}</code></p><p class="muted">${snapshot.remoteWorkerAccess ? 'Use this HTTPS address from a device that trusts the worker certificate.' : 'This address works on this computer. Enable the worker HTTPS listener for other devices.'}</p>${pairing ? `<div class="compute-pair-code"><code>${esc(pairing.code)}</code><button type="button" class="button secondary" data-compute-action="copy">Copy code</button></div><p class="muted">Expires ${esc(timestamp(pairing.expiresAt, true))}. Use once.</p>` : ''}`);
        const { elements } = panel.querySelector('[data-compute-queue]');
        const { presetId: preset, deviceId: target } = elements;
        setMarkup(preset, jobPresets.map(item => `<option value="${esc(item.id)}">${esc(item.label)} · ${number(item.limit)}</option>`).join('') + '<option value="prime-range">Prime range · split across devices</option>');
        if (presetId && (presetId === 'prime-range' || jobPresets.some(item => item.id === presetId))) preset.value = presetId;
        syncRangeFields();
        const selectable = devices.filter(device => (device.online || device.id === targetId) && !device.revoked);
        setMarkup(target, '<option value="">Any available device</option>' + selectable.map(device => `<option value="${esc(device.id)}">${esc(device.name)}${device.online ? '' : ' (offline)'}</option>`).join(''));
        if (targetId && selectable.some(item => item.id === targetId)) target.value = targetId;
        else targetId = '';
      }
      const deviceHeaders = ['Device', 'Status', 'Reported capacity', 'Busy slots', 'Last seen'];
      const jobHeaders = ['Job', 'Status', 'Device', 'Result', 'Queued'];
      if (canManage) {
        deviceHeaders.push('Actions');
        jobHeaders.push('Actions');
      }
      renderInstances(devices);
      setMarkup(panel.querySelector('[data-compute-devices]'), devices.length ? table('Connected devices', deviceHeaders, deviceRows(devices)) : `<p class="compute-panel-body">No devices paired yet.${canManage ? ' Create a code to connect your first device.' : ''}</p>`);
      const batchHeaders = ['Range', 'Status', 'Progress', 'Total', 'Time'];
      if (canManage) batchHeaders.push('Actions');
      setMarkup(panel.querySelector('[data-compute-batches]'), batches.length ? table('Range batches', batchHeaders, batchRows(batches)) : `<p class="compute-panel-body">No range batches yet.${canManage ? ' Choose Prime range to split work across devices.' : ''}</p>`);
      setMarkup(panel.querySelector('[data-compute-jobs]'), jobs.length ? table('Compute jobs', jobHeaders, jobRows(jobs, devices)) : `<p class="compute-panel-body">No jobs yet.${canManage ? ' Queue a prime count to test a device.' : ''}</p>`);
    }

    async function refresh(owner, manual = false) {
      if (!owner || owner !== panel || location.protocol === 'file:') return;
      clearTimeout(refreshTimer);
      const version = ++refreshVersion;
      try {
        const data = await request('/overview');
        if (panel !== owner || version !== refreshVersion) return;
        snapshot = data;
        refreshFailure = '';
        if (manual) failure = '';
      } catch (error) {
        if (panel !== owner || version !== refreshVersion) return;
        snapshot = null;
        refreshFailure = error.message;
      } finally {
        if (panel === owner && version === refreshVersion) {
          refreshView();
          refreshTimer = setTimeout(() => { void refresh(owner); }, period);
        }
      }
    }

    async function mutate(path, body, message) {
      if (requestPending || !canManage || !panel || !snapshot) return;
      requestPending = true;
      failure = '';
      refreshView();
      try {
        const response = await request(path, body);
        if (path === '/pairing') pairing = response;
        if (panel && message) notify(message);
      } catch (error) { failure = error.message; }
      finally {
        requestPending = false;
        refreshView();
        void refresh(panel);
      }
    }

    function mount(element) {
      if (panel === element) return;
      clearTimeout(refreshTimer);
      listeners?.abort();
      listeners = null;
      refreshVersion += 1;
      panel = element;
      if (!panel) return;
      listeners = new AbortController();
      const { signal } = listeners;
      refreshView();
      void refresh(element);
      panel.addEventListener('change', event => {
        if (event.target.id === 'compute-preset') {
          presetId = event.target.value;
          syncRangeFields();
        }
        if (event.target.id === 'compute-target') targetId = event.target.value;
        if (event.target.id === 'instance-image') {
          launchChoice.image = event.target.value;
          refreshView();
        }
        if (event.target.id === 'instance-plan') launchChoice.plan = event.target.value;
        if (event.target.id === 'instance-device') launchChoice.deviceId = event.target.value;
      }, { signal });
      panel.addEventListener('submit', event => {
        if (event.target.matches('[data-instance-launch]')) {
          event.preventDefault();
          const values = new FormData(event.target);
          const port = String(values.get('port') || '').trim();
          const body = {
            name: String(values.get('name') || '').trim(), image: values.get('image'), plan: values.get('plan'),
            port: port ? Number(port) : null, deviceId: values.get('deviceId') || null,
            userData: String(values.get('userData') || '').trim() || null,
          };
          if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(body.name)) failure = 'Name the instance with 1 to 40 lowercase letters, numbers, or hyphens.';
          else if (port && !(Number.isInteger(body.port) && body.port >= 1 && body.port <= 65535)) failure = 'Use a port from 1 to 65535.';
          else {
            const form = event.target;
            void mutate('/instances', body, 'Instance launching').then(() => {
              if (!failure) {
                form.elements.name.value = '';
                form.elements.userData.value = '';
              }
            });
            return;
          }
          refreshView();
          return;
        }
        if (event.target.matches('[data-instance-command]')) {
          event.preventDefault();
          const text = String(new FormData(event.target).get('command') || '').trim();
          if (text && consoleInstanceId) void runInstanceCommand(consoleInstanceId, { type: 'exec', command: text }, `$ ${text}`);
          return;
        }
        if (!event.target.matches('[data-compute-queue]')) return;
        event.preventDefault();
        const values = new FormData(event.target);
        const workload = values.get('presetId');
        const device = values.get('deviceId');
        if (workload === 'prime-range') {
          const [start, end, chunks] = ['start', 'end', 'chunks'].map(name => Number(values.get(name)));
          const crossCheck = values.get('crossCheck') === 'on';
          if (![start, end, chunks].every(Number.isSafeInteger)) failure = 'Enter whole numbers for the range and chunk count.';
          else if (crossCheck && device) failure = 'Cross-checked chunks run on two different devices. Leave the target automatic or turn off cross-checking.';
          else {
            void mutate('/jobs', { presetId: workload, start, end, chunks, crossCheck, deviceId: device || null }, 'Range batch queued');
            return;
          }
          refreshView();
        } else if (workload) void mutate('/jobs', { presetId: workload, deviceId: device || null }, 'CPU job queued');
      }, { signal });
      panel.addEventListener('click', event => {
        const button = event.target.closest('[data-compute-action]');
        if (!button) return;
        const { computeAction, computeId } = button.dataset;
        if (computeAction === 'refresh') void refresh(panel, true);
        else if (computeAction === 'pair') void mutate('/pairing', {});
        else if (computeAction === 'copy' && pairing) {
          if (!navigator.clipboard) { notify('Select the code to copy it'); return; }
          void navigator.clipboard.writeText(pairing.code).then(() => notify('Pairing code copied'), () => notify('Select the code to copy it'));
        } else if (computeAction === 'revoke') {
          const device = snapshot?.devices.find(item => item.id === computeId);
          if (device) confirm('Revoke device access', `${device.name} will need a new pairing code to share its slots again.`, button, () => mutate('/devices/revoke', { deviceId: computeId }, 'Device access revoked'));
        } else if (computeAction === 'cancel') {
          const job = snapshot?.jobs.find(item => item.id === computeId);
          confirm('Cancel CPU job', job?.checkId ? 'Kiln will stop accepting results for this chunk, including its other cross-check copies.' : 'Kiln will stop accepting results for this job.', button, () => mutate('/jobs/cancel', { jobId: computeId }, 'CPU job cancelled'));
        } else if (computeAction.startsWith('instance-')) {
          const instance = snapshot?.instances?.find(item => item.id === computeId);
          if (!instance) return;
          const action = computeAction.slice('instance-'.length);
          if (action === 'connect') {
            consoleInstanceId = instance.id;
            if (commandState?.instanceId !== instance.id) commandState = null;
            renderInstanceConsole();
            panel.querySelector('#instance-command-input')?.focus();
          } else if (action === 'close') {
            consoleInstanceId = '';
            renderInstanceConsole();
          } else if (action === 'logs') {
            void runInstanceCommand(instance.id, { type: 'logs' }, 'Recent logs');
          } else if (action === 'terminate') {
            confirm('Terminate instance', `${instance.name} and everything stored inside it will be deleted from ${instance.deviceName || 'its device'}. This cannot be undone.`, button,
              () => mutate('/instances/action', { instanceId: instance.id, action: 'terminate' }, 'Instance terminating'));
          } else {
            const messages = { start: 'Instance starting', stop: 'Instance stopping', reboot: 'Instance rebooting' };
            void mutate('/instances/action', { instanceId: instance.id, action }, messages[action]);
          }
        } else if (computeAction === 'cancel-batch') {
          confirm('Cancel range batch', 'Kiln will stop every unfinished chunk in this batch. Completed chunks keep their results.', button, () => mutate('/jobs/cancel', { batchId: computeId }, 'Range batch cancelled'));
        }
      }, { signal });
    }

    return Object.freeze({ view, mount });
  }

  window.KilnCompute = Object.freeze({ create });
}());
