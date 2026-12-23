/* global document, window */
(function () {
  'use strict';
  const providers = {
    openai: { label: 'OpenAI', base: 'https://api.openai.com',
      terms: 'OpenAI API data is excluded from training by default. Abuse monitoring logs usually last up to 30 days. Product features and account controls can change retention.',
      termsUrl: 'https://developers.openai.com/api/docs/guides/your-data' },
    anthropic: { label: 'Anthropic', base: 'https://api.anthropic.com',
      terms: 'Anthropic excludes commercial API data from training by default. Its standard API policy deletes inputs and outputs within 30 days, with service, contract, safety, and legal exceptions.',
      termsUrl: 'https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data',
      trainingUrl: 'https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training' },
    gemini: { label: 'Google Gemini', base: 'https://generativelanguage.googleapis.com',
      terms: 'Google’s paid-services terms exclude prompts and responses from product improvement and permit limited safety and legal logging. Other tiers may use content for improvement. Check the terms for your account and tier.',
      termsUrl: 'https://aistudio.google.com/docs/terms' },
    openai_compatible: { label: 'OpenAI-compatible server' },
    openai_decisions: { label: 'OpenAI Decisions', base: 'https://api.openai.com',
      terms: 'OpenAI’s Decisions API data controls depend on your account and retention eligibility.',
      termsUrl: 'https://developers.openai.com/api/docs/guides/your-data' },
    typesafe_jev: { label: 'TypeSafe Jev', base: 'https://api.typesafe.ai',
      terms: 'Review TypeSafe’s retention options and training terms for your account.',
      termsUrl: 'https://typesafe.ai/legal/terms', trainingUrl: 'https://help.typesafe.ai/articles/5974925716' },
    openrouter_decisions: { label: 'OpenRouter Decisions', base: 'https://openrouter.ai',
      terms: 'OpenRouter forwards each screening request to an upstream provider. Review that provider’s data handling terms and your OpenRouter settings.',
      termsUrl: 'https://openrouter.ai/terms', trainingUrl: 'https://openrouter.ai/privacy' },
    local_decisions: { label: 'Local decision server' },
  };
  const kinds = {
    generator: ['openai_compatible', 'openai', 'anthropic', 'gemini'],
    screener: ['local_decisions', 'openai_decisions', 'typesafe_jev', 'openrouter_decisions'],
  };
  const roleLabel = { generator: 'Generator', screener: 'Screener' };
  const taskLabels = {
    mapping: 'Mapping suggestions',
    discovery: 'Discovery intake',
    verification: 'Verification help',
    qa: 'Document Q&A',
  };
  const optInLabels = {
    mappingEnums: 'Mapping enum values',
    fieldDescriptions: 'Mapping field descriptions',
    commercialFields: 'Commercial fields',
    acceptedQuotes: 'Accepted quotes',
    sourcePassages: 'Selected source passages',
  };
  const contradictionScreenEnabled = () => Boolean(document.querySelector('meta[name="workbench-ai-contradiction-screen"]'));
  const baseFeatures = [
    { key: 'mapping', label: 'Mapping support', classes: ['D1', 'D2'], options: {
      mappingEnums: 'Mapping enum values', fieldDescriptions: 'Mapping field descriptions',
    } },
    { key: 'discovery', label: 'Discovery', classes: ['D2', 'D3'], options: {} },
    { key: 'verification', label: 'Verification', classes: ['D1', 'D2', 'D3'], options: {
      commercialFields: 'Commercial fields for verification', acceptedQuotes: 'Accepted quotes for verification',
    } },
    { key: 'qa', label: 'Document Q&A', classes: ['D2', 'D3'], options: {
      commercialFields: 'Private question text and commercial fields for Q&A', acceptedQuotes: 'Accepted quotes for Q&A', sourcePassages: 'Selected source passages for Q&A',
    } },
  ];
  const contradictionFeature = { key: 'contradiction_screening', label: 'Contradiction pair screening', classes: ['D2', 'D3'], options: {} };
  const linkRankingFeature = { key: 'link_ranking', label: 'Link ranking (decision model)', classes: ['D2'], options: {} };
  const linkRankerConsentEnabled = () => Boolean(typeof document !== 'undefined'
    && document.querySelector?.('meta[name="workbench-ai-link-ranker"][content="on"]'));
  const activeFeatures = () => [
    ...baseFeatures,
    ...(contradictionScreenEnabled() ? [contradictionFeature] : []),
    ...(linkRankerConsentEnabled() ? [linkRankingFeature] : []),
  ];
  const localReleaseTriageFeature = {
    key: 'external_sensitivity_triage',
    label: 'External sensitivity triage (local only)',
    classes: ['D2', 'D3'],
    options: {},
  };
  function localReleaseTriageMetaEnabled() {
    return document.querySelector('meta[name="workbench-local-release-triage"]')?.content === 'on';
  }
  const remediationMessages = {
    ai_evidence_visibility_required: 'Review and restore the attribution’s visibility in the draft, then freeze a new baseline.',
    ai_evidence_notes_required: 'Review and update the AI evidence notes in the draft, then freeze a new baseline.',
    ai_evidence_unavailable: 'This evidence layout or its consent record needs review before a baseline can be used.',
  };
  const get = (root, id) => root.querySelector('#' + id);
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function label(text, input) {
    const node = element('label', text);
    if (input.type === 'checkbox') node.prepend(input);
    else node.append(input);
    return node;
  }
  function input(type, name, options = {}) {
    return Object.assign(element('input'), { type, name, ...options });
  }
  function select(name, choices, placeholder) {
    const control = Object.assign(element('select'), { name });
    if (placeholder) control.append(Object.assign(element('option', placeholder), { value: '' }));
    for (const [value, text] of choices) control.append(Object.assign(element('option', text), { value }));
    return control;
  }
  function button(text, onClick) {
    const control = Object.assign(element('button', text), { type: 'button' });
    control.addEventListener('click', onClick);
    return control;
  }
  function providerLink(text, href) {
    return Object.assign(element('a', text), { href, target: '_blank', rel: 'noopener noreferrer' });
  }
  function appendPublishedTerms(group, kind) {
    const policy = providers[kind];
    group.append(element('p', policy.terms), providerLink('Published API terms', policy.termsUrl));
    if (policy.trainingUrl) group.append(' ', providerLink('Training policy', policy.trainingUrl));
  }
  function localForwardingText(baseUrl) {
    const address = new URL(baseUrl);
    return 'Approved requests go to ' + address.hostname + ':' + (address.port || (address.protocol === 'https:' ? '443' : '80'))
      + ' on this computer. Blueprint cannot observe forwarding by this server.';
  }
  function manifestRecipientTerms(details) {
    const group = element('section');
    const heading = roleLabel[details.role] + ' data handling';
    group.setAttribute('aria-label', heading);
    group.append(element('h4', heading));
    if (details.destinationClass === 'local') {
      group.append(element('p', localForwardingText(details.baseUrl)));
    } else if (details.destinationClass === 'custom_remote') {
      const list = element('dl');
      list.append(element('dt', 'Retention terms'), element('dd', details.terms.retention),
        element('dt', 'Training terms'), element('dd', details.terms.training));
      group.append(element('p', 'Blueprint cannot observe what the endpoint does with data.'), list);
    } else {
      appendPublishedTerms(group, details.kind);
    }
    return group;
  }
  function destinationText(details) {
    return providers[details.kind].label + ' · ' + details.canonicalBaseUrl + ' · ' + details.requestedModel
      + (details.versionLabel ? ' · expected version ' + details.versionLabel : '');
  }
  function roleConfig(root, role, current) {
    const group = element('fieldset');
    const name = roleLabel[role];
    const kind = select(role + 'Kind', kinds[role].map(value => [value, providers[value].label]), 'Choose a provider');
    kind.required = true;
    kind.value = current?.kind ?? '';
    const base = input('url', role + 'Base', { required: true, value: current?.canonicalBaseUrl ?? '', maxLength: 2048, spellcheck: false });
    const model = input('text', role + 'Model', { required: true, value: current?.requestedModel ?? '', maxLength: 2048, spellcheck: false });
    const version = input('text', role + 'Version', { value: current?.versionLabel ?? '', maxLength: 2048, spellcheck: false });
    const policy = element('p');
    function setBase() {
      const provider = providers[kind.value];
      const fixed = provider?.base;
      base.readOnly = !!fixed;
      if (fixed) base.value = fixed;
      if (role === 'screener') {
        policy.textContent = 'Screening quality not evaluated.';
        if (provider?.termsUrl) policy.append(' ' + provider.terms + ' ', providerLink('Published API terms', provider.termsUrl));
      }
    }
    kind.addEventListener('change', () => { base.value = ''; setBase(); });
    setBase();
    group.append(element('legend', name + ' destination'), label(name + ' provider', kind),
      label(name + ' base URL', base), label(name + ' model', model), label(name + ' expected version (optional)', version));
    if (role === 'screener') group.append(policy);
    get(root, 'ai-' + role + '-config').replaceChildren(group);
  }
  function toggleScreener(root, show) {
    const config = get(root, 'ai-screener-config');
    config.hidden = !show;
    config.querySelector('fieldset').disabled = !show;
  }
  function keyControls(root, state) {
    const controls = get(root, 'ai-keys');
    controls.replaceChildren();
    for (const role of Object.keys(roleLabel)) {
      const details = state.settings[role];
      if (!details) continue;
      const form = element('form');
      form.autocomplete = 'off';
      if (form.dataset) form.dataset.role = role;
      const heading = element('h3', roleLabel[role] + ' key');
      const destination = element('p', destinationText(details));
      destination.id = 'ai-' + role + '-destination';
      const status = element('p', details.keyPresent ? 'Key present' : 'Key absent');
      status.id = 'ai-' + role + '-key-status';
      const key = input('password', 'key', { autocomplete: 'off', required: true, minLength: 12, maxLength: 4096 });
      const set = Object.assign(element('button', 'Set ' + role + ' key'), { type: 'submit' });
      const clear = button('Clear ' + role + ' key', () => { key.value = ''; void state.changeKey(role, 'clear'); });
      clear.disabled = !details.keyPresent;
      form.addEventListener('submit', event => {
        event.preventDefault();
        const value = key.value;
        key.value = '';
        void state.changeKey(role, 'set', value);
      });
      form.append(heading, destination, status, label(roleLabel[role] + ' API key', key), set, clear);
      controls.append(form);
    }
  }
  const bytesPerMB = 1024 * 1024;
  const formatSize = bytes => bytes < 10000 ? bytes + (bytes === 1 ? ' byte' : ' bytes')
    : Number((bytes / bytesPerMB).toFixed(bytes >= bytesPerMB ? 1 : 2)).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' MB';
  const explainDataClass = code => ({
    D1: 'D1 (catalog structure)',
    D2: 'D2 (notes and requirements)',
    D3: 'D3 (staged files and quotes)',
  }[code] ?? code);
  function renderAiSettings(root, state) {
    const settings = state.settings;
    const form = get(root, 'ai-settings-form');
    form.elements.enabled.checked = settings.enabled;
    form.elements.withScreener.checked = !!settings.screener;
    for (const role of Object.keys(roleLabel)) roleConfig(root, role, settings[role]);
    toggleScreener(root, !!settings.screener);
    for (const cap of ['requests', 'estimatedTokens']) form.elements[cap].value = settings.caps[cap];
    form.elements.bodyBytes.value = Number((settings.caps.bodyBytes / bytesPerMB).toFixed(7));
    const summary = get(root, 'ai-budget-summary');
    if (summary) summary.textContent = 'Launch allowance · ' + settings.caps.requests.toLocaleString('en-US')
      + ' requests · ' + formatSize(settings.caps.bodyBytes) + ' · ' + settings.caps.estimatedTokens.toLocaleString('en-US') + ' estimated tokens';
    const setup = get(root, 'ai-setup-settings');
    if (setup) {
      setup.disabled = false;
      get(root, 'ai-setup-tests').disabled = !settings.enabled || !settings.generator;
      const hint = get(root, 'ai-setup-state');
      hint.textContent = settings.enabled
        ? 'Settings applied for this launch. Open an engagement to review task consent. Nothing is sent just by opening these steps.'
        : 'Start with settings. Connection tests and consent become available after enabling a generator. No test runs automatically.';
      get(root, 'ai-policy').textContent = (linkRankerConsentEnabled()
        ? 'The BLUEPRINT_AI_LINK_RANKER launch option is on. '
        : 'AI link ranking is off for this launch (BLUEPRINT_AI_LINK_RANKER). ')
        + 'Restricted features also require an approved model. A restart cannot grant approval. Ask your training lead about eligibility.';
    }
    const notice = get(root, 'ai-settings-notice');
    notice.textContent = settings.notice ?? '';
    notice.hidden = !settings.notice;
    get(root, 'ai-save-preferences').disabled = !settings.generator;
    get(root, 'ai-enabled-controls').hidden = !settings.enabled;
    get(root, 'workbench-ai-banner').textContent = 'Running locally on this computer. '
      + (settings.enabled ? 'AI is enabled. Review and approve what the host sends.' : 'AI is off.');
    keyControls(root, state);
  }
  function recipient(root, role, details) {
    const group = element('fieldset');
    group.dataset.role = role;
    group.append(element('legend', roleLabel[role] + ' recipient'), element('p', destinationText(details)));
    if (details.destinationClass === 'local') {
      group.append(element('p', localForwardingText(details.canonicalBaseUrl)),
        label('Confirm this local endpoint does not forward requests', input('checkbox', 'nonForwardingConfirmed')));
    } else if (details.destinationClass === 'custom_remote') {
      group.append(element('p', 'Enter the endpoint operator’s terms. Blueprint cannot observe what the endpoint does with data.'),
        label('Endpoint operator', input('text', 'operator', { maxLength: 2048 })),
        label('Retention terms', input('text', 'retention', { maxLength: 2048 })),
        label('Training terms', input('text', 'training', { maxLength: 2048 })));
    } else {
      appendPublishedTerms(group, details.kind);
    }
    const options = [['not yet determined', 'Not yet determined'], ['no restriction', 'No restriction'], ['restricted', 'Restricted']];
    for (const [kind, text] of [['processing', 'Processing restriction'], ['provider', 'Provider restriction'], ['onwardTransfer', 'Onward transfer restriction']]) {
      group.append(label(text, select(kind, options)));
    }
    root.append(group);
  }
  function renderConsent(root, state) {
    const panel = get(root, 'ai-consent');
    panel.hidden = !state.settings?.enabled || !state.session;
    const jump = get(root, 'ai-setup-consent');
    if (jump) jump.disabled = panel.hidden || state.session?.aiIdentifiersEligible === false;
    if (panel.hidden || !state.reset) return;
    const form = get(root, 'ai-consent-form');
    form.reset();
    form.hidden = state.session.aiIdentifiersEligible === false;
    const settings = state.settings;
    const controls = get(root, 'ai-consent-features');
    controls.replaceChildren();
    const classLegend = element('p', 'Data classes: D1 = system, object & field structure; D2 = notes, requirements & non-secret text; D3 = staged discovery files; D4 = secrets or credentials (prohibited).');
    classLegend.className = 'bp-hint';
    controls.append(classLegend);
    const consentFeatures = localReleaseTriageMetaEnabled() && settings?.localReleaseTriageAvailable === true
      ? [...activeFeatures(), localReleaseTriageFeature]
      : activeFeatures();
    for (const feature of consentFeatures) {
      const group = element('fieldset');
      group.dataset.feature = feature.key;
      group.append(element('legend', feature.label + ' scope'), label(feature.label, input('checkbox', 'feature')));
      for (const tier of feature.classes) group.append(label('Allow ' + tier + ' for ' + feature.key, input('checkbox', 'classes', { value: tier })));
      for (const [key, text] of Object.entries(feature.options)) group.append(label(text, input('checkbox', 'optIns', { value: key })));
      if ((feature.key === 'discovery' || feature.key === 'contradiction_screening' || feature.key === 'link_ranking')
        && settings.screener?.consentAvailable) {
        const screenerPrompt = feature.key === 'discovery'
          ? 'Use the named screener for discovery decisions'
          : feature.key === 'contradiction_screening'
            ? 'Use the named screener for contradiction screening'
            : 'Use the named screener for link ranking decisions';
        group.append(label(screenerPrompt, input('checkbox', 'screening')));
      }
      controls.append(group);
    }
    const recipients = get(root, 'ai-consent-recipients');
    recipients.replaceChildren();
    for (const role of Object.keys(roleLabel)) if (settings[role]?.consentAvailable) recipient(recipients, role, settings[role]);
    if (settings.screener && !settings.screener.consentAvailable) {
      recipients.append(element('p', 'Screening is unavailable for this destination.'));
    }
    get(root, 'ai-consent-status').textContent = form.hidden
      ? 'The engagement contains identifiers outside the supported AI format. You can continue ordinary Workbench editing.'
      : '';
  }
  function formBinding(role, settings) {
    const { kind, canonicalBaseUrl, generation } = settings[role];
    return { role, kind, canonicalBaseUrl, generation };
  }
  function readConsent(form, settings) {
    const checked = (root, name) => [...root.querySelectorAll('input[name="' + name + '"]:checked')].map(control => control.value);
    const granted = [...form.querySelectorAll('[data-feature]')].filter(group => group.querySelector('[name="feature"]').checked).map(group => ({
      feature: group.dataset.feature,
      roles: group.querySelector('[name="screening"]')?.checked ? ['generator', 'screener'] : ['generator'],
      dataClasses: checked(group, 'classes'), optIns: checked(group, 'optIns'),
    }));
    if (!granted.length || granted.some(feature => !feature.dataClasses.length)) throw new Error('Select a feature and its data classes.');
    const used = new Set(granted.flatMap(feature => feature.roles));
    const recipients = [...form.querySelectorAll('[data-role]')].filter(group => used.has(group.dataset.role)).map(group => {
      const value = name => group.querySelector('[name="' + name + '"]').value.trim();
      const restrictions = { processing: value('processing'), provider: value('provider'), onwardTransfer: value('onwardTransfer') };
      if (Object.values(restrictions).some(choice => choice !== 'no restriction')) throw new Error('Each receiving role needs a no-restriction determination.');
      return { binding: formBinding(group.dataset.role, settings), restrictions,
        ...(group.querySelector('[name="operator"]') ? { terms: { operator: value('operator'), retention: value('retention'), training: value('training') } } : {}),
        ...(group.querySelector('[name="nonForwardingConfirmed"]') ? { nonForwardingConfirmed: group.querySelector('[name="nonForwardingConfirmed"]').checked } : {}),
      };
    });
    return { action: 'grant', authorizer: form.elements.authorizer.value.trim(), basis: form.elements.basis.value.trim(), features: granted, recipients };
  }
  function canonicalKey(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalKey).join(',') + ']';
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalKey(value[key])).join(',') + '}';
  }
  function parseCellRef(cell) {
    const match = /^([A-Z]+)([0-9]+)$/.exec(String(cell ?? ''));
    if (!match) return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    let col = 0;
    for (const ch of match[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
    return [Number(match[2]), col];
  }
  function anchorSortTuple(anchor) {
    if (!anchor || typeof anchor !== 'object') return [0];
    switch (anchor.kind) {
      case 'text': return [anchor.start ?? 0, anchor.end ?? 0];
      case 'csv': return [anchor.row ?? 0, anchor.firstColumn ?? 0, anchor.lastColumn ?? 0];
      case 'pdf': return [anchor.page ?? 0, anchor.firstRun ?? 0, anchor.lastRun ?? 0];
      case 'docx': return [anchor.block ?? 0, anchor.row ?? -1, anchor.cell ?? -1];
      case 'xlsx': {
        const [r1, c1] = parseCellRef(anchor.firstCell);
        const [r2, c2] = parseCellRef(anchor.lastCell);
        return [anchor.sheet ?? 0, r1, c1, r2, c2];
      }
      case 'xml': return [anchor.ordinal ?? 0, anchor.start ?? 0, anchor.end ?? 0];
      default: return [0];
    }
  }
  function compareAnchors(left, right) {
    if (left?.kind !== right?.kind) return String(left?.kind ?? '').localeCompare(String(right?.kind ?? ''));
    const a = anchorSortTuple(left);
    const b = anchorSortTuple(right);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const diff = (a[i] ?? 0) - (b[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return canonicalKey(left).localeCompare(canonicalKey(right));
  }
  function citationWhere(citation) {
    return citation.xmlDisplayPath ?? JSON.stringify(citation.ref.anchor);
  }
  function citationLabel(citation, source = citation.source) {
    const owner = source ?? { name: citation.ref.sourceId };
    return [owner.name, owner.memberPath, citationWhere(citation)].filter(Boolean).join(' · ');
  }
  function cite(citation, source = citation.source) {
    const row = element('blockquote');
    row.className = 'bp-discovery-citation';
    row.append(element('p', citation.quote), element('p', citationLabel(citation, source)));
    return row;
  }
  const proposalLabels = {
    question: 'Question', response: 'Response', business_requirement: 'Business requirement',
    open_contradiction: 'Open contradiction', unknown_draft: 'Unknown', follow_up_draft: 'Follow-up',
  };
  function groupDiscoveryProposals(proposals) {
    const list = Array.isArray(proposals) ? proposals : [];
    const questionGroups = [];
    const questionMap = new Map();
    const responseNodeMap = new Map();
    const unlinkedResponses = [];
    const unlinkedRequirements = [];
    const unlinkedContradictions = [];
    const unknowns = [];
    const followUps = [];
    const seenIds = new Set();

    for (const proposal of list) {
      if (!proposal || seenIds.has(proposal.proposalId)) continue;
      seenIds.add(proposal.proposalId);
      if (proposal.kind === 'question') {
        const group = { question: proposal, responses: [], contradictions: [] };
        questionGroups.push(group);
        questionMap.set(proposal.proposalId, group);
      }
    }
    const seenResponses = new Set();
    for (const proposal of list) {
      if (!proposal || proposal.kind !== 'response' || seenResponses.has(proposal.proposalId)) continue;
      seenResponses.add(proposal.proposalId);
      const node = { response: proposal, requirements: [] };
      responseNodeMap.set(proposal.proposalId, node);
      const group = proposal.questionProposalId ? questionMap.get(proposal.questionProposalId) : undefined;
      if (group) group.responses.push(node);
      else unlinkedResponses.push(node);
    }
    const seenSecondary = new Set();
    for (const proposal of list) {
      if (!proposal || seenSecondary.has(proposal.proposalId)) continue;
      if (proposal.kind === 'question' || proposal.kind === 'response') continue;
      seenSecondary.add(proposal.proposalId);
      if (proposal.kind === 'business_requirement') {
        const parent = proposal.responseProposalId ? responseNodeMap.get(proposal.responseProposalId) : undefined;
        if (parent) parent.requirements.push(proposal);
        else unlinkedRequirements.push(proposal);
      } else if (proposal.kind === 'open_contradiction') {
        const group = proposal.questionProposalId ? questionMap.get(proposal.questionProposalId) : undefined;
        if (group) group.contradictions.push(proposal);
        else unlinkedContradictions.push(proposal);
      } else if (proposal.kind === 'unknown_draft') {
        unknowns.push(proposal);
      } else if (proposal.kind === 'follow_up_draft') {
        followUps.push(proposal);
      }
    }
    return {
      questionGroups,
      unlinkedResponses,
      unlinkedRequirements,
      unlinkedContradictions,
      unknowns,
      followUps,
    };
  }
  const DISCOVERY_SCREEN_LABELS = ['supports_text', 'contradicts_text', 'does_not_address', 'insufficient_context'];
  const CALIBRATED_CHIP_TEXT = {
    contradicts_text: 'Text screen: contradicts',
    supports_text: 'Text screen: supports',
    does_not_address: 'Text screen: does not address',
    insufficient_context: 'Text screen: insufficient',
  };
  const CALIBRATED_CHIP_KIND = {
    contradicts_text: 'screen-contradicts',
    supports_text: 'screen-supports',
    does_not_address: 'screen-does-not-address',
    insufficient_context: 'screen-insufficient',
  };
  const CALIBRATED_LABEL_RISK = {
    contradicts_text: 0,
    insufficient_context: 1,
    does_not_address: 2,
    supports_text: 3,
  };
  const AMBIGUOUS_MARGIN_THRESHOLD = 0.25;
  const TRIAGE_INACTIVE_NOTE = 'Source order — calibrated triage inactive for this endpoint/model';
  function validCalibratedBinding(binding) {
    if (!binding || binding.availability !== 'available' || binding.fullQuoteScreened === false) return false;
    if (typeof binding.label !== 'string' || !Object.hasOwn(CALIBRATED_CHIP_TEXT, binding.label)) return false;
    const dist = binding.distribution;
    if (!dist || typeof dist !== 'object') return false;
    let sum = 0;
    for (const key of DISCOVERY_SCREEN_LABELS) {
      const value = dist[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return false;
      sum += value;
    }
    if (sum <= 0.99 || sum >= 1.01) return false;
    const chosen = dist[binding.label];
    return !DISCOVERY_SCREEN_LABELS.some(key => dist[key] > chosen + 1e-9);
  }
  // A contradiction the screener found in an excerpt of a longer passage (citing commits the whole passage).
  // It never becomes a citation-level label; it only drives triage as an excerpt-scoped conflict signal.
  const EXCERPT_CONTRADICTION_CHIP_TEXT = 'Text screen (excerpt): contradicts';
  function excerptContradiction(binding) {
    if (!binding || binding.availability !== 'available' || binding.fullQuoteScreened !== false) return null;
    const screen = binding.excerptScreen;
    if (!screen || screen.label !== 'contradicts_text' || typeof screen.excerpt !== 'string' || !screen.excerpt.trim()) return null;
    const candidate = { ...binding, fullQuoteScreened: true, label: screen.label, distribution: screen.distribution };
    if (!validCalibratedBinding(candidate)) return null;
    return {
      ...binding,
      label: screen.label,
      distribution: screen.distribution,
      excerptOnly: true,
      excerpt: screen.excerpt,
      excerptTruncated: screen.excerptTruncated === true,
    };
  }
  function distributionMargin(dist) {
    const sorted = DISCOVERY_SCREEN_LABELS.map(key => dist[key]).sort((a, b) => b - a);
    return sorted[0] - sorted[1];
  }
  function formatCalibratedDistribution(dist) {
    const pct = key => Math.round(dist[key] * 100) + '%';
    const margin = distributionMargin(dist);
    return 'contradicts ' + pct('contradicts_text')
      + ' · supports ' + pct('supports_text')
      + ' · does not address ' + pct('does_not_address')
      + ' · insufficient ' + pct('insufficient_context')
      + (margin < AMBIGUOUS_MARGIN_THRESHOLD ? ' · low margin' : '');
  }
  function pickPrimaryCalibratedBinding(bindings) {
    let best = null;
    for (const binding of bindings) {
      if (!best) { best = binding; continue; }
      const riskDiff = CALIBRATED_LABEL_RISK[binding.label] - CALIBRATED_LABEL_RISK[best.label];
      if (riskDiff !== 0) {
        if (riskDiff < 0) best = binding;
        continue;
      }
      if (binding.label === 'contradicts_text') {
        if (binding.distribution.contradicts_text > best.distribution.contradicts_text) best = binding;
        continue;
      }
      if (distributionMargin(binding.distribution) < distributionMargin(best.distribution)) {
        best = binding;
      }
    }
    return best;
  }
  function pickLowestMarginBinding(bindings) {
    let best = null;
    let bestMargin = Infinity;
    for (const binding of bindings) {
      const margin = distributionMargin(binding.distribution);
      if (!best || margin < bestMargin - 1e-12
        || (Math.abs(margin - bestMargin) <= 1e-12 && CALIBRATED_LABEL_RISK[binding.label] < CALIBRATED_LABEL_RISK[best.label])) {
        best = binding;
        bestMargin = margin;
      }
    }
    return { binding: best, margin: bestMargin };
  }
  function pickStrongestContradiction(bindings, activeCitationKeySet) {
    let best = null;
    let bestCited = false;
    for (const binding of bindings) {
      const cited = activeCitationKeySet.has(binding.sourceId + '|' + canonicalKey(binding.anchor));
      if (!best) { best = binding; bestCited = cited; continue; }
      const diff = binding.distribution.contradicts_text - best.distribution.contradicts_text;
      if (diff > 1e-12 || (Math.abs(diff) <= 1e-12 && cited && !bestCited)) {
        best = binding;
        bestCited = cited;
      }
    }
    return { binding: best, uncited: Boolean(best && !bestCited) };
  }
  function evaluateCalibratedTriage({
    triageUnlocked,
    proposalEdited,
    unscreened,
    kind,
    hasStructuralIssue,
    calibratedCitedBindings,
    allClaimContradictions,
    activeCitationKeySet,
    sourceIndex,
  }) {
    if (triageUnlocked && !proposalEdited && allClaimContradictions.length > 0) {
      const { binding, uncited } = pickStrongestContradiction(allClaimContradictions, activeCitationKeySet);
      return {
        drivingBinding: binding,
        drivingUncited: uncited,
        bindingDrivesRank: true,
        triageRank: { tier: 0, sub: -binding.distribution.contradicts_text, sourceIndex },
      };
    }
    if (kind === 'open_contradiction') {
      let drivingBinding = null;
      if (triageUnlocked && !proposalEdited && calibratedCitedBindings.length > 0) {
        const { binding: lowestMarginBinding, margin: minMargin } = pickLowestMarginBinding(calibratedCitedBindings);
        drivingBinding = minMargin < AMBIGUOUS_MARGIN_THRESHOLD
          ? lowestMarginBinding
          : pickPrimaryCalibratedBinding(calibratedCitedBindings);
      }
      return {
        drivingBinding,
        drivingUncited: false,
        bindingDrivesRank: false,
        triageRank: { tier: 0, sub: 0, sourceIndex },
      };
    }
    if (triageUnlocked && !proposalEdited && calibratedCitedBindings.length > 0) {
      const { binding: lowestMarginBinding, margin: minMargin } = pickLowestMarginBinding(calibratedCitedBindings);
      if (minMargin < AMBIGUOUS_MARGIN_THRESHOLD) {
        return {
          drivingBinding: lowestMarginBinding,
          drivingUncited: false,
          bindingDrivesRank: true,
          triageRank: { tier: 1, sub: minMargin, sourceIndex },
        };
      }
      const primaryBinding = pickPrimaryCalibratedBinding(calibratedCitedBindings);
      if (hasStructuralIssue) {
        return {
          drivingBinding: primaryBinding,
          drivingUncited: false,
          bindingDrivesRank: false,
          triageRank: { tier: 2, sub: 0, sourceIndex },
        };
      }
      if (unscreened) {
        return {
          drivingBinding: primaryBinding,
          drivingUncited: false,
          bindingDrivesRank: false,
          triageRank: { tier: 2, sub: 1, sourceIndex },
        };
      }
      if (primaryBinding && (primaryBinding.label === 'insufficient_context' || primaryBinding.label === 'does_not_address')) {
        return {
          drivingBinding: primaryBinding,
          drivingUncited: false,
          bindingDrivesRank: true,
          triageRank: { tier: 2, sub: 2, sourceIndex },
        };
      }
      return {
        drivingBinding: lowestMarginBinding,
        drivingUncited: false,
        bindingDrivesRank: true,
        triageRank: { tier: 3, sub: minMargin, sourceIndex },
      };
    }
    return {
      drivingBinding: null,
      drivingUncited: false,
      bindingDrivesRank: false,
      triageRank: { tier: 2, sub: hasStructuralIssue ? 0 : 1, sourceIndex },
    };
  }
  function discoveryBadge(kindName, labelText) {
    const chip = element('span', labelText);
    chip.className = 'bp-badge bp-discovery-badge bp-discovery-badge-' + kindName;
    chip.dataset.badge = kindName;
    return chip;
  }
  function renderDiscoveryReview(container, review, options = {}) {
    container.replaceChildren();
    if (review.stale) {
      container.append(element('p', 'The draft changed. Start a new run to accept proposals.'));
      return { groups: groupDiscoveryProposals([]), readSelection: () => ({ reviewerRole: '', items: [] }), cards: [] };
    }
    const bundle = review.bundle ?? {};
    const coverage = bundle.coverage ?? { screenedPairs: 0, unscreenedPairs: 0 };
    const proposals = Array.isArray(bundle.proposals) ? bundle.proposals : [];
    const screens = Array.isArray(bundle.screens) ? bundle.screens : [];
    const triageUnlocked = review.calibratedTriageActive === true
      && review.calibrationStatus === 'verified'
      && (review.triageMode === 'trial' || review.triageMode === 'released');
    const summaryBar = element('div');
    summaryBar.className = 'bp-discovery-summary';
    summaryBar.append(element('p', coverage.screenedPairs + ' screened pairs · ' + coverage.unscreenedPairs + ' unscreened pairs'));
    let triageOrderNote = null;
    let triageToggleBtn = null;
    let currentOrderMode = triageUnlocked ? 'triage' : 'source';
    // Bound once the proposal desk exists; an empty review only switches the order status text.
    let applyOrderModeToDesk = null;
    const setOrderStatus = mode => {
      if (triageOrderNote) {
        triageOrderNote.textContent = mode === 'triage'
          ? (review.triageMode === 'trial' ? 'Calibrated triage (trial)' : 'Calibrated triage') + ' — conflicts, low-margin, unscreened, unavailable, and gap items first.'
          : 'Source order — showing proposals in original hierarchical source order.';
      }
      if (triageToggleBtn) triageToggleBtn.textContent = mode === 'triage' ? 'Source order' : 'Calibrated triage order';
    };
    const toggleOrderMode = () => {
      const next = currentOrderMode === 'triage' ? 'source' : 'triage';
      if (applyOrderModeToDesk) { applyOrderModeToDesk(next); return; }
      currentOrderMode = next;
      setOrderStatus(next);
    };
    if (!triageUnlocked) {
      const inactiveNote = element('p', TRIAGE_INACTIVE_NOTE);
      inactiveNote.className = 'bp-discovery-summary-note bp-discovery-triage-status';
      inactiveNote.dataset.triageStatus = 'inactive';
      summaryBar.append(inactiveNote);
    } else {
      const triageBar = element('div');
      triageBar.className = 'bp-discovery-triage-bar';
      triageBar.dataset.triageStatus = 'active';
      triageBar.dataset.triageMode = review.triageMode;
      triageOrderNote = element('p', '');
      triageOrderNote.className = 'bp-discovery-summary-note bp-discovery-triage-status';
      triageOrderNote.dataset.triageOrderStatus = 'true';
      triageBar.append(triageOrderNote);
      triageToggleBtn = button('Source order', toggleOrderMode);
      triageToggleBtn.dataset.triageToggle = 'order';
      triageBar.append(triageToggleBtn);
      summaryBar.append(triageBar);
      if (typeof review.calibration?.attestationNotice === 'string' && review.calibration.attestationNotice.trim()) {
        const notice = element('p', review.calibration.attestationNotice);
        notice.className = 'bp-hint';
        notice.dataset.attestationNotice = 'true';
        summaryBar.append(notice);
      }
    }
    for (const gap of review.gaps ?? []) {
      const row = element('p');
      row.className = 'bp-discovery-summary-note';
      row.append(discoveryBadge('extraction-gap', 'Extraction gap: ' + gap.code), ' ',
        gap.sourceId + (gap.detail ? ' · ' + gap.detail : ''));
      summaryBar.append(row);
    }
    for (const screen of screens.filter(item => item.availability !== 'available')) {
      const row = element('p');
      row.className = 'bp-discovery-summary-note';
      row.append(discoveryBadge('screen-unavailable', 'Screen unavailable: ' + (screen.reason ?? screen.availability)),
        ' ', screen.pairId);
      summaryBar.append(row);
    }
    if ((review.citationOptionsOmitted ?? 0) > 0) {
      const omitted = element('p', review.citationOptionsOmitted + ' additional eligible passage(s) omitted by display limit.');
      omitted.className = 'bp-hint';
      summaryBar.append(omitted);
    }
    container.append(summaryBar);
    if (!proposals.length) {
      setOrderStatus(currentOrderMode);
      container.append(element('p', 'No proposals were returned.'));
      return { groups: groupDiscoveryProposals([]), readSelection: () => ({ reviewerRole: '', items: [] }), cards: [] };
    }
    const rolesList = element('datalist');
    rolesList.id = 'ai-discovery-roles';
    const seenRoles = new Set();
    for (const role of Array.isArray(review.existingRoles) ? review.existingRoles : []) {
      const trimmed = typeof role === 'string' ? role.trim() : '';
      if (!trimmed || trimmed.length > 200 || seenRoles.has(trimmed)) continue;
      seenRoles.add(trimmed);
      const option = element('option');
      option.value = trimmed;
      rolesList.append(option);
    }
    container.append(rolesList);
    const roleInput = name => {
      const control = input('text', name, { maxLength: 200 });
      control.setAttribute('list', 'ai-discovery-roles');
      return control;
    };
    const normalizedSources = (() => {
      if (Array.isArray(review.sourcePassages) && review.sourcePassages.length) {
        return review.sourcePassages.map(source => ({
          sourceId: source.sourceId,
          name: source.name ?? source.sourceId,
          memberPath: source.memberPath,
          passagesOmitted: source.passagesOmitted ?? 0,
          passages: Array.isArray(source.passages) ? source.passages : [],
        }));
      }
      const bySource = new Map();
      for (const citation of review.citationOptions ?? []) {
        const sourceId = citation.ref.sourceId;
        let bucket = bySource.get(sourceId);
        if (!bucket) {
          bucket = {
            sourceId,
            name: citation.source?.name ?? sourceId,
            memberPath: citation.source?.memberPath,
            passagesOmitted: 0,
            passages: [],
          };
          bySource.set(sourceId, bucket);
        }
        bucket.passages.push({
          passageId: '',
          anchor: citation.ref.anchor,
          eligibleForScreening: true,
          formulaCacheDependent: false,
          gaps: [],
          citation,
        });
      }
      return [...bySource.values()];
    })();
    const allProposalCitations = (review.passages ?? []).flatMap(row => row.citations ?? []);
    // Read-only conflict evidence the host attached for contradicting passages that source order left out.
    // These are never citable; they only keep a triage conflict inspectable.
    const conflictCitationBySourceAnchorKey = new Map();
    if (triageUnlocked && Array.isArray(review.triageConflictPassages)) {
      for (const entry of review.triageConflictPassages) {
        const citation = entry?.citation;
        if (!citation?.ref || typeof citation.quote !== 'string' || citation.ref.sourceId !== entry.sourceId) continue;
        const saKey = entry.sourceId + '|' + canonicalKey(entry.anchor);
        if (saKey !== citation.ref.sourceId + '|' + canonicalKey(citation.ref.anchor)) continue;
        if (!conflictCitationBySourceAnchorKey.has(saKey)) conflictCitationBySourceAnchorKey.set(saKey, citation);
      }
    }
    const passageMetaByRefKey = new Map();
    const passageMetaBySourceAnchorKey = new Map();
    for (const source of normalizedSources) {
      for (const passage of source.passages) {
        passageMetaByRefKey.set(canonicalKey(passage.citation.ref), passage);
        const saKey = passage.citation.ref.sourceId + '|' + canonicalKey(passage.citation.ref.anchor);
        if (!passageMetaBySourceAnchorKey.has(saKey)) passageMetaBySourceAnchorKey.set(saKey, passage);
      }
    }
    for (const citation of allProposalCitations) {
      const refKey = canonicalKey(citation.ref);
      const saKey = citation.ref.sourceId + '|' + canonicalKey(citation.ref.anchor);
      if (!passageMetaByRefKey.has(refKey)) {
        const entry = {
          passageId: '',
          anchor: citation.ref.anchor,
          eligibleForScreening: false,
          formulaCacheDependent: Boolean(citation.formulaCacheDependent),
          gaps: Array.isArray(citation.gaps) ? citation.gaps : [],
          citation,
        };
        passageMetaByRefKey.set(refKey, entry);
        if (!passageMetaBySourceAnchorKey.has(saKey)) passageMetaBySourceAnchorKey.set(saKey, entry);
      } else if (!passageMetaBySourceAnchorKey.has(saKey)) {
        passageMetaBySourceAnchorKey.set(saKey, passageMetaByRefKey.get(refKey));
      }
    }
    const sourceNullGapsBySourceId = new Map();
    for (const gap of review.gaps ?? []) {
      if (gap.anchor !== null && gap.anchor !== undefined) continue;
      let list = sourceNullGapsBySourceId.get(gap.sourceId);
      if (!list) {
        list = [];
        sourceNullGapsBySourceId.set(gap.sourceId, list);
      }
      list.push(gap);
    }
    const bindingsBySourceAnchorKey = new Map();
    const bindingsByClaimDigest = new Map();
    for (const binding of review.screenBindings ?? []) {
      const key = binding.sourceId + '|' + canonicalKey(binding.anchor);
      let list = bindingsBySourceAnchorKey.get(key);
      if (!list) {
        list = [];
        bindingsBySourceAnchorKey.set(key, list);
      }
      list.push(binding);
      if (typeof binding.claimSha256 === 'string' && binding.claimSha256) {
        let claimList = bindingsByClaimDigest.get(binding.claimSha256);
        if (!claimList) {
          claimList = [];
          bindingsByClaimDigest.set(binding.claimSha256, claimList);
        }
        claimList.push(binding);
      }
    }
    const questionOptions = (review.questions ?? []).map(({ id, text: value }) => [id, value]);
    const responseOptions = (review.responses ?? []).map(({ id, text: value }) => [id, value]);
    const reviewer = roleInput('discoveryReviewer');
    const previewBox = element('div');
    const cards = [];
    let version = 0;
    const clearPreview = () => { version++; previewBox.replaceChildren(); };
    container.oninput = clearPreview;
    container.onchange = clearPreview;

    function appendPassageBadges(target, citation, meta) {
      const badges = element('div');
      badges.className = 'bp-discovery-passage-badges';
      let formula = Boolean(citation?.formulaCacheDependent || meta?.formulaCacheDependent);
      const seenCodes = new Set();
      const codes = [];
      for (const gap of [...(citation?.gaps ?? []), ...(meta?.gaps ?? [])]) {
        if (gap.code === 'formula_not_evaluated') formula = true;
        if (!seenCodes.has(gap.code)) { seenCodes.add(gap.code); codes.push(gap.code); }
      }
      for (const gap of sourceNullGapsBySourceId.get(citation.ref.sourceId) ?? []) {
        if (gap.code === 'formula_not_evaluated') formula = true;
        if (!seenCodes.has(gap.code)) { seenCodes.add(gap.code); codes.push(gap.code); }
      }
      if (formula) badges.append(discoveryBadge('formula-cache', 'Formula cache unverified'));
      for (const code of codes) badges.append(discoveryBadge('extraction-gap', 'Extraction gap: ' + code));
      if (badges.children.length) target.append(badges);
    }

    function renderProposalCard(proposal, sourceIndex, onRankChange) {
      const { proposalId: id, kind } = proposal;
      const card = element('fieldset');
      card.className = 'bp-discovery-card';
      card.dataset.proposalId = id;
      card.dataset.proposalKind = kind;
      const selected = input('checkbox', 'discoveryProposal', { checked: false });
      selected.dataset.proposalId = id;
      const text = Object.assign(element('textarea'), { value: proposal.text, maxLength: 2000 });
      const layout = element('div');
      layout.className = 'bp-discovery-evidence-layout';
      const claimPane = element('div');
      claimPane.className = 'bp-discovery-claim-pane';
      const badgeStrip = element('div');
      badgeStrip.className = 'bp-discovery-badges';
      const distStrip = element('p');
      distStrip.className = 'bp-discovery-distribution';
      distStrip.hidden = true;
      claimPane.append(label('Select proposal ' + id, selected), badgeStrip, distStrip);
      if (kind === 'open_contradiction' && Array.isArray(proposal.responseProposalIds)) {
        const rel = element('p', 'Linked responses: ' + proposal.responseProposalIds.join(' & ')
          + (proposal.questionProposalId ? ' · Question ' + proposal.questionProposalId : ''));
        rel.className = 'bp-discovery-relation';
        claimPane.append(rel);
      } else if (kind === 'response' && proposal.questionProposalId) {
        const rel = element('p', 'Linked question: ' + proposal.questionProposalId);
        rel.className = 'bp-discovery-relation';
        claimPane.append(rel);
      } else if (kind === 'business_requirement' && proposal.responseProposalId) {
        const rel = element('p', 'Derived from response: ' + proposal.responseProposalId);
        rel.className = 'bp-discovery-relation';
        claimPane.append(rel);
      }
      claimPane.append(element('p', proposal.text), label('Edit proposal ' + id, text));
      const fields = {};
      const add = (key, title, control) => {
        fields[key] = control;
        claimPane.append(label(title + ' ' + id, control));
      };
      if (kind === 'response' || kind === 'open_contradiction') {
        add('questionId', 'Confirmed question', select('questionId', questionOptions,
          proposal.questionProposalId ? 'Use selected question ' + proposal.questionProposalId : 'Choose a confirmed question'));
      }
      if (kind === 'response') {
        add('respondentRole', 'Respondent role', roleInput('respondentRole'));
        add('respondentRef', 'Respondent reference', input('text', 'respondentRef', { maxLength: 200 }));
        add('reported', 'Confirm reported response', input('checkbox', 'reported', { checked: false }));
      }
      if (kind === 'business_requirement') {
        add('responseId', 'Source response', select('responseId', responseOptions, 'Use selected response ' + proposal.responseProposalId));
      }
      if (kind === 'open_contradiction') {
        add('firstResponse', 'First response', select('firstResponse', responseOptions, 'Use selected response ' + proposal.responseProposalIds[0]));
        add('secondResponse', 'Second response', select('secondResponse', responseOptions, 'Use selected response ' + proposal.responseProposalIds[1]));
      }
      if (kind === 'unknown_draft' || kind === 'follow_up_draft') {
        add('ownerRole', 'Owner role', roleInput('ownerRole'));
        add('condition', 'Condition', input('text', 'condition', { maxLength: 2000 }));
      }

      const citations = (review.passages ?? []).find(row => row.proposalId === id)?.citations ?? [];
      const evidencePane = element('div');
      evidencePane.className = 'bp-discovery-evidence-pane';
      evidencePane.append(element('h5', 'Evidence view'));
      const choices = [];
      const seenChoiceKeys = new Set();
      const citedSection = element('div');
      citedSection.className = 'bp-evidence-cited';
      const citedHeading = element('p', 'Cited passages (' + citations.length + ')');
      citedHeading.className = 'bp-evidence-subhead';
      citedSection.append(citedHeading);
      const citedScreenRows = [];
      if (!citations.length) {
        citedSection.append(element('p', 'No located source evidence.'));
      } else {
        for (const citation of citations) {
          const refKey = canonicalKey(citation.ref);
          const meta = passageMetaByRefKey.get(refKey);
          const row = element('div');
          row.className = 'bp-evidence-passage-row';
          row.dataset.cited = 'true';
          if (!seenChoiceKeys.has(refKey)) {
            seenChoiceKeys.add(refKey);
            const control = input('checkbox', 'discoveryCitation', { checked: false });
            control.dataset.proposalId = id;
            control.dataset.cited = 'true';
            control.dataset.sourceId = citation.ref.sourceId;
            if (meta?.passageId) control.dataset.passageId = meta.passageId;
            choices.push({ control, ref: citation.ref, citation });
            row.append(label('Cite ' + citationLabel(citation), control));
          }
          row.append(cite(citation));
          const screenAnnotation = element('div');
          screenAnnotation.className = 'bp-discovery-passage-screen-annotation';
          screenAnnotation.dataset.citationScreen = 'true';
          screenAnnotation.hidden = true;
          row.append(screenAnnotation);
          citedScreenRows.push({ citation, container: screenAnnotation });
          appendPassageBadges(row, citation, meta);
          citedSection.append(row);
        }
      }
      evidencePane.append(citedSection);
      const uncitedContradictionBox = element('div');
      uncitedContradictionBox.className = 'bp-evidence-uncited-contradiction';
      uncitedContradictionBox.dataset.uncitedContradiction = 'true';
      uncitedContradictionBox.hidden = true;
      evidencePane.append(uncitedContradictionBox);

      const otherSection = element('details');
      otherSection.className = 'bp-evidence-other-passages';
      const otherGroupBySourceId = new Map();
      let otherCount = 0;
      for (const source of normalizedSources) {
        const remaining = [];
        for (const entry of source.passages) {
          const refKey = canonicalKey(entry.citation.ref);
          if (seenChoiceKeys.has(refKey)) continue;
          seenChoiceKeys.add(refKey);
          remaining.push(entry);
          otherCount++;
        }
        otherGroupBySourceId.set(source.sourceId, { source, remaining, hasExtras: false });
      }
      for (const citation of [...allProposalCitations, ...(review.citationOptions ?? [])]) {
        const refKey = canonicalKey(citation.ref);
        if (seenChoiceKeys.has(refKey)) continue;
        seenChoiceKeys.add(refKey);
        const meta = passageMetaByRefKey.get(refKey);
        const sourceId = citation.ref.sourceId;
        let bucket = otherGroupBySourceId.get(sourceId);
        if (!bucket) {
          bucket = {
            source: {
              sourceId,
              name: citation.source?.name ?? sourceId,
              memberPath: citation.source?.memberPath,
              passagesOmitted: 0,
            },
            remaining: [],
            hasExtras: true,
          };
          otherGroupBySourceId.set(sourceId, bucket);
        } else {
          bucket.hasExtras = true;
        }
        bucket.remaining.push({
          passageId: meta?.passageId ?? '',
          anchor: citation.ref.anchor,
          formulaCacheDependent: Boolean(citation.formulaCacheDependent || meta?.formulaCacheDependent),
          gaps: [...(citation.gaps ?? []), ...(meta?.gaps ?? [])],
          citation,
        });
        otherCount++;
      }
      const otherGroups = [...otherGroupBySourceId.values()]
        .filter(bucket => bucket.remaining.length > 0 || bucket.source.passagesOmitted > 0)
        .sort((left, right) => left.source.sourceId.localeCompare(right.source.sourceId));
      for (const bucket of otherGroups) {
        if (bucket.hasExtras) bucket.remaining.sort((left, right) => compareAnchors(left.anchor, right.anchor));
      }
      if (otherCount > 0 || otherGroups.length > 0) {
        const otherSummary = element('summary', 'Other host-located passages in source order (' + otherCount + ')');
        otherSummary.className = 'bp-evidence-subhead';
        otherSection.append(otherSummary);
        const otherBody = element('div');
        otherBody.className = 'bp-evidence-other-body';
        const renderOtherEntry = (groupEl, entry) => {
          const control = input('checkbox', 'discoveryCitation', { checked: false });
          control.dataset.proposalId = id;
          control.dataset.cited = 'false';
          control.dataset.sourceId = entry.citation.ref.sourceId;
          if (entry.passageId) control.dataset.passageId = entry.passageId;
          choices.push({ control, ref: entry.citation.ref, citation: entry.citation });
          const where = citationWhere(entry.citation);
          const row = element('div');
          row.className = 'bp-evidence-passage-row';
          row.dataset.cited = 'false';
          const quoteEl = element('p', where + ' — ' + entry.citation.quote);
          quoteEl.className = 'bp-evidence-other-quote';
          row.append(label('Cite ' + citationLabel(entry.citation), control), quoteEl);
          appendPassageBadges(row, entry.citation, entry);
          groupEl.append(row);
        };
        for (const { source, remaining } of otherGroups) {
          const groupEl = element('div');
          groupEl.className = 'bp-evidence-source-group';
          groupEl.dataset.sourceId = source.sourceId;
          const titleEl = element('p', [source.name, source.memberPath].filter(Boolean).join(' · '));
          titleEl.className = 'bp-evidence-source-title';
          groupEl.append(titleEl);
          for (const entry of remaining) renderOtherEntry(groupEl, entry);
          if (source.passagesOmitted > 0) {
            const note = element('p', source.passagesOmitted + ' additional eligible passage(s) omitted.');
            note.className = 'bp-hint';
            groupEl.append(note);
          }
          otherBody.append(groupEl);
        }
        otherSection.append(otherBody);
        evidencePane.append(otherSection);
      }

      const proposalDigest = review.proposalClaimDigests?.[id] ?? null;
      const proposalTrimmedExact = proposal.text === proposal.text.trim();
      const originalRefList = Array.isArray(proposal.sourceRefs) ? proposal.sourceRefs : citations.map(c => c.ref);
      const originalCitationKeys = new Set(originalRefList.map(ref => ref.sourceId + '|' + canonicalKey(ref.anchor)));
      let citationsTouched = false;
      let triageRank = { tier: 2, sub: 1, sourceIndex };
      function syncBadges(notifyOrderChange = false) {
        badgeStrip.replaceChildren();
        distStrip.replaceChildren();
        distStrip.textContent = '';
        distStrip.hidden = true;
        delete distStrip.dataset.calibratedDistribution;
        uncitedContradictionBox.replaceChildren();
        uncitedContradictionBox.hidden = true;
        for (const entry of citedScreenRows) {
          entry.container.replaceChildren();
          entry.container.hidden = true;
          delete entry.container.dataset.drivingCitation;
        }
        const checkedCitations = choices.filter(choice => choice.control.checked).map(choice => choice.citation);
        const activeCitations = citationsTouched ? checkedCitations : citations;
        const activeCitationKeySet = new Set(activeCitations.map(c => c.ref.sourceId + '|' + canonicalKey(c.ref.anchor)));
        const citationsChanged = citationsTouched && (
          activeCitationKeySet.size !== originalCitationKeys.size
          || [...activeCitationKeySet].some(key => !originalCitationKeys.has(key))
        );
        const textEdited = text.value !== proposal.text || !proposalTrimmedExact;
        const conditionEdited = Boolean(fields.condition && fields.condition.value !== '');
        const relationshipOrRoleEdited = Boolean(
          (fields.questionId && fields.questionId.value !== '')
          || (fields.responseId && fields.responseId.value !== '')
          || (fields.firstResponse && fields.firstResponse.value !== '')
          || (fields.secondResponse && fields.secondResponse.value !== '')
          || (fields.respondentRole && fields.respondentRole.value !== '')
          || (fields.respondentRef && fields.respondentRef.value !== '')
          || (fields.reported && fields.reported.checked)
          || (fields.ownerRole && fields.ownerRole.value !== ''),
        );
        const proposalEdited = textEdited || conditionEdited || relationshipOrRoleEdited || citationsChanged;
        const hasExactAvailableForAllActive = activeCitations.length > 0
          && proposalDigest !== null
          && activeCitations.every(citation => {
            const matched = bindingsBySourceAnchorKey.get(citation.ref.sourceId + '|' + canonicalKey(citation.ref.anchor)) ?? [];
            return matched.some(binding =>
              binding.claimSha256 === proposalDigest
              && binding.availability === 'available'
              && binding.fullQuoteScreened !== false);
          });
        const unscreened = proposalEdited || !hasExactAvailableForAllActive;
        const unavailableReasons = [];
        const seenReasons = new Set();
        const gapCodes = [];
        const seenGapCodes = new Set();
        const calibratedCitedBindings = [];
        let formulaCacheUnverified = false;
        for (const citation of activeCitations) {
          const refKey = canonicalKey(citation.ref);
          const meta = passageMetaByRefKey.get(refKey);
          if (citation.formulaCacheDependent || meta?.formulaCacheDependent) formulaCacheUnverified = true;
          for (const gap of [...(citation.gaps ?? []), ...(meta?.gaps ?? [])]) {
            if (gap.code === 'formula_not_evaluated') formulaCacheUnverified = true;
            if (!seenGapCodes.has(gap.code)) { seenGapCodes.add(gap.code); gapCodes.push(gap.code); }
          }
          for (const gap of sourceNullGapsBySourceId.get(citation.ref.sourceId) ?? []) {
            if (gap.code === 'formula_not_evaluated') formulaCacheUnverified = true;
            if (!seenGapCodes.has(gap.code)) { seenGapCodes.add(gap.code); gapCodes.push(gap.code); }
          }
          const matchedBindings = bindingsBySourceAnchorKey.get(citation.ref.sourceId + '|' + canonicalKey(citation.ref.anchor)) ?? [];
          const claimBindings = proposalDigest !== null
            ? matchedBindings.filter(binding => binding.claimSha256 === proposalDigest)
            : [];
          for (const binding of claimBindings) {
            if (binding.availability !== 'available') {
              const reason = binding.reason ?? binding.availability;
              if (!seenReasons.has(reason)) { seenReasons.add(reason); unavailableReasons.push(reason); }
            }
            if (binding.formulaCacheDependent || binding.reason === 'formula_cache_unverified') formulaCacheUnverified = true;
            for (const gap of binding.gaps ?? []) {
              if (gap.code === 'formula_not_evaluated') formulaCacheUnverified = true;
              if (!seenGapCodes.has(gap.code)) { seenGapCodes.add(gap.code); gapCodes.push(gap.code); }
            }
            if (triageUnlocked && !proposalEdited && validCalibratedBinding(binding)) {
              calibratedCitedBindings.push(binding);
            }
          }
        }
        const allClaimContradictions = [];
        if (triageUnlocked && !proposalEdited && proposalDigest !== null) {
          const seenContradictionKeys = new Set();
          for (const screenedBinding of bindingsByClaimDigest.get(proposalDigest) ?? []) {
            const binding = validCalibratedBinding(screenedBinding) && screenedBinding.label === 'contradicts_text'
              ? screenedBinding
              : excerptContradiction(screenedBinding);
            if (!binding) continue;
            const bindingAnchorKey = binding.sourceId + '|' + canonicalKey(binding.anchor);
            const isCited = activeCitationKeySet.has(bindingAnchorKey);
            if (!isCited && !passageMetaBySourceAnchorKey.has(bindingAnchorKey) && !conflictCitationBySourceAnchorKey.has(bindingAnchorKey)) continue;
            const dedupeKey = typeof binding.pairId === 'string' && binding.pairId
              ? binding.pairId
              : bindingAnchorKey;
            if (seenContradictionKeys.has(dedupeKey)) continue;
            seenContradictionKeys.add(dedupeKey);
            allClaimContradictions.push(binding);
          }
        }
        const hasStructuralIssue = unavailableReasons.length > 0 || gapCodes.length > 0 || formulaCacheUnverified;
        const triageOutcome = evaluateCalibratedTriage({
          triageUnlocked,
          proposalEdited,
          unscreened,
          kind,
          hasStructuralIssue,
          calibratedCitedBindings,
          allClaimContradictions,
          activeCitationKeySet,
          sourceIndex,
        });
        triageRank = triageOutcome.triageRank;
        const { drivingBinding, drivingUncited } = triageOutcome;
        if (triageUnlocked && drivingBinding) {
          const chip = discoveryBadge(
            CALIBRATED_CHIP_KIND[drivingBinding.label],
            drivingBinding.excerptOnly ? EXCERPT_CONTRADICTION_CHIP_TEXT : CALIBRATED_CHIP_TEXT[drivingBinding.label],
          );
          if (drivingBinding.excerptOnly) chip.dataset.excerptScreen = 'true';
          if (drivingBinding.label === 'does_not_address' || drivingBinding.label === 'insufficient_context') {
            chip.dataset.styleGroup = 'unscreened';
          }
          badgeStrip.append(chip);
          const drivingAnchorKey = drivingBinding.sourceId + '|' + canonicalKey(drivingBinding.anchor);
          const drivingMeta = passageMetaBySourceAnchorKey.get(drivingAnchorKey);
          const drivingActiveCitation = activeCitations.find(c => (c.ref.sourceId + '|' + canonicalKey(c.ref.anchor)) === drivingAnchorKey);
          // A passage is citable here only when this review offers a Cite control for it; read-only conflict
          // evidence is shown for inspection and never carries citation guidance.
          const drivingIsCitable = Boolean(drivingMeta || drivingActiveCitation);
          const drivingCitation = drivingMeta?.citation
            ?? drivingActiveCitation
            ?? conflictCitationBySourceAnchorKey.get(drivingAnchorKey)
            ?? null;
          const drivingReadOnly = !drivingIsCitable && drivingCitation !== null;
          const drivingLocation = drivingCitation ? citationLabel(drivingCitation) : '';
          distStrip.textContent = formatCalibratedDistribution(drivingBinding.distribution)
            + (drivingBinding.excerptOnly ? ' · screened excerpt' : '')
            + (drivingUncited
              ? ' · uncited passage' + (drivingLocation ? ' (' + drivingLocation + ')' : '')
              : (drivingLocation ? ' · ' + drivingLocation : ''));
          distStrip.hidden = false;
          distStrip.dataset.calibratedDistribution = 'true';
          if (drivingUncited) {
            const heading = element(
              'p',
              (drivingBinding.excerptOnly ? 'Contradicting excerpt in an uncited passage' : 'Contradicting uncited passage')
                + (drivingLocation ? ' · ' + drivingLocation : ''),
            );
            heading.className = 'bp-evidence-subhead';
            uncitedContradictionBox.append(heading);
            if (drivingCitation) {
              uncitedContradictionBox.append(cite(drivingCitation));
              if (drivingReadOnly) {
                const readOnlyNote = element('p', 'Shown for inspection only. This passage is beyond the passages this review can cite.');
                readOnlyNote.className = 'bp-hint';
                readOnlyNote.dataset.readOnlyEvidence = 'true';
                uncitedContradictionBox.append(readOnlyNote);
              }
            } else {
              uncitedContradictionBox.append(element(
                'p',
                drivingBinding.sourceId + (drivingBinding.passageId ? ' · ' + drivingBinding.passageId : ''),
              ));
            }
            uncitedContradictionBox.hidden = false;
          }
          if (drivingBinding.excerptOnly) {
            const excerptHeading = element(
              'p',
              'Screened excerpt of a longer passage' + (drivingLocation ? ' · ' + drivingLocation : ''),
            );
            excerptHeading.className = 'bp-evidence-subhead';
            const excerptQuote = element('blockquote', drivingBinding.excerpt + (drivingBinding.excerptTruncated ? ' …' : ''));
            excerptQuote.dataset.screenedExcerpt = 'true';
            const excerptNote = element(
              'p',
              'The screener judged this excerpt, not the whole passage.'
                + (drivingIsCitable ? ' Citing the passage cites all of it.' : ''),
            );
            excerptNote.className = 'bp-hint';
            uncitedContradictionBox.append(excerptHeading, excerptQuote, excerptNote);
            uncitedContradictionBox.hidden = false;
          }
        }
        if (triageUnlocked && !proposalEdited && proposalDigest !== null) {
          for (const entry of citedScreenRows) {
            const saKey = entry.citation.ref.sourceId + '|' + canonicalKey(entry.citation.ref.anchor);
            const rowBindings = (bindingsBySourceAnchorKey.get(saKey) ?? []).filter(
              binding => binding.claimSha256 === proposalDigest && validCalibratedBinding(binding),
            );
            if (!rowBindings.length) continue;
            const { binding: lowRowBinding, margin: rowMinMargin } = pickLowestMarginBinding(rowBindings);
            const rowBinding = rowBindings.some(b => b.label === 'contradicts_text')
              ? pickPrimaryCalibratedBinding(rowBindings)
              : rowMinMargin < AMBIGUOUS_MARGIN_THRESHOLD
                ? lowRowBinding
                : pickPrimaryCalibratedBinding(rowBindings);
            if (!rowBinding) continue;
            const rowChip = discoveryBadge(CALIBRATED_CHIP_KIND[rowBinding.label], CALIBRATED_CHIP_TEXT[rowBinding.label]);
            if (rowBinding.label === 'does_not_address' || rowBinding.label === 'insufficient_context') {
              rowChip.dataset.styleGroup = 'unscreened';
            }
            const isDrivingRow = Boolean(
              triageOutcome.bindingDrivesRank && drivingBinding && !drivingUncited && rowBinding === drivingBinding,
            );
            if (isDrivingRow) entry.container.dataset.drivingCitation = 'true';
            const rowDist = element(
              'span',
              formatCalibratedDistribution(rowBinding.distribution) + (isDrivingRow ? ' · drives triage' : ''),
            );
            rowDist.className = 'bp-discovery-citation-distribution';
            entry.container.append(rowChip, rowDist);
            entry.container.hidden = false;
          }
        }
        if (unscreened) {
          const chip = discoveryBadge('unscreened', 'Unscreened');
          chip.dataset.styleGroup = 'unscreened';
          badgeStrip.append(chip);
        }
        if (formulaCacheUnverified) badgeStrip.append(discoveryBadge('formula-cache', 'Formula cache unverified'));
        for (const reason of unavailableReasons) {
          badgeStrip.append(discoveryBadge('screen-unavailable', 'Screen unavailable: ' + reason));
        }
        for (const code of gapCodes) {
          badgeStrip.append(discoveryBadge('extraction-gap', 'Extraction gap: ' + code));
        }
        if (notifyOrderChange && typeof onRankChange === 'function') {
          onRankChange();
        }
      }
      syncBadges(false);
      text.addEventListener('input', () => syncBadges(true));
      for (const fieldKey of ['condition', 'respondentRole', 'respondentRef', 'ownerRole']) {
        if (fields[fieldKey]) {
          fields[fieldKey].addEventListener('input', () => syncBadges(true));
          fields[fieldKey].addEventListener('change', () => syncBadges(true));
        }
      }
      for (const fieldKey of ['questionId', 'responseId', 'firstResponse', 'secondResponse', 'reported']) {
        if (fields[fieldKey]) {
          fields[fieldKey].addEventListener('change', () => syncBadges(true));
        }
      }
      for (const choice of choices) {
        choice.control.addEventListener('change', () => {
          citationsTouched = true;
          syncBadges(true);
        });
      }

      layout.append(claimPane, evidencePane);
      card.append(element('legend', proposalLabels[kind] + ' ' + id), layout);
      cards.push({
        proposalId: id,
        kind,
        selected,
        choices,
        read() {
          const result = {
            proposalId: id,
            ...(text.value === proposal.text ? {} : { text: text.value.trim() }),
            sourceRefs: choices.filter(choice => choice.control.checked).map(choice => choice.ref),
          };
          for (const [key, control] of Object.entries(fields)) {
            const value = control.type === 'checkbox' ? control.checked : control.value.trim();
            if (value && key !== 'firstResponse' && key !== 'secondResponse') result[key] = value;
          }
          if (fields.firstResponse?.value || fields.secondResponse?.value) {
            result.responseIds = [fields.firstResponse.value, fields.secondResponse.value];
          }
          return result;
        },
      });
      return { card, getTriageRank: () => triageRank };
    }

    const groups = groupDiscoveryProposals(proposals);
    const desk = element('div');
    desk.className = 'bp-discovery-desk';
    let mountedSubContainers = [];
    let activeTriageSection = null;
    const compareTriageEntries = (left, right) => {
      const a = left.getTriageRank();
      const b = right.getTriageRank();
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.sub !== b.sub) return a.sub - b.sub;
      return a.sourceIndex - b.sourceIndex;
    };
    const renderedById = new Map();
    let renderedList = [];
    const syncTriageDomOrder = () => {
      if (!triageUnlocked || currentOrderMode !== 'triage' || !activeTriageSection) return;
      const sorted = [...renderedList].sort(compareTriageEntries);
      const currentCards = Array.from(activeTriageSection.children).slice(1);
      if (currentCards.length === sorted.length && currentCards.every((el, idx) => el === sorted[idx].card)) {
        return;
      }
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const wasInsideDesk = Boolean(activeEl && typeof desk.contains === 'function' && desk.contains(activeEl));
      const selStart = wasInsideDesk && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
      const selEnd = wasInsideDesk && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;
      const heading = activeTriageSection.children[0];
      activeTriageSection.replaceChildren(heading, ...sorted.map(entry => entry.card));
      if (wasInsideDesk && activeEl && typeof activeEl.focus === 'function') {
        try { activeEl.focus({ preventScroll: true }); } catch { activeEl.focus(); }
        if (selStart !== null && selEnd !== null && typeof activeEl.setSelectionRange === 'function') {
          try { activeEl.setSelectionRange(selStart, selEnd); } catch { /* non-selectable input type */ }
        }
      }
    };
    renderedList = proposals.map((proposal, index) => {
      const entry = renderProposalCard(proposal, index, syncTriageDomOrder);
      renderedById.set(proposal.proposalId, entry);
      return entry;
    });
    const clearMountedContainers = () => {
      activeTriageSection = null;
      for (const sub of mountedSubContainers) sub.replaceChildren();
      mountedSubContainers = [];
      desk.replaceChildren();
    };
    const trackContainer = el => { mountedSubContainers.push(el); return el; };
    const mountSourceOrder = () => {
      clearMountedContainers();
      desk.dataset.orderMode = 'source';
      for (const group of groups.questionGroups) {
        const sectionEl = trackContainer(element('section'));
        sectionEl.className = 'bp-discovery-group bp-discovery-question-group';
        sectionEl.dataset.groupQuestionId = group.question.proposalId;
        sectionEl.append(element('h4', 'Question group · ' + group.question.proposalId), renderedById.get(group.question.proposalId).card);
        if (group.responses.length) {
          const responsesBox = trackContainer(element('div'));
          responsesBox.className = 'bp-discovery-children bp-discovery-responses';
          for (const respNode of group.responses) {
            const branch = trackContainer(element('div'));
            branch.className = 'bp-discovery-response-branch';
            branch.dataset.branchResponseId = respNode.response.proposalId;
            branch.append(renderedById.get(respNode.response.proposalId).card);
            if (respNode.requirements.length) {
              const reqBox = trackContainer(element('div'));
              reqBox.className = 'bp-discovery-children bp-discovery-requirements';
              for (const req of respNode.requirements) reqBox.append(renderedById.get(req.proposalId).card);
              branch.append(reqBox);
            }
            responsesBox.append(branch);
          }
          sectionEl.append(responsesBox);
        }
        if (group.contradictions.length) {
          const contraBox = trackContainer(element('div'));
          contraBox.className = 'bp-discovery-children bp-discovery-contradictions';
          for (const contradiction of group.contradictions) contraBox.append(renderedById.get(contradiction.proposalId).card);
          sectionEl.append(contraBox);
        }
        desk.append(sectionEl);
      }
      if (groups.unlinkedResponses.length) {
        const sectionEl = trackContainer(element('section'));
        sectionEl.className = 'bp-discovery-group bp-discovery-unlinked-group';
        sectionEl.dataset.groupKind = 'unlinked-responses';
        sectionEl.append(element('h4', 'Unlinked stakeholder responses'));
        for (const respNode of groups.unlinkedResponses) {
          const branch = trackContainer(element('div'));
          branch.className = 'bp-discovery-response-branch';
          branch.dataset.branchResponseId = respNode.response.proposalId;
          branch.append(renderedById.get(respNode.response.proposalId).card);
          if (respNode.requirements.length) {
            const reqBox = trackContainer(element('div'));
            reqBox.className = 'bp-discovery-children bp-discovery-requirements';
            for (const req of respNode.requirements) reqBox.append(renderedById.get(req.proposalId).card);
            branch.append(reqBox);
          }
          sectionEl.append(branch);
        }
        desk.append(sectionEl);
      }
      const appendFlatGroup = (kindKey, heading, list) => {
        if (!list.length) return;
        const sectionEl = trackContainer(element('section'));
        sectionEl.className = 'bp-discovery-group bp-discovery-unlinked-group';
        sectionEl.dataset.groupKind = kindKey;
        sectionEl.append(element('h4', heading));
        for (const proposal of list) sectionEl.append(renderedById.get(proposal.proposalId).card);
        desk.append(sectionEl);
      };
      appendFlatGroup('unlinked-requirements', 'Unlinked business requirements', groups.unlinkedRequirements);
      appendFlatGroup('unlinked-contradictions', 'Open contradictions', groups.unlinkedContradictions);
      appendFlatGroup('unknowns', 'Unknowns', groups.unknowns);
      appendFlatGroup('follow-ups', 'Follow-ups', groups.followUps);
    };
    const mountTriageOrder = () => {
      clearMountedContainers();
      desk.dataset.orderMode = 'triage';
      const sorted = [...renderedList].sort(compareTriageEntries);
      const sectionEl = trackContainer(element('section'));
      sectionEl.className = 'bp-discovery-group bp-discovery-triage-group';
      sectionEl.dataset.groupKind = 'calibrated-triage';
      sectionEl.append(element('h4', 'Calibrated triage order (' + sorted.length + ' proposals)'));
      for (const entry of sorted) sectionEl.append(entry.card);
      activeTriageSection = sectionEl;
      desk.append(sectionEl);
    };
    const applyOrderMode = mode => {
      currentOrderMode = mode;
      if (mode === 'triage' && triageUnlocked) {
        mountTriageOrder();
        setOrderStatus('triage');
      } else {
        mountSourceOrder();
        setOrderStatus('source');
      }
    };
    applyOrderModeToDesk = applyOrderMode;
    applyOrderMode(currentOrderMode);
    container.append(desk);

    const runAction = task => {
      if (typeof options.perform === 'function') {
        options.perform(task);
        return;
      }
      const statusProxy = {
        set textContent(value) { options.onStatus?.(value); },
        get textContent() { return ''; },
      };
      void Promise.resolve(task(statusProxy));
    };
    const isCurrent = () => (typeof options.isCurrent === 'function' ? options.isCurrent() : true);
    const readSelection = () => ({
      reviewerRole: reviewer.value.trim(),
      items: cards.filter(card => card.selected.checked).map(card => card.read()),
    });
    const prepare = button('Preview discovery selection', () => runAction(async status => {
      clearPreview();
      const reviewedVersion = version;
      const edits = readSelection();
      if (!edits.items.length || !edits.reviewerRole) {
        status.textContent = 'Select proposals and enter the reviewer role.';
        return;
      }
      const result = await options.onPreview?.(edits);
      const current = () => isCurrent() && reviewedVersion === version;
      if (!current()) return;
      if (!result?.ok) {
        status.textContent = 'Review the required fields, linked proposals, and source evidence for your selection.';
        return;
      }
      for (const row of result.items) {
        const record = element('section');
        record.append(element('h4', proposalLabels[row.kind] + ' ' + row.proposalId + ' · ' + row.label),
          element('p', row.originalText), ...(row.edited ? [element('p', row.text)] : []));
        const names = {
          questionId: 'Confirmed question', questionProposalId: 'Selected question', responseId: 'Source response',
          responseIds: 'Source responses', responseProposalId: 'Selected response', responseProposalIds: 'Selected responses',
          respondentRole: 'Respondent role', respondentRef: 'Respondent reference', ownerRole: 'Owner role', condition: 'Condition',
          reported: 'Reported response confirmed',
        };
        for (const [key, value] of Object.entries(row.reviewedFields ?? {})) {
          record.append(element('p', names[key] + ' · ' + (Array.isArray(value) ? value.join(', ') : value === true ? 'Yes' : value)));
        }
        for (const citation of row.citations) record.append(cite(citation));
        if (!row.citations.length) record.append(element('p', 'No source evidence.'));
        previewBox.append(record);
      }
      const resultHandle = result.handle;
      previewBox.append(button('Commit reviewed discovery selection', () => runAction(async message => {
        if (!current()) return;
        clearPreview();
        const committed = await options.onCommit?.(resultHandle);
        if (committed?.ok) {
          container.replaceChildren();
          message.textContent = 'Reviewed discovery records saved in the draft.';
        } else {
          message.textContent = committed?.uncertain ? 'The outcome is uncertain. Inspect the current session before retrying.'
            : 'Workbench refused the selection. Review the current draft.';
        }
      })));
      status.textContent = 'Review the final text, labels, and citations before committing.';
    }));
    const rejectProposals = button('Reject all proposals', () => {
      options.onReject?.();
    });
    const footer = element('div');
    footer.className = 'bp-discovery-footer';
    footer.append(label('Discovery reviewer role', reviewer), prepare, ' ', rejectProposals);
    container.append(footer, previewBox);
    return { groups, readSelection, cards };
  }
  function mount(root, token, commitEvidenceRepair, acceptAiMapping, commitAiSelection, commitAiVerification, commitAiContradiction, options = {}) {
    let settings;
    let activeSession;
    let activeDesign;
    let consentStamp = '';
    let evidenceStamp = '';
    let evidenceGeneration = 0;
    let mappingStamp = '';
    let mappingSequence = 0;
    let mappingPreview;
    let consentGrantedFeatures = new Set();
    let consentGrantRoles = new Set();
    let consentGrantedDetails = new Map();
    let consentBaseStamp = '';
    let consentScreenerGen;
    let activeDrawerTask = null;
    let activeDrawerOptions = null;
    let activeDrawerSessionId = null;
    let drawerReturnFocus = null;
    let lastDrawerSignature = '';
    let switchingSession = false;
    let pendingConsent = null;
    let verificationStamp = '';
    let verificationSequence = 0;
    let openVerificationSeq = 0;
    let pendingVerificationPreview = null;
    let verificationFindingsList = [];
    let verificationFindingsPromise = null;
    let verificationConsentVersion = 0;
    let questionStamp = '';
    let questionSequence = 0;
    let questionListing = 0;
    let questionAnswerId;
    let discoveryStamp = '';
    let discoverySequence = 0;
    let discoveryListVersion = 0;
    let discoveryPreview;
    let approvedDiscovery;
    let discoveryAuthority = '';
    let discoveryRun;
    let discoveryLaunch;
    let contradictionStamp = '';
    let contradictionSequence = 0;
    let contradictionPreview = null;
    let busy = false;
    function technicalDetails(summaryText, ...nodes) {
      const details = element('details');
      details.className = 'bp-tech-details';
      details.append(element('summary', summaryText), ...nodes);
      return details;
    }
    function aiStepsBar() {
      const steps = element('p', 'Workflow: 1. Preview \u2192 2. Approve & send \u2192 3. Review & apply (or reject)');
      steps.className = 'bp-ai-steps';
      return steps;
    }
    function resolveMappingLabel(doc, row) {
      if (row?.name && String(row.name).trim()) return String(row.name).trim();
      const objects = doc?.technical?.objects ?? [];
      const src = objects.find(o => o.id === row?.sourceObjectId)?.apiObject?.trim();
      const dst = objects.find(o => o.id === row?.targetObjectId)?.apiObject?.trim();
      if (src && dst) return `${src} \u2192 ${dst}`;
      return row?.id ?? '';
    }
    const mappingPanel = element('fieldset');
    mappingPanel.hidden = true;
    const mappingDraft = select('mappingDraft', [], 'Choose a bound mapping');
    const mappingOptions = element('div');
    const mappingReview = element('div');
    const mappingSummary = element('p');
    mappingSummary.hidden = true;
    const mappingBody = element('pre');
    mappingBody.id = 'ai-mapping-preview-body';
    mappingBody.hidden = true;
    const mappingDigest = element('p');
    const mappingTech = technicalDetails('Inspect exact wire request & SHA-256 digest', mappingDigest, mappingBody);
    mappingTech.hidden = true;
    const mappingStatus = element('p');
    mappingStatus.id = 'ai-mapping-status';
    mappingStatus.setAttribute('role', 'status');
    const prepareMapping = button('Preview live mapping request', () => void previewMapping());
    prepareMapping.disabled = true;
    const sendMapping = button('Send approved mapping request', () => void dispatchMapping());
    sendMapping.disabled = true;
    const mappingNextStep = element('p', 'Choose a bound mapping above to enable preview.');
    mappingNextStep.id = 'ai-mapping-next-step';
    mappingNextStep.className = 'bp-hint';
    const syncMappingNextStep = () => {
      if (prepareMapping.disabled) {
        mappingNextStep.textContent = 'Choose a bound mapping and configure a generator key (or local endpoint) to enable preview.';
      } else if (sendMapping.disabled) {
        mappingNextStep.textContent = 'Preview the mapping request above first to enable sending.';
      } else {
        mappingNextStep.textContent = 'Exact request previewed; ready to send the approved mapping request.';
      }
    };
    mappingPanel.append(element('legend', 'Live mapping suggestions'), aiStepsBar(), label('Mapping draft', mappingDraft),
      mappingOptions, prepareMapping, mappingReview, mappingSummary, mappingTech, sendMapping, mappingNextStep, mappingStatus);
    get(root, 'ai-consent').after(mappingPanel);
    const hideProbes = () => get(root, 'ai-probes').replaceChildren();
    const discovery = element('fieldset');
    discovery.hidden = true;
    const files = input('file', 'discoveryFiles', { multiple: true });
    const sources = element('div');
    sources.id = 'ai-discovery-sources';
    const questions = element('div');
    const extraction = element('pre');
    extraction.hidden = true;
    const disclosure = element('div');
    const discoveryDigest = element('p');
    discoveryDigest.id = 'ai-discovery-digest';
    const discoveryTech = technicalDetails('Inspect manifest SHA-256 digest', discoveryDigest);
    discoveryTech.hidden = true;
    const discoveryStatus = element('p');
    discoveryStatus.id = 'ai-discovery-status';
    discoveryStatus.setAttribute('role', 'status');
    const previewButton = button('Preview discovery manifest', () => void previewDiscovery());
    const approveButton = button('Approve discovery manifest', () => void approveDiscovery());
    approveButton.disabled = true;
    const startRun = button('Start approved discovery run', () => void launchDiscovery());
    const cancelRun = button('Cancel discovery run', () => void cancelDiscovery());
    const runReview = element('div');
    startRun.disabled = true;
    cancelRun.disabled = true;
    const discoveryNextStep = element('p', 'Preview the discovery manifest above first to enable approval.');
    discoveryNextStep.id = 'ai-discovery-next-step';
    discoveryNextStep.className = 'bp-hint';
    const syncDiscoveryNextStep = () => {
      if (!approveButton.disabled) {
        discoveryNextStep.textContent = 'Review the disclosure above, then approve the discovery manifest.';
      } else if (approvedDiscovery && !startRun.disabled) {
        discoveryNextStep.textContent = 'Manifest approved; ready to start the discovery run.';
      } else if (approvedDiscovery && startRun.disabled) {
        discoveryNextStep.textContent = 'Discovery run is in progress.';
      } else {
        discoveryNextStep.textContent = 'Preview the discovery manifest above first to enable approval.';
      }
    };
    const runActions = element('div');
    runActions.className = 'bp-finish-actions';
    runActions.append(approveButton, startRun, cancelRun);
    discovery.className = 'bp-discovery-intake';
    discovery.append(element('legend', 'Discovery intake'), aiStepsBar(), label('Discovery files', files),
      button('Stage discovery files', () => void stageDiscovery()), sources, extraction, questions,
      previewButton, discoveryTech, disclosure, runActions, discoveryNextStep, discoveryStatus, runReview);
    get(root, 'discovery-heading')?.parentElement?.append(discovery);
    const verification = element('fieldset');
    verification.hidden = true;
    const finding = select('verificationFinding', [], 'Choose a finding');
    const commercial = input('checkbox', 'verificationCommercial');
    const quotes = input('checkbox', 'verificationQuotes');
    const verificationStatus = element('p');
    verificationStatus.id = 'ai-verification-status';
    verificationStatus.setAttribute('role', 'status');
    const verificationReview = element('div');
    const prepareVerification = button('Preview verification request', () => previewVerification());
    prepareVerification.disabled = true;
    const verificationNextStep = element('p', 'Choose a readiness finding above to enable preview.');
    verificationNextStep.id = 'ai-verification-next-step';
    verificationNextStep.className = 'bp-hint';
    const syncVerificationNextStep = () => {
      verificationNextStep.textContent = prepareVerification.disabled
        ? 'Choose a readiness finding above to enable preview.'
        : 'Preview the verification request above to inspect the disclosure before sending.';
    };
    verification.append(element('legend', 'Verification help'), aiStepsBar(), label('Readiness finding', finding),
      label('Include commercial fields and detailed finding wording', commercial), label('Include accepted quotes', quotes),
      prepareVerification, verificationNextStep, verificationStatus, verificationReview);
    mappingPanel.after(verification);
    const questionPanel = element('fieldset');
    questionPanel.hidden = true;
    const defaultQuestion = 'What evidence supports the requirements?';
    const questionText = Object.assign(element('textarea'), { name: 'engagementQuestion', rows: 3, maxLength: 2000, value: defaultQuestion });
    const questionPrivate = input('checkbox', 'questionPrivate');
    const questionQuotes = input('checkbox', 'questionQuotes');
    const questionUsePassages = input('checkbox', 'questionUsePassages');
    const questionSource = select('questionSource', [], 'Choose a staged file');
    const questionPassages = element('div');
    const questionPageControls = element('div');
    const questionPassageControls = element('div');
    questionPassageControls.hidden = true;
    const questionStatus = element('p');
    questionStatus.id = 'ai-question-status';
    questionStatus.setAttribute('role', 'status');
    const questionReview = element('div');
    const questionKept = element('div');
    const keptQuestions = new Map();
    const tickedQuestionPassages = new Set();
    const questionCount = element('p');
    const prepareQuestion = button('Preview question request', () => previewQuestion());
    const questionNextStep = element('p', '');
    questionNextStep.id = 'ai-question-next-step';
    questionNextStep.className = 'bp-hint';
    questionPassageControls.append(label('Staged file', questionSource), button('Refresh staged files', refreshQuestionSources),
      questionPassages, questionPageControls, questionCount, button('Clear selected passages', () => {
        tickedQuestionPassages.clear();
        for (const choice of questionPassages.querySelectorAll('input')) choice.checked = false;
        clearQuestionReview();
      }));
    questionPanel.append(element('legend', 'Engagement Q&A'), aiStepsBar(), label('Question', questionText),
      label('Include private question text and commercial fields', questionPrivate),
      label('Include accepted quotes', questionQuotes), label('Include selected source passages', questionUsePassages),
      questionPassageControls, prepareQuestion, questionNextStep, questionStatus, questionReview, questionKept);
    verification.after(questionPanel);
    let contradictionPanel = null;
    let contradictionStatus = null;
    let contradictionReview = null;
    let contradictionSendButton = null;
    let contradictionPreviewDetails = null;
    let contradictionPager = null;
    let contradictionOffset = 0;
    let contradictionNextOffset = null;
    let contradictionHasMore = false;
    const contradictionBatchSize = 12;
    function renderContradictionPager() {
      if (!contradictionPager) return;
      contradictionPager.replaceChildren();
      if (contradictionOffset > 0) {
        contradictionPager.append(button('Previous pair batch', () => void previewContradictions(undefined, Math.max(0, contradictionOffset - contradictionBatchSize))));
      }
      if (contradictionHasMore && contradictionNextOffset !== null) {
        if (contradictionPager.childNodes.length) contradictionPager.append(' ');
        contradictionPager.append(button('Next pair batch', () => void previewContradictions(undefined, contradictionNextOffset)));
      }
    }
    async function refreshContradictionPagerMetadata(session, batchOffset, sequence) {
      try {
        const meta = await post('contradictions/pairs', {
          offset: batchOffset,
          limit: contradictionBatchSize,
          metadataOnly: true,
        }, session, false);
        if (sequence !== contradictionSequence) return;
        if (meta && meta.ok) {
          contradictionOffset = meta.offset ?? batchOffset;
          contradictionNextOffset = meta.nextOffset ?? null;
          contradictionHasMore = Boolean(meta.hasMore);
          renderContradictionPager();
        }
      } catch {
        if (sequence === contradictionSequence) renderContradictionPager();
      }
    }
    if (contradictionScreenEnabled()) {
      contradictionPanel = element('fieldset');
      contradictionPanel.id = 'ai-contradiction-screen';
      contradictionPanel.hidden = true;
      contradictionStatus = element('p');
      contradictionStatus.id = 'ai-contradiction-status';
      contradictionStatus.setAttribute('role', 'status');
      contradictionReview = element('div');
      contradictionReview.id = 'ai-contradiction-review';
      contradictionPreviewDetails = element('div');
      contradictionPreviewDetails.id = 'ai-contradiction-preview';
      contradictionPager = element('p');
      contradictionPager.id = 'ai-contradiction-pager';
      const prepareContradiction = button('Preview contradiction screening', () => {
        contradictionOffset = 0;
        contradictionNextOffset = null;
        contradictionHasMore = false;
        void previewContradictions();
      });
      contradictionSendButton = button('Send approved contradiction screening', () => void dispatchContradictions());
      contradictionSendButton.disabled = true;
      const rubricNote = element('p', 'Different dates or environments may explain a difference without contradiction; classify those cases as different_scope rather than conflicting.');
      rubricNote.className = 'bp-hint';
      const custodyNote = element('p', 'Proposals open contradictions for human review only. Resolving a contradiction still requires a human resolution statement, rationale, and responsible role.');
      custodyNote.className = 'bp-hint';
      contradictionPanel.append(
        element('legend', 'Contradiction pair screening'),
        aiStepsBar(),
        rubricNote,
        custodyNote,
        prepareContradiction,
        ' ',
        contradictionSendButton,
        contradictionPager,
        contradictionPreviewDetails,
        contradictionStatus,
        contradictionReview,
      );
      questionPanel.after(contradictionPanel);
    }
    function clearContradictionPanel(message = '') {
      if (!contradictionPanel) return;
      contradictionSequence++;
      contradictionPreview = null;
      contradictionSendButton.disabled = true;
      contradictionPager.replaceChildren();
      contradictionPreviewDetails.replaceChildren();
      contradictionReview.replaceChildren();
      contradictionStatus.textContent = message;
    }
    function observeContradictions() {
      if (!contradictionPanel) return;
      const session = activeSession;
      const eligible = Boolean(settings?.enabled && settings.generator && session?.document && session.aiIdentifiersEligible !== false);
      const stamp = eligible ? JSON.stringify([consentStamp, session.snapshot?.digest, session.document.revision?.number]) : '';
      if (stamp === contradictionStamp) return;
      const stale = Boolean(contradictionPreview || contradictionReview.childElementCount > 0);
      contradictionStamp = stamp;
      contradictionOffset = 0;
      contradictionNextOffset = null;
      contradictionHasMore = false;
      contradictionPanel.hidden = !eligible;
      clearContradictionPanel(stale ? 'The draft or AI settings changed. Preview contradiction screening again.' : '');
    }
    function previewContradictions(confirmationHandle, requestedOffset = contradictionOffset) {
      if (!contradictionPanel || !activeSession || busy) return;
      const session = activeSession;
      const sequence = ++contradictionSequence;
      const batchOffset = Math.max(0, Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0);
      void perform('ai-contradiction-status', async status => {
        contradictionPreview = null;
        contradictionOffset = batchOffset;
        contradictionSendButton.disabled = true;
        contradictionPreviewDetails.replaceChildren();
        contradictionReview.replaceChildren();
        renderContradictionPager();
        const body = { offset: batchOffset, limit: contradictionBatchSize, ...(confirmationHandle ? { confirmationHandle } : {}) };
        let result;
        try {
          result = await post('contradictions/preview', body, session, false);
        } catch (error) {
          await refreshContradictionPagerMetadata(session, batchOffset, sequence);
          throw error;
        }
        if (sequence !== contradictionSequence) return;
        if (result.code === 'contradiction_uncalibrated') {
          await refreshContradictionPagerMetadata(session, batchOffset, sequence);
          status.textContent = 'Selected model is not calibrated for contradiction screening.';
          return;
        }
        if (result.code === 'confirm_false_positive') {
          await refreshContradictionPagerMetadata(session, batchOffset, sequence);
          if (sequence !== contradictionSequence) return;
          const matchList = element('ul');
          for (const match of result.matches ?? []) {
            const parts = [];
            if (Number.isInteger(match.pairIndex)) parts.push(`Pair #${match.pairIndex}`);
            if (match.questionRef) parts.push(match.questionRef);
            if (match.field) parts.push(match.field);
            parts.push(match.category);
            matchList.append(element('li', parts.join(' · ')));
          }
          const confirm = button('Continue after reviewing flagged pattern', () => previewContradictions(result.confirmationHandle, batchOffset));
          contradictionPreviewDetails.replaceChildren(
            element('p', 'A pattern matched in the candidate response pair text. Review each flagged location and category before continuing.'),
            matchList,
            confirm,
          );
          status.textContent = 'Review flagged pattern before previewing contradiction screening.';
          return;
        }
        if (result.code === 'no_eligible_pairs') {
          await refreshContradictionPagerMetadata(session, batchOffset, sequence);
          status.textContent = 'No eligible response pairs available for contradiction screening.';
          return;
        }
        if (!result.ok) {
          await refreshContradictionPagerMetadata(session, batchOffset, sequence);
          throw new Error('Workbench refused the request.');
        }
        contradictionPreview = result;
        contradictionOffset = result.offset ?? batchOffset;
        contradictionNextOffset = result.nextOffset ?? null;
        contradictionHasMore = Boolean(result.hasMore);
        renderContradictionPager();
        contradictionSendButton.disabled = false;
        const rangeText = result.pairCount > 0
          ? `Pairs ${contradictionOffset + 1}–${contradictionOffset + result.pairCount}${contradictionHasMore ? ' (more available)' : ''}`
          : `${result.pairCount} candidate pair(s)`;
        const summary = element('p', `${rangeText} · Recipient: ${destinationText(result.recipient)} (${result.role}) · Rubric v${result.rubricVersion}`);
        const details = technicalDetails(
          'Inspect exact wire requests & SHA-256 manifest digest',
          element('p', 'Manifest SHA-256 ' + result.digest),
          element('p', 'Rubric SHA-256 ' + result.rubricDigest),
          element('pre', JSON.stringify(result.pairs.map(p => ({ pairId: p.pairId, sha256: p.sha256, body: p.body })), null, 2)),
        );
        contradictionPreviewDetails.replaceChildren(summary, details);
        status.textContent = 'Review the manifest disclosure before sending.';
      });
    }
    function dispatchContradictions() {
      if (!contradictionPanel || !activeSession || !contradictionPreview || busy) return;
      const session = activeSession;
      const staged = contradictionPreview;
      const sequence = ++contradictionSequence;
      void perform('ai-contradiction-status', async status => {
        contradictionPreview = null;
        contradictionSendButton.disabled = true;
        contradictionReview.replaceChildren();
        const result = await post('contradictions/dispatch', { handle: staged.handle, digest: staged.digest }, session);
        if (sequence !== contradictionSequence) return;
        const summaryList = element('ul');
        for (const pair of result.screenedPairs ?? []) {
          const text = pair.status === 'screened'
            ? `${pair.questionRef} (${pair.pairId}): ${pair.label}`
            : `${pair.questionRef} (${pair.pairId}): unavailable`;
          summaryList.append(element('li', text));
        }
        const proposals = result.proposals ?? [];
        if (!proposals.length) {
          contradictionReview.replaceChildren(summaryList, element('p', 'No conflicting response pairs proposed.'));
          status.textContent = 'Contradiction screening complete. No open contradictions proposed.';
          return;
        }
        const proposalRows = [];
        const list = element('div');
        for (const proposal of proposals) {
          const card = element('fieldset');
          const checkbox = input('checkbox', 'contradictionProposal', { value: proposal.proposalId });
          checkbox.checked = false;
          const explanation = Object.assign(element('textarea'), {
            name: 'contradictionExplanation', rows: 2, maxLength: 500, value: proposal.explanation,
          });
          card.append(
            element('legend', `Proposed open contradiction · ${proposal.questionRef} (${proposal.pairId})`),
            label('Select to open this contradiction for review', checkbox),
            label('Recorded explanation', explanation),
          );
          proposalRows.push({ proposal, checkbox, explanation });
          list.append(card);
        }
        const reviewer = input('text', 'contradictionReviewerRole', {
          maxLength: 200, value: session.document?.context?.responsibleStaffRole ?? '',
        });
        const gate2Preview = element('div');
        let selectionVersion = 0;
        const invalidateSelection = () => { selectionVersion++; gate2Preview.replaceChildren(); };
        for (const row of proposalRows) {
          row.checkbox.addEventListener('change', invalidateSelection);
          row.explanation.addEventListener('input', invalidateSelection);
        }
        reviewer.addEventListener('input', invalidateSelection);
        const previewSelectionBtn = button('Preview selected open contradictions', () => void perform('ai-contradiction-status', async message => {
          gate2Preview.replaceChildren();
          const chosen = proposalRows.filter(row => row.checkbox.checked).map(row => ({
            proposalId: row.proposal.proposalId,
            explanation: row.explanation.value.trim(),
          }));
          const reviewerRole = reviewer.value.trim();
          if (!chosen.length || !reviewerRole) {
            message.textContent = 'Select at least one proposed open contradiction and enter the recorded reviewer role.';
            return;
          }
          const version = selectionVersion;
          const preview = await post('contradictions/selection/preview', {
            reviewId: result.reviewId, reviewerRole, items: chosen,
          }, session);
          if (sequence !== contradictionSequence || version !== selectionVersion) return;
          const commitBtn = button('Commit selected open contradictions', () => void perform('ai-contradiction-status', async commitMessage => {
            if (sequence !== contradictionSequence || version !== selectionVersion) return;
            gate2Preview.replaceChildren();
            const committed = await commitAiContradiction(preview.handle, session.snapshot);
            commitMessage.textContent = committed.ok
              ? 'Selected open contradictions recorded for human resolution.'
              : committed.uncertain
                ? 'The commit outcome is uncertain. Check the server session before trying again.'
                : 'Workbench refused the commit. Review pending edits and preview again.';
          }));
          commitBtn.className = 'bp-primary';
          gate2Preview.append(
            element('p', `Ready to open ${preview.items.length} contradiction(s) as state=open (never resolved).`),
            technicalDetails('Inspect open contradiction preview JSON', element('pre', JSON.stringify(preview.items, null, 2))),
            ...(preview.baselineWillStale ? [element('p', 'The frozen baseline will become stale.')] : []),
            commitBtn,
          );
          message.textContent = 'Review the selected open contradictions before committing.';
        }));
        const rejectBtn = button('Discard contradiction proposals', () => {
          clearContradictionPanel('Contradiction proposals discarded.');
        });
        contradictionReview.replaceChildren(
          summaryList,
          list,
          label('Recorded reviewer role', reviewer),
          previewSelectionBtn,
          ' ',
          rejectBtn,
          gate2Preview,
        );
        status.textContent = `Screening complete: ${proposals.length} open contradiction proposal(s) start unchecked for human review.`;
      });
    }
    const savedDiscovery = element('div');
    const savedQuestions = element('div');
    const savedContradictions = element('div');
    get(root, 'ai-mapping-attributions').after(savedDiscovery, savedQuestions, savedContradictions);
    const localReleaseTriageOn = localReleaseTriageMetaEnabled();
    let triageStamp = '';
    let triageSequence = 0;
    let triagePanel;
    let triageAttestation;
    let triagePreviewButton;
    let triageStatus;
    let triageReview;
    if (localReleaseTriageOn) {
      triagePanel = element('section');
      triagePanel.id = 'external-sensitivity-panel';
      triagePanel.className = 'bp-sensitivity-panel';
      triagePanel.hidden = true;
      triagePanel.setAttribute('aria-labelledby', 'external-sensitivity-heading');
      const triageHeading = element('h4', 'Local pre-flight sensitivity triage (pilot)');
      triageHeading.id = 'external-sensitivity-heading';
      triageAttestation = element('p', '');
      triageAttestation.id = 'external-sensitivity-attestation';
      triageAttestation.className = 'bp-hint';
      triagePreviewButton = button('Preview local sensitivity scan', () => previewExternalSensitivity());
      triagePreviewButton.id = 'external-sensitivity-preview';
      triagePreviewButton.disabled = true;
      triageStatus = element('p', '');
      triageStatus.id = 'external-sensitivity-status';
      triageStatus.setAttribute('role', 'status');
      triageStatus.setAttribute('aria-live', 'polite');
      triageReview = element('div');
      triageReview.id = 'external-sensitivity-review';
      triagePanel.append(triageHeading, triageAttestation, triagePreviewButton, triageStatus, triageReview);
      const externalReviewCard = get(root, 'external-review-card');
      if (externalReviewCard) externalReviewCard.append(triagePanel);
    }
    function clearExternalSensitivity(message = '') {
      if (!localReleaseTriageOn || !triageReview || !triageStatus) return;
      triageSequence++;
      triageReview.replaceChildren();
      triageStatus.textContent = message;
    }
    function selectedBaselineId() {
      return typeof options.getSelectedBaselineId === 'function' ? options.getSelectedBaselineId() : '';
    }
    function observeExternalSensitivity() {
      if (!localReleaseTriageOn || !triagePanel || !triageAttestation || !triagePreviewButton) return;
      const session = activeSession;
      const available = settings?.localReleaseTriageAvailable === true && !!session?.document && session.aiIdentifiersEligible !== false;
      triagePanel.hidden = !available;
      if (!available) {
        triageStamp = '';
        triagePreviewButton.disabled = true;
        clearExternalSensitivity();
        return;
      }
      const baselineId = selectedBaselineId();
      const generator = settings?.generator;
      const localGenerator = Boolean(settings?.enabled && generator && generator.destinationClass === 'local');
      const stamp = JSON.stringify([
        consentStamp,
        verificationConsentVersion,
        baselineId,
        settings?.enabled,
        generator?.generation,
        generator?.destinationClass,
      ]);
      if (stamp !== triageStamp) {
        const hadReview = triageReview.childElementCount > 0;
        triageStamp = stamp;
        clearExternalSensitivity(hadReview ? 'The selected baseline, session, or AI settings changed. Preview a new local scan.' : '');
      }
      if (!settings?.enabled || !generator) {
        triageAttestation.textContent = 'Enable AI and configure a local generator (127.0.0.1 or localhost) in AI settings to run local pre-flight triage.';
        triagePreviewButton.disabled = true;
        return;
      }
      if (!localGenerator) {
        triageAttestation.textContent = 'External sensitivity triage requires a local endpoint (127.0.0.1 or localhost). Remote endpoints are unconditionally refused pre-dispatch.';
        triagePreviewButton.disabled = true;
        return;
      }
      triageAttestation.textContent = 'Local endpoint only. Non-forwarding confirmation is an operator attestation and is not proof that the local server does not forward requests.';
      triagePreviewButton.disabled = !baselineId;
    }
    function renderExternalSensitivityResult(review) {
      if (!triageReview || !triageStatus) return;
      triageReview.replaceChildren();
      if (!review?.allowed) {
        triageStatus.textContent = 'The local AI response could not be validated. Manual inspection of rendered files is still required.';
        return;
      }
      if (review.status === 'quiet' || !Array.isArray(review.findings) || review.findings.length === 0) {
        const quiet = element('p', review.message || 'No flags raised \u2014 manual inspection of rendered files is still required');
        quiet.className = 'bp-sensitivity-quiet';
        triageReview.append(quiet);
        triageStatus.textContent = quiet.textContent;
        return;
      }
      triageStatus.textContent = review.message;
      const list = element('ul');
      list.className = 'bp-sensitivity-list';
      for (const finding of review.findings) {
        const item = element('li');
        item.className = 'bp-sensitivity-item';
        const title = element('p', `${finding.externalAlias} · ${finding.recordType} · ${finding.field} · ${finding.category}`);
        const excerpt = element('p', `Excerpt: ${finding.excerpt}`);
        const rationale = element('p', finding.rationale);
        const bindingNote = element('p', `Bound to baseline ${finding.baselineId} · digest ${finding.audienceProjectionDigest.slice(0, 12)} · alias ${finding.externalAlias}`);
        bindingNote.className = 'bp-sensitivity-meta';
        const itemStatus = element('p', '');
        itemStatus.className = 'bp-sensitivity-meta';
        const keepPrivateButton = button('Keep private', () => {
          if (typeof options.keepExternalSensitivityPrivate !== 'function') return;
          void perform('external-sensitivity-status', async status => {
            keepPrivateButton.disabled = true;
            const res = await options.keepExternalSensitivityPrivate({
              baselineId: finding.baselineId,
              baselineRef: review.baselineRef,
              audienceProjectionDigest: finding.audienceProjectionDigest,
              externalAlias: finding.externalAlias,
            });
            if (res?.ok) {
              itemStatus.textContent = 'Kept private in draft (shareable: false). Freeze a new baseline and re-select audience before generating a new External ZIP.';
              status.textContent = 'Item kept private in the draft. Freeze a new baseline and re-select audience before generating a new External ZIP.';
              return;
            }
            keepPrivateButton.disabled = false;
            status.textContent = res?.needsEdits
              ? 'Apply or discard pending edits before keeping this item private.'
              : res?.evidencePresent
                ? 'Clear reviewed mapping and contract evidence before editing sharing status.'
                : res?.error === 'already_private'
                  ? 'This item is already marked private in the current draft. Freeze a new baseline before generating a new External ZIP.'
                  : res?.error === 'draft_content_changed'
                    ? 'The draft text changed after this scan. Freeze a new baseline and run a fresh scan before using Keep private.'
                    : res?.error === 'draft_record_inactive'
                      ? 'This record is no longer active in the current draft.'
                      : 'Could not update sharing status. Recheck the current draft and retry.';
          });
        });
        item.append(title, excerpt, rationale, bindingNote, keepPrivateButton, itemStatus);
        list.append(item);
      }
      triageReview.append(list);
    }
    function previewExternalSensitivity(confirmationHandle) {
      if (!localReleaseTriageOn || !triagePanel || !triageReview || !triageStatus) return;
      const session = activeSession;
      const baselineId = selectedBaselineId();
      if (!session || !baselineId) return;
      clearExternalSensitivity();
      const sequence = triageSequence;
      const current = () => sequence === triageSequence && !triagePanel.hidden;
      const requestBody = {
        baselineId,
        ...(confirmationHandle ? { confirmationHandle } : {}),
      };
      void perform('external-sensitivity-status', async status => {
        const result = await post('external-sensitivity/preview', requestBody, session, false);
        if (!current()) return;
        if (result.code === 'no_external_items') {
          status.textContent = 'The selected frozen baseline has no shareable External items to scan.';
          return;
        }
        if (result.code === 'confirm_false_positive') {
          status.textContent = 'Possible credentials blocked this local scan preview. Confirm only matches you have checked.';
          for (const match of result.matches) {
            triageReview.append(element('p', match.category.replaceAll('_', ' ') + ' in ' + match.origin));
          }
          triageReview.append(button('Confirm these false positives', () => previewExternalSensitivity(result.confirmationHandle)));
          return;
        }
        if (!result.ok || !result.preview) {
          status.textContent = 'Workbench refused the local sensitivity preview. Check that a local endpoint is configured and External sensitivity triage consent (D2/D3) is granted with non-forwarding confirmed.';
          return;
        }
        const { preview, recipient, baselineRef, audienceProjectionDigest, itemCount, usedD3, localAttestationNotice } = result;
        const send = button('Send approved local sensitivity scan', () => void perform('external-sensitivity-status', async message => {
          if (!current()) return;
          send.disabled = true;
          const dispatched = await post('external-sensitivity/dispatch', { handle: preview.handle, digest: preview.sha256 }, session);
          if (!current()) return;
          renderExternalSensitivityResult(dispatched.review);
          if (!dispatched.review?.allowed) {
            message.textContent = 'The local AI response could not be validated. Manual inspection of rendered files is still required.';
          }
        }));
        send.id = 'external-sensitivity-send';
        triageReview.append(
          element('p', destinationText(recipient)),
          element('p', localAttestationNotice || localForwardingText(recipient.canonicalBaseUrl)),
          element('p', `Guarded External projection for ${baselineRef} (${itemCount} shareable ${itemCount === 1 ? 'item' : 'items'}) · digest ${audienceProjectionDigest.slice(0, 12)}${usedD3 ? ' · includes D3' : ''}`),
          technicalDetails('Inspect exact local scan request & SHA-256 digest',
            element('p', 'SHA-256 ' + preview.sha256), element('pre', preview.body)),
          send,
        );
        status.textContent = 'Review the exact guarded External projection request before sending to your local endpoint.';
      });
    }

    async function postWithStatus(action, body, session) {
      const headers = { 'Content-Type': 'application/json', 'X-Workbench-Token': token };
      let route = '/api/workbench/ai/' + action;
      if (session) {
        headers['X-Workbench-Session'] = session.session.sessionId;
        headers['X-Workbench-Epoch'] = String(session.mutationEpoch);
        route = '/api/workbench/sessions/' + encodeURIComponent(session.session.sessionId) + '/ai/' + action;
      }
      const response = await window.fetch(route, { method: 'POST', headers, body: JSON.stringify(body), credentials: 'same-origin', redirect: 'error' });
      let result = {};
      let bodyReadable = true;
      try { result = await response.json(); } catch { bodyReadable = false; /* empty, non-JSON or interrupted body */ }
      return { ok: response.ok, status: response.status, result, bodyReadable };
    }
    async function post(action, body, session, acknowledgement = true) {
      const { ok, status, result, bodyReadable } = await postWithStatus(action, body, session);
      if (!ok || (acknowledgement && result.ok !== true)) {
        const err = new Error('Workbench refused the request.');
        // A success status whose body could not be read is a transport failure (status 0), not a host refusal,
        // so background polling treats it as transient and retries.
        err.status = ok && !bodyReadable ? 0 : status;
        throw err;
      }
      return result;
    }
    function clearVerification(message = '') {
      verificationSequence++;
      pendingVerificationPreview = null;
      verificationReview.replaceChildren();
      verificationStatus.textContent = message;
      prepareVerification.disabled = !finding.value;
      syncVerificationNextStep();
    }
    function observeVerification() {
      const session = activeSession;
      const eligible = settings?.enabled && settings.generator && session?.document && session.aiIdentifiersEligible !== false;
      const stamp = eligible ? JSON.stringify([consentStamp, session.snapshot?.digest,
        session.technicalEvidenceDigest, session.releaseReview?.technicalChecks, session.releaseReview?.contractValidation]) : '';
      if (stamp === verificationStamp) return;
      const stale = verificationReview.childElementCount > 0;
      verificationStamp = stamp;
      verificationFindingsList = [];
      verificationFindingsPromise = null;
      verification.hidden = !eligible;
      finding.replaceChildren(...select('verificationFinding', [], 'Choose a finding').children);
      clearVerification(stale ? 'The draft or AI settings changed. Preview a new request.' : '');
      if (!eligible) return;
      const consentVersion = verificationConsentVersion;
      verificationFindingsPromise = post('verification/findings', {}, session).then(({ findings, verificationConsented, verificationGrant, documentRevision, snapshotDigest, sessionSnapshotDigest, technicalEvidenceDigest }) => {
        if (stamp !== verificationStamp) return;
        if (consentVersion === verificationConsentVersion) {
          if (verificationConsented === true) {
            consentGrantedFeatures.add('verification');
            if (verificationGrant && typeof verificationGrant === 'object') {
              consentGrantedDetails.set('verification', {
                roles: new Set(Array.isArray(verificationGrant.roles) ? verificationGrant.roles : []),
                dataClasses: new Set(Array.isArray(verificationGrant.dataClasses) ? verificationGrant.dataClasses : []),
                optIns: new Set(Array.isArray(verificationGrant.optIns) ? verificationGrant.optIns : []),
              });
            } else if (!consentGrantedDetails.has('verification')) {
              // Without explicit scope details from the host, only baseline D1 verification authority is known.
              consentGrantedDetails.set('verification', {
                roles: new Set(['generator']),
                dataClasses: new Set(['D1']),
                optIns: new Set(),
              });
            }
          } else if (verificationConsented === false) {
            consentGrantedFeatures.delete('verification');
            consentGrantedDetails.delete('verification');
          }
          if (activeDrawerTask === 'verification') syncTaskReadinessDrawer();
        }
        verificationFindingsList = (findings ?? []).map(row => ({
          ...row,
          snapshotDigest: row.snapshotDigest ?? snapshotDigest,
          sessionSnapshotDigest: row.sessionSnapshotDigest ?? sessionSnapshotDigest ?? null,
          technicalEvidenceDigest: row.technicalEvidenceDigest ?? technicalEvidenceDigest ?? null,
          documentRevision: row.documentRevision ?? documentRevision,
        }));
        finding.replaceChildren(...select('verificationFinding',
          verificationFindingsList.map(row => [row.handle, row.explanation]), 'Choose a finding').children);
        finding.value = '';
        prepareVerification.disabled = !finding.value;
        syncVerificationNextStep();
      }).catch(() => {
        if (stamp === verificationStamp) verificationStatus.textContent = 'Readiness findings are unavailable.';
      });
    }
    function matchVerificationIdentity(identity) {
      if (!identity) return null;
      const canonicalRefs = refs => JSON.stringify((refs ?? []).map(r => [String(r?.type ?? ''), String(r?.id ?? '')]));
      const targetRefs = canonicalRefs(identity.recordRefs);
      return verificationFindingsList.find(row =>
        row.stage === identity.stage
        && row.findingCode === identity.findingCode
        && row.message === identity.message
        && row.nextAction === identity.nextAction
        && Number(row.occurrenceIndex) === Number(identity.occurrenceIndex ?? 0)
        && canonicalRefs(row.recordRefs) === targetRefs,
      ) ?? null;
    }
    async function openVerificationForFinding(identity) {
      if (!activeSession?.document || !identity) return;
      if (activeSession.aiIdentifiersEligible === false) {
        openTaskReadiness('verification');
        mappingStatus.textContent = 'AI assistance is unavailable for engagements containing identifiers outside the supported AI format.';
        return;
      }
      const generator = settings?.generator;
      const canUseGenerator = !!generator && (generator.keyPresent || generator.destinationClass === 'local');
      if (!settings?.enabled || !canUseGenerator) {
        openTaskReadiness('verification', { revealControl: 'settings', verificationOptIns: [] });
        get(root, 'ai-settings-status').textContent = !settings?.enabled || !generator
          ? 'Enable AI and configure a generator above before requesting a finding explanation.'
          : 'Enter a generator API key above before requesting a finding explanation.';
        return;
      }
      const openSeq = ++openVerificationSeq;
      const startStamp = verificationStamp;
      const startSnapshotDigest = identity.sessionSnapshotDigest || activeSession.snapshot?.digest;
      const startEvidenceDigest = identity.technicalEvidenceDigest ?? activeSession.technicalEvidenceDigest ?? null;
      const startRevision = activeSession.document.revision?.number;
      if (verificationFindingsPromise) {
        try { await verificationFindingsPromise; } catch { /* handled via verificationFindingsList check */ }
      }
      if (openSeq !== openVerificationSeq) return;
      if (startStamp !== verificationStamp
        || activeSession?.snapshot?.digest !== startSnapshotDigest
        || (startEvidenceDigest && activeSession?.technicalEvidenceDigest !== startEvidenceDigest)
        || verification.hidden) {
        if (!verification.hidden) {
          verificationStatus.textContent = 'This readiness finding is no longer current. Click Explain again from the updated list.';
        }
        return;
      }
      const readiness = taskReadiness('verification', { verificationOptIns: [] });
      if (!readiness.ready) {
        const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
          ? 'settings'
          : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
        openTaskReadiness('verification', { revealControl: reveal, verificationOptIns: [] });
        if (reveal === 'consent') {
          get(root, 'ai-consent-status').textContent = 'Grant Verification consent (D1) before previewing an explanation request.';
        }
        return;
      }
      closeTaskReadiness();
      const matched = matchVerificationIdentity(identity);
      const staleMatched = !matched
        || (Number.isInteger(matched.documentRevision) && Number.isInteger(startRevision) && matched.documentRevision !== startRevision)
        || (matched.sessionSnapshotDigest && startSnapshotDigest && matched.sessionSnapshotDigest !== startSnapshotDigest)
        || (matched.technicalEvidenceDigest && startEvidenceDigest && matched.technicalEvidenceDigest !== startEvidenceDigest);
      if (staleMatched) {
        verificationStatus.textContent = 'This readiness finding is no longer current. Refresh readiness or select a finding above.';
        verification.scrollIntoView?.({ block: 'center' });
        finding.focus?.();
        return;
      }
      finding.value = matched.handle;
      commercial.checked = false;
      quotes.checked = false;
      clearVerification();
      verification.scrollIntoView?.({ block: 'center' });
      finding.focus?.();
      previewVerification();
    }
    for (const control of [finding, commercial, quotes]) control.addEventListener('change', () => {
      clearVerification();
      if (activeDrawerTask === 'verification') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    function previewVerification(confirmationHandle) {
      const session = activeSession;
      if (!session || !finding.value) return;
      clearVerification();
      const readiness = taskReadiness('verification');
      if (!readiness.ready) {
        const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
          ? 'settings'
          : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
        openTaskReadiness('verification', { revealControl: reveal });
        verificationStatus.textContent = 'Resolve the missing Verification AI prerequisites in the AI readiness drawer before previewing.';
        return;
      }
      closeTaskReadiness();
      if (busy) {
        pendingVerificationPreview = { sequence: verificationSequence, confirmationHandle };
        verificationStatus.textContent = 'Preparing updated verification preview\u2026';
        return;
      }
      const sequence = verificationSequence;
      const current = () => sequence === verificationSequence && !verification.hidden;
      const optIns = [...(commercial.checked ? ['commercialFields'] : []), ...(quotes.checked ? ['acceptedQuotes'] : [])];
      const matchedRow = verificationFindingsList.find(item => item.handle === finding.value);
      const requestBody = matchedRow?.snapshotDigest
        ? {
          findingIdentities: [{
            snapshotDigest: matchedRow.snapshotDigest,
            stage: matchedRow.stage,
            findingCode: matchedRow.findingCode,
            ...(matchedRow.messageSha256 && matchedRow.nextActionSha256
              ? { messageSha256: matchedRow.messageSha256, nextActionSha256: matchedRow.nextActionSha256 }
              : { message: matchedRow.message, nextAction: matchedRow.nextAction }),
            recordRefs: matchedRow.recordRefs,
            occurrenceIndex: matchedRow.occurrenceIndex,
          }],
          optIns,
          ...(confirmationHandle ? { confirmationHandle } : {}),
        }
        : {
          findingIds: [finding.value],
          optIns,
          ...(confirmationHandle ? { confirmationHandle } : {}),
        };
      void perform('ai-verification-status', async status => {
        const result = await post('verification/preview', requestBody, session, false);
        if (!current()) return;
        if (result.code === 'confirm_false_positive') {
          status.textContent = 'Possible credentials blocked this request. Confirm only matches you have checked.';
          for (const match of result.matches) verificationReview.append(element('p',
            match.category.replaceAll('_', ' ') + ' in ' + match.origin));
          verificationReview.append(button('Confirm these false positives', () => previewVerification(result.confirmationHandle)));
          return;
        }
        const { preview, recipient, usedD3 } = result;
        const send = button('Send approved verification request', () => void perform('ai-verification-status', async message => {
          if (!current()) return;
          send.disabled = true;
          const reviewed = await post('verification/dispatch', { handle: preview.handle, digest: preview.sha256 }, session);
          void syncRemainingAllowance();
          if (!current()) return;
          verificationReview.replaceChildren();
          if (!reviewed.item.allowed) {
            message.textContent = 'The AI response could not be reviewed.';
            return;
          }
          renderVerificationAction(session, reviewed, current);
        }));
        verificationReview.append(element('p', 'Generator · ' + destinationText(recipient)),
          element('p', usedD3 ? 'Includes opted-in D3 content.' : 'D1 and authorized D2 only.'),
          technicalDetails('Inspect exact wire request & SHA-256 digest',
            element('p', 'SHA-256 ' + preview.sha256), element('pre', preview.body)),
          send);
      });
    }
    function renderVerificationAction(session, review, current) {
      const { item, reviewId } = review;
      verificationReview.append(element('p', item.explanation));
      for (const citation of item.citations) {
        verificationReview.append(element('p', [citation.role, citation.type, citation.handle,
          citation.visibility === 'withheld' ? 'withheld' : citation.text].filter(Boolean).join(' · ')));
      }
      if (!item.draft) return;
      const isUnknown = item.draft.type === 'unknown';
      const textKey = isUnknown ? 'statement' : 'text';
      const conditionKey = isUnknown ? 'resolutionCondition' : 'condition';
      const draftText = Object.assign(element('textarea'), { value: item.draft[textKey], maxLength: 2000 });
      const owner = input('text', 'verificationOwner', { value: item.draft.ownerRole, maxLength: 200 });
      const condition = input('text', 'verificationCondition', { value: item.draft[conditionKey], maxLength: 2000 });
      const reviewer = input('text', 'verificationReviewer', { maxLength: 200 });
      const previewBox = element('div');
      let editVersion = 0;
      for (const control of [draftText, owner, condition, reviewer]) control.addEventListener('input', () => {
        editVersion++;
        previewBox.replaceChildren();
      });
      const prepare = button('Preview action', () => void perform('ai-verification-status', async status => {
        if (!current()) return;
        const version = editVersion;
        previewBox.replaceChildren();
        const draft = { type: item.draft.type, [textKey]: draftText.value.trim(), ownerRole: owner.value.trim(),
          [conditionKey]: condition.value.trim() };
        const preview = await post('verification/selection/preview', { reviewId, draft, reviewerRole: reviewer.value.trim() }, session);
        if (!current() || version !== editVersion) return;
        previewBox.append(element('p', preview.draft[textKey]), element('p', preview.draft.ownerRole), element('p', preview.draft[conditionKey]));
        if (preview.baselineWillStale) previewBox.append(element('p', 'The frozen baseline will become stale.'));
        previewBox.append(button('Accept reviewed action', () => void perform('ai-verification-status', async message => {
          if (!current() || version !== editVersion) return;
          previewBox.replaceChildren();
          const result = await commitAiVerification(preview.handle, session.snapshot);
          if (result.ok) {
            clearVerification();
            message.textContent = 'Verification action accepted.';
          } else {
            message.textContent = result.uncertain ? 'Check the current session before retrying.'
              : 'The review is unavailable. Preview a new request.';
          }
        })));
        status.textContent = 'Review the exact action before accepting it.';
      }));
      const rejectSuggestion = button('Reject suggestion', () => clearVerification('Verification suggestion rejected.'));
      verificationReview.append(label(isUnknown ? 'Unknown statement' : 'Follow-up text', draftText),
        label('Owner role', owner), label(isUnknown ? 'Resolution condition' : 'Condition', condition),
        label('Reviewer role', reviewer), prepare, ' ', rejectSuggestion, previewBox);
    }
    function updateQuestionControls() {
      questionCount.textContent = tickedQuestionPassages.size ? tickedQuestionPassages.size + ' selected passages' : '';
      prepareQuestion.disabled = !questionText.value.trim() || tickedQuestionPassages.size > 16;
      questionNextStep.textContent = !questionText.value.trim()
        ? 'Enter a question above to enable preview.'
        : tickedQuestionPassages.size > 16
          ? 'Select at most 16 passages to enable preview.'
          : 'Preview the request above to inspect the disclosure before sending.';
    }

    function clearQuestionReview() {
      questionSequence++;
      questionAnswerId = undefined;
      questionReview.replaceChildren();
      questionStatus.textContent = '';
      updateQuestionControls();
    }

    function clearQuestionAuthorization() {
      questionListing++;
      keptQuestions.clear();
      renderKeptQuestions();
      clearQuestionReview();
      questionPassageControls.hidden = !questionUsePassages.checked;
    }

    function resetQuestionPanel() {
      questionListing++;
      questionText.value = defaultQuestion;
      for (const choice of [questionPrivate, questionQuotes, questionUsePassages]) choice.checked = false;
      questionPassageControls.hidden = true;
      questionSource.replaceChildren(...select('questionSource', [], 'Choose a staged file').children);
      questionPassages.replaceChildren();
      questionPageControls.replaceChildren();
      tickedQuestionPassages.clear();
      keptQuestions.clear();
      renderKeptQuestions();
      clearQuestionReview();
    }

    function observeQuestion() {
      const session = activeSession;
      const eligible = settings?.enabled && settings.generator && session?.document && session.aiIdentifiersEligible !== false;
      const stamp = eligible ? JSON.stringify([consentStamp, session.snapshot?.digest,
        session.technicalEvidenceDigest, session.releaseReview?.technicalChecks, session.releaseReview?.contractValidation]) : '';
      if (stamp === questionStamp) return;
      questionStamp = stamp;
      questionPanel.hidden = !stamp;
      resetQuestionPanel();
    }

    function refreshQuestionSources() {
      const session = activeSession;
      if (!session || !questionUsePassages.checked) return;
      const version = ++questionListing;
      tickedQuestionPassages.clear();
      questionSource.replaceChildren(...select('questionSource', [], 'Choose a staged file').children);
      questionPassages.replaceChildren();
      questionPageControls.replaceChildren();
      clearQuestionReview();
      void perform('ai-question-status', async status => {
        const { sources } = await post('question/passages', {}, session);
        if (version !== questionListing) return;
        questionSource.replaceChildren(...select('questionSource',
          sources.map(source => [source.occurrenceId, source.name]), 'Choose a staged file').children);
        if (!sources.length) status.textContent = 'Stage a file in Discovery intake, then refresh this list.';
      });
    }

    function showQuestionPassages(offset) {
      const session = activeSession;
      const occurrenceId = questionSource.value;
      const version = ++questionListing;
      questionPassages.replaceChildren();
      questionPageControls.replaceChildren();
      if (!session || !occurrenceId || !questionUsePassages.checked) return;
      void perform('ai-question-status', async () => {
        const page = await post('question/passages', { occurrenceId, offset }, session);
        if (version !== questionListing) return;
        for (const passage of page.passages) {
          const choice = input('checkbox', 'questionPassage', { checked: tickedQuestionPassages.has(passage.id) });
          choice.addEventListener('change', () => {
            if (choice.checked) tickedQuestionPassages.add(passage.id);
            else tickedQuestionPassages.delete(passage.id);
            clearQuestionReview();
          });
          questionPassages.append(label(passage.text, choice));
        }
        if (page.previousOffset !== null) questionPageControls.append(button('Previous passages', () => showQuestionPassages(page.previousOffset)));
        if (page.nextOffset !== null) questionPageControls.append(button('Next passages', () => showQuestionPassages(page.nextOffset)));
      });
    }

    questionText.addEventListener('input', () => {
      clearQuestionReview();
      syncTaskTriggers();
      if (activeDrawerTask === 'qa') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    questionPrivate.addEventListener('change', () => {
      clearQuestionReview();
      syncTaskTriggers();
      if (activeDrawerTask === 'qa') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    questionQuotes.addEventListener('change', () => {
      clearQuestionReview();
      syncTaskTriggers();
      if (activeDrawerTask === 'qa') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    questionSource.addEventListener('change', () => showQuestionPassages(0));
    questionUsePassages.addEventListener('change', () => {
      questionPassageControls.hidden = !questionUsePassages.checked;
      if (questionUsePassages.checked) refreshQuestionSources();
      else {
        questionListing++;
        tickedQuestionPassages.clear();
        clearQuestionReview();
      }
      syncTaskTriggers();
      if (activeDrawerTask === 'qa') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });

    function previewQuestion(confirmationHandle) {
      const session = activeSession;
      if (!session || prepareQuestion.disabled) return;
      clearQuestionReview();
      const readiness = taskReadiness('qa');
      if (!readiness.ready) {
        const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
          ? 'settings'
          : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
        openTaskReadiness('qa', { revealControl: reveal });
        questionStatus.textContent = 'Resolve the missing Document Q&A AI prerequisites in the AI readiness drawer before previewing.';
        return;
      }
      closeTaskReadiness();
      const sequence = questionSequence;
      const current = () => sequence === questionSequence && !questionPanel.hidden;
      const optIns = [...(questionPrivate.checked ? ['commercialFields'] : []),
        ...(questionQuotes.checked ? ['acceptedQuotes'] : []), ...(questionUsePassages.checked ? ['sourcePassages'] : [])];
      void perform('ai-question-status', async status => {
        const result = await post('question/preview', {
          question: questionText.value, passageIds: [...tickedQuestionPassages], optIns,
          ...(confirmationHandle ? { confirmationHandle } : {}),
        }, session, false);
        if (!current()) return;
        if (result.code === 'confirm_false_positive') {
          status.textContent = 'Possible credentials blocked this request. Confirm only matches you have checked.';
          for (const match of result.matches) questionReview.append(element('p', match.category.replaceAll('_', ' ') + ' in ' + match.origin));
          questionReview.append(button('Confirm these false positives', () => previewQuestion(result.confirmationHandle)));
          return;
        }
        const { preview, recipient, usedD3 } = result;
        const send = button('Send approved question request', () => void perform('ai-question-status', async message => {
          if (!current()) return;
          send.disabled = true;
          const result = await post('question/dispatch', { handle: preview.handle, digest: preview.sha256 }, session);
          void syncRemainingAllowance();
          if (!current()) return;
          renderQuestionAnswer(session, { ...result, recipient }, current, message);
        }));
        questionReview.append(element('p', 'Generator · ' + destinationText(recipient)),
          element('p', usedD3 ? 'Includes opted-in D3 content.' : 'Authorized D2 only.'),
          technicalDetails('Inspect exact wire request & SHA-256 digest',
            element('p', 'SHA-256 ' + preview.sha256), element('pre', preview.body)),
          send);
      });
    }

    function renderKeptQuestions() {
      questionKept.replaceChildren();
      for (const [answerId, result] of keptQuestions) {
        const title = result.review.answer.slice(0, 70);
        questionKept.append(button(title ? 'Show kept answer: ' + title : 'Show kept answer', () => {
          const session = activeSession;
          if (!session || !keptQuestions.has(answerId)) return;
          clearQuestionReview();
          const sequence = questionSequence;
          renderQuestionAnswer(session, result, () => sequence === questionSequence && !questionPanel.hidden, questionStatus);
        }));
      }
    }

    function renderQuestionAnswer(session, result, current, message) {
      const { answerId, recipient, review } = result;
      questionAnswerId = answerId;
      questionReview.replaceChildren();
      message.textContent = {
        supported: 'Citations refer to the disclosed evidence.',
        partial: 'The model reports partial support. Citations refer to the disclosed evidence.',
        insufficient_evidence: 'Not enough evidence.', unsupported: 'The full answer lacks valid citation support.',
      }[review.status];
      questionReview.append(element('p', 'AI proposal — ' + providers[recipient.kind].label + ' / ' + recipient.requestedModel + ' — not verified'));
      if (review.answer) questionReview.append(element('p', review.answer));
      for (const citation of review.citations) {
        questionReview.append(element('blockquote', [citation.name ?? citation.type, citation.handle, citation.text].join(' · ')));
      }
      if (!answerId) return;
      const keep = button('Keep answer', () => void perform('ai-question-status', async status => {
        if (!current()) return;
        await post('question/keep', { answerId }, session);
        if (!current()) return;
        keptQuestions.set(answerId, result);
        keep.disabled = true;
        renderKeptQuestions();
        status.textContent = 'Answer kept for this session.';
      }));
      keep.disabled = keptQuestions.has(answerId);
      questionReview.append(keep, button('Dismiss answer', () => void perform('ai-question-status', async status => {
        if (!current()) return;
        await post('question/dismiss', { answerId }, session);
        if (!current()) return;
        keptQuestions.delete(answerId);
        renderKeptQuestions();
        clearQuestionReview();
        status.textContent = 'Answer dismissed.';
      })));
      if (review.canAdd) {
        const add = button('Add as follow-up', () => {
          add.disabled = true;
          showQuestionFollowUp(session, answerId, review.answer, current);
        });
        questionReview.append(add);
      } else if (review.followUpUnavailable === 'evidence_too_large') {
        questionReview.append(element('p', 'The citation evidence exceeds the limit for a saved follow-up. Try a narrower question or fewer passages.'));
      } else if (review.followUpUnavailable === 'evidence_unavailable') {
        questionReview.append(element('p', 'The citation details cannot be saved with a follow-up. Review the answer here or write your own follow-up.'));
      } else {
        questionReview.append(element('p', 'Use the Workbench follow-up form to write your own follow-up.'));
      }
    }

    function showQuestionFollowUp(session, answerId, answer, current) {
      const draft = Object.assign(element('textarea'), { name: 'questionFollowUp', rows: 3, maxLength: 2000, value: answer });
      const selection = element('div');
      selection.setAttribute('role', 'group');
      selection.setAttribute('aria-label', 'Follow-up review');
      let draftSequence = 0;
      draft.addEventListener('input', () => { draftSequence++; selection.replaceChildren(); });
      const prepare = button('Preview follow-up', () => void perform('ai-question-status', async status => {
        if (!current()) return;
        const sequence = ++draftSequence;
        selection.replaceChildren();
        const preview = await post('question/follow-up/preview', { answerId, text: draft.value }, session);
        if (!current() || sequence !== draftSequence) return;
        const accept = button('Accept reviewed follow-up', () => void perform('ai-question-status', async message => {
          if (!current() || sequence !== draftSequence) return;
          accept.disabled = true;
          const result = await commitAiSelection(preview.handle, session.snapshot);
          if (result.ok) {
            resetQuestionPanel();
            message.textContent = 'Follow-up accepted.';
          } else {
            message.textContent = result.uncertain ? 'The follow-up outcome is uncertain. Check the session before retrying.'
              : 'The follow-up could not be accepted. Preview it again to review the current evidence.';
          }
        }));
        const { target, generator, consent, citations, context } = preview.evidence;
        selection.append(element('p', 'Follow-up · ' + target.id), element('p', preview.draft.text),
          element('p', preview.draft.ownerRole + ' · ' + preview.draft.condition),
          element('p', 'Generator · ' + destinationText(generator) + ' · ' + generator.match),
          element('p', 'Consent · ' + [consent.authorizer, consent.basis, consent.id,
            consent.usedD3 ? 'Includes opted-in D3 content' : 'Authorized D2 only'].join(' · ')));
        const location = item => [item.source.memberPath ?? item.source.name, item.source.occurrenceId,
          item.xmlDisplayPath ?? JSON.stringify(item.anchor), 'Characters ' + item.start + '–' + item.end].join(' · ');
        for (const citation of citations) {
          const row = element('blockquote');
          if (citation.kind === 'record') {
            const detail = citation.quoteLocation
              ? 'Quote ' + (citation.quoteLocation.quoteIndex + 1) + ' · ' + citation.quoteLocation.attributionId
              : citation.fields.join(', ');
            row.append(element('p', [citation.ref.type, citation.ref.id, detail].join(' · ')), element('p', citation.text));
          } else {
            row.append(element('p', location(citation)), element('p', citation.quote));
          }
          selection.append(row);
        }
        for (const item of context) selection.append(element('p', 'Context only · ' + location(item)));
        if (preview.baselineWillStale) selection.append(element('p', 'Accepting makes the current baseline stale.'));
        selection.append(accept);
        status.textContent = 'Review the follow-up with its supporting citations before accepting.';
      }));
      questionReview.append(label('Follow-up text', draft), prepare, selection);
    }

    function clearDiscoveryReview() {
      discoverySequence++;
      discoveryPreview = undefined;
      approvedDiscovery = undefined;
      startRun.disabled = true;
      disclosure.replaceChildren();
      discoveryDigest.textContent = '';
      discoveryTech.open = false;
      discoveryTech.hidden = true;
      discoveryStatus.textContent = '';
      approveButton.disabled = true;
      syncDiscoveryNextStep();
    }
    function clearDiscoveryRun() {
      if (discoveryRun?.pollTimer) {
        window.clearTimeout(discoveryRun.pollTimer);
        discoveryRun.pollTimer = undefined;
      }
      discoveryRun = undefined;
      cancelRun.disabled = true;
      runReview.replaceChildren();
    }
    sources.addEventListener('change', () => {
      clearDiscoveryReview();
      syncTaskTriggers();
      if (activeDrawerTask === 'discovery') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    questions.addEventListener('change', clearDiscoveryReview);
    function discoverySelection(exceptions) {
      const ids = content => [...content.querySelectorAll('input:checked')].map(control => control.value);
      return { occurrenceIds: ids(sources), questionIds: ids(questions), ...(exceptions ? { exceptions } : {}) };
    }
    async function refreshDiscovery(session, stamp) {
      const version = ++discoveryListVersion;
      const data = await post('uploads/list', {}, session);
      if (stamp !== discoveryStamp || version !== discoveryListVersion) return;
      const selected = discoverySelection();
      sources.replaceChildren();
      for (const upload of data.uploads) {
        const group = element('section');
        const metadata = element('p');
        metadata.append(element('span', upload.name), ' · ' + [!upload.archive && upload.members[0]?.format, formatSize(upload.bytes)].filter(Boolean).join(' · '));
        group.append(metadata);
        const fileHashes = [element('p', 'Archive SHA-256 ' + upload.sha256)];
        for (const member of upload.members) {
          const row = element('div');
          if (upload.archive) row.append(element('p', member.path));
          if (member.occurrenceId) {
            const choice = input('checkbox', 'discoverySource', {
              value: member.occurrenceId, checked: selected.occurrenceIds.includes(member.occurrenceId), disabled: member.secret === 'refuse',
            });
            row.append(label('Include ' + member.path, choice),
              button('Inspect ' + member.path, () => void perform('ai-discovery-status', async status => {
                extraction.hidden = true;
                const result = await post('uploads/inspect', { occurrenceId: member.occurrenceId }, session);
                if (stamp !== discoveryStamp) return;
                extraction.textContent = result.text;
                extraction.hidden = false;
                if (result.truncated) status.textContent = 'Showing the first 32,768 characters.';
              })));
          }
          const detail = [upload.archive && member.format, (upload.archive || member.bytes !== upload.bytes) && formatSize(member.bytes),
            member.gaps?.length && 'Gaps: ' + member.gaps.join(', '),
            member.reason?.replaceAll('_', ' '),
            member.secret === 'confirm' && 'Credential pattern requires review',
            member.secret === 'refuse' && 'Secret check refused'].filter(Boolean);
          if (detail.length) row.append(element('p', detail.join(' · ')));
          const memberHashes = [member.sha256 && 'SHA-256 ' + member.sha256,
            member.extractionSha256 && 'Extraction SHA-256 ' + member.extractionSha256].filter(Boolean);
          if (memberHashes.length) fileHashes.push(element('p', member.path + ' · ' + memberHashes.join(' · ')));
          group.append(row);
        }
        group.append(technicalDetails('File hashes', ...fileHashes));
        group.append(button('Remove ' + upload.name, () => void perform('ai-discovery-status', async status => {
          const { discardedQuestionAnswers = [] } = await post('uploads/remove', { uploadId: upload.uploadId }, session);
          if (stamp !== discoveryStamp) return;
          for (const id of discardedQuestionAnswers) keptQuestions.delete(id);
          renderKeptQuestions();
          const removed = new Set(upload.members.map(member => member.occurrenceId));
          const removedTicks = [...tickedQuestionPassages].filter(id => removed.has(id.split(':', 1)[0]));
          for (const id of removedTicks) tickedQuestionPassages.delete(id);
          if (removed.has(questionSource.value)) {
            questionListing++;
            questionPassages.replaceChildren();
            questionPageControls.replaceChildren();
            questionSource.value = '';
          }
          for (const option of [...questionSource.options]) if (removed.has(option.value)) option.remove();
          if (questionAnswerId ? discardedQuestionAnswers.includes(questionAnswerId) : removedTicks.length > 0) clearQuestionReview();
          else updateQuestionControls();
          clearDiscoveryReview();
          extraction.hidden = true;
          extraction.textContent = '';
          await refreshDiscovery(session, stamp);
          if (stamp === discoveryStamp) status.textContent = 'Upload removed.';
        })));
        sources.append(group);
      }
      questions.replaceChildren(...data.questions.map(item => label('Include question: ' + item.text, input('checkbox', 'discoveryQuestion', {
        value: item.id, checked: selected.questionIds.includes(item.id),
      }))));
      syncTaskTriggers();
      if (activeDrawerTask === 'discovery') syncTaskReadinessDrawer();
    }
    let discoveryDraftEpoch = 0;
    function observeDiscovery() {
      const eligible = settings?.enabled && activeSession?.document && activeSession.aiIdentifiersEligible !== false;
      const authority = eligible ? JSON.stringify([consentStamp, settings.caps]) : '';
      const stamp = eligible
        ? JSON.stringify([
          consentStamp,
          activeSession.snapshot?.digest,
          activeSession.mutationEpoch ?? null,
          Boolean(activeSession.mutationUncertain),
          settings.caps,
        ])
        : '';
      if (stamp === discoveryStamp) return;
      discoveryDraftEpoch++;
      if (authority !== discoveryAuthority) clearDiscoveryRun();
      else if (discoveryRun && discoveryRun.completed) {
        runReview.replaceChildren(element('p', 'The draft changed. Start a new run to accept proposals.'));
      } else if (discoveryRun && !discoveryRun.completed && discoveryRun.pollFailed) {
        if (discoveryRun.pollTimer) {
          window.clearTimeout(discoveryRun.pollTimer);
          discoveryRun.pollTimer = undefined;
        }
        discoveryRun.pollFailed = false;
        discoveryRun.pollFailures = 0;
        void pollDiscovery(discoveryRun);
      }
      discoveryAuthority = authority;
      discoveryStamp = stamp;
      discovery.hidden = !stamp;
      clearDiscoveryReview();
      files.value = '';
      sources.replaceChildren();
      questions.replaceChildren();
      extraction.hidden = true;
      extraction.textContent = '';
      if (stamp) void refreshDiscovery(activeSession, stamp).catch(() => {
        if (stamp === discoveryStamp) discoveryStatus.textContent = 'Workbench could not list staged uploads.';
      });
    }
    function stageDiscovery() {
      return perform('ai-discovery-status', async status => {
        const session = activeSession;
        const stamp = discoveryStamp;
        if (!session || !files.files.length) {
          status.textContent = 'Choose one or more files to stage.';
          return;
        }
        const selectedFiles = [...files.files];
        clearDiscoveryReview();
        let staged = 0;
        const route = '/api/workbench/sessions/' + encodeURIComponent(session.session.sessionId) + '/ai/uploads';
        for (const file of selectedFiles) {
          if (stamp !== discoveryStamp) return;
          const response = await window.fetch(route, {
            method: 'POST', credentials: 'same-origin', redirect: 'error', body: file,
            headers: { 'Content-Type': 'application/octet-stream', 'X-Workbench-Token': token,
              'X-Workbench-Session': session.session.sessionId, 'X-Workbench-Epoch': String(session.mutationEpoch),
              'X-Blueprint-Filename': encodeURIComponent(file.name), 'X-Blueprint-Size': String(file.size) },
          });
          if (response.ok && (await response.json()).ok) staged++;
        }
        if (stamp !== discoveryStamp) return;
        files.value = '';
        await refreshDiscovery(session, stamp);
        if (stamp === discoveryStamp) status.textContent = staged + ' of ' + selectedFiles.length + ' files staged.';
      });
    }
    function renderDiscoveryPreview(result) {
      const { display } = result;
      const list = values => {
        const node = element('ul');
        node.append(...values.map(value => element('li', value)));
        return node;
      };
      disclosure.append(
        element('p', display.approvalCopy),
        ...display.recipients.map(manifestRecipientTerms),
        list(display.sources.map(source => source.id + ' · ' + (source.memberPath ?? source.name) + ' · ' + source.format + ' · ' + formatSize(source.bytes))),
        list(display.questions), element('p', 'Data classes ' + display.dataClasses.join(', ') + ' · ' + display.exposedFields.join(', ')),
        element('p', 'Configured ceilings of ' + display.caps.requests + ' requests, ' + formatSize(display.caps.bodyBytes) + ' in total, and '
          + display.caps.estimatedTokens + ' estimated tokens.'),
        element('p', 'The credential check does not filter other sensitive free text. Approval saves this selection for a discovery run.'));
      const toolDetails = element('details');
      toolDetails.append(element('summary', 'Discovery tools'), list(display.tools.map(tool => tool.name + ' · ' + tool.description)));
      disclosure.append(toolDetails);
      const describeMatches = matches => {
        const occurrences = new Map(display.sources.map(source => [source.occurrenceId, source]));
        return list(matches.map(match => {
          const [kind, id, ...field] = match.origin.split('/');
          const source = kind === 'source' && occurrences.get(id);
          const where = source ? source.id + ' ' + (source.memberPath ?? source.name) + ' · ' + field.join('/') : match.origin;
          return match.category.replaceAll('_', ' ') + ' · ' + where + ' · SHA-256 ' + match.digest;
        }));
      };
      if (display.decisions.length) {
        disclosure.append(element('p', 'Confirmed false positives'), describeMatches(display.decisions));
      }
      if (result.confirmations.length) {
        disclosure.append(describeMatches(result.confirmations),
          button('Confirm reviewed discovery patterns', () => void previewDiscovery([...display.decisions, ...result.confirmations])));
      }
    }
    function previewDiscovery(exceptions) {
      return perform('ai-discovery-status', async status => {
        clearDiscoveryReview();
        const readiness = taskReadiness('discovery');
        if (!readiness.ready) {
          const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
            ? 'settings'
            : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
          openTaskReadiness('discovery', { revealControl: reveal });
          status.textContent = 'Resolve the missing Discovery AI prerequisites in the AI readiness drawer before previewing.';
          return;
        }
        closeTaskReadiness();
        const sequence = discoverySequence;
        const result = await post('manifest/preview', { selection: discoverySelection(exceptions) }, activeSession);
        if (sequence !== discoverySequence) return;
        discoveryPreview = result;
        discoveryDigest.textContent = 'SHA-256 ' + result.digest;
        discoveryTech.open = false;
        discoveryTech.hidden = false;
        renderDiscoveryPreview(result);
        approveButton.disabled = result.confirmations.length > 0;
        syncDiscoveryNextStep();
        status.textContent = approveButton.disabled ? 'Review the flagged occurrences or deselect those sources.' : 'Review the frozen disclosure before approval.';
      });
    }
    function approveDiscovery() {
      return perform('ai-discovery-status', async status => {
        const preview = discoveryPreview;
        if (!preview || preview.confirmations.length) return;
        const sequence = discoverySequence;
        approveButton.disabled = true;
        discoveryPreview = undefined;
        const approval = await post('manifest/approve', { handle: preview.handle, digest: preview.digest }, activeSession);
        if (sequence === discoverySequence) {
          approvedDiscovery = approval;
          startRun.disabled = !!discoveryRun && !discoveryRun.completed;
          syncDiscoveryNextStep();
          status.textContent = 'Discovery manifest approved.';
        }
      });
    }
    function launchDiscovery() {
      return perform('ai-discovery-status', async status => {
        const approval = approvedDiscovery;
        if (!approval) return;
        const authority = discoveryAuthority;
        const session = activeSession;
        approvedDiscovery = undefined;
        startRun.disabled = true;
        syncDiscoveryNextStep();
        runReview.replaceChildren();
        const run = { startHandle: approval.startHandle, session, completed: false, draftEpoch: discoveryDraftEpoch };
        discoveryRun = run;
        discoveryLaunch = (async () => {
          try {
            const {runId} = await post('run/start', { handle: run.startHandle, digest: approval.digest }, session);
            run.id = runId;
          } catch {
            if (discoveryRun === run) cancelRun.disabled = false;
            await stopDiscovery(run);
            if (authority === discoveryAuthority) status.textContent = 'The discovery start could not be confirmed and was cancelled.';
            return;
          }
          if (discoveryRun !== run || authority !== discoveryAuthority) {
            await cancelRunAtHost(run);
            return;
          }
          cancelRun.disabled = false;
          status.textContent = 'Discovery is running.';
          void pollDiscovery(run);
        })();
        try { await discoveryLaunch; }
        finally { discoveryLaunch = undefined; }
      });
    }
    async function pollDiscovery(run) {
      if (discoveryRun !== run || run.completed || run.polling) return;
      if (run.pollTimer) {
        window.clearTimeout(run.pollTimer);
        run.pollTimer = undefined;
      }
      run.polling = true;
      const pollEpoch = discoveryDraftEpoch;
      const reviewSession = activeSession?.session?.sessionId === run.session?.session?.sessionId
        ? activeSession : run.session;
      try {
        const review = await post('run/review', { runId: run.id }, reviewSession);
        run.polling = false;
        if (discoveryRun !== run || run.completed) return;
        run.pollFailed = false;
        run.pollFailures = 0;
        if (pollEpoch !== discoveryDraftEpoch) {
          void pollDiscovery(run);
          return;
        }
        if (review.status === 'pending') {
          run.pollTimer = window.setTimeout(() => {
            run.pollTimer = undefined;
            void pollDiscovery(run);
          }, 350);
          return;
        }
        run.completed = true;
        cancelRun.disabled = true;
        startRun.disabled = !approvedDiscovery;
        syncDiscoveryNextStep();
        void syncRemainingAllowance();
        discoveryStatus.textContent = review.status === 'ready'
          ? 'Discovery review is ready.' : 'Discovery ended without a review.';
        if (review.status === 'ready') {
          const effectiveReview = run.draftEpoch !== discoveryDraftEpoch
            ? { ...review, stale: true, calibratedTriageActive: false, triageMode: 'inactive' }
            : review;
          renderRunReview(run, effectiveReview);
        }
      } catch (err) {
        run.polling = false;
        if (discoveryRun !== run || run.completed) return;
        if (pollEpoch !== discoveryDraftEpoch) {
          run.pollFailed = false;
          run.pollFailures = 0;
          void pollDiscovery(run);
          return;
        }
        run.pollFailed = true;
        run.pollFailures = (run.pollFailures ?? 0) + 1;
        if (run.draftEpoch !== discoveryDraftEpoch) {
          runReview.replaceChildren(element('p', 'The draft changed. Start a new run to accept proposals.'));
          discoveryStatus.textContent = 'The draft changed. Start a new run to accept proposals.';
        } else {
          discoveryStatus.textContent = 'Discovery review is unavailable.';
        }
        const status = typeof err?.status === 'number' ? err.status : 0;
        const transient = status === 0 || status === 408 || status === 429 || status >= 500;
        if (transient) {
          const delayMs = Math.min(4000, 350 * Math.pow(2, Math.min(4, run.pollFailures - 1)));
          run.pollTimer = window.setTimeout(() => {
            run.pollTimer = undefined;
            void pollDiscovery(run);
          }, delayMs);
        }
      }
    }
    function isExpiredSessionError(error) {
      return error?.status === 403 || error?.status === 404;
    }
    function createHostRefusedError(status) {
      const error = new Error('Workbench refused the request.');
      error.status = status;
      return error;
    }
    async function cancelRunAtHost(run, { allowExpired = false } = {}) {
      const sendCancel = async payload => {
        const res = await postWithStatus('run/cancel', payload, run.session);
        if (res.ok && res.result?.ok === true) return res.result;
        throw createHostRefusedError(res.status);
      };
      const reconcile = () => sendCancel({ startHandle: run.startHandle });
      run.cancelRequest ??= run.id ? sendCancel({ runId: run.id }).catch(reconcile) : reconcile();
      const pending = run.cancelRequest;
      try {
        return await pending;
      } catch (error) {
        if (run.cancelRequest === pending) run.cancelRequest = undefined;
        if (allowExpired && isExpiredSessionError(error)) return { ok: false, expired: true };
        throw error;
      }
    }
    async function stopDiscovery(run, options = {}) {
      await cancelRunAtHost(run, options);
      if (discoveryRun !== run) return;
      clearDiscoveryRun();
      startRun.disabled = !approvedDiscovery;
      syncDiscoveryNextStep();
      discoveryStatus.textContent = 'Discovery cancelled.';
      void syncRemainingAllowance();
    }
    function cancelDiscovery() {
      return perform('ai-discovery-status', async () => {
        if (discoveryRun) await stopDiscovery(discoveryRun);
      });
    }
    async function cancelForSessionSwitch() {
      const departing = activeSession;
      switchingSession = true;
      try {
        clearVerification();
        resetQuestionPanel();
        clearContradictionPanel();
        closeTaskReadiness();
        if (discoveryLaunch) {
          try {
            await discoveryLaunch;
          } catch (error) {
            if (!isExpiredSessionError(error)) throw error;
            if (discoveryRun && !discoveryRun.completed) {
              clearDiscoveryRun();
              startRun.disabled = !approvedDiscovery;
              syncDiscoveryNextStep();
            }
          }
        }
        if (discoveryRun && !discoveryRun.completed) await stopDiscovery(discoveryRun, { allowExpired: true });
        const inFlightConsent = pendingConsent && pendingConsent.session?.session?.sessionId === departing?.session?.sessionId
          ? pendingConsent : null;
        if (inFlightConsent) {
          try { await inFlightConsent.promise; } catch { /* ignore failed grant before revoke */ }
        }
        const hadConsent = consentGrantedFeatures.size > 0 || Boolean(inFlightConsent);
        if (departing && (hadConsent || settings?.enabled)) {
          const response = await postWithStatus('consent', { action: 'revoke' }, departing);
          // 403/404 indicates the departing session is already expired/gone/fenced on the host (no live grant can survive).
          if ((!response.ok || response.result?.ok !== true) && response.status !== 403 && response.status !== 404) {
            throw new Error('Workbench refused the request.');
          }
          if (departing === activeSession) {
            verificationConsentVersion++;
            consentGrantedFeatures = new Set();
            consentGrantRoles = new Set();
            consentGrantedDetails = new Map();
          }
        }
      } finally {
        switchingSession = false;
      }
    }
    function renderRunReview(run, review) {
      const session = run.session;
      renderDiscoveryReview(runReview, review, {
        isCurrent: () => discoveryRun === run && activeSession === session,
        perform: task => void perform('ai-discovery-status', task),
        onPreview: edits => post('selection/preview', { runId: run.id, edits }, session, false),
        onCommit: handle => commitAiSelection(handle, session.snapshot),
        onReject: () => {
          clearDiscoveryRun();
          discoveryStatus.textContent = 'Discovery proposals rejected.';
        },
      });
    }
    function clearMappingReview() {
      mappingSequence++;
      mappingPreview = undefined;
      mappingReview.replaceChildren();
      mappingSummary.textContent = '';
      mappingSummary.hidden = true;
      mappingDigest.textContent = '';
      mappingBody.textContent = '';
      mappingBody.hidden = true;
      mappingTech.open = false;
      mappingTech.hidden = true;
      sendMapping.disabled = true;
      syncMappingNextStep();
      mappingStatus.textContent = '';
    }
    function bindingObject(id) {
      const binding = activeDesign?.bindings?.[id];
      return binding && activeDesign.catalog?.systems.find(system => system.systemKey === binding.systemKey)
        ?.objects.find(object => object.objectKey === binding.objectKey);
    }
    function selectedMappingFields() {
      const doc = activeSession?.document;
      const draft = doc?.technical.mappings.find(row => row.id === mappingDraft.value && row.status === 'active');
      return { source: bindingObject(draft?.sourceObjectId), target: bindingObject(draft?.targetObjectId) };
    }
    function renderMappingOptions() {
      mappingOptions.replaceChildren();
      const fields = selectedMappingFields();
      const generator = settings?.generator;
      const canUseGenerator = generator?.keyPresent || generator?.destinationClass === 'local';
      prepareMapping.disabled = !canUseGenerator || !fields.source || !fields.target;
      for (const side of ['source', 'target']) {
        for (const field of fields[side]?.fields ?? []) {
          for (const [option, available, title] of [
            ['enum', Array.isArray(field.enumValues), 'enum values'], ['description', !!field.description, 'description'],
          ]) {
            if (!available) continue;
            const control = input('checkbox', 'mappingOption');
            Object.assign(control.dataset, { side, path: field.path, option });
            mappingOptions.append(label('Include ' + side + ' ' + title + ' for ' + field.path, control));
          }
        }
      }
      syncMappingNextStep();
    }
    function observeMapping() {
      const eligible = settings?.enabled && settings.generator && activeSession?.document
        && activeSession.aiIdentifiersEligible !== false && activeDesign?.bindingsConfirmed;
      const stamp = eligible ? JSON.stringify([consentStamp, settings.generator.keyPresent, activeSession.snapshot?.digest,
        activeDesign.activation, activeDesign.catalogGeneration, activeDesign.bindingsGeneration]) : '';
      if (stamp !== mappingStamp) {
        mappingStamp = stamp;
        clearMappingReview();
        const mappings = stamp ? activeSession.document.technical.mappings.filter(row => row.status === 'active'
          && bindingObject(row.sourceObjectId) && bindingObject(row.targetObjectId)) : [];
        const prior = mappingDraft.value;
        mappingDraft.replaceChildren(...select('mappingDraft', mappings.map(row => [row.id, resolveMappingLabel(activeSession.document, row)]), 'Choose a bound mapping').children);
        mappingDraft.value = mappings.some(row => row.id === prior) ? prior : '';
        renderMappingOptions();
        mappingPanel.hidden = !mappings.length;
      }
    }
    mappingDraft.addEventListener('change', () => {
      clearMappingReview();
      renderMappingOptions();
      if (activeDrawerTask === 'mapping') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    mappingOptions.addEventListener('change', () => {
      clearMappingReview();
      if (activeDrawerTask === 'mapping') {
        activeDrawerOptions = null;
        syncTaskReadinessDrawer();
      }
    });
    function mappingCommand() {
      return { mappingId: mappingDraft.value, options: [...mappingOptions.querySelectorAll(':checked')].map(control => {
        const { side, path, option } = control.dataset;
        return { side, path, option };
      }) };
    }
    function previewMapping(expectedGenerations) {
      return perform('ai-mapping-status', async status => {
        clearMappingReview();
        const readiness = taskReadiness('mapping');
        if (!readiness.ready) {
          const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
            ? 'settings'
            : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
          openTaskReadiness('mapping', { revealControl: reveal });
          status.textContent = 'Resolve the missing Mapping AI prerequisites in the AI readiness drawer before previewing.';
          return;
        }
        closeTaskReadiness();
        const sequence = mappingSequence;
        const session = activeSession;
        const targetId = mappingDraft.value;
        const targetRow = session?.document?.technical?.mappings?.find(row => row.id === targetId && row.status === 'active');
        const expectedCatalogGeneration = expectedGenerations?.catalogGeneration ?? activeDesign?.catalogGeneration;
        const expectedBindingsGeneration = expectedGenerations?.bindingsGeneration ?? activeDesign?.bindingsGeneration;
        if (!targetRow || !activeDesign?.bindingsConfirmed || !bindingObject(targetRow.sourceObjectId) || !bindingObject(targetRow.targetObjectId)
          || activeDesign?.catalogGeneration !== expectedCatalogGeneration || activeDesign?.bindingsGeneration !== expectedBindingsGeneration) {
          status.textContent = 'Catalog or binding generation changed; refresh prerequisites and retry.';
          return;
        }
        const previewCommand = {
          ...mappingCommand(),
          ...(Number.isSafeInteger(expectedCatalogGeneration) ? { expectedCatalogGeneration } : {}),
          ...(Number.isSafeInteger(expectedBindingsGeneration) ? { expectedBindingsGeneration } : {}),
        };
        const result = await post('mapping/preview', previewCommand, session, false);
        if (sequence !== mappingSequence) return;
        if (activeDesign?.catalogGeneration !== expectedCatalogGeneration || activeDesign?.bindingsGeneration !== expectedBindingsGeneration || mappingDraft.value !== targetId) {
          status.textContent = 'Catalog or binding generation changed while previewing; request a fresh preview.';
          return;
        }
        if (result.code === 'confirmation_required') {
          const { id, category, excerpt, originRef } = result.confirmation;
          const confirm = button('Confirm reviewed pattern', () => void perform('ai-mapping-status', async message => {
            if (sequence !== mappingSequence) return;
            await post('mapping/confirm', { id }, session);
            if (sequence !== mappingSequence) return;
            mappingReview.replaceChildren();
            message.textContent = 'Pattern confirmed. Preview the request again to review the final bytes.';
          }));
          mappingReview.append(element('p', 'Review the detected ' + category.replaceAll('_', ' ') + ' in ' + originRef + '.'),
            element('pre', excerpt), confirm);
          return;
        }
        if (!result.ok) throw new Error('Mapping preview refused.');
        mappingPreview = {
          ...result.preview,
          mappingId: targetId,
          catalogGeneration: expectedCatalogGeneration,
          bindingsGeneration: expectedBindingsGeneration,
        };
        const selectedRow = activeSession?.document?.technical?.mappings?.find(row => row.id === mappingDraft.value);
        const mappingName = resolveMappingLabel(activeSession?.document, selectedRow);
        mappingSummary.textContent = 'Generator · ' + destinationText(settings.generator)
          + (mappingName ? ' · ' + mappingName : '') + ' · ' + formatSize(new TextEncoder().encode(mappingPreview.body).byteLength) + ' ready to review';
        mappingSummary.hidden = false;
        mappingBody.textContent = mappingPreview.body;
        mappingBody.hidden = false;
        mappingDigest.textContent = 'SHA-256 ' + mappingPreview.sha256;
        mappingTech.open = false;
        mappingTech.hidden = false;
        sendMapping.disabled = false;
        syncMappingNextStep();
        status.textContent = 'Review the exact provider request before sending.';
      });
    }
    function dispatchMapping() {
      return perform('ai-mapping-status', async status => {
        if (!mappingPreview) return;
        const { handle, sha256, mappingId: expectedMappingId, catalogGeneration: expectedCatalogGen, bindingsGeneration: expectedBindingsGen } = mappingPreview;
        const mappingRow = activeSession?.document?.technical?.mappings?.find(row => row.id === expectedMappingId && row.status === 'active');
        if (!mappingRow || !activeDesign?.bindingsConfirmed || !bindingObject(mappingRow.sourceObjectId)
          || !bindingObject(mappingRow.targetObjectId) || activeDesign.catalogGeneration !== expectedCatalogGen
          || activeDesign.bindingsGeneration !== expectedBindingsGen || mappingDraft.value !== expectedMappingId) {
          clearMappingReview();
          status.textContent = 'Catalog or binding generation changed before dispatch; preview again.';
          return;
        }
        const sequence = mappingSequence;
        mappingPreview = undefined;
        sendMapping.disabled = true;
        syncMappingNextStep();
        const result = await post('mapping/dispatch', { handle, sha256 }, activeSession, false);
        void syncRemainingAllowance();
        if (sequence !== mappingSequence) return;
        if (result.kind !== 'ok') {
          status.textContent = 'The provider did not return usable mapping suggestions.';
          return;
        }
        if (result.suggestions.length) renderMappingSelection(result, sequence);
        status.textContent = result.suggestions.length ? 'Mapping suggestions received.' : 'The provider returned no mapping suggestions.';
      });
    }
    function renderMappingSelection(result, sequence) {
      const list = element('ul');
      for (const suggestion of result.suggestions) {
        const choice = input('checkbox', 'mappingSuggestion', { value: suggestion.suggestionId });
        const row = element('li');
        row.append(label('Select mapping ' + suggestion.sourcePath + ' to ' + suggestion.targetPath, choice),
          element('p', suggestion.rationale));
        list.append(row);
      }
      const reviewer = input('text', 'mappingReviewer', { maxLength: 200 });
      const reviewed = element('div');
      let selectionVersion = 0;
      const selectionChanged = () => { selectionVersion++; reviewed.replaceChildren(); };
      list.addEventListener('change', selectionChanged);
      reviewer.addEventListener('input', selectionChanged);
      const prepare = button('Preview mapping acceptance', () => void perform('ai-mapping-status', async status => {
        selectionChanged();
        const suggestionIds = [...list.querySelectorAll(':checked')].map(choice => choice.value);
        const reviewerRole = reviewer.value.trim();
        if (!suggestionIds.length || !reviewerRole) {
          status.textContent = 'Select a suggestion and enter the recorded reviewer role.';
          return;
        }
        const version = selectionVersion;
        const session = activeSession;
        const preview = await post('mapping/selection/preview', { attemptId: result.attemptId, suggestionIds, reviewerRole }, session);
        const current = () => sequence === mappingSequence && version === selectionVersion;
        if (!current()) return;
        const commit = button('Accept reviewed mappings', () => void perform('ai-mapping-status', async message => {
          if (!current()) return;
          reviewed.replaceChildren();
          const accepted = await acceptAiMapping(preview.selectionHandle, session.snapshot);
          message.textContent = accepted.ok ? 'Mappings accepted.' : accepted.uncertain
            ? 'The acceptance outcome is uncertain. Check the server session before trying again.'
            : 'Workbench refused acceptance. Review pending edits and prepare a new selection.';
        }));
        reviewed.append(element('p', 'Recorded reviewer ' + preview.reviewerRole + ' · ' + preview.changes.length + ' selected mapping changes'),
          technicalDetails('Inspect complete change JSON', element('pre', JSON.stringify(preview.changes, null, 2))));
        if (preview.baselineWillStale) reviewed.append(element('p', 'The frozen baseline will become stale.'));
        reviewed.append(commit);
        status.textContent = 'Review the mapping changes and recorded attribution before accepting.';
      }));
      const reject = button('Reject suggestions', () => {
        clearMappingReview();
        mappingStatus.textContent = 'Mapping suggestions rejected.';
      });
      mappingReview.replaceChildren(list, label('Recorded reviewer role', reviewer), prepare, ' ', reject, reviewed);
    }
    function observe(session, design = activeDesign) {
      activeSession = session?.session ? session : undefined;
      activeDesign = activeSession ? design : undefined;
      const baseStamp = activeSession && settings?.enabled ? JSON.stringify([
        activeSession.session.sessionId, activeSession.snapshot?.generation, activeSession.mutationEpoch,
        settings.generator?.generation, activeSession.aiIdentifiersEligible,
      ]) : '';
      const screenerGen = settings?.screener?.generation;
      const grantReset = baseStamp !== consentBaseStamp
        || (screenerGen !== consentScreenerGen && (consentGrantRoles.has('screener') || consentGrantedFeatures.has('discovery')));
      if (grantReset) {
        consentGrantedFeatures = new Set();
        consentGrantRoles = new Set();
        consentGrantedDetails = new Map();
      }
      consentBaseStamp = baseStamp;
      consentScreenerGen = screenerGen;
      const stamp = activeSession && settings?.enabled ? JSON.stringify([
        activeSession.session.sessionId, activeSession.snapshot?.generation, activeSession.mutationEpoch,
        settings.generator?.generation, settings.screener?.generation, activeSession.aiIdentifiersEligible,
      ]) : '';
      if (stamp !== consentStamp) verificationConsentVersion++;
      renderConsent(root, { settings, session: activeSession, reset: stamp !== consentStamp });
      consentStamp = stamp;
      observeEvidence();
      observeMapping();
      observeDiscovery();
      observeVerification();
      observeQuestion();
      syncTaskTriggers();
      if (!activeSession?.session?.sessionId || (activeDrawerSessionId && activeDrawerSessionId !== activeSession.session.sessionId)) {
        closeTaskReadiness();
      } else if (activeDrawerTask) {
        syncTaskReadinessDrawer();
      }
      observeContradictions();
      observeExternalSensitivity();
      const nextReadiness = JSON.stringify(mappingReadiness());
      if (nextReadiness !== lastMappingReadiness && root?.dispatchEvent && typeof window?.CustomEvent === 'function') {
        lastMappingReadiness = nextReadiness;
        root.dispatchEvent(new window.CustomEvent('workbench-ai-change'));
      } else {
        lastMappingReadiness = nextReadiness;
      }
    }
    const idShapedProse = /[a-z]+_[a-f0-9]{8,32}/;
    function evidenceTargetRef(row) {
      const sourceRef = row?.sourceRef;
      if (typeof sourceRef !== 'string') return null;
      const attributionPrefix = 'blueprint-ai-attribution:v1:';
      const inheritancePrefix = 'blueprint-ai-d3-inherited:v1:';
      let parts;
      let offset;
      let feature = null;
      if (sourceRef.startsWith(attributionPrefix)) {
        parts = sourceRef.slice(attributionPrefix.length).split(':');
        feature = parts[0] || null;
        offset = 1;
      } else if (sourceRef.startsWith(inheritancePrefix)) {
        parts = sourceRef.slice(inheritancePrefix.length).split(':');
        offset = 0;
      } else {
        return null;
      }
      if (parts.length <= offset + 1 || !parts[offset] || !parts[offset + 1]) return null;
      try {
        return {
          feature,
          type: decodeURIComponent(parts[offset]),
          id: decodeURIComponent(parts[offset + 1]),
        };
      } catch {
        return null;
      }
    }
    function isPublicEngagementQuestion(text) {
      if (text === defaultQuestion) return true;
      if (!text.trim()) return false;
      const doc = activeSession?.document;
      const questionsList = doc?.discovery?.questions ?? [];
      const hostClassification = activeSession?.aiQuestionClassification;
      if (hostClassification && typeof hostClassification === 'object') {
        if (hostClassification.allPrivate === true) return false;
        if (Array.isArray(hostClassification.publicIds)) {
          const publicSet = new Set(hostClassification.publicIds);
          return questionsList.some(match => match && match.status === 'active' && match.text === text && publicSet.has(match.id));
        }
        if (Array.isArray(hostClassification.privateIds)) {
          const privateSet = new Set(hostClassification.privateIds);
          return questionsList.some(match => match && match.status === 'active' && match.text === text && !privateSet.has(match.id));
        }
      }
      if (idShapedProse.test(text)) return false;
      const evidence = doc?.evidence ?? [];
      const d3QuestionIds = new Set();
      for (const row of evidence) {
        const sourceRef = row?.sourceRef;
        if (typeof sourceRef !== 'string' || !sourceRef.startsWith('blueprint-ai-')) continue;
        if (sourceRef.startsWith('blueprint-ai-consent:')) {
          const consentParts = sourceRef.slice('blueprint-ai-consent:v1:'.length).split(':');
          if (!sourceRef.startsWith('blueprint-ai-consent:v1:') || !consentParts[0]) return false;
          continue;
        }
        const target = evidenceTargetRef(row);
        if (!target) return false;
        if (target.type !== 'question') continue;
        if (sourceRef.startsWith('blueprint-ai-d3-inherited:')) {
          d3QuestionIds.add(target.id);
        } else if (sourceRef.startsWith('blueprint-ai-attribution:')) {
          const stmt = typeof row.statement === 'string' ? row.statement : '';
          const nonD3Prefix = target.feature && target.feature !== 'discovery'
            ? 'blueprint-ai-' + target.feature + ':v1:false:' : null;
          if (!nonD3Prefix || !stmt.startsWith(nonD3Prefix)) {
            d3QuestionIds.add(target.id);
          }
        }
      }
      return questionsList.some(match => {
        if (!match || (match.status ?? 'active') !== 'active' || match.text !== text) return false;
        if (Object.hasOwn(match, 'legacy') && match.legacy !== undefined) return false;
        return !d3QuestionIds.has(match.id);
      });
    }
    function taskReadiness(task, options = {}) {
      if (!Object.hasOwn(taskLabels, task)) return { task, ready: false, sessionOpen: false, items: [] };
      if (!activeSession?.document) return { task, ready: false, sessionOpen: false, items: [] };
      if (activeSession.aiIdentifiersEligible === false) {
        return {
          task,
          ready: false,
          sessionOpen: true,
          items: [{
            id: 'identifiers_ineligible',
            group: 'eligibility',
            label: 'Engagement identifiers outside supported AI format',
            detail: 'AI assistance is unavailable for this engagement. Ordinary Workbench editing remains available.',
          }],
        };
      }
      const items = [];
      const advisories = [];
      const generator = settings?.generator;
      const screener = settings?.screener;
      if (!settings?.enabled) {
        if (!generator) {
          items.push({
            id: 'ai_disabled',
            group: 'settings',
            label: 'Enable AI and configure a generator',
            detail: 'AI starts off for every launch. Enable AI for this launch and configure a generator destination in AI settings.',
            actionLabel: 'Open AI settings',
            focusTarget: 'settings_enabled',
          });
        } else {
          items.push({
            id: 'ai_disabled',
            group: 'settings',
            label: 'Enable AI for this launch',
            detail: 'AI starts off on every launch even when saved destination preferences exist (' + destinationText(generator) + '). Enable AI in AI settings.',
            actionLabel: 'Open AI settings',
            focusTarget: 'settings_enabled',
          });
        }
      } else if (!generator) {
        items.push({
          id: 'generator_unconfigured',
          group: 'settings',
          label: 'Configure a generator destination',
          detail: 'Choose a generator provider, base URL, and model in AI settings.',
          actionLabel: 'Configure generator',
          focusTarget: 'settings_generator',
        });
      }
      if (generator && generator.destinationClass !== 'local' && !generator.keyPresent) {
        items.push({
          id: 'generator_key',
          group: 'key',
          label: 'Enter generator API key',
          detail: 'Remote destination ' + destinationText(generator) + ' requires an in-memory API key for this launch (keys are never saved in preferences).',
          actionLabel: 'Enter generator API key',
          focusTarget: 'generator_key',
        });
      }
      const remaining = settings?.remaining;
      if (remaining && (remaining.requests <= 0 || remaining.bodyBytes <= 0 || remaining.estimatedTokens <= 0)) {
        items.push({
          id: 'launch_budget_exhausted',
          group: 'settings',
          label: 'Launch AI allowance exhausted',
          detail: 'Remaining launch allowance is exhausted (' + remaining.requests + ' requests, ' + formatSize(remaining.bodyBytes)
            + ', ' + remaining.estimatedTokens + ' estimated tokens remaining). Increase launch limits in AI settings or restart Workbench.',
          actionLabel: 'Update launch limits',
          focusTarget: 'settings_caps',
        });
      }
      const hasDiscoveryGrant = consentGrantedFeatures.has('discovery');
      const consentScreeningChecked = Boolean(get(root, 'ai-consent-features')?.querySelector?.('[data-feature="discovery"] input[name="screening"]')?.checked);
      const screenerSelected = task === 'discovery' && Boolean(screener) && (
        typeof options.useScreener === 'boolean'
          ? options.useScreener
          : hasDiscoveryGrant
            ? consentGrantRoles.has('screener')
            : consentScreeningChecked
      );
      if (screenerSelected && screener.destinationClass !== 'local' && !screener.keyPresent) {
        items.push({
          id: 'screener_key',
          group: 'key',
          label: 'Enter screener API key',
          detail: 'Remote screener destination ' + destinationText(screener)
            + ' requires an in-memory API key for this launch (or uncheck the named screener for generator-only Discovery).',
          actionLabel: 'Enter screener API key',
          focusTarget: 'screener_key',
        });
      } else if (task === 'discovery' && screener && screener.destinationClass !== 'local' && !screener.keyPresent) {
        advisories.push({
          id: 'screener_key_optional',
          group: 'advisory',
          label: 'Optional: enter screener API key to enable separate screening',
          detail: 'Remote screener destination ' + destinationText(screener)
            + ' currently has no API key, so Discovery will run generator-only with unavailable screening pairs until a screener key is entered in AI settings.',
          actionLabel: 'Enter screener API key',
          focusTarget: 'screener_key',
        });
      }
      let requiredClasses = [];
      let requiredOptIns = [];
      if (task === 'mapping') {
        const opts = Array.isArray(options.mappingOptions) ? options.mappingOptions : mappingCommand().options;
        const needEnums = opts.some(item => item.option === 'enum');
        const needDesc = opts.some(item => item.option === 'description');
        requiredClasses = ['D1', ...(needEnums || needDesc ? ['D2'] : [])];
        requiredOptIns = [...(needEnums ? ['mappingEnums'] : []), ...(needDesc ? ['fieldDescriptions'] : [])];
      } else if (task === 'discovery') {
        requiredClasses = ['D2', 'D3'];
        const selectedSources = Array.isArray(options.discoveryOccurrenceIds)
          ? options.discoveryOccurrenceIds
          : discoverySelection().occurrenceIds;
        if (selectedSources.length === 0) {
          items.push({
            id: 'discovery_sources',
            group: 'task',
            label: 'Select at least one staged discovery source',
            detail: 'Stage and select at least one discovery file in Discovery intake before previewing a manifest.',
            actionLabel: 'Select discovery sources',
            focusTarget: 'discovery_sources',
          });
        } else if (selectedSources.length > 12) {
          items.push({
            id: 'discovery_sources_limit',
            group: 'task',
            label: 'Select at most 12 staged discovery sources',
            detail: selectedSources.length + ' discovery sources are selected, exceeding the maximum of 12 per run. Deselect '
              + (selectedSources.length - 12) + ' source(s) in Discovery intake.',
            actionLabel: 'Review discovery sources',
            focusTarget: 'discovery_sources',
          });
        }
      } else if (task === 'verification') {
        const opts = Array.isArray(options.verificationOptIns)
          ? options.verificationOptIns
          : [...(commercial.checked ? ['commercialFields'] : []), ...(quotes.checked ? ['acceptedQuotes'] : [])];
        requiredClasses = ['D1', ...(opts.length ? ['D3'] : [])];
        requiredOptIns = opts;
      } else if (task === 'qa') {
        const qText = typeof options.questionText === 'string' ? options.questionText : questionText.value;
        const opts = Array.isArray(options.qaOptIns)
          ? options.qaOptIns
          : [...(questionPrivate.checked ? ['commercialFields'] : []),
            ...(questionQuotes.checked ? ['acceptedQuotes'] : []),
            ...(questionUsePassages.checked ? ['sourcePassages'] : [])];
        const qaGrant = consentGrantedDetails.get('qa');
        const hasD3OnlyPrivateGrant = Boolean(
          qaGrant
          && !qaGrant.dataClasses.has('D2')
          && qaGrant.dataClasses.has('D3')
          && qaGrant.optIns.has('commercialFields')
          && opts.includes('commercialFields'),
        );
        const publicQuestion = isPublicEngagementQuestion(qText);
        const isPrivateQuestion = Boolean(qText.trim()) && (
          !publicQuestion
          || (qText !== defaultQuestion && hasD3OnlyPrivateGrant)
        );
        if (isPrivateQuestion && !opts.includes('commercialFields')) {
          items.push({
            id: 'qa_private_question_opt_in',
            group: 'task',
            label: 'Enable private question opt-in in Engagement Q&A',
            detail: 'Custom question text outside the default or approved D2 questions requires checking "Include private question text and commercial fields" (D3) before previewing.',
            actionLabel: 'Enable private question opt-in',
            focusTarget: 'qa_private_opt_in',
          });
        }
        const effectiveOptIns = isPrivateQuestion && !opts.includes('commercialFields')
          ? [...opts, 'commercialFields']
          : opts;
        requiredClasses = [...(!isPrivateQuestion ? ['D2'] : []), ...(effectiveOptIns.length ? ['D3'] : [])];
        requiredOptIns = effectiveOptIns;
      }
      const grant = consentGrantedDetails.get(task);
      const hasFeatureConsent = consentGrantedFeatures.has(task) && Boolean(grant);
      if (!hasFeatureConsent) {
        const scopeParts = [...requiredClasses, ...requiredOptIns.map(key => optInLabels[key] ?? key)];
        const explainedScope = [...requiredClasses.map(explainDataClass), ...requiredOptIns.map(key => optInLabels[key] ?? key)];
        items.push({
          id: 'task_consent',
          group: 'consent',
          label: 'Grant ' + taskLabels[task] + ' consent (' + scopeParts.join(' + ') + ')',
          detail: 'Consent is engagement-scoped and starts fresh on every launch or engagement switch. Authorize '
            + taskLabels[task] + ' with ' + explainedScope.join(', ') + ' in AI consent.',
          actionLabel: 'Open AI consent',
          focusTarget: 'consent_feature:' + task,
        });
        if (generator) {
          if (generator.destinationClass === 'local') {
            items.push({
              id: 'local_non_forwarding',
              group: 'consent',
              label: 'Confirm local non-forwarding attestation',
              detail: 'Confirm that local destination ' + generator.canonicalBaseUrl
                + ' does not forward requests (required fresh per launch and engagement).',
              actionLabel: 'Review local attestation',
              focusTarget: 'consent_local_generator',
            });
          } else if (generator.destinationClass === 'custom_remote') {
            items.push({
              id: 'custom_remote_terms',
              group: 'consent',
              label: 'Enter custom endpoint operator, retention, and training terms',
              detail: 'Record operator, retention, and training terms for ' + generator.canonicalBaseUrl + ' in AI consent.',
              actionLabel: 'Enter custom terms',
              focusTarget: 'consent_recipient_generator',
            });
          }
          items.push({
            id: 'transfer_restrictions',
            group: 'consent',
            label: 'Confirm transfer restriction determinations',
            detail: 'Processing, provider, and onward transfer determinations default to "not yet determined" and must be explicitly confirmed as "no restriction" in AI consent.',
            actionLabel: 'Review restrictions',
            focusTarget: 'consent_recipient_generator',
          });
        }
        if (screenerSelected) {
          if (screener.destinationClass === 'local') {
            items.push({
              id: 'screener_local_non_forwarding',
              group: 'consent',
              label: 'Confirm screener local non-forwarding attestation',
              detail: 'Confirm that local screener destination ' + screener.canonicalBaseUrl
                + ' does not forward requests (required fresh per launch and engagement).',
              actionLabel: 'Review screener attestation',
              focusTarget: 'consent_local_screener',
            });
          } else if (screener.destinationClass === 'custom_remote') {
            items.push({
              id: 'screener_custom_remote_terms',
              group: 'consent',
              label: 'Enter screener custom endpoint operator, retention, and training terms',
              detail: 'Record operator, retention, and training terms for screener ' + screener.canonicalBaseUrl + ' in AI consent.',
              actionLabel: 'Enter screener terms',
              focusTarget: 'consent_recipient_screener',
            });
          }
          items.push({
            id: 'screener_transfer_restrictions',
            group: 'consent',
            label: 'Confirm screener transfer restriction determinations',
            detail: 'Processing, provider, and onward transfer determinations for the named screener default to "not yet determined" and must be explicitly confirmed as "no restriction".',
            actionLabel: 'Review screener restrictions',
            focusTarget: 'consent_recipient_screener',
          });
        }
      } else if (grant) {
        const missingClasses = requiredClasses.filter(tier => !grant.dataClasses.has(tier));
        const missingOptIns = requiredOptIns.filter(optIn => !grant.optIns.has(optIn));
        if (missingClasses.length || missingOptIns.length) {
          const missingParts = [...missingClasses, ...missingOptIns.map(key => optInLabels[key] ?? key)];
          const explainedMissing = [...missingClasses.map(explainDataClass), ...missingOptIns.map(key => optInLabels[key] ?? key)];
          items.push({
            id: 'task_data_classes',
            group: 'consent',
            label: 'Authorize missing ' + taskLabels[task] + ' data scope (' + missingParts.join(', ') + ')',
            detail: 'Current consent for ' + taskLabels[task] + ' is missing ' + explainedMissing.join(', ')
              + '. Grant updated AI consent for this engagement.',
            actionLabel: 'Update AI consent',
            focusTarget: 'consent_feature:' + task,
          });
        }
        if (screenerSelected && !grant.roles.has('screener')) {
          items.push({
            id: 'screener_consent',
            group: 'consent',
            label: 'Include named screener in Discovery consent',
            detail: 'Current Discovery consent covers the generator only. Re-grant Discovery consent with the named screener selected.',
            actionLabel: 'Update AI consent',
            focusTarget: 'consent_feature:discovery',
          });
          if (screener.destinationClass === 'local') {
            items.push({
              id: 'screener_local_non_forwarding',
              group: 'consent',
              label: 'Confirm screener local non-forwarding attestation',
              detail: 'Confirm that local screener destination ' + screener.canonicalBaseUrl
                + ' does not forward requests (required fresh per launch and engagement).',
              actionLabel: 'Review screener attestation',
              focusTarget: 'consent_local_screener',
            });
          } else if (screener.destinationClass === 'custom_remote') {
            items.push({
              id: 'screener_custom_remote_terms',
              group: 'consent',
              label: 'Enter screener custom endpoint operator, retention, and training terms',
              detail: 'Record operator, retention, and training terms for screener ' + screener.canonicalBaseUrl + ' in AI consent.',
              actionLabel: 'Enter screener terms',
              focusTarget: 'consent_recipient_screener',
            });
          }
          items.push({
            id: 'screener_transfer_restrictions',
            group: 'consent',
            label: 'Confirm screener transfer restriction determinations',
            detail: 'Processing, provider, and onward transfer determinations for the named screener default to "not yet determined" and must be explicitly confirmed as "no restriction".',
            actionLabel: 'Review screener restrictions',
            focusTarget: 'consent_recipient_screener',
          });
        }
      }
      return { task, ready: items.length === 0, sessionOpen: true, items, advisories };
    }
    function clearConsentHighlight() {
      const consentEl = get(root, 'ai-consent');
      if (!consentEl?.querySelectorAll) return;
      for (const node of consentEl.querySelectorAll('.bp-readiness-highlight')) {
        node.classList?.remove('bp-readiness-highlight');
      }
    }
    function focusReadinessTarget(focusTarget) {
      const aiContainer = get(root, 'workbench-ai');
      if (aiContainer) aiContainer.hidden = false;
      clearConsentHighlight();
      const settingsEl = get(root, 'ai-settings');
      const consentEl = get(root, 'ai-consent');
      const openSettings = () => {
        if (!settingsEl) return;
        settingsEl.hidden = false;
        settingsEl.open = true;
        settingsEl.scrollIntoView?.({ block: 'center' });
      };
      const openConsent = () => {
        if (!consentEl || consentEl.hidden) {
          openSettings();
          (settingsEl?.querySelector?.('input[name="enabled"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
          return false;
        }
        consentEl.open = true;
        consentEl.scrollIntoView?.({ block: 'center' });
        return true;
      };
      if (focusTarget === 'settings_enabled') {
        openSettings();
        (settingsEl?.querySelector?.('input[name="enabled"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
      } else if (focusTarget === 'settings_generator') {
        openSettings();
        (settingsEl?.querySelector?.('select[name="generatorKind"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
      } else if (focusTarget === 'settings_caps') {
        openSettings();
        (settingsEl?.querySelector?.('input[name="requests"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
      } else if (focusTarget === 'generator_key' || focusTarget === 'screener_key') {
        openSettings();
        const role = focusTarget === 'screener_key' ? 'screener' : 'generator';
        const enabledControls = get(root, 'ai-enabled-controls');
        const keyInput = !enabledControls?.hidden
          ? (get(root, 'ai-keys')?.querySelector?.('[data-role="' + role + '"] input[type="password"]')
            ?? get(root, 'ai-keys')?.querySelector?.('input[type="password"]'))
          : null;
        (keyInput ?? settingsEl?.querySelector?.('input[name="enabled"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
      } else if (focusTarget === 'discovery_sources') {
        if (discovery.hidden) {
          openSettings();
          (settingsEl?.querySelector?.('input[name="enabled"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
        } else {
          options.revealSection?.(discovery);
          discovery.scrollIntoView?.({ block: 'center' });
          const firstSource = [...sources.querySelectorAll('input[name="discoverySource"]')].find(el => !el.disabled);
          (firstSource ?? files)?.focus?.();
        }
      } else if (focusTarget === 'qa_private_opt_in') {
        if (questionPanel.hidden) {
          openSettings();
          (settingsEl?.querySelector?.('input[name="enabled"]') ?? settingsEl?.querySelector?.('summary'))?.focus?.();
        } else {
          questionPanel.scrollIntoView?.({ block: 'center' });
          questionPrivate.focus?.();
        }
      } else if (typeof focusTarget === 'string' && focusTarget.startsWith('consent_feature:')) {
        const featureKey = focusTarget.slice('consent_feature:'.length);
        if (openConsent()) {
          const group = consentEl.querySelector?.('[data-feature="' + featureKey + '"]');
          group?.classList?.add('bp-readiness-highlight');
          (group?.querySelector?.('input[name="feature"]') ?? consentEl.querySelector?.('summary'))?.focus?.();
        }
      } else if (focusTarget === 'consent_local_generator' || focusTarget === 'consent_local_screener') {
        const role = focusTarget === 'consent_local_screener' ? 'screener' : 'generator';
        if (openConsent()) {
          const group = consentEl.querySelector?.('[data-role="' + role + '"]');
          group?.classList?.add('bp-readiness-highlight');
          (group?.querySelector?.('input[name="nonForwardingConfirmed"]') ?? consentEl.querySelector?.('summary'))?.focus?.();
        }
      } else if (focusTarget === 'consent_recipient_generator' || focusTarget === 'consent_recipient_screener') {
        const role = focusTarget === 'consent_recipient_screener' ? 'screener' : 'generator';
        if (openConsent()) {
          const group = consentEl.querySelector?.('[data-role="' + role + '"]');
          group?.classList?.add('bp-readiness-highlight');
          (group?.querySelector?.('input[name="operator"]') ?? group?.querySelector?.('select[name="processing"]') ?? consentEl.querySelector?.('summary'))?.focus?.();
        }
      }
    }
    function closeTaskReadiness({ restoreFocus = false } = {}) {
      const priorFocus = drawerReturnFocus;
      activeDrawerTask = null;
      activeDrawerOptions = null;
      activeDrawerSessionId = null;
      drawerReturnFocus = null;
      lastDrawerSignature = '';
      clearConsentHighlight();
      const drawer = get(root, 'ai-readiness-drawer');
      if (drawer) {
        drawer.hidden = true;
        if (drawer.dataset) delete drawer.dataset.task;
        const itemsList = get(root, 'ai-readiness-items');
        if (itemsList) itemsList.replaceChildren();
        const actionsBox = get(root, 'ai-readiness-actions');
        if (actionsBox) actionsBox.replaceChildren();
        const summary = get(root, 'ai-readiness-summary');
        if (summary) summary.textContent = '';
      }
      if (restoreFocus && priorFocus && typeof priorFocus.focus === 'function'
        && !priorFocus.hidden && !priorFocus.disabled && priorFocus.isConnected !== false) {
        priorFocus.focus();
      }
    }
    function syncTaskReadinessDrawer() {
      if (!activeDrawerTask) return false;
      const result = taskReadiness(activeDrawerTask, activeDrawerOptions ?? {});
      const advisoryCount = result.advisories?.length ?? 0;
      if (!result.sessionOpen || (result.ready && advisoryCount === 0)) {
        closeTaskReadiness();
        return false;
      }
      const drawer = get(root, 'ai-readiness-drawer');
      if (!drawer) return true;
      const aiContainer = get(root, 'workbench-ai');
      if (aiContainer) aiContainer.hidden = false;
      const signature = JSON.stringify({ task: activeDrawerTask, items: result.items, advisories: result.advisories ?? [] });
      if (signature === lastDrawerSignature && !drawer.hidden) return true;
      lastDrawerSignature = signature;
      drawer.hidden = false;
      if (drawer.dataset) drawer.dataset.task = activeDrawerTask;
      const titleEl = get(root, 'ai-readiness-drawer-title');
      if (titleEl) titleEl.textContent = 'AI readiness — ' + taskLabels[activeDrawerTask];
      const summaryEl = get(root, 'ai-readiness-summary');
      if (summaryEl) {
        if (result.items.length === 0 && advisoryCount > 0) {
          summaryEl.textContent = taskLabels[activeDrawerTask] + ' is ready (generator-only). '
            + (advisoryCount === 1 ? '1 optional note below.' : advisoryCount + ' optional notes below.');
        } else {
          summaryEl.textContent = result.items.length === 1
            ? '1 prerequisite missing for ' + taskLabels[activeDrawerTask] + '.'
            : result.items.length + ' prerequisites missing for ' + taskLabels[activeDrawerTask] + '.';
        }
      }
      const itemsList = get(root, 'ai-readiness-items');
      if (itemsList) {
        itemsList.replaceChildren();
        for (const item of result.items) {
          const row = element('li');
          row.className = 'bp-readiness-item';
          if (row.dataset) row.dataset.prereq = item.id;
          const heading = element('span', item.label);
          heading.className = 'bp-readiness-item-title';
          const detail = element('p', item.detail);
          detail.className = 'bp-readiness-item-detail';
          row.append(heading, detail);
          itemsList.append(row);
        }
        for (const advisory of result.advisories ?? []) {
          const row = element('li');
          row.className = 'bp-readiness-item';
          if (row.dataset) row.dataset.advisory = advisory.id;
          const heading = element('span', advisory.label);
          heading.className = 'bp-readiness-item-title';
          const detail = element('p', advisory.detail);
          detail.className = 'bp-readiness-item-detail';
          row.append(heading, detail);
          itemsList.append(row);
        }
      }
      const actionsBox = get(root, 'ai-readiness-actions');
      if (actionsBox) {
        const activeEl = document.activeElement;
        const wasFocusInActions = Boolean(activeEl && (actionsBox.contains?.(activeEl) || actionsBox.children?.includes?.(activeEl)));
        const focusedActionKey = wasFocusInActions ? (activeEl.dataset?.actionKey ?? null) : null;
        const desiredActions = [];
        const seenTargets = new Set();
        for (const item of [...result.items, ...(result.advisories ?? [])]) {
          if (!item.actionLabel || !item.focusTarget || seenTargets.has(item.focusTarget)) continue;
          seenTargets.add(item.focusTarget);
          desiredActions.push({ key: item.focusTarget, label: item.actionLabel });
        }
        const existingByKey = new Map();
        for (const child of actionsBox.children ?? []) {
          const key = child.dataset?.actionKey;
          if (key) existingByKey.set(key, child);
        }
        const nextButtons = desiredActions.map((entry, idx) => {
          const reused = existingByKey.get(entry.key);
          const actionBtn = reused ?? button(entry.label, () => focusReadinessTarget(entry.key));
          actionBtn.textContent = entry.label;
          // Inactive source, key and permission panels cannot receive focus.
          // Keep the sequence visible without bouncing the user back to settings.
          const requiresGenerator = !entry.key.startsWith('settings_');
          const needsConsent = entry.key.startsWith('consent_');
          actionBtn.disabled = (requiresGenerator && (!settings?.enabled || !settings.generator))
            || (needsConsent && activeSession?.aiIdentifiersEligible === false);
          actionBtn.title = actionBtn.disabled ? 'Complete the available setup steps above first.' : '';
          if (actionBtn.dataset) actionBtn.dataset.actionKey = entry.key;
          actionBtn.className = idx === 0 ? 'bp-primary' : '';
          return actionBtn;
        });
        actionsBox.replaceChildren(...nextButtons);
        if (wasFocusInActions) {
          const surviving = focusedActionKey ? nextButtons.find(btn => btn.dataset?.actionKey === focusedActionKey) : null;
          (surviving ?? get(root, 'ai-readiness-drawer-title') ?? drawer)?.focus?.();
        }
      }
      return true;
    }
    function openTaskReadiness(task, options = {}) {
      if (!Object.hasOwn(taskLabels, task) || !activeSession?.document) return { task, ready: false, sessionOpen: false, items: [] };
      const { revealControl, triggerElement, ...readinessOptions } = options;
      const drawer = get(root, 'ai-readiness-drawer');
      const wasOpen = Boolean(drawer && !drawer.hidden);
      const nextTrigger = triggerElement ?? document.activeElement ?? null;
      if ((!wasOpen || activeDrawerTask !== task || triggerElement)
        && nextTrigger && (!drawer || !drawer.contains?.(nextTrigger))) {
        drawerReturnFocus = nextTrigger;
      }
      activeDrawerTask = task;
      activeDrawerOptions = readinessOptions;
      activeDrawerSessionId = activeSession.session?.sessionId ?? null;
      const result = taskReadiness(task, readinessOptions);
      if (result.ready && !(result.advisories?.length > 0)) {
        closeTaskReadiness();
        return result;
      }
      syncTaskReadinessDrawer();
      const aiContainer = get(root, 'workbench-ai');
      if (aiContainer) aiContainer.hidden = false;
      if (revealControl === 'settings') {
        const settingsEl = get(root, 'ai-settings');
        if (settingsEl) {
          settingsEl.hidden = false;
          settingsEl.open = true;
        }
      } else if (revealControl === 'consent') {
        const consentEl = get(root, 'ai-consent');
        if (consentEl && !consentEl.hidden) {
          consentEl.open = true;
          clearConsentHighlight();
          consentEl.querySelector?.('[data-feature="' + task + '"]')?.classList?.add('bp-readiness-highlight');
        }
      }
      if (drawer && !drawer.hidden) {
        drawer.scrollIntoView?.({ block: 'center' });
        (get(root, 'ai-readiness-drawer-title') ?? drawer)?.focus?.();
      }
      return result;
    }
    function syncTaskTriggers() {
      const triggers = get(root, 'ai-task-triggers');
      if (!triggers) return;
      if (!activeSession?.document) {
        triggers.hidden = true;
        return;
      }
      const discoveryBtn = get(root, 'ai-ready-discovery');
      const qaBtn = get(root, 'ai-ready-qa');
      const discoveryReadiness = taskReadiness('discovery');
      const discoveryActionable = !discoveryReadiness.ready || (discoveryReadiness.advisories?.length ?? 0) > 0;
      const qaReady = taskReadiness('qa').ready;
      if (discoveryBtn) discoveryBtn.hidden = !discoveryActionable;
      if (qaBtn) qaBtn.hidden = qaReady;
      triggers.hidden = !discoveryActionable && qaReady;
    }
    get(root, 'ai-readiness-drawer')?.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      closeTaskReadiness({ restoreFocus: true });
    });
    get(root, 'ai-readiness-close')?.addEventListener('click', () => closeTaskReadiness({ restoreFocus: true }));
    get(root, 'ai-ready-discovery')?.addEventListener('click', event => void openTaskReadiness('discovery', { triggerElement: event.currentTarget }));
    get(root, 'ai-ready-qa')?.addEventListener('click', event => void openTaskReadiness('qa', { triggerElement: event.currentTarget }));
    get(root, 'ai-consent-features')?.addEventListener('change', event => {
      if (event.target?.name === 'screening') {
        syncTaskTriggers();
        if (activeDrawerTask === 'discovery') {
          activeDrawerOptions = null;
          syncTaskReadinessDrawer();
        }
      }
    });
    let lastMappingReadiness = '';
    function mappingReadiness() {
      if (!activeSession?.document) return { available: false, eligible: false, generatorReady: false, consentReady: false, reason: '' };
      if (activeSession.aiIdentifiersEligible === false) {
        return { available: true, eligible: false, generatorReady: false, consentReady: false, reason: 'Identifiers outside supported AI format' };
      }
      const generator = settings?.generator;
      const canUseGenerator = !!generator && (generator.keyPresent || generator.destinationClass === 'local');
      if (!settings?.enabled || !generator) {
        return { available: true, eligible: true, generatorReady: false, consentReady: consentGrantedFeatures.has('mapping'), reason: 'Enable AI and configure a generator in AI settings' };
      }
      if (!canUseGenerator) {
        return { available: true, eligible: true, generatorReady: false, consentReady: consentGrantedFeatures.has('mapping'), reason: 'Enter a generator API key in AI settings' };
      }
      return { available: true, eligible: true, generatorReady: true, consentReady: consentGrantedFeatures.has('mapping'), reason: '' };
    }
    function observeEvidence() {
      const stamp = activeSession ? JSON.stringify([activeSession.session.sessionId, activeSession.snapshot?.digest, activeSession.snapshot?.generation, activeSession.mutationEpoch]) : '';
      if (stamp === evidenceStamp) return;
      evidenceStamp = stamp;
      evidenceGeneration++;
      const warnings = activeSession?.aiEvidenceWarnings ?? [];
      get(root, 'ai-evidence').hidden = !activeSession?.document?.evidence.some(row => row.sourceRef?.startsWith('blueprint-ai-'));
      const mappings = get(root, 'ai-mapping-attributions');
      mappings.replaceChildren(...(activeSession?.aiMappingAttributions ?? []).map(({ sourcePath, targetPath, reviewerRole }) =>
        element('li', sourcePath + ' to ' + targetPath + ' · Reviewed by ' + reviewerRole)));
      savedDiscovery.replaceChildren(...(activeSession?.aiDiscoveryAttributions ?? []).map(row => {
        const record = element('details');
        record.append(element('summary', proposalLabels[row.kind] + ' · Reviewed by ' + row.reviewerRole));
        if (row.explanation) record.append(element('p', row.explanation));
        for (const [role, destination] of [['Generator', row.generator], ['Screener', row.screener]]) {
          if (destination) record.append(element('p', role + ' · ' + destinationText(destination) + ' · ' + destination.match));
        }
        for (const citation of row.citations) record.append(cite(citation, row.sources[citation.sourceIndex]));
        return record;
      }));
      savedQuestions.replaceChildren(...(activeSession?.aiQuestionAttributions ?? []).map(row => {
        const record = element('details');
        record.append(element('summary', 'Engagement Q&A · ' + row.target.id),
          element('p', 'Generator · ' + destinationText(row.generator) + ' · ' + row.generator.match));
        for (const citation of row.citations) record.append(element('p',
          [citation.ref.type, citation.ref.id, citation.quote ? 'Recorded quote' : citation.fields.join(', '), citation.warning]
            .filter(Boolean).join(' · ')));
        for (const cited of row.passages) record.append(element('blockquote',
          ['Historical extraction', cited.source.memberPath ?? cited.source.name, cited.quote].join(' · ')));
        for (const item of row.context) record.append(element('p', 'Context only · ' + (item.source.memberPath ?? item.source.name)));
        return record;
      }));
      savedContradictions.replaceChildren(...(activeSession?.aiContradictionAttributions ?? []).map(row => {
        const record = element('details');
        record.append(element('summary', 'Contradiction screening · ' + row.target.id + ' · Reviewed by ' + row.reviewerRole));
        record.append(element('p', row.explanation));
        for (const [role, destination] of [['Generator', row.generator], ['Screener', row.screener]]) {
          if (destination) record.append(element('p', role + ' · ' + destinationText(destination) + ' · ' + destination.match));
        }
        return record;
      }));
      const list = get(root, 'ai-evidence-warnings');
      list.replaceChildren();
      get(root, 'ai-evidence-review').replaceChildren();
      for (const warning of warnings) {
        const row = element('li', warning.label);
        const mode = warning.kind === 'notes' ? 'repair_notes' : warning.kind === 'visibility' ? 'restore_visibility' : undefined;
        if (mode && warning.attribution) {
          const title = mode === 'repair_notes' ? 'Update AI evidence notes' : 'Restore AI attribution visibility';
          row.append(' ', button(title, () => void perform('ai-evidence-status', async status => {
            const current = activeSession;
            if (!current) return;
            const reqStamp = stamp;
            const reqGeneration = evidenceGeneration;
            const revision = current.session.revision;
            const review = get(root, 'ai-evidence-review');
            review.replaceChildren();
            let preview;
            try {
              preview = await post('repairs/preview', { mode, attributions: [warning.attribution], revision }, current);
            } catch (error) {
              if (reqStamp !== evidenceStamp || reqGeneration !== evidenceGeneration) return;
              throw error;
            }
            if (reqStamp !== evidenceStamp || reqGeneration !== evidenceGeneration) return;
            const isPlainRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
            const fieldDefs = [
              ['status', 'Status'],
              ['limitations', 'Limitations'],
              ['retiredReason', 'Retired reason'],
            ];
            const validSide = side => isPlainRecord(side)
              && Object.keys(side).length === fieldDefs.length
              && fieldDefs.every(([key]) => Object.hasOwn(side, key) && typeof side[key] === 'string');
            const validChange = change => isPlainRecord(change)
              && Object.keys(change).length === 3
              && Object.hasOwn(change, 'id') && typeof change.id === 'string' && change.id.length > 0
              && validSide(change.before) && validSide(change.after);
            if (!isPlainRecord(preview) || typeof preview.handle !== 'string' || !preview.handle || !Array.isArray(preview.changes) || !preview.changes.length || !preview.changes.every(validChange)) {
              status.textContent = 'Repair preview was incomplete or invalid. Check the session and try again.';
              return;
            }
            const pickSide = side => ({ status: side.status, limitations: side.limitations, retiredReason: side.retiredReason });
            const changes = preview.changes.map(change => ({ id: change.id, before: pickSide(change.before), after: pickSide(change.after) }));
            const secrets = [
              typeof token === 'string' ? token : '',
              typeof current.session?.sessionId === 'string' ? current.session.sessionId : '',
              preview.handle,
            ].filter(Boolean);
            const hasSecret = text => secrets.some(secret => text.includes(secret));
            const changeStrings = changes.flatMap(change => [
              change.id,
              ...fieldDefs.flatMap(([key]) => [change.before[key], change.after[key]]),
            ]);
            if (hasSecret(warning.label) || changeStrings.some(hasSecret)) {
              status.textContent = 'Repair preview contains current session credentials and cannot be displayed.';
              return;
            }
            const card = element('div');
            card.className = 'bp-repair-card';
            const ids = changes.map(change => change?.id).filter(Boolean);
            const meta = element('p', [warning.label, ids.length ? `Attribution ${ids.join(', ')}` : `Attribution ${warning.attribution.id}`].join(' · '));
            meta.className = 'bp-repair-meta';
            card.append(element('h4', title), meta);
            for (const change of changes) {
              const changeBlock = element('section');
              changeBlock.className = 'bp-repair-change';
              const changeHeading = element('h5', `Attribution ${change?.id ?? warning.attribution.id}`);
              changeHeading.className = 'bp-repair-change-title';
              changeBlock.append(changeHeading);
              for (const [key, fieldLabel] of fieldDefs) {
                const beforeText = String(change?.before?.[key] ?? '');
                const afterText = String(change?.after?.[key] ?? '');
                const changed = beforeText !== afterText;
                const fieldRow = element('div');
                fieldRow.className = 'bp-repair-field';
                const fieldHead = element('div');
                fieldHead.className = 'bp-repair-field-head';
                const labelEl = element('span', fieldLabel);
                labelEl.className = 'bp-repair-field-label';
                const badgeEl = element('span', changed ? 'Changed' : 'Unchanged');
                badgeEl.className = changed ? 'bp-repair-changed' : 'bp-repair-unchanged';
                fieldHead.append(labelEl, badgeEl);
                const compare = element('div');
                compare.className = 'bp-repair-compare';
                const buildPane = (sideLabel, valueText, side) => {
                  const pane = element('div');
                  pane.className = 'bp-repair-pane';
                  pane.dataset.side = side;
                  const paneTitle = element('h6', sideLabel);
                  paneTitle.className = 'bp-repair-pane-title';
                  const pre = element('pre', valueText || '(empty)');
                  pre.className = valueText ? 'bp-repair-value' : 'bp-repair-value bp-repair-empty';
                  pre.tabIndex = 0;
                  pane.append(paneTitle, pre);
                  return pane;
                };
                compare.append(buildPane('Current value', beforeText, 'before'), buildPane('Proposed value', afterText, 'after'));
                fieldRow.append(fieldHead, compare);
                changeBlock.append(fieldRow);
              }
              card.append(changeBlock);
            }
            const rawDetails = element('details');
            rawDetails.className = 'bp-repair-raw';
            const rawPre = element('pre', JSON.stringify(changes, null, 2));
            rawPre.className = 'bp-repair-value';
            rawPre.tabIndex = 0;
            rawDetails.append(element('summary', 'Inspect complete changes'), rawPre);
            const actions = element('div');
            actions.className = 'bp-repair-actions';
            const confirm = button('Apply this repair', () => {
              if (busy || reqStamp !== evidenceStamp || reqGeneration !== evidenceGeneration) return;
              if (!window.confirm('Apply this AI evidence repair to the current engagement draft?')) return;
              void perform('ai-evidence-status', async message => {
                if (reqStamp !== evidenceStamp || reqGeneration !== evidenceGeneration) return;
                review.replaceChildren();
                const result = await commitEvidenceRepair(preview.handle, current.snapshot);
                if ((activeSession?.session?.sessionId ?? null) !== current.session.sessionId) return;
                message.textContent = result.ok ? 'Repair applied. Freeze a new baseline when ready to export.'
                  : result.uncertain ? 'The repair outcome is uncertain. Check the server session before trying again.'
                    : 'Apply pending edits and review the current AI evidence before retrying.';
              });
            });
            confirm.className = 'bp-primary';
            actions.append(confirm, button('Cancel repair preview', () => review.replaceChildren()));
            card.append(rawDetails, actions);
            review.replaceChildren(card);
            status.textContent = 'Review the changes before confirming.';
          })));
        }
        list.append(row);
      }
    }
    async function perform(status, action) {
      if (busy) return;
      busy = true;
      const target = get(root, status);
      target.textContent = '';
      try { await action(target); }
      catch { target.textContent = 'Workbench refused the request. Review the current settings and try again.'; }
      finally {
        busy = false;
        if (pendingVerificationPreview) {
          const next = pendingVerificationPreview;
          pendingVerificationPreview = null;
          if (next.sequence === verificationSequence && !verification.hidden && activeSession && finding.value) {
            previewVerification(next.confirmationHandle);
          }
        }
      }
    }
    async function refreshSettings() {
      settings = (await post('settings', { action: 'read' })).settings;
      renderAiSettings(root, { settings, changeKey });
      observe(activeSession);
    }
    async function syncRemainingAllowance() {
      try {
        const next = (await post('settings', { action: 'read' })).settings;
        if (settings && next?.remaining) {
          settings.remaining = next.remaining;
          syncTaskTriggers();
          if (activeDrawerTask) syncTaskReadinessDrawer();
        }
      } catch { /* non-blocking refresh */ }
    }
    async function changeKey(role, action, key) {
      await perform('ai-settings-status', async status => {
        hideProbes();
        await post('key', { action, binding: formBinding(role, settings), ...(action === 'set' ? { key } : {}) });
        await refreshSettings();
        status.textContent = action === 'set' ? 'Key updated for this launch.' : 'Key cleared.';
      });
    }
    const configuration = get(root, 'ai-settings-form');
    const visitSetup = (buttonId, panelId, selector) => {
      get(root, buttonId)?.addEventListener('click', () => {
        const panel = get(root, panelId);
        if (panel.hidden) return;
        panel.open = true;
        const target = panel.querySelector(selector) ?? panel.querySelector('summary');
        target.scrollIntoView({ block: 'center' });
        target.focus({ preventScroll: true });
      });
    };
    visitSetup('ai-setup-settings', 'ai-settings', 'input[name=enabled]');
    visitSetup('ai-setup-tests', 'ai-settings', '#ai-prepare-probes');
    visitSetup('ai-setup-consent', 'ai-consent', 'input[name=authorizer]');
    configuration.addEventListener('change', event => {
      if (event.target.name === 'withScreener') toggleScreener(root, event.target.checked);
    });
    configuration.addEventListener('submit', event => {
      event.preventDefault();
      const { elements } = configuration;
      const role = name => {
        const versionLabel = elements[name + 'Version'].value.trim();
        return { kind: elements[name + 'Kind'].value, canonicalBaseUrl: elements[name + 'Base'].value.trim(),
          requestedModel: elements[name + 'Model'].value.trim(), ...(versionLabel ? { versionLabel } : {}) };
      };
      const preferences = {
        generator: role('generator'), ...(elements.withScreener.checked ? { screener: role('screener') } : {}),
        caps: { requests: elements.requests.valueAsNumber, bodyBytes: Math.round(elements.bodyBytes.valueAsNumber * bytesPerMB), estimatedTokens: elements.estimatedTokens.valueAsNumber },
      };
      void perform('ai-settings-status', async status => {
        hideProbes();
        await post('settings', { action: 'apply', enabled: elements.enabled.checked, preferences });
        await refreshSettings();
        status.textContent = 'AI settings applied.';
      });
    });
    get(root, 'ai-save-preferences').addEventListener('click', () => void perform('ai-settings-status', async status => {
      await post('settings', { action: 'save' });
      status.textContent = 'AI preferences saved.';
    }));
    function showProbes(previews) {
      const controls = get(root, 'ai-probes');
      controls.replaceChildren();
      for (const preview of previews) {
        const article = element('section');
        article.id = 'ai-probe-' + preview.probeKind;
        const type = { tool_call: 'tool-call', structured_output: 'structured-output', decision_choice: 'decision-choice' }[preview.probeKind];
        const approve = button('Approve ' + type + ' test', () => void perform('ai-probe-status', async status => {
          approve.disabled = true;
          const result = await post('probes/dispatch', { handle: preview.handle, sha256: preview.sha256 });
          void syncRemainingAllowance();
          if (result.alternate) showProbes([result.alternate]);
          status.textContent = result.status === 'ok' ? 'Connection test passed.'
            : result.alternate ? 'The endpoint declined the schema. Review the alternate test before approving it.' : 'Connection test did not validate.';
        }));
        const selected = preview.probeKind === 'decision_choice' ? settings.screener : settings.generator;
        article.append(element('h4', type[0].toUpperCase() + type.slice(1) + ' test'),
          element('p', destinationText(selected)), element('p', 'Final request address · ' + preview.destination),
          technicalDetails('Inspect exact probe payload & SHA-256 digest',
            element('p', 'SHA-256 ' + preview.sha256), element('pre', preview.body)),
          approve);
        controls.append(article);
      }
    }
    get(root, 'ai-prepare-probes').addEventListener('click', () => void perform('ai-probe-status', async status => {
      showProbes((await post('probes/preview', {})).previews);
      status.textContent = 'Review the exact request and digest before approving a test.';
    }));
    function download(session) {
      const statusId = session ? 'ai-consent-status' : 'ai-probe-status';
      void perform(statusId, async status => {
        const { data } = await post('activity/download', {}, session);
        const bytes = Uint8Array.from(window.atob(data), character => character.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
        const link = Object.assign(element('a'), { href: url, download: session ? 'blueprint-session-activity.json' : 'blueprint-launch-activity.json' });
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
        status.textContent = 'Activity download prepared.';
      });
    }
    get(root, 'ai-launch-log').addEventListener('click', () => download());
    get(root, 'ai-session-log').addEventListener('click', () => { if (activeSession) download(activeSession); });
    const consentForm = get(root, 'ai-consent-form');
    consentForm.addEventListener('submit', event => {
      event.preventDefault();
      if (!activeSession || switchingSession) return;
      let command;
      try { command = readConsent(consentForm, settings); }
      catch (error) { get(root, 'ai-consent-status').textContent = error.message; return; }
      const targetSession = activeSession;
      const baseStamp = consentBaseStamp;
      const screenerGen = consentScreenerGen;
      const hasScreener = command.features.some(item => item.roles?.includes('screener'));
      void perform('ai-consent-status', async status => {
        const request = post('consent', command, targetSession);
        const entry = { session: targetSession, promise: request };
        pendingConsent = entry;
        try {
          await request;
        } finally {
          if (pendingConsent === entry) pendingConsent = null;
        }
        if (switchingSession || activeSession?.session?.sessionId !== targetSession.session.sessionId) {
          await postWithStatus('consent', { action: 'revoke' }, targetSession).catch(() => undefined);
          return;
        }
        if (baseStamp === consentBaseStamp && (!hasScreener || screenerGen === consentScreenerGen)) {
          verificationConsentVersion++;
          consentGrantedFeatures = new Set(command.features.map(item => item.feature));
          consentGrantRoles = new Set(command.features.flatMap(item => item.roles ?? []));
          consentGrantedDetails = new Map(command.features.map(item => [item.feature, {
            roles: new Set(item.roles ?? []),
            dataClasses: new Set(item.dataClasses ?? []),
            optIns: new Set(item.optIns ?? []),
          }]));
          clearMappingReview();
          clearDiscoveryReview();
          clearDiscoveryRun();
          clearVerification();
          clearQuestionAuthorization();
          clearContradictionPanel();
          clearExternalSensitivity();
          status.textContent = 'Consent recorded for this session.';
          observe(activeSession);
        }
      });
    });
    get(root, 'ai-revoke-consent').addEventListener('click', () => {
      if (!activeSession) return;
      const baseStamp = consentBaseStamp;
      void perform('ai-consent-status', async status => {
        await post('consent', { action: 'revoke' }, activeSession);
        if (baseStamp === consentBaseStamp) {
          verificationConsentVersion++;
          consentGrantedFeatures = new Set();
          consentGrantRoles = new Set();
          consentGrantedDetails = new Map();
          clearMappingReview();
          clearDiscoveryReview();
          clearDiscoveryRun();
          clearVerification();
          resetQuestionPanel();
          clearContradictionPanel();
          clearExternalSensitivity();
          status.textContent = 'Consent revoked.';
          observe(activeSession);
        }
      });
    });
    void perform('ai-settings-status', async () => {
      await refreshSettings();
      get(root, 'workbench-ai').hidden = false;
    });
    async function openMappingForId(mappingId, expected = {}) {
      if (!activeSession?.document || !mappingId) return;
      if (activeSession.aiIdentifiersEligible === false) {
        openTaskReadiness('mapping');
        mappingStatus.textContent = 'AI assistance is unavailable for engagements containing identifiers outside the supported AI format.';
        return;
      }
      const generator = settings?.generator;
      const canUseGenerator = !!generator && (generator.keyPresent || generator.destinationClass === 'local');
      if (!settings?.enabled || !canUseGenerator) {
        openTaskReadiness('mapping', { revealControl: 'settings', mappingOptions: [] });
        get(root, 'ai-settings-status').textContent = !settings?.enabled || !generator
          ? 'Enable AI and configure a generator above before suggesting field pairs.'
          : 'Enter a generator API key above before suggesting field pairs.';
        return;
      }
      const expectedCatalogGen = expected.catalogGeneration ?? activeDesign?.catalogGeneration;
      const expectedBindingsGen = expected.bindingsGeneration ?? activeDesign?.bindingsGeneration;
      const mappingRow = activeSession.document.technical?.mappings?.find(row => row.id === mappingId && row.status === 'active');
      if (!mappingRow || !activeDesign?.bindingsConfirmed || !bindingObject(mappingRow.sourceObjectId)
        || !bindingObject(mappingRow.targetObjectId) || activeDesign.catalogGeneration !== expectedCatalogGen
        || activeDesign.bindingsGeneration !== expectedBindingsGen) {
        mappingStatus.textContent = 'Catalog or binding generation changed; refresh prerequisites and retry.';
        return;
      }
      const readiness = taskReadiness('mapping', { mappingOptions: [] });
      if (!readiness.ready) {
        const reveal = readiness.items.some(item => item.group === 'settings' || item.group === 'key')
          ? 'settings'
          : readiness.items.some(item => item.group === 'consent') ? 'consent' : undefined;
        openTaskReadiness('mapping', { revealControl: reveal, mappingOptions: [] });
        if (reveal === 'consent') {
          get(root, 'ai-consent-status').textContent = 'Grant Mapping consent before previewing field suggestions.';
        }
        return;
      }
      closeTaskReadiness();
      mappingDraft.value = mappingId;
      clearMappingReview();
      renderMappingOptions();
      mappingPanel.hidden = false;
      mappingPanel.scrollIntoView?.({ block: 'center' });
      mappingDraft.focus?.();
      await previewMapping({ catalogGeneration: expectedCatalogGen, bindingsGeneration: expectedBindingsGen });
    }
    const aiLinkRankerEnabled = Boolean(typeof document !== 'undefined' && document.querySelector?.('meta[name="workbench-ai-link-ranker"][content="on"]'));
    async function previewAiLinkRank(relation, sourceId, confirmationHandle) {
      if (!aiLinkRankerEnabled || !activeSession?.document) return { ok: false, error: 'ai_link_rank_unavailable' };
      if (!settings?.enabled || !consentGrantedFeatures.has('link_ranking')) {
        return { ok: false, error: 'consent_required' };
      }
      try {
        const result = await post('link-rank/preview', {
          relation,
          sourceId,
          ...(confirmationHandle ? { confirmationHandle } : {}),
        }, activeSession, false);
        return result;
      } catch {
        return { ok: false, error: 'ai_request_refused' };
      }
    }
    async function dispatchAiLinkRank(handle, digest) {
      if (!aiLinkRankerEnabled || !activeSession?.document) return { ok: false, error: 'ai_link_rank_unavailable' };
      try {
        const result = await post('link-rank/dispatch', { handle, digest }, activeSession);
        return result;
      } catch {
        return { ok: false, error: 'ai_request_refused' };
      }
    }
    function aiLinkRankReadiness() {
      return {
        enabled: aiLinkRankerEnabled,
        aiEnabled: Boolean(settings?.enabled),
        consented: consentGrantedFeatures.has('link_ranking'),
      };
    }
    return {
      observe,
      cancelForSessionSwitch,
      openVerificationForFinding,
      openMappingForId,
      mappingReadiness,
      taskReadiness,
      openTaskReadiness,
      closeTaskReadiness,
      ...(aiLinkRankerEnabled ? { previewAiLinkRank, dispatchAiLinkRank, aiLinkRankReadiness } : {}),
      notifyExternalBaselineChanged: observeExternalSensitivity,
    };
  }
  window.WorkbenchAi = { renderAiSettings, renderConsent, groupDiscoveryProposals, renderDiscoveryReview, mount,
    remediation: code => typeof code === 'string' && Object.hasOwn(remediationMessages, code) ? remediationMessages[code] : undefined };
})();
