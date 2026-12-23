/* global self, document, window */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchIntake = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_INTAKE_BYTES = 64 * 1024;
  const REASONS = {
    intake_too_large: 'The intake file is over 64 KiB. Shorten it and try again.',
    invalid_intake: 'The intake file could not be read. Start from the blank intake form and keep its field names.',
    customer_mismatch: 'The customer reference in the file differs from this engagement. Open the matching engagement, or correct the file.',
    session_changed: 'The engagement changed while the file was read. Check the file again.',
    secret_detected: 'The intake file seems to hold a password or key. Remove it and try again.',
  };
  const explain = code => Object.hasOwn(REASONS, code ?? '') ? REASONS[code] : 'The intake file could not be checked. Nothing was changed.';
  const PROCESSES = ['order_to_cash', 'purchase_to_pay'];
  const EMPTY = { source: null, target: null, erp: null, process: 'order_to_cash', entityCount: null, monthlyVolume: null, cutoff: null, currencies: [], outcomes: [], exclusions: [], missingSamples: [] };
  const blankIntake = (customerRef, process = 'order_to_cash') => {
    const selected = PROCESSES.includes(process) ? process : 'order_to_cash';
    const intakeVersion = selected === 'purchase_to_pay' ? 2 : 1;
    return `${JSON.stringify({ intakeVersion, customerRef, ...EMPTY, process: selected }, null, 2)}\n`;
  };
  // Both the form and CSV are adapters into the host's versioned v1/v2 intake validator.
  const KEYS = ['source','target','erp','entityCount','monthlyVolume','time','timeZone','currencies','outcomes','exclusions','missingSamples'];
  const CSV_KEYS = ['process', ...KEYS];
  const MANY = new Set(['outcomes','exclusions','missingSamples','currencies']);
  const template = ['field,value', 'customerRef,', ...CSV_KEYS.map(key => key + ',')].join('\r\n') + '\r\n';
  function invalid(field, message) { throw Object.assign(new Error(message), { field }); }
  function bounded(text) {
    if (new TextEncoder().encode(text).length > MAX_INTAKE_BYTES) invalid('', 'Keep the intake under 64 KiB. Shorten the details and try again.');
  }
  function readGuided(fields, customerRef) {
    const value = field => (fields[field] ?? '').trim();
    const rawProcess = value('process') || 'order_to_cash';
    if (!PROCESSES.includes(rawProcess)) invalid('process', 'Use order_to_cash or purchase_to_pay for the meeting pattern.');
    const intakeVersion = rawProcess === 'purchase_to_pay' ? 2 : 1;
    const intake = { intakeVersion, customerRef, ...EMPTY, process: rawProcess };
    if (!KEYS.some(key => value(key))) invalid('source', 'Enter at least one intake detail or try the fictional example.');
    for (const key of ['source', 'target']) {
      if (value(key).length > 500) invalid(key, 'Use 500 characters or fewer per system.');
      intake[key] = value(key) || null;
    }
    if (!['','netsuite','business_central','other'].includes(value('erp'))) invalid('erp', 'Use netsuite, business_central or other for the ERP, or leave it blank.');
    intake.erp = value('erp') || null;
    for (const key of ['entityCount', 'monthlyVolume']) {
      if (!value(key)) continue;
      if (!/^\d+$/.test(value(key)) || Number(value(key)) > 1000000000) invalid(key, 'Enter a whole number from 0 to 1,000,000,000.');
      intake[key] = Number(value(key));
    }
    if (value('time') || value('timeZone')) {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value('time'))) invalid('time', 'Enter a daily close time in hours and minutes, or clear the time zone.');
      const timeZone = value('timeZone');
      try {
        if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(timeZone)) throw new Error();
        new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions();
      } catch { invalid('timeZone', 'Enter a valid time zone such as America/Denver or UTC, or clear the close time.'); }
      intake.cutoff = { time: value('time'), timeZone };
    }
    for (const key of MANY) {
      const currency = key === 'currencies';
      const list = currency ? value(key).toUpperCase().split(/[,\s]+/).filter(Boolean) : value(key).split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      if (currency && ((value(key) && !list.length) || list.some(item => !/^[A-Z]{3}$/.test(item)))) invalid(key, 'Use three-letter currency codes such as USD, CAD.');
      if (list.length > 50 || list.some(item => item.length > 500)) invalid(key, 'Use up to 50 entries, each 500 characters or fewer.');
      if (new Set(list.map(item => item.toLowerCase().replace(/\s+/g, ' '))).size !== list.length) invalid(key, 'An entry appears more than once. Keep one copy.');
      intake[key] = list;
    }
    bounded(JSON.stringify(intake));
    return intake;
  }
  // Deliberately one record per line. Quoted commas and doubled quotes are text.
  function readCsv(content) {
    bounded(content);
    const rows = content.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
    if (rows.shift()?.trim() !== 'field,value') invalid('', 'Use the CSV header field,value and put one detail on each line.');
    const fields = Object.create(null);
    for (const [index, line] of rows.entries()) {
      if (!line.trim()) continue;
      const parts = /^([A-Za-z]+),("(?:[^"]|"")*"|[^",]*)$/.exec(line);
      if (!parts || (parts[1] !== 'customerRef' && !CSV_KEYS.includes(parts[1]))) invalid('', 'Check row ' + (index + 2) + ' against the two-column CSV template.');
      const [, key, cell] = parts;
      const value = cell.startsWith('"') ? cell.slice(1,-1).replace(/""/g, '"') : cell;
      if (Object.hasOwn(fields, key) && !MANY.has(key)) invalid(key, 'The CSV lists ' + key + ' more than once. Keep one row.');
      fields[key] = fields[key] ? fields[key] + '\n' + value : value;
    }
    if (!fields.customerRef?.trim()) invalid('', 'Include the customerRef row from the CSV template.');
    return readGuided(fields, fields.customerRef);
  }
  const TOPICS = {
    goals: 'Goals', systems: 'Systems', integrationPaths: 'Integration paths', objects: 'Business records',
    ownership: 'Record ownership', mappings: 'Field mappings', exceptions: 'Exceptions', approvals: 'Approvals',
    dlp: 'Data protection', testPlan: 'Test plan', exclusions: 'Outside scope', risks: 'Risks',
  };
  function topic(path) {
    if (Object.hasOwn(TOPICS, path)) return TOPICS[path];
    const label = path.replace(/^squire\.(?:o2c|p2p)\.v1\./, '').replace(/-/g, ' ').replace(/^netsuite /, 'NetSuite ').replace(/^bc /, 'Business Central ');
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  const mib = bytes => `${Math.floor(bytes / (1024 * 1024))} MiB`;
  const limitText = limits => `One AI discovery run takes up to ${limits.files} files, ${mib(limits.bytesPerFile)} each and ${mib(limits.bytesPerRun)} in all. Sending any file still needs AI consent and your approval.`;

  /** A plain-text list for the person preparing the meeting. It holds only questions that are already in the engagement. */
  function preparationList({ title, customerRef, revision, preview, limits }) {
    const approved = preview.existingMatches.filter(row => row.status === 'active');
    const list = (rows, none) => rows.length ? rows : [none];
    return [
      'INTERNAL: meeting preparation list. Do not send to the client.',
      `${title} (${customerRef}). Revision ${revision}.`,
      '',
      'Files to ask for',
      ...list(preview.missingSamples.map(value => `[ ] ${value}`), 'None listed on the intake form.'),
      limitText(limits),
      '',
      'Questions to ask, in order',
      ...list(approved.flatMap((row, index) => [`${index + 1}. ${row.question}`, '   Who can answer: not assigned', '   Answer:']), 'No intake questions have been added to the engagement.'),
      '',
      'Still blank on the intake form',
      ...list(preview.unresolved.map(row => `[ ] ${row.label}`), 'Nothing.'),
      '',
      'Stated on the intake form, not yet recorded as a response',
      ...list(preview.uncaptured.map(row => `[ ] ${row.label}: ${row.value}`), 'Nothing.'),
      '',
    ].join('\n');
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /** The preview is a proposal in this page only. A changed engagement, file or session clears it. */
  function mount({ life, onIntake = () => {}, draftResponse }) {
    const get = id => document.getElementById(id);
    const panel = get('intake-panel'); const input = get('intake-file'); const message = get('intake-message'); const review = get('intake-review');
    const apply = get('intake-apply'); const print = get('intake-list');
    let shown = null; let text = null; let sequence = 0; let running = false; let sessionId = null; let digest = null;
    const clear = () => { sequence++; shown = null; review.hidden = true; for (const id of ['intake-context', 'intake-questions', 'intake-notes']) get(id).replaceChildren(); };
    // Not `disabled`: a disabled button drops keyboard focus while it works.
    const buttons = () => { for (const button of [apply, print, get('intake-check'), get('intake-preview'), save, get('intake-select-questions'), get('intake-clear-questions')]) if (running) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled'); };
    const element = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };

    const guided = get('intake-guided'); const save = get('intake-save');
    const control = name => guided.elements.namedItem(name);
    const selected = () => {
      const count = review.querySelectorAll('[data-intake-choice]:checked').length;
      get('intake-selected').textContent = count + (count === 1 ? ' item chosen' : ' items chosen');
    };
    let fromForm = false; let dirty = false; let applying = false;
    const changed = value => { dirty = value; onIntake(value); };
    const mayLeave = () => !dirty || window.confirm('Leave this meeting intake behind? Download a private intake first if you want to keep it.');
    const processSelect = get('intake-process-select');
    const selectedProcess = () => (processSelect && PROCESSES.includes(processSelect.value) ? processSelect.value : 'order_to_cash');
    const PROCESS_COPY = {
      order_to_cash: {
        hint: 'This form suggests questions about orders and payments. Review them before adding anything. Everything stays on this computer and no AI is used.',
        volumeLabel: 'Orders per month',
        cutoffLabel: 'Daily close time',
        sourcePlaceholder: 'e.g. Northwind Storefront',
        targetPlaceholder: 'e.g. Order processing',
        outcomesPlaceholder: 'Reconcile every paid order',
        exclusionsPlaceholder: 'Store hardware',
        samplesPlaceholder: 'Partial refund export',
      },
      purchase_to_pay: {
        hint: 'This form suggests questions about purchase orders, goods receipts, and vendor bills. Review them before adding anything. Everything stays on this computer and no AI is used.',
        volumeLabel: 'Vendor invoices per month',
        cutoffLabel: 'AP payment cutoff time',
        sourcePlaceholder: 'e.g. Alder Procurement Portal',
        targetPlaceholder: 'e.g. Accounts payable ERP',
        outcomesPlaceholder: 'Match approved vendor bills to purchase orders before AP posting',
        exclusionsPlaceholder: 'Employee expense reimbursements',
        samplesPlaceholder: 'Three-way match variance sample',
      },
    };
    function syncProcessCopy() {
      const copy = PROCESS_COPY[selectedProcess()];
      const hint = get('intake-pattern-hint');
      if (hint) hint.textContent = copy.hint;
      const vol = get('intake-volume-label');
      if (vol) vol.textContent = copy.volumeLabel;
      const cut = get('intake-cutoff-label');
      if (cut) cut.textContent = copy.cutoffLabel;
      if (control('source')) control('source').placeholder = copy.sourcePlaceholder;
      if (control('target')) control('target').placeholder = copy.targetPlaceholder;
      if (control('outcomes')) control('outcomes').placeholder = copy.outcomesPlaceholder;
      if (control('exclusions')) control('exclusions').placeholder = copy.exclusionsPlaceholder;
      if (control('missingSamples')) control('missingSamples').placeholder = copy.samplesPlaceholder;
    }
    processSelect?.addEventListener('change', () => {
      syncProcessCopy();
      input.value = '';
      invalidate();
    });
    function clearError() {
      get('intake-field-error')?.remove();
      for (const field of ['process', ...KEYS]) {
        control(field)?.removeAttribute('aria-invalid');
        control(field)?.removeAttribute('aria-describedby');
      }
    }
    function reset() {
      guided.reset();
      syncProcessCopy();
      clearError();
      changed(false);
    }
    function invalidate() {
      clear(); text = null; message.textContent = '';
      clearError();
      changed(KEYS.some(field => control(field).value !== ''));
    }
    guided.addEventListener('input', () => { input.value = ''; invalidate(); });
    get('intake-example').addEventListener('click', () => {
      if (applying || (KEYS.some(key => control(key).value) && !window.confirm('Replace these form inputs with fictional details?'))) return;
      const currentProcess = selectedProcess();
      reset(); input.value = '';
      if (processSelect) processSelect.value = currentProcess;
      syncProcessCopy();
      const example = currentProcess === 'purchase_to_pay'
        ? { source: 'Alder Procurement Portal', target: 'Alder ERP', erp: 'netsuite', entityCount: '3', monthlyVolume: '850',
          currencies: 'USD, EUR', time: '16:00', timeZone: 'America/Chicago', outcomes: 'Match approved vendor bills to purchase orders and receipts before AP posting',
          exclusions: 'Employee expense reimbursements', missingSamples: 'Three-way match variance sample\nVendor credit memo export' }
        : { source: 'Northwind Storefront', target: 'Northwind ERP', erp: 'other', entityCount: '2', monthlyVolume: '1200',
          currencies: 'USD, CAD', time: '17:00', timeZone: 'America/Denver', outcomes: 'Reconcile each paid order at daily close',
          exclusions: 'Store hardware', missingSamples: 'Partial refund export\nDaily settlement file' };
      for (const [key, value] of Object.entries(example)) control(key).value = value;
      invalidate(); control('source').focus();
    });
    get('intake-clear').addEventListener('click', () => {
      if (applying || !mayLeave()) return;
      reset(); invalidate(); control('source').focus();
    });
    get('intake-csv').addEventListener('click', () => download('meeting-intake-template.csv', template, 'text/csv'));
    guided.addEventListener('submit', event => {
      event.preventDefault();
      void run(async () => {
        clear(); input.value = ''; text = null; fromForm = true;
        const state = life.state();
        if (!state.session) return;
        try {
          const fields = Object.fromEntries(KEYS.map(key => [key, control(key).value]));
          fields.process = selectedProcess();
          text = JSON.stringify(readGuided(fields, state.document.context.customerRef));
        } catch (error) {
          message.textContent = error.message;
          const field = error.field && control(error.field);
          if (field) {
            clearError();
            const hint = element('span', error.message); hint.id = 'intake-field-error'; hint.setAttribute('aria-hidden', 'true');
            field.after(hint); field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', 'intake-message'); field.focus();
          }
          else message.focus();
          return;
        }
        if (await check()) reviewed();
      });
    });
    function reviewed() {
      message.textContent = 'Nothing has been added yet. Choose what to add, and edit the wording if you need to.';
      get('intake-review-title').focus();
    }
    save.addEventListener('click', () => {
      if (running || !shown || !text || life.hasCredentialInRenderPayload(text)) return;
      download('meeting-intake.private.json', text, 'application/json');
      if (fromForm) changed(false);
      message.textContent = 'Private intake download prepared. Verify the file where you saved it.';
    });
    review.addEventListener('change', selected);
    function chooseQuestions(checked) {
      if (running || !shown) return;
      for (const box of get('intake-questions').querySelectorAll('[data-intake-choice]')) box.checked = checked;
      selected();
    }
    get('intake-select-questions').addEventListener('click', () => chooseQuestions(true));
    get('intake-clear-questions').addEventListener('click', () => chooseQuestions(false));

    /** An unchecked choice with its editable wording. */
    function choice(id, heading, value, hint) {
      const item = element('li'); const label = element('label'); const box = element('input'); box.type = 'checkbox'; box.dataset.intakeChoice = id;
      label.append(box, ` ${heading}`);
      const area = element('textarea', value); area.value = value; area.maxLength = 20000; area.dataset.intakeText = id; area.setAttribute('aria-label', `Wording for ${heading}`);
      item.append(label, area);
      if (hint) { const note = element('p', hint); note.className = 'bp-hint'; item.append(note); }
      return item;
    }
    function notes(title, rows) {
      if (!rows.length) return [];
      const list = element('ul'); list.append(...rows.map(row => element('li', row)));
      return [element('h5', title), list];
    }
    function intakeFacts(rows) {
      if (!rows.length) return [];
      const list = element('ul');
      const state = life.state();
      const basis = state.snapshot?.digest; const session = state.session?.sessionId;
      for (const row of rows) {
        const item = element('li', row.label + ' · ' + row.value);
        item.dataset.fact = row.field;
        const matches = (state.document.discovery?.questions ?? []).filter(question => question.status === 'active' && question.questionId === row.path);
        if (matches.length === 1 && draftResponse) {
          const button = element('button', 'Draft an answer');
          button.type = 'button'; button.setAttribute('aria-label', 'Draft an answer for ' + row.label + ' · ' + row.value);
          button.addEventListener('click', () => {
            const current = life.state();
            if (!shown || running || current.session?.sessionId !== session || current.snapshot?.digest !== basis || !list.contains(button) || !review.contains(button)) return;
            if (draftResponse(matches[0].id, row.value)) message.textContent = 'The draft is in Responses. Confirm the wording, who said it and when before adding it.';
          });
          item.append(button);
        }
        list.append(item);
      }
      return [element('h5', 'Stated on the form, not yet recorded as a response'), element('p', 'Add the related question first. Then you can draft an answer from the intake. Only a person can confirm the source and record it.'), list];
    }
    function render({ preview, limits }) {
      shown = { preview, limits };
      get('intake-review-title').textContent = fromForm ? 'Review the form · nothing added automatically' : 'Review the file · nothing added automatically';
      get('intake-process').hidden = !preview.contextChanges.length;
      get('intake-context').replaceChildren(...preview.contextChanges.map(row => {
        const item = choice(`context:${row.field}`, 'Current process', row.proposed);
        if (row.replaces) {
          const before = element('p', row.current); before.id = 'intake-before';
          item.className = 'bp-intake-replaces';
          item.prepend(element('strong', 'Replaces existing text'), element('p', 'Current wording'), before, element('p', 'Proposed wording'));
        }
        return item;
      }));
      const count = preview.newQuestions.length;
      get('intake-questions-title').textContent = count === 1 ? '1 proposed question' : count + ' proposed questions';
      get('intake-select-questions').hidden = get('intake-clear-questions').hidden = !count;
      get('intake-questions').replaceChildren(...(count ? preview.newQuestions.map(row => {
        const item = choice(`question:${row.path}`, topic(row.path), row.question);
        const details = element('details'); details.append(element('summary', 'Question reference'), element('code', row.path));
        item.append(details); return item;
      }) : [element('li', 'Every intake question is already in this engagement.')]));
      get('intake-notes').replaceChildren(
        ...notes('Check these', preview.warnings.map(row => row.message)),
        ...notes('Already in this engagement', preview.existingMatches.map(row => `${topic(row.path)}${row.status === 'retired' ? ' (retired, not added again)' : ''}: ${row.question}`)),
        ...notes('Blank on the intake form', preview.unresolved.map(row => row.label)),
        ...intakeFacts(preview.uncaptured),
        ...notes('Files to ask for', preview.missingSamples),
        element('p', limitText(limits)),
      );
      review.hidden = false; selected();
    }
    async function check() {
      clear(); const mine = sequence;
      if (life.hasCredentialInRenderPayload(text)) { message.textContent = REASONS.secret_detected; return false; }
      const result = await life.previewIntake(text);
      if (mine !== sequence) return false;
      if (result.ok && life.hasCredentialInRenderPayload(result.preview)) { message.textContent = REASONS.secret_detected; return false; }
      if (!result.ok) { message.textContent = result.needsEdits ? 'Apply or discard your unsaved edits first.' : result.stale ? REASONS.session_changed : explain(result.error); message.focus(); return false; }
      render(result); return true;
    }
    const rows = kind => [...review.querySelectorAll(`[data-intake-${kind}]`)];
    /** Wording and ticks belong to the person. They carry over to every row that is still on offer. */
    const keep = () => { const ticks = new Map(rows('choice').map(box => [box.dataset.intakeChoice, box.checked])); const words = new Map(rows('text').map(area => [area.dataset.intakeText, area.value]));
      return () => { for (const box of rows('choice')) box.checked = ticks.get(box.dataset.intakeChoice) ?? false; for (const area of rows('text')) area.value = words.get(area.dataset.intakeText) ?? area.value; }; };
    async function run(action) {
      if (running) return;
      running = true; buttons();
      try { await action(); } finally { running = false; buttons(); }
    }

    input.addEventListener('change', () => { clear(); clearError(); text = null; message.textContent = ''; });
    get('intake-blank').addEventListener('click', () => {
      download('squire-intake.private.json', blankIntake(life.state().document?.context?.customerRef ?? '', selectedProcess()), 'application/json');
      message.textContent = 'Blank intake form downloaded. Fill it in with a text editor, then choose it here.';
    });
    get('intake-form').addEventListener('submit', event => {
      event.preventDefault();
      void run(async () => {
        const file = input.files?.[0]; clear();
        if (!file) { message.textContent = 'Choose the intake file first.'; return; }
        if (file.size > MAX_INTAKE_BYTES) { message.textContent = REASONS.intake_too_large; return; }
        const mine = sequence;
        let content; try { content = await file.text(); } catch { message.textContent = 'The file could not be read. Choose it again.'; return; }
        if (mine !== sequence || input.files?.[0] !== file) return;
        fromForm = false;
        try { text = /\.csv$/i.test(file.name) ? JSON.stringify(readCsv(content)) : content; }
        catch (error) { message.textContent = error.message; message.focus(); return; }
        if (await check()) reviewed();
      });
    });
    apply.addEventListener('click', () => void run(async () => {
      if (!shown) return;
      const chosen = new Map([...review.querySelectorAll('[data-intake-choice]')].filter(box => box.checked).map(box => [box.dataset.intakeChoice, [...review.querySelectorAll('[data-intake-text]')].find(area => area.dataset.intakeText === box.dataset.intakeChoice).value]));
      if (!chosen.size) { message.textContent = 'Choose at least one item to add.'; return; }
      if ([...chosen.values()].some(value => !value.trim())) { message.textContent = 'A chosen item has no wording. Enter some, or clear its box.'; return; }
      const process = chosen.get('context:currentProcess');
      const questions = shown.preview.newQuestions.filter(row => chosen.has(`question:${row.path}`)).map(row => ({ path: row.path, question: chosen.get(`question:${row.path}`) }));
      const own = sessionId;
      let result;
      const controls = [...panel.querySelectorAll('input, textarea, select')].filter(field => !field.disabled);
      applying = true;
      for (const field of controls) field.disabled = true;
      try { result = await life.applyIntake({ ...(process === undefined ? {} : { context: { currentProcess: process } }), questions }); }
      finally { applying = false; for (const field of controls) field.disabled = false; }
      if (own !== (life.state().session?.sessionId ?? null)) return;
      // Nothing was added, so the choices stay exactly as they are.
      if (result.needsEdits) { message.textContent = 'Apply or discard your unsaved edits first.'; return; }
      const count = `Added ${result.applied.length}.${result.skipped?.length ? ` Already there: ${result.skipped.join(', ')}.` : ''}`;
      const outcome = result.ok ? `${count} The engagement is unsaved.` : `${count} Not added: ${result.remaining.join(', ')}. Your wording is kept. Check the session, then try again.`;
      // Work the list out again from the live draft, so nothing already added stays on offer.
      const restore = keep(); const back = document.activeElement === apply;
      if (await check()) { restore(); selected(); }
      if (back) { if (review.hidden) get(fromForm ? 'intake-preview' : 'intake-check').focus(); else apply.focus(); }
      message.textContent = outcome;
    }));
    print.addEventListener('click', () => {
      if (running) return;
      const state = life.state(); if (!shown || !state.session) return;
      download('meeting-preparation.internal.txt', preparationList({ title: state.document.context.title, customerRef: state.document.context.customerRef, revision: state.session.revision, ...shown }), 'text/plain');
      message.textContent = 'Preparation list downloaded. It is for internal use and holds only questions already added.';
    });

    /** Called on every render of the shell. */
    function sync(state) {
      const nextSession = state.session?.sessionId ?? null; const nextDigest = state.snapshot?.digest ?? null;
      if (nextSession !== sessionId) { reset(); clear(); text = null; input.value = ''; message.textContent = ''; panel.open = false; }
      else if (nextDigest !== digest && !running && shown) { clear(); message.textContent = 'The engagement changed. Check the file again.'; }
      const context = life.hasCredentialInRenderPayload() ? null : state.document?.context;
      get('intake-customer').textContent = context?.customerRef ?? '';
      const processLabel = get('intake-current-process');
      processLabel.textContent = context?.currentProcess?.trim() ?? '';
      processLabel.hidden = !processLabel.textContent;
      sessionId = nextSession; digest = nextDigest;
    }
    return { sync, mayLeave };
  }
  return { mount, explain, blankIntake, preparationList, readGuided, readCsv };
}));
