(function () {
  'use strict';

  const model = window.KilnCloud;
  const learning = window.KilnLearning;
  const advisor = window.KilnAdvisor;
  const root = document.querySelector('#workspace');
  const dialog = document.querySelector('#resource-dialog');
  const notifications = document.querySelector('#notifications');
  if (!model || !learning) {
    root.textContent = 'The console could not load. Open index.html from the complete project folder.';
    return;
  }

  let storage;
  try { storage = window.localStorage; } catch { /* The simulator can run in memory. */ }
  const store = model.createStore(storage);
  const workshopSession = trackWorkshopSession(storage);
  const advisorState = { connection: 'idle', models: [], model: null, question: '', answer: null, error: '', pending: null, lookup: null };
  const serviceIndex = new Map([...model.SERVICES, ...learning.catalog].map(service => [service.id, service]));
  const practiceIds = new Set(model.SERVICES.map(service => service.id));
  const featured = ['machines', 'objects', 'networks', 'functions', 'identities', 'signals', 'tables'];
  const resourceDocs = new Map();
  const viewPreferences = new Map();
  const filterAttributes = ['data-view-query', 'data-view-filter', 'data-practice-only', 'data-inventory-scope', 'data-ledger-filter'];
  const filterSelector = filterAttributes.map(attribute => `[${attribute}]`).join(', ');
  const labKey = 'kiln-cloud-labs-v1';
  let labProgress = {};
  try {
    const saved = JSON.parse(storage?.getItem(labKey) || '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) labProgress = saved;
  } catch { /* An invalid value starts a fresh checklist. */ }

  const icons = {
    brand: '<path d="M4 20V9l3-4h10l3 4v11H4zM8 20v-7l4-3 4 3v7M8 8h8"/>',
    home: '<path d="M3 11 12 3l9 8v9h-6v-6H9v6H3z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    layers: '<path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
    activity: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
    flask: '<path d="M9 3h6m-5 0v7L4.4 19a1 1 0 0 0 .85 1.5h13.5a1 1 0 0 0 .85-1.5L14 10V3M8 15h8"/>',
    book: '<path d="M12 6a6 6 0 0 0-5-2H3v15h4a6 6 0 0 1 5 2 6 6 0 0 1 5-2h4V4h-4a6 6 0 0 0-5 2zM12 6v15"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z"/>',
    chevron: '<path d="m8 10 4 4 4-4"/>',
    right: '<path d="m10 7 5 5-5 5"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    external: '<path d="M13 4h7v7m0-7-9 9m7 0v6H5V6h6"/>',
    machine: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01m0 9h.01M12 7.5h4m-4 9h4"/>',
    vault: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="12" cy="12" r="4"/><path d="M12 8v2m0 4v2m-4-4h2m4 0h2"/>',
    function: '<path d="m13 3-7 10h5l-1 8 8-11h-5l1-7z"/>',
    identity: '<circle cx="9" cy="9" r="4"/><path d="m12 12 8 8m-4-4 2-2m0 4 2-2"/>',
    monitor: '<path d="M4 4v16h16M8 15l4-5 3 2 4-5"/><circle cx="19" cy="7" r="1"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 10v10"/>',
    network: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4m-6 4v-4h12v4"/>',
    brick: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 12h18M9 6v6m6 0v6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    filter: '<path d="M4 7h16M7 12h10m-7 5h4"/>',
    terminal: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    spark: '<path d="M12 3c1 5 3 7 8 9-5 1-7 3-8 8-1-5-3-7-8-8 5-2 7-4 8-9zm6 0v4m-2-2h4M5 17v4m-2-2h4"/>',
  };

  const serviceIcon = { machines: 'machine', objects: 'vault', networks: 'network', functions: 'function', identities: 'identity', signals: 'monitor', tables: 'table' };
  const categoryIcons = { Compute: 'machine', Storage: 'vault', Networking: 'network', Data: 'table', Observability: 'monitor', Automation: 'function', Delivery: 'terminal', 'Identity & Security': 'identity' };
  const categoryColors = { Compute: 'orange', Storage: 'green', Data: 'purple', Networking: 'blue', 'Identity & Security': 'rose', Observability: 'blue', Automation: 'purple', Delivery: 'orange', Governance: 'green', 'Applied AI': 'purple' };
  const viewTitles = { home: 'Overview', services: 'Service catalog', regions: 'Region directory', resources: 'Inventory', projects: 'Shared Projects', compute: 'Connected compute', staging: 'Staging release lab', shell: 'Kiln Shell', activity: 'Activity log', advisor: 'Advisor', labs: 'Guided labs', docs: 'Documentation', credits: 'Bricks wallet' };
  const numbers = new Intl.NumberFormat(undefined);
  const connectedCompute = window.KilnCompute?.create({ esc, timestamp, number: value => numbers.format(value), notify: announce,
    confirm(title, description, opener, operation) {
      showForm({ title, description, opener, danger: true, onSubmit() { void operation(); } });
    },
  });
  const stagingLab = window.KilnStaging?.create({ esc, timestamp, number: value => numbers.format(value), notify: announce });
  const sharedProjects = window.KilnProjects?.create({ esc, icon, timestamp, number: value => numbers.format(value), notify: announce,
    legacyVaults(region) {
      return store.list('objects', 'all').filter(vault => vault.region === region).map(vault => ({
        legacyId: vault.id,
        name: vault.name,
        region: vault.region,
        objects: vault.properties.objects.map(({ key, size }) => ({ key, size })),
      }));
    },
    confirm(title, description, opener, operation) {
      showForm({ title, description, opener, danger: true, onSubmit() { void operation(); } });
    },
  });
  const kilnShell = window.KilnShell?.create({ esc, icon, notify: announce });
  const sortNames = { name: 'Name', service: 'Service', status: 'Status', region: 'Region', created: 'Created' };
  const mobileLayout = matchMedia('(max-width: 660px)');
  const prerequisiteServices = {
    subnetId: ['networks', 'Create a subnet in a private network.'],
    identityId: ['identities', 'Create an identity that trusts Functions.'],
    machineId: ['machines', 'Launch a machine in this region.'],
    functionId: ['functions', 'Create a function in the vault’s home region.'],
  };

  function trackWorkshopSession(storageArea) {
    const key = 'kiln-workshop-opens-v1';
    let opens = 0;
    let openedAt;
    let lastSeenAt;
    let foregroundSince;
    let elapsed;

    function start(reset = false) {
      try {
        const previous = Number(storageArea?.getItem(key));
        opens = (reset || !Number.isSafeInteger(previous) || previous < 0 || previous === Number.MAX_SAFE_INTEGER ? 0 : previous) + 1;
        storageArea?.setItem(key, String(opens));
      } catch { opens = reset ? 1 : opens + 1; }
      openedAt = new Date().toISOString();
      lastSeenAt = openedAt;
      elapsed = 0;
      foregroundSince = document.visibilityState === 'visible' ? performance.now() : null;
    }

    function setVisible(visible) {
      const time = performance.now();
      if (foregroundSince !== null) elapsed += Math.max(0, time - foregroundSince);
      foregroundSince = visible ? time : null;
      lastSeenAt = new Date().toISOString();
    }

    start();
    document.addEventListener('visibilitychange', () => setVisible(document.visibilityState === 'visible'));
    window.addEventListener('pagehide', () => setVisible(false));
    window.addEventListener('pageshow', event => { if (event.persisted) setVisible(document.visibilityState === 'visible'); });
    return {
      get() {
        const visible = foregroundSince !== null;
        const foregroundSeconds = Math.floor((elapsed + (visible ? Math.max(0, performance.now() - foregroundSince) : 0)) / 1000);
        return { opens, openedAt, lastSeenAt: visible ? new Date().toISOString() : lastSeenAt, foregroundSeconds };
      },
      reset() { start(true); },
    };
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function icon(name, size = 19) {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${icons[name] || icons.grid}</svg>`;
  }

  function badge(service, small = false) {
    return `<span class="service-icon ${categoryColors[service.category] || 'green'}${small ? ' small' : ''}">${icon(serviceIcon[service.id] || categoryIcons[service.category] || 'layers', small ? 17 : 23)}</span>`;
  }

  function safeURL(value) {
    const url = String(value ?? '');
    return /^https:\/\//i.test(url) ? esc(url) : '#';
  }

  function route() {
    try {
      const [page = '', id = '', detail = ''] = location.hash.slice(1).split('/').map(decodeURIComponent);
      return { page: page === 'cost' ? 'credits' : page || 'home', id: page === 'service' ? model.canonicalServiceId(id) : id, detail };
    } catch { return { page: 'home', id: '', detail: '' }; }
  }

  function serviceHref(serviceId, resourceId = '') {
    return `#service/${encodeURIComponent(serviceId)}${resourceId ? `/${encodeURIComponent(resourceId)}` : ''}`;
  }

  function regionName(id) {
    return model.REGIONS.find(region => region.id === id)?.name || (id === 'directory' ? 'Workspace directory' : id || 'Workspace');
  }

  function currentResources() { return store.list(undefined, 'all'); }

  function timestamp(value, full = false) {
    if (value == null || value === '') return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat(undefined, { dateStyle: full ? 'medium' : 'short', timeStyle: 'short' }).format(date);
  }

  function scopeLabel(service) {
    if (service.scope === 'directory') return 'Workspace directory';
    if (service.scope === 'workspace') return service.id === 'objects' ? 'All regions' : 'Workspace-wide';
    if (service.scope === 'edge') return 'Edge';
    return service.scope === 'regional' ? regionName(store.getRegion()) : 'Workspace';
  }

  function status(value) {
    const label = String(value || 'Available').replace(/_/g, ' ');
    const normalized = label.toLowerCase();
    const color = /alarm|alerting|error|failed|retired/.test(normalized) ? 'danger' : /stopped|paused|insufficient|awaiting|disabled|pending|creating/.test(normalized) ? 'neutral' : 'good';
    return `<span class="status ${color}"><span></span>${esc(label)}</span>`;
  }

  function navLink(href, label, glyph, active, isCurrentPage = active) {
    return `<a class="nav-link${active ? ' current' : ''}" ${isCurrentPage ? 'aria-current="page"' : ''} href="${href}">${icon(glyph, 18)}<span>${esc(label)}</span></a>`;
  }

  function shell(current, content) {
    const favorites = store.favorites();
    const region = store.getRegion();
    const balance = store.credits().balance;
    const viewName = current.page === 'service' ? serviceIndex.get(current.id)?.name : viewTitles[current.page];
    const sharedScope = ['projects', 'staging', 'shell'].includes(current.page);
    return `<aside class="sidebar" id="sidebar">
      <a class="brand" href="#home"><span class="brand-mark">${icon('brand', 24)}</span><span><strong>Kiln Cloud</strong><small>Infrastructure workshop</small></span></a>
      <nav class="side-nav" aria-label="Workspace navigation">
        <div class="nav-group"><div class="nav-label">Workspace</div>
          ${navLink('#home', 'Overview', 'home', current.page === 'home')}
          ${navLink('#services', 'Service catalog', 'grid', ['services', 'service'].includes(current.page), current.page === 'services')}
          ${navLink('#regions', 'Region directory', 'globe', current.page === 'regions')}
          ${navLink('#resources', 'Inventory', 'layers', current.page === 'resources')}
          ${navLink('#projects', 'Shared Projects', 'layers', current.page === 'projects')}
          ${navLink('#compute', 'Connected compute', 'machine', current.page === 'compute')}
          ${navLink('#staging', 'Staging release lab', 'layers', current.page === 'staging')}
          ${navLink('#shell', 'Kiln Shell', 'terminal', current.page === 'shell')}
          ${navLink('#activity', 'Activity log', 'activity', current.page === 'activity')}
          ${navLink('#credits', 'Bricks wallet', 'brick', current.page === 'credits')}
          ${navLink('#advisor', 'Advisor', 'spark', current.page === 'advisor')}
        </div>
        <div class="nav-group"><div class="nav-label">Learn</div>
          ${navLink('#labs', 'Guided labs', 'flask', current.page === 'labs', current.page === 'labs' && !current.id)}
          ${navLink('#docs', 'Documentation', 'book', current.page === 'docs', current.page === 'docs' && !current.id)}
        </div>
        ${favorites.length ? `<div class="nav-group"><div class="nav-label">Favorites</div>${favorites.filter(id => serviceIndex.has(id)).map(id => navLink(serviceHref(id), serviceIndex.get(id).name, serviceIcon[id] || 'star', current.page === 'service' && current.id === id, current.page === 'service' && current.id === id && !current.detail)).join('')}</div>` : ''}
      </nav>
      <div class="sidebar-footer"><span class="environment-dot"></span><div><strong>Local simulation</strong><small>${sharedScope ? 'Runs on the Kiln server' : 'Runs in this browser'}</small></div></div>
    </aside>
    <div class="workspace-body"><div class="drawer-backdrop" data-close-drawer aria-hidden="true" hidden></div>
      <header class="topbar">
        <button type="button" class="icon-button mobile-menu" data-mobile aria-controls="sidebar" aria-expanded="false" aria-label="Toggle navigation">${icon('menu', 23)}</button>
        <div class="breadcrumb"><span>Workspace</span>${icon('right', 14)}<strong>${esc(viewName || 'Overview')}</strong></div>
        <div class="global-search" role="search" aria-label="Workshop">
          ${icon('search', 18)}<input id="global-search" type="text" role="combobox" aria-autocomplete="list" aria-controls="search-options" aria-expanded="false" aria-label="Search the workshop" placeholder="Search the workshop" autocomplete="off" spellcheck="false"><kbd aria-hidden="true">Ctrl K</kbd>
          <div id="search-results" class="search-results" hidden><div class="dropdown-heading search-heading" aria-hidden="true"></div><div id="search-options" role="listbox" aria-label="Search results"></div><p data-search-empty hidden>No matches. Try a service, resource, region, lab, or guide.</p></div>
          <span id="search-status" class="visually-hidden" role="status"></span>
        </div>
        <div class="top-tools">
          ${current.page === 'shell' ? '' : `<a class="icon-button" href="#shell" title="Kiln Shell" aria-label="Open Kiln Shell">${icon('terminal', 20)}</a>`}
          ${sharedScope ? '' : `<a class="wallet-shortcut" href="#credits" aria-label="Workshop Bricks balance: ${numbers.format(balance)}">${icon('brick', 17)}<span>${numbers.format(balance)}</span></a>
          <details class="top-menu" id="region-menu"><summary aria-label="Active region: ${esc(regionName(region))}">${icon('globe', 17)}<span>${esc(regionName(region))}</span>${icon('chevron', 15)}</summary>
            <div class="dropdown region-dropdown"><div class="dropdown-heading">Switch region</div>${model.REGIONS.map(item => `<button type="button" data-region="${esc(item.id)}" class="region-option${region === item.id ? ' selected' : ''}" aria-pressed="${region === item.id}"><span>${esc(item.name)}<small>${esc(item.id)}</small></span>${region === item.id ? icon('check', 16) : ''}</button>`).join('')}<div class="dropdown-footer">${smallLink('#regions', 'Open region directory')}</div></div>
          </details>`}
          <details class="top-menu workspace-menu"><summary aria-label="Workshop settings"><span class="avatar" aria-hidden="true">W</span><span class="workspace-label">Workshop</span>${icon('chevron', 15)}</summary>
            <div class="dropdown workspace-dropdown"><div class="dropdown-heading">Workshop <small>${esc(model.WORKSPACE_ID)} · Local simulation</small></div><div class="dropdown-footer">${smallLink('#docs/using-kiln', 'Using Kiln Cloud')}</div><button type="button" class="region-option" data-reset>${icon('activity', 17)} Reset workshop</button></div>
          </details>
        </div>
      </header>
      <main class="main" id="main" tabindex="-1">${content}</main>
    </div>`;
  }

  function sectionHead(title, subtitle, link = '') {
    return `<header class="section-head"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>${link}</header>`;
  }

  function pageHead(title, description, action = '') {
    return `<header class="page-head"><div><h1>${esc(title)}</h1><p>${esc(description)}</p></div>${action}</header>`;
  }

  function smallLink(href, label) { return `<a class="text-link" href="${href}">${esc(label)} ${icon('arrow', 16)}</a>`; }

  function serviceCard(service, compact = false) {
    const favorite = store.favorites().includes(service.id);
    return `<article class="service-card${compact ? ' compact' : ''}">
      <a href="${serviceHref(service.id)}">${badge(service)}<div><h3>${esc(compact ? service.name : service.shortName || service.name)}</h3>${compact ? `<p>${esc(service.category)}</p>` : `<p>${esc(service.description)}</p>`}</div>${compact ? icon('right', 16) : ''}</a>
      ${compact ? '' : `<div class="service-card-tail"><span class="pill ${practiceIds.has(service.id) ? 'practice' : ''}">${practiceIds.has(service.id) ? 'Interactive' : 'Concept'}</span><button type="button" class="icon-button favorite${favorite ? ' starred' : ''}" data-favorite="${esc(service.id)}" aria-pressed="${favorite}" aria-label="Favorite ${esc(service.name)}">${icon('star', 18)}</button></div>`}
    </article>`;
  }

  function activityRows(events, limit) {
    const rows = limit ? events.slice(0, limit) : events;
    return rows.map(event => {
      const service = serviceIndex.get(event.serviceId);
      return `<div class="activity-row" data-filter-text="${esc([event.action, event.resourceName, event.message, event.region, service?.name].join(' '))}">
        ${service ? badge(service, true) : `<span class="service-icon green small">${icon('activity', 17)}</span>`}
        <div><strong>${esc(event.message || event.action)}</strong><small>${esc(service?.name || 'Workshop')} · ${esc(regionName(event.region))}</small></div>
        <time datetime="${esc(event.time)}">${esc(timestamp(event.time))}</time>
      </div>`;
    }).join('');
  }

  function empty(glyph, title, subtitle) {
    return `<div class="empty">${icon(glyph, 26)}<strong>${esc(title)}</strong><p>${esc(subtitle)}</p></div>`;
  }

  function home() {
    const summary = store.summary();
    const events = store.activity();
    const region = regionName(store.getRegion());
    const introLab = learning.labs.find(lab => lab.id === 'first-instance') || learning.labs[0];
    const stats = [
      ['layers', summary.regional, 'Regional resources', '#resources', region],
      ['machine', summary.runningMachines, 'Running machines', '#service/machines', region],
      ['vault', summary.vaults, 'Object vaults', '#service/objects', 'Across regions'],
      ['brick', numbers.format(store.credits().balance), 'Bricks available', '#credits', 'Workshop wallet'],
    ];
    return `<section class="welcome">
      <div class="welcome-content"><span class="hero-label"><span></span> Fictional cloud platform</span><h1>Cloud workshop</h1><p>Build connected resources, explore regional placement, and see what each operation costs in Bricks.</p><div class="hero-actions"><a class="button hero-primary" href="#services">Browse services ${icon('arrow', 18)}</a><a class="button hero-secondary" href="#labs">${icon('flask', 17)} Open guided labs</a></div></div>
      <div class="hero-visual" aria-hidden="true"><div class="kiln-tiles"><span class="tile tile-machine">${icon('machine', 29)}</span><span class="tile tile-network">${icon('network', 28)}</span><span class="tile tile-brand">${icon('brand', 60)}</span><span class="tile tile-vault">${icon('vault', 25)}</span><span class="tile tile-brick">${icon('brick', 27)}</span></div></div>
    </section>
    <section class="metric-grid" aria-label="Resource summary">${stats.map(([glyph, number, label, href, context]) => `<a class="metric-card" href="${href}"><span class="metric-icon">${icon(glyph, 20)}</span><div><strong>${esc(number ?? 0)}</strong><span>${esc(label)}</span><small>${esc(context)}</small></div>${icon('right', 16)}</a>`).join('')}</section>
    <section class="dashboard-section">${sectionHead('Interactive services', 'Create and manage resources in the workshop.', smallLink('#services', 'View catalog'))}
      <div class="quick-grid">${featured.map(id => serviceCard(serviceIndex.get(id), true)).join('')}<article class="service-card compact all-card"><a href="#services"><span class="service-icon small">${icon('grid', 20)}</span><div><h3>Service catalog</h3><p>${serviceIndex.size} service entries</p></div>${icon('right', 16)}</a></article></div>
    </section>
    <div class="home-bottom"><section class="dashboard-section">${sectionHead('Recent activity', '', smallLink('#activity', 'View activity'))}<div class="panel activity-list">${events.length ? activityRows(events, 4) : empty('activity', 'No activity yet', 'Resource operations will appear here.')}</div></section>
    <section class="dashboard-section">${sectionHead('Start learning', '', smallLink('#docs', 'Documentation'))}<div class="panel home-study"><span class="service-icon orange">${icon('flask', 23)}</span><h3>${esc(introLab.title)}</h3><p>${esc(introLab.description)}</p>${smallLink(`#labs/${introLab.id}`, 'Start the lab')}</div><a class="panel advisor-shortcut" href="#advisor"><span class="service-icon purple">${icon('spark', 22)}</span><span><strong>Workshop advisor</strong><small>Review resources, Bricks, and recent activity.</small></span>${icon('right', 18)}</a></section></div>`;
  }

  function filterBar(placeholder, options = [], extra = '') {
    return `<div class="filter-bar"><label class="filter-field">${icon('search', 17)}<input type="search" data-view-query aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}"></label>
      ${options.length ? `<label class="select-wrap">${icon('filter', 17)}<select data-view-filter aria-label="Filter by category"><option value="">All categories</option>${options.map(option => `<option value="${esc(option)}">${esc(option)}</option>`).join('')}</select></label>` : ''}${extra}<button type="button" class="button secondary filter-reset" data-clear-filters hidden>Clear filters</button></div>`;
  }

  function catalogPage() {
    const services = [...serviceIndex.values()].sort((left, right) => left.name.localeCompare(right.name));
    const categories = [...new Set(services.map(service => service.category))].sort();
    return `${pageHead('Service catalog', 'Work with interactive services and explore the rest of the fictional platform.', smallLink('#docs/cloud-research', 'Cloud research'))}
      ${filterBar('Search the catalog', categories, '<label class="check-filter"><input type="checkbox" data-practice-only> Interactive only</label>')}
      <div class="result-caption" aria-live="polite" data-filter-count>${services.length} services</div>
      <div class="catalog-grid">${services.map(service => `<div data-filter-text="${esc([service.id, service.name, service.category, service.description].join(' '))}" data-category="${esc(service.category)}" data-practice="${practiceIds.has(service.id)}">${serviceCard(service)}</div>`).join('')}</div>
      <div data-filter-empty hidden>${empty('search', 'No matching services', 'Try a different name or category.')}</div>`;
  }

  function regionsPage() {
    const resources = currentResources();
    const active = store.getRegion();
    return `${pageHead('Region directory', 'Explore the placement and zone boundaries of the eight fictional regions.', smallLink('#docs/platform', 'How placement works'))}
      <div class="region-grid">${model.REGIONS.map((region, index) => {
        const regionResources = resources.filter(resource => resource.region === region.id);
        const isActive = region.id === active;
        return `<article class="panel region-card${isActive ? ' active-region' : ''}"><div class="region-art region-art-${index % 4}" aria-hidden="true">${icon('globe', 31)}<span></span><span></span><span></span></div><div class="region-body"><header><div><h2>${esc(region.name)}</h2><code>${esc(region.id)}</code></div>${isActive ? '<span class="pill practice">Active</span>' : ''}</header><p>${regionResources.length} ${regionResources.length === 1 ? 'resource' : 'resources'} · ${region.zones.length} ${region.zones.length === 1 ? 'zone' : 'zones'}</p><ul class="zone-list" aria-label="Zones">${region.zones.map(zone => `<li><code>${esc(zone)}</code></li>`).join('')}</ul><footer><a class="text-link" href="#resources" data-open-region="${esc(region.id)}">View inventory ${icon('arrow', 15)}</a>${isActive ? '' : `<button type="button" class="button secondary" data-region="${esc(region.id)}">Switch here</button>`}</footer></div></article>`;
      }).join('')}</div>`;
  }

  function tableWrap(markup, label) {
    return `<p class="table-notice" aria-hidden="true" hidden>Scroll to see more columns.</p><div class="table-wrap" data-scroll-label="${esc(label)}">${markup}</div>`;
  }

  function resourceTable(resources, label, includeService = false, includeRegion = true) {
    const sortHeader = field => `<th scope="col"><button class="sort-button" type="button" data-sort="${field}">${sortNames[field]} <span aria-hidden="true" data-sort-indicator>↕</span></button></th>`;
    return tableWrap(`<table data-resource-table><caption class="visually-hidden">${esc(label)}. Use the column buttons to sort.</caption><thead><tr>${sortHeader('name')}${includeService ? sortHeader('service') : ''}<th scope="col">Resource ID</th>${sortHeader('status')}${includeRegion ? sortHeader('region') : ''}${sortHeader('created')}</tr></thead>
      <tbody>${resources.map(resource => {
        const service = serviceIndex.get(resource.serviceId);
        const region = regionName(resource.region);
        const serviceName = service?.shortName || service?.name;
        return `<tr data-resource-id="${esc(resource.id)}" data-filter-text="${esc([resource.name, resource.id, resource.status, resource.region, region, service?.name, resource.reference].join(' '))}" data-category="${esc(service?.category)}" data-resource-region="${esc(service?.scope === 'regional' ? resource.region : '')}" data-name="${esc(resource.name)}" data-service="${esc(serviceName)}" data-status="${esc(resource.status)}" data-region="${esc(region)}" data-created="${esc(resource.createdAt)}">
          <td><a class="resource-link" href="${serviceHref(resource.serviceId, resource.id)}" data-open-region="${esc(service?.scope === 'regional' ? resource.region : '')}">${esc(resource.name)}</a></td>
          ${includeService ? `<td>${esc(serviceName)}</td>` : ''}<td><code>${esc(resource.id)}</code></td><td>${status(resource.status)}</td>
          ${includeRegion ? `<td>${esc(region)}</td>` : ''}<td><time datetime="${esc(resource.createdAt)}">${esc(timestamp(resource.createdAt))}</time></td></tr>`;
      }).join('')}</tbody></table>`, label);
  }

  function inventoryPage() {
    const resources = currentResources();
    const categories = [...new Set(model.SERVICES.map(service => service.category))].sort();
    return `${pageHead('Inventory', 'Inspect resources by service, category, and placement.', '<button class="button secondary" type="button" data-export>Export CSV</button>')}${filterBar('Find a resource', categories, `<label class="select-wrap"><select data-inventory-scope aria-label="Inventory region"><option value="current">${esc(regionName(store.getRegion()))} + workspace</option><option value="all">All regions</option></select></label>`)}
      <div class="result-caption" data-filter-count role="status"></div><div class="panel">${resourceTable(resources, 'Resource inventory', true)}</div>
      <div data-filter-empty hidden>${empty('layers', 'No matching resources', 'Try another filter or create a resource in a practice service.')}</div>`;
  }

  function relatedServices(service) {
    const related = (service.related || learning.relations[service.id] || []).map(id => serviceIndex.get(id)).filter(Boolean);
    return related.length ? `<section class="dashboard-section">${sectionHead('Related services', '')}<div class="quick-grid">${related.map(item => serviceCard(item, true)).join('')}</div></section>` : '';
  }

  function servicePage(service) {
    const isPractice = practiceIds.has(service.id);
    const favorite = store.favorites().includes(service.id);
    const count = isPractice ? store.list(service.id).length : 0;
    const resources = isPractice ? store.list(service.id) : [];
    const title = service.plural || 'Resources';
    const displayTitle = title.charAt(0).toUpperCase() + title.slice(1);
    return `<a class="back-link" href="#services">${icon('arrow', 16)} Service catalog</a>
      <div class="service-heading">${badge(service)}<div><span class="eyebrow">${esc(service.category)}</span><h1>${esc(service.name)}</h1><p>${esc(service.description)}</p></div>
      <button type="button" class="button secondary favorite${favorite ? ' starred' : ''}" aria-pressed="${favorite}" data-favorite="${esc(service.id)}">${icon('star', 18)} ${favorite ? 'Favorited' : 'Favorite'}</button></div>
      ${service.id === 'objects' ? `<div class="foot-link">${smallLink('#projects', 'Use Object Vaults in Shared Projects')}</div>` : ''}
      ${isPractice ? `<section class="dashboard-section"><div class="panel resource-panel"><div class="panel-header"><div><h2>${esc(displayTitle)} <span class="row-count">${count}</span></h2><p>${icon('globe', 15)} ${esc(scopeLabel(service))}</p></div><button class="button primary" type="button" data-create="${esc(service.id)}">${icon('plus', 18)} ${esc(service.createLabel || 'Create resource')}</button></div>
        ${resources.length ? `<div class="panel-filter">${filterBar('Filter resources')}<div class="result-caption" data-filter-count role="status"></div></div>${resourceTable(resources, `${service.name} resources`, false, service.scope !== 'directory')}<div data-filter-empty hidden>${empty('search', 'No matching resources', 'Change or clear your filters.')}</div>` : empty(serviceIcon[service.id], 'No resources in this view', 'Create a resource or switch regions to see a different inventory.')}</div></section>` : `<section class="panel reference-panel"><span class="service-icon orange">${icon('book', 23)}</span><div><span class="eyebrow">Concept · ${esc(scopeLabel(service))}</span><h2>How this service fits</h2><p>${esc(service.overview || service.description)}</p>${service.examples?.length ? `<ul>${service.examples.map(example => `<li>${esc(example)}</li>`).join('')}</ul>` : ''}${smallLink('#docs/platform', 'Read the platform guide')}</div></section>`}
      ${relatedServices(service)}${isPractice ? `<div class="foot-link">${smallLink('#docs/practice-console', 'Open the practice guide')}${service.id === 'machines' ? smallLink('#compute', 'Launch a real server on a connected device') : ''}</div>` : ''}`;
  }

  function labelize(key) {
    return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, char => char.toUpperCase());
  }

  function propValue(value, expand = false) {
    if (Array.isArray(value)) {
      if (!value.length) return '<span class="muted">None</span>';
      if (expand && value.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
        return `<ul class="detail-list">${value.map(item => `<li>${Object.entries(item).map(([key, entry]) => `<span><strong>${esc(labelize(key))}</strong>${propValue(entry)}</span>`).join('')}</li>`).join('')}</ul>`;
      }
      if (value.some(item => item && typeof item === 'object')) return `<pre>${esc(JSON.stringify(value, null, 2))}</pre>`;
      return value.map(item => propValue(item)).join(', ');
    }
    if (value && typeof value === 'object') return `<pre>${esc(JSON.stringify(value, null, 2))}</pre>`;
    if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
    if (typeof value === 'string' && value.length < 160) {
      const related = store.get(value);
      if (related) return `<a class="resource-link" href="${serviceHref(related.serviceId, related.id)}">${esc(related.name)} <code>${esc(related.id)}</code></a>`;
      if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return esc(timestamp(value, true));
    }
    return esc(value ?? '—');
  }

  function resourcePage(service, resource) {
    const properties = Object.entries(resource.properties || {});
    const actions = store.actions(resource.id);
    const group = properties.filter(([, value]) => Array.isArray(value));
    const scalar = properties.filter(([, value]) => !Array.isArray(value));
    const events = store.activity().filter(event => event.resourceId === resource.id);
    return `<a class="back-link" href="${serviceHref(service.id)}">${icon('arrow', 16)} ${esc(service.name)}</a>
      <div class="service-heading resource-heading">${badge(service)}<div><span class="eyebrow">${esc(service.name)} · ${esc(regionName(resource.region))}</span><h1>${esc(resource.name)}</h1><p><code>${esc(resource.id)}</code> ${status(resource.status)}</p></div></div>
      ${actions.length ? `<div class="action-strip" aria-label="Resource actions">${actions.map(action => `<button type="button" class="button ${action.danger ? 'danger-outline' : 'secondary'}" data-action="${esc(action.id)}" data-resource="${esc(resource.id)}">${esc(action.label)}</button>`).join('')}</div>` : ''}
      <div class="detail-grid"><div><section class="panel detail-panel"><h2>Resource details</h2><dl><div><dt>Placement</dt><dd>${esc(regionName(resource.region))}</dd></div><div><dt>Created</dt><dd>${esc(timestamp(resource.createdAt, true))}</dd></div>${resource.reference ? `<div><dt>Resource reference</dt><dd><code>${esc(resource.reference)}</code></dd></div>` : ''}${scalar.map(([key, value]) => `<div><dt>${esc(labelize(key))}</dt><dd>${propValue(value)}</dd></div>`).join('')}</dl></section>
        ${group.map(([key, value]) => `<section class="panel detail-panel collection"><h2>${esc(labelize(key))} <span class="row-count">${value.length}</span></h2>${propValue(value, true)}</section>`).join('')}</div>
      <section><div class="panel detail-panel"><h2>Resource activity</h2>${events.length ? activityRows(events, 6) : '<p class="muted">Operations on this resource will appear here.</p>'}</div></section></div>`;
  }

  function activityPage() {
    const events = store.activity();
    return `${pageHead('Activity log', 'Review resource operations recorded in the workshop.')}
      ${filterBar('Filter activity')}<div class="result-caption" data-filter-count aria-live="polite"></div>
      <div class="panel activity-list">${events.length ? activityRows(events) : empty('activity', 'No activity yet', 'Create or update a practice resource to record an event.')}</div>
      <div data-filter-empty hidden>${empty('search', 'No matching events', 'Try a different search.')}</div>`;
  }

  function formatBricks(amount) {
    return `${numbers.format(amount)} ${amount === 1 ? 'Brick' : 'Bricks'}`;
  }

  function creditsPage() {
    const resources = currentResources();
    const { hourlyEstimate, estimateBreakdown } = store.summary();
    const { balance, granted, spent, simulatedHours, ledger } = store.credits();
    const rows = ledger.map(entry => {
      const service = serviceIndex.get(entry.serviceId);
      const isDebit = entry.delta < 0;
      const resource = entry.resourceId && store.get(entry.resourceId);
      const link = resource ? `<a class="resource-link" href="${serviceHref(resource.serviceId, resource.id)}">${esc(resource.name)}</a>` : '';
      const direction = isDebit ? 'debit' : entry.delta > 0 ? 'credit' : 'clock';
      const signedChange = isDebit ? `−${numbers.format(-entry.delta)}` : entry.delta > 0 ? `+${numbers.format(entry.delta)}` : '0';
      return `<tr data-filter-text="${esc([entry.description, entry.kind, service?.name, resource?.name].join(' '))}" data-ledger-direction="${direction}"><td>${esc(timestamp(entry.time, true))}</td><td><strong>${esc(entry.description)}</strong>${service || link ? `<small class="ledger-context">${esc(service?.name)}${link ? ` · ${link}` : ''}</small>` : ''}</td><td class="ledger-${direction}">${signedChange}</td><td>${numbers.format(entry.balance)}</td></tr>`;
    }).join('');
    return `${pageHead('Bricks wallet', 'Manage fictional credits and trace simulated usage back to its source.', smallLink('#docs/platform', 'How metering works'))}
      <section class="wallet-board" aria-label="Credit summary"><div class="wallet-balance">${icon('brick', 26)}<div><span>Available balance</span><strong>${esc(formatBricks(balance))}</strong><small>${numbers.format(granted)} granted · ${numbers.format(spent)} spent</small></div><button class="button hero-primary" type="button" data-credit-action="grant">${icon('plus', 17)} Add practice credits</button></div>
      <div class="panel detail-panel usage-card"><span class="metric-icon">${icon('clock', 21)}</span><div><h2>Usage clock</h2><div class="cost-amount">${numbers.format(simulatedHours)} ${simulatedHours === 1 ? 'hour' : 'hours'}</div><p>Current projection <strong>${esc(formatBricks(hourlyEstimate))} / hour</strong></p></div><button class="button primary" type="button" data-credit-action="usage">Advance usage</button></div></section>
      <section class="panel cost-services"><div class="panel-header"><div><h2>Transaction ledger</h2><p>Recent grants and usage, with the balance after each entry.</p></div></div><div class="panel-filter">${filterBar('Search transactions', [], '<label class="select-wrap"><select data-ledger-filter aria-label="Transaction direction"><option value="">All transactions</option><option value="credit">Grants</option><option value="debit">Debits</option><option value="clock">Zero-cost clock updates</option></select></label>')}<div class="result-caption" data-filter-count role="status"></div></div>${tableWrap(`<table><caption class="visually-hidden">Bricks transaction ledger</caption><thead><tr><th scope="col">Recorded</th><th scope="col">Transaction</th><th scope="col">Change (Bricks)</th><th scope="col">Balance (Bricks)</th></tr></thead><tbody>${rows}</tbody></table>`, 'Transactions')}<div data-filter-empty hidden>${empty('brick', 'No matching transactions', 'Change the filter to see other wallet entries.')}</div></section>
      <section class="panel cost-services"><div class="panel-header"><div><h2>Hourly projection</h2><p>Current resources across all regions. Metered operations add separate debits when they run.</p></div>${smallLink('#docs/practice-console', 'See practice rates')}</div>${tableWrap(`<table><caption class="visually-hidden">Hourly projection by service</caption><thead><tr><th scope="col">Service</th><th scope="col">Resources</th><th scope="col">Bricks / hour</th></tr></thead><tbody>${model.SERVICES.map(service => `<tr><td><a class="resource-link" href="${serviceHref(service.id)}">${esc(service.name)}</a></td><td>${resources.filter(resource => resource.serviceId === service.id).length}</td><td>${numbers.format(estimateBreakdown[service.id] || 0)}</td></tr>`).join('')}</tbody></table>`, 'Hourly projection by service')}</section>`;
  }

  const advisorQuestions = [
    ['Compute', 'What computing resources are provisioned, and which machines are running?'],
    ['Bricks', 'How many Bricks are available, what is the hourly projection, and what is driving it?'],
    ['Recent activity', 'What did I provision recently, and what should I check based on activity and logs?'],
  ];

  function advisorSnapshot(question = '') {
    return advisor.buildSnapshot({ store, catalog: learning.catalog, labs: learning.labs, labProgress, session: workshopSession.get(), question, maxBytes: 10000 });
  }

  function chosenAdvisorModel() {
    return advisorState.model ?? advisorState.models[0]?.name ?? '';
  }

  function advisorConnection() {
    switch (advisorState.connection) {
      case 'ready': return 'Local Ollama connected';
      case 'loading': return 'Checking Ollama…';
      case 'empty': return 'Ollama is running. Select a model after adding it locally.';
      case 'file': return 'Start the Kiln server to connect Ollama.';
      case 'offline': return 'Ollama is unavailable. Workshop insights are ready.';
      default: return 'Workshop insights are ready.';
    }
  }

  function advisorModelOptions() {
    const selected = chosenAdvisorModel();
    return `<option value=""${selected ? '' : ' selected'}>Workshop insights</option>${advisorState.models.map(item => `<option value="${esc(item.name)}"${item.name === selected ? ' selected' : ''}>${esc(item.name)} · Ollama</option>`).join('')}`;
  }

  function advisorResponse() {
    if (!advisorState.answer) return '';
    const { text, source, capturedAt } = advisorState.answer;
    return `<div class="advisor-answer-meta"><strong>${esc(source)}</strong><time datetime="${esc(capturedAt)}">Snapshot ${esc(timestamp(capturedAt, true))}</time></div><div class="advisor-answer-text">${esc(text)}</div>`;
  }

  function advisorDuration(seconds) {
    const units = [];
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    if (hours) units.push(`${numbers.format(hours)} h`);
    if (minutes || hours) units.push(`${minutes} m`);
    if (!hours) units.push(`${Math.floor(seconds % 60)} s`);
    return units.join(' ');
  }

  function advisorDataNote() {
    return chosenAdvisorModel() ? 'Your question and evidence go to Ollama on this machine.' : 'Workshop insights are generated in this browser.';
  }

  function advisorTipLink(href) {
    if (typeof href !== 'string' || !href.startsWith('#')) return '';
    const [page, id, detail] = href.slice(1).split('/');
    const label = page === 'service' ? detail ? 'Resource details' : serviceIndex.get(id)?.name : page === 'labs' && id ? 'Guided lab' : viewTitles[page];
    return smallLink(esc(href), label || 'Open workshop view');
  }

  function advisorPage() {
    if (!advisor) return `${pageHead('Advisor', 'Review your workshop and connect a local model.')}<div class="panel">${empty('spark', 'Advisor unavailable', 'Reload after starting the current Kiln server.')}</div>`;
    const snapshot = advisorSnapshot();
    const { inventory, compute, billing, activity, session, signals } = snapshot;
    const tips = advisor.buildInsights(snapshot);
    const stats = [
      ['layers', numbers.format(inventory.total), 'Resources', '#resources', 'Across regions'],
      ['machine', numbers.format(compute.running), 'Running machines', '#service/machines', `${compute.runningVcpus} ${compute.runningVcpus === 1 ? 'vCPU' : 'vCPUs'} · ${compute.runningMemoryGiB} GiB RAM`],
      ['clock', numbers.format(billing.hourlyProjection), 'Bricks per simulated hour', '#credits', 'Current allocation'],
      ['brick', numbers.format(billing.balance), 'Bricks available', '#credits', `${numbers.format(billing.spent)} spent`],
    ];
    const advice = tips.map(tip => `<article class="advisor-tip"><h3>${esc(tip.title)}</h3><p>${esc(tip.detail)}</p>${advisorTipLink(tip.href)}</article>`).join('');
    const activityMarkup = activity.recent.slice(0, 6).map(event => `<li><div><strong>${esc(event.label)}</strong><small>${esc([event.resourceName, regionName(event.region), event.outcome].filter(Boolean).join(' · '))}</small></div><time datetime="${esc(event.time)}">${esc(timestamp(event.time))}</time></li>`).join('');
    const logMarkup = signals.functions.recentLogs.slice(0, 5).map(log => `<li><div><strong>${esc(log.resourceName)}</strong><small>${esc([log.source, log.status ? `Status ${log.status}` : '', log.invocation ? `Invocation ${log.invocation}` : ''].filter(Boolean).join(' · '))}</small></div><time datetime="${esc(log.time)}">${esc(timestamp(log.time))}</time></li>`).join('');
    const rates = new Map(billing.projectionByService.map(service => [service.id, service.bricksPerHour]));
    return `${pageHead('Advisor', 'Review computing resources, Bricks, and changes in your workshop.', smallLink('#docs/advisor', 'Advisor guide'))}
      <section class="metric-grid advisor-metrics" aria-label="Workshop summary">${stats.map(([glyph, amount, label, href, note]) => `<a class="metric-card" href="${href}"><span class="metric-icon">${icon(glyph, 20)}</span><div><strong>${esc(amount)}</strong><span>${esc(label)}</span><small>${esc(note)}</small></div>${icon('right', 16)}</a>`).join('')}</section>
      <div class="advisor-grid"><section class="panel advisor-panel" aria-labelledby="advisor-ask-title">
        <header class="advisor-panel-heading"><div><h2 id="advisor-ask-title">Ask the advisor</h2><p data-advisor-connection role="status">${esc(advisorConnection())}</p></div><button type="button" class="button secondary" data-advisor-refresh${advisorState.lookup || location.protocol === 'file:' ? ' disabled' : ''}>Check Ollama</button></header>
        <form data-advisor-form>
          <div class="form-field"><label for="advisor-model">Response source</label><select id="advisor-model" data-advisor-model${advisorState.pending ? ' disabled' : ''}>${advisorModelOptions()}</select></div>
          <div class="advisor-suggestions" aria-label="Suggested questions">${advisorQuestions.map(([label], index) => `<button type="button" class="button secondary" data-advisor-prompt="${index}">${esc(label)}</button>`).join('')}</div>
          <div class="form-field"><label for="advisor-question">Question</label><textarea id="advisor-question" name="question" rows="3" maxlength="1200" required placeholder="What changed in my workshop?">${esc(advisorState.question)}</textarea></div>
          <div class="advisor-send"><button type="submit" class="button primary" data-advisor-submit${advisorState.pending ? ' disabled' : ''}>${advisorState.pending ? 'Waiting for Ollama…' : chosenAdvisorModel() ? 'Ask Ollama' : 'Show workshop insight'}</button><button type="button" class="button secondary" data-advisor-cancel${advisorState.pending ? '' : ' hidden'}>Cancel</button><p data-advisor-data-note>${esc(advisorDataNote())}</p></div>
        </form>
        <p class="form-error" data-advisor-error role="alert"${advisorState.error ? '' : ' hidden'}>${esc(advisorState.error)}</p>
        <button type="button" class="button secondary advisor-fallback" data-advisor-fallback${advisorState.error && chosenAdvisorModel() ? '' : ' hidden'}>Use workshop insights</button>
        <div class="advisor-response" data-advisor-response role="status" aria-atomic="true"${advisorState.answer ? '' : ' hidden'}>${advisorResponse()}</div>
      </section><section class="panel advisor-panel" aria-labelledby="advisor-checks-title"><header class="advisor-panel-heading"><h2 id="advisor-checks-title">Suggested checks</h2></header>
        <div data-advisor-tips class="advisor-tips">${advice || `<p class="muted">Complete a lab or create a resource to build up workshop evidence.</p>`}</div>
      </section></div>
      <div class="advisor-evidence-grid">
        <section class="panel advisor-panel"><header class="advisor-panel-heading"><h2>Recent activity</h2>${smallLink('#activity', 'Activity log')}</header>${activityMarkup ? `<ol class="advisor-events">${activityMarkup}</ol>` : '<p class="muted">Resource changes will appear here.</p>'}<p class="advisor-note">${numbers.format(activity.provisioningEventsRetained)} provisioning ${activity.provisioningEventsRetained === 1 ? 'event' : 'events'} in the retained activity log.</p></section>
        <section class="panel advisor-panel"><header class="advisor-panel-heading"><h2>Runtime signals</h2>${smallLink('#service/signals', 'Monitor')}</header><p class="advisor-note">${numbers.format(signals.alerts.triggered)} triggered alert ${signals.alerts.triggered === 1 ? 'rule' : 'rules'} · ${numbers.format(signals.functions.logsRetained)} retained function ${signals.functions.logsRetained === 1 ? 'log' : 'logs'}</p>${logMarkup ? `<ol class="advisor-events">${logMarkup}</ol>` : '<p class="muted">Function executions with logging enabled will appear here.</p>'}</section>
        <section class="panel advisor-panel"><header class="advisor-panel-heading"><h2>Browser session</h2></header><dl class="advisor-session"><div><dt>Workspace opened</dt><dd>${esc(timestamp(session.openedAt, true))}</dd></div><div><dt>Foreground time</dt><dd data-advisor-foreground>${esc(advisorDuration(session.foregroundSeconds))}</dd></div><div><dt>Retained operations since opening</dt><dd>${numbers.format(activity.operationsSinceOpen)}</dd></div><div><dt>Workshop opens</dt><dd>${numbers.format(session.opens)}</dd></div>${activity.latestAt ? `<div><dt>Latest resource activity</dt><dd>${esc(timestamp(activity.latestAt, true))}</dd></div>` : ''}</dl><p class="advisor-note">Foreground time measures when this tab is visible.</p></section>
      </div>
      <section class="panel cost-services"><div class="panel-header"><div><h2>Resources and hourly projection</h2><p>Inventory across the workshop. Hourly allocations debit Bricks when the usage clock advances.</p></div>${smallLink('#credits', 'Bricks wallet')}</div>${tableWrap(`<table><caption class="visually-hidden">Resource inventory and projected Bricks by service</caption><thead><tr><th scope="col">Service</th><th scope="col">Resources</th><th scope="col">Bricks / hour</th></tr></thead><tbody>${inventory.services.map(item => `<tr><td><a class="resource-link" href="${serviceHref(item.id)}">${esc(item.name)}</a></td><td>${numbers.format(item.resources)}</td><td>${numbers.format(rates.get(item.id) ?? 0)}</td></tr>`).join('')}</tbody></table>`, 'Resource inventory and hourly projection')}</section>
      <details class="panel advisor-context"><summary>Evidence shared with Ollama</summary><p>Resource metadata, Bricks, activity and log summaries, and browser session details. The preview updates with evidence relevant to each question.</p><pre data-advisor-context tabindex="0" aria-label="Evidence snapshot">${esc(JSON.stringify(advisor.modelContext(snapshot, advisorState.question), null, 2))}</pre></details>`;
  }

  function updateAdvisorControls(modelsChanged = false) {
    const form = root.querySelector('[data-advisor-form]');
    if (!form) return;
    const select = form.querySelector('[data-advisor-model]');
    if (modelsChanged) select.innerHTML = advisorModelOptions();
    select.disabled = !!advisorState.pending;
    const connection = root.querySelector('[data-advisor-connection]');
    connection.textContent = advisorConnection();
    const submit = form.querySelector('[data-advisor-submit]');
    submit.disabled = !!advisorState.pending;
    submit.textContent = advisorState.pending ? 'Waiting for Ollama…' : chosenAdvisorModel() ? 'Ask Ollama' : 'Show workshop insight';
    form.querySelector('[data-advisor-cancel]').hidden = !advisorState.pending;
    form.querySelector('[data-advisor-data-note]').textContent = advisorDataNote();
    root.querySelector('[data-advisor-refresh]').disabled = !!advisorState.lookup || location.protocol === 'file:';
    const error = root.querySelector('[data-advisor-error]');
    error.hidden = !advisorState.error;
    error.textContent = advisorState.error;
    root.querySelector('[data-advisor-fallback]').hidden = !(advisorState.error && chosenAdvisorModel());
    const response = root.querySelector('[data-advisor-response]');
    response.hidden = !advisorState.answer;
    if (response.querySelector('.advisor-answer-text')?.textContent !== advisorState.answer?.text || response.querySelector('time')?.dateTime !== advisorState.answer?.capturedAt) {
      response.innerHTML = advisorResponse();
    }
  }

  async function checkAdvisorModels() {
    if (!advisor || advisorState.lookup) return;
    if (location.protocol === 'file:') {
      advisorState.connection = 'file';
      updateAdvisorControls();
      return;
    }
    const controller = new AbortController();
    advisorState.lookup = controller;
    advisorState.connection = 'loading';
    updateAdvisorControls();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('/api/advisor/models', { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Discovery failed');
      const { models } = await response.json();
      if (!Array.isArray(models)) throw new Error('Invalid model list');
      advisorState.models = models.filter(item => typeof item?.name === 'string' && item.name.length <= 160);
      advisorState.connection = advisorState.models.length ? 'ready' : 'empty';
    } catch {
      advisorState.models = [];
      advisorState.connection = 'offline';
    } finally {
      if (advisorState.model && !advisorState.models.some(item => item.name === advisorState.model)) advisorState.model = null;
      advisorState.lookup = null;
      clearTimeout(timeout);
      updateAdvisorControls(true);
    }
  }

  function cancelAdvisorRequest() {
    const controller = advisorState.pending;
    if (!controller) return;
    advisorState.pending = null;
    controller.abort();
  }

  async function requestAdvisorAnswer(question) {
    if (!advisor || advisorState.pending || !question) return;
    advisorState.question = question;
    advisorState.error = '';
    const snapshot = advisorSnapshot(question);
    const context = advisor.modelContext(snapshot, question);
    const preview = root.querySelector('[data-advisor-context]');
    if (preview) preview.textContent = JSON.stringify(context, null, 2);
    const foreground = root.querySelector('[data-advisor-foreground]');
    if (foreground) foreground.textContent = advisorDuration(snapshot.session.foregroundSeconds);
    const selected = chosenAdvisorModel();
    if (!selected) {
      advisorState.answer = { text: advisor.localAnswer(question, snapshot), source: 'Workshop insights', capturedAt: snapshot.capturedAt };
      updateAdvisorControls();
      return;
    }
    const controller = new AbortController();
    advisorState.pending = controller;
    updateAdvisorControls();
    const timeout = setTimeout(() => controller.abort(), 195000);
    try {
      const response = await fetch('/api/advisor/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ model: selected, question, context }),
      });
      const reply = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(reply.error || 'Ollama could not answer this request.');
      if (!reply.answer?.trim()) throw new Error('Ollama returned an empty response. Try a shorter question.');
      if (advisorState.pending === controller) advisorState.answer = { text: reply.answer, source: `Ollama · ${reply.model || selected}`, capturedAt: snapshot.capturedAt };
    } catch (error) {
      if (advisorState.pending === controller) advisorState.error = controller.signal.aborted ? 'The model took too long. You can retry or use workshop insights.' : error.message;
    } finally {
      clearTimeout(timeout);
      if (advisorState.pending === controller) {
        advisorState.pending = null;
        updateAdvisorControls();
      }
    }
  }

  function labsPage(lab) {
    if (lab) {
      const checked = labProgress[lab.id] || [];
      return `<a class="back-link" href="#labs">${icon('arrow', 16)} Guided labs</a>${pageHead(lab.title, lab.description)}
        <div class="lab-progress"><progress value="${checked.length}" max="${lab.steps.length}" aria-label="Lab progress"></progress><span data-lab-progress>${checked.length} of ${lab.steps.length} complete</span></div>
        <ol class="lab-steps">${lab.steps.map((step, index) => `<li class="panel lab-step"><label><input type="checkbox" data-lab="${esc(lab.id)}" data-step="${index}" ${checked.includes(index) ? 'checked' : ''}><span>${esc(step.title)}</span></label><p>${esc(step.body)}</p>${step.route ? smallLink(esc(step.route), step.linkLabel || 'Open workspace view') : smallLink(serviceHref(step.service), `Open ${serviceIndex.get(step.service).name}`)}</li>`).join('')}</ol>`;
    }
    return `${pageHead('Guided labs', 'Follow a workflow from resource creation through inspection and cleanup.')}
      <div class="catalog-grid"><article class="panel learning-card"><span class="service-icon purple">${icon('layers', 23)}</span><span class="eyebrow">Deployment & operations</span><h2>Staging release lab</h2><p>Review a deployment, investigate a failed event, and recover as three training actors in one shared project.</p><div class="learning-foot">${smallLink('#staging', 'Open staging lab')}</div></article>${learning.labs.map(item => {
        const progress = (labProgress[item.id] || []).length;
        return `<article class="panel learning-card"><span class="service-icon ${categoryColors[serviceIndex.get(item.steps[0].service)?.category] || 'orange'}">${icon(item.icon, 23)}</span><span class="eyebrow">${esc(item.category)}</span><h2>${esc(item.title)}</h2><p>${esc(item.description)}</p><div class="learning-foot"><span>${icon('clock', 15)} ${esc(item.duration)}${progress ? ` · ${progress}/${item.steps.length} done` : ''}</span>${smallLink(`#labs/${item.id}`, progress ? 'Continue' : 'Start lab')}</div></article>`;
      }).join('')}</div>`;
  }

  function markdownInline(line) {
    const tokens = [];
    const remember = markup => `\u0000${tokens.push(markup) - 1}\u0000`;
    const protectedLine = line.replace(/`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g, (match, code, label, url) => {
      if (code) return remember(`<code>${esc(code)}</code>`);
      if (/^https:\/\//i.test(url)) return remember(`<a href="${safeURL(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`);
      const guide = learning.guides.find(item => url === `${item.id}.md` || url === `./${item.id}.md`);
      if (url === '../README.md') return remember(`<a href="README.md" target="_blank" rel="noopener">${esc(label)}</a>`);
      return guide ? remember(`<a href="#docs/${guide.id}">${esc(label)}</a>`) : label;
    });
    return esc(protectedLine).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)] || '');
  }

  function markdown(text, guideId) {
    const lines = text.replace(/\r/g, '').split('\n');
    const blocks = [];
    const sections = [];
    const usedIds = new Set();
    let tableLabel = 'Guide table';
    let index = 0;
    const heading = /^(#{1,6})\s+(.+)/;
    const listItem = /^(\s*)([-*]|\d+[.)])\s+(.+)/;
    const tableDivider = /^\s*\|?\s*:?-{3,}/;
    const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => markdownInline(cell.trim()));
    while (index < lines.length) {
      const line = lines[index++];
      if (!line.trim()) continue;
      if (line.startsWith('```')) {
        const fenced = [];
        while (index < lines.length && !lines[index].startsWith('```')) fenced.push(lines[index++]);
        if (index < lines.length) index++;
        const code = `<pre><code>${esc(fenced.join('\n'))}</code></pre>`;
        blocks.push(line.trim() === '```mermaid' ? `<details class="guide-navigation"><summary>Diagram source</summary>${code}</details>` : code);
      } else if (heading.test(line)) {
        const [, prefix, title] = line.match(heading);
        if (index === 1 && prefix.length === 1) continue;
        const level = Math.max(prefix.length, 2);
        const label = title.replace(/[`*_]/g, '');
        const base = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
        let slug = base;
        for (let suffix = 2; usedIds.has(slug); suffix++) slug = `${base}-${suffix}`;
        usedIds.add(slug);
        tableLabel = label;
        if (level <= 3) sections.push({ label, slug, level });
        blocks.push(`<h${level} class="guide-heading" id="guide-section-${slug}" tabindex="-1">${markdownInline(title)}</h${level}>`);
      } else if (line.includes('|') && tableDivider.test(lines[index] || '')) {
        index++;
        const rows = [];
        while (index < lines.length && lines[index].includes('|')) rows.push(`<tr>${cells(lines[index++]).map(cell => `<td>${cell}</td>`).join('')}</tr>`);
        blocks.push(tableWrap(`<table><caption class="visually-hidden">${esc(tableLabel)}</caption><thead><tr>${cells(line).map(cell => `<th scope="col">${cell}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`, tableLabel));
      } else if (listItem.test(line)) {
        const type = /^\s*\d/.test(line) ? 'ol' : 'ul';
        const items = [line.match(listItem)[3]];
        while (index < lines.length && listItem.test(lines[index])) items.push(lines[index++].match(listItem)[3]);
        blocks.push(`<${type}>${items.map(item => `<li>${markdownInline(item)}</li>`).join('')}</${type}>`);
      } else if (/^\s*---+\s*$/.test(line)) {
        blocks.push('<hr>');
      } else {
        const paragraph = [line];
        while (index < lines.length && lines[index].trim() && !heading.test(lines[index]) && !listItem.test(lines[index]) && !lines[index].startsWith('```') && !tableDivider.test(lines[index + 1] || '')) paragraph.push(lines[index++]);
        blocks.push(`<p>${markdownInline(paragraph.join(' '))}</p>`);
      }
    }
    const navigation = sections.length ? `<details class="guide-navigation"><summary>On this page</summary><nav aria-label="On this page"><ul>${sections.map(section => `<li${section.level === 3 ? ' class="guide-subsection"' : ''}><a href="#docs/${esc(guideId)}/${section.slug}" data-guide-section="${section.slug}">${esc(section.label)}</a></li>`).join('')}</ul></nav></details>` : '';
    return navigation + blocks.join('');
  }

  function focusGuideSection(slug) {
    const heading = slug && document.getElementById(`guide-section-${slug}`);
    if (!heading) return false;
    for (const link of root.querySelectorAll('[data-guide-section]')) {
      if (link.dataset.guideSection === slug) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
    return true;
  }

  function docsPage(guide) {
    if (guide) {
      const saved = resourceDocs.get(guide.id);
      return `<a class="back-link" href="#docs">${icon('arrow', 16)} Documentation</a>${pageHead(guide.title, guide.description, `<a class="button secondary" href="docs/${guide.id}.md" target="_blank" rel="noopener">Open Markdown ${icon('external', 16)}</a>`)}
        <article class="panel document" data-document="${guide.id}" ${saved === undefined && location.protocol !== 'file:' ? 'aria-busy="true"' : ''}>${saved || (location.protocol === 'file:' ? '<p>Open the Markdown guide directly, or run the loopback server to read it in the console.</p>' : '<p>Loading guide…</p>')}</article>`;
    }
    return `${pageHead('Documentation', 'Learn how Kiln Cloud works and compare its design with published cloud platforms and open-source projects.')}
      <div class="catalog-grid">${learning.guides.map(item => `<article class="panel learning-card"><span class="service-icon green">${icon(item.icon, 23)}</span><h2>${esc(item.title)}</h2><p>${esc(item.description)}</p><div class="learning-foot">${smallLink(`#docs/${item.id}`, 'Read guide')}</div></article>`).join('')}</div>`;
  }

  async function loadGuide(id) {
    if (resourceDocs.has(id) || location.protocol === 'file:') return;
    try {
      const response = await fetch(`docs/${id}.md`);
      if (!response.ok) throw new Error('Could not read guide');
      resourceDocs.set(id, markdown(await response.text(), id));
    } catch { resourceDocs.set(id, '<p>The guide could not be loaded here. Use the Open Markdown link to open the source file.</p>'); }
    const article = root.querySelector(`[data-document="${id}"]`);
    if (article) {
      article.innerHTML = resourceDocs.get(id);
      article.removeAttribute('aria-busy');
      updateTableScroll();
      focusGuideSection(route().detail);
    }
  }

  function render() {
    const current = route();
    const service = serviceIndex.get(current.id);
    const lab = learning.labs.find(item => item.id === current.id);
    const guide = learning.guides.find(item => item.id === current.id);
    let content;
    switch (current.page) {
      case 'services': content = catalogPage(); break;
      case 'regions': content = regionsPage(); break;
      case 'resources': content = inventoryPage(); break;
      case 'projects': content = `${pageHead('Shared Projects', 'Work with project-scoped Object Vaults, audit history, and Bricks.', `<div class="page-links">${smallLink('#shell', 'Kiln Shell')}${smallLink('#docs/shared-projects', 'Project guide')}</div>`)}${sharedProjects?.view() || '<p class="muted">Start the current Kiln server to use Shared Projects.</p>'}`; break;
      case 'compute': content = `${pageHead('Connected compute', 'Share device CPU slots and run jobs on physical hardware.', `<div class="page-links">${smallLink('#docs/connected-compute', 'Setup guide')}${smallLink('#docs/device-instances', 'Server instances guide')}</div>`)}${connectedCompute?.view() || '<p class="muted">Start the current Kiln server to use connected compute.</p>'}`; break;
      case 'staging': content = `${pageHead('Staging release lab', 'Practice release approval, incident response, rollback, and cost review.', `<div class="page-links">${smallLink('#shell', 'Kiln Shell')}${smallLink('#docs/staging-release', 'Lab guide')}</div>`)}${stagingLab?.view() || '<p class="muted">Start the current Kiln server to use the staging lab.</p>'}`; break;
      case 'shell': content = `${pageHead('Kiln Shell', 'Operate Shared Projects and staging releases from commands.', `<div class="page-links">${smallLink('#projects', 'Shared Projects')}${smallLink('#docs/kiln-shell', 'Shell guide')}</div>`)}${kilnShell?.view() || '<p class="muted">Start the current Kiln server to use Kiln Shell.</p>'}`; break;
      case 'activity': content = activityPage(); break;
      case 'advisor': content = advisorPage(); break;
      case 'labs': content = labsPage(lab); break;
      case 'docs': content = docsPage(guide); break;
      case 'credits': content = creditsPage(); break;
      case 'service': {
        const resource = current.detail ? store.get(current.detail) : null;
        if (!service) content = catalogPage();
        else if (resource?.serviceId === service.id) content = resourcePage(service, resource);
        else content = servicePage(service);
        break;
      }
      default: content = home();
    }
    root.innerHTML = shell(current, content);
    connectedCompute?.mount(root.querySelector('[data-compute-console]'));
    stagingLab?.mount(root.querySelector('[data-staging-console]'));
    sharedProjects?.mount(root.querySelector('[data-projects-console]'));
    kilnShell?.mount(root.querySelector('[data-shell-console]'));
    document.title = `${root.querySelector('#main h1')?.textContent || 'Overview'} · Kiln Cloud`;
    restoreFilters();
    sortResourceTable();
    applyFilter();
    if (current.page === 'docs' && guide) void loadGuide(guide.id);
    if (current.page === 'advisor' && advisorState.connection === 'idle') void checkAdvisorModels();
  }

  function preferences() {
    const { page, id } = route();
    const key = page === 'service' ? `${page}/${id}` : page;
    if (!viewPreferences.has(key)) viewPreferences.set(key, { filters: {}, sort: { field: 'created', order: 'descending' } });
    return viewPreferences.get(key);
  }

  function filterValue(control) {
    return control.type === 'checkbox' ? control.checked : control.value;
  }

  function originalFilterValue(control) {
    if (control.type === 'checkbox') return control.defaultChecked;
    if (control.tagName === 'SELECT') return control.options[0].value;
    return control.defaultValue;
  }

  function restoreFilters() {
    const { filters } = preferences();
    for (const control of root.querySelectorAll(filterSelector)) {
      const attribute = filterAttributes.find(name => control.hasAttribute(name));
      const value = filters[attribute] ?? originalFilterValue(control);
      if (control.type === 'checkbox') control.checked = value;
      else if (control.tagName !== 'SELECT' || Array.from(control.options).some(option => option.value === value)) control.value = value;
    }
  }

  function updateTableScroll() {
    for (const wrapper of root.querySelectorAll('[data-scroll-label]')) {
      const hasOverflow = wrapper.clientWidth > 0 && wrapper.scrollWidth > wrapper.clientWidth + 1;
      wrapper.previousElementSibling.hidden = !hasOverflow;
      if (hasOverflow) {
        wrapper.tabIndex = 0;
        wrapper.setAttribute('role', 'region');
        wrapper.setAttribute('aria-label', `${wrapper.dataset.scrollLabel}, scrollable`);
      } else {
        wrapper.removeAttribute('tabindex');
        wrapper.removeAttribute('role');
        wrapper.removeAttribute('aria-label');
      }
    }
  }

  function sortResourceTable(field) {
    const table = root.querySelector('[data-resource-table]');
    if (!table) return;
    const view = preferences();
    if (field) {
      const toggled = view.sort.field === field;
      view.sort = { field, order: toggled && view.sort.order === 'ascending' ? 'descending' : 'ascending' };
    }
    const { sort } = view;
    const tbody = table.tBodies[0];
    const direction = sort.order === 'ascending' ? 1 : -1;
    const sorted = [...tbody.rows].sort((left, right) => direction * left.dataset[sort.field].localeCompare(right.dataset[sort.field], undefined, { numeric: sort.field !== 'created', sensitivity: 'base' }));
    tbody.append(...sorted);
    for (const button of table.querySelectorAll('[data-sort]')) {
      const current = button.dataset.sort === sort.field;
      if (current) button.parentElement.setAttribute('aria-sort', sort.order);
      else button.parentElement.removeAttribute('aria-sort');
      button.querySelector('[data-sort-indicator]').textContent = current ? (direction > 0 ? '↑' : '↓') : '↕';
    }
    if (field) announce(`Sorted by ${sortNames[field]}, ${sort.order}`);
  }

  function applyFilter() {
    const main = root.querySelector('#main');
    const query = main.querySelector('[data-view-query]')?.value.trim().toLowerCase() || '';
    const category = main.querySelector('[data-view-filter]')?.value;
    const practiceOnly = main.querySelector('[data-practice-only]')?.checked;
    const scope = main.querySelector('[data-inventory-scope]')?.value;
    const ledgerDirection = main.querySelector('[data-ledger-filter]')?.value;
    const activeRegion = store.getRegion();
    let count = 0;
    for (const row of main.querySelectorAll('[data-filter-text]')) {
      const visible = (!query || row.dataset.filterText.toLowerCase().includes(query))
        && (!category || row.dataset.category === category)
        && (!practiceOnly || row.dataset.practice === 'true')
        && (!ledgerDirection || ledgerDirection === row.dataset.ledgerDirection)
        && (scope !== 'current' || !row.dataset.resourceRegion || row.dataset.resourceRegion === activeRegion);
      row.hidden = !visible;
      if (visible) count++;
    }
    const caption = main.querySelector('[data-filter-count]');
    const noResults = main.querySelector('[data-filter-empty]');
    const noun = { services: 'service', resources: 'resource', service: 'resource', activity: 'event', credits: 'transaction' }[route().page] || 'result';
    if (caption) caption.textContent = `${count} ${noun}${count === 1 ? '' : 's'}`;
    if (noResults) noResults.hidden = count > 0;
    const exportButton = main.querySelector('[data-export]');
    if (exportButton) exportButton.disabled = count === 0;
    const reset = main.querySelector('[data-clear-filters]');
    if (reset) {
      const inputs = [...main.querySelectorAll(filterSelector)];
      const { filters } = preferences();
      for (const control of inputs) filters[filterAttributes.find(name => control.hasAttribute(name))] = filterValue(control);
      reset.hidden = inputs.every(control => filterValue(control) === originalFilterValue(control));
    }
    updateTableScroll();
  }

  function exportInventory() {
    const resources = new Map(currentResources().map(resource => [resource.id, resource]));
    const selected = [...root.querySelectorAll('[data-resource-table] tbody tr:not([hidden])')];
    if (!selected.length) return;
    const rows = selected.map(row => {
      const resource = resources.get(row.dataset.resourceId);
      if (!resource) return null;
      return [resource.name, serviceIndex.get(resource.serviceId)?.name, resource.id, resource.status, regionName(resource.region), resource.createdAt, resource.reference];
    }).filter(Boolean);
    if (!rows.length) return;
    const csvCell = value => {
      const text = String(value ?? '');
      const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? `'${text}` : text;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    const header = ['Name', 'Service', 'Resource ID', 'Status', 'Region', 'Created', 'Resource reference'];
    const csv = [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv, '\r\n'], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'kiln-inventory.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(`Exported ${rows.length} ${rows.length === 1 ? 'resource' : 'resources'}`);
  }

  function populateSearch() {
    const input = root.querySelector('#global-search');
    const box = root.querySelector('#search-results');
    const query = input.value.trim().toLowerCase();
    let matches;
    if (query) {
      const entries = [
        ['#compute', 'Connected compute', 'Workshop view', '', 'worker devices device pair mobile phone desktop laptop hardware CPU jobs slots'],
        ['#staging', 'Staging release lab', 'Workshop view', '', 'deployment rollback approval role actor audit Bricks projects incident recovery'],
        ['#projects', 'Shared Projects', 'Workshop view', '', 'object vaults Sandbox Staging roles scope labels audit Bricks access storage'],
        ['#shell', 'Kiln Shell', 'Workshop view', '', 'command line terminal CLI release plan operations incidents history help'],
        ['#advisor', 'Advisor', 'Workshop view', '', 'Ollama computing resources billing Bricks logs suggestions tips'],
        ...[...serviceIndex.values()].map(item => [serviceHref(item.id), item.name, `Service · ${item.category}`, '', item.id]),
        ...currentResources().map(item => [serviceHref(item.serviceId, item.id), item.name, `${serviceIndex.get(item.serviceId)?.shortName} · ${regionName(item.region)}`, serviceIndex.get(item.serviceId)?.scope === 'regional' ? item.region : '', item.id]),
        ...model.REGIONS.map(item => ['#resources', item.name, 'Region inventory', item.id, item.id]),
        ...learning.labs.map(item => [`#labs/${item.id}`, item.title, 'Guided lab', '', item.description]),
        ...learning.guides.map(item => [`#docs/${item.id}`, item.title, 'Guide', '', item.description]),
      ];
      const words = query.split(/\s+/);
      const ranked = entries.map(entry => {
        const [, title, description, , keywords] = entry;
        const name = title.toLowerCase();
        const all = `${name} ${description.toLowerCase()} ${keywords.toLowerCase()}`;
        const score = name === query ? 4 : name.startsWith(query) ? 3 : name.includes(query) ? 2 : words.every(word => all.includes(word)) ? 1 : 0;
        return { entry, score };
      });
      matches = ranked.filter(item => item.score).sort((left, right) => right.score - left.score).map(item => item.entry);
    } else {
      const recent = store.recentServices();
      matches = (recent.length ? recent : featured.slice(0, 4)).filter(id => serviceIndex.has(id)).map(id => [serviceHref(id), serviceIndex.get(id).name, `Service · ${serviceIndex.get(id).category}`, '']);
    }
    const shown = matches.slice(0, 12);
    box.querySelector('.search-heading').textContent = query ? 'Search results' : 'Quick access';
    box.querySelector('[data-search-empty]').hidden = matches.length > 0;
    box.querySelector('#search-options').innerHTML = shown.map(([href, title, description, region], index) => `<a id="search-result-${index}" role="option" aria-selected="false" tabindex="-1" href="${esc(href)}" data-open-region="${esc(region)}"><strong>${esc(title)}</strong><small>${esc(description)}</small></a>`).join('');
    const resultLabel = `${matches.length} ${matches.length === 1 ? 'result' : 'results'}`;
    root.querySelector('#search-status').textContent = matches.length > shown.length ? `Showing ${shown.length} of ${resultLabel}. Refine your search for more specific results.` : `${query ? '' : 'Quick access. '}${resultLabel}.`;
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }

  function closeSearch() {
    root.querySelector('#search-results').hidden = true;
    const input = root.querySelector('#global-search');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    root.querySelector('#search-status').textContent = '';
  }

  function searchKeys(event, input) {
    if (event.isComposing) return;
    const open = input.getAttribute('aria-expanded') === 'true';
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeSearch();
      return;
    }
    const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
    if (arrow && !open) populateSearch();
    if (!arrow && (event.key !== 'Enter' || !open)) return;
    const options = [...root.querySelectorAll('#search-options a')];
    if (!options.length) return;
    event.preventDefault();
    const previous = options.findIndex(option => option.id === input.getAttribute('aria-activedescendant'));
    if (event.key === 'Enter') {
      options[Math.max(previous, 0)].click();
      return;
    }
    const next = event.key === 'ArrowDown' ? (previous + 1) % options.length : (previous <= 0 ? options.length - 1 : previous - 1);
    if (previous >= 0) options[previous].setAttribute('aria-selected', 'false');
    options[next].setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', options[next].id);
    options[next].scrollIntoView({ block: 'nearest' });
  }

  function announce(message) {
    const note = document.createElement('div');
    note.className = 'toast';
    note.innerHTML = `${icon('check', 19)}<span>${esc(message)}</span>`;
    notifications.replaceChildren(note);
    setTimeout(() => note.remove(), 5500);
  }

  function fieldMarkup(field) {
    const id = `field-${field.name}`;
    const required = field.required ? ' required' : '';
    const isSelect = field.type === 'select';
    const emptyOptions = isSelect && !field.options?.length;
    const help = [field.help, emptyOptions ? prerequisiteServices[field.name]?.[1] || 'No compatible options are available.' : ''].filter(Boolean).join(' ');
    const shared = `id="${esc(id)}" name="${esc(field.name)}"${required}${help ? ` aria-describedby="${esc(id)}-help"` : ''}`;
    const control = isSelect
      ? `<select ${shared}${emptyOptions ? ' disabled' : ''}>${emptyOptions ? '<option value="">No options available</option>' : field.default === undefined ? '<option value="">Select an option</option>' : ''}${(field.options || []).map(option => `<option value="${esc(option.value)}"${String(option.value) === String(field.default) ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`
      : field.type === 'textarea'
        ? `<textarea ${shared} placeholder="${esc(field.placeholder)}">${esc(field.default)}</textarea>`
        : `<input ${shared} type="${field.type === 'number' ? 'number' : 'text'}" placeholder="${esc(field.placeholder)}" value="${esc(field.default)}" ${['min', 'max', 'step'].filter(key => field[key] !== undefined).map(key => `${key}="${esc(field[key])}"`).join(' ')}>`;
    return `<div class="form-field"><label for="${esc(id)}">${esc(field.label)}</label>${control}${help ? `<small id="${esc(id)}-help">${esc(help)}</small>` : ''}<p class="form-error" id="${esc(id)}-error" data-field-error role="alert" hidden></p></div>`;
  }

  function showFieldError(control) {
    const hint = control.closest('.form-field')?.querySelector('[data-field-error]');
    if (!hint) return;
    const invalid = !control.validity.valid;
    hint.textContent = invalid ? control.validationMessage : '';
    hint.hidden = !invalid;
    const help = document.getElementById(`${control.id}-help`);
    const describedBy = [help?.id, invalid ? hint.id : null].filter(Boolean).join(' ');
    if (describedBy) control.setAttribute('aria-describedby', describedBy);
    else control.removeAttribute('aria-describedby');
    if (invalid) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  }

  function showForm({ title, description, fields = [], buttonText, danger = false, preview, opener, onSubmit }) {
    const unavailable = fields.filter(field => field.required && field.type === 'select' && !field.options?.length);
    const dependencies = [...new Set(unavailable.map(field => prerequisiteServices[field.name]?.[0]).filter(Boolean))];
    dialog.innerHTML = `<form novalidate><div class="dialog-header"><div><h2 id="dialog-title">${esc(title)}</h2>${description ? `<p id="dialog-description">${esc(description)}</p>` : ''}</div><button type="button" class="icon-button" data-dismiss aria-label="Close dialog">${icon('close', 22)}</button></div>
      <div class="dialog-fields">${fields.map(fieldMarkup).join('')}${dependencies.map(id => `<div class="form-resolution">${smallLink(serviceHref(id), `Open ${serviceIndex.get(id).name}`)}</div>`).join('')}${preview ? '<output class="form-preview" aria-live="polite"></output>' : ''}<p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p><div class="form-resolution" data-credit-resolution hidden>${smallLink('#credits', 'Open Bricks wallet')}</div></div>
      <div class="dialog-actions"><button type="button" class="button secondary" data-dismiss data-cancel>Cancel</button><button class="button ${danger ? 'danger-button' : 'primary'}" type="submit"${unavailable.length ? ' disabled' : ''}>${esc(buttonText || title)}</button></div></form>`;
    if (description) dialog.setAttribute('aria-describedby', 'dialog-description');
    else dialog.removeAttribute('aria-describedby');
    const form = dialog.querySelector('form');
    const cancel = form.querySelector('[data-cancel]');
    const initial = danger ? cancel : form.querySelector('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') || form.querySelector('button[type="submit"]:not(:disabled)') || cancel;
    initial?.setAttribute('autofocus', '');
    form.addEventListener('input', event => {
      if (event.target.hasAttribute('aria-invalid')) showFieldError(event.target);
      form.querySelector('[data-form-error]').hidden = true;
      form.querySelector('[data-credit-resolution]').hidden = true;
    });
    if (preview) {
      const updatePreview = () => { form.querySelector('output').textContent = preview(Object.fromEntries(new FormData(form))); };
      form.addEventListener('input', updatePreview);
      updatePreview();
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (unavailable.length) return;
      const invalid = [...form.elements].filter(control => control.willValidate && !control.validity.valid);
      if (invalid.length) {
        invalid.forEach(showFieldError);
        invalid[0].focus();
        return;
      }
      const values = Object.fromEntries(new FormData(event.currentTarget));
      try {
        const result = onSubmit(values);
        dialog.close();
        if (result?.href && location.hash !== result.href) location.hash = result.href;
        else {
          render();
          focusPage();
        }
        if (result?.message) announce(result.message);
      } catch (error) {
        const message = dialog.querySelector('[data-form-error]');
        message.textContent = error.message;
        message.hidden = false;
        form.querySelector('[data-credit-resolution]').hidden = route().page === 'credits' || !/Bricks/i.test(error.message);
        message.focus();
      }
    });
    dialog.addEventListener('close', () => {
      if (!dialog.open && opener?.isConnected) opener.focus({ preventScroll: true });
    }, { once: true });
    dialog.showModal();
    initial?.focus();
  }

  function focusPage() {
    const heading = root.querySelector('#main h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function setDrawer(open, returnFocus = false) {
    const toggle = root.querySelector('[data-mobile]');
    root.classList.toggle('nav-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    root.querySelector('[data-close-drawer]').hidden = !open;
    for (const region of root.querySelectorAll('#main, .topbar .global-search, .topbar .top-tools')) region.inert = open;
    if (open) (root.querySelector('#sidebar [aria-current="page"]') || root.querySelector('#sidebar .nav-link'))?.focus();
    else if (returnFocus) toggle.focus();
  }

  function runAction(button) {
    const resource = store.get(button.dataset.resource);
    if (!resource) return render();
    const action = store.actions(resource.id).find(item => item.id === button.dataset.action);
    if (!action) return;
    showForm({ title: action.label, description: action.description || `${resource.name} · ${serviceIndex.get(resource.serviceId).name}`, fields: action.fields, danger: action.danger, opener: button,
      preview: action.charge ? () => `Usage debit ${formatBricks(action.charge)} · Available ${formatBricks(store.credits().balance)}` : undefined,
      onSubmit(values) {
        const result = store.act(resource.id, action.id, values);
        const message = result.charged ? `${result.message} · ${formatBricks(result.charged)} debited` : result.message;
        return { message, href: result.resource ? '' : serviceHref(resource.serviceId) };
      },
    });
  }

  function walletAction(action, opener) {
    if (action === 'grant') {
      showForm({ title: 'Add practice credits', description: 'Post a local grant to the workshop ledger.', opener, fields: [{ name: 'amount', label: 'Bricks to add', type: 'number', required: true, default: 500, min: 1, max: 10000, step: 1 }],
        onSubmit(values) {
          const amount = Number(values.amount);
          store.grantCredits(amount);
          return { message: `Added ${formatBricks(amount)}` };
        },
      });
      return;
    }
    showForm({ title: 'Advance usage', description: 'Apply the current hourly projection to simulated time.', opener, fields: [{ name: 'hours', label: 'Simulated hours', type: 'number', required: true, default: 1, min: 1, max: 168, step: 1 }],
      preview(values) {
        const hours = Number(values.hours);
        if (hours < 1 || hours > 168 || !Number.isInteger(hours)) return '';
        const charge = hours * store.summary().hourlyEstimate;
        return `Projected debit ${formatBricks(charge)} · Available ${formatBricks(store.credits().balance)}`;
      },
      onSubmit(values) {
        const hours = Number(values.hours);
        const before = store.credits().balance;
        const after = store.advanceUsage(hours);
        return { message: `Advanced ${hours} ${hours === 1 ? 'hour' : 'hours'} · Debited ${formatBricks(before - after.balance)}` };
      },
    });
  }

  root.addEventListener('click', event => {
    if (event.target.id === 'global-search' && event.target.getAttribute('aria-expanded') === 'false') populateSearch();
    const button = event.target.closest('button');
    const link = event.target.closest('a');
    const plainClick = !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);
    if (link && plainClick) {
      const href = link.getAttribute('href');
      if (link.dataset.guideSection && focusGuideSection(link.dataset.guideSection)) {
        event.preventDefault();
        if (href !== location.hash) history.pushState(null, '', href);
        return;
      }
      if (link.dataset.openRegion) {
        store.setRegion(link.dataset.openRegion);
        if (href === '#resources') viewPreferences.delete('resources');
        if (href === location.hash) render();
      }
      if (link.closest('.global-search')) closeSearch();
      if (href === location.hash && (link.closest('#sidebar') || link.dataset.openRegion || link.getAttribute('role') === 'option')) {
        if (root.classList.contains('nav-open')) setDrawer(false);
        focusPage();
      }
    }
    if (event.target.closest('[data-close-drawer]')) setDrawer(false, true);
    if (!button) return;
    const { create, action, favorite, region, mobile, reset, creditAction, sort, clearFilters, export: exportAction, advisorPrompt, advisorRefresh, advisorCancel, advisorFallback } = button.dataset;
    if (create) {
      const service = serviceIndex.get(create);
      showForm({ title: service.createLabel, description: `${service.name} · ${scopeLabel(service)}`, fields: store.fields(create), opener: button,
        onSubmit(values) {
          const resource = store.create(create, values);
          return { href: serviceHref(create, resource.id), message: `Created ${resource.name}` };
        },
      });
    } else if (action) runAction(button);
    else if (creditAction) walletAction(creditAction, button);
    else if (advisorRefresh !== undefined) void checkAdvisorModels();
    else if (advisorPrompt !== undefined) {
      const input = root.querySelector('#advisor-question');
      input.value = advisorQuestions[Number(advisorPrompt)][1];
      advisorState.question = input.value;
      input.focus();
    } else if (advisorCancel !== undefined) {
      cancelAdvisorRequest();
      updateAdvisorControls();
      root.querySelector('[data-advisor-submit]').focus();
      announce('Stopped waiting for the response');
    } else if (advisorFallback !== undefined) {
      advisorState.model = '';
      updateAdvisorControls(true);
      root.querySelector('#advisor-question').focus();
      void requestAdvisorAnswer(advisorState.question.trim());
    } else if (sort) sortResourceTable(sort);
    else if (clearFilters !== undefined) {
      preferences().filters = {};
      restoreFilters();
      applyFilter();
      root.querySelector('[data-view-query]')?.focus();
    } else if (exportAction !== undefined) exportInventory();
    else if (favorite) {
      store.toggleFavorite(favorite);
      render();
      root.querySelector(`[data-favorite="${favorite}"]`)?.focus({ preventScroll: true });
    } else if (region) {
      store.setRegion(region);
      const current = route();
      const resource = current.detail ? store.get(current.detail) : null;
      if (resource && serviceIndex.get(resource.serviceId)?.scope === 'regional' && resource.region !== region) location.hash = serviceHref(current.id);
      else {
        render();
        if (current.page === 'regions') focusPage();
        else root.querySelector('#region-menu summary').focus();
      }
      announce(`Region set to ${regionName(region)}`);
    } else if (mobile !== undefined) {
      setDrawer(!root.classList.contains('nav-open'), true);
    } else if (reset !== undefined) {
      showForm({ title: 'Reset workshop', description: 'Restore the simulated resources and starting Bricks balance. Use Connected compute to manage paired devices and physical jobs.', danger: true, opener: button,
        onSubmit() {
          store.reset();
          labProgress = {};
          viewPreferences.clear();
          workshopSession.reset();
          cancelAdvisorRequest();
          advisorState.question = '';
          advisorState.answer = null;
          advisorState.error = '';
          try { storage?.removeItem(labKey); } catch { /* Progress is cleared in memory. */ }
          return { href: '#home', message: 'Workshop restored' };
        },
      });
    }
  });

  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-dismiss], a[href^="#"]')) dialog.close();
  });

  root.addEventListener('input', event => {
    if (event.target.id === 'global-search') populateSearch();
    if (event.target.matches('[data-view-query]')) applyFilter();
    if (event.target.id === 'advisor-question') advisorState.question = event.target.value;
  });

  root.addEventListener('change', event => {
    const control = event.target;
    if (control.matches(filterSelector)) applyFilter();
    if (control.hasAttribute('data-advisor-model')) {
      advisorState.model = control.value;
      updateAdvisorControls();
    }
    if (control.dataset.lab) {
      const lab = learning.labs.find(item => item.id === control.dataset.lab);
      const progress = new Set(labProgress[lab.id] || []);
      const step = Number(control.dataset.step);
      if (control.checked) progress.add(step);
      else progress.delete(step);
      labProgress[lab.id] = [...progress];
      try { storage?.setItem(labKey, JSON.stringify(labProgress)); } catch { /* Progress still works in memory. */ }
      root.querySelector('[data-lab-progress]').textContent = `${progress.size} of ${lab.steps.length} complete`;
      root.querySelector('progress').value = progress.size;
    }
  });

  root.addEventListener('submit', event => {
    if (!event.target.matches('[data-advisor-form]')) return;
    event.preventDefault();
    const question = String(new FormData(event.target).get('question') || '').trim();
    if (!question) {
      advisorState.error = 'Enter a question about the workshop.';
      updateAdvisorControls();
      root.querySelector('#advisor-question').focus();
      return;
    }
    void requestAdvisorAnswer(question);
  });

  root.addEventListener('focusin', event => {
    if (event.target.id === 'global-search') populateSearch();
    for (const menu of root.querySelectorAll('.top-menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  root.addEventListener('focusout', event => {
    if (event.target.closest('.global-search') && !event.relatedTarget?.closest('.global-search')) closeSearch();
  });

  document.addEventListener('keydown', event => {
    if (dialog.open) return;
    const input = root.querySelector('#global-search');
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (root.classList.contains('nav-open')) setDrawer(false);
      if (input === document.activeElement) populateSearch();
      else input.focus();
      return;
    }
    if (event.target === input) searchKeys(event, input);
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (root.classList.contains('nav-open')) {
      event.preventDefault();
      setDrawer(false, true);
      return;
    }
    const menu = event.target.closest('.top-menu[open]');
    if (menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });

  document.addEventListener('click', event => {
    if (!event.target.closest('.global-search')) closeSearch();
    for (const openMenu of root.querySelectorAll('.top-menu[open]')) {
      if (!openMenu.contains(event.target)) openMenu.open = false;
    }
    if (event.target.closest('[data-skip]')) {
      event.preventDefault();
      if (root.classList.contains('nav-open')) setDrawer(false);
      root.querySelector('#main').focus();
    }
  });

  function navigate(focus = false) {
    const current = route();
    if (location.hash === '#cost') history.replaceState(null, '', '#credits');
    if (current.page === 'service' && serviceIndex.has(current.id)) {
      const resource = current.detail ? store.get(current.detail) : null;
      const matchesService = resource?.serviceId === current.id;
      const canonicalHref = serviceHref(current.id, matchesService ? resource.id : '');
      if (location.hash !== canonicalHref) history.replaceState(null, '', canonicalHref);
      if (matchesService && serviceIndex.get(current.id).scope === 'regional' && store.getRegion() !== resource.region) {
        store.setRegion(resource.region);
      }
      store.visit(current.id);
    }
    root.classList.remove('nav-open');
    render();
    if (current.page === 'docs' && focusGuideSection(current.detail)) return;
    if (focus) {
      window.scrollTo(0, 0);
      focusPage();
    }
  }

  window.addEventListener('hashchange', () => navigate(true));
  window.addEventListener('resize', updateTableScroll);
  mobileLayout.addEventListener('change', () => {
    if (!mobileLayout.matches && root.classList.contains('nav-open')) setDrawer(false);
  });
  navigate();
}());
