(function () {
  'use strict';

  const services = { objects: 'Object Vaults', functions: 'Functions', identities: 'Service Identities' };
  const roleTasks = {
    developer: 'Preview a release and review its changes.',
    approver: 'Review, approve, and apply a release plan.',
    operator: 'Run staging events, respond to incidents, and restore a previous release.',
  };

  function create({ esc, timestamp, number, notify }) {
    let panel = null;
    let actors = [];
    let actor = null;
    let token = '';
    let snapshot = null;
    let busy = '';
    let error = '';
    let notice = '';
    let selectedActor = '';
    let selectedPreset = 'regression';
    let selectedPlan = '';
    let selectedIncident = '';
    let resolutionDraft = '';
    let auditFilter = '';

    function view() {
      return '<div class="staging-console" data-staging-console></div>';
    }

    async function api(path, body) {
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 7000);
      try {
        const headers = { Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const request = { headers, signal: controller.signal, cache: 'no-store' };
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json';
          Object.assign(request, { method: 'POST', body: JSON.stringify(body) });
        }
        const response = await fetch(`/api/staging${path}`, request);
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) {
          const failure = new Error(result?.error || 'Start the current Kiln server and refresh the lab.');
          failure.status = response.status;
          throw failure;
        }
        return result;
      } catch (failure) {
        if (failure.name === 'AbortError' || failure instanceof TypeError) {
          throw new Error('The staging server did not respond. Refresh the lab to check the current state.');
        }
        throw failure;
      } finally { clearTimeout(deadline); }
    }

    const text = value => esc(value == null || value === '' ? '—' : value);
    const time = value => text(value ? timestamp(value, true) : null);
    const bricks = value => `${number(value)} ${value === 1 ? 'Brick' : 'Bricks'}`;
    const revision = value => value == null ? '—' : `Revision ${value}`;
    const label = value => String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, letter => letter.toUpperCase());
    const serviceName = id => services[id] || label(id);
    const status = (value, tone = 'neutral') => `<span class="status ${tone}"><span aria-hidden="true"></span>${text(value)}</span>`;
    const is = role => actor?.role === role;

    function showValue(value) {
      if (Array.isArray(value)) return value.length ? value.join(', ') : 'None';
      if (value && typeof value === 'object') return JSON.stringify(value);
      if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
      return value == null || value === '' ? '—' : String(value);
    }

    function options(items, selected, getLabel = item => item.name) {
      return items.map(item => `<option value="${esc(item.id)}"${item.id === selected ? ' selected' : ''}>${text(getLabel(item))}</option>`).join('');
    }

    function action(name, title, enabled = true, primary = false) {
      return `<button type="button" class="button ${primary ? 'primary' : 'secondary'}" data-staging-action="${name}"${busy || !enabled ? ' disabled' : ''}>${title}</button>`;
    }

    function frame(title, subtitle, inner, className = '') {
      return `<section class="panel staging-panel ${className}"><div class="staging-panel-heading"><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div><div class="staging-panel-body">${inner}</div></section>`;
    }

    function table(title, headers, rows, empty) {
      if (!rows.length) return `<p class="muted">${empty}</p>`;
      return `<div class="table-wrap staging-table" tabindex="0" role="region" aria-label="${title}"><table><caption class="visually-hidden">${title}</caption><thead><tr>${headers.map(header => `<th scope="col">${header}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
    }

    function training() {
      const file = location.protocol === 'file:';
      const select = `<select id="staging-actor" name="actorId" required${file || busy || !actors.length ? ' disabled' : ''}><option value=""${!selectedActor ? ' selected' : ''}>Choose a role</option>${options(actors, selectedActor)}</select>`;
      return `<section class="panel staging-session"><div class="staging-panel-heading"><h2>Training session</h2><p>${file ? 'Open the lab from the Kiln server to start a training session.' : actor ? `${text(actor.name)}. ${roleTasks[actor.role] || ''}` : 'Choose a role to practice your part of a staging release.'}</p></div><form data-staging-role-form class="staging-role-form"><div class="form-field"><label for="staging-actor">Training role</label>${select}</div><button class="button primary" type="submit"${file || busy || !actors.length ? ' disabled' : ''}>${actor ? 'Switch role' : 'Enter lab'}</button>${action('refresh', 'Refresh', !file)}</form></section>`;
    }

    function summary() {
      const { project, activeRelease, alert, wallet } = snapshot;
      const values = [
        ['Project', text(project.name), text(project.regionName || project.region || 'Shared staging environment')],
        ['Active release', text(revision(activeRelease.revision)), text(activeRelease.name)],
        ['Health alert', status(alert.status === 'triggered' ? 'Triggered' : 'Clear', alert.status === 'triggered' ? 'danger' : 'good'), text(alert.message)],
        ['Bricks balance', text(bricks(wallet.balance)), `${text(bricks(wallet.spent))} spent`],
      ];
      return `<dl class="staging-summary" aria-label="Staging overview">${values.map(([key, value, detail]) => `<div class="panel"><dt>${key}</dt><dd>${value}<small>${detail}</small></dd></div>`).join('')}</dl>`;
    }

    function progress() {
      const objectives = snapshot.objectives || [];
      if (!objectives.length) return '';
      const complete = objectives.filter(item => item.complete).length;
      return `<section class="panel staging-progress"><div class="staging-panel-heading"><h2>Lab objectives</h2><p>${number(complete)} of ${number(objectives.length)} complete</p></div><ul>${objectives.map(item => `<li><span class="staging-check ${item.complete ? 'done' : ''}" aria-hidden="true">${item.complete ? '✓' : ''}</span><span><span class="visually-hidden">${item.complete ? 'Complete. ' : 'Pending. '}</span>${text(item.description)}</span></li>`).join('')}</ul></section>`;
    }

    function planView() {
      const { plans, presets, activeRelease } = snapshot;
      const plan = plans.find(item => item.id === selectedPlan) || plans[0];
      const preset = presets.find(item => item.id === selectedPreset) || presets[0];
      const presetOptions = options(presets, preset?.id);
      const preview = `<form class="staging-inline-form" data-staging-preview-form><div class="form-field"><label for="staging-preset">Release preset</label><select id="staging-preset" name="presetId"${busy || !is('developer') || !presets.length ? ' disabled' : ''}>${presetOptions}</select></div><button type="submit" class="button primary"${busy || !is('developer') || !presets.length ? ' disabled' : ''}>Preview release</button></form><p class="muted">${is('developer') ? text(preset?.description) : 'The Developer previews changes for review.'}</p>`;
      if (!plan) return frame('Release plan', 'Review a change before sending it to staging.', `${preview}<p class="staging-empty">The Developer can start by previewing the regression preset.</p>`);
      const current = String(plan.baseRevision) === String(activeRelease.revision);
      const planStatus = !current && ['previewed', 'approved'].includes(plan.status) ? 'stale' : plan.status;
      const states = { previewed: 'Awaiting approval', approved: 'Approved', applied: 'Applied', stale: 'Stale' };
      const planSelect = plans.length > 1 ? `<div class="form-field staging-plan-picker"><label for="staging-plan">Review plan</label><select id="staging-plan"${busy ? ' disabled' : ''}>${options(plans, plan.id, item => `${item.name} · ${item.id}`)}</select></div>` : '';
      const changes = table('Planned changes', ['Resource', 'Before', 'After'], (plan.diff || []).map(change => `<tr><th scope="row">${text(serviceName(change.serviceId))}<small>${text(change.path)}</small></th><td>${text(showValue(change.before))}</td><td>${text(showValue(change.after))}</td></tr>`), 'This plan has no configuration changes.');
      const hint = planStatus === 'stale' ? 'The active revision changed. Ask the Developer for a fresh preview.' : is('developer') && planStatus === 'previewed' ? 'Check that the server rejects an approval from the Developer role and records the attempt.' : !is('approver') ? 'The Approver reviews and applies this plan.' : '';
      const buttons = is('developer') && planStatus === 'previewed' ? action('check-approval', 'Check approval permission') : action('approve', 'Approve plan', is('approver') && current && plan.status === 'previewed', true) + action('apply', 'Apply release', is('approver') && current && plan.status === 'approved', true);
      return frame('Release plan', 'Review a change before sending it to staging.', `${preview}${planSelect}<div class="staging-plan" data-staging-plan-id="${esc(plan.id)}" data-staging-plan-status="${esc(planStatus)}"><div class="staging-item-heading"><h3>${text(plan.name)}</h3>${status(states[planStatus] || label(planStatus), planStatus === 'stale' ? 'danger' : ['approved', 'applied'].includes(planStatus) ? 'good' : 'neutral')}</div><p class="muted">Based on ${text(revision(plan.baseRevision))} · ${text(bricks(plan.bricksPerRun))} per staging event</p>${changes}<div class="staging-buttons">${buttons}</div>${hint ? `<p class="muted">${hint}</p>` : ''}</div>`);
    }

    function checks() {
      const { runs, wallet, alert, activeRelease, deployments } = snapshot;
      const run = runs[0];
      const canRollback = activeRelease.presetId === 'regression' && deployments.some(item => item.presetId === 'healthy' && Number(item.revision) < Number(activeRelease.revision));
      const details = !run ? '<p class="staging-empty">Run a staging event to see each dependency check.</p>' : `<div class="staging-run" data-staging-run-outcome="${esc(run.outcome)}"><div class="staging-item-heading"><h3>Latest staging event</h3>${status(run.outcome === 'failed' ? 'Failed' : 'Healthy', run.outcome === 'failed' ? 'danger' : 'good')}</div><p class="muted">${text(revision(run.revision))} · ${time(run.at)}</p><ul class="staging-checks">${run.checks.map(check => `<li><div><strong>${text(serviceName(check.serviceId))}</strong><p>${text(check.message)}</p></div>${status(label(check.status), check.status === 'failed' ? 'danger' : check.status === 'passed' ? 'good' : 'neutral')}</li>`).join('')}</ul></div>`;
      const restoreHint = !is('operator') ? 'The Operator runs events and restores releases.' : activeRelease.rollbackOf && alert.status === 'triggered' ? 'Run a staging event to verify the restored release and clear the alert.' : !canRollback ? 'The restore action becomes available after the regression release is deployed.' : '';
      return frame('Release checks', `A staging event uses ${text(bricks(wallet.bricksPerRun))}.`, `<div class="staging-buttons">${action('run', 'Run staging event', is('operator'), true)}${action('rollback', 'Restore previous release', is('operator') && canRollback)}</div>${restoreHint ? `<p class="muted">${restoreHint}</p>` : ''}${alert.status === 'triggered' ? `<p class="staging-issue" data-staging-alert>${text(alert.message)}</p>` : ''}${details}`);
    }

    function deployment() {
      const { activeRelease, deployments } = snapshot;
      const resources = activeRelease.resources.map(resource => `<li><span>${text(serviceName(resource.serviceId))}</span><strong>${text(resource.name)}</strong><p>${text(showValue(resource.configuration))}</p></li>`).join('');
      const history = table('Release history', ['Revision', 'Release', 'Reason', 'Applied'], deployments.map(item => `<tr><th scope="row">${text(revision(item.revision))}</th><td>${text(item.name)}</td><td>${text(label(item.reason))}</td><td>${time(item.appliedAt)}</td></tr>`), 'Release history is empty.');
      return frame('Deployed resources', `Resources in ${text(revision(activeRelease.revision)).toLowerCase()}.`, `<ul class="staging-resource-grid">${resources}</ul><details data-staging-details="history"><summary>Release history</summary>${history}</details>`);
    }

    function eventActor(value) {
      if (value && typeof value === 'object') return value.name || value.role || value.id;
      return actors.find(item => item.id === value)?.name || value;
    }

    function walletView() {
      const { wallet } = snapshot;
      const rows = wallet.ledger.map(entry => `<tr><th scope="row">${text(entry.reason)}</th><td>${text(number(entry.delta))}</td><td>${text(number(entry.balanceAfter))}</td><td>${time(entry.at)}</td></tr>`);
      return frame('Bricks wallet', `${text(bricks(wallet.grant))} granted · ${text(bricks(wallet.spent))} spent · ${text(bricks(wallet.balance))} available`, table('Staging Bricks ledger', ['Reason', 'Change', 'Balance', 'Time'], rows, 'Run a staging event to see its charge here.'));
    }

    function incidentsView() {
      const incidents = snapshot.incidents || [];
      if (!incidents.length) {
        return frame('Incident response', '', '<p class="staging-empty">A failed staging event opens an incident here.</p>');
      }
      const incident = incidents.find(item => item.id === selectedIncident) || incidents[0];
      const tones = { open: 'danger', acknowledged: 'danger', recovered: 'good', closed: 'good' };
      const active = incident.status !== 'closed' && incident.status !== 'archived';
      const picker = incidents.length > 1 ? `<div class="form-field staging-incident-picker"><label for="staging-incident">Incident record</label><select id="staging-incident"${busy ? ' disabled' : ''}>${options(incidents, incident.id, item => `${item.id} · ${label(item.status)} · Cycle ${item.cycle}`)}</select></div>` : '';
      const evidence = [
        ['Opened', incident.openedAt, `${revision(incident.openedRevision)} · ${incident.openedRunId}`],
        ['Latest failure', incident.lastFailedAt, `${revision(incident.lastFailedRevision)} · ${incident.lastFailedRunId}`],
        ['Acknowledged', incident.acknowledgedAt, eventActor(incident.acknowledgedBy)],
        ['Recovery verified', incident.recoveredAt, `${revision(incident.recoveredRevision)} · ${incident.recoveredRunId}`],
        ['Closed', incident.closedAt, eventActor(incident.closedBy)],
        ['Archived', incident.archivedAt, 'Scenario reset'],
      ].filter(([, at]) => at);
      const timeline = `<dl class="staging-incident-evidence">${evidence.map(([title, at, detail]) => `<div><dt>${title}</dt><dd>${text(detail)}<small>${time(at)}</small></dd></div>`).join('')}</dl>`;
      const count = `${number(incident.failureCount)} failed ${incident.failureCount === 1 ? 'event' : 'events'}`;
      const summary = `<div class="staging-item-heading"><h3>${text(incident.title)}</h3>${status(label(incident.status), tones[incident.status])}</div><p class="muted">${text(incident.id)} · Cycle ${text(number(incident.cycle))} · ${text(count)}</p><p>${text(incident.impact)}</p>`;
      let next = '';
      if (active && !is('operator')) next = '<p class="muted">Switch to Operator to acknowledge or close this incident.</p>';
      else if (active && !incident.acknowledgedAt) next = `<div class="staging-buttons">${action('incident-acknowledge', 'Acknowledge incident', true, true)}</div>`;
      else if (active && !incident.recoveredRunId) next = '<p class="muted">Restore the healthy release and run another staging event to verify recovery before closing the incident.</p>';
      else if (active) next = `<form data-staging-incident-form class="staging-inline-form"><div class="form-field"><label for="staging-resolution">Resolution note</label><input id="staging-resolution" name="note" type="text" required minlength="3" maxlength="240" placeholder="What restored service?" value="${esc(resolutionDraft)}"${busy ? ' disabled' : ''}></div><button class="button primary" type="submit"${busy ? ' disabled' : ''}>Close incident</button></form>`;
      const note = incident.resolutionNote ? `<p><strong>Resolution</strong> ${text(incident.resolutionNote)}</p>` : '';
      return frame('Incident response', '', `${picker}<div class="staging-plan">${summary}${timeline}${note}${next}</div>`);
    }

    function audit() {
      const events = snapshot.audit.filter(entry => !auditFilter || entry.outcome === auditFilter);
      const rows = events.map(entry => `<tr><th scope="row">${text(label(entry.action))}<small>${text(eventActor(entry.actor))}</small></th><td>${text(label(entry.outcome))}</td><td>${text(entry.reason)}${entry.incidentId ? `<small>${text(entry.incidentId)}</small>` : ''}</td><td>${time(entry.at)}</td></tr>`);
      const outcomes = [...new Set(snapshot.audit.map(entry => entry.outcome).filter(Boolean))];
      const filter = outcomes.length > 1 ? `<div class="form-field staging-audit-filter"><label for="staging-audit-outcome">Audit outcome</label><select id="staging-audit-outcome"><option value="">All outcomes</option>${options(outcomes.map(id => ({ id, name: label(id) })), auditFilter)}</select></div>` : '';
      return frame('Audit trail', 'Follow previews, approvals, releases, and operator actions.', `${filter}${table('Staging audit trail', ['Action', 'Outcome', 'Reason', 'Time'], rows, 'There are no audit entries for this view.')}`);
    }

    function resetView() {
      return is('operator') ? `<details class="panel staging-reset" data-staging-details="reset"><summary>Restart scenario</summary><p class="muted">Restore the baseline release and reset the plans, runs, and Bricks balance for this shared project. Earlier audit entries and incident records remain available.</p>${action('reset', 'Reset scenario')}</details>` : '';
    }

    function focus(id) {
      if (id) panel?.querySelector(`#${id}:not(:disabled)`)?.focus({ preventScroll: true });
    }

    function render() {
      if (!panel) return;
      const active = panel.contains(document.activeElement) ? document.activeElement : null;
      const openDetails = Array.from(panel.querySelectorAll('details[open][data-staging-details]')).map(detail => detail.dataset.stagingDetails);
      panel.innerHTML = `${training()}<p class="staging-message" role="status" id="staging-feedback" tabindex="-1"${busy || notice ? '' : ' hidden'}>${text(busy || notice)}</p><p class="form-error" role="alert" id="staging-error" tabindex="-1"${error ? '' : ' hidden'}>${text(error)}</p>${snapshot ? `${summary()}${progress()}<div class="staging-columns">${planView()}${checks()}</div>${incidentsView()}${deployment()}<div class="staging-columns staging-records">${walletView()}${audit()}</div>${resetView()}` : ''}`;
      panel.setAttribute('aria-busy', busy ? 'true' : 'false');
      panel.querySelectorAll('details[data-staging-details]').forEach(detail => { detail.open = openDetails.includes(detail.dataset.stagingDetails); });
      if (active?.id) focus(active.id);
    }

    async function overview() {
      snapshot = await api('/overview');
      actor = snapshot.actor || actor;
      if (!snapshot.plans.some(plan => plan.id === selectedPlan)) selectedPlan = snapshot.plans[0]?.id || '';
      const incidents = snapshot.incidents || [];
      if (!incidents.some(incident => incident.id === selectedIncident)) {
        selectedIncident = incidents[0]?.id || '';
        resolutionDraft = '';
      }
      if (!snapshot.audit.some(entry => entry.outcome === auditFilter)) auditFilter = '';
    }

    async function work(progressText, perform, doneFocus = '') {
      if (busy || location.protocol === 'file:') return;
      busy = progressText;
      error = '';
      notice = '';
      render();
      try {
        await perform();
      } catch (failure) {
        if (failure.status === 401) {
          token = '';
          actor = null;
          snapshot = null;
          error = 'The training session ended. Choose a role to start again.';
        } else error = failure.message;
      } finally {
        busy = '';
        render();
        focus(error && doneFocus ? 'staging-error' : doneFocus);
      }
    }

    function refresh() {
      return work('Refreshing staging…', async () => {
        actors = (await api('/actors')).actors;
        if (token) await overview();
      });
    }

    function enter(id) {
      return work('Starting a training session…', async () => {
        const session = await api('/session', { actorId: id });
        token = session.token;
        actor = session.actor;
        selectedActor = actor.id;
        snapshot = null;
        await overview();
        notice = `Training as ${actor.name}.`;
      }, 'staging-actor');
    }

    const requests = {
      preview: ['Previewing release…', 'Release plan ready for review.'],
      approve: ['Approving plan…', 'Release plan approved.'],
      apply: ['Applying release…', 'Release applied to staging.'],
      run: ['Running a staging event…', 'Staging event recorded.'],
      rollback: ['Restoring release…', 'Previous release restored.'],
      reset: ['Resetting scenario…', 'Staging scenario reset.'],
      'incident-acknowledge': ['Acknowledging incident…', 'Incident acknowledged.', '/incidents/acknowledge'],
      'incident-close': ['Closing incident…', 'Incident closed.', '/incidents/close'],
    };

    function mutate(name, body) {
      const [progressText, message, path = `/${name}`] = requests[name];
      return work(progressText, async () => {
        const result = await api(path, body);
        if (result.plan) selectedPlan = result.plan.id;
        if (name === 'reset') selectedPlan = '';
        if (name === 'run' && result.run?.outcome === 'failed') selectedIncident = '';
        if (name === 'incident-close' || name === 'reset') resolutionDraft = '';
        snapshot = null;
        await overview();
        notice = name === 'run' && result.run?.outcome === 'failed' ? 'Staging event failed. Review the dependency checks and alert.' : message;
        if (name === 'apply' || name === 'rollback') notify(notice);
      }, 'staging-feedback');
    }

    function checkApproval() {
      return work('Checking approval permission…', async () => {
        try {
          await api('/approve', { planId: selectedPlan });
        } catch (failure) {
          if (failure.status !== 403) throw failure;
          await overview();
          notice = `${failure.message} The attempt is recorded in the audit trail.`;
          return;
        }
        await overview();
        throw new Error('Approval succeeded unexpectedly. Check the staging role policy.');
      }, 'staging-feedback');
    }

    function mount(element) {
      if (panel === element) return;
      panel = element;
      if (!panel) return;
      render();
      panel.addEventListener('change', event => {
        const control = event.target;
        if (control.id === 'staging-actor') selectedActor = control.value;
        else if (control.id === 'staging-preset') { selectedPreset = control.value; render(); }
        else if (control.id === 'staging-plan') { selectedPlan = control.value; render(); }
        else if (control.id === 'staging-incident') { selectedIncident = control.value; resolutionDraft = ''; render(); }
        else if (control.id === 'staging-audit-outcome') { auditFilter = control.value; render(); }
      });
      panel.addEventListener('input', event => {
        if (event.target.id === 'staging-resolution') {
          resolutionDraft = event.target.value;
          event.target.setCustomValidity('');
        }
      });
      panel.addEventListener('submit', event => {
        event.preventDefault();
        if (event.target.matches('[data-staging-role-form]') && selectedActor) void enter(selectedActor);
        if (event.target.matches('[data-staging-preview-form]') && is('developer')) void mutate('preview', { presetId: selectedPreset });
        if (event.target.matches('[data-staging-incident-form]') && is('operator') && selectedIncident) {
          const input = event.target.elements.note;
          const note = input.value.trim();
          if (note.length < 3) {
            input.setCustomValidity('Enter at least three characters for the resolution note.');
            input.reportValidity();
          } else void mutate('incident-close', { incidentId: selectedIncident, note });
        }
      });
      panel.addEventListener('click', event => {
        const button = event.target.closest('[data-staging-action]');
        if (!button || button.disabled || busy) return;
        const name = button.dataset.stagingAction;
        if (name === 'refresh') void refresh();
        else if (name === 'check-approval' && is('developer')) void checkApproval();
        else if (name === 'approve' || name === 'apply') void mutate(name, { planId: selectedPlan });
        else if (name === 'incident-acknowledge' && is('operator') && selectedIncident) void mutate(name, { incidentId: selectedIncident });
        else if (Object.hasOwn(requests, name) && is('operator')) void mutate(name, {});
      });
      void refresh();
    }

    return Object.freeze({ view, mount });
  }

  window.KilnStaging = Object.freeze({ create });
}());
