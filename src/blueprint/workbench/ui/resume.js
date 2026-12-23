/* global self, document */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchResume = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PARTS = { context: 'engagement details', discovery: 'discovery', scope: 'scope', delivery: 'delivery', technical: 'technical design', evidence: 'evidence', decisions: 'decisions', links: 'links', capabilities: 'capabilities', attachments: 'attachments', 'history.baselines': 'baselines', 'history.acceptances': 'recorded responses' };
  const PANELS = { technical_checks: ['mapping-select', 'Go to the mapping checks'], baseline: ['create-baseline', 'Go to Freeze baseline'], receipts: ['delivery-panel', 'Go to the delivery check'], agenda_dates: ['agenda-panel', 'Go to the dates file'] };
  const SHOWN = 5;
  const join = words => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

  /** Says how the chosen file relates to the open draft. It never says which one to keep. */
  function describeImport(result, openRevision) {
    const { verdict, differences = [] } = result.comparison ?? {}; const revision = result.summary?.revision;
    if (verdict === 'identical') return 'This file is the same as the open draft.';
    if (verdict === 'different_engagement') return 'This file belongs to a different engagement. Nothing was changed. Check that you chose the right file.';
    if (!['newer', 'older', 'conflict'].includes(verdict)) return 'This file could not be compared with the open draft. Nothing was changed. Read the analysis below before you choose.';
    const parts = differences.map(name => PARTS[name]).filter(Boolean);
    const where = parts.length ? ` They differ in ${join(parts)}.` : '';
    const how = verdict === 'conflict' ? `Both copies have the same revision number (${openRevision}) but different content.`
      : `The file is revision ${revision} and the open draft is revision ${openRevision}. The file has the ${verdict === 'newer' ? 'later' : 'earlier'} revision number, which does not show that it holds the other copy's changes.`;
    return `${how}${where} Nothing was changed. Ask who edited each copy, then choose below.`;
  }
  /** A comparison speaks for the draft it was made with. */
  function compareText(result, state) {
    if (result.snapshot && result.snapshot.digest !== state.snapshot?.digest) return 'The draft changed after this file was compared, so the comparison no longer holds. Cancel it and analyze the file again before you choose.';
    return describeImport(result, state.session?.revision);
  }
  /** The sentence that asks for a save, or null when nothing that needs one was just added. */
  function savePrompt(before, after) {
    if (!before) return null;
    const what = after.generation !== before.generation ? 'You replaced the draft from a file.' : after.acceptances > before.acceptances ? "You recorded the client's response." : after.baselines > before.baselines ? 'You froze a baseline.' : after.responses > before.responses ? 'You recorded new answers.' : after.records > before.records ? 'You added discovery records.' : null;
    return what && `${what} It is only in this session until you save. Prepare the download, store the file, then confirm that you stored it.`;
  }

  function mount({ life, openRecord, reveal }) {
    const get = id => document.getElementById(id);
    const panel = get('resume-panel'); const message = get('resume-message'); const body = get('resume-body'); const prompt = get('save-prompt'); const comparison = get('import-comparison');
    let sessionId = null; let digest = null; let counts = null; let datesRestored = false; let shown = false; let sequence = 0;
    const element = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
    const action = (text, label, run) => { const button = element('button', text); button.type = 'button'; if (label) button.setAttribute('aria-label', label); button.addEventListener('click', run); return button; };
    const hide = () => { shown = false; sequence++; body.hidden = true; };

    function render(summary) {
      const { latestBaseline: baseline, pending } = summary;
      get('resume-facts').replaceChildren(...[
        `${summary.title.trim() || 'Untitled engagement'}${summary.customerRef.trim() ? `, ${summary.customerRef.trim()}` : ''}. Engagement ID: ${summary.engagementId}.`,
        `Revision ${summary.revision}. ${summary.savedAt ? `Saved time in the file: ${summary.savedAt}.` : 'Not saved yet.'}`,
        baseline ? `Latest baseline: ${baseline.id}, frozen ${baseline.createdAt}. ${baseline.draftChanged ? 'The draft changed after it.' : 'The draft still matches it.'}` : 'No baseline is frozen yet.',
        summary.currentTechnicalProof ? 'The mapping checks passed in this session.' : 'This session holds no full set of passing mapping checks.',
      ].map(text => element('li', text)));
      const recheck = summary.recheck.filter(row => !datesRestored || row.kind !== 'agenda_dates');
      get('resume-recheck').replaceChildren(...(recheck.length ? recheck.map(row => {
        const item = element('li', `${row.message} `); const [target, label] = PANELS[row.kind] ?? [];
        if (target && get(target)) item.append(action(label, '', () => reveal(get(target))));
        return item;
      }) : [element('li', 'Nothing to check again.')]));
      const rows = pending.filter(row => !row.stage).map(row => {
        const item = element('li'); item.append(element('strong', row.subject), element('p', row.nextAction), action('Open the record', `Open the record: ${row.subject}`, () => openRecord({ code: row.code ?? 'open_record', records: row.refs })));
        return item;
      });
      get('resume-next').replaceChildren(...(rows.length ? rows.slice(0, SHOWN) : [element('li', 'No additional follow-ups.')]));
      const more = get('resume-more'); more.hidden = rows.length <= SHOWN; more.open = false;
      more.querySelector('summary').textContent = `Show ${rows.length - SHOWN} more`; more.querySelector('ol').replaceChildren(...rows.slice(SHOWN));
      body.hidden = false; shown = true;
    }
    async function show() {
      hide(); const mine = sequence; message.textContent = 'Reading the engagement...';
      const result = await life.resumeSummary();
      if (mine !== sequence) return;
      if (!result.ok) { message.textContent = result.needsEdits ? 'Apply or discard your unsaved edits, then try again.' : 'The summary could not be read. Nothing was changed. Try again.'; return; }
      render(result.summary); message.textContent = 'The summary is shown below.';
    }
    get('resume-refresh').addEventListener('click', () => void show());
    get('save-prompt-go').addEventListener('click', () => reveal(get('save-private-card')));

    /** Called on every render of the shell. */
    function sync(state) {
      const nextSession = state.session?.sessionId ?? null; const nextDigest = state.snapshot?.digest ?? null; const doc = state.document;
      if (nextSession !== sessionId) { datesRestored = false; hide(); message.textContent = ''; panel.open = false; counts = null; prompt.hidden = true; }
      else if (nextDigest !== digest) { const was = shown; hide(); if (was || message.textContent) message.textContent = 'The engagement changed. Show this again for the current state.'; }
      const next = doc ? { baselines: doc.history?.baselines?.length ?? 0, acceptances: doc.history?.acceptances?.length ?? 0, responses: doc.discovery?.responses?.length ?? 0, records: (doc.discovery?.questions?.length ?? 0) + (doc.discovery?.followUps?.length ?? 0) + (doc.scope?.unknowns?.length ?? 0), generation: state.snapshot?.generation ?? 0 } : null;
      const ask = next && savePrompt(counts, next);
      if (ask && state.session?.dirty) { get('save-prompt-text').textContent = ask; prompt.hidden = false; }
      if (!state.session?.dirty) prompt.hidden = true;
      sessionId = nextSession; digest = nextDigest; counts = next;
      comparison.hidden = !state.importResult;
      comparison.textContent = state.importResult ? compareText(state.importResult, state) : '';
    }
    /** For a file that was just opened: the panel opens by itself. */
    function opened(hasDates = false) { datesRestored = hasDates; panel.open = true; return show(); }
    return { sync, opened };
  }
  /** Resolves authoritative acceptance status for the selected baseline from readiness and document records. Never infers approval from presence alone. */
  function resolveSelectedAcceptanceStatus({ readiness, document: doc, selectedBaselineId, selectedAudience } = {}) {
    const baselines = doc?.history?.baselines ?? [];
    const latestBaseline = baselines.at(-1) ?? null;
    if (!latestBaseline) return 'no_baseline';
    const targetId = selectedBaselineId || latestBaseline.id;
    if (targetId !== latestBaseline.id) return 'older_baseline_selected';
    const stage = readiness?.stages?.scope_acceptance_recorded;
    if (!stage || (stage.status !== 'met' && stage.status !== 'blocked')) return 'unavailable';
    if (stage.status === 'blocked') return stage.findings?.[0]?.code || 'not_accepted';
    const active = (doc?.history?.acceptances ?? []).filter(a => a.baselineId === latestBaseline.id && !a.revokedAt && !a.supersededById);
    const latest = active.at(-1);
    if (!latest || latest.disposition !== 'accepted') return 'unavailable';
    if (selectedAudience === 'external_review' && latest.audience !== 'external_review') return 'none_recorded';
    return 'accepted';
  }
  /** Plans the single highest-priority next step for the analyst. Guidance only — never sets identity or audience. */
  function planNextStep(ctx = {}) {
    const goal = ctx.goal === 'pickup_colleague' ? 'pickup_colleague' : 'first_review';
    const stepTotal = 6;
    if (ctx.uncertain) {
      return { action: 'Check this session', reason: 'An earlier change needs your attention before you continue.', target: 'inspect-session', stepIndex: 0, stepTotal, phase: 'Check session' };
    }
    const pendingCount = Number(ctx.pendingFieldCount || 0);
    const hasPendingRow = Boolean(ctx.pendingRowEdit);
    if (hasPendingRow && pendingCount === 0) {
      return {
        action: 'Apply or cancel waiting row edit',
        reason: 'An inline row edit is waiting to be applied or cancelled before you save, freeze or replace this session.',
        target: 'pending-row-edit',
        stepIndex: 1,
        stepTotal,
        phase: 'Pending edits',
      };
    }
    if (pendingCount > 0 || hasPendingRow) {
      const totalPending = pendingCount + (hasPendingRow ? 1 : 0);
      const reason = hasPendingRow
        ? 'An inline row edit and other typed fields are waiting to be applied or cancelled before you save or freeze.'
        : totalPending === 1
          ? '1 typed field is waiting to be applied before you save or freeze.'
          : `${totalPending} typed fields are waiting to be applied before you save or freeze.`;
      return { action: hasPendingRow ? 'Apply or cancel waiting edits' : 'Apply or discard waiting edits', reason, target: 'pending-fields', stepIndex: 1, stepTotal, phase: 'Pending edits' };
    }
    if (ctx.pendingSave) {
      return { action: 'Review download', reason: 'Confirm storage only after you have saved the exact revision.', target: 'save-private-heading', stepIndex: 2, stepTotal, phase: 'Confirm save' };
    }
    if (goal === 'pickup_colleague' && !ctx.resumeReviewed) {
      return { action: 'Check where this file stands', reason: 'Review the saved revision, open dates and checks that do not carry over from an earlier session.', target: 'resume-panel', stepIndex: 1, stepTotal, phase: 'Review handoff file' };
    }
    const first = ctx.firstBusinessFinding;
    if (first?.code === 'purpose_missing') {
      return { action: 'Fill in Purpose', reason: 'What should this integration achieve? Write one sentence, preview the effect and apply your edit.', target: 'context-form', finding: first, stepIndex: 1, stepTotal, phase: 'Purpose' };
    }
    if (first) {
      return { action: 'Review the next issue', reason: first.nextAction || first.message || 'Resolve the open business review finding.', target: 'readiness-heading', finding: first, stepIndex: 1, stepTotal, phase: 'Business review' };
    }
    if (ctx.dirty) {
      return { action: 'Save private work', reason: 'Keep a private copy of your applied changes before you freeze or prepare a package.', target: 'save-private-heading', stepIndex: 2, stepTotal, phase: 'Save' };
    }
    if (!ctx.baselineCount) {
      return { action: 'Freeze a baseline', reason: 'Review the plan and freeze a fixed version before preparing a review package.', target: 'freeze-heading', stepIndex: 3, stepTotal, phase: 'Freeze' };
    }
    if (ctx.latestBaselineChanged) {
      return { action: 'Freeze an updated baseline', reason: 'Your draft changed after the latest baseline. Freeze a fresh version so reviewers see current work.', target: 'freeze-heading', stepIndex: 3, stepTotal, phase: 'Freeze' };
    }
    if (!ctx.selectedAudience) {
      return { action: 'Choose who will read the package', reason: 'Select Internal (Squire only) or External review yourself. Your goal never sets the audience.', target: 'package-audience', stepIndex: 4, stepTotal, phase: 'Audience' };
    }
    if (!ctx.packageGenerated) {
      return { action: 'Generate and review the package', reason: 'Generate the review files and read every section before downloading.', target: 'generate-package', stepIndex: 5, stepTotal, phase: 'Review' };
    }
    const downloadRequested = Boolean(ctx.packageDownloadRequested ?? ctx.packageDownloaded);
    if (!downloadRequested) {
      return { action: 'Review files and download package', reason: 'Check each generated file in the reader, then request the package ZIP download for handoff.', target: 'package-reader', stepIndex: 5, stepTotal, phase: 'Review' };
    }
    if (ctx.selectedAudience === 'internal_full') {
      return {
        action: 'Review milestones (Internal only)',
        reason: 'An Internal package ZIP download was requested. For Squire only — do not send to a client. Confirm you stored the file and review remaining milestones.',
        target: 'readiness-heading',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    const acceptanceStatus = ctx.acceptanceStatus ?? 'unavailable';
    if (acceptanceStatus === 'older_baseline_selected') {
      return {
        action: 'Review milestones and version status',
        reason: 'An earlier baseline is selected; authoritative acceptance status applies to the latest baseline. Review milestones before handoff.',
        target: 'readiness-heading',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'unavailable') {
      return {
        action: 'Review milestones and version status',
        reason: 'Authoritative acceptance status is unavailable for this version. Review milestones and recorded responses before handoff.',
        target: 'readiness-heading',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'rejected') {
      return {
        action: 'Review rejected response',
        reason: 'The recorded response for this baseline was rejected. Review feedback, update the draft and freeze a new baseline.',
        target: 'acceptance-baseline',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'conditional') {
      return {
        action: 'Address open acceptance conditions',
        reason: 'This baseline has open acceptance conditions. Disposition each condition before reconfirming acceptance.',
        target: 'condition-select',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'awaiting_reconfirmation') {
      return {
        action: 'Record unconditional reconfirmation',
        reason: 'Conditions were dispositioned, but unconditional reconfirmation has not been recorded for this baseline.',
        target: 'acceptance-baseline',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'revoked_or_superseded') {
      return {
        action: 'Record current client response',
        reason: 'The earlier acceptance for this baseline was revoked or superseded. Review and record a current response.',
        target: 'acceptance-baseline',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'draft_changed_since_baseline') {
      return {
        action: 'Freeze an updated baseline',
        reason: 'Your draft changed after the accepted baseline. Freeze a fresh version for a new review.',
        target: 'freeze-heading',
        stepIndex: 3,
        stepTotal,
        phase: 'Freeze',
      };
    }
    if (acceptanceStatus === 'audience_digest_unavailable' || acceptanceStatus === 'audience_digest_mismatch') {
      return {
        action: 'Review package and acceptance',
        reason: 'Acceptance could not be matched to the current package digest. Review milestones and recorded responses.',
        target: 'readiness-heading',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    if (acceptanceStatus === 'accepted') {
      return {
        action: 'Review milestones and handoff',
        reason: 'Unconditional external acceptance is current for this baseline. Confirm you stored the downloaded ZIP and review any remaining milestones.',
        target: 'readiness-heading',
        stepIndex: 6,
        stepTotal,
        phase: 'Handoff',
      };
    }
    return {
      action: 'Prepare handoff or formal issue',
      reason: 'A package ZIP download was requested — confirm you stored the file, record a formal issue receipt if you expect a tracked response, or share the reviewed External ZIP outside Blueprint.',
      target: 'delivery-panel',
      stepIndex: 6,
      stepTotal,
      phase: 'Handoff',
    };
  }
  /** Locally compares user-selected file bytes against the exact downloaded bytes (including any dates wrapper). Never modifies draft state. */
  function compareSavedCopy(expected, current, candidate) {
    const maxBytes = candidate?.maxBytes ?? 5 * 1024 * 1024;
    const bytes = candidate?.bytes;
    const fileName = typeof candidate?.fileName === 'string' && candidate.fileName.trim() ? candidate.fileName.trim() : '';
    const subject = fileName || 'this file';
    const meta = {
      fileName: fileName || null,
      checkedRevision: current?.revision ?? null,
      expectedRevision: expected?.revision ?? null,
    };
    if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
      return { ...meta, verdict: 'unreadable', message: `Unreadable — ${subject} is empty or exceeds the 5 MiB limit. Your open draft was not changed.` };
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ...meta, verdict: 'unreadable', message: `Unreadable — ${subject} is not a valid Blueprint JSON object. Your open draft was not changed.` };
      }
    } catch {
      return { ...meta, verdict: 'unreadable', message: `Unreadable — ${subject} could not be read as valid UTF-8 JSON. Your open draft was not changed.` };
    }
    if (!expected || !current || expected.sessionId !== current.sessionId) {
      return { ...meta, verdict: 'different', message: `Older or different — no download from this session is available to compare against ${subject}. Your open draft was not changed.` };
    }
    const datesNote = expected.hasDates ? ' (including tracking dates)' : '';
    if (expected.revision !== current.revision) {
      return {
        ...meta,
        verdict: 'different',
        message: `Older or different — ${subject} was checked against downloaded Revision ${expected.revision}, while your open draft is now Revision ${current.revision}. Your open draft was not changed.`,
      };
    }
    const genChanged = expected.snapshotGeneration !== undefined && current.snapshotGeneration !== undefined && expected.snapshotGeneration !== current.snapshotGeneration;
    const digestChanged = Boolean(expected.snapshotDigest && current.snapshotDigest && expected.snapshotDigest !== current.snapshotDigest);
    if (genChanged || digestChanged) {
      return {
        ...meta,
        verdict: 'different',
        message: `Older or different — the open draft was replaced with a different draft at Revision ${current.revision} after this copy was downloaded. Your open draft was not changed.`,
      };
    }
    if (bytes.byteLength === expected.byteLength && candidate.sha256Hex && candidate.sha256Hex === expected.sha256Hex) {
      return {
        ...meta,
        verdict: 'match',
        message: `Match — ${subject} is byte-for-byte identical to the downloaded copy for Revision ${expected.revision}${datesNote}. Your open draft was not changed.`,
      };
    }
    return {
      ...meta,
      verdict: 'different',
      message: `Older or different — ${subject} does not match the exact bytes downloaded for Revision ${expected.revision}${datesNote}. Your open draft was not changed.`,
    };
  }
  return { mount, describeImport, compareText, savePrompt, resolveSelectedAcceptanceStatus, planNextStep, compareSavedCopy };
}));
