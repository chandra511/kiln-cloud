(function () {
  'use strict';

  const encoder = new TextEncoder();
  const readOnly = 'Read only';
  const accessLabels = { read: readOnly, write: 'Read and write' };

  function create({ esc, icon, timestamp, number, notify, confirm, legacyVaults }) {
    let panel = null;
    let directory = null;
    let session = null;
    let actorChoice = '';
    let scope = null;
    let overview = null;
    let detail = null;
    let objectPreview = null;
    let busy = '';
    let error = '';
    let notice = '';
    let accessCheck = null;
    let importPlan = null;
    let importIds = new Set();
    let retry = null;
    let vaultPage = { cursor: null, back: [] };
    let objectPage = { cursor: null, back: [] };
    let draft = blankDraft();
    let hardware = null;

    function blankDraft() {
      return { name: '', labels: null, labelVersion: null, key: '', content: '' };
    }

    function view() {
      return '<div class="project-console" data-projects-console></div>';
    }

    async function api(action, body, token = session?.token) {
      const signal = AbortSignal.timeout(7000);
      const headers = { Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const options = { headers, signal, cache: 'no-store', redirect: 'error', credentials: 'omit', mode: 'same-origin' };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.method = 'POST';
        options.body = JSON.stringify(body);
      }
      try {
        const response = await fetch(`/api/projects/v1/${action}`, options);
        const result = await response.json().catch(() => null);
        if (!result || !response.ok) {
          const failure = new Error(result?.error || 'Start the current Kiln server and refresh Shared Projects.');
          failure.status = response.status;
          failure.code = result?.code;
          failure.requestId = result?.requestId;
          throw failure;
        }
        return result;
      } catch (failure) {
        if (failure instanceof TypeError || failure.name === 'TimeoutError') {
          throw new Error('The project server could not be reached. Retry the same action to check its outcome.');
        }
        throw failure;
      }
    }

    const value = input => esc(input == null || input === '' ? '—' : input);
    const time = input => input ? value(timestamp(input, true)) : '—';
    const credits = amount => `${number(amount)} ${amount === 1 ? 'Brick' : 'Bricks'}`;
    const bytes = amount => `${number(amount)} ${amount === 1 ? 'byte' : 'bytes'}`;
    const disabled = blocked => busy || blocked ? ' disabled' : '';
    const writeAccess = () => overview?.project.access === 'write';
    const actorName = actor => actor?.name || directory?.actors.find(entry => entry.id === actor)?.name || actor;
    const option = (entry, selected, label = entry.name) => `<option value="${esc(entry.id)}"${entry.id === selected ? ' selected' : ''}>${esc(label)}</option>`;
    const btn = (action, text, props = '') => `<button type="button" class="button secondary" id="project-${action}" data-project-action="${action}"${props}${disabled()}>${text}</button>`;

    function sessionCard() {
      const file = location.protocol === 'file:';
      const actors = directory?.actors || [];
      const sessionStatus = session
        ? `<p>${value(session.actor.name)} <span class="project-divider" aria-hidden="true">/</span> Expires ${time(session.expiresAt)}</p>`
        : `<p>${file ? 'Open Shared Projects from the Kiln server to enter a training session.' : 'Choose a role to work with its assigned projects.'}</p>`;
      const projects = session?.projects || [];
      const context = projects.length ? `<div class="project-context">
        <div class="form-field"><label for="project-scope">Project</label><select id="project-scope"${disabled()}>${projects.map(entry => option(entry, scope?.projectId, `${entry.name} · ${accessLabels[entry.access] || entry.access}`)).join('')}</select></div>
        <div class="form-field"><label for="project-region">Region</label><select id="project-region"${disabled()}>${directory.regions.map(entry => option(entry, scope?.region)).join('')}</select></div>
        ${btn('refresh', 'Refresh')}
      </div>` : '';
      return `<section class="panel project-session" aria-labelledby="project-session-title">
        <div class="project-session-main"><div class="project-session-copy"><span class="project-glyph" aria-hidden="true">${icon('identity', 20)}</span><div><h2 id="project-session-title">Training session</h2>${sessionStatus}</div></div>
        <form class="project-role-form" data-project-form="session"><div class="form-field"><label for="project-actor">Training role</label><select id="project-actor" name="actorId" required${disabled(file || !actors.length)}><option value="">Choose a role</option>${actors.map(entry => option(entry, actorChoice)).join('')}</select></div>
        <button type="submit" id="project-enter" class="button primary"${disabled(file || !actors.length)}>${session ? 'Switch role' : 'Enter project'}</button>
        ${session ? btn('signout', 'Sign out') : (file || directory || busy ? '' : btn('refresh', 'Connect'))}</form></div>${context}</section>`;
    }

    function summary() {
      const { project, region, wallet } = overview;
      return `<dl class="project-summary" aria-label="Project summary">
        <div class="panel"><dt>${icon('layers', 17)} Project</dt><dd>${value(project.name)}<small>${value(accessLabels[project.access] || project.access)}</small></dd></div>
        <div class="panel"><dt>${icon('globe', 17)} Region</dt><dd>${value(region.name)}<small>${value(region.id)}</small></dd></div>
        <div class="panel"><dt>${icon('brick', 17)} Bricks available</dt><dd>${value(number(wallet.balance))}<small>${value(credits(wallet.spent))} spent across the project</small></dd></div>
      </dl>`;
    }

    function pagination(name, page, next) {
      const previous = page.back.length ? btn(`${name}-previous`, 'Previous') : '';
      const more = next != null ? btn(`${name}-next`, 'Next') : '';
      return previous || more ? `<nav class="project-buttons" aria-label="${name === 'vault' ? 'Vault' : 'Object'} pages">${previous}${more}</nav>` : '';
    }

    function vaultList() {
      const vaults = overview.vaults || [];
      const items = vaults.map((vault, index) => `<li><button type="button" class="project-vault-row" data-project-action="open-vault" id="project-vault-row-${index}" data-vault-id="${esc(vault.id)}" aria-pressed="${detail?.vault.id === vault.id}"${disabled()}>
        <span class="project-vault-name"><strong>${value(vault.name)}</strong><code>${value(vault.id)}</code></span><span class="project-vault-meta">${number(vault.objectCount)} ${vault.objectCount === 1 ? 'object' : 'objects'}</span>${icon('right', 16)}
        </button></li>`).join('');
      const createForm = writeAccess() ? `<details class="project-fold" data-project-fold="create"><summary>Create vault</summary><form data-project-form="create" class="project-form"><div class="form-field"><label for="project-vault-name">Vault name</label><input id="project-vault-name" name="name" required minlength="3" maxlength="63" pattern="[a-z0-9][a-z0-9\\-]{1,61}[a-z0-9]" placeholder="build-artifacts" value="${esc(draft.name)}" aria-describedby="project-vault-hint"${disabled()}><small id="project-vault-hint">Use 3–63 lowercase letters, digits or hyphens. Start and end with a letter or digit.</small></div><button class="button primary" type="submit" id="project-create-vault"${disabled()}>Create vault</button></form></details>` : '';
      return `<section class="panel project-section" aria-labelledby="project-vaults-title"><div class="project-heading"><div><h2 id="project-vaults-title" tabindex="-1">Object Vaults</h2><p>${value(overview.project.name)} <span aria-hidden="true">/</span> ${value(overview.region.name)}</p></div></div>
        ${createForm}${items ? `<ul class="project-vault-list">${items}</ul>` : '<p class="project-empty">No vaults in this region.</p>'}${pagination('vault', vaultPage, overview.nextCursor)}
        </section>`;
    }

    function fold(name, label, body) {
      return `<details class="project-fold" data-project-fold="${name}"><summary>${label}</summary>${body}</details>`;
    }

    function objectList() {
      const objects = detail.objects || [];
      const rows = objects.map((entry, index) => `<li class="project-object-row"><div><strong>${value(entry.key)}</strong><small>${value(bytes(entry.size))} <span aria-hidden="true">·</span> Version ${value(entry.version)}</small></div><div class="project-buttons"><button type="button" class="button secondary" data-project-action="read-object" data-object-index="${index}" id="project-read-object-${index}" aria-label="Read ${esc(entry.key)}"${disabled()}>Read</button>${writeAccess() ? `<button type="button" class="button secondary project-delete-action" data-project-action="delete-object" data-object-index="${index}" id="project-delete-object-${index}" aria-label="Delete ${esc(entry.key)}"${disabled()}>Delete</button>` : ''}</div></li>`).join('');
      return `<section class="project-object-section" aria-labelledby="project-objects-title">
        <h3 id="project-objects-title" tabindex="-1">Objects</h3>
        ${rows ? `<ul class="project-objects">${rows}</ul>` : '<p class="project-empty">This vault is empty.</p>'}
        ${pagination('object', objectPage, detail.nextCursor)}
        ${objectPreview ? `<div class="project-object-preview" aria-label="Object content"><div class="project-heading"><div><strong>${value(objectPreview.key)}</strong><p>${value(bytes(objectPreview.size))} <span aria-hidden="true">·</span> Version ${value(objectPreview.version)}</p></div>${btn('close-preview', 'Close')}</div>${typeof objectPreview.content === 'string' ? `<pre>\n${esc(objectPreview.content)}</pre>` : '<p class="muted">This object contains imported metadata. Write a text payload to store its content.</p>'}</div>` : ''}
        </section>`;
    }

    function vaultDetail() {
      if (!detail) return '';
      const { vault } = detail;
      const entries = Object.entries(vault.labels || {});
      const labels = entries.map(([key, label]) => `<span class="project-label"><strong>${value(key)}</strong>${label ? ` ${value(label)}` : ''}</span>`).join('');
      const labelDraft = draft.labels ?? entries.map(([key, label]) => `${key}=${label}`).join('\n');
      const staleLabels = draft.labelVersion != null && draft.labelVersion !== vault.version;
      const editLabels = fold('labels', 'Edit labels', `<form class="project-form" data-project-form="labels"><div class="form-field"><label for="project-labels">Labels</label><textarea id="project-labels" name="labels" rows="4" maxlength="2400" aria-describedby="project-labels-hint"${disabled()}>${esc(labelDraft)}</textarea><small id="project-labels-hint">Add up to eight labels, one name=value pair per line. Clear the field to remove all labels.</small></div>
        ${staleLabels ? '<p class="project-warning">The vault changed while you were editing. Reload labels before saving another version.</p>' : ''}
        <div class="project-buttons"><button class="button primary" type="submit" id="project-save-labels"${disabled(staleLabels)}>Save labels</button>${staleLabels ? btn('reset-labels', 'Reload labels') : ''}</div></form>`);
      const writeObject = fold('write', 'Write object', `<form class="project-form" data-project-form="write"><div class="form-field"><label for="project-object-key">Object key</label><input id="project-object-key" name="key" required maxlength="100" placeholder="reports/sample.txt" value="${esc(draft.key)}" aria-describedby="project-key-hint"${disabled()}><small id="project-key-hint">Maximum 100 UTF-8 bytes.</small></div><div class="form-field"><label for="project-object-content">Text content</label><textarea id="project-object-content" name="content" rows="4" maxlength="1024" aria-describedby="project-content-hint project-content-size"${disabled()}>\n${esc(draft.content)}</textarea><small id="project-content-hint">Each accepted write uses 1 Brick. A key that already exists is replaced.</small><small id="project-content-size">${value(bytes(encoder.encode(draft.content).length))} of 1,024 bytes</small></div><button class="button primary" type="submit" id="project-write-object"${disabled()}>Write object</button></form>`);
      return `<section class="panel project-section project-vault-detail" aria-labelledby="project-vault-title">
        <div class="project-heading"><div><h2 id="project-vault-title" tabindex="-1">${value(vault.name)}</h2><p>Object Vault <span aria-hidden="true">·</span> Version ${value(vault.version)}</p></div>${btn('close-vault', 'Close')}</div>
        <div class="project-ref"><div><span>Resource ID</span><code id="project-current-id" tabindex="-1">${value(vault.id)}</code></div>${btn('copy-id', 'Copy ID')}</div>
        <div class="project-labels" aria-label="Current labels">${labels || '<span class="muted">No labels</span>'}</div>
        ${writeAccess() ? `${editLabels}${writeObject}` : ''}
        ${objectList()}
        ${writeAccess() && vault.objectCount === 0 ? '<div class="project-delete"><button type="button" class="button secondary project-delete-action" id="project-delete-vault" data-project-action="delete-vault"' + disabled() + '>Delete empty vault</button></div>' : ''}
        </section>`;
    }

    function records(title, head, rows, empty) {
      return `<section class="panel project-section"><h2>${title}</h2>${rows ? `<div class="table-wrap project-table" role="region" aria-label="${title}" tabindex="0"><table><caption class="visually-hidden">${title}</caption><thead><tr>${head.map(item => `<th scope="col">${item}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="project-empty">${empty}</p>`}</section>`;
    }

    function evidence() {
      const { audit, wallet } = overview;
      const actionLabel = input => String(input || '').replace(/[/.\-]+/g, ' ');
      const auditRows = (audit || []).map(entry => `<tr><th scope="row"><span class="project-audit-action">${value(actionLabel(entry.action))}</span><small>${value(actorName(entry.actor))}</small>${entry.sessionId ? `<small><code>${value(entry.sessionId)}</code></small>` : ''}</th><td><span class="project-outcome ${entry.outcome === 'denied' ? 'denied' : ''}">${value(actionLabel(entry.outcome))}</span><small>${value(entry.reason)}</small></td><td><code>${value(entry.requestId)}</code><small>${time(entry.at)} <span aria-hidden="true">·</span> ${value(entry.region === 'project' ? 'All regions' : entry.region)}</small></td></tr>`).join('');
      const ledgerRows = (wallet.ledger || []).map(entry => `<tr><th scope="row">${value(entry.reason)}<small><code>${value(entry.requestId)}</code></small><small>${value(entry.region)}</small></th><td>${value(number(entry.delta))}</td><td>${value(number(entry.balanceAfter))}<small>${time(entry.at)}</small></td></tr>`).join('');
      return `<div class="project-evidence">${records('Audit trail', ['Action', 'Outcome', 'Request'], auditRows, 'Project requests will appear here.')}${records('Bricks ledger', ['Usage', 'Change', 'Balance'], ledgerRows, 'Accepted object writes will appear here.')}</div>`;
    }

    function accessPractice() {
      const blocked = directory.projects.filter(project => !session.projects.some(entry => entry.id === project.id));
      if (!blocked.length) return '';
      return `<section class="panel project-section project-access" aria-labelledby="project-access-title"><div class="project-heading"><div><h2 id="project-access-title">Access check</h2><p>Attempt to view a project outside this role’s assignments and capture its request ID.</p></div></div>
        <form class="project-inline" data-project-form="probe"><div class="form-field"><label for="project-probe-target">Target project</label><select id="project-probe-target" name="target"${disabled()}>${blocked.map(item => option(item, accessCheck?.project)).join('')}</select></div><button class="button secondary" type="submit" id="project-probe"${disabled()}>Check access</button></form>
        ${accessCheck ? `<p class="project-warning" id="project-access-result" role="status" tabindex="-1">${value(accessCheck.message)}${accessCheck.requestId ? ` <code>${value(accessCheck.requestId)}</code>` : ''}</p>` : ''}</section>`;
    }

    function importReview() {
      if (!importPlan) return '';
      const status = { create: 'Ready to import', unchanged: 'Already imported', conflict: 'Conflict' };
      const entries = importPlan.entries.map(entry => `<li><div><strong>${value(entry.name)}</strong><small>${number(entry.objectCount)} ${entry.objectCount === 1 ? 'object' : 'objects'}</small></div><div><strong>${value(status[entry.status] || entry.status)}</strong><small>${value(entry.reason)}</small></div></li>`).join('');
      const apply = importPlan.canApply ? `<button type="button" class="button primary" id="project-import-apply" data-project-action="import-apply"${disabled()}>Import selected metadata</button>` : '<p class="project-warning">Change the selection and preview again to resolve the conflicts.</p>';
      return `<div class="project-import-review"><h3 id="project-import-review" tabindex="-1">Import preview</h3><ul class="project-import-entries">${entries}</ul>${apply}</div>`;
    }

    function importPanel() {
      if (!writeAccess() || !legacyVaults) return '';
      const source = legacyVaults(scope.region);
      if (!source.length) return '';
      const choices = source.map((entry, index) => {
        const tooLarge = entry.objects.length > 64;
        return `<label class="project-import-choice" for="project-source-${index}"><input type="checkbox" name="source" id="project-source-${index}" value="${esc(entry.legacyId)}"${importIds.has(entry.legacyId) ? ' checked' : ''}${disabled(tooLarge)}><span><strong>${value(entry.name)}</strong><small>${number(entry.objects.length)} ${entry.objects.length === 1 ? 'object' : 'objects'}${tooLarge ? ' · Exceeds the 64-object import limit' : ''}</small></span></label>`;
      }).join('');
      return `<section class="panel project-section">${fold('import', 'Import Workshop vault metadata', `<p class="muted">Copy vault names and object sizes and keys from this browser at 0 Bricks.</p><form class="project-form" data-project-form="import-preview"><fieldset class="project-import-selection" aria-describedby="project-import-hint"><legend>Workshop vaults in ${value(overview.region.name)}</legend><p id="project-import-hint">Select up to eight vaults per preview.</p><div class="project-import-choices">${choices}</div></fieldset><button class="button secondary" type="submit" id="project-import-preview"${disabled(!importIds.size || importIds.size > 8)}>Preview import</button></form>${importReview()}`)}</section>`;
    }

    function focus(id) {
      if (!panel || !id) return;
      const target = document.getElementById(id);
      if (target && panel.contains(target) && !target.disabled && !target.hidden) target.focus();
    }

    function detachHardware() {
      hardware?.component.mount(null);
      hardware = null;
    }

    function mountHardware() {
      const destination = panel?.querySelector('[data-project-hardware]');
      if (!destination || !window.KilnCompute) {
        detachHardware();
        return;
      }
      const { id: projectId, name, access } = overview.project;
      const { token } = session;
      if (hardware?.projectId !== projectId || hardware.token !== token || hardware.access !== access) {
        detachHardware();
        const element = document.createElement('details');
        element.className = 'project-fold project-hardware panel';
        const component = window.KilnCompute.create({
          esc, timestamp, number, notify, confirm,
          canManage: access === 'write',
          async requestApi(path, fields) {
            try {
              return await api(`compute${path}`, { ...fields, projectId }, token);
            } catch (failure) {
              if (failure.status === 401 && session?.token === token && !busy) {
                endSession();
                error = 'The training session expired. Enter a project again.';
                render({ focusId: 'project-error' });
              }
              throw failure;
            }
          },
        });
        element.innerHTML = `<summary>Connected devices</summary><div class="project-hardware-body"><p class="muted">Use CPU slots offered by devices paired to ${esc(name)}. This pool serves all regions and practice jobs cost 0 Bricks.</p><a class="text-link" href="#docs/connected-compute">Set up devices on your network</a>${component.view()}</div>`;
        const host = element.querySelector('[data-compute-console]');
        hardware = { token, projectId, access, element, component, host };
        element.addEventListener('toggle', () => {
          if (hardware?.element === element && element.isConnected) component.mount(element.open ? host : null);
        });
      }
      hardware.element.inert = Boolean(busy);
      destination.append(hardware.element);
      hardware.component.mount(hardware.element.open ? hardware.host : null);
    }

    function render({ focusId = '', resetFolds = false, openFold = '' } = {}) {
      if (!panel) return;
      const focused = panel.contains(document.activeElement) ? document.activeElement : null;
      const open = resetFolds ? [] : Array.from(panel.querySelectorAll('details[open][data-project-fold]'), entry => entry.dataset.projectFold);
      const workspace = overview && session ? `${summary()}<div data-project-hardware></div><div class="project-vault-area${detail ? ' has-detail' : ''}">${vaultList()}${vaultDetail()}</div>${importPanel()}${accessPractice()}${evidence()}` : '';
      panel.innerHTML = `${sessionCard()}<p id="project-feedback" class="project-notice" role="status" tabindex="-1"${busy || notice ? '' : ' hidden'}>${value(busy || notice)}</p><p id="project-error" class="form-error" role="alert" tabindex="-1"${error ? '' : ' hidden'}>${value(error)}</p><div class="project-workspace" aria-busy="${Boolean(busy)}">${workspace}</div>`;
      for (const item of panel.querySelectorAll('details[data-project-fold]')) {
        item.open = open.includes(item.dataset.projectFold) || item.dataset.projectFold === openFold;
      }
      mountHardware();
      focus(focusId || focused?.id);
    }

    function resetDetail() {
      detail = null;
      objectPreview = null;
      objectPage = { cursor: null, back: [] };
      draft = { ...blankDraft(), name: draft.name };
    }

    function resetContext() {
      overview = null;
      resetDetail();
      accessCheck = null;
      importPlan = null;
      importIds = new Set();
      retry = null;
      draft = blankDraft();
      vaultPage = { cursor: null, back: [] };
    }

    function endSession() {
      session = null;
      scope = null;
      resetContext();
    }

    async function work(message, action, onComplete = '', renderOptions = {}) {
      if (busy || location.protocol === 'file:') return;
      const source = panel;
      const oldFocus = source?.contains(document.activeElement) ? document.activeElement.id : '';
      busy = message;
      error = '';
      notice = '';
      render();
      try {
        await action();
      } catch (failure) {
        if (failure.status === 401) {
          endSession();
          error = 'The training session expired. Enter a project again.';
        } else {
          error = failure.requestId ? `${failure.message} Request ${failure.requestId}.` : failure.message;
        }
      } finally {
        busy = '';
        const focusId = panel === source ? (error && oldFocus ? 'project-error' : onComplete || oldFocus) : '';
        render({ ...renderOptions, focusId });
      }
    }

    async function loadOverview(cursor = vaultPage.cursor, requested = scope) {
      overview = await api('overview', { ...requested, ...(cursor != null ? { cursor } : {}) });
    }

    async function loadVault(vaultId, cursor = objectPage.cursor) {
      detail = await api('vault/get', { ...scope, vaultId, ...(cursor != null ? { cursor } : {}) });
    }

    async function refresh() {
      return work('Refreshing project…', async () => {
        directory = await api('actors');
        if (!session) return;
        await loadOverview();
        if (detail) {
          try {
            await loadVault(detail.vault.id);
          } catch (failure) {
            if (failure.status !== 404) throw failure;
            resetDetail();
          }
        }
        notice = 'Project is up to date.';
      });
    }

    function enterRole(id) {
      return work('Starting training session…', async () => {
        const former = session;
        const next = await api('session', { actorId: id }, '');
        session = next;
        actorChoice = next.actor.id;
        const project = next.projects.find(entry => entry.id === scope?.projectId) || next.projects[0];
        scope = { projectId: project.id, region: scope?.region || directory.regions[0].id };
        resetContext();
        if (former) {
          try { await api('signout', {}, former.token); } catch { /* The previous token expires independently. */ }
        }
        await loadOverview();
        notice = `Signed in as ${session.actor.name} in ${project.name}.`;
      }, 'project-scope', { resetFolds: true });
    }

    function signout() {
      return work('Signing out…', async () => {
        await api('signout', {});
        endSession();
        notice = 'Training session ended.';
      }, 'project-actor', { resetFolds: true });
    }

    function chooseScope(next) {
      return work('Loading project scope…', async () => {
        await loadOverview(null, next);
        const loaded = overview;
        resetContext();
        overview = loaded;
        scope = next;
      }, '', { resetFolds: true });
    }

    function checkAccess(project) {
      return work('Checking access…', async () => {
        const target = directory.projects.find(entry => entry.id === project);
        if (!target || session.projects.some(entry => entry.id === project)) return;
        try {
          await api('overview', { projectId: project, region: scope.region });
          accessCheck = { project, message: `The server allowed this request to ${target.name}. Review the role assignment.` };
        } catch (failure) {
          if (failure.status !== 403) throw failure;
          accessCheck = { project, message: `Access to ${target.name} was denied. An authorized reviewer can find this request in its audit trail.`, requestId: failure.requestId };
        }
      }, 'project-access-result');
    }

    function checkImportSize(body) {
      if (encoder.encode(JSON.stringify({ ...scope, ...body })).length > 8192) {
        throw new Error('This batch exceeds 8 KiB. Select fewer vaults for the import.');
      }
    }

    function previewImport(ids) {
      return work('Checking the import…', async () => {
        importPlan = null;
        const vaults = legacyVaults(scope.region).filter(entry => ids.includes(entry.legacyId));
        if (!vaults.length || vaults.length > 8 || vaults.length !== ids.length) {
          throw new Error('Select one to eight current Workshop vaults.');
        }
        checkImportSize({ vaults });
        const result = await api('import/preview', { ...scope, vaults });
        importPlan = { ...result, vaults };
      }, 'project-import-review', { openFold: 'import' });
    }

    function applyImport() {
      if (!importPlan?.canApply) return;
      return work('Importing vault metadata…', async () => {
        const { vaults, planToken } = importPlan;
        checkImportSize({ vaults, planToken, requestKey: '00000000-0000-0000-0000-000000000000' });
        const result = await mutate('import/apply', { vaults, planToken });
        importPlan = null;
        importIds = new Set();
        vaultPage = { cursor: null, back: [] };
        const count = `${number(result.imported)} ${result.imported === 1 ? 'vault' : 'vaults'} imported`;
        await confirmSave(result, `${count}, ${number(result.unchanged)} already present.`, () => loadOverview());
      }, 'project-feedback', { openFold: 'import' });
    }

    async function mutate(action, body) {
      const request = { ...scope, ...body };
      const signature = JSON.stringify([action, request]);
      if (retry?.signature !== signature) retry = { signature, key: crypto.randomUUID() };
      try {
        const result = await api(action, { ...request, requestKey: retry.key });
        retry = null;
        return result;
      } catch (failure) {
        if (failure.status >= 400 && failure.status < 500) retry = null;
        throw failure;
      }
    }

    async function confirmSave(result, message, sync) {
      notice = `${message}${result.replayed ? ' The original request was reused.' : ''}${result.requestId ? ` Request ${result.requestId}.` : ''}`;
      notify(notice);
      try {
        await sync();
      } catch (failure) {
        if (failure.status === 401) throw failure;
        error = 'The change was recorded. Refresh the project to reload current information.';
      }
    }

    function createVault(name) {
      return work('Creating vault…', async () => {
        const result = await mutate('vault/create', { name });
        draft.name = '';
        resetDetail();
        vaultPage = { cursor: null, back: [] };
        await confirmSave(result, `Vault ${result.vault.name} created.`, async () => {
          await loadOverview();
          await loadVault(result.vault.id);
        });
      }, 'project-vault-title', { resetFolds: true });
    }

    function openVault(id) {
      return work('Opening vault…', async () => {
        if (detail?.vault.id === id) return;
        resetDetail();
        await loadVault(id);
      }, 'project-vault-title', { resetFolds: true });
    }

    function pathLabels(raw) {
      const pairs = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const labels = new Map();
      for (const line of pairs) {
        const offset = line.indexOf('=');
        const key = line.slice(0, offset).trim();
        const label = line.slice(offset + 1).trim();
        if (offset < 1) throw new Error('Add one name=value label per line.');
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(key)) throw new Error('Use 1–32 lowercase letters, digits, or hyphens for a label name. Start with a letter.');
        if (encoder.encode(label).length > 64) throw new Error('Keep each label value within 64 UTF-8 bytes.');
        if (labels.has(key.toLowerCase())) throw new Error('Use each label name once.');
        labels.set(key.toLowerCase(), [key, label]);
      }
      if (labels.size > 8) throw new Error('A vault supports up to eight labels.');
      return Object.fromEntries(labels.values());
    }

    function editLabels(raw) {
      const { id, version } = detail.vault;
      const expectedVersion = draft.labelVersion ?? version;
      return work('Saving labels…', async () => {
        const labels = pathLabels(raw);
        const result = await mutate('vault/update', { vaultId: id, expectedVersion, labels });
        draft.labels = null;
        draft.labelVersion = null;
        detail.vault = result.vault;
        await confirmSave(result, 'Vault labels saved.', () => loadOverview());
      }, 'project-save-labels', { openFold: 'labels' });
    }

    function writeObject(key, content) {
      const vaultId = detail.vault.id;
      return work('Writing object…', async () => {
        if (encoder.encode(key).length > 100) throw new Error('Use an object key of at most 100 UTF-8 bytes.');
        if (encoder.encode(content).length > 1024) throw new Error('Keep object content within 1,024 UTF-8 bytes.');
        const result = await mutate('object/put', { vaultId, key, content });
        draft.key = '';
        draft.content = '';
        objectPreview = null;
        detail.vault = result.vault;
        objectPage = { cursor: null, back: [] };
        await confirmSave(result, 'Object written. One Brick was charged for the accepted write.', async () => {
          await loadOverview();
          await loadVault(vaultId);
        });
      }, 'project-object-key', { openFold: 'write' });
    }

    function readObject(object) {
      return work('Reading object…', async () => {
        const result = await api('object/get', { ...scope, vaultId: detail.vault.id, key: object.key });
        objectPreview = result.object;
        notice = `Object ${result.object.key} opened.`;
      }, 'project-close-preview');
    }

    function deleteObject(object, opener) {
      const vaultId = detail.vault.id;
      confirm('Delete object', `Remove ${object.key} from ${detail.vault.name}?`, opener, () => work('Deleting object…', async () => {
        const result = await mutate('object/delete', { vaultId, key: object.key, expectedVersion: object.version });
        if (objectPreview?.key === object.key) objectPreview = null;
        objectPage = { cursor: null, back: [] };
        await confirmSave(result, 'Object deleted.', async () => {
          await loadOverview();
          await loadVault(vaultId);
        });
      }, 'project-vault-title'));
    }

    function deleteVault(opener) {
      const vault = detail.vault;
      confirm('Delete empty vault', `Remove ${vault.name} from ${overview.project.name}?`, opener, () => work('Deleting vault…', async () => {
        const result = await mutate('vault/delete', { vaultId: vault.id, expectedVersion: vault.version });
        resetDetail();
        vaultPage = { cursor: null, back: [] };
        await confirmSave(result, 'Vault deleted.', () => loadOverview());
      }, 'project-vaults-title', { resetFolds: true }));
    }

    function stepPage(kind, direction) {
      const listing = kind === 'vault' ? overview : detail;
      const page = kind === 'vault' ? vaultPage : objectPage;
      const cursor = direction === 'next' ? listing.nextCursor : page.back.at(-1);
      if (direction === 'next' ? cursor == null : !page.back.length) return;
      return work('Loading results…', async () => {
        if (kind === 'vault') await loadOverview(cursor);
        else await loadVault(detail.vault.id, cursor);
        if (direction === 'next') page.back.push(page.cursor);
        else page.back.pop();
        page.cursor = cursor;
        notice = `Page ${page.back.length + 1} loaded.`;
      }, kind === 'vault' ? 'project-vaults-title' : 'project-objects-title');
    }

    async function copyId() {
      if (!detail) return;
      try {
        await navigator.clipboard.writeText(detail.vault.id);
        notify('Resource ID copied.');
      } catch {
        const element = panel?.querySelector('#project-current-id');
        if (!element) return;
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        element.focus();
        notify('Resource ID selected for copying.');
      }
    }

    function clickAction(event) {
      const button = event.target.closest('[data-project-action]');
      if (!button || button.disabled || busy) return;
      const action = button.dataset.projectAction;
      const item = detail?.objects[Number(button.dataset.objectIndex)];
      if (action === 'refresh') void refresh();
      else if (action === 'signout') void signout();
      else if (action === 'open-vault') void openVault(button.dataset.vaultId);
      else if (action === 'close-vault') { resetDetail(); render({ resetFolds: true, focusId: 'project-vaults-title' }); }
      else if (action === 'close-preview') { objectPreview = null; render({ focusId: 'project-objects-title' }); }
      else if (action === 'copy-id') void copyId();
      else if (action === 'read-object' && item) void readObject(item);
      else if (action === 'delete-object' && item && writeAccess()) deleteObject(item, button);
      else if (action === 'delete-vault' && detail?.vault.objectCount === 0 && writeAccess()) deleteVault(button);
      else if (action === 'import-apply' && writeAccess()) void applyImport();
      else if (action === 'reset-labels') { draft.labels = null; draft.labelVersion = null; render({ focusId: 'project-labels' }); }
      else if (/^(object|vault)-(next|previous)$/.test(action)) void stepPage(...action.split('-'));
    }

    function submitForm(event) {
      const form = event.target;
      if (!form.dataset.projectForm) return;
      event.preventDefault();
      if (busy) return;
      const data = new FormData(form);
      const type = form.dataset.projectForm;
      if (type === 'session') void enterRole(data.get('actorId'));
      else if (type === 'probe') void checkAccess(data.get('target'));
      else if (writeAccess()) {
        if (type === 'create') void createVault(data.get('name'));
        else if (type === 'labels') void editLabels(data.get('labels'));
        else if (type === 'write') void writeObject(data.get('key'), data.get('content'));
        else if (type === 'import-preview') void previewImport(data.getAll('source'));
      }
    }

    function updateDraft(event) {
      const { id, value: input } = event.target;
      if (id === 'project-vault-name') draft.name = input;
      else if (id === 'project-labels') {
        draft.labels = input;
        draft.labelVersion ??= detail.vault.version;
      } else if (id === 'project-object-key') draft.key = input;
      else if (id === 'project-object-content') {
        draft.content = input;
        const counter = panel.querySelector('#project-content-size');
        if (counter) counter.textContent = `${bytes(encoder.encode(input).length)} of 1,024 bytes`;
      }
    }

    function mount(element) {
      if (panel === element) return;
      panel = element;
      if (!panel) {
        detachHardware();
        return;
      }
      render();
      panel.addEventListener('click', clickAction);
      panel.addEventListener('submit', submitForm);
      panel.addEventListener('input', updateDraft);
      panel.addEventListener('change', event => {
        const { id, value: input } = event.target;
        if (busy) return;
        if (id === 'project-actor') actorChoice = input;
        else if (id === 'project-scope') void chooseScope({ ...scope, projectId: input });
        else if (id === 'project-region') void chooseScope({ ...scope, region: input });
        else if (event.target.name === 'source') {
          if (event.target.checked) importIds.add(input);
          else importIds.delete(input);
          importPlan = null;
          render({ focusId: id, openFold: 'import' });
        }
      });
      if ((!directory || session) && location.protocol !== 'file:') void refresh();
    }

    return Object.freeze({ view, mount });
  }

  window.KilnProjects = Object.freeze({ create });
}());
