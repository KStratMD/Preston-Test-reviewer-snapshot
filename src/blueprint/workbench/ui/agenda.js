/* global self, document, window, Option */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchAgenda = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_AGENDA_BYTES = 512 * 1024;
  const MAX_AGENDA_ROWS = 5000;
  const SERVER_VALIDATE_LIMIT = 700 * 1024;
  const REASONS = {
    stale_selection: 'A chosen item is no longer open. List the open decisions again.',
    invalid_selection: 'Each chosen item needs a recipient and reviewed wording, and each recipient can be named only once for an item.',
    private_text: 'The wording repeats private text, such as an answer, a note, a source, a rate or a record ID. Write the question in your own words.',
    not_shared: 'The chosen record is not shared any more. Choose another, or write the wording.',
    agenda_too_large: 'The dates file is too large.',
    invalid_agenda: 'The dates file could not be read. Choose the file that this page downloaded.',
    engagement_mismatch: 'The dates file belongs to another engagement.',
    session_changed: 'The engagement changed. List the open decisions again.',
    secret_detected: 'The text seems to hold a password or key. Remove it and try again.',
    ineligible_date: 'Tracking dates can only be saved for open decisions that remain when the file is reopened.',
  };
  const explain = code => Object.hasOwn(REASONS, code ?? '') ? REASONS[code] : 'That did not work, and nothing was changed. Try again.';
  const STAGES = { business_review: 'Blocks business review', technical_handoff: 'Blocks technical handoff', scope_acceptance: 'Needed for recorded acceptance' };
  const SHARED = [['requirement', 'scope', 'requirements'], ['outcome', 'scope', 'outcomes'], ['inclusion', 'scope', 'inclusions'], ['exclusion', 'scope', 'exclusions'], ['deliverable', 'delivery', 'deliverables'], ['milestone', 'delivery', 'milestones'], ['acceptance_criterion', 'delivery', 'acceptanceCriteria'], ['decision', null, 'decisions']];
  const ID_PATTERN = /\b(?:req|del|risk|fu|dec|inc|exc|out|ac|ms|map|obj|sys|tr|own|ev|q|resp|contra|bl|acc|pkg|eng|link)_[a-f0-9]{4,}\b|\bx-[a-f0-9]{6,}\b/gi;
  const RECORD_PREFIX_TYPES = {
    map: 'mapping', risk: 'risk', req: 'requirement', inc: 'inclusion', cr: 'change_request',
    ac: 'acceptance_criterion', sys: 'system', obj: 'object', own: 'ownership', tr: 'transport',
    del: 'deliverable', q: 'question', fu: 'follow_up', contra: 'contradiction', dec: 'decision', ev: 'evidence',
  };
  const FINDING_LABELS = {
    synthetic_tests_not_run: 'Synthetic mapping check not run',
    synthetic_tests_failed: 'Synthetic mapping check failed',
    synthetic_tests_stale: 'Synthetic mapping check out of date',
    contract_validation_not_run: 'Technical contract validation not run',
    contract_validation_failed: 'Technical contract validation failed',
    contract_validation_stale: 'Technical contract validation out of date',
    contract_not_projectable: 'Technical contract incomplete',
    contract_semantic_issue: 'Technical contract issue',
    risk_without_disposition: 'Risk disposition',
    requirement_uncovered: 'Requirement coverage',
    inclusion_unlinked: 'Unlinked inclusion',
    inclusion_unresolved_incomplete: 'Unresolved inclusion',
    change_request_open: 'Open change request',
    tolerance_unspecified: 'Acceptance criterion tolerance',
    imported_findings_undispositioned: 'Imported findings disposition',
    draft_changed_since_baseline: 'Draft changed since baseline',
    no_baseline: 'No review baseline',
    none_recorded: 'Scope acceptance not recorded',
    revoked_or_superseded: 'Scope acceptance superseded or revoked',
    conditional: 'Conditional scope acceptance',
    awaiting_reconfirmation: 'Scope acceptance awaiting reconfirmation',
    rejected: 'Scope acceptance rejected',
    purpose_missing: 'Missing engagement purpose',
    outcomes_missing: 'Missing outcomes',
    requirement_or_deliverable_missing: 'Missing requirement or deliverable',
    inclusions_exclusions_missing: 'Missing inclusions or exclusions',
    responsibility_missing: 'Unassigned responsibility',
    acceptance_criteria_missing: 'Missing acceptance criteria',
    commercial_inputs_undispositioned: 'Undispositioned commercial inputs',
    systems_missing: 'Missing systems',
    objects_missing: 'Missing objects',
    no_mapping_selected: 'No mapping selected for delivery',
    system_incomplete: 'Incomplete system record',
    object_system_unresolved: 'Unresolved object system',
    object_api_missing: 'Missing API object',
    object_key_missing: 'Missing object key field',
    ownership_unresolved: 'Incomplete ownership rule',
    ownership_missing: 'Missing ownership rule',
    transport_unresolved: 'Incomplete transport record',
    design_reference_unresolved: 'Unresolved mapping objects',
    mapping_contract_invalid: 'Invalid field mapping',
    golden_cases_missing: 'Missing synthetic golden case',
    mapping_tests_not_applicable_while_selected: 'Mapping tests marked not applicable',
    profile_conflict_selected_mapping: 'Selected mapping conflicts with profile',
    not_applicable_reason_missing: 'Missing not-applicable reason',
    not_applicable_conflicts_profile: 'Not-applicable marker conflicts with profile',
  };
  function utf8ByteLength(text) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).byteLength;
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }
  function cleanLabel(value) {
    return String(value ?? '')
      .replace(ID_PATTERN, '')
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,;:])/g, '$1')
      .trim();
  }
  function evidenceKey(state) {
    return JSON.stringify([
      state?.technicalEvidenceDigest ?? null,
      state?.contractValidation?.coveredContractDigest ?? null,
      state?.contractValidation?.ok ?? null,
    ]);
  }
  function stripMarkdownStructure(value) {
    return String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/(^|\n)[ \t]*>[ \t]+(?!(?:[ \t]|[=<>]|[+-~]?(?:\d|\.\d)|[$€£¥][ \t]*\d))/g, '$1')
      .replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g, '$1')
      .replace(/(?<![\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?![\w*])/g, '$1')
      .replace(/~~([^\s~](?:[^~]*[^\s~])?)~~/g, '$1');
  }
  function scrubPlainText(value) {
    return stripMarkdownStructure(value)
      .replace(ID_PATTERN, '')
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]+([.,;:])/g, '$1')
      .trim();
  }
  function effectiveMeetingDates(item, notesByKey) {
    if (item?.sessionOnly) return { due: '', lastContact: '' };
    const raw = typeof notesByKey?.get === 'function' ? (notesByKey.get(item.key) || {}) : (notesByKey?.[item.key] || {});
    return { due: raw.due || '', lastContact: raw.lastContact || '' };
  }
  function meetingMetaText(item, dates) {
    const stageText = item.stage && Object.hasOwn(STAGES, item.stage) ? STAGES[item.stage] : 'Blocks no stage';
    const dueText = item.sessionOnly ? 'Session-only (not dated)' : dates.due ? `Due ${dates.due}` : 'No due date';
    const contactText = !item.sessionOnly && dates.lastContact ? `Last contact ${dates.lastContact}` : '';
    return [stageText, dueText, contactText].filter(Boolean).join(' · ');
  }
  function groupMeetingRows(items = [], notesByKey = new Map()) {
    const groups = new Map();
    items.forEach((item, index) => {
      const owner = item.owner || null;
      if (!groups.has(owner)) groups.set(owner, []);
      groups.get(owner).push({ item, index, dates: effectiveMeetingDates(item, notesByKey) });
    });
    return [...groups]
      .sort(([a], [b]) => Number(!a) - Number(!b))
      .map(([owner, rows]) => [
        owner,
        rows.sort((a, b) => Number(!a.dates.due) - Number(!b.dates.due) || a.dates.due.localeCompare(b.dates.due)),
      ]);
  }
  function formatMeetingPlainText({ title, items = [], notesByKey = new Map(), displayIdentifier = v => String(v ?? '') } = {}) {
    const lines = [
      'Internal meeting decisions summary (private — do not send to a client)',
      `Engagement: ${scrubPlainText(title) || 'Untitled engagement'}`,
      `Open decisions: ${items.length}`,
      '',
    ];
    for (const [owner, rows] of groupMeetingRows(items, notesByKey)) {
      const ownerLabel = owner ? `Owner: ${scrubPlainText(displayIdentifier(owner))}` : 'Unassigned';
      lines.push(`${ownerLabel} (${rows.length})`);
      rows.forEach(({ item, dates: row }, idx) => {
        const subject = scrubPlainText(item.subject) || 'Open item';
        const nextText = scrubPlainText(item.nextAction);
        const meta = meetingMetaText(item, row);
        lines.push(`${idx + 1}. ${subject}`);
        if (nextText) lines.push(`   Next: ${nextText}`);
        lines.push(`   ${meta}`);
      });
      lines.push('');
    }
    if (!items.length) lines.push('No open decisions.');
    return lines.join('\n').trim() + '\n';
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /** The list is worked out by the host from the records. Only dates and draft wording live here, and only until the page closes. */
  function mount({ life, openRecord, onDates = () => {}, onDateSelection = () => {} }) {
    const get = id => document.getElementById(id);
    const message = get('agenda-message'); const list = get('agenda-list'); const drafts = get('agenda-drafts');
    const ineligibleNotice = get('agenda-ineligible-dates');
    const ineligibleText = get('agenda-ineligible-dates-text');
    const removeIneligible = get('agenda-remove-ineligible-dates');
    const buttons = ['agenda-refresh', 'agenda-draft', 'agenda-dates', 'agenda-file'].map(get);
    let items = null; let notes = new Map(); let knownLabels = new Map(); let sessionId = null; let digest = null; let evidenceDigest = null; let wanted = false; let refreshReason = 'The engagement changed, so the list was updated.'; let running = false; let agendaJson = null; let edits = 0; let updating = false; let next = null;
    let noticeKeys = []; let noticeSummary = '';
    const note = key => { if (!notes.has(key)) notes.set(key, { due: '', lastContact: '', recipient: '', wording: '', shared: '', reviewed: false }); return notes.get(key); };
    const element = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
    const meeting = get('agenda-meeting'); const preview = get('meeting-preview');
    function closeMeeting() {
      if (!preview) return;
      preview.hidden = true;
      const back = get('agenda-return'); back.hidden = true; preview.append(back);
      get('meeting-items').replaceChildren(); get('meeting-count').textContent = '';
      meeting.setAttribute('aria-expanded', 'false'); meeting.textContent = 'Meeting agenda';
    }
    function syncMeeting(state) {
      if (!meeting) return;
      meeting.disabled = !items?.length || wanted || running || state.busy || Object.keys(state.pending ?? {}).length > 0;
      if (meeting.disabled && !preview.hidden) closeMeeting();
    }
    const withdrawDrafts = () => { edits++; closeMeeting(); drafts.hidden = true; drafts.replaceChildren(); agendaJson = null; };
    const dates = () => [...notes].filter(([, row]) => row.due || row.lastContact).map(([key, row]) => ({ key, ...(row.due ? { due: row.due } : {}), ...(row.lastContact ? { lastContact: row.lastContact } : {}) }));
    const isQueueCurrent = () => Boolean(listCurrent && items && !wanted && !running && !updating);
    const eligibleKeys = () => new Set((items ?? []).filter(item => !item.sessionOnly).map(item => item.key));
    const sessionOnlyKeys = () => new Set((items ?? []).filter(item => item.sessionOnly).map(item => item.key));
    const isSessionOnlyKey = key => sessionOnlyKeys().has(key)
      || /^finding:(?:synthetic_tests_(?:failed|stale)|contract_validation_(?:failed|stale)):/.test(key);
    const eligibleDates = () => {
      const open = eligibleKeys();
      return dates().filter(row => open.has(row.key));
    };
    const closedDates = () => {
      const open = eligibleKeys();
      return dates().filter(row => !open.has(row.key) && !isSessionOnlyKey(row.key));
    };
    const sessionOnlyDates = () => {
      const open = eligibleKeys();
      return dates().filter(row => !open.has(row.key) && isSessionOnlyKey(row.key));
    };
    function labelForKey(key) {
      const queued = items?.find(item => item.key === key);
      const cached = queued?.subject || knownLabels.get(key);
      if (cached) {
        const cleaned = cleanLabel(cached);
        if (cleaned) return cleaned;
      }
      const doc = life.state().document;
      const parts = String(key ?? '').split(':');
      const [kind, second = '', third = ''] = parts;
      if (kind === 'question') return cleanLabel(doc?.discovery?.questions?.find(r => r.id === second)?.text) || 'Closed question';
      if (kind === 'unknown') return cleanLabel(doc?.scope?.unknowns?.find(r => r.id === second)?.statement) || 'Closed unknown';
      if (kind === 'follow_up') return cleanLabel(doc?.discovery?.followUps?.find(r => r.id === second)?.text) || 'Closed follow-up';
      if (kind === 'contradiction') {
        const conflict = doc?.discovery?.contradictions?.find(r => r.id === second);
        return cleanLabel(conflict && doc?.discovery?.questions?.find(q => q.id === conflict.questionId)?.text) || 'Closed conflicting answers';
      }
      if (kind === 'finding') {
        const base = Object.hasOwn(FINDING_LABELS, second)
          ? FINDING_LABELS[second]
          : second ? (second.charAt(0).toUpperCase() + second.slice(1).replace(/_/g, ' ')) : 'Closed readiness finding';
        const prefix = third.split('_')[0];
        const refType = Object.hasOwn(RECORD_PREFIX_TYPES, prefix) ? RECORD_PREFIX_TYPES[prefix] : null;
        if (refType && doc && window.WorkbenchView?.describeRecordRef) {
          const described = window.WorkbenchView.describeRecordRef(doc, { type: refType, id: third });
          const fallbackRaw = `${refType} ${third}`;
          if (described && described !== fallbackRaw && !described.includes(third) && !ID_PATTERN.test(described)) {
            ID_PATTERN.lastIndex = 0;
            return `${base} (${described})`;
          }
          ID_PATTERN.lastIndex = 0;
        }
        return base;
      }
      return 'Closed decision';
    }
    function clearedList(rows, currentByKey, limit = 5) {
      const labels = rows.map(row => {
        const now = currentByKey.get(row.key);
        const fields = !now ? '' : [row.due && !now.due ? 'due date' : '', row.lastContact && !now.lastContact ? 'last contact' : ''].filter(Boolean).join(' and ');
        return fields ? `${labelForKey(row.key)} (${fields})` : labelForKey(row.key);
      });
      if (labels.length <= limit) return labels.join(', ');
      return `${labels.slice(0, limit).join(', ')}, and ${labels.length - limit} more`;
    }
    function describeList(rows, limit = 5) {
      const labels = rows.map(row => labelForKey(row.key));
      if (labels.length <= limit) return labels.join(', ');
      const rest = labels.length - limit;
      return `${labels.slice(0, limit).join(', ')}, and ${rest} more`;
    }
    function updateIneligibleNotice() {
      if (!ineligibleNotice || !ineligibleText) return;
      if (isQueueCurrent()) {
        const closed = closedDates();
        const sessionOnly = sessionOnlyDates();
        const bad = [...closed, ...sessionOnly];
        noticeKeys = bad.map(row => row.key);
        if (!bad.length) {
          noticeSummary = '';
          ineligibleText.textContent = '';
          ineligibleNotice.hidden = true;
          if (removeIneligible) { removeIneligible.hidden = true; removeIneligible.disabled = true; }
          return;
        }
        if (closed.length && sessionOnly.length) {
          noticeSummary = "These dates can't be kept in a private working file. Kept in the separate dates file: "
            + describeList(closed) + '. Not kept in either file (session-only): ' + describeList(sessionOnly) + '.';
        } else if (closed.length) {
          noticeSummary = "These dates can't be kept in a private working file, but the separate dates file keeps them: "
            + describeList(closed) + '.';
        } else {
          noticeSummary = "These dates can't be kept in a private working file or the separate dates file (session-only): "
            + describeList(sessionOnly) + '.';
        }
        ineligibleText.textContent = noticeSummary;
        ineligibleNotice.hidden = false;
        if (removeIneligible) { removeIneligible.hidden = false; removeIneligible.disabled = false; }
        return;
      }
      if (!noticeKeys.length) {
        noticeSummary = '';
        ineligibleText.textContent = '';
        ineligibleNotice.hidden = true;
      } else {
        ineligibleText.textContent = (noticeSummary ? noticeSummary + ' ' : '')
          + (running ? 'Updating open decisions...' : 'Refresh open decisions before removing these dates.');
        ineligibleNotice.hidden = false;
      }
      if (removeIneligible) { removeIneligible.hidden = true; removeIneligible.disabled = true; }
    }
    removeIneligible?.addEventListener('click', () => {
      if (!isQueueCurrent() || !noticeKeys.length) return;
      let targets = [...noticeKeys];
      // Closed dates can still go in the separate dates file, and dates entered in this session exist only here,
      // so removing them needs an explicit yes. Declining removes only the dates neither file can keep.
      const closedTargets = targets.filter(key => !isSessionOnlyKey(key) && (notes.get(key)?.due || notes.get(key)?.lastContact));
      if (closedTargets.length) {
        const ask = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm.bind(window) : () => false;
        const closedCount = countDates(closedTargets.map(key => notes.get(key)));
        const yes = ask(`Also remove ${closedCount === 1 ? '1 closed date' : `${closedCount} closed dates`}? The separate dates file can keep closed dates. Any you entered or changed in this session exist only here and will be lost unless you have downloaded the dates file since.`);
        if (!yes) targets = targets.filter(key => isSessionOnlyKey(key));
      }
      let removed = false;
      for (const key of targets) {
        const row = notes.get(key);
        if (row && (row.due || row.lastContact)) {
          row.due = '';
          row.lastContact = '';
          removed = true;
        }
      }
      if (!removed) return;
      withdrawDrafts();
      render();
      if (!dates().length) onDates(false);
      message.textContent = 'Removed dates that cannot be kept in a private working file.';
    });

    // Only the two tracking dates cross the private-save boundary. Neither
    // message content nor a review choice belongs in a reopened draft.
    const include = get('include-dates');
    const countDates = rows => rows.reduce((count, row) => count + Number(!!row.due) + Number(!!row.lastContact), 0);
    let dateReceipt = null;
    let listCurrent = false;
    function dateSelection() {
      const all = dates();
      const total = countDates(all);
      const stale = total > 0 && (!listCurrent || !items || wanted || updating);
      const open = stale ? new Set() : eligibleKeys();
      const eligible = all.filter(row => open.has(row.key));
      const sessionOnly = stale ? 0 : countDates(all.filter(row => !open.has(row.key) && isSessionOnlyKey(row.key)));
      const selected = include?.checked ? eligible : [];
      const included = countDates(selected);
      const closed = total - countDates(eligible) - sessionOnly;
      return { selected, included, omitted: total - included, total, closed, sessionOnly, stale };
    }
    function showDateOption() {
      const option = get('private-dates-option');
      if (!option || !include) return;
      const { included, omitted, total, closed, sessionOnly, stale } = dateSelection();
      if (!total) include.checked = true;
      get('include-dates-label').hidden = !total || (!stale && closed + sessionOnly === total);
      const blocked = stale && include.checked;
      onDateSelection();
      option.dataset.empty = String(!total);
      get('private-dates-scope').textContent = !total ? 'No open tracking dates to include (0 included · 0 omitted)' : blocked
        ? 'Refresh open decisions before including ' + total + (total === 1 ? ' tracking date.' : ' tracking dates.')
        : included + (included === 1 ? ' date' : ' dates') + ' included · ' + omitted + ' omitted';
      const detail = get('private-dates-detail');
      const separableOmitted = omitted - sessionOnly;
      detail.textContent = !total ? '' : stale
        ? 'The list needs refreshing. You can save dates in a separate private file.'
        : closed && sessionOnly
          ? 'This file keeps only open dates. Keep closed dates in the separate dates file; session-only dates cannot be kept in either file.'
          : sessionOnly && !separableOmitted
            ? 'This file keeps open dates. Session-only dates cannot be kept in a private working file or the separate dates file.'
            : sessionOnly
              ? 'Open dates can be kept in this file or the separate dates file; session-only dates cannot be kept in either file.'
              : closed
                ? 'Some decisions are no longer open. Keep their dates in a separate private file.'
                : !included
                  ? 'Dates will stay out of this file. Save them separately to keep them.'
                  : 'Includes due and last-contact dates for open decisions.';
      detail.hidden = !total;
      option.dataset.warning = String(!!omitted || stale);
      get('refresh-save-dates').hidden = !stale;
      get('save-dates-separately').hidden = !separableOmitted && !stale;
    }
    include?.addEventListener('change', showDateOption);
    get('refresh-save-dates')?.addEventListener('click', () => {
      if (!running) void run(() => refresh('Open decisions updated.'), true);
    });
    function restoreDates(rows) {
      for (const row of rows) Object.assign(note(row.key), { due: row.due ?? '', lastContact: row.lastContact ?? '' });
      showDateOption();
      onDates(false);
      if (items) render();
      else if (rows.length && !running) void run(() => refresh('Tracking dates restored.'), true);
    }
    function rememberDates(id, selected) {
      dateReceipt = {
        id,
        rows: (selected ?? []).map(row => ({ key: row.key, due: row.due || '', lastContact: row.lastContact || '' })),
      };
    }
    function confirmDates(id) {
      const receipt = dateReceipt;
      dateReceipt = null;
      if (!receipt || receipt.id !== id) return null;
      const savedByKey = new Map(receipt.rows.map(row => [row.key, row]));
      const all = dates();
      const unsaved = all.filter(row => {
        const saved = savedByKey.get(row.key);
        // Only populated fields that are new or changed are unsaved; cleared fields are reported separately below.
        return !saved || (!!row.due && row.due !== saved.due) || (!!row.lastContact && row.lastContact !== saved.lastContact);
      });
      // A date (or one date field) in the stored download that has since been cleared means the stored file is out of date too.
      const currentByKey = new Map(all.map(row => [row.key, row]));
      const cleared = receipt.rows.filter(row => {
        const now = currentByKey.get(row.key);
        return !now || (row.due && !now.due) || (row.lastContact && !now.lastContact);
      });
      const clearedText = cleared.length
        ? `The stored file still has dates you cleared after downloading it (${clearedList(cleared, currentByKey)}). Prepare another download to remove them.`
        : '';
      if (!unsaved.length && !cleared.length) {
        onDates(false);
        return { message: '', open: 0, closed: 0, sessionOnly: 0, stale: false };
      }
      if (cleared.length) onDates(true);
      const stale = !listCurrent || !items || wanted || updating;
      if (stale) {
        return {
          message: ' Some tracking dates were not in this download. Refresh open decisions to check them, or download the separate dates file.'
            + (clearedText ? ` ${clearedText}` : ''),
          open: 0,
          closed: 0,
          sessionOnly: 0,
          stale: true,
        };
      }
      const openKeys = eligibleKeys();
      const unsavedOpen = unsaved.filter(row => openKeys.has(row.key));
      const unsavedSessionOnly = unsaved.filter(row => !openKeys.has(row.key) && isSessionOnlyKey(row.key));
      const unsavedClosed = unsaved.filter(row => !openKeys.has(row.key) && !isSessionOnlyKey(row.key));
      if (!unsavedOpen.length && !unsavedClosed.length && !cleared.length) onDates(false);
      const parts = clearedText ? [clearedText] : [];
      if (unsavedOpen.length) {
        parts.push('Some open tracking dates were not in this download — prepare another private working file download or use the separate dates file to keep them.');
      }
      if (unsavedClosed.length) {
        parts.push(`Closed dates were not in the private working file, but the separate dates file keeps them (${describeList(unsavedClosed)}).`);
      }
      if (unsavedSessionOnly.length) {
        parts.push(`Session-only dates cannot be kept in either the private working file or the separate dates file (${describeList(unsavedSessionOnly)}).`);
      }
      return {
        message: parts.length ? ' ' + parts.join(' ') : '',
        open: unsavedOpen.length,
        closed: unsavedClosed.length,
        sessionOnly: unsavedSessionOnly.length,
        stale: false,
      };
    }
    function invalidateDates() {
      listCurrent = false;
      showDateOption();
      updateIneligibleNotice();
    }
    function field(text, key, name, type, subject) {
      const label = element('label', `${text} `); const input = element(type === 'textarea' ? 'textarea' : 'input');
      if (type !== 'textarea') input.type = type;
      input.setAttribute('aria-label', `${text}: ${subject}`);
      const row = note(key);
      if (type === 'checkbox') input.checked = row[name]; else { input.value = row[name]; if (type !== 'date') input.maxLength = type === 'textarea' ? 20000 : 200; }
      input.addEventListener('input', () => {
        row[name] = type === 'checkbox' ? input.checked : input.value; withdrawDrafts();
        if (type === 'date') { showDateOption(); onDates(true); }
        if (name === 'wording' || name === 'recipient') unreview(key, input);
      });
      label.append(input); return label;
    }
    /** A change to what the recipient would read needs a new review. */
    function unreview(key, near) { note(key).reviewed = false; const box = near.closest('details')?.querySelector('input[type=checkbox]'); if (box) box.checked = false; }
    function sharedChoice(key, subject, own) {
      const label = element('label', 'Or use the text of a shared record '); const select = element('select'); select.setAttribute('aria-label', `Or use the text of a shared record: ${subject}`);
      // The shared text is used as it stands, so typed wording is closed rather than silently ignored.
      const close = () => { own.disabled = !!select.value; }; select.append(new Option('Write my own wording', ''));
      const doc = life.state().document;
      for (const [type, section, collection] of SHARED) for (const record of (section ? doc?.[section] : doc)?.[collection] ?? []) {
        if (record.status === 'active' && record.shareable === true && record.supersededById === undefined && record.revokedReason === undefined) select.append(new Option(record.statement ?? record.title, `${type}:${record.id}`));
      }
      select.value = note(key).shared; if (select.selectedIndex < 0) { select.value = ''; note(key).shared = ''; }
      select.addEventListener('change', () => { note(key).shared = select.value; close(); withdrawDrafts(); unreview(key, select); });
      close();
      label.append(select); return label;
    }
    function evidence(item) {
      const doc = life.state().document; const block = element('ul');
      for (const ref of item.evidenceRefs) {
        const answer = ref.type === 'response' ? doc?.discovery?.responses?.find(row => row.id === ref.id) : null;
        const proof = ref.type === 'evidence' ? doc?.evidence?.find(row => row.id === ref.id) : null;
        block.append(element('li', answer ? `${window.WorkbenchView.displayIdentifier(answer.respondentRole)}: ${answer.text} (${answer.evidenceLabel})` : proof ? `${proof.statement} (${proof.label})` : `${ref.type} ${ref.id}`));
      }
      return block;
    }
    function render() {
      showDateOption();
      updateIneligibleNotice();
      const order = items ?? [];
      list.replaceChildren(...order.map(item => {
        const row = element('li'); row.dataset.agendaKey = item.key;
        const title = element('strong', item.subject);
        row.append(title, element('p', `${item.stage ? STAGES[item.stage] : 'Blocks no stage'}. ${item.reasons.filter(reason => reason !== item.subject).join(' ')}`), element('p', `Owner: ${item.owner ? window.WorkbenchView.displayIdentifier(item.owner) : 'not assigned'}. Next: ${item.nextAction}`));
        for (const check of item.checks) row.append(element('p', `Proposed check (${check.area}): ${check.check}`));
        if (item.evidenceRefs.length) row.append(element('p', 'Evidence'), evidence(item));
        const actions = element('div'); actions.className = 'bp-finish-actions';
        const open = element('button', 'Open the record'); open.type = 'button'; open.setAttribute('aria-label', `Open the record: ${item.subject}`);
        open.addEventListener('click', () => openRecord({ code: item.code ?? 'open_record', records: item.refs })); actions.append(open);
        const question = item.refs.find(ref => ref.type === 'question');
        if (question) { const answer = element('button', 'Record an answer'); answer.type = 'button'; answer.setAttribute('aria-label', `Record an answer: ${item.subject}`); answer.addEventListener('click', () => openRecord({ code: 'open_record', records: [question] })); actions.append(answer); }
        const wording = field('Wording for the recipient', item.key, 'wording', 'textarea', item.subject); const hint = element('p', 'For more than one recipient, put a semicolon between the names. Each gets the same wording in a separate draft.'); hint.className = 'bp-hint';
        const draft = element('details'); draft.append(element('summary', 'Add to a follow-up draft'), field('Recipient', item.key, 'recipient', 'text', item.subject), hint, wording, sharedChoice(item.key, item.subject, wording.querySelector('textarea')), field('I have reviewed this wording', item.key, 'reviewed', 'checkbox', item.subject));
        if (item.sessionOnly) {
          const noteHint = element('p', 'Dates are unavailable for this item because it only exists in this session and cannot be saved in a private working file.');
          noteHint.className = 'bp-hint';
          row.append(actions, noteHint, draft);
        } else {
          row.append(actions, field('Due date', item.key, 'due', 'date', item.subject), field('Last contact', item.key, 'lastContact', 'date', item.subject), draft);
        }
        return row;
      }));
      if (items && !items.length) list.append(element('li', 'Nothing is open.'));
    }
    function showMeeting() {
      if (meeting.disabled) return;
      if (!preview.hidden) { closeMeeting(); return; }
      const container = get('meeting-items');
      container.replaceChildren();
      for (const [owner, rows] of groupMeetingRows(items, notes)) {
        const group = element('ol');
        container.append(element('h4', (owner ? 'Owner · ' + window.WorkbenchView.displayIdentifier(owner) : 'Unassigned') + ' (' + rows.length + ')'), group);
        for (const { item, index, dates: row } of rows) {
          const entry = element('li');
          entry.append(element('strong', item.subject), element('p', item.nextAction),
            element('small', meetingMetaText(item, row)));
          const link = element('button', 'Review details'); link.type = 'button';
          link.setAttribute('aria-label', 'Review details for ' + item.subject);
          link.addEventListener('click', () => {
            const target = list.children[index];
            const back = get('agenda-return'); back.hidden = false; target.querySelector('.bp-finish-actions').append(back);
            (target.querySelector('input[type="date"]') ?? target.querySelector('button'))?.focus();
          });
          entry.append(link); group.append(entry);
        }
      }
      get('meeting-count').textContent = items.length + (items.length === 1 ? ' open decision' : ' open decisions') + ' · Review dates with the team. Save private work includes dates for open decisions by default.';
      preview.hidden = false; meeting.setAttribute('aria-expanded', 'true'); meeting.textContent = 'Close meeting agenda';
      get('meeting-title').focus();
    }
    meeting?.addEventListener('click', showMeeting);
    get('copy-meeting-summary')?.addEventListener('click', () => {
      if (!items?.length) { message.textContent = 'List open decisions before copying a summary.'; return; }
      const title = life.state().document?.context?.title ?? '';
      const plain = formatMeetingPlainText({
        title,
        items,
        notesByKey: notes,
        displayIdentifier: window.WorkbenchView?.displayIdentifier ?? (v => String(v ?? '')),
      });
      if (life.hasCredentialInRenderPayload?.(plain)) { message.textContent = REASONS.secret_detected; return; }
      const writer = navigator?.clipboard?.writeText;
      if (typeof writer !== 'function') { message.textContent = 'Clipboard copy is not available in this browser.'; return; }
      void writer.call(navigator.clipboard, plain).then(
        () => { message.textContent = 'Plain-text meeting summary copied to clipboard. Keep it internal.'; },
        () => { message.textContent = 'Could not copy the summary to the clipboard.'; },
      );
    });
    get('agenda-return')?.addEventListener('click', () => get('meeting-title').focus());
    get('agenda-panel').addEventListener('toggle', () => {
      if (!get('agenda-panel').open) { closeMeeting(); return; }
      if (!items && !running && life.state().session) void run(() => refresh('Open decisions updated.'), true);
    });
    async function refresh(text, file) {
      const result = await life.decisionQueue(file);
      if (!result.ok) {
        listCurrent = false;
        showDateOption();
        updateIneligibleNotice();
        message.textContent = result.needsEdits ? 'Apply or discard your unsaved edits, then list the open decisions.' : result.stale ? REASONS.session_changed : explain(result.error);
        return false;
      }
      if (file !== undefined) for (const row of result.dates) Object.assign(note(row.key), { due: row.due ?? '', lastContact: row.lastContact ?? '' });
      // Display the current statement in both views. Keep the queue keys and references intact for dates and drafts.
      const doc = life.state().document;
      const risks = new Map((doc?.scope?.risks ?? []).map(row => [row.id, row.statement]));
      items = result.items.map(item => {
        const mapping = item.kind === 'finding' && item.refs.find(ref => ref.type === 'mapping');
        const mappingPrefix = mapping ? 'Mapping ' + mapping.id : '';
        if (mapping && item.subject.startsWith(mappingPrefix) && /^[\s:]/.test(item.subject.slice(mappingPrefix.length))) {
          const label = window.WorkbenchView.describeRecordRef(doc, mapping);
          const name = label === 'mapping ' + mapping.id ? 'This mapping' : 'M' + label.slice(1);
          const subject = name + item.subject.slice(mappingPrefix.length);
          return { ...item, subject, reasons: item.reasons.filter(reason => reason !== item.subject) };
        }
        if (item.code !== 'risk_without_disposition') return item;
        const statement = risks.get(item.refs.find(ref => ref.type === 'risk')?.id);
        const subject = 'Decide how to handle this risk' + (statement ? ' — ' + statement : '');
        return { ...item, subject, reasons: item.reasons.filter(reason => reason !== item.subject),
          nextAction: 'Discuss whether to accept, mitigate, transfer or defer the risk. Record who will act and why.' };
      });
      for (const item of items) knownLabels.set(item.key, item.subject);
      listCurrent = true; withdrawDrafts(); render();
      message.textContent = file !== undefined && result.stale ? 'Dates loaded. The engagement changed since these dates were saved, so check each one.' : text;
      return true;
    }
    /** One request at a time. What the user asks for during an automatic update runs right after it. */
    async function run(action, automatic = false) {
      if (running && updating) { next = action; message.textContent = 'The list is being updated. Your request comes next.'; return; }
      if (running) { message.textContent = 'Still working on the last request. Try again when it finishes.'; return; }
      running = true; updating = automatic; showDateOption(); updateIneligibleNotice(); for (const button of buttons) button.setAttribute('aria-disabled', 'true');
      syncMeeting(life.state());
      try { await action(); } finally { running = false; updating = false; showDateOption(); updateIneligibleNotice(); for (const button of buttons) button.removeAttribute('aria-disabled'); const waiting = next; next = null; if (waiting) void run(waiting); else sync(life.state()); }
    }

    get('agenda-refresh').addEventListener('click', () => void run(async () => { await refresh('List updated.'); }));
    get('agenda-file').addEventListener('change', () => void run(async () => {
      const file = get('agenda-file').files?.[0]; if (!file) return;
      const own = sessionId;
      if (file.size > MAX_AGENDA_BYTES) { message.textContent = REASONS.agenda_too_large; return; }
      let text; try { text = await file.text(); } catch { message.textContent = 'The file could not be read. Choose it again.'; return; }
      finally { get('agenda-file').value = ''; } // so the same file can be chosen again
      if (own === sessionId) await refresh('Dates loaded.', text);
    }));
    get('agenda-dates').addEventListener('click', () => void run(async () => {
      const started = edits;
      const eligible = eligibleDates();
      const closed = closedDates();
      const excludedSessionOnly = sessionOnlyDates();
      const result = await life.draftAgenda({ dates: eligible, selections: [] });
      if (started !== edits) { message.textContent = 'Dates or drafts changed. Check them and download the dates again.'; return; }
      if (!result.ok) { message.textContent = result.needsEdits ? 'Apply or discard your unsaved edits first.' : result.message || explain(result.error); return; }
      let payload = result.agendaJson;
      if (closed.length) {
        let parsed;
        try { parsed = JSON.parse(result.agendaJson); } catch { parsed = null; }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.dates)) {
          message.textContent = 'The combined dates file could not be built and was not downloaded. Remove closed dates you no longer need and try again. Dates you entered or changed in this session exist only here until you download them.';
          return;
        }
        const combined = [...parsed.dates, ...closed];
        parsed.dates = combined;
        payload = `${JSON.stringify(parsed, null, 2)}\n`;
        const payloadBytes = utf8ByteLength(payload);
        if (payloadBytes > SERVER_VALIDATE_LIMIT) {
          message.textContent = 'The combined dates file exceeds the 512 KiB limit and was not downloaded. Remove closed dates you no longer need and try again. Dates you entered or changed in this session exist only here until you download them.';
          return;
        }
        const validated = await life.decisionQueue(payload);
        if (started !== edits) { message.textContent = 'Dates or drafts changed. Check them and download the dates again.'; return; }
        if (!validated.ok || validated.stale || combined.length > MAX_AGENDA_ROWS || payloadBytes > MAX_AGENDA_BYTES) {
          if (validated.needsEdits) { message.textContent = 'Apply or discard your unsaved edits first.'; return; }
          if (validated.stale || validated.error === 'session_changed') { message.textContent = REASONS.session_changed; return; }
          if (validated.error === 'secret_detected') { message.textContent = REASONS.secret_detected; return; }
          if (combined.length > MAX_AGENDA_ROWS) {
            message.textContent = 'The combined dates file exceeds the 5,000-date limit and was not downloaded. Remove closed dates you no longer need and try again. Dates you entered or changed in this session exist only here until you download them.';
            return;
          }
          if (payloadBytes > MAX_AGENDA_BYTES || validated.error === 'agenda_too_large' || validated.status === 413) {
            message.textContent = 'The combined dates file exceeds the 512 KiB limit and was not downloaded. Remove closed dates you no longer need and try again. Dates you entered or changed in this session exist only here until you download them.';
            return;
          }
          message.textContent = 'The combined dates file could not be validated and was not downloaded. Remove closed dates you no longer need and try again. Dates you entered or changed in this session exist only here until you download them.';
          return;
        }
      }
      download('agenda.private.json', payload, 'application/json');
      message.textContent = excludedSessionOnly.length
        ? 'Dates file downloaded with open and closed dates. Session-only dates were excluded because neither file can keep them. Keep this file private, next to the saved engagement.'
        : 'Dates file downloaded. Keep it private, next to the saved engagement.';
      onDates(false);
    }));
    get('agenda-draft').addEventListener('click', () => void run(async () => {
      const open = new Set((items ?? []).map(item => item.key));
      const chosen = [...notes].filter(([key, row]) => open.has(key) && (row.reviewed || row.recipient.trim() || row.wording.trim() || row.shared));
      if (chosen.some(([, row]) => !row.reviewed)) { message.textContent = 'Review each line and tick its box before you prepare the drafts.'; return; }
      const started = edits; const names = row => { const list = row.recipient.split(';').map(name => name.trim()).filter(Boolean); return list.length ? list : ['']; };
      const result = await life.draftAgenda({ dates: eligibleDates(), selections: chosen.flatMap(([key, row]) => names(row).map(recipient => ({ key, recipient, reviewed: true, ...(row.shared ? { sharedRef: { type: row.shared.split(':')[0], id: row.shared.split(':')[1] } } : { wording: row.wording }) }))) });
      if (started !== edits) { message.textContent = 'Something changed while the drafts were prepared, so they were not shown. Review the wording, then prepare them again.'; return; }
      if (!result.ok) { withdrawDrafts(); message.textContent = result.needsEdits ? 'Apply or discard your unsaved edits first.' : result.message || explain(result.error); return; }
      const part = (heading, text, name, recipient) => {
        const block = element('section'); if (recipient) block.dataset.agendaRecipient = recipient;
        const save = element('button', `Download ${heading.toLowerCase()}`); save.type = 'button'; save.addEventListener('click', () => download(name, text, 'text/plain'));
        block.append(element('h4', heading), element('pre', text), save); return block;
      };
      drafts.replaceChildren(part('Internal list', result.draft.internal, 'open-decisions.internal.txt'), ...result.draft.recipients.map((row, index) => part(`Draft for ${row.recipient}`, row.text, `follow-up-${index + 1}.draft.txt`, row.recipient)));
      drafts.hidden = false; message.textContent = 'Drafts prepared. Nothing was sent. The check finds copied phrases only, not single words or private facts in other words, so read each draft before you copy it.';
    }));

    /** Called on every render of the shell. A committed change works the list out again and needs each line reviewed again. */
    function sync(state) {
      const nextSession = state.session?.sessionId ?? null;
      const nextDigest = state.snapshot?.digest ?? null;
      const nextEvidence = evidenceKey(state);
      if (nextSession !== sessionId) onDates(false);
      if (nextSession !== sessionId) {
        items = null; notes = new Map(); knownLabels = new Map(); wanted = false; dateReceipt = null;
        noticeKeys = []; noticeSummary = '';
        invalidateDates(); withdrawDrafts(); list.replaceChildren(); message.textContent = ''; get('agenda-file').value = ''; get('agenda-panel').open = false;
      } else if ((nextDigest !== digest || nextEvidence !== evidenceDigest) && items) {
        refreshReason = nextDigest !== digest
          ? 'The engagement changed, so the list was updated.'
          : 'Technical check results changed, so the list was updated.';
        wanted = true;
        invalidateDates(); withdrawDrafts(); for (const row of notes.values()) row.reviewed = false;
      }
      sessionId = nextSession; digest = nextDigest; evidenceDigest = nextEvidence;
      syncMeeting(state);
      if (!wanted || running || state.busy) return;
      wanted = false;
      if (Object.keys(state.pending ?? {}).length) {
        items = null; listCurrent = false; list.replaceChildren(); showDateOption(); updateIneligibleNotice();
        message.textContent = 'The engagement changed. Apply or discard your unsaved edits, then list the open decisions.';
        return;
      }
      const updateText = refreshReason;
      void run(async () => {
        if (!await refresh(updateText)) {
          items = null; listCurrent = false; list.replaceChildren(); showDateOption(); updateIneligibleNotice();
        }
      }, true);
    }
    return { sync, syncMeeting, restoreDates, dateSelection, rememberDates, confirmDates, invalidateDates };
  }
  return { mount, explain, formatMeetingPlainText };
}));
