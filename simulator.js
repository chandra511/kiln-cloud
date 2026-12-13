(function (root) {
  'use strict';

  const WORKSPACE_ID = 'workspace-demo';
  const DEFAULT_REGION = 'cedar-reach';
  const DIRECTORY = 'directory';
  const STORAGE_KEY = 'kiln-cloud-workspace-v1';
  const LEGACY_STORAGE_KEY = 'aws-practice-workspace-v1';
  const VERSION = 1;
  const STARTING_BRICKS = 1000;
  const ONE_GIB = 1024 ** 3;
  const MAX_OBJECT_BYTES = 512 * ONE_GIB;

  const REGIONS = [
    ['cedar-reach', 'Cedar Reach', 6],
    ['ember-basin', 'Ember Basin', 3],
    ['mist-harbor', 'Mist Harbor', 4],
    ['opal-ridge', 'Opal Ridge', 3],
    ['lumen-delta', 'Lumen Delta', 3],
    ['saffron-coast', 'Saffron Coast', 3],
    ['silver-steppe', 'Silver Steppe', 3],
    ['aurora-fjord', 'Aurora Fjord', 3],
  ].map(([id, name, zoneCount]) => ({
    id, name, zones: Array.from({ length: zoneCount }, (_, index) => `${id}-${index + 1}`),
  }));
  const REGIONS_BY_ID = new Map(REGIONS.map(region => [region.id, region]));
  const REGION_OPTIONS = REGIONS.map(({ id, name }) => ({ value: id, label: `${name} · ${id}` }));
  const PLANS = [
    { value: 'sprout', label: 'Sprout · 1 vCPU, 1 GiB' },
    { value: 'grove', label: 'Grove · 2 vCPU, 4 GiB' },
    { value: 'canopy', label: 'Canopy · 4 vCPU, 8 GiB' },
  ];
  const IMAGES = ['Debian 12', 'Ubuntu 24.04 LTS'].map(value => ({ value, label: value }));
  const RUNTIMES = [
    { value: 'javascript-22', label: 'JavaScript 22' },
    { value: 'python-3-13', label: 'Python 3.13' },
  ];
  const TRUSTED_SERVICES = [
    { value: 'functions', label: 'Functions' },
    { value: 'machines', label: 'Machines' },
  ];
  const POLICIES = [
    { value: 'write-logs', label: 'Write runtime logs' },
    { value: 'read-objects', label: 'Read vault objects' },
    { value: 'none', label: 'No permissions' },
  ];
  const KEY_TYPES = ['String', 'Number'].map(value => ({ value, label: value }));
  const CAPACITY = [
    { value: 'elastic', label: 'Elastic' },
    { value: 'reserved', label: 'Reserved' },
  ];
  const RATES = Object.freeze({
    machineComputePerHour: Object.freeze({ sprout: 4, grove: 8, canopy: 16 }),
    machineDiskPerHour: 1,
    vaultPerGibHour: 1,
    alertRulePerHour: 1,
    reservedTablePerHour: 3,
    objectWrite: 1,
    functionInvocation: 2,
    tableRead: 1,
    tableWrite: 1,
    tableDelete: 1,
  });

  function nameField(label, placeholder, help) {
    return { name: 'name', label, type: 'text', required: true, placeholder, help };
  }

  function selectField(name, label, options, defaultValue, help) {
    return { name, label, type: 'select', required: true, options, default: defaultValue, help };
  }

  const SERVICES = [
    {
      id: 'machines', name: 'Machines', shortName: 'Machines', category: 'Compute', icon: 'cpu', scope: 'regional',
      description: 'Launch a virtual machine in a private subnet and control its compute lifecycle.',
      resource: 'machine', plural: 'Machines', createLabel: 'Launch machine',
      fields: [
        nameField('Machine name', 'web-server'),
        selectField('plan', 'Machine plan', PLANS, PLANS[0].value),
        selectField('image', 'System image', IMAGES, IMAGES[0].value),
        selectField('subnetId', 'Subnet', [], undefined, 'Choose a subnet in the active region.'),
      ],
    },
    {
      id: 'objects', name: 'Object Vaults', shortName: 'Object Vaults', category: 'Storage', icon: 'bucket', scope: 'workspace',
      description: 'Group regional objects into vaults and route object events to functions.',
      resource: 'vault', plural: 'Vaults', createLabel: 'Create vault',
      fields: [
        nameField('Vault name', 'workshop-documents', 'Use 3–80 lowercase letters, digits, periods, or hyphens.'),
        selectField('region', 'Home region', REGION_OPTIONS, DEFAULT_REGION),
      ],
    },
    {
      id: 'networks', name: 'Private Networks', shortName: 'Networks', category: 'Networking', icon: 'network', scope: 'regional',
      description: 'Allocate a private address range, divide it into subnets, and place machines inside it.',
      resource: 'network', plural: 'Networks', createLabel: 'Create network',
      fields: [
        nameField('Network name', 'application-network'),
        { name: 'cidr', label: 'Private IPv4 range', type: 'text', required: true, placeholder: '10.60.0.0/16', help: 'Use private CIDR notation with a prefix from /12 to /30.' },
      ],
    },
    {
      id: 'functions', name: 'Functions', shortName: 'Functions', category: 'Compute', icon: 'zap', scope: 'regional',
      description: 'Assign an execution identity and simulate responses to test events or vault events.',
      resource: 'function', plural: 'Functions', createLabel: 'Create function',
      fields: [
        nameField('Function name', 'process-event', 'Use up to 80 letters, digits, underscores, or hyphens.'),
        selectField('runtime', 'Runtime', RUNTIMES, RUNTIMES[0].value),
        selectField('identityId', 'Execution identity', [], undefined, 'Choose an identity that trusts Functions.'),
        { name: 'memory', label: 'Memory (MB)', type: 'number', required: true, default: 128, min: 128, max: 8192 },
      ],
    },
    {
      id: 'signals', name: 'Monitor', shortName: 'Monitor', category: 'Observability', icon: 'pulse', scope: 'regional',
      description: 'Set a machine CPU threshold and evaluate how sample readings change the alert state.',
      resource: 'alert rule', plural: 'Alert rules', createLabel: 'Create alert rule',
      fields: [
        nameField('Alert rule name', 'web-cpu-threshold'),
        selectField('machineId', 'Machine', [], undefined, 'The rule evaluates average CPU usage for this machine.'),
        { name: 'threshold', label: 'CPU threshold (%)', type: 'number', required: true, default: 80, min: 0, max: 100, step: 'any' },
      ],
    },
    {
      id: 'identities', name: 'Service Identities', shortName: 'Service Identities', category: 'Identity & Security', icon: 'shield', scope: 'directory',
      description: 'Define which service can assume an identity and what permissions it receives.',
      resource: 'identity', plural: 'Identities', createLabel: 'Create identity',
      fields: [
        nameField('Identity name', 'event-handler', 'Use up to 80 letters, digits, underscores, or hyphens.'),
        selectField('trustedService', 'Trusted service', TRUSTED_SERVICES, TRUSTED_SERVICES[0].value),
        selectField('policy', 'Permission preset', POLICIES, POLICIES[2].value),
      ],
    },
    {
      id: 'tables', name: 'Key Tables', shortName: 'Key Tables', category: 'Data', icon: 'database', scope: 'regional',
      description: 'Create a keyed table and add, fetch, or remove practice records.',
      resource: 'key table', plural: 'Key tables', createLabel: 'Create key table',
      fields: [
        nameField('Table name', 'workshop-records', 'Use 3–80 letters, digits, underscores, or hyphens.'),
        { name: 'keyAttribute', label: 'Key attribute', type: 'text', required: true, placeholder: 'recordId' },
        selectField('keyType', 'Key type', KEY_TYPES, KEY_TYPES[0].value),
        selectField('capacity', 'Capacity profile', CAPACITY, CAPACITY[0].value),
      ],
    },
  ];
  const SERVICE_BY_ID = new Map(SERVICES.map(service => [service.id, service]));
  const PREFIX = { machines: 'machine', objects: 'vault', networks: 'network', functions: 'function', signals: 'rule', identities: 'identity', tables: 'keytable' };

  function copy(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function now() {
    return new Date().toISOString();
  }

  function nextId(state, prefix) {
    state.sequence += 1;
    return `${prefix}_${state.sequence.toString(36).padStart(6, '0')}`;
  }

  function resourceReference(serviceId, region, id) {
    return `kiln://${WORKSPACE_ID}/${region}/${serviceId}/${id}`;
  }

  function addResource(state, serviceId, name, region, status, properties, createdAt = now()) {
    const id = nextId(state, PREFIX[serviceId]);
    const resource = { id, serviceId, name, region, status, createdAt, reference: resourceReference(serviceId, region, id), properties };
    state.resources.push(resource);
    return resource;
  }

  function record(state, resource, action, message, time = now()) {
    state.events.unshift({
      id: nextId(state, 'event'), time, action, message,
      serviceId: resource.serviceId, resourceId: resource.id, resourceName: resource.name, region: resource.region,
    });
    state.events = state.events.slice(0, 100);
  }

  function addSubnet(state, network, name, cidr, zone) {
    const subnet = { id: nextId(state, 'subnet'), name, cidr, zone };
    network.properties.subnets.push(subnet);
    return subnet;
  }

  function emptyData() {
    const state = {
      version: VERSION, region: DEFAULT_REGION, sequence: 0, resources: [], events: [], aliases: [],
      favorites: ['machines', 'objects', 'networks', 'functions'], recent: ['machines', 'objects', 'identities'],
      credits: { balance: 0, granted: 0, spent: 0, simulatedHours: 0, ledger: [] },
    };
    recordCredits(state, STARTING_BRICKS, 'grant', 'Workshop starting credits');
    return state;
  }

  function initialData() {
    const state = emptyData();
    const earlier = hours => new Date(Date.now() - hours * 3600000).toISOString();
    const subnets = new Map();
    for (const [index, region] of REGIONS.entries()) {
      const network = addResource(state, 'networks', 'starter-network', region.id, 'Available',
        { cidr: '172.30.0.0/16', subnets: [], starterNetwork: true }, earlier(144));
      subnets.set(region.id, addSubnet(state, network, 'starter-subnet', `172.30.${index * 16}.0/20`, region.zones[0]));
    }
    const network = addResource(state, 'networks', 'workshop-network', DEFAULT_REGION, 'Available',
      { cidr: '10.20.0.0/16', subnets: [], starterNetwork: false }, earlier(72));
    const appSubnet = addSubnet(state, network, 'workshop-front', '10.20.1.0/24', 'cedar-reach-1');
    addSubnet(state, network, 'workshop-back', '10.20.2.0/24', 'cedar-reach-2');
    const machine = addResource(state, 'machines', 'workshop-web', DEFAULT_REGION, 'Running',
      machineProperties('sprout', IMAGES[0].value, appSubnet), earlier(32));
    addResource(state, 'machines', 'workshop-batch', DEFAULT_REGION, 'Stopped',
      machineProperties('grove', IMAGES[1].value, subnets.get(DEFAULT_REGION)), earlier(30));
    addResource(state, 'machines', 'delta-example', 'lumen-delta', 'Stopped',
      machineProperties('sprout', IMAGES[0].value, subnets.get('lumen-delta')), earlier(24));
    const vault = addResource(state, 'objects', 'workshop-assets', DEFAULT_REGION, 'Available', vaultProperties(), earlier(28));
    vault.properties.objects.push({ key: 'demo/readme.txt', size: 1024, lastModified: earlier(27) });
    addResource(state, 'objects', 'workshop-archive', 'lumen-delta', 'Available', vaultProperties(), earlier(22));
    const identity = addResource(state, 'identities', 'events-runtime', DIRECTORY, 'Available',
      { trustedService: 'functions', policy: 'write-logs' }, earlier(20));
    addResource(state, 'identities', 'assets-reader', DIRECTORY, 'Available',
      { trustedService: 'machines', policy: 'read-objects' }, earlier(19));
    const handler = addResource(state, 'functions', 'workshop-events', DEFAULT_REGION, 'Active',
      functionProperties(RUNTIMES[0].value, identity, 128), earlier(18));
    const table = addResource(state, 'tables', 'workshop-sessions', DEFAULT_REGION, 'Active',
      tableProperties('sessionId', 'String', 'elastic'), earlier(14));
    table.properties.items.push({ key: 'sample-session', value: 'First practice record', updatedAt: earlier(13) });
    const rule = addResource(state, 'signals', 'workshop-web-cpu', DEFAULT_REGION, 'Within range',
      { ...ruleProperties(machine, 80), lastValue: 26 }, earlier(8));
    record(state, network, 'create', `Created network ${network.name}`, earlier(72));
    record(state, machine, 'create', `Launched machine ${machine.name}`, earlier(32));
    record(state, vault, 'upload-object', 'Uploaded demo/readme.txt', earlier(27));
    record(state, handler, 'create', `Created function ${handler.name}`, earlier(18));
    record(state, rule, 'create', `Created alert rule ${rule.name}`, earlier(8));
    return state;
  }

  function machineProperties(plan, image, subnet) {
    return { plan, image, subnetId: subnet.id, zone: subnet.zone, bootDiskGiB: 8 };
  }

  function vaultProperties() {
    return { encryption: 'Managed', publicAccess: 'Blocked', trigger: null, objects: [] };
  }

  function functionProperties(runtime, identity, memory) {
    return { runtime, identityId: identity.id, memory, invocations: 0, logs: [] };
  }

  function tableProperties(keyAttribute, keyType, capacity) {
    return { keyAttribute, keyType, capacity, items: [] };
  }

  function ruleProperties(machine, threshold) {
    return { metric: 'machine.cpu.percent', machineId: machine.id, threshold, comparison: 'Greater than', lastValue: null };
  }

  function selectedService(serviceId) {
    const service = SERVICE_BY_ID.get(serviceId);
    if (!service) throw new Error('Choose a practice service.');
    return service;
  }

  function selectedRegion(regionId) {
    const region = REGIONS_BY_ID.get(regionId);
    if (!region) throw new Error('Choose a region in the workspace directory.');
    return region;
  }

  function resourceById(state, resourceId) {
    const canonicalId = state.aliases.find(([alias]) => alias === resourceId)?.[1] || resourceId;
    return state.resources.find(({ id }) => id === canonicalId);
  }

  function existingResource(state, resourceId) {
    const resource = resourceById(state, resourceId);
    if (!resource) throw new Error('This resource is no longer available.');
    return resource;
  }

  function resourcesOf(state, serviceId) {
    return state.resources.filter(resource => resource.serviceId === serviceId);
  }

  function subnetsInRegion(state, region) {
    return resourcesOf(state, 'networks').filter(network => network.region === region)
      .flatMap(network => network.properties.subnets.map(subnet => ({ ...subnet, networkName: network.name })));
  }

  function identitiesForFunctions(state) {
    return resourcesOf(state, 'identities').filter(identity => identity.properties.trustedService === 'functions');
  }

  function fillSelect(field, resources, labelFor = resource => resource.name) {
    if (resources.length === 0) return field;
    return { ...field, options: resources.map(resource => ({ value: resource.id, label: labelFor(resource) })), default: resources[0].id };
  }

  function fieldsFor(state, serviceId) {
    return selectedService(serviceId).fields.map(field => {
      switch (field.name) {
        case 'subnetId':
          return fillSelect(field, subnetsInRegion(state, state.region),
            subnet => `${subnet.name} · ${subnet.networkName} · ${subnet.zone}`);
        case 'identityId':
          return fillSelect(field, identitiesForFunctions(state));
        case 'machineId':
          return fillSelect(field, resourcesOf(state, 'machines').filter(machine => machine.region === state.region),
            machine => `${machine.name} · ${machine.id}`);
        case 'region':
          return { ...field, default: state.region };
        default:
          return field;
      }
    });
  }

  function formText(raw, label, max = 255) {
    const value = String(raw ?? '').trim();
    if (!value) throw new Error(`${label} is required.`);
    if (value.length > max) throw new Error(`${label} must have ${max} characters or fewer.`);
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} contains unsupported control characters.`);
    return value;
  }

  function formNumber(raw, label, min, max, integer = false) {
    const value = Number(raw);
    if (raw === undefined || raw === null || String(raw).trim() === '' || !Number.isFinite(value)
        || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`${label} must be ${integer ? 'a whole number' : 'a number'} between ${min} and ${max}.`);
    }
    return value;
  }

  function formChoice(value, label, choices) {
    if (!choices.some(option => option.value === value)) throw new Error(`Choose a valid ${label}.`);
    return value;
  }

  function withDefaults(fields, values) {
    return { ...Object.fromEntries(fields.map(field => [field.name, field.default])), ...values };
  }

  function addressToNumber(address) {
    return address.split('.').reduce((total, octet) => total * 256 + Number(octet), 0);
  }

  function numberToAddress(value) {
    return [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join('.');
  }

  function cidrRange(value) {
    const parsed = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(value ?? '').trim());
    const mask = Number(parsed?.[2]);
    if (!parsed || parsed[1].split('.').some(octet => Number(octet) > 255) || mask < 12 || mask > 30) {
      throw new Error('Enter an IPv4 CIDR range between /12 and /30, such as 10.60.0.0/16.');
    }
    const size = 2 ** (32 - mask);
    const start = Math.floor(addressToNumber(parsed[1]) / size) * size;
    return { start, end: start + size - 1, notation: `${numberToAddress(start)}/${mask}` };
  }

  function privateCidr(value) {
    const range = cidrRange(value);
    const addressLimits = [
      ['10.0.0.0', '10.255.255.255'], ['172.16.0.0', '172.31.255.255'], ['192.168.0.0', '192.168.255.255'],
    ];
    if (!addressLimits.some(([start, end]) => range.start >= addressToNumber(start) && range.end <= addressToNumber(end))) {
      throw new Error('Use a range inside 10.0.0.0/8, 172.16.0.0/12, or 192.168.0.0/16.');
    }
    return range.notation;
  }

  function assertResourceName(state, service, region, name) {
    if (service.id === 'objects' && (!/^[a-z0-9][a-z0-9.-]{1,78}[a-z0-9]$/.test(name) || name.includes('..'))) {
      throw new Error('Use 3–80 lowercase letters, digits, periods, or hyphens in the vault name.');
    }
    if (['functions', 'identities', 'tables'].includes(service.id) && !/^[a-z0-9_-]{1,80}$/i.test(name)) {
      throw new Error(`Use up to 80 letters, digits, underscores, or hyphens in the ${service.resource} name.`);
    }
    if (service.id === 'tables' && name.length < 3) throw new Error('Use at least 3 characters in the key table name.');
    if (['machines', 'networks'].includes(service.id)) return;
    const duplicate = resourcesOf(state, service.id).some(resource => {
      const shareNamespace = service.scope === 'workspace' || resource.region === region;
      return shareNamespace && resource.name.toLowerCase() === name.toLowerCase();
    });
    if (duplicate) throw new Error(`A ${service.resource} with this name already exists.`);
  }

  function createDetails(state, serviceId, values) {
    switch (serviceId) {
      case 'machines': {
        const subnet = subnetsInRegion(state, state.region).find(({ id }) => id === values.subnetId);
        if (!subnet) throw new Error('Choose a subnet in the active region. Create one in Private Networks if needed.');
        const plan = formChoice(values.plan, 'machine plan', PLANS);
        const image = formChoice(values.image, 'system image', IMAGES);
        return { status: 'Running', properties: machineProperties(plan, image, subnet) };
      }
      case 'objects':
        return { status: 'Available', properties: vaultProperties() };
      case 'networks':
        return { status: 'Available', properties: { cidr: privateCidr(values.cidr), subnets: [], starterNetwork: false } };
      case 'functions': {
        const identity = identitiesForFunctions(state).find(({ id }) => id === values.identityId);
        if (!identity) throw new Error('Choose an execution identity that trusts Functions.');
        const runtime = formChoice(values.runtime, 'runtime', RUNTIMES);
        const memory = formNumber(values.memory, 'Memory', 128, 8192, true);
        return { status: 'Active', properties: functionProperties(runtime, identity, memory) };
      }
      case 'signals': {
        const machine = resourcesOf(state, 'machines').find(candidate => candidate.id === values.machineId && candidate.region === state.region);
        if (!machine) throw new Error('Choose a machine in the active region.');
        const threshold = formNumber(values.threshold, 'CPU threshold', 0, 100);
        return { status: 'Waiting', properties: ruleProperties(machine, threshold) };
      }
      case 'identities': {
        const trustedService = formChoice(values.trustedService, 'trusted service', TRUSTED_SERVICES);
        const policy = formChoice(values.policy, 'permission preset', POLICIES);
        return { status: 'Available', properties: { trustedService, policy } };
      }
      case 'tables': {
        const keyAttribute = formText(values.keyAttribute, 'Key attribute', 80);
        const keyType = formChoice(values.keyType, 'key type', KEY_TYPES);
        const capacity = formChoice(values.capacity, 'capacity profile', CAPACITY);
        return { status: 'Active', properties: tableProperties(keyAttribute, keyType, capacity) };
      }
    }
    throw new Error('Choose a practice service.');
  }

  function create(state, serviceId, input) {
    const service = selectedService(serviceId);
    const values = withDefaults(fieldsFor(state, serviceId), input);
    const name = formText(values.name, `${service.resource} name`);
    const region = service.scope === 'directory' ? DIRECTORY : selectedRegion(service.scope === 'workspace' ? values.region : state.region).id;
    assertResourceName(state, service, region, name);
    const { status, properties } = createDetails(state, serviceId, values);
    const resource = addResource(state, serviceId, name, region, status, properties);
    const verb = serviceId === 'machines' ? 'Launched' : 'Created';
    record(state, resource, 'create', `${verb} ${service.resource} ${name}`);
    return resource;
  }

  function recordCredits(state, delta, kind, description, serviceId, resourceId) {
    const book = state.credits;
    const balance = book.balance + delta;
    if (balance < 0) {
      throw new Error(`This operation needs ${-delta} Bricks and ${book.balance} are available. Add practice credits to continue.`);
    }
    book.balance = balance;
    if (delta > 0) book.granted += delta;
    if (delta < 0) book.spent -= delta;
    book.ledger.unshift({ id: nextId(state, 'credit'), time: now(), kind, delta, balance, description, serviceId, resourceId });
    book.ledger = book.ledger.slice(0, 160);
  }

  function grantCredits(state, input) {
    const amount = formNumber(input, 'Credit grant', 1, 10000, true);
    recordCredits(state, amount, 'grant', 'Added practice credits');
    return state.credits;
  }

  function charge(state, resource, amount, description) {
    recordCredits(state, -amount, 'usage', description, resource.serviceId, resource.id);
  }

  function hourlyCosts(state) {
    const costs = Object.fromEntries(SERVICES.map(({ id }) => [id, 0]));
    for (const { serviceId, properties, status } of state.resources) {
      switch (serviceId) {
        case 'machines':
          costs.machines += RATES.machineDiskPerHour;
          if (status === 'Running') costs.machines += RATES.machineComputePerHour[properties.plan];
          break;
        case 'objects': {
          const bytes = properties.objects.reduce((total, object) => total + object.size, 0);
          costs.objects += Math.ceil(bytes / ONE_GIB) * RATES.vaultPerGibHour;
          break;
        }
        case 'signals':
          costs.signals += RATES.alertRulePerHour;
          break;
        case 'tables':
          if (properties.capacity === 'reserved') costs.tables += RATES.reservedTablePerHour;
          break;
      }
    }
    return costs;
  }

  function totalAmounts(costs) {
    return Object.values(costs).reduce((total, cost) => total + cost, 0);
  }

  function advanceUsage(state, input) {
    const hours = formNumber(input, 'Usage clock hours', 1, 168, true);
    const costs = hourlyCosts(state);
    const needed = totalAmounts(costs) * hours;
    if (needed > state.credits.balance) {
      throw new Error(`Advancing ${hours} hour${hours === 1 ? '' : 's'} needs ${needed} Bricks and ${state.credits.balance} are available.`);
    }
    for (const [serviceId, rate] of Object.entries(costs)) {
      if (rate > 0) recordCredits(state, -rate * hours, 'usage', `${selectedService(serviceId).name} for ${hours} simulated hour${hours === 1 ? '' : 's'}`, serviceId);
    }
    if (needed === 0) recordCredits(state, 0, 'clock', `Advanced ${hours} simulated hour${hours === 1 ? '' : 's'} with zero allocated usage`);
    state.credits.simulatedHours += hours;
    return state.credits;
  }

  function actionsFor(state, resource) {
    if (!resource) return [];
    const { serviceId, properties } = resource;
    const deleteAction = { id: 'delete', label: `Delete ${selectedService(serviceId).resource}`, danger: true };
    switch (serviceId) {
      case 'machines':
        return [resource.status === 'Running'
          ? { id: 'stop', label: 'Stop machine' }
          : { id: 'start', label: 'Start machine' }, deleteAction];
      case 'objects': {
        const result = [{
          id: 'upload-object', label: 'Upload object',
          description: 'Record the object key and size. A configured trigger invokes its destination in the same operation.',
          charge: RATES.objectWrite + (properties.trigger ? RATES.functionInvocation : 0),
          fields: [
            { name: 'key', label: 'Object key', type: 'text', required: true, placeholder: 'demo/report.txt' },
            { name: 'size', label: 'Size (bytes)', type: 'number', required: true, min: 0, max: MAX_OBJECT_BYTES, default: 1024 },
          ],
        }];
        if (properties.objects.length) result.push({
          id: 'delete-object', label: 'Delete object', danger: true,
          fields: [selectField('key', 'Object key',
            properties.objects.map(({ key }) => ({ value: key, label: key })), properties.objects[0].key)],
        });
        const destinations = resourcesOf(state, 'functions').filter(candidate => candidate.region === resource.region);
        const functionField = selectField('functionId', 'Destination function', [], undefined, 'Choose a function in the vault home region.');
        result.push({
          id: 'connect-function', label: 'Connect function',
          description: 'Route each object write in this vault to a function in the same region.',
          fields: [fillSelect(functionField, destinations)],
        });
        if (properties.trigger) result.push({ id: 'disconnect-function', label: 'Disconnect function' });
        return [...result, deleteAction];
      }
      case 'networks': {
        const zones = selectedRegion(resource.region).zones.map(zone => ({ value: zone, label: zone }));
        const result = [{
          id: 'add-subnet', label: 'Create subnet', description: 'The subnet must fit inside this network and stay within one zone.',
          fields: [
            nameField('Subnet name', 'application-subnet'),
            { name: 'cidr', label: 'Subnet IPv4 range', type: 'text', required: true, placeholder: '10.60.1.0/24' },
            selectField('zone', 'Zone', zones, zones[0].value),
          ],
        }];
        if (properties.subnets.length) result.push({
          id: 'delete-subnet', label: 'Delete subnet', danger: true,
          fields: [selectField('subnetId', 'Subnet',
            properties.subnets.map(({ id, name, cidr }) => ({ value: id, label: `${name} · ${cidr}` })), properties.subnets[0].id)],
        });
        return [...result, deleteAction];
      }
      case 'functions':
        return [
          { id: 'invoke', label: 'Test invocation', description: 'Run a single simulated test event.', charge: RATES.functionInvocation },
          deleteAction,
        ];
      case 'signals':
        return [
          { id: 'sample-metric', label: 'Evaluate sample metric', fields: [
            { name: 'value', label: 'Average CPU (%)', type: 'number', required: true, min: 0, max: 100, step: 'any', default: 90 },
          ] },
          deleteAction,
        ];
      case 'tables': {
        const keyField = {
          name: 'key', label: properties.keyAttribute, type: 'text', required: true,
          help: properties.keyType === 'Number' ? 'Use a whole number up to 15 digits.' : 'Enter the text value of the key.',
        };
        const result = [
          { id: 'put-item', label: 'Put record', charge: RATES.tableWrite, fields: [
            keyField, { name: 'value', label: 'Record value', type: 'text', required: true, placeholder: 'Workshop record' },
          ] },
          { id: 'get-item', label: 'Get record', charge: RATES.tableRead, fields: [keyField] },
        ];
        if (properties.items.length) result.push({
          id: 'delete-item', label: 'Delete record', danger: true, charge: RATES.tableDelete,
          fields: [selectField('key', properties.keyAttribute,
            properties.items.map(({ key }) => ({ value: key, label: key })), properties.items[0].key)],
        });
        return [...result, deleteAction];
      }
      case 'identities':
        return [
          { id: 'set-policy', label: 'Set permission preset', fields: [selectField('policy', 'Permission preset', POLICIES, properties.policy)] },
          deleteAction,
        ];
    }
    return [];
  }

  function createSubnet(state, network, values) {
    const name = formText(values.name, 'Subnet name');
    const range = cidrRange(values.cidr);
    const networkRange = cidrRange(network.properties.cidr);
    if (range.start < networkRange.start || range.end > networkRange.end) {
      throw new Error('The subnet range must fit within its private network.');
    }
    const duplicate = network.properties.subnets.some(subnet => {
      const existing = cidrRange(subnet.cidr);
      return range.start <= existing.end && range.end >= existing.start;
    });
    if (duplicate) throw new Error('The subnet range overlaps an existing subnet in this network.');
    if (!selectedRegion(network.region).zones.includes(values.zone)) throw new Error('Choose a zone inside this network’s region.');
    return addSubnet(state, network, name, range.notation, values.zone);
  }

  function removeSubnet(state, network, subnetId) {
    const subnet = network.properties.subnets.find(({ id }) => id === subnetId);
    if (!subnet) throw new Error('Choose an existing subnet.');
    if (resourcesOf(state, 'machines').some(machine => machine.properties.subnetId === subnetId)) {
      throw new Error('Delete the machines placed in this subnet before deleting it.');
    }
    network.properties.subnets = network.properties.subnets.filter(({ id }) => id !== subnetId);
    return subnet;
  }

  function objectKey(raw) {
    const key = String(raw ?? '');
    if (!key.trim() || new TextEncoder().encode(key).length > 1024 || /[\u0000-\u001f\u007f]/.test(key)) {
      throw new Error('Enter a visible object key up to 1,024 UTF-8 bytes.');
    }
    return key;
  }

  function tableKey(resource, raw) {
    const key = formText(raw, resource.properties.keyAttribute, 2048);
    if (resource.properties.keyType === 'Number') {
      if (!/^-?\d{1,15}$/.test(key)) throw new Error('Use a whole number up to 15 digits for this key.');
      return String(Number(key));
    }
    if (new TextEncoder().encode(key).length > 2048) throw new Error('The key must fit within 2,048 UTF-8 bytes.');
    return key;
  }

  function markRuleWaiting(state, machineId) {
    for (const rule of resourcesOf(state, 'signals').filter(candidate => candidate.properties.machineId === machineId)) {
      rule.status = 'Waiting';
      rule.properties.lastValue = null;
    }
  }

  function deleteResource(state, resource) {
    const { serviceId, id, name, properties } = resource;
    if (serviceId === 'objects' && properties.objects.length) throw new Error('Delete the objects before deleting this vault.');
    if (serviceId === 'networks' && properties.subnets.length) throw new Error('Delete the subnets before deleting this network.');
    if (serviceId === 'identities' && resourcesOf(state, 'functions').some(candidate => candidate.properties.identityId === id)) {
      throw new Error('Delete the functions using this identity before deleting it.');
    }
    if (serviceId === 'functions' && resourcesOf(state, 'objects').some(candidate => candidate.properties.trigger?.functionId === id)) {
      throw new Error('Disconnect the vault triggers that use this function before deleting it.');
    }
    if (serviceId === 'machines') markRuleWaiting(state, id);
    state.resources = state.resources.filter(candidate => candidate.id !== id);
    return `Deleted ${selectedService(serviceId).resource} ${name}`;
  }

  function updateMachineState(state, resource, actionId) {
    resource.status = actionId === 'start' ? 'Running' : 'Stopped';
    if (actionId === 'stop') markRuleWaiting(state, resource.id);
    return `${actionId === 'start' ? 'Started' : 'Stopped'} machine ${resource.name}`;
  }

  function invokeFunction(state, resource, source) {
    const { properties, name } = resource;
    const identity = existingResource(state, properties.identityId);
    charge(state, resource, RATES.functionInvocation, `Invoked ${name}`);
    properties.invocations += 1;
    const logsEnabled = identity.properties.policy === 'write-logs';
    if (logsEnabled) {
      properties.logs.unshift({ time: now(), message: `Invocation ${properties.invocations} from ${source} completed with status 200` });
      properties.logs = properties.logs.slice(0, 20);
    }
    const logMessage = logsEnabled ? 'Log stored' : 'The execution identity needs runtime log permissions';
    return `Invoked ${name} from ${source} · status 200 · ${logMessage}`;
  }

  function connectFunction(state, vault, functionId) {
    const destination = resourceById(state, functionId);
    if (!destination || destination.serviceId !== 'functions' || destination.region !== vault.region) {
      throw new Error('Choose a function in the vault home region.');
    }
    vault.properties.trigger = {
      event: 'object.written', functionId: destination.id, functionReference: destination.reference,
    };
    return `Connected object writes in ${vault.name} to ${destination.name}`;
  }

  function uploadObject(state, resource, values) {
    const key = objectKey(values.key);
    const size = formNumber(values.size, 'Object size', 0, MAX_OBJECT_BYTES, true);
    const { properties, name } = resource;
    charge(state, resource, RATES.objectWrite, `Uploaded ${key} to ${name}`);
    properties.objects = properties.objects.filter(object => object.key !== key);
    properties.objects.push({ key, size, lastModified: now() });
    const destination = properties.trigger && resourceById(state, properties.trigger.functionId);
    if (destination) {
      const message = invokeFunction(state, destination, `${name}/${key}`);
      record(state, destination, 'event-invoke', message);
    }
    return `Uploaded ${key} to ${name}${destination ? ` · invoked ${destination.name}` : ''}`;
  }

  function applyAction(state, resource, actionId, values) {
    const { properties, name } = resource;
    switch (actionId) {
      case 'delete': return deleteResource(state, resource);
      case 'start':
      case 'stop': return updateMachineState(state, resource, actionId);
      case 'upload-object': return uploadObject(state, resource, values);
      case 'delete-object': {
        const key = objectKey(values.key);
        if (!properties.objects.some(object => object.key === key)) throw new Error('Choose an existing object.');
        properties.objects = properties.objects.filter(object => object.key !== key);
        return `Deleted ${key} from ${name}`;
      }
      case 'add-subnet': return `Created subnet ${createSubnet(state, resource, values).name} in ${name}`;
      case 'delete-subnet': return `Deleted subnet ${removeSubnet(state, resource, values.subnetId).name} from ${name}`;
      case 'connect-function': return connectFunction(state, resource, values.functionId);
      case 'disconnect-function':
        properties.trigger = null;
        return `Disconnected the function from ${name}`;
      case 'invoke': return invokeFunction(state, resource, 'test event');
      case 'set-policy':
        properties.policy = formChoice(values.policy, 'permission preset', POLICIES);
        return `Updated permissions for ${name}`;
      case 'sample-metric': {
        const value = formNumber(values.value, 'Average CPU', 0, 100);
        if (resourceById(state, properties.machineId)?.status !== 'Running') {
          throw new Error('Start the monitored machine to provide a CPU sample.');
        }
        resource.status = value > properties.threshold ? 'Triggered' : 'Within range';
        properties.lastValue = value;
        return `Evaluated ${name} at ${value}% CPU · ${resource.status}`;
      }
      case 'put-item': {
        const key = tableKey(resource, values.key);
        const value = formText(values.value, 'Record value', 2048);
        charge(state, resource, RATES.tableWrite, `Wrote record ${key} in ${name}`);
        properties.items = properties.items.filter(item => item.key !== key);
        properties.items.push({ key, value, updatedAt: now() });
        return `Stored record ${key} in ${name}`;
      }
      case 'get-item': {
        const key = tableKey(resource, values.key);
        charge(state, resource, RATES.tableRead, `Read key ${key} in ${name}`);
        const item = properties.items.find(candidate => candidate.key === key);
        return item ? `Found ${key} · ${item.value}` : `No record found for ${key} in ${name}`;
      }
      case 'delete-item': {
        const key = tableKey(resource, values.key);
        if (!properties.items.some(item => item.key === key)) throw new Error('Choose an existing record.');
        charge(state, resource, RATES.tableDelete, `Deleted record ${key} from ${name}`);
        properties.items = properties.items.filter(item => item.key !== key);
        return `Deleted record ${key} from ${name}`;
      }
    }
    throw new Error('This action is unavailable for the current resource.');
  }

  function act(state, resourceId, actionId, input) {
    const resource = existingResource(state, resourceId);
    const action = actionsFor(state, resource).find(candidate => candidate.id === actionId);
    if (!action) throw new Error('This action is unavailable for the current resource.');
    const balanceBefore = state.credits.balance;
    if (action.charge > balanceBefore) {
      throw new Error(`This operation needs ${action.charge} Bricks and ${balanceBefore} are available. Add practice credits to continue.`);
    }
    const message = applyAction(state, resource, actionId, withDefaults(action.fields ?? [], input));
    record(state, resource, actionId, message);
    return { message, resource: actionId === 'delete' ? null : resource, charged: balanceBefore - state.credits.balance };
  }

  // Compatibility boundary for one-time import and existing deep links.
  const LEGACY_SERVICES = new Map([
    ['ec2', 'machines'], ['s3', 'objects'], ['vpc', 'networks'], ['lambda', 'functions'],
    ['cloudwatch', 'signals'], ['iam', 'identities'], ['dynamodb', 'tables'],
  ]);
  const LEGACY_REGIONS = new Map([
    ['us-east-1', 'cedar-reach'], ['us-east-2', 'ember-basin'], ['us-west-2', 'mist-harbor'],
    ['eu-west-1', 'opal-ridge'], ['eu-central-1', 'saffron-coast'], ['ap-south-1', 'lumen-delta'],
    ['ap-southeast-1', 'silver-steppe'], ['ap-northeast-1', 'aurora-fjord'], ['global', DIRECTORY],
  ]);
  const LEGACY_NAMES = new Map([
    ['default-vpc', 'starter-network'], ['default-subnet', 'starter-subnet'],
    ['practice-app-vpc', 'workshop-network'], ['app-subnet-a', 'workshop-front'], ['app-subnet-b', 'workshop-back'],
    ['practice-web', 'workshop-web'], ['batch-worker', 'workshop-batch'], ['mumbai-demo', 'delta-example'],
    ['practice-assets-123456789012', 'workshop-assets'], ['practice-archive-123456789012', 'workshop-archive'],
    ['practice-lambda-execution', 'events-runtime'], ['practice-ec2-reader', 'assets-reader'],
    ['practice-event-handler', 'workshop-events'], ['practice-sessions', 'workshop-sessions'],
    ['practice-web-high-cpu', 'workshop-web-cpu'],
  ]);

  function canonicalServiceId(value) {
    return LEGACY_SERVICES.get(value) || value;
  }

  function canonicalRegionId(value) {
    return LEGACY_REGIONS.get(value) || value;
  }

  function legacyName(value) {
    return LEGACY_NAMES.get(value) || value;
  }

  function legacyZone(value, oldRegion) {
    const region = selectedRegion(canonicalRegionId(oldRegion));
    const suffixes = oldRegion === 'ap-northeast-1' ? 'acd' : 'abcdef';
    const index = suffixes.indexOf(String(value).slice(-1));
    return region.zones[index] || region.zones[0];
  }

  function migrateState(previous) {
    if (!previous || previous.version !== 1 || !LEGACY_REGIONS.has(previous.region)
        || !Array.isArray(previous.resources) || !Array.isArray(previous.events)
        || !previous.resources.every(resource => resource && LEGACY_SERVICES.has(resource.serviceId)
          && LEGACY_REGIONS.has(resource.region) && typeof resource.id === 'string' && typeof resource.name === 'string'
          && resource.properties && typeof resource.properties === 'object')) return null;
    const state = emptyData();
    state.region = canonicalRegionId(previous.region);
    const resourceIds = new Map(previous.resources.map(resource => [
      resource.id, nextId(state, PREFIX[canonicalServiceId(resource.serviceId)]),
    ]));
    const subnetIds = new Map();
    for (const network of previous.resources.filter(resource => resource.serviceId === 'vpc')) {
      for (const subnet of network.properties.subnets || []) subnetIds.set(subnet.id, nextId(state, 'subnet'));
    }
    state.aliases = [...resourceIds];
    const aliasesForHistory = new Map(resourceIds);
    const referenceFor = oldResource => {
      return resourceReference(canonicalServiceId(oldResource.serviceId), canonicalRegionId(oldResource.region), resourceIds.get(oldResource.id));
    };
    const oldResources = new Map(previous.resources.map(resource => [resource.id, resource]));
    for (const previousResource of previous.resources) {
      const old = previousResource.properties;
      const id = resourceIds.get(previousResource.id);
      const serviceId = canonicalServiceId(previousResource.serviceId);
      const region = canonicalRegionId(previousResource.region);
      let status = previousResource.status;
      let properties;
      switch (serviceId) {
        case 'machines': {
          const plans = { 't3.micro': 'sprout', 't3.small': 'grove', 't3.medium': 'canopy' };
          properties = {
            plan: plans[old.instanceType] || 'sprout', image: old.image === 'Amazon Linux 2023' ? IMAGES[0].value : old.image,
            subnetId: subnetIds.get(old.subnetId), zone: legacyZone(old.availabilityZone, previousResource.region),
            bootDiskGiB: old.rootVolumeGiB || 8,
          };
          break;
        }
        case 'objects': {
          const destination = oldResources.get(old.notification?.functionId);
          const trigger = destination?.serviceId === 'lambda' && destination.region === previousResource.region
            ? { event: 'object.written', functionId: resourceIds.get(destination.id), functionReference: referenceFor(destination) } : null;
          properties = { ...vaultProperties(), trigger, objects: Array.isArray(old.objects) ? old.objects : [] };
          break;
        }
        case 'networks':
          properties = {
            cidr: old.cidr, starterNetwork: old.defaultVpc === 'Yes',
            subnets: (old.subnets || []).map(subnet => ({
              id: subnetIds.get(subnet.id), name: legacyName(subnet.name), cidr: subnet.cidr,
              zone: legacyZone(subnet.availabilityZone, previousResource.region),
            })),
          };
          break;
        case 'functions':
          properties = {
            runtime: old.runtime === 'python3.13' ? RUNTIMES[1].value : RUNTIMES[0].value,
            identityId: resourceIds.get(old.roleId), memory: old.memory, invocations: old.invocations || 0,
            logs: Array.isArray(old.logs)
              ? old.logs.map(log => ({ time: log.time, message: translateHistory(log.message) })) : [],
          };
          break;
        case 'signals': {
          status = { 'Insufficient data': 'Waiting', OK: 'Within range', Alarm: 'Triggered' }[status] || 'Waiting';
          properties = {
            ...ruleProperties({ id: resourceIds.get(old.instanceId) }, old.threshold),
            lastValue: old.lastValue,
          };
          break;
        }
        case 'identities': {
          const policies = { AWSLambdaBasicExecutionRole: 'write-logs', AmazonS3ReadOnlyAccess: 'read-objects' };
          properties = {
            trustedService: old.trustedService === 'ec2.amazonaws.com' ? 'machines' : 'functions',
            policy: policies[old.policy] || 'none',
          };
          break;
        }
        case 'tables':
          properties = {
            ...tableProperties(old.partitionKey, old.keyType, old.billingMode === 'Provisioned' ? 'reserved' : 'elastic'),
            items: Array.isArray(old.items) ? old.items : [],
          };
          break;
      }
      state.resources.push({
        id, serviceId, name: legacyName(previousResource.name), region, status, createdAt: previousResource.createdAt,
        reference: resourceReference(serviceId, region, id), properties,
      });
    }

    const translateAction = new Map([['connect-lambda', 'connect-function'], ['disconnect-lambda', 'disconnect-function']]);
    for (const event of previous.events.slice(0, 100)) {
      if (!event || !LEGACY_SERVICES.has(event.serviceId)) continue;
      const serviceId = canonicalServiceId(event.serviceId);
      if (!aliasesForHistory.has(event.resourceId)) aliasesForHistory.set(event.resourceId, nextId(state, PREFIX[serviceId]));
      state.events.push({
        id: nextId(state, 'event'), serviceId, time: event.time, region: canonicalRegionId(event.region),
        action: translateAction.get(event.action) || event.action,
        resourceName: legacyName(event.resourceName), resourceId: aliasesForHistory.get(event.resourceId),
        message: translateHistory(event.message),
      });
    }
    if (Array.isArray(previous.favorites)) state.favorites = migratePreferences(previous.favorites);
    if (Array.isArray(previous.recent)) state.recent = migratePreferences(previous.recent);
    return state;
  }

  function translateHistory(value) {
    const replacements = [
      ...[...LEGACY_NAMES].sort(([a], [b]) => b.length - a.length),
      ['CloudWatch Logs', 'runtime log'], ['Availability Zone', 'zone'], ['S3 triggers', 'vault triggers'],
      ['Lambda trigger', 'function trigger'], ['VPC', 'network'], ['EC2', 'machine'],
      ['statusCode', 'status'], ['instance', 'machine'], ['bucket', 'vault'], ['alarm', 'alert rule'],
    ];
    return replacements.reduce((message, [from, to]) => message.replaceAll(from, to), String(value ?? 'Imported activity'));
  }

  function migratePreferences(values) {
    return [...new Set(values.map(canonicalServiceId).filter(id => SERVICE_BY_ID.has(id)))];
  }

  function storageOrMemory() {
    try {
      return root.localStorage;
    } catch {
      return null;
    }
  }

  function parse(payload) {
    try {
      return JSON.parse(payload);
    } catch {
      return null;
    }
  }

  function validSavedResource(resource) {
    if (!resource || !SERVICE_BY_ID.has(resource.serviceId) || typeof resource.id !== 'string'
        || typeof resource.name !== 'string' || typeof resource.reference !== 'string' || !resource.properties
        || (resource.region !== DIRECTORY && !REGIONS_BY_ID.has(resource.region))) return false;
    const collection = { objects: 'objects', networks: 'subnets', functions: 'logs', tables: 'items' }[resource.serviceId];
    if (collection && !Array.isArray(resource.properties[collection])) return false;
    return resource.serviceId !== 'machines' || Object.hasOwn(RATES.machineComputePerHour, resource.properties.plan);
  }

  function validState(state) {
    if (!state || state.version !== VERSION || !REGIONS_BY_ID.has(state.region) || !Number.isSafeInteger(state.sequence)
        || !Array.isArray(state.resources) || !state.resources.every(validSavedResource)
        || !Array.isArray(state.events) || !state.events.every(event => event && typeof event.message === 'string')
        || !Array.isArray(state.aliases)
        || !state.aliases.every(alias => Array.isArray(alias) && alias.length === 2 && alias.every(id => typeof id === 'string'))
        || !Array.isArray(state.favorites) || !Array.isArray(state.recent)) return false;
    const { credits } = state;
    if (!credits || !Array.isArray(credits.ledger)
        || !credits.ledger.every(entry => entry && Number.isSafeInteger(entry.delta) && Number.isSafeInteger(entry.balance))) return false;
    return [credits.balance, credits.granted, credits.spent, credits.simulatedHours]
      .every(number => Number.isSafeInteger(number) && number >= 0) && credits.balance === credits.granted - credits.spent;
  }

  function visibleResources(state, serviceId, region) {
    return state.resources.filter(resource => {
      if (serviceId && resource.serviceId !== serviceId) return false;
      return region === 'all' || resource.region === region || selectedService(resource.serviceId).scope !== 'regional';
    });
  }

  function summary(state) {
    const visible = visibleResources(state, undefined, state.region);
    const byService = Object.fromEntries(SERVICES.map(({ id }) => [id, 0]));
    for (const resource of visible) byService[resource.serviceId] += 1;
    const estimateBreakdown = hourlyCosts(state);
    return {
      total: visible.length,
      regional: visible.filter(resource => resource.region === state.region).length,
      directory: byService.identities,
      vaults: byService.objects,
      runningMachines: visible.filter(resource => resource.serviceId === 'machines' && resource.status === 'Running').length,
      alertRules: byService.signals,
      hourlyEstimate: totalAmounts(estimateBreakdown),
      estimateBreakdown,
      byService,
    };
  }

  function validateCatalogId(id) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('Choose a catalog service.');
  }

  function createStore(storage = storageOrMemory()) {
    let state = initialData();
    let lastPayload = Symbol('unread');

    function load() {
      if (!storage) return false;
      try {
        const payload = storage.getItem(STORAGE_KEY);
        if (payload === lastPayload) return validState(state);
        lastPayload = payload;
        const saved = parse(payload);
        if (!validState(saved)) return false;
        state = saved;
        return true;
      } catch {
        storage = null;
        return false;
      }
    }

    function persist() {
      if (!storage) return;
      try {
        const payload = JSON.stringify(state);
        storage.setItem(STORAGE_KEY, payload);
        lastPayload = payload;
      } catch {
        storage = null;
      }
    }

    function inspect(read) {
      load();
      return copy(read(state));
    }

    function mutate(change) {
      load();
      const next = copy(state);
      const result = change(next);
      state = next;
      persist();
      return copy(result);
    }

    if (!load()) {
      // The previous snapshot stays at its original key for rollback.
      if (storage && lastPayload == null) {
        try {
          const migrated = migrateState(parse(storage.getItem(LEGACY_STORAGE_KEY)));
          if (validState(migrated)) state = migrated;
        } catch {
          // A malformed prior snapshot leaves the new workspace at its seed.
        }
      }
      persist();
    }

    return {
      getRegion: () => inspect(data => data.region),
      setRegion: region => mutate(data => { data.region = selectedRegion(region).id; return data.region; }),
      list: (serviceId, region) => inspect(data => visibleResources(data, serviceId, region ?? data.region)),
      get: id => inspect(data => resourceById(data, id) ?? null),
      fields: serviceId => inspect(data => fieldsFor(data, serviceId)),
      actions: id => inspect(data => actionsFor(data, resourceById(data, id))),
      create: (serviceId, input = {}) => mutate(data => create(data, serviceId, input)),
      act: (id, actionId, input = {}) => mutate(data => act(data, id, actionId, input)),
      activity: () => inspect(data => data.events),
      summary: () => inspect(summary),
      credits: () => inspect(data => data.credits),
      grantCredits: amount => mutate(data => grantCredits(data, amount)),
      advanceUsage: hours => mutate(data => advanceUsage(data, hours)),
      favorites: () => inspect(data => data.favorites),
      toggleFavorite: serviceId => mutate(data => {
        validateCatalogId(serviceId);
        const index = data.favorites.indexOf(serviceId);
        if (index < 0) data.favorites.push(serviceId);
        else data.favorites.splice(index, 1);
        return data.favorites;
      }),
      recentServices: () => inspect(data => data.recent),
      visit: serviceId => mutate(data => {
        validateCatalogId(serviceId);
        data.recent = [serviceId, ...data.recent.filter(id => id !== serviceId)].slice(0, 6);
        return data.recent;
      }),
      reset: () => {
        state = initialData();
        persist();
        return state.region;
      },
    };
  }

  const KilnCloud = { WORKSPACE_ID, DEFAULT_REGION, REGIONS, SERVICES, RATES, createStore, canonicalServiceId, canonicalRegionId };
  if (typeof module === 'object' && module.exports) module.exports = KilnCloud;
  else root.KilnCloud = KilnCloud;
})(typeof window === 'object' ? window : globalThis);
