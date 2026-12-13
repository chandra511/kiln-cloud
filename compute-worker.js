(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const form = byId('pairing-form');
  const codeInput = byId('pair-code');
  const pairingPanel = byId('pairing-panel');
  const sharingPanel = byId('sharing-panel');
  const pairButton = byId('pair-button');
  const pairError = byId('pair-error');
  const stoppedMessage = byId('stopped-message');
  const connectionState = byId('connection-state');
  const jobNote = byId('job-note');
  const jobLimits = new Set([500_000, 2_000_000, 8_000_000]);
  const maxRangeEnd = 1_000_000_000_000;
  const maxRangeSpan = 1_000_000_000;
  const maxRuntimeMs = 900_000;
  const number = new Intl.NumberFormat();
  const logicalCores = Math.min(256, Math.max(1, Math.floor(Number(navigator.hardwareConcurrency) || 1)));
  const memoryGiB = Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null;
  const platform = (navigator.userAgentData?.platform || navigator.platform || 'Browser').slice(0, 40);
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let session;
  let pairing;

  function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  function notice(element, message = '') {
    setText(element, message);
    element.hidden = !message;
  }

  function setConnection(message) {
    setText(connectionState, document.hidden ? 'Finishing current jobs while tab is hidden' : message);
  }

  function supportedJob(job) {
    if (typeof job?.id !== 'string' || typeof job.leaseId !== 'string' || !job.id || !job.leaseId) return false;
    if (job.kind === 'prime-count') return jobLimits.has(job.limit);
    return job.kind === 'prime-range' && Number.isSafeInteger(job.start) && Number.isSafeInteger(job.end)
      && job.start >= 0 && job.end >= job.start && job.end <= maxRangeEnd && job.end - job.start + 1 <= maxRangeSpan;
  }

  function describeJob(job) {
    return job.kind === 'prime-range'
      ? `Counting primes from ${number.format(job.start)} to ${number.format(job.end)}.`
      : `Counting primes up to ${number.format(job.limit)}.`;
  }

  function showCounts(current) {
    setText(byId('busy-slots'), number.format(current.jobs.size));
    setText(byId('completed-jobs'), number.format(current.completed));
  }

  async function post(path, body, { token, signal, keepalive } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else if (signal) signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 8000);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`/api/compute/${path}`, {
        method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', redirect: 'error',
        signal: controller.signal, keepalive: Boolean(keepalive),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        const error = new Error(typeof payload?.error === 'string' ? payload.error.slice(0, 240) : 'The compute coordinator could not process the request.');
        error.status = response.status;
        throw error;
      }
      return payload;
    } finally {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  function postFor(current, endpoint, body = {}) {
    return post(endpoint, body, { token: current.token, signal: current.controller.signal });
  }

  function forgetJob(current, entry) {
    if (entry.worker) entry.worker.terminate();
    current.jobs.delete(entry.job.leaseId);
    showCounts(current);
  }

  function stop(current, message, restoreFocus = true) {
    if (session !== current) return;
    session = undefined;
    current.controller.abort();
    clearTimeout(current.timer);
    for (const entry of current.jobs.values()) if (entry.worker) entry.worker.terminate();
    current.jobs.clear();
    void post('worker/disconnect', {}, { token: current.token, keepalive: true }).catch(() => {});
    sharingPanel.hidden = true;
    pairingPanel.hidden = false;
    notice(stoppedMessage, message);
    if (restoreFocus) codeInput.focus();
  }

  function schedule(current, delay) {
    clearTimeout(current.timer);
    if (session === current && !current.polling) {
      current.timer = setTimeout(() => void poll(current), delay);
    }
  }

  function reconcile(current, leases) {
    if (!Array.isArray(leases)) return;
    for (const [leaseId, entry] of current.jobs) {
      if (entry.reporting || leases.includes(leaseId)) continue;
      forgetJob(current, entry);
      setText(jobNote, 'The coordinator released an assigned job.');
    }
  }

  async function report(current, entry, result) {
    const elapsedMs = result?.elapsedMs;
    if (!Number.isInteger(result?.primeCount) || result.primeCount < 0 || !Number.isInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > maxRuntimeMs) {
      stop(current, 'The device could not finish the job. Pair again to resume sharing.');
      return;
    }
    const { id, leaseId } = entry.job;
    const body = { jobId: id, leaseId, primeCount: result.primeCount, elapsedMs };
    for (let attempt = 0; attempt < 3 && session === current; attempt++) {
      try {
        const reply = await postFor(current, 'worker/result', body);
        if (session !== current) return;
        if (reply.job?.status === 'completed') {
          current.completed++;
          setText(jobNote, `Completed prime count. Found ${number.format(result.primeCount)} primes in ${number.format(elapsedMs)} ms.`);
        } else {
          setText(jobNote, 'The coordinator could not verify this result. Review the job in Kiln Cloud.');
        }
        break;
      } catch (error) {
        if (session !== current) return;
        if (error.status === 401 || error.status === 403) {
          stop(current, 'This device is no longer paired. Enter a new code to share again.');
          return;
        }
        if (error.status && error.status < 500) {
          setText(jobNote, 'The coordinator already released or rejected this job.');
          break;
        }
        if (attempt === 2) {
          setText(jobNote, 'Could not deliver the result. The coordinator can retry the job.');
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
    if (session !== current) return;
    forgetJob(current, entry);
    schedule(current, 0);
  }

  function startReadyJobs(current) {
    for (const entry of current.jobs.values()) {
      if (entry.worker || entry.reporting) continue;
      let worker;
      try { worker = new Worker('compute-task.js'); }
      catch {
        stop(current, 'This browser could not start its compute worker.');
        return;
      }
      entry.worker = worker;
      worker.addEventListener('message', event => {
        if (session !== current || !current.jobs.has(entry.job.leaseId)) return;
        worker.terminate();
        entry.worker = null;
        entry.reporting = true;
        void report(current, entry, event.data);
      }, { once: true });
      worker.addEventListener('error', () => {
        stop(current, 'This browser could not run its compute worker.');
      }, { once: true });
      const { kind, limit, start, end } = entry.job;
      worker.postMessage({ kind, limit, start, end });
      setText(jobNote, describeJob(entry.job));
    }
  }

  async function poll(current) {
    if (session !== current || current.polling) return;
    // A hidden tab claims no new work but keeps sending heartbeats, which renew the leases of running jobs.
    if (document.hidden && !current.jobs.size) return;
    current.polling = true;
    try {
      for (let index = 0; index < current.slots && session === current; index++) {
        const atCapacity = document.hidden || current.jobs.size >= current.slots;
        const result = await postFor(current, 'worker/claim', atCapacity ? { heartbeatOnly: true } : {});
        if (session !== current) return;
        setConnection('Sharing compute');
        current.failures = 0;
        reconcile(current, result.activeLeaseIds);
        const job = result.job;
        if (job) {
          if (!supportedJob(job) || current.jobs.has(job.leaseId) || current.jobs.size >= current.slots) {
            stop(current, 'The coordinator sent an unsupported job. Sharing stopped.');
            return;
          }
          current.jobs.set(job.leaseId, { job, worker: null, reporting: false });
          showCounts(current);
        }
        startReadyJobs(current);
        if (!job || atCapacity) break;
      }
    } catch (error) {
      if (session !== current) return;
      if (error.status === 401 || error.status === 403) {
        stop(current, 'This device is no longer paired. Enter a new code to share again.');
        return;
      }
      current.failures++;
      setConnection('Reconnecting to coordinator');
    } finally {
      current.polling = false;
      schedule(current, Math.min(15_000, current.heartbeat * (1 + current.failures)));
    }
  }

  function beginSession(payload, settings) {
    const heartbeat = Number(payload.heartbeatSeconds) * 1000;
    session = {
      token: payload.token, slots: settings.slots, completed: 0, failures: 0, jobs: new Map(), controller: new AbortController(),
      heartbeat: Number.isFinite(heartbeat) && heartbeat >= 1000 && heartbeat <= 15_000 ? heartbeat : 5000,
    };
    const title = byId('device-title');
    setText(title, settings.name);
    const pool = payload.projectId === 'sandbox' ? 'Sandbox project' : payload.projectId === 'staging' ? 'Staging project' : 'Workshop device pool';
    setText(byId('device-pool'), pool);
    setText(byId('shared-slots'), number.format(settings.slots));
    setText(jobNote, 'Waiting for a job.');
    showCounts(session);
    setConnection('Sharing compute');
    sharingPanel.hidden = false;
    pairingPanel.hidden = true;
    title.focus();
    schedule(session, 0);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pairing || session) return;
    notice(pairError);
    notice(stoppedMessage);
    const data = new FormData(form);
    const code = String(data.get('code') || '').replace(/[\s-]/g, '').toUpperCase();
    const name = String(data.get('name') || '').trim();
    if (!/^[A-F0-9]{12}$/.test(code) || !name) {
      notice(pairError, 'Enter a 12-character pairing code and a device name.');
      return;
    }
    const slots = Number(data.get('slots'));
    const settings = { code, name, kind: data.get('kind'), platform, logicalCores, memoryGiB, slots };
    const controller = new AbortController();
    pairing = controller;
    pairButton.disabled = true;
    setText(pairButton, 'Pairing…');
    try {
      const result = await post('pair', settings, { signal: controller.signal });
      if (pairing !== controller) return;
      if (typeof result.token !== 'string' || !result.token || typeof result.deviceId !== 'string' || !result.deviceId) {
        throw new Error('The coordinator returned an incomplete pairing response.');
      }
      codeInput.value = '';
      beginSession(result, settings);
    } catch (error) {
      if (pairing === controller) notice(pairError, error.status ? error.message : 'Could not pair this device. Check the connection and pairing code, then try again.');
    } finally {
      if (pairing === controller) pairing = undefined;
      pairButton.disabled = false;
      setText(pairButton, 'Pair and start sharing');
    }
  });

  byId('stop-button').addEventListener('click', () => {
    if (session) stop(session, 'Sharing stopped. Enter a new pairing code to start again.');
  });
  document.addEventListener('visibilitychange', () => {
    if (!session) return;
    setConnection('Connecting to coordinator');
    schedule(session, 0);
  });
  window.addEventListener('pagehide', () => {
    pairing?.abort();
    pairing = undefined;
    if (session) stop(session, 'Sharing stopped when the browser left this page.', false);
  });

  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);
  if ((window.location.protocol !== 'https:' && !(window.location.protocol === 'http:' && loopback)) || typeof Worker !== 'function') {
    notice(byId('unavailable'), 'Open the device link from Kiln Cloud in a browser that supports Web Workers. Use the HTTPS link on other devices.');
    return;
  }

  byId('device-name').value = mobile ? 'Mobile browser' : 'My browser';
  byId('device-kind').value = mobile ? 'mobile' : 'browser';
  const availableSlots = Math.min(4, logicalCores);
  const slotOptions = byId('device-slots');
  for (let slots = 2; slots <= availableSlots; slots++) slotOptions.add(new Option(`${slots} slots`, String(slots)));
  setText(byId('slot-help'), `Browser estimate: ${logicalCores} logical ${logicalCores === 1 ? 'thread' : 'threads'}${memoryGiB === null ? '' : `, ${memoryGiB} GiB memory`}.`);
  pairingPanel.hidden = false;
})();
