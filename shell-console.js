(function () {
  'use strict';

  const transcriptLimit = 60;
  const historyLimit = 100;
  const commandLimit = window.KilnShellCommands?.maxLine || 600;
  const quickCommands = [
    ['project help', 'Show Shared Projects commands'],
    ['project use developer', 'Start a Shared Projects session'],
    ['project status', 'Check the active project'],
    ['help', 'Show shell and staging commands'],
    ['status', 'Check the active staging release'],
  ];

  function create({ esc, icon }) {
    const engine = window.KilnShellCommands?.create();
    const entries = [];
    const history = [];
    let historyPosition = -1;
    let historyDraft = '';
    let draft = '';
    let knownCompletion = null;
    let busy = false;
    let panel = null;
    let controls = null;
    let outputNodes = new WeakMap();

    function view() {
      return '<div data-shell-console></div>';
    }

    function markup() {
      if (!engine) return '<p class="panel kiln-shell-load-error">Kiln Shell could not load. Refresh the console to try again.</p>';
      return `<div class="kiln-shell-layout">
        <section class="kiln-shell-terminal" aria-labelledby="kiln-shell-heading">
          <header class="kiln-shell-bar">
            <div class="kiln-shell-title"><span class="kiln-shell-glyph">${icon('terminal', 19)}</span><div><h2 id="kiln-shell-heading">Terminal</h2><p data-shell-scope></p></div></div>
            <div class="kiln-shell-tools"><span class="kiln-shell-role" data-shell-role></span><button type="button" class="button kiln-shell-tool" data-shell-copy aria-label="Copy transcript">Copy transcript</button><button type="button" class="button kiln-shell-tool" data-shell-clear>Clear</button></div>
          </header>
          <div class="kiln-shell-output" data-shell-output role="region" aria-label="Command output" tabindex="0">
            <div class="kiln-shell-empty" data-shell-empty><p><strong>Ready for a command</strong></p><p>Try <code>project help</code> for Shared Projects or <code>help</code> for staging commands.</p></div>
            <ol class="kiln-shell-entries" data-shell-entries></ol>
          </div>
          <form class="kiln-shell-form" data-shell-form>
            <label class="visually-hidden" for="kiln-shell-command">Kiln command</label>
            <div class="kiln-shell-input-wrap"><span class="kiln-shell-prompt" aria-hidden="true"><span data-shell-prompt>kiln</span><span>›</span></span><input id="kiln-shell-command" type="text" name="command" maxlength="${commandLimit}" placeholder="Enter a command" aria-describedby="kiln-shell-keyboard" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"></div>
            <button type="submit" class="button kiln-shell-run" data-shell-run>Run <span aria-hidden="true">${icon('arrow', 16)}</span></button>
          </form>
          <div class="kiln-shell-completions" data-shell-completions hidden role="group" aria-label="Command completions"></div>
          <p class="kiln-shell-keyboard" id="kiln-shell-keyboard"><span><kbd>↑</kbd> <kbd>↓</kbd> History</span><span><kbd>Tab</kbd> Complete</span><span><kbd>Enter</kbd> Run</span></p>
          <span class="visually-hidden" role="status" data-shell-status></span>
        </section>
        <aside class="panel kiln-shell-reference" aria-labelledby="kiln-shell-quick-heading">
          <div class="kiln-shell-reference-heading"><h2 id="kiln-shell-quick-heading">Quick commands</h2><p>Run a command to get started.</p></div>
          <ul>${quickCommands.map(([command, description]) => `<li><button type="button" data-shell-quick="${esc(command)}"><span><code>${esc(command)}</code><small>${esc(description)}</small></span>${icon('right', 15)}</button></li>`).join('')}</ul>
          <p class="kiln-shell-scope"><a href="#projects">Shared Projects</a> and the <a href="#staging">staging lab</a> each have a training session.</p>
        </aside>
      </div>${location.protocol === 'file:' ? '<p class="panel kiln-shell-load-error">Open Kiln from its local server to run project and staging commands.</p>' : ''}`;
    }

    function announce(message) {
      if (controls) controls.status.textContent = message;
    }

    function updateControls() {
      if (!controls) return;
      const { actor, scope } = engine.getContext();
      controls.scope.textContent = scope;
      controls.role.textContent = actor?.name || 'No role selected';
      controls.prompt.textContent = actor?.id || 'kiln';
      controls.run.disabled = busy || !draft.trim();
      controls.clear.disabled = busy || !entries.length;
      controls.copy.disabled = !entries.length;
      controls.empty.hidden = entries.length > 0;
      for (const button of controls.quick) button.disabled = busy;
    }

    function makeEntry(entry) {
      const wrapper = document.createElement('li');
      const heading = document.createElement('div');
      const text = document.createElement('code');
      const badge = document.createElement('span');
      const output = document.createElement('pre');
      wrapper.className = 'kiln-shell-entry';
      heading.className = 'kiln-shell-echo';
      badge.className = 'kiln-shell-exit';
      text.textContent = `${entry.actor} › ${entry.command}`;
      heading.append(text, badge);
      wrapper.append(heading, output);
      outputNodes.set(entry, { wrapper, badge, output });
      updateEntry(entry);
      return wrapper;
    }

    function updateEntry(entry) {
      const node = outputNodes.get(entry);
      if (!node) return;
      node.badge.textContent = entry.pending ? 'Running' : entry.exitCode ? `Exit ${entry.exitCode}` : '';
      node.wrapper.classList.toggle('kiln-shell-entry-error', Boolean(entry.exitCode));
      node.output.textContent = entry.text;
      node.output.hidden = entry.pending || !entry.text;
    }

    function scrollOutput() {
      if (controls) controls.output.scrollTop = controls.output.scrollHeight;
    }

    function nearOutputEnd() {
      const output = controls?.output;
      return Boolean(output && output.scrollHeight - output.scrollTop - output.clientHeight < 32);
    }

    function refreshTranscript() {
      if (!controls) return;
      outputNodes = new WeakMap();
      controls.entries.replaceChildren(...entries.map(makeEntry));
      updateControls();
      scrollOutput();
    }

    function showCompletions(values = []) {
      if (!controls) return;
      const buttons = values.map(value => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button kiln-shell-tool';
        button.textContent = value.trimEnd();
        button.addEventListener('click', () => {
          setDraft(value);
          controls.input.focus();
        });
        return button;
      });
      controls.completions.replaceChildren(...buttons);
      controls.completions.hidden = buttons.length === 0;
    }

    function setDraft(value, fromHistory = false) {
      draft = value.slice(0, commandLimit);
      if (!fromHistory) historyPosition = -1;
      knownCompletion = null;
      if (controls) {
        if (controls.input.value !== draft) controls.input.value = draft;
        showCompletions();
        updateControls();
      }
    }

    function useHistory(direction) {
      if (!history.length) return;
      if (historyPosition < 0) {
        if (direction > 0) return;
        historyDraft = draft;
        historyPosition = history.length - 1;
      } else {
        historyPosition = Math.max(0, historyPosition + direction);
      }
      if (historyPosition === history.length) {
        setDraft(historyDraft);
      } else {
        setDraft(history[historyPosition], true);
      }
    }

    function handleKeys(event) {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape' && !controls.completions.hidden) {
        knownCompletion = null;
        showCompletions();
        return;
      }
      if (!event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        useHistory(event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (event.key !== 'Tab' || event.shiftKey || knownCompletion === draft) return;
      const { selectionStart, selectionEnd } = controls.input;
      if (selectionStart !== draft.length || selectionEnd !== draft.length) return;
      const choices = [...new Set(engine.complete(draft))].filter(choice => choice !== draft);
      if (!choices.length) return;
      event.preventDefault();
      if (choices.length === 1) {
        setDraft(choices[0]);
        announce(`Completed ${draft.trimEnd()}.`);
        return;
      }
      knownCompletion = draft;
      const displayChoices = choices.slice(0, 12);
      showCompletions(displayChoices);
      announce(`${displayChoices.length} completions shown. Tab through the controls to reach them, or keep typing.`);
    }

    function clearTranscript() {
      entries.length = 0;
      refreshTranscript();
      announce('Transcript cleared. Command history is still available.');
    }

    async function copyTranscript() {
      if (!entries.length) return;
      const activeControls = controls;
      const exportText = entries.map(entry => [
        `${entry.actor} > ${entry.command}`,
        entry.text,
        entry.exitCode ? `Exit ${entry.exitCode}` : '',
      ].filter(Boolean).join('\n')).join('\n\n');
      try {
        await navigator.clipboard.writeText(exportText);
        if (controls === activeControls) {
          controls.copy.textContent = 'Copied';
          announce('Transcript copied.');
        }
      } catch {
        if (controls !== activeControls) return;
        const range = document.createRange();
        range.selectNodeContents(controls.entries);
        controls.output.focus({ preventScroll: true });
        const selection = window.getSelection();
        if (!selection) {
          announce('Select and copy the transcript from the command output.');
          return;
        }
        selection.removeAllRanges();
        selection.addRange(range);
        controls.copy.textContent = 'Text selected';
        announce('Transcript selected. Use your device’s copy command.');
      }
    }

    async function run(line) {
      const command = line.trim();
      if (!command || busy) return;
      if (history[history.length - 1] !== command) history.push(command);
      if (history.length > historyLimit) history.shift();
      const activeControls = controls;
      busy = true;
      setDraft('');
      const entry = { actor: engine.getContext(command).actor?.id || 'kiln', command, pending: true, exitCode: 0, text: '' };
      entries.push(entry);
      if (entries.length > transcriptLimit) {
        entries.shift();
        controls?.entries.firstElementChild?.remove();
      }
      controls?.entries.append(makeEntry(entry));
      controls?.input.focus({ preventScroll: true });
      updateControls();
      scrollOutput();
      announce('Running command.');

      let result;
      try {
        result = await engine.run(command);
      } catch {
        result = { exitCode: 1, text: 'Kiln Shell could not finish this command. Try again.' };
      }
      busy = false;
      if (result.clear) {
        clearTranscript();
        return;
      }
      const followOutput = nearOutputEnd();
      entry.pending = false;
      entry.exitCode = result.exitCode;
      entry.text = result.text;
      updateEntry(entry);
      updateControls();
      if (followOutput || activeControls !== controls) scrollOutput();
      const firstLine = result.text.split('\n').find(line => line.trim())?.slice(0, 200) || '';
      announce(`${result.exitCode ? `Command ended with exit code ${result.exitCode}.` : 'Command completed.'} ${firstLine}`.trim());
    }

    function mount(nextPanel) {
      if (panel === nextPanel) return;
      panel = nextPanel;
      controls = null;
      knownCompletion = null;
      if (!panel) return;
      panel.innerHTML = markup();
      if (!engine) return;
      controls = {
        role: panel.querySelector('[data-shell-role]'), prompt: panel.querySelector('[data-shell-prompt]'),
        scope: panel.querySelector('[data-shell-scope]'),
        copy: panel.querySelector('[data-shell-copy]'), clear: panel.querySelector('[data-shell-clear]'),
        output: panel.querySelector('[data-shell-output]'), empty: panel.querySelector('[data-shell-empty]'),
        entries: panel.querySelector('[data-shell-entries]'), form: panel.querySelector('[data-shell-form]'),
        input: panel.querySelector('#kiln-shell-command'), run: panel.querySelector('[data-shell-run]'),
        completions: panel.querySelector('[data-shell-completions]'), status: panel.querySelector('[data-shell-status]'),
        quick: panel.querySelectorAll('[data-shell-quick]'),
      };
      controls.input.value = draft;
      controls.input.addEventListener('input', event => setDraft(event.target.value));
      controls.input.addEventListener('keydown', handleKeys);
      controls.form.addEventListener('submit', event => {
        event.preventDefault();
        void run(draft);
      });
      controls.clear.addEventListener('click', () => {
        clearTranscript();
        controls.input.focus({ preventScroll: true });
      });
      controls.copy.addEventListener('click', () => { void copyTranscript(); });
      controls.copy.addEventListener('focus', event => { event.currentTarget.textContent = 'Copy transcript'; });
      controls.copy.addEventListener('blur', event => { event.currentTarget.textContent = 'Copy transcript'; });
      for (const button of controls.quick) button.addEventListener('click', () => {
        controls.input.focus();
        void run(button.dataset.shellQuick);
      });
      refreshTranscript();
    }

    return { view, mount };
  }

  window.KilnShell = { create };
})();
