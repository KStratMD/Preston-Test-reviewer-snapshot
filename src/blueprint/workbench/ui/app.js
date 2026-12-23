/* global document, window, Worker, Option */
(function () {
  'use strict';
  const meta = document.querySelector('meta[name="workbench-token"]');
  const status = document.getElementById('status');
  if (!meta || !meta.content || !window.WorkbenchLifecycle) { status.textContent = 'Workbench bootstrap unavailable.'; return; }
  const life = window.WorkbenchLifecycle.createLifecycle(meta.content, window.fetch.bind(window));
  const adapter = window.WorkbenchOrdinaryAdapter.create({ lifecycle: life });
  const readinessRoot = document.getElementById('readiness-list');
  const authoringRoot = readinessRoot.closest('main');
  const workbar = document.getElementById('workbar');
  window.WorkbenchView?.mountCompanion?.(document, window.location?.origin, 'open-practice-help', 'Guided Practice', action =>
    window.fetch('/api/blueprint/' + action, {
      method:'POST', headers:{'X-Workbench-Token':meta.content, 'Content-Type':'application/json'}, body:'{}',
    }));
  document.getElementById('go-to-save')?.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    reveal(document.getElementById('save-private-heading'));
  });
  if (workbar?.prepend) {
    workbar.prepend(authoringRoot.querySelector('.bp-sections'));
    const toggle = workbar.querySelector('.bp-show-all');
    const statusEnd = document.querySelector('#record-status .bp-status-end') || document.getElementById('record-status');
    if (toggle && statusEnd) statusEnd.append(toggle);
  }
  const sessionDetails = document.getElementById('session-details');
  function expandSession(expanded) {
    if (!sessionDetails || !workbar) return;
    workbar.classList.toggle('bp-session-expanded', expanded);
    sessionDetails.setAttribute('aria-expanded', String(expanded));
    updateSessionDetails();
  }
  function updateSessionDetails() {
    if (!sessionDetails) return;
    const expanded = sessionDetails.getAttribute('aria-expanded') === 'true';
    const count = [datesReminder, estimateReminder, intakeReminder].filter(control => !control.hidden).length;
    const urgent = !idleSave.hidden || !saveReminder.hidden || document.getElementById('idle-warning').textContent;
    const label = expanded ? 'Session ▴' : 'Session ▾';
    if (sessionDetails.textContent !== label) sessionDetails.textContent = label;
    sessionDetails.dataset.attention = String(Boolean(urgent || count));
  }
  sessionDetails?.addEventListener('click', () => expandSession(sessionDetails.getAttribute('aria-expanded') !== 'true'));
  workbar?.addEventListener('keydown', event => {
    if (event.key === 'Escape' && sessionDetails?.getAttribute('aria-expanded') === 'true') {
      expandSession(false);
      sessionDetails.focus();
    }
  });
  // Only the fixed task descriptions below are searchable. Never scan inputs,
  // engagement content or AI results. A selection moves focus without applying work.
  function mountTaskFinder() {
    const trigger = document.getElementById('find-task');
    const picker = document.getElementById('task-finder');
    const query = document.getElementById('task-query');
    const list = document.getElementById('task-results');
    const count = document.getElementById('task-count');
    const tasks = [
      ['Next step', '1 Engagement', '#next-heading', 'home start continue'],
      ['Purpose and current process', '1 Engagement', '#context-form [name="purpose"]', 'goal business context'],
      ['Save private work', '8 Save', '#save-private-heading', 'download file copy dates confirm storage'],
      ['Review findings', '6 Readiness', '#readiness-heading', 'blocking blockers fix issues checks'],
      ['Freeze baseline', '7 Delivery', '#freeze-heading', 'snapshot version history'],
      ['Create a review package', '9 Packages', '#packages-heading', 'external internal audience zip download reader preview export'],
      ['Meeting intake', '1 Engagement', '#intake-panel > summary', 'form prepare CSV'],
      ['Decision agenda and tracking dates', '1 Engagement', '#agenda-panel > summary', 'meeting due contact follow-ups follow ups'],
      ['Readiness milestones', '1 Engagement', '#readiness-summary-heading', 'progress status checks business'],
      ['Engagement details', '1 Engagement', '#engagement-heading', 'customer title staff profile'],
      ['Questions and answers', '2 Discovery', '#discovery-heading', 'record response evidence interview notes'],
      ['Compare answers', '2 Discovery', '#compare-heading', 'contradiction conflict'],
      ['Turn an answer into a requirement', '2 Discovery', '#promotion-heading', 'promote decision response'],
      ['Follow-ups', '2 Discovery', '#followups-heading', 'follow up owner condition'],
      ['Outcomes, inclusions and exclusions', '3 Scope', '#boundaries-heading', 'goals included excluded'],
      ['Requirements', '3 Scope', '#requirements-heading', 'statement'],
      ['Decisions and open questions', '3 Scope', '#decisions-heading', 'unknowns assumptions'],
      ['Decide how to handle a risk', '3 Scope', '#risk-disposition-select', 'risks disposition decision mitigation mitigate accept avoid transfer response'],
      ['Technical design', '4 Design', '#technical-heading', 'systems ownership objects permissions transports'],
      ['Field mappings', '4 Design', '#mapping-heading', 'source target paths'],
      ['Test examples and catalogs', '4 Design', '#design-aids-heading', 'design aids fields inputs expected results drafts schema'],
      ['Run mapping checks', '5 Tests', '#tests-heading', 'test all evidence validation'],
      ['Delivery and acceptance', '7 Delivery', '#delivery-heading', 'estimate support handoff deliverable'],
      ['Acceptance criteria', '7 Delivery', '#criteria-heading', 'scope acceptance commercial inputs disposition'],
      ['Sharing and record changes', '7 Delivery', '#sharing-heading', 'privacy audience private public external'],
      ['Formal issue and delivery check', '9 Packages', '#delivery-panel > summary', 'receipt zip package reference verify'],
      ['Client brief and estimates', '9 Packages', '#materials-panel > summary', 'delivery materials worksheet change impact compare baselines'],
      ['Compare an import', 'Files', '#import-heading', 'review file'],
      ['Finish this session', 'Session', '#session-actions-heading', 'close release discard end'],
      ['Guided Practice', 'Help', '#open-practice-help > summary', 'training learn lesson'],
      ['Set up AI', 'Help', '#ai-setup > summary', 'optional guidance consent models'],
    ].map(([title, group, selector, terms]) => ({
      title, group, selector, keywords: [title, group, terms].join(' ').toLowerCase(),
    }));
    let owner = null;
    function targetFor(task) {
      const target = document.querySelector(task.selector);
      if (!target || target.closest('[hidden], [inert]') || target.matches(':disabled') || (!target.closest('.bp-off-page') && !target.getClientRects().length)) return null;
      return target;
    }
    function close() {
      if (picker.open) picker.close();
      owner = null;
      query.value = '';
      count.textContent = '';
      list.replaceChildren();
    }
    function jump(task) {
      if (owner !== life.state().session?.sessionId || trigger.closest('[hidden]')) { close(); return; }
      const target = targetFor(task);
      if (!target) { showMatches(); query.focus(); return; }
      close();
      authoring.revealSection?.(target);
      // Focusing a summary leaves disclosure (and any work it requests) to the user.
      if (target.tabIndex < 0) target.tabIndex = -1;
      if (authoring.scrollClear) authoring.scrollClear(target, { focus: true, includeHeading: true });
      else { target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'center' }); }
    }
    function fitRows() {
      if (!picker.open || !list.firstElementChild) return;
      // Fit whole rows at the current zoom, including titles that wrap on a phone.
      list.style.maxHeight = '';
      const available = list.clientHeight;
      const start = list.firstElementChild.getBoundingClientRect().top;
      let height = 0;
      for (const row of list.children) {
        const bottom = row.getBoundingClientRect().bottom - start;
        if (bottom > available + .5) break;
        height = bottom;
      }
      if (height) list.style.maxHeight = Math.floor(height) + 'px';
    }
    window.addEventListener('resize', fitRows);
    function showMatches() {
      list.style.maxHeight = '';
      const words = query.value.toLowerCase().trim().split(/\s+/);
      const matches = tasks.filter(task => words.every(word => task.keywords.includes(word)) && targetFor(task));
      list.replaceChildren(...matches.map(task => {
        const option = document.createElement('button');
        option.type = 'button';
        const group = document.createElement('span');
        group.textContent = task.group;
        option.append(task.title, group);
        option.addEventListener('click', () => jump(task));
        return option;
      }));
      list.scrollTop = 0;
      fitRows();
      count.textContent = matches.length ? matches.length + (matches.length === 1 ? ' task' : ' tasks') : 'No tasks found. Try a shorter word.';
    }
    function open() {
      if (trigger.closest('[hidden], [inert]') || document.querySelector('dialog[open]')) return;
      owner = life.state().session?.sessionId;
      if (!owner) return;
      query.value = '';
      showMatches();
      picker.showModal();
      fitRows();
      query.focus();
    }
    document.getElementById('task-close').addEventListener('click', close);
    picker.addEventListener('cancel', event => { event.preventDefault(); close(); });
    trigger.addEventListener('click', open);
    query.addEventListener('input', showMatches);
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !event.altKey ||
          event.shiftKey || event.metaKey || event.ctrlKey || event.key.toLowerCase() !== 'j' ||
          trigger.closest('[hidden], [inert]') || picker.open) return;
      event.preventDefault();
      open();
    });
    picker.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      const inSearch = event.target === query;
      if (inSearch && event.key === 'Enter') {
        event.preventDefault();
        list.firstElementChild?.click();
      } else if ((inSearch || list.contains(event.target)) && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const next = event.key === 'ArrowDown';
        if (inSearch) (next ? list.firstElementChild : list.lastElementChild)?.focus();
        else ((next ? event.target.nextElementSibling : event.target.previousElementSibling) || query).focus();
      }
    });
    return session => { if (picker.open && owner !== session?.sessionId) close(); };
  }
  const syncTaskFinder = mountTaskFinder();
  function mountShortcutsAndUndo() {
    const shortcutsBtn = document.getElementById('show-shortcuts');
    const shortcutsDialog = document.getElementById('shortcuts-dialog');
    const shortcutsClose = document.getElementById('shortcuts-close');
    const undoBtn = document.getElementById('undo-last-edit');
    let lastTrigger = null;

    function openShortcuts() {
      if (!shortcutsDialog || shortcutsDialog.open || document.querySelector?.('dialog[open]') || !life.state().session) return;
      lastTrigger = document.activeElement;
      shortcutsDialog.showModal?.();
      shortcutsClose?.focus?.();
    }
    function closeShortcuts() {
      if (!shortcutsDialog?.open) return;
      shortcutsDialog.close?.();
      if (lastTrigger?.isConnected && typeof lastTrigger.focus === 'function') lastTrigger.focus();
      else shortcutsBtn?.focus?.();
      lastTrigger = null;
    }
    shortcutsBtn?.addEventListener('click', openShortcuts);
    shortcutsClose?.addEventListener('click', closeShortcuts);
    shortcutsDialog?.addEventListener('cancel', event => { event.preventDefault(); closeShortcuts(); });

    async function runUndo() {
      const state = life.state();
      if (!state.session || state.busy) return;
      if (Object.keys(state.pending ?? {}).length || authoring.pendingRowEdit?.()) {
        status.textContent = 'Apply or discard pending edits before undoing the last applied edit.';
        return;
      }
      if (!state.lastUndo) {
        status.textContent = 'There is no recent applied edit available to undo in this revision.';
        return;
      }
      const res = await life.undoLastEdit();
      if (res.ok) {
        status.textContent = `Undid ${res.label} as Revision ${res.revision} (new edit; history and frozen baselines unchanged).`;
      } else if (res.needsEdits) {
        status.textContent = 'Apply or discard pending edits before undoing the last applied edit.';
      } else {
        status.textContent = 'Could not undo the last applied edit. Review the current engagement state.';
      }
      render();
    }
    undoBtn?.addEventListener('click', () => void runUndo());

    const isEditableTarget = el => {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
    };
    document.addEventListener?.('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (!life.state().session) return;
      if ((event.key === '?' || (event.key === '/' && event.shiftKey)) && !event.altKey && !event.ctrlKey && !event.metaKey && !isEditableTarget(event.target)) {
        event.preventDefault();
        openShortcuts();
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'z' && !document.querySelector?.('dialog[open]')) {
        event.preventDefault();
        void runUndo();
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && /^[1-9]$/.test(event.key) && !document.querySelector?.('dialog[open]')) {
        const links = [...(document.querySelectorAll?.('#workbar .bp-sections a:not([hidden])') ?? [])];
        const target = links[Number(event.key) - 1];
        if (target) {
          event.preventDefault();
          target.click();
        }
      }
    });

    return state => {
      if (!state.session && shortcutsDialog?.open) shortcutsDialog.close?.();
      if (undoBtn) {
        const undo = state.session ? state.lastUndo : null;
        undoBtn.hidden = !undo;
        undoBtn.disabled = !undo || Boolean(state.busy);
        if (undo) {
          undoBtn.textContent = 'Undo last edit';
          undoBtn.title = `Undo ${undo.label} (applies a new edit; Alt+Z)`;
        }
      }
    };
  }
  const syncShortcutsAndUndo = mountShortcutsAndUndo();
  const aiRemediation = window.WorkbenchAi?.remediation;
  const ai = document.querySelector('meta[name="workbench-ai"]')
    && window.WorkbenchAi?.mount(authoringRoot, meta.content, life.commitAiEvidenceRepair, life.acceptAiMapping,
      life.commitAiDiscovery, life.commitAiVerification, life.commitAiContradiction, {
        revealSection: target => authoring.revealSection?.(target),
        getSelectedBaselineId: () => document.getElementById('package-baseline')?.value ?? '',
        keepExternalSensitivityPrivate: finding => keepExternalSensitivityPrivate(finding),
      });
  const lexicalLinkRankerOn = Boolean(document.querySelector('meta[name="workbench-lexical-link-ranker"][content="on"]'));
  const aiLinkRankerOn = Boolean(document.querySelector('meta[name="workbench-ai-link-ranker"][content="on"]'));
  const linkRanker = (lexicalLinkRankerOn || aiLinkRankerOn) ? {
    lexical: lexicalLinkRankerOn,
    ai: aiLinkRankerOn && Boolean(ai?.previewAiLinkRank),
    ...(ai?.previewAiLinkRank ? {
      previewAi: (relation, sourceId, confirmationHandle) => ai.previewAiLinkRank(relation, sourceId, confirmationHandle),
      dispatchAi: (handle, digest) => ai.dispatchAiLinkRank(handle, digest),
      getAiReadiness: () => ai.aiLinkRankReadiness?.() ?? { enabled: false, aiEnabled: false, consented: false },
    } : {}),
  } : undefined;
  const delivery = window.WorkbenchDelivery.mount({ life, status, baselineSelect: document.getElementById('package-baseline') });
  const materials = window.WorkbenchMaterials.mount({ life, baselineSelect: document.getElementById('package-baseline'),
    openRecord: finding => authoring.openRecord(finding),
    onEstimate: changed => { estimateChanged = changed; drawSaveStatus(); } });
  const intake = window.WorkbenchIntake.mount({ life,
    draftResponse: (id, fact) => authoring.draftResponse(id, fact),
    onIntake: changed => { intakeChanged = changed; drawSaveStatus(); } });
  const authoring = window.WorkbenchView.mount(authoringRoot, adapter, {
    statusElement: status,
    allowLocalDrafts: true,
    onRunChecks: runMappingChecks,
    aiRemediation,
    delivery: { explain: window.WorkbenchDelivery.explain, saveReceipt: window.WorkbenchDelivery.saveResponseReceipt },
    onPendingRowChange: () => {
      const st = life.state();
      syncPending(st);
      syncNextStep(st);
    },
    ...(linkRanker ? { linkRanker } : {}),
    ...(ai?.openVerificationForFinding ? { onExplainFinding: identity => void ai.openVerificationForFinding(identity) } : {}),
    ...(ai?.openMappingForId ? { onSuggestMapping: info => void ai.openMappingForId(info.mappingId, info) } : {}),
    ...(ai?.mappingReadiness ? { getMappingAidStatus: () => ai.mappingReadiness() } : {}),
  });
  readinessRoot.addEventListener('workbench-repair', () => openRepair());
  readinessRoot.addEventListener('workbench-navigation', () => render());
  if (ai) authoringRoot.addEventListener('workbench-ai-change', () => authoring.render());
  /** Opens every closed part around an element, then moves focus to it. */
  const reveal = target => {
    authoring.revealSection?.(target);
    for (let node = target; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
    const focus = target.tagName === 'DETAILS' ? target.querySelector('summary') : target;
    if (!focus.matches('button,input,select,textarea,summary,a[href]')) focus.tabIndex = -1;
    if (authoring.scrollClear) authoring.scrollClear(focus, { focus: true, includeHeading: true });
    else { target.scrollIntoView({ block: 'center' }); focus.focus({ preventScroll: true }); }
  };
  const resume = window.WorkbenchResume.mount({ life, openRecord: finding => authoring.openRecord(finding), reveal });
  const agenda = window.WorkbenchAgenda.mount({ life, openRecord: finding => authoring.openRecord(finding),
    onDateSelection: syncSaveButtons,
    onDates: changed => { datesChanged = changed; drawSaveStatus(); } });
  let questionBank = []; let bankSession = null;
  const repairPaths=['context.customerRef','context.title','context.purpose','context.responsibleStaffRole','context.deliveryProcess','context.currentProcess','discovery.interviewNotes','technical.operatingNotes'];
  const repairFieldLabels={'context.customerRef':'Customer reference','context.title':'Title','context.purpose':'Purpose','context.responsibleStaffRole':'Responsible staff role','context.deliveryProcess':'Delivery process','context.currentProcess':'Current process','discovery.interviewNotes':'Discovery interview notes','technical.operatingNotes':'Technical operating notes'};
  const repairFieldLabel=path=>Object.hasOwn(repairFieldLabels,path)?`${repairFieldLabels[path]} (${path})`:path;
  const repairPanel=document.getElementById('repair-panel'), reopenRepair=document.getElementById('reopen-repair'), clearRepairDraft=document.getElementById('clear-repair-draft'), repairPath=document.getElementById('repair-path'), repairValue=document.getElementById('repair-value'), repairPreview=document.getElementById('repair-preview'), repairPreviewMeta=document.getElementById('repair-preview-meta'), repairBefore=document.getElementById('repair-before'), repairAfter=document.getElementById('repair-after'), repairMessage=document.getElementById('repair-message');
  const repairSelectedPaths=new Map();
  let repairReview=null; let repairSession=null; let repairUiGeneration=0; let repairDraftVersion=0; let repairResetToken=0; let repairDraftWithheld=false;
  const repairMessages={repair_credential_literal:'Repair cannot preview or send a value containing the current session credentials.',repair_lone_surrogate:'Repair cannot preview or send an unpaired UTF-16 surrogate.',repair_content_not_smaller:'Enter a shorter value of at most 20,000 UTF-16 code units.',repair_original_field_invalid:'The original field is unavailable for repair.',repair_field_changed:'The field changed; please review again.',session_changed:'The session changed, please review again.',unknown_session:'The server reports this session unavailable. Your displayed draft and input were kept; you can explicitly discard them.',mutation_epoch_changed:'The session changed, please review again.',repair_in_flight:'Another operation is in progress; please review again.',repair_blocker_present:'Review and clear existing evidence or cancel the staged save or import before repair.',repair_not_needed:'This document no longer needs repair.',repair_measurement_unavailable:'The document size could not be measured.',repair_original_too_large:'The current document cannot be measured within the admission limit.',repair_representation_too_large:'The resulting document exceeds the admission limit.',repair_whole_grew:'The resulting document grew and was not applied.',repair_no_content_change:'The value did not change.',repair_operation_not_allowed:'This field cannot be repaired.',repair_field_too_long:'The replacement exceeds 20,000 UTF-16 code units.',repair_digest_unavailable:'The browser could not calculate the repair digest.',repair_uncertain:'The repair outcome is uncertain. Check the session; your input was kept.'};
  const repairInspectMessages={missing:repairMessages.unknown_session,ok:'Session rechecked; review the updated state and preview again before applying.',failed:'Server session could not be rechecked; check the session before retrying repair.'};
  const repairInspectMessageSet=new Set(Object.values(repairInspectMessages));
  function syncReopenRepair(state = life.state()) {const cred=life.hasCredentialInRenderPayload();const draft=state.pending?.['repair.value'];const hasAnyDraft=!cred && !!state.session && repairPanel.hidden && typeof draft==='string';const hasReopenableDraft=hasAnyDraft && !life.hasCredentialInRenderPayload(draft);if(reopenRepair)reopenRepair.hidden=!hasReopenableDraft;if(clearRepairDraft){clearRepairDraft.hidden=!hasAnyDraft || hasReopenableDraft;clearRepairDraft.disabled=!!state.busy || controlLockDepth>0;}}
  const canDiscardAllPending = s => !s.busy && !(s.releaseReviewIsLarge && !s.releaseReviewAcknowledged);
  const repairChoiceText = (s, choice, tail = '.') => `choose ${choice}${canDiscardAllPending(s) ? ' or discard unsubmitted input' : ''}${tail}`;
  function clearPreviewDisplay() {repairPreview.hidden=true;repairPreviewMeta.textContent='';repairBefore.textContent='';repairAfter.textContent='';}
  function closePreview() {repairUiGeneration++;life.invalidateRepairPreview();repairReview=null;repairMessage.textContent='';clearPreviewDisplay();}
  function resetRepairPanel(dropPath = false, targetSession = repairSession) {repairResetToken++;if(dropPath && targetSession)repairSelectedPaths.delete(targetSession);closePreview();repairDraftWithheld=false;repairPanel.hidden=true;repairValue.value='';repairSession=null;syncReopenRepair();}
  function openRepair() {
    const state=life.state();const doc=state.document;if(!doc)return;
    repairSession=state.session?.sessionId ?? null;
    const draft=state.pending?.['repair.value'];
    const showDraft=typeof draft==='string' && !life.hasCredentialInRenderPayload(draft);
    repairDraftWithheld=typeof draft==='string' && !showDraft;
    repairValue.value=showDraft?draft:'';
    const list=document.getElementById('repair-fields');list.replaceChildren();repairPath.replaceChildren();
    for(const path of repairPaths){const [section,field]=path.split('.');const value=doc[section]?.[field];const label=repairFieldLabel(path);const item=document.createElement('li');item.textContent=`${label}: ${typeof value==='string' ? `${value.length} UTF-16 code units` : 'unavailable'}`;list.append(item);const option=document.createElement('option');option.value=path;option.textContent=label;repairPath.append(option);}
    const savedPath=repairSession?repairSelectedPaths.get(repairSession):null;
    if(savedPath && repairPaths.includes(savedPath))repairPath.value=savedPath;
    const sort=value=>Array.isArray(value)?value.map(sort):value && typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sort(value[key])])):value;
    try {const formatted=JSON.stringify(sort({...doc,revision:{...doc.revision,savedAt:'2000-01-01T00:00:00.000Z'}}),null,2)+'\n';document.getElementById('repair-size').textContent=`Measured current formatted size: ${new TextEncoder().encode(formatted).length} bytes.`;}catch{document.getElementById('repair-size').textContent='Current formatted size unavailable.';}
    closePreview();repairPanel.hidden=false;syncReopenRepair(state);
  }
  repairValue.addEventListener('input',()=>{if(repairValue.disabled || !life.setPending('repair.value',repairValue.value)){const kept=life.state().pending?.['repair.value'];const showKept=typeof kept==='string' && !life.hasCredentialInRenderPayload(kept);repairDraftWithheld=typeof kept==='string' && !showKept;repairValue.value=showKept?kept:'';return;}repairDraftWithheld=false;repairDraftVersion++;if(repairSession && !repairSelectedPaths.has(repairSession) && repairPaths.includes(repairPath.value))repairSelectedPaths.set(repairSession,repairPath.value);closePreview();});
  repairPath.addEventListener('change',()=>{if(repairPath.disabled){const savedPath=(repairSession?repairSelectedPaths.get(repairSession):null) ?? repairPaths[0];if(savedPath && repairPaths.includes(savedPath))repairPath.value=savedPath;return;}repairDraftVersion++;if(repairSession && repairPaths.includes(repairPath.value))repairSelectedPaths.set(repairSession,repairPath.value);closePreview();});
  document.getElementById('repair-preview-button').addEventListener('click',()=>{closePreview();if(repairSession && repairPaths.includes(repairPath.value))repairSelectedPaths.set(repairSession,repairPath.value);if(repairDraftWithheld){repairMessage.textContent='Enter replacement text or cancel and choose Clear repair draft before previewing.';return;}if(life.state().pending['repair.value']!==repairValue.value)life.setPending('repair.value',repairValue.value);const result=life.previewRepair(repairPath.value,repairValue.value);if(!result.ok){repairMessage.textContent=repairMessages[result.error] ?? 'Repair cannot be previewed.';return;}repairReview=result;const removed=result.old.length-result.value.length;repairPreviewMeta.textContent=`${repairFieldLabel(result.path)} · ${result.old.length} → ${result.value.length} UTF-16 code units (${removed} UTF-16 code units removed)`;repairBefore.textContent=result.old;repairAfter.textContent=result.value;repairPreview.hidden=false;repairMessage.textContent='Review both complete values before applying.';});
  reopenRepair?.addEventListener('click',()=>{openRepair();const latest=life.state();if(!latest.sessionMissing && !latest.conflict && !latest.mutationUncertain && !latest.saveUncertain && !latest.releaseUncertain && !latest.creationUncertain && !latest.unlocatedSessionPossible && (status.textContent.startsWith('Repair panel closed.') || status.textContent.includes('choose Reopen repair draft')))status.textContent='Review the repair panel. Your input was kept.';});
  clearRepairDraft?.addEventListener('click',()=>{if(controlLockDepth > 0 || life.state().busy)return;const targetSession=life.state().session?.sessionId ?? repairSession;const cleared=life.discardRepairDraft();if(!cleared)return;resetRepairPanel(true,targetSession);const latest=life.state();status.textContent=latest.sessionMissing?(latest.creationUncertain || latest.unlocatedSessionPossible?'Repair draft cleared. The server reports this session unavailable, so you can explicitly discard the displayed session; an earlier session creation outcome remains uncertain. Any other unsubmitted input was kept.':latest.mutationUncertain || latest.saveUncertain || latest.releaseUncertain?'Repair draft cleared. The server reports this session unavailable, so you can explicitly discard the displayed session; an earlier request outcome remains uncertain. Any other unsubmitted input was kept.':'Repair draft cleared. The server reports this session unavailable; you can explicitly discard the displayed session. Any other unsubmitted input was kept.'):latest.creationUncertain || latest.unlocatedSessionPossible?'Repair draft cleared. Earlier session creation outcome remains uncertain and recovery stays blocked; any other unsubmitted input was kept.':latest.mutationUncertain || latest.saveUncertain || latest.releaseUncertain?(latest.recoveryFenced?'Repair draft cleared. An earlier request outcome remains uncertain; check the server session again to review current state. Any other unsubmitted input was kept.':'Repair draft cleared. An earlier request outcome remains uncertain and recovery stays blocked until fenced; check the server session before continuing. Any other unsubmitted input was kept.'):latest.conflict?'Repair draft cleared. Check the server session again; any other unsubmitted input was kept.':'Repair draft cleared. Any other unsubmitted input was kept.';render();});
  document.getElementById('repair-cancel').addEventListener('click',()=>{if(controlLockDepth > 0)return;closePreview();repairDraftWithheld=false;repairPanel.hidden=true;const latest=life.state();syncReopenRepair(latest);if(!latest.sessionMissing && !latest.conflict && !latest.mutationUncertain && !latest.saveUncertain && !latest.releaseUncertain && !latest.creationUncertain && !latest.unlocatedSessionPossible){const draft=latest.pending?.['repair.value'];if(typeof draft==='string' && !life.hasCredentialInRenderPayload(draft))status.textContent=`Repair panel closed. Your remaining repair draft was kept; ${repairChoiceText(latest,'Reopen repair draft')}`;else if(typeof draft==='string')status.textContent=latest.busy?'Repair panel closed while an operation is in progress. Your remaining repair draft contains current session credentials and cannot be reopened; Clear repair draft will be available once it finishes.':`Repair panel closed. Your remaining repair draft contains current session credentials and cannot be reopened; ${repairChoiceText(latest,'Clear repair draft')}`;else if(status.textContent==='Review the repair panel. Your input was kept.')status.textContent='Repair panel closed.';}});
  document.getElementById('repair-confirm').addEventListener('click',async()=>{const reviewed=repairReview;if(!reviewed)return;if(!window.confirm('Apply this repair to the current engagement draft? Retained baselines and import originals will not change.'))return;const applyGeneration=++repairUiGeneration;const resetToken=repairResetToken;const applySession=repairSession ?? life.state().session?.sessionId ?? null;const applyDraftVersion=repairDraftVersion;repairReview=null;clearPreviewDisplay();const result=await life.confirmRepair(reviewed);if(resetToken!==repairResetToken)return;const latestState=life.state();const currentSession=latestState.session?.sessionId ?? null;if(currentSession!==applySession)return;const hasNewerDraft=typeof latestState.pending?.['repair.value']==='string';if(!result.ok){if(result.uncertain){status.textContent=repairMessages.repair_uncertain;if(repairPreview.hidden)repairMessage.textContent=repairMessages.repair_uncertain;render();return;}if(result.error==='unknown_session'){status.textContent=repairMessages.unknown_session;if(applyGeneration===repairUiGeneration)repairMessage.textContent=repairMessages.unknown_session;render();return;}if(result.dispatched){const failureMsg=repairMessages[result.error] ?? 'Repair was refused. Your input was kept.';status.textContent=failureMsg;if(applyGeneration===repairUiGeneration)repairMessage.textContent=failureMsg;render();return;}if(applyGeneration!==repairUiGeneration)return;if(latestState.mutationUncertain || latestState.saveUncertain || latestState.releaseUncertain || latestState.creationUncertain){repairMessage.textContent='Repair was not submitted because an earlier request outcome is uncertain. Check the session before retrying; your input was kept.';render();return;}repairMessage.textContent=repairMessages[result.error] ?? 'Repair was refused. Your input was kept.';return;}const targetPath=(applySession?repairSelectedPaths.get(applySession):null) ?? repairPath.value;const newerOtherFieldDraft=applyDraftVersion!==repairDraftVersion && targetPath!==reviewed.path;if(newerOtherFieldDraft && !hasNewerDraft && repairValue.value===reviewed.value)life.setPending('repair.value',repairValue.value);const keepSavedPath=hasNewerDraft || newerOtherFieldDraft;if(applySession && !keepSavedPath)repairSelectedPaths.delete(applySession);const postRestoreState=keepSavedPath?life.state():latestState;const restoredDraft=keepSavedPath?postRestoreState.pending?.['repair.value']:undefined;const canReopen=typeof restoredDraft==='string' && !life.hasCredentialInRenderPayload(restoredDraft);if(keepSavedPath){const dismissed=repairPanel.hidden;if(!dismissed)openRepair();repairMessage.textContent=dismissed?(canReopen?`Repair applied. The engagement is unsaved. Your remaining repair draft was kept; ${repairChoiceText(postRestoreState,'Reopen repair draft')}`:`Repair applied. The engagement is unsaved. Your remaining repair draft contains current session credentials and cannot be reopened; ${repairChoiceText(postRestoreState,'Clear repair draft')}`):(canReopen?(canDiscardAllPending(postRestoreState)?'Repair applied. The engagement is unsaved. Resume your remaining repair draft below or discard unsubmitted input.':'Repair applied. The engagement is unsaved. Resume your remaining repair draft below.'):(canDiscardAllPending(postRestoreState)?'Repair applied. The engagement is unsaved. Your remaining repair draft contains current session credentials and was withheld; enter replacement text, cancel and choose Clear repair draft, or discard unsubmitted input.':'Repair applied. The engagement is unsaved. Your remaining repair draft contains current session credentials and was withheld; enter replacement text or cancel and choose Clear repair draft.'));status.textContent=dismissed?repairMessage.textContent:'Repair applied. The engagement is unsaved.';render();}else{closePreview();repairPanel.hidden=true;repairMessage.textContent='Repair applied. The engagement is unsaved.';status.textContent=repairMessage.textContent;render();}});
  const createForm = document.getElementById('create-form');
  const openExampleNorthwind = document.getElementById('open-example-northwind');
  const openExampleP2p = document.getElementById('open-example-p2p');
  const openFileInput = document.getElementById('open-file');
  const openFileButton = document.getElementById('open-file-button');
  const contextForm = document.getElementById('context-form');
  const section = document.getElementById('context-section');
  const startPanel = document.getElementById('start-panel');
  const switchStart = document.getElementById('switch-start');
  const exampleSessions = new Set();
  // Keep only timing and status flags here. No engagement or form values are
  // copied into storage or the tab title, and the timers never contact the host.
  const normalTitle = document.title;
  const saveState = document.getElementById('save-state');
  const saveReminder = document.getElementById('save-reminder');
  const idleSave = document.getElementById('idle-save-now');
  const datesReminder = document.getElementById('dates-reminder');
  const estimateReminder = document.getElementById('estimate-reminder');
  const intakeReminder = document.getElementById('intake-reminder');
  const saveClocks = new Map();
  const interval = 15 * 60000;
  const now = () => window.performance?.now() ?? Date.now();
  let activeSave = null;
  let typed = false;
  let datesChanged = false;
  let estimateChanged = false;
  let intakeChanged = false;
  let reminderTimer;
  const saveNow = () => reveal(document.getElementById('save-private-heading'));
  idleSave.addEventListener('click', saveNow);
  document.getElementById('reminder-save-now').addEventListener('click', saveNow);
  document.getElementById('reminder-later').addEventListener('click', () => {
    if (!activeSave) return;
    activeSave.clock.due = now() + interval;
    drawSaveStatus();
    const link = document.getElementById('go-to-save');
    if (link.offsetWidth) link.focus();
    else saveNow();
  });
  datesReminder.addEventListener('click', () => reveal(document.getElementById('agenda-dates')));
  intakeReminder.addEventListener('click', () => reveal(document.getElementById('intake-preview')));
  estimateReminder.addEventListener('click', () => {
    const button = document.querySelector('#materials-estimate button[type=submit]');
    if (button) reveal(button);
  });
  function drawSaveStatus() {
    window.clearTimeout(reminderTimer);
    const extra = datesChanged || estimateChanged || intakeChanged;
    const active = activeSave;
    const dirty = active && (active.dirty || active.example || active.pending || active.uncertain || typed || extra);
    const title = dirty ? '• ' + normalTitle : normalTitle;
    if (document.title !== title) document.title = title;
    datesReminder.hidden = !datesChanged;
    estimateReminder.hidden = !estimateChanged;
    intakeReminder.hidden = !intakeChanged;
    let text = '';
    if (active) {
      if (active.uncertain) text = 'Check the session before saving';
      else if (typed) text = 'Typed changes not applied';
      else if (active.stale) text = 'Older download · check before saving';
      else if (active.pending) text = active.folderSaved ? 'File saved to folder · confirm it’s stored' : 'Download prepared · confirm it’s stored';
      else if (active.dirty || active.example) text = active.clock.stored
        ? 'Unsaved changes · last stored ' + active.clock.stored : 'Not stored yet';
      else if (datesChanged && !estimateChanged && !intakeChanged) text = 'Tracking dates need saving';
      else if (extra) text = 'Save separate files too';
      else text = active.clock.stored ? 'All changes stored' : 'Opened from file · no changes';
    }
    saveState.hidden = typed && !active?.uncertain;
    if (saveState.textContent !== text) saveState.textContent = text;
    const left = active?.clock.due == null ? null : active.clock.due - now();
    saveReminder.hidden = left === null || left > 0 || !idleSave.hidden;
    updateSessionDetails();
    if (left > 0) reminderTimer = window.setTimeout(drawSaveStatus, Math.ceil(left));
  }
  function observeSave(state) {
    const session = state.session;
    if (!state.parkedAvailable) {
      for (const key of saveClocks.keys()) if (key !== session?.sessionId) saveClocks.delete(key);
    }
    if (!session) activeSave = null;
    else {
      const clock = saveClocks.get(session.sessionId) ?? { due: null, stored: '' };
      if (session.dirty) clock.due ??= now() + interval;
      else clock.due = null;
      saveClocks.set(session.sessionId, clock);
      activeSave = {
        clock, dirty: session.dirty, example: exampleSessions.has(session.sessionId),
        pending: state.pendingSave,
        folderSaved: Boolean(state.pendingSave && writtenCopy && state.localSaveReceipt?.saveId === writtenCopy),
        stale: state.staleLocalSaveReceipt ||
          (state.pendingSave && state.localSaveReceipt?.revision !== session.revision),
        uncertain: state.saveUncertain || state.mutationUncertain || state.releaseUncertain || state.conflict || state.sessionMissing,
      };
    }
    drawSaveStatus();
  }
  function setStartOpen(open) {
    startPanel.hidden = !open;
    switchStart.setAttribute('aria-expanded', String(open));
    switchStart.textContent = open ? 'Close start options' : 'Open another engagement';
  }
  switchStart.addEventListener('click', () => {
    setStartOpen(startPanel.hidden);
    reveal(document.getElementById(startPanel.hidden ? 'context-heading' : 'start-heading'));
  });
  let guidanceGoal = 'first_review';
  let resumeReviewedSession = null;
  let downloadedPackageKey = null;
  function setGuidanceGoal(goal) {
    guidanceGoal = goal === 'pickup_colleague' ? 'pickup_colleague' : 'first_review';
    const firstBtn = document.getElementById('goal-first-review');
    const pickupBtn = document.getElementById('goal-pickup-colleague');
    if (firstBtn) firstBtn.setAttribute('aria-pressed', String(guidanceGoal === 'first_review'));
    if (pickupBtn) pickupBtn.setAttribute('aria-pressed', String(guidanceGoal === 'pickup_colleague'));
    syncNextStep(life.state());
  }
  document.getElementById('goal-first-review')?.addEventListener('click', () => setGuidanceGoal('first_review'));
  document.getElementById('goal-pickup-colleague')?.addEventListener('click', () => setGuidanceGoal('pickup_colleague'));
  document.getElementById('resume-panel')?.addEventListener('toggle', event => {
    if (event.target.open && life.state().session) {
      resumeReviewedSession = life.state().session.sessionId;
      syncNextStep(life.state());
    }
  });
  document.getElementById('resume-refresh')?.addEventListener('click', () => {
    if (life.state().session) {
      resumeReviewedSession = life.state().session.sessionId;
      syncNextStep(life.state());
    }
  });
  function nextStep(state) {
    const session = state.session ?? (state.document ? { sessionId: lastSessionId, dirty: state.dirty, revision: state.revision } : null);
    const stages = state.readiness?.stages;
    const business = stages?.business_review_ready?.findings ?? [];
    const firstBusinessFinding = business.find(row => row.code === 'purpose_missing') ?? business[0] ?? null;
    const baselines = state.document?.history?.baselines ?? [];
    const latestBaseline = baselines.at(-1) ?? null;
    const latestBaselineChanged = Boolean(latestBaseline && window.WorkbenchView?.changedSections?.(state.document, latestBaseline)?.length);
    const selectedBaselineId = document.getElementById('package-baseline')?.value ?? '';
    const selectedAudience = document.getElementById('package-audience')?.value ?? '';
    const currentKey = packageVersion?.key ?? null;
    const packageGenerated = Boolean(artifacts && generatedVersion && packageVersion && generatedVersion === packageVersion && packageManifest?.audience === selectedAudience);
    const packageDownloadRequested = Boolean(packageGenerated && currentKey && downloadedPackageKey === currentKey);
    const acceptanceStatus = typeof window.WorkbenchResume?.resolveSelectedAcceptanceStatus === 'function'
      ? window.WorkbenchResume.resolveSelectedAcceptanceStatus({
        readiness: state.readiness,
        document: state.document,
        selectedBaselineId,
        selectedAudience,
      })
      : 'unavailable';
    const pendingFieldCount = window.WorkbenchView.pendingFields(state.pending).filter(name => String(state.pending?.[name] ?? '').trim() !== '').length;
    const pendingRow = authoring.pendingRowEdit?.() ?? null;
    if (typeof window.WorkbenchResume?.planNextStep !== 'function') {
      return { action: 'Review milestones', reason: 'Check the remaining work and the evidence for each milestone.', target: 'readiness-heading', stepIndex: 1, stepTotal: 6, phase: 'Review' };
    }
    const plan = window.WorkbenchResume.planNextStep({
      goal: guidanceGoal,
      uncertain: Boolean(state.conflict || state.mutationUncertain || state.saveUncertain || state.releaseUncertain || state.sessionMissing),
      pendingFieldCount,
      pendingRowEdit: Boolean(pendingRow),
      pendingSave: Boolean(state.pendingSave),
      firstBusinessFinding,
      resumeReviewed: Boolean(session && resumeReviewedSession === session.sessionId),
      dirty: Boolean(session?.dirty),
      baselineCount: baselines.length,
      latestBaselineChanged,
      selectedAudience,
      packageGenerated,
      packageDownloadRequested,
      acceptanceStatus,
    });
    return plan;
  }
  function syncNextStep(state) {
    if (!state?.document || (!state.session && !lastSessionId)) return;
    const plan = nextStep(state);
    const stepButton = document.getElementById('next-step');
    const reasonEl = document.getElementById('next-reason');
    const progressEl = document.getElementById('next-progress');
    if (stepButton) stepButton.textContent = plan.action;
    if (reasonEl) reasonEl.textContent = plan.reason;
    if (progressEl) {
      progressEl.textContent = plan.stepIndex > 0
        ? `Step ${plan.stepIndex} of ${plan.stepTotal} · ${plan.phase} (guidance only — never sets identity or audience)`
        : `${plan.phase} · resolve before continuing`;
    }
  }
  document.getElementById('next-step').addEventListener('click', () => {
    const state = life.state();
    if (!state.session || life.hasCredentialInRenderPayload()) return;
    const plan = nextStep(state);
    if (plan.finding) authoring.openBusinessFinding(plan.finding);
    else if (plan.target === 'pending-row-edit') {
      const rowEdit = authoring.pendingRowEdit?.();
      if (!rowEdit?.focus?.()) reveal(document.getElementById('pending-fields'));
    } else if (plan.target === 'resume-panel') {
      const panel = document.getElementById('resume-panel');
      if (panel) {
        panel.open = true;
        resumeReviewedSession = state.session.sessionId;
        reveal(panel);
        syncNextStep(life.state());
      }
    } else reveal(document.getElementById(plan.target));
  });
  document.getElementById('home-review').addEventListener('click', () => reveal(document.getElementById('external-review-heading')));
  document.getElementById('home-blockers').addEventListener('click', () => reveal(document.getElementById('agenda-panel')));
  const folderButton = document.getElementById('save-folder');
  const downloadButton = document.getElementById('download');
  let writingFolder = false;
  let failedWrite;
  let writtenCopy;
  if (folderButton && typeof window.showDirectoryPicker === 'function' && window.crypto?.randomUUID) {
    folderButton.hidden = document.getElementById('folder-hint').hidden = false;
    folderButton.addEventListener('click', saveToFolder);
  }
  const confirmSave = document.getElementById('confirm-save');
  const cancelSave = document.getElementById('cancel-save');
  const verifySavedCopyBox = document.getElementById('verify-saved-copy');
  const verifyCopyFile = document.getElementById('verify-copy-file');
  const verifyCopyButton = document.getElementById('verify-copy-button');
  const verifyCopyResult = document.getElementById('verify-copy-result');
  let savedCopyHash = null;
  let verifyCopySeq = 0;
  let confirmingSaveId = null;
  async function sha256BytesHex(bytes) {
    if (!window.crypto?.subtle) return '';
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  function clearVerifyCopyResult(message = '') {
    verifyCopySeq++;
    if (verifyCopyResult) {
      verifyCopyResult.textContent = message;
      delete verifyCopyResult.dataset.verdict;
      delete verifyCopyResult.dataset.checkedFile;
      delete verifyCopyResult.dataset.checkedRevision;
    }
  }
  function clearSavedCopyCheck() {
    verifyCopySeq += 1;
    savedCopyHash = null;
    if (verifySavedCopyBox) verifySavedCopyBox.hidden = true;
    if (verifyCopyFile) verifyCopyFile.value = '';
    clearVerifyCopyResult('');
  }
  function syncSavedCopyBox(state) {
    if (!verifySavedCopyBox) return;
    const sameSession = Boolean(savedCopyHash && state?.session && savedCopyHash.sessionId === state.session.sessionId);
    const confirmingThisSave = Boolean(sameSession && confirmingSaveId && savedCopyHash.saveId === confirmingSaveId && state.session.revision === savedCopyHash.revision);
    const sameRevisionReplaced = Boolean(sameSession && !confirmingThisSave && state.session.revision === savedCopyHash.revision && (
      (savedCopyHash.snapshotGeneration !== null && savedCopyHash.snapshotGeneration !== undefined && state.snapshot?.generation !== savedCopyHash.snapshotGeneration) ||
      (savedCopyHash.snapshotDigest && state.snapshot?.digest && state.snapshot.digest !== savedCopyHash.snapshotDigest)
    ));
    const rolledBack = Boolean(sameSession && state.session.revision < savedCopyHash.revision);
    const valid = sameSession && !sameRevisionReplaced && !rolledBack;
    verifySavedCopyBox.hidden = !valid;
    if (!valid && savedCopyHash) clearSavedCopyCheck();
    else if (valid && verifyCopyResult?.dataset.checkedRevision && verifyCopyResult.dataset.checkedRevision !== String(state.session.revision)) {
      clearVerifyCopyResult(`The open draft moved to Revision ${state.session.revision}. Press Check my saved copy again to recheck this file.`);
    }
  }
  verifyCopyFile?.addEventListener('change', () => {
    clearVerifyCopyResult(verifyCopyFile.files?.[0] ? 'Selected file changed. Press Check my saved copy to verify this file.' : '');
  });
  const retryCleanup = document.getElementById('retry-cleanup');
  const switchSession = document.getElementById('switch-session');
  const importFile = document.getElementById('import-file');
  const importResult = document.getElementById('import-result');
  const importButtons = ['cancel-import','replace-import','new-import'].map(id => document.getElementById(id));
  const sectionForms = [...authoringRoot.querySelectorAll('form[data-section]')];
  const acceptanceForm = document.getElementById('acceptance-form');
  const generatePackageButton = document.getElementById('generate-package');
  const pendingChip = document.getElementById('pending-chip');
  const saveMessage = document.getElementById('save-message');
  const pendingActions = document.getElementById('pending-actions');
  let pendingTargets = [];
  let pendingSignature = '';
  function pendingDestination(name) {
    if (name === 'designDraft.name') return { label: 'Example name', target: () => document.getElementById('design-draft-name') };
    if (name === 'designDraft.input') return { label: 'Example inputs', target: () => document.getElementById('design-example-form').hidden
      ? document.getElementById('design-draft-input') : document.querySelector('#design-example-input input') ?? document.getElementById('design-add-input') };
    if (name === 'designDraft.expected') return { label: 'Expected outcome', target: () => document.getElementById('design-example-form').hidden
      ? document.getElementById('design-draft-expected') : document.getElementById('design-example-kind') };
    if (name === 'repair.value') return { label: 'Repair draft', target: () => repairPanel.hidden ? (repairDraftWithheld ? clearRepairDraft : reopenRepair) : repairValue };
    const control = () => contextForm.elements.namedItem?.(name) ?? section.querySelector?.('[name="' + name + '"]');
    const field = control();
    // Use only the control label, never its typed text or option values.
    const label = [...(field?.labels?.[0]?.childNodes ?? [])].find(node => node.nodeType === 3 && node.textContent.trim())?.textContent.trim() || name.replaceAll('.', ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
    return { label: label.charAt(0).toUpperCase() + label.slice(1), target: control };
  }
  function visitPending(entry) {
    if (entry?.focus) {
      if (entry.focus()) return;
    }
    const field = entry?.target?.();
    if (field && field !== clearRepairDraft && !field.disabled && !field.closest('[hidden]')) reveal(field);
    else reveal((entry?.label === 'Repair draft' ? document.getElementById('context-heading') : null) ?? document.getElementById('pending-fields'));
  }
  pendingChip.addEventListener('click', () => {
    if (pendingTargets.length === 1) visitPending(pendingTargets[0]);
    else reveal(document.getElementById('pending-fields'));
  });
  function syncPending(state) {
    const names = window.WorkbenchView.pendingFields(state.pending);
    const pendingRow = authoring.pendingRowEdit?.() ?? null;
    const rowKey = pendingRow ? [pendingRow.kind, pendingRow.id, pendingRow.fields] : null;
    const signature = JSON.stringify([state.sessionEpoch, names, rowKey]);
    if (pendingSignature === signature) return;
    pendingSignature = signature;
    // The adapter already has the pending edits. Only read a full receipt
    // when those edits clear and saving might become available again.
    syncSaveButtons(names.length ? state : undefined);
    agenda.syncMeeting?.(state);
    const allTargets = [
      ...names.map(pendingDestination),
      ...(pendingRow ? [{ label: pendingRow.label, target: () => pendingRow.focusTarget(), focus: () => pendingRow.focus(), isRowEdit: true }] : []),
    ];
    const total = allTargets.length;
    typed = total > 0;
    drawSaveStatus();
    saveMessage.textContent = '';
    pendingTargets = allTargets;
    pendingChip.hidden = !total;
    pendingChip.dataset.total = String(total);
    pendingChip.dataset.short = total + ' pending';
    pendingChip.textContent = total === 1 ? '1 field waiting to be applied · ' + pendingTargets[0].label
      : total + ' fields waiting to be applied';
    pendingChip.title = pendingChip.textContent;
    document.getElementById('pending-fields').hidden = !total;
    pendingActions.replaceChildren(...pendingTargets.map(entry => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Go to ' + entry.label;
      button.addEventListener('click', () => visitPending(entry));
      return button;
    }));
    for (const field of section.querySelectorAll?.('[data-unapplied]') ?? []) delete field.dataset.unapplied;
    for (const entry of pendingTargets) {
      const field = entry.target?.();
      if (field?.dataset && field !== reopenRepair && field !== clearRepairDraft) field.dataset.unapplied = 'true';
    }
    syncNextStep(state);
  }
  function showSaveProblem(message) {
    const fields = pendingTargets.map(entry => entry.label);
    const remedy = fields.length && !recoveryBlocked(life.state()) ? ' Apply the waiting fields first — ' + fields.join(', ') + '.' : '';
    saveMessage.textContent = message + remedy;
    status.textContent = message;
    reveal(saveMessage);
  }
  /** The chosen ZIP, issue receipt and response date belong to one client. The page keeps them outside the saved input. */
  const clearResponseFiles = () => { for (const id of ['acceptance-package-file', 'acceptance-issue-receipt', 'acceptance-response-date']) { const field = document.getElementById(id); if (field) field.value = ''; } };
  const allControls = () => [...createForm.elements, ...contextForm.elements, ...acceptanceForm.elements, ...sectionForms.flatMap(form => [...form.elements]), repairPath, repairValue, document.getElementById('repair-preview-button'), document.getElementById('repair-confirm'), document.getElementById('repair-cancel'), document.getElementById('discard-pending'), document.getElementById('discard-session'), openExampleNorthwind, openExampleP2p, openFileInput, openFileButton, generatePackageButton, ...(reopenRepair ? [reopenRepair] : []), ...(clearRepairDraft ? [clearRepairDraft] : [])].filter(Boolean);
  let controlLockDepth = 0; const lockedControls = new Set();
  function lockControls(extra = []) {
    controlLockDepth++;
    for (const control of [...allControls(), ...extra]) { control.disabled = true; lockedControls.add(control); }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      controlLockDepth = Math.max(0, controlLockDepth - 1);
      if (controlLockDepth === 0) {
        for (const control of lockedControls) control.disabled = false;
        lockedControls.clear();
        authoring.syncEmptySelects?.();
        syncPackageVersion(life.state());
      }
    };
  }
  const reader = window.WorkbenchPackageReader;
  const artifactSelect = document.getElementById('package-artifact');
  const downloadPackageZip = document.getElementById('download-package-zip');
  const packageAudienceBanner = document.getElementById('package-audience-banner');
  const packageRefreezeNotice = document.getElementById('package-refreeze-notice');
  const REFREEZE_REQUIRED_MSG = 'This baseline cannot produce an External ZIP for the current draft. Freeze a new baseline, select it, and re-select the audience before generating a new External ZIP.';
  let artifacts = null; let packageManifest = null; let packageSession = null; let packageGeneration = null; let packageSnapshotDigest = null; let lastSessionId = null; let mappingSession = null; let packageRequestSeq = 0;
  function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  }
  function manifestsMatch(manifest, rawManifestJson, expectedAudience) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
    if (manifest.audience !== expectedAudience) return false;
    if (typeof manifest.baselineRef !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(manifest.baselineRef)) return false;
    if (typeof rawManifestJson !== 'string') return false;
    let bundled;
    try { bundled = JSON.parse(rawManifestJson); } catch { return false; }
    if (!bundled || typeof bundled !== 'object' || Array.isArray(bundled)) return false;
    return canonicalJson(manifest) === canonicalJson(bundled);
  }
  // Compare the selected frozen content, including private changes, without
  // projecting any private values into an artifact or a client-facing label.

  let versionChoice = null;
  let packageVersion = null;
  let generatedVersion = null;
  function showAudience(audience) {
    const internal = audience === 'internal_full';
    const external = audience === 'external_review';
    const label = internal ? 'Internal' : external ? 'External review' : '';
    const card = document.getElementById('external-review-card');
    card.classList.toggle('bp-internal', internal);
    card.classList.toggle('bp-external', external);
    document.getElementById('external-review-heading').textContent = internal ? 'Internal · For Squire only'
      : external ? 'External review · Check before sharing' : 'Create a review package';
    document.getElementById('package-includes').textContent = internal
      ? 'Do not send to a client. This version can include private interview notes, customer details and technical records.'
      : external ? 'Check the shared scope and omissions. A clear review copy does not mean the private draft has no open items.'
        : 'Choose a frozen version and who will read it. Check the files before downloading.';
    document.getElementById('package-file-label').textContent = label ? label + ' · Artifact' : 'Artifact';
    document.getElementById('download-artifact').textContent = label ? 'Download displayed artifact · ' + label : 'Download displayed artifact';
    if (downloadPackageZip) downloadPackageZip.textContent = label ? 'Download package (.zip) · ' + label : 'Download package (.zip)';
  }
  function syncPackageVersion(state) {
    const panel = document.getElementById('package-version');
    const download = document.getElementById('download-version');
    const doc = state.document;
    const id = document.getElementById('package-baseline').value;
    const audience = document.getElementById('package-audience').value;
    showAudience(audience);
    const rows = doc?.history?.baselines ?? [];
    const index = rows.findIndex(row => row.id === id);
    const baseline = rows[index];
    const key = JSON.stringify([state.session?.sessionId, state.snapshot?.generation, state.snapshot?.digest, id, audience]);
    const changes = document.getElementById('package-changes');
    if (key !== packageVersion?.key) {
      versionChoice = null;
      changes.open = false;
      const changed = window.WorkbenchView.changedSections(doc, baseline);
      packageVersion = { key, changed };
    }
    const { changed } = packageVersion;
    const older = index >= 0 && index < rows.length - 1;
    const stale = older || changed.length > 0;
    const blocked = audience === 'external_review' && blockedExternalBaselines(state).has(id);
    const needsChoice = stale && versionChoice !== key;
    const label = 'Baseline ' + (index + 1);
    panel.hidden = !state.session;
    panel.className = 'bp-version' + (stale ? ' bp-version-warning' : '');
    document.getElementById('package-version-text').textContent = !baseline ? (rows.length ? 'Choose a frozen version.' : 'Freeze a baseline before generating a package.') :
      [changed.length ? 'Your draft changed after ' + label + '.' : label + ' matches the applied draft.',
        older ? 'A newer baseline exists.' : '',
        stale && needsChoice && !audience ? 'Choose an audience above to confirm using this earlier version, or switch to the latest baseline.' : '',
        stale && !needsChoice ? 'Earlier version chosen for this audience.' : ''].filter(Boolean).join(' ');
    changes.hidden = !stale;
    document.getElementById('package-differences').textContent = (changed.length ?
      'Changed areas in your private draft include ' + changed.join(', ') + '. Some changes may be private.' :
      'The applied content matches, but a later version was frozen.') + ' This package uses only the selected frozen version.';
    const freezeBtn = document.getElementById('package-freeze');
    const hideFreeze = Boolean(baseline && !changed.length);
    freezeBtn.hidden = hideFreeze;
    freezeBtn.textContent = baseline ? 'Freeze updated version' : 'Go to baseline controls';
    const earlier = document.getElementById('package-use-earlier');
    earlier.hidden = !stale || blocked || !needsChoice || !audience;
    earlier.disabled = !audience;
    document.getElementById('package-version-actions').hidden = (hideFreeze && earlier.hidden) || (Boolean(baseline) && !stale);
    const unavailable = controlLockDepth > 0 || state.busy || state.conflict || state.repairing ||
      state.mutationUncertain || state.saveUncertain || state.releaseUncertain || state.creationUncertain;
    const reason = !state.session || !baseline ? (rows.length ? 'Select a baseline for this package.' : '')
      : !['external_review', 'internal_full'].includes(audience) ? 'Choose who will receive this package.'
        : blocked ? '' : needsChoice ? 'Review this earlier version or freeze an updated baseline.'
          : unavailable ? 'Finish the current action and check the session before generating.' : '';
    const hint = document.getElementById('package-next');
    if (hint) { hint.hidden = !reason; hint.textContent = reason; }
    generatePackageButton.disabled = Boolean(unavailable || !state.session || !baseline || blocked || needsChoice || reason);
    download.hidden = !artifacts || !stale;
    download.className = 'bp-version bp-version-warning';
    download.textContent = stale ? 'Earlier version · ' + label + ' · Later changes are excluded.' : '';
    return !generatePackageButton.disabled;
  }
  document.getElementById('package-freeze').addEventListener('click', () => reveal(document.getElementById('create-baseline')));
  document.getElementById('package-use-earlier').addEventListener('click', () => {
    const state = life.state();
    const reviewed = packageVersion;
    syncPackageVersion(state);
    if (!reviewed || reviewed !== packageVersion || controlLockDepth || !document.getElementById('package-audience').value) return;
    versionChoice = reviewed.key;
    if (syncPackageVersion(state)) generatePackageButton.focus();
  });
  // Issue and download share one immutable file, built only after manifest verification.
  let generatedZip = null;
  function zipForPreview(name) {
    if (!generatedZip) generatedZip = new window.File([window.WorkbenchView.buildStoredZip(artifacts)], name, { type: 'application/zip' });
    return generatedZip;
  }
  function clearPackagePreview() {
    generatedZip = null;
    delivery.offerGenerated?.(null);
    generatedVersion = null;
    artifacts = null;
    packageManifest = null;
    packageSession = null;
    packageGeneration = null;
    packageSnapshotDigest = null;
    artifactSelect.replaceChildren();
    artifactSelect.disabled = true;
    document.getElementById('download-artifact').disabled = true;
    const copyPkgBtn = document.getElementById('copy-package-summary');
    if (copyPkgBtn) copyPkgBtn.disabled = true;
    if (downloadPackageZip) downloadPackageZip.disabled = true;
    if (packageAudienceBanner) packageAudienceBanner.textContent = '';
    document.getElementById('package-preview').textContent = '';
    document.getElementById('package-reader').hidden = true;
    document.getElementById('reader-status').classList.remove('bp-confirmed');
    document.getElementById('reader-status').textContent = '';
    document.getElementById('reader-guide').replaceChildren();
    document.getElementById('package-document').replaceChildren();
    document.getElementById('download-version').hidden = true;
    const exportCard = document.getElementById('export-check-card');
    if (exportCard) {
      exportCard.hidden = true;
      if (exportCard.dataset) {
        delete exportCard.dataset.audience;
        delete exportCard.dataset.alert;
      }
      const sum = document.getElementById('export-check-summary');
      const det = document.getElementById('export-check-detail');
      if (sum) sum.textContent = '';
      if (det) det.textContent = '';
    }
    const recipientBtn = document.getElementById('open-recipient-view');
    if (recipientBtn) recipientBtn.hidden = true;
    const recipientDialog = document.getElementById('recipient-rehearsal-dialog');
    if (recipientDialog?.open) recipientDialog.close?.();
  }
  function blockedExternalBaselines(state = life.state()) {
    return new Set(Array.isArray(state?.externalReviewBlockedBaselines) ? state.externalReviewBlockedBaselines : []);
  }
  function syncRefreezeNotice(state = life.state()) {
    if (!packageRefreezeNotice) return;
    const blocked = blockedExternalBaselines(state);
    const selectedBaseline = document.getElementById('package-baseline')?.value ?? '';
    const show = !!state?.session && blocked.size > 0 && (!selectedBaseline || blocked.has(selectedBaseline));
    packageRefreezeNotice.textContent = show ? REFREEZE_REQUIRED_MSG : '';
    packageRefreezeNotice.hidden = !show;
  }
  async function keepExternalSensitivityPrivate(finding) {
    if (typeof life.keepExternalSensitivityPrivate !== 'function') return { ok: false };
    const currentState = life.state();
    if (!currentState?.session || currentState.busy || currentState.pendingSave || currentState.importResult
      || currentState.releaseUncertain || currentState.mutationUncertain || currentState.saveUncertain
      || currentState.creationUncertain || currentState.conflict || currentState.repairing) {
      return { ok: false };
    }
    if (Object.keys(currentState.pending ?? {}).length || authoring.pendingRowEdit?.()) return { ok: false, needsEdits: true };
    // Local prechecks passed: immediately invalidate any displayed or in-flight package/ZIP response and clear selected audience.
    packageRequestSeq++;
    clearPackagePreview();
    const audienceControl = document.getElementById('package-audience');
    if (audienceControl) audienceControl.value = '';
    const result = await life.keepExternalSensitivityPrivate(finding);
    if (!result.ok) {
      render();
      return result;
    }
    packageRequestSeq++;
    clearPackagePreview();
    if (audienceControl) audienceControl.value = '';
    syncRefreezeNotice(life.state());
    status.textContent = REFREEZE_REQUIRED_MSG;
    render();
    return result;
  }
  let createPending = false; let warningTimer; let evidenceReviewGuard = null; let largeReviewJob = null; let largeReviewTicket = null; let largeReviewIndex = 0; let recoveryIsBlocked = false;
  const recoveryBlocked = state => state.creationUncertain || state.unlocatedSessionPossible || ((state.mutationUncertain || state.saveUncertain || state.releaseUncertain) && !state.recoveryFenced);
  function updateWarning() {
    window.clearTimeout(warningTimer);
    const state = life.idleTiming();
    const target = document.getElementById('idle-warning');
    const clock = document.getElementById('session-timing');
    const left = state.remainingMs;
    const hasClock = state.hasSession && Number.isFinite(left);
    const minutes = hasClock ? Math.ceil(left / 60000) : null;
    clock.dataset.short = !hasClock ? '' : minutes > 0 ? minutes + ' min left' : 'Check time';
    clock.textContent = !hasClock ? '' : minutes > 0 ? 'About ' + minutes + ' min left' : 'Check session time';
    const strip = document.getElementById('expiry-strip');
    if (strip) {
      strip.hidden = !(hasClock && left <= 600000 && state.unsaved);
      strip.textContent = strip.hidden ? '' : minutes > 0 ? minutes + ' min left · Save or Keep working' : 'Check session time · Unsaved work';
    }
    if (!state.hasSession) { target.textContent = ''; idleSave.hidden = true; return; }
    const messages = [];
    const early = hasClock && left <= 10 * 60000 && state.unsaved;
    if (hasClock && left <= 0) {
      messages.push('The idle time estimate has ended. Keep this page open and check the server session.');
    } else if (Number.isFinite(state.warningInMs) && state.warningInMs <= 0) {
      messages.push('This session may expire soon. Save your work or choose Keep working.');
    } else if (early) {
      messages.push('You have unsaved work. Review your edits and save now, or choose Keep working.');
    }
    if (Number.isFinite(state.parkedWarningInMs) && state.parkedWarningInMs <= 0) {
      messages.push('The other open session may expire soon. Switch to it to save or choose Keep working.');
    }
    const message = messages.join(' ');
    const hideSave = !early && !(Number.isFinite(state.warningInMs) && state.warningInMs <= 0);
    if (idleSave.hidden !== hideSave) {
      idleSave.hidden = hideSave;
      drawSaveStatus();
    }
    if (target.textContent !== message) target.textContent = message;
    updateSessionDetails();
    const future = [state.warningInMs, state.parkedWarningInMs];
    if (hasClock && left > 0) future.push(left - (minutes - 1) * 60000);
    const next = future.filter(value => Number.isFinite(value) && value > 0);
    if (next.length) warningTimer = window.setTimeout(updateWarning, Math.min(...next, 2147483647));
  }
  function renderLargePage() {
    if (life.hasCredentialInRenderPayload()) { document.getElementById('large-review-page').textContent=''; return; }
    const progress=life.largeReviewProgress();const pages=progress?.pages ?? 0;const visited=progress?.visited ?? 0;
    document.getElementById('previous-large-review').disabled=!pages || largeReviewIndex===0;
    document.getElementById('next-large-review').disabled=!pages || largeReviewIndex+1>=pages;
    document.getElementById('adopt-large-review').disabled=!pages || visited!==pages || recoveryIsBlocked;
    document.getElementById('large-review-progress').textContent=pages ? `Page ${largeReviewIndex+1} of ${pages}; ${visited} pages opened.` : largeReviewJob ? 'Preparing complete review…' : '';
    document.getElementById('large-review-page').textContent=pages ? life.largeReviewPage(largeReviewTicket,largeReviewIndex) ?? '' : '';
  }
  function render() {
    const state = life.state();
    if (ai) {
      const design = life.designState();
      if (life.hasCredentialInRenderPayload(design)) ai.observe(undefined);
      else ai.observe(state, design);
    }
    // Scan raw payloads before serialization so escaped keys and values are checked too.
    const protectedPayload = life.hasCredentialInRenderPayload();
    syncTaskFinder(protectedPayload ? null : state.session);
    syncShortcutsAndUndo(protectedPayload ? { session: null } : state);
    if(protectedPayload){section.hidden=true;resetRepairPanel();for(const id of ['release-state-review','large-review-page','release-review','import-result','conflict-review'])document.getElementById(id).textContent='';if(largeReviewJob){window.clearTimeout(largeReviewJob.timer);largeReviewJob.worker.terminate();largeReviewJob=null;}status.textContent='This document contains a current session credential and cannot be displayed or repaired. Restart the workbench to end the session.';return;}
    section.hidden = !state.session; retryCleanup.hidden = !state.cleanupPending; switchSession.hidden = !state.parkedAvailable;
    recoveryIsBlocked=recoveryBlocked(state);
    const fenceControl=document.getElementById('fence-recovery');fenceControl.hidden=!(state.mutationUncertain || state.saveUncertain || state.releaseUncertain) || state.creationUncertain || state.unlocatedSessionPossible;fenceControl.disabled=state.busy || state.recoveryFenced;
    if (!state.largeReviewAvailable && largeReviewJob) {window.clearTimeout(largeReviewJob.timer);largeReviewJob.worker.terminate();largeReviewJob=null;largeReviewTicket=null;}
    document.getElementById('release-state-review-section').hidden=!state.releaseReviewCandidateText;
    document.getElementById('release-state-review').textContent=state.releaseReviewCandidateText ?? '';
    document.getElementById('adopt-release-state').disabled=recoveryBlocked(state);
    document.getElementById('large-state-review-section').hidden=!state.largeReviewAvailable;
    document.getElementById('prepare-large-review').disabled=!!largeReviewJob || !!state.largeReviewPages;
    renderLargePage();
    const releaseReview=state.releaseReview;
    const reviewBlocked=state.releaseReviewIsLarge && !state.releaseReviewAcknowledged;
    document.getElementById('release-review').textContent=state.releaseReviewIsLarge ? 'This state is too large for this panel. Check the server session and review every page before changing evidence or staged state.' : releaseReview ? JSON.stringify(releaseReview,null,2) : 'No release review is available for this response.';
    document.getElementById('clear-release-evidence').disabled=reviewBlocked || !releaseReview || (!Object.keys(releaseReview.technicalChecks ?? {}).length && !releaseReview.contractValidation);
    document.getElementById('cancel-reviewed-save').disabled=reviewBlocked || !releaseReview?.pendingSave?.saveId;
    document.getElementById('cancel-reviewed-import').disabled=reviewBlocked || !releaseReview?.pendingImport?.analysisId;
    document.getElementById('stale-save-receipt-section').hidden=!state.staleLocalSaveReceipt;
    document.getElementById('stale-save-receipt').textContent=state.staleLocalSaveReceipt ? JSON.stringify({localReceipt:state.localSaveReceipt,serverPendingSave:releaseReview?.pendingSave ?? null},null,2) : '';
    document.getElementById('stale-import-section').hidden=!state.staleLocalImportResult;
    delivery.sync(state); materials.sync(state); intake.sync(state); agenda.sync(state); resume.sync(state);
    observeSave(state);
    syncPending(state);
    if (!state.session) { versionChoice = null; packageVersion = null; startPanel.hidden = false; exampleSessions.clear(); clearSavedCopyCheck(); }
    if (!state.session) { packageRequestSeq++; resetRepairPanel(true, repairSession);if(!state.parkedAvailable)repairSelectedPaths.clear();bankSession=null;lastSessionId=null;authoring.clear();clearPackagePreview();syncRefreezeNotice(state);const packageAudience=document.getElementById('package-audience');if(packageAudience)packageAudience.value='';clearResponseFiles();document.getElementById('package-baseline').replaceChildren();for(const id of ['conflict-guidance','session-timing','revision','record-summary'])document.getElementById(id).textContent='';delete document.getElementById('revision').dataset.state;importResult.textContent='';importFile.value='';updateWarning();return; }
    if (repairSession !== null && repairSession !== state.session.sessionId) { resetRepairPanel(!state.parkedAvailable, repairSession); }
    if (bankSession !== state.session.sessionId) { authoring.clearBankSelection(); bankSession=state.session.sessionId; }
    if (mappingSession !== state.session.sessionId) { document.getElementById('mapping-result').textContent = ''; mappingSession = null; }
    if (lastSessionId !== state.session.sessionId) { const baselineNotice = document.getElementById('baseline-status'); if (baselineNotice) baselineNotice.textContent = ''; packageRequestSeq++; clearSavedCopyCheck(); lastSessionId = state.session.sessionId; const packageAudience = document.getElementById('package-audience'); if (packageAudience) packageAudience.value = ''; clearResponseFiles(); }
    if (packageSession !== state.session.sessionId) { clearPackagePreview(); }
    importResult.textContent = state.importResult ? JSON.stringify(state.importResult,null,2) : '';
    importButtons.forEach(button => { button.disabled = !state.importResult || state.mutationUncertain; });
    document.getElementById('new-import').disabled = !state.importResult || state.mutationUncertain || state.parkedAvailable;
    const revision = document.getElementById('revision');
    const example = exampleSessions.has(state.session.sessionId) && !state.session.dirty;
    revision.textContent = `Revision ${state.session.revision}${example ? ' · Built-in example' : ''} · ${state.session.dirty || example ? 'unsaved' : 'saved'}`;
    revision.dataset.state = state.session.dirty || example ? 'unsaved' : 'stored';
    syncNextStep(state);
    const context = state.document?.context ?? {};
    const profileLabels = { business_only: 'Business only', integration_design: 'Integration design' };
    const summaryTitle = typeof context.title === 'string' && context.title.trim() ? context.title.trim() : 'Untitled engagement';
    const summaryCustomer = typeof context.customerRef === 'string' ? context.customerRef.trim() : '';
    const summaryProfile = typeof context.profile === 'string'
      ? (Object.hasOwn(profileLabels, context.profile) ? profileLabels[context.profile] : context.profile.trim())
      : '';
    document.getElementById('record-summary').textContent = [summaryTitle, summaryCustomer, summaryProfile].filter(Boolean).join(' · ');
    document.getElementById('conflict-guidance').textContent = state.conflict || state.mutationUncertain || state.releaseUncertain ? 'Editing is blocked because the server state may differ. Check the server revision, and copy any text you need before explicitly discarding this session. A revision check cannot prove which changes were applied.' : '';
    document.getElementById('conflict-review-section').hidden = !state.reviewAvailable;
    document.getElementById('conflict-review').textContent = state.reviewText;
    if (state.repairing) document.getElementById('conflict-guidance').textContent = 'The reviewed server version is displayed. Apply the pending context explicitly; a later server change will reject the edit.';
    updateWarning();
    const receiptId = state.localSaveReceipt?.saveId;
    syncSaveButtons(state);
    confirmSave.disabled = writingFolder || !state.pendingSave || (!!failedWrite && failedWrite === receiptId);
    confirmSave.textContent = writtenCopy && receiptId === writtenCopy ? 'I stored this revision' : 'I stored the downloaded revision';
    cancelSave.disabled = writingFolder || !state.pendingSave;
    document.getElementById('save-step').textContent = writingFolder ? 'Choose a folder and wait for the save to finish.'
      : receiptId && receiptId === failedWrite ? 'Cancel this pending save before trying again.'
      : receiptId && receiptId === writtenCopy ? 'Check the new file before confirming storage.'
      : state.pendingSave
      ? 'Download prepared. Store the exact file in an approved location before confirming.'
      : 'Prepare a download first. Confirm only after storing that exact file.';
    const packageBaseline = document.getElementById('package-baseline'); const previousBaseline = packageBaseline.value; const knownBaselines = new Set([...packageBaseline.options].map(option => option.value)); packageBaseline.replaceChildren();
    const formatBaseline = (baseline, index) => window.WorkbenchView?.formatBaselineLabel ? window.WorkbenchView.formatBaselineLabel(baseline, index, state.document.history.baselines.length, state.document) : baseline.id;
    for (const [index, baseline] of (state.document.history?.baselines ?? []).entries()) { const option = document.createElement('option'); option.value = baseline.id; option.textContent = formatBaseline(baseline, index); packageBaseline.append(option); }
    const newestBaseline = [...packageBaseline.options].at(-1)?.value;
    // A baseline that was just frozen or opened is the one to work with, unless an open worksheet still needs the earlier one.
    if (newestBaseline && !knownBaselines.has(newestBaseline) && !materials.holdsBaseline()) packageBaseline.value = newestBaseline;
    else if ([...packageBaseline.options].some(option => option.value === previousBaseline)) packageBaseline.value = previousBaseline;
    if ((packageGeneration !== null && packageGeneration !== (state.snapshot?.generation ?? null)) || (packageSnapshotDigest !== null && packageSnapshotDigest !== (state.snapshot?.digest ?? null)) || (artifacts && packageBaseline.value !== previousBaseline)) { clearPackagePreview(); }
    syncRefreezeNotice(state);
    syncPackageVersion(state);
    syncNextStep(state);
    syncSavedCopyBox(state);
    ai?.notifyExternalBaselineChanged?.();
    syncReopenRepair(state);
    authoring.render();

  }
  createForm.addEventListener('input', () => { createPending = true; });
  document.getElementById('load-question-bank').addEventListener('click',async()=>{
    const id=life.state().session?.sessionId;
    try {const response=await fetch('/api/workbench/question-bank',{headers:{'X-Workbench-Token':meta.content}});const body=await response.json();if(!response.ok || !body.ok || !Array.isArray(body.questions)) throw new Error('bank unavailable');questionBank=body.questions;authoring.setQuestionBank(questionBank);if(life.state().session?.sessionId!==id)authoring.clearBankSelection();status.textContent='Question bank loaded.';}catch{status.textContent='Question bank could not be loaded.';}
  });
  function setStatusAlert(isAlert) {
    if (!status) return;
    if (isAlert) {
      if (status.dataset) status.dataset.tone = 'alert';
      status.setAttribute?.('role', 'alert');
    } else {
      if (status.dataset) delete status.dataset.tone;
      status.setAttribute?.('role', 'status');
    }
  }
  async function runStartSession(invoke, successMessage, invalidFileMessage = 'Could not start the engagement. Your input was kept.', example = false) {
    if (controlLockDepth > 0 || life.state().busy || !intake.mayLeave()) return { ok: false };
    if (authoring.pendingRowEdit?.()) {
      setStatusAlert(false);
      status.textContent = 'Apply or cancel the pending inline row edit before replacing this session.';
      return { ok: false };
    }
    const previousSession = life.state().session?.sessionId ?? repairSession;
    const unlock = lockControls();
    let result;
    try {
      result = await invoke(false);
      if (result.needsDiscard && window.confirm('Discard the current unsaved engagement and pending edits?')) result = await invoke(true);
    } finally { unlock(); }
    if (!result.ok) {
      setStatusAlert(result.error === 'credential_check_failed' || result.error === 'secret_detected');
      status.textContent = result.error === 'credential_check_failed'
        ? 'Blueprint could not finish checking this file for credentials. Nothing was opened. Try again.'
        : result.error === 'secret_detected'
          ? 'Blueprint found a possible password or key. Remove it and try again.'
          : result.needsFullReview
        ? 'Check the server session and review every page before changing this large session.'
        : result.releaseUncertain
          ? 'The old session release could not be confirmed. Your displayed draft was kept, but its server session may be unavailable.'
          : life.state().creationUncertain
            ? 'Creation outcome is uncertain; another session may have been created. Your input was kept.'
            : result.status === 429
              ? 'All eight session slots are in use. Release an open session; sessions lost after refresh remain until 30-minute idle expiry or server restart. Your input was kept.'
              : result.status === 413 || result.status === 422
                ? invalidFileMessage
                : 'Could not start the engagement. Your input was kept.';
      render();
      return result;
    }
    setStatusAlert(false);
    resetRepairPanel(true, previousSession);
    const opened = life.state().session;
    if (opened) {
      exampleSessions.delete(previousSession);
      if (example) exampleSessions.add(opened.sessionId);
      if (openFileInput) openFileInput.value = '';
      setStartOpen(false);
      resumeReviewedSession = null;
      downloadedPackageKey = null;
      setGuidanceGoal('first_review');
    }
    status.textContent = result.warnings?.length ? `${successMessage} Warnings: ${result.warnings.join('; ')}` : successMessage;
    render();
    if (opened && !section.hidden) {
      const heading = document.getElementById('context-heading');
      authoring.openSection?.({ reset: Boolean(previousSession) });
      if (authoring.scrollClear) authoring.scrollClear(heading, { focus: true, includeHeading: false });
      else { heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: 'start' }); }
    }
    return result;
  }
  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    const input = Object.fromEntries(new FormData(createForm));
    const result = await runStartSession(discard => life.create(input, discard ? { discard: true } : {}), 'Engagement started.');
    if (result.ok) createPending = JSON.stringify(Object.fromEntries(new FormData(createForm))) !== JSON.stringify(input);
  });
  openExampleNorthwind?.addEventListener('click', () => {
    void runStartSession(discard => life.openExample('northwind', discard ? { discard: true } : {}), 'Northwind synthetic example opened.', undefined, true);
  });
  openExampleP2p?.addEventListener('click', () => {
    void runStartSession(discard => life.openExample('purchase_to_pay', discard ? { discard: true } : {}), 'Alder Supply purchase-to-pay synthetic example opened.', undefined, true);
  });
  let openFileReading = false;
  openFileButton?.addEventListener('click', async () => {
    if (openFileReading || controlLockDepth > 0 || life.state().busy) {
      status.textContent = 'Wait for the current file operation to finish.';
      return;
    }
    const file = openFileInput?.files?.[0];
    if (!file || file.size > 5 * 1024 * 1024) {
      status.textContent = 'Choose a JSON file no larger than 5 MiB.';
      return;
    }
    let bytes;
    openFileReading = true;
    const unlock = lockControls();
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      if (openFileInput.files[0] !== file) {
        status.textContent = 'File selection changed; open the selected file again.';
        return;
      }
    } catch {
      status.textContent = 'The selected file could not be read.';
      return;
    } finally {
      unlock();
      openFileReading = false;
    }
    const result = await runStartSession(
      discard => life.openFile(bytes, discard ? { discard: true } : {}),
      `Opened ${file.name}.`,
      'The selected file could not be opened as a Blueprint engagement.',
    );
    if (result.ok) {
      setGuidanceGoal('pickup_colleague');
      if (result.privateDates) {
        agenda.restoreDates(result.privateDates);
        status.textContent += ' Private tracking dates restored. Open decisions and follow-ups to review them.';
      }
      void resume.opened(!!result.privateDates?.length);
    }
  });
  document.getElementById('keep-working').addEventListener('click', async () => {
    const result = await life.keepWorking();
    status.textContent = result.ok ? 'Session activity renewed.' : 'Session could not be renewed. Your displayed input was kept.'; render();
  });
  document.getElementById('inspect-session').addEventListener('click', async () => {
    const result = await life.inspectSession();
    const inspected=life.state();
    status.textContent = result.ok ? `Server reports revision ${result.serverRevision}. Your displayed draft and pending input were not changed. A check does not prove the outcome of an earlier request. ${recoveryBlocked(inspected) ? 'An earlier request may still arrive; inspecting cannot settle its outcome. Recovery is blocked and your displayed input is kept.' : inspected.releaseReviewCandidateText ? 'Review local and current server state before choosing it.' : inspected.largeReviewAvailable ? 'Prepare and review every page of the complete session state before choosing it.' : inspected.reviewAvailable ? 'Review both documents and pending context before choosing the server version.' : typeof inspected.pending?.['repair.value']==='string' && life.hasCredentialInRenderPayload(inspected.pending['repair.value']) ? (repairPanel.hidden ? (canDiscardAllPending(inspected) ? 'A complete review is unavailable while your repair draft contains current session credentials; choose Clear repair draft or discard unsubmitted input first.' : 'A complete review is unavailable while your repair draft contains current session credentials; choose Clear repair draft.') : repairDraftWithheld ? (canDiscardAllPending(inspected) ? 'A complete review is unavailable while your repair draft contains current session credentials; enter replacement text, cancel and choose Clear repair draft, or discard unsubmitted input first.' : 'A complete review is unavailable while your repair draft contains current session credentials; enter replacement text or cancel and choose Clear repair draft first.') : (canDiscardAllPending(inspected) ? 'A complete review is unavailable while your repair draft contains current session credentials; clear the repair input or discard unsubmitted input first.' : 'A complete review is unavailable while your repair draft contains current session credentials; clear the repair input first.')) : 'A complete review is unavailable for this state.'}` : result.alreadyGone ? 'The server reports this session unavailable. Your displayed draft and input were kept; you can explicitly discard them.' : 'Server session could not be checked. Your displayed draft and pending input were kept.';
    if (repairInspectMessageSet.has(repairMessage.textContent) || (!repairPanel.hidden && inspected.sessionMissing)) {
      repairMessage.textContent = inspected.sessionMissing ? repairInspectMessages.missing : result.ok ? repairInspectMessages.ok : repairInspectMessages.failed;
    }
    render();
  });
  document.getElementById('fence-recovery').addEventListener('click',async()=>{
    const result=await life.fenceRecovery();status.textContent=result.ok ? 'Earlier session requests are fenced. Check the session and review its current state before continuing.' : result.status===409 ? 'Earlier session work is still running or the session changed. Check the session and try again.' : 'The request could not be confirmed. Your draft and input were kept; retry the same recovery step.';render();
  });
  document.getElementById('adopt-reviewed').addEventListener('click', () => {
    const adopted = life.adoptReviewed();
    if (adopted) clearSavedCopyCheck();
    status.textContent = adopted ? 'Reviewed server version selected. Your pending context remains; apply it explicitly.' : 'The review is no longer current. Check the server session again.'; render();
  });
  document.getElementById('adopt-release-state').addEventListener('click', () => {
    if (!window.confirm('Use the reviewed server document and session state? Your unsubmitted input will be kept. Any operation with an uncertain outcome will not be retried; review its result before continuing.')) return;
    const adopted = life.adoptReleaseReview();
    if (adopted) clearSavedCopyCheck();
    status.textContent = adopted ? `Reviewed server state selected; unsubmitted input was kept.${life.state().unlocatedSessionPossible ? ' An earlier request may also have created another session that could not be located.' : ''}` : 'This review is no longer current. Check the server session again.'; render();
  });
  document.getElementById('prepare-large-review').addEventListener('click', () => {
    const item=life.largeReviewPayload();if(!item || largeReviewJob)return;
    try {const worker=new Worker('/review-worker.js');const deadline=performance.now()+10000;const timer=window.setTimeout(()=>{worker.terminate();if(largeReviewJob?.worker===worker)largeReviewJob=null;status.textContent='Review preparation timed out; no state was adopted.';render();},10000);largeReviewJob={worker,timer};largeReviewTicket=item.ticket;largeReviewIndex=0;
      worker.onerror=()=>{window.clearTimeout(timer);worker.terminate();if(largeReviewJob?.worker===worker)largeReviewJob=null;status.textContent='Review preparation failed; no state was adopted.';render();};
      worker.onmessage=event=>{window.clearTimeout(timer);worker.terminate();if(largeReviewJob?.worker===worker)largeReviewJob=null;const result=event.data;if(performance.now()>deadline || result?.ticket!==item.ticket || result.error || !life.startLargeReview(item.ticket,result.text))status.textContent='The complete review is unavailable or no longer current.';else status.textContent='Open every page, then explicitly choose whether to use the reviewed state.';render();};
      worker.postMessage(item);render();
    } catch {if(largeReviewJob){window.clearTimeout(largeReviewJob.timer);largeReviewJob.worker.terminate();largeReviewJob=null;}status.textContent='Review preparation failed; no state was adopted.';render();}
  });
  document.getElementById('next-large-review').addEventListener('click',()=>{const next=largeReviewIndex+1;if(life.visitLargeReviewPage(largeReviewTicket,next))largeReviewIndex=next;renderLargePage();});
  document.getElementById('previous-large-review').addEventListener('click',()=>{if(largeReviewIndex>0)largeReviewIndex--;renderLargePage();});
  document.getElementById('cancel-large-review').addEventListener('click',()=>{if(largeReviewJob){window.clearTimeout(largeReviewJob.timer);largeReviewJob.worker.terminate();largeReviewJob=null;}life.cancelLargeReview(largeReviewTicket ?? life.largeReviewPayload()?.ticket);largeReviewTicket=null;largeReviewIndex=0;status.textContent='Review canceled; no server state was changed.';render();});
  document.getElementById('adopt-large-review').addEventListener('click',async()=>{if(!window.confirm('I reviewed all pages, including both documents, pending input and server state. Use this reviewed state?'))return;const result=await life.adoptLargeReview();if(result.ok)clearSavedCopyCheck();status.textContent=result.ok ? 'Reviewed server state selected; unsubmitted input was kept.' : result.changed ? 'The server state changed during review. Nothing was adopted; check the session again.' : 'The review could not be confirmed. No state was adopted.';largeReviewTicket=null;largeReviewIndex=0;render();});
  document.getElementById('discard-pending').addEventListener('click', () => {
    if (controlLockDepth > 0 || life.state().busy) return;
    const hasPendingRow = Boolean(authoring.pendingRowEdit?.());
    if ((!Object.keys(life.state().pending).length && !hasPendingRow) || !window.confirm('Discard all unsubmitted text and selections in this session?')) return;
    const activeSession = life.state().session?.sessionId ?? repairSession;
    const discarded = Object.keys(life.state().pending).length ? life.discardPending() : true;
    if (discarded) {
      if (hasPendingRow) authoring.cancelRowEdit?.();
      resetRepairPanel(true, activeSession);
      clearResponseFiles();
    }
    status.textContent=discarded ? 'Unsubmitted input discarded. Server state was not changed.' : 'Input was kept. Check the server session and review every page first.';render();
  });
  document.getElementById('discard-session').addEventListener('click', async () => {
    if (controlLockDepth > 0 || life.state().busy) return;
    if (!window.confirm('Release this server session and discard its displayed draft and all unsubmitted input? Copy anything you need first.')) return;
    if (controlLockDepth > 0 || life.state().busy) return;
    const previousSession = life.state().session?.sessionId ?? repairSession;
    const unlock = lockControls();
    let result; try {result = await life.discardSession();} finally {unlock();}
    if (result.ok) resetRepairPanel(true, previousSession);
    status.textContent = result.ok ? result.alreadyGone ? 'The server session was already unavailable; the displayed session was discarded.' : 'Session released and discarded.' : result.unsettled ? 'An earlier request may still arrive. The session and input were kept; recovery is blocked until that outcome can be safely settled.' : result.needsFullReview ? 'The draft and input were kept. Check the server session and review every page first.' : result.refused ? 'Release was refused because the session changed or has state to review. The draft and input were kept; check the server session.' : 'Session release could not be confirmed. The displayed draft and input were kept.'; render();
  });
  document.getElementById('clear-release-evidence').addEventListener('click', async () => {
    if (!window.confirm('Clear the mapping and contract evidence shown in the release review? This can change readiness.')) return;
    const result=await life.clearEvidence(); status.textContent=result.ok ? 'Reviewed evidence cleared. You may now release the session if no other state blocks it.' : 'Evidence was not confirmed cleared. Review the current session before trying again.'; render();
  });
  for (const [button,kind,label] of [['cancel-reviewed-save','pendingSave','save'],['cancel-reviewed-import','pendingImport','import']]) document.getElementById(button).addEventListener('click',async () => {
    if (!window.confirm(`Cancel the pending ${label} shown in the release review?`)) return;
    const result=await life.cancelReviewedBlocker(kind); status.textContent=result.ok ? `Reviewed pending ${label} canceled.` : `The pending ${label} was not confirmed canceled. Review the current session before trying again.`; render();
  });
  document.getElementById('test-mapping').addEventListener('click', () => runMappingChecks([document.getElementById('mapping-select').value]));
  async function runMappingChecks(mappingIds) {
    const state = life.state();
    const review = state.releaseReview;
    const output = document.getElementById('mapping-result');
    const session = state.session?.sessionId;
    if (!session || state.busy || !mappingIds.length || mappingIds.some(id => !id)) return;
    mappingSession = session;
    if (Object.keys(state.pending ?? {}).length || authoring.pendingRowEdit?.()) {
      output.textContent = authoring.pendingRowEdit?.()
        ? 'Apply or cancel the pending inline row edit before running checks.'
        : 'Apply pending edits before running checks.';
      return;
    }
    const overwriting = !!review?.contractValidation || mappingIds.some(id => Object.hasOwn(review?.technicalChecks ?? {}, id));
    const guard = state.releaseGuard && JSON.stringify([session, state.releaseGuard, mappingIds]);
    if (overwriting && (!guard || guard !== evidenceReviewGuard)) {
      evidenceReviewGuard = guard;
      document.getElementById('release-review-section').open = true;
      status.textContent = 'Review the existing mapping and contract evidence below, then run checks again to confirm replacement.';
      output.textContent = status.textContent;
      return;
    }
    evidenceReviewGuard = null;
    if (overwriting && !window.confirm('Replace the reviewed mapping and contract evidence with the new check results?')) {
      output.textContent = 'Existing evidence kept.';
      return;
    }
    output.textContent = 'Checking ' + mappingIds.length + (mappingIds.length === 1 ? ' mapping' : ' mappings') + ' and the contract…';
    const result = await life.testMappings(mappingIds, { confirmEvidenceOverwrite: overwriting });
    if (session !== life.state().session?.sessionId) return;
    document.getElementById('mapping-result').textContent = result.ok ? 'Mapping and contract checks completed; review readiness below.' : result.needsFullReview ? 'Check the server session and review every page first.' : result.needsEdits ? 'Apply pending edits before running checks.' : result.needsEvidenceReview ? 'Review the evidence and run checks again to confirm replacement.' : life.state().mutationUncertain ? 'Check outcome is uncertain; the displayed draft was kept.' : life.state().conflict ? 'The server changed; check the session before deciding what to discard.' : result.tooLarge ? 'Contract validation unavailable: too large for the 1 MiB compute input limit. No new validation evidence was recorded; review current readiness.' : 'Checks could not be completed.';
    if (result.ok || life.state().conflict || life.state().mutationUncertain) render();
  }
  const packageBaselineSelect = document.getElementById('package-baseline');
  const packageAudienceSelect = document.getElementById('package-audience');
  packageBaselineSelect?.addEventListener('change', () => { packageRequestSeq++; downloadedPackageKey = null; clearPackagePreview(); syncRefreezeNotice(); syncPackageVersion(life.state()); ai?.notifyExternalBaselineChanged?.(); syncNextStep(life.state()); });
  packageAudienceSelect?.addEventListener('change', () => { packageRequestSeq++; downloadedPackageKey = null; clearPackagePreview(); syncPackageVersion(life.state()); syncNextStep(life.state()); });
  generatePackageButton?.addEventListener('click', async () => {
    if (controlLockDepth > 0 || openFileReading) return;
    const seq = ++packageRequestSeq;
    delivery.offerGenerated?.(null);
    const reqSessionId = life.state().session?.sessionId ?? null;
    const baselineId = packageBaselineSelect.value;
    const audience = packageAudienceSelect.value;
    if (!['internal_full', 'external_review'].includes(audience)) {
      clearPackagePreview();
      status.textContent = 'Choose who will receive this package before generating.';
      packageAudienceSelect.focus?.();
      return;
    }
    if (audience === 'external_review' && blockedExternalBaselines(life.state()).has(baselineId)) {
      clearPackagePreview();
      if (packageRefreezeNotice) {
        packageRefreezeNotice.textContent = REFREEZE_REQUIRED_MSG;
        packageRefreezeNotice.hidden = false;
      }
      status.textContent = REFREEZE_REQUIRED_MSG;
      return;
    }
    if (!syncPackageVersion(life.state())) return;
    const reviewedVersion = packageVersion;
    const result = await life.generatePackage(baselineId, audience);
    if (seq !== packageRequestSeq || (life.state().session?.sessionId ?? null) !== reqSessionId || packageBaselineSelect.value !== baselineId || packageAudienceSelect.value !== audience) return;
    if (!result.ok) { clearPackagePreview(); document.getElementById('reader-status').textContent = status.textContent = result.error === 'external_refreeze_required' ? REFREEZE_REQUIRED_MSG : (aiRemediation?.(result.error) ?? (result.status === 413 ? 'Package exceeds a safety limit: the document must fit the 1 MiB package input limit and the response must fit 5 MiB. Use a smaller document.' : 'Package could not be generated.')); return; }
    if (!syncPackageVersion(life.state()) || reviewedVersion !== packageVersion) return;
    if (!manifestsMatch(result.manifest, result.artifacts?.['package-manifest.json'], audience)) {
      clearPackagePreview();
      document.getElementById('reader-status').textContent = status.textContent = 'Package response audience did not match the selected recipient.';
      return;
    }
    // Verify all four fingerprints against the exact strings we will display and
    // download. A session, version or audience may change while digesting.
    const files = Object.freeze({ ...result.artifacts });
    let verified = false;
    try { verified = await reader.matches(files, result.manifest, window.crypto?.subtle); } catch { /* Stay closed. */ }
    if (seq !== packageRequestSeq || (life.state().session?.sessionId ?? null) !== reqSessionId ||
      packageBaselineSelect.value !== baselineId || packageAudienceSelect.value !== audience ||
      !syncPackageVersion(life.state()) || reviewedVersion !== packageVersion) return;
    if (!verified) {
      clearPackagePreview();
      status.textContent = document.getElementById('reader-status').textContent =
        'Package files did not match the manifest or could not be verified. Generate the package again.';
      return;
    }
    generatedZip = null;
    generatedVersion = reviewedVersion;
    const selectedArtifact = artifactSelect.value;
    artifacts = files; packageManifest = result.manifest; packageSession = reqSessionId; packageGeneration = life.state().snapshot?.generation ?? null; packageSnapshotDigest = life.state().snapshot?.digest ?? null; artifactSelect.replaceChildren();
    reader.documents.forEach(([name, , title], i) => {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = (i === 0 ? 'Open first · ' : (i + 1) + ' · ') + title + ' (' + name + ')';
      artifactSelect.append(option);
    });
    if (Object.hasOwn(artifacts, selectedArtifact)) artifactSelect.value = selectedArtifact;
    artifactSelect.disabled = false; document.getElementById('download-artifact').disabled = false; showArtifact();
    const audienceLabel = audience === 'external_review' ? 'External review · Check before sharing' : 'Internal · For Squire only · Do not send';
    const baselines = life.state().document?.history?.baselines ?? [];
    const baselineIndex = packageManifest?.baselineRef ? baselines.findIndex(b => b.id === packageManifest.baselineRef || b.externalRef === packageManifest.baselineRef) : -1;
    const baselineLabel = baselineIndex >= 0 ? `Baseline ${baselineIndex + 1}` : (packageManifest?.baselineRef ?? '');
    const isCurrentBaseline = baselineIndex >= 0 && baselineIndex === baselines.length - 1 && !reviewedVersion.changed.length;
    if (packageAudienceBanner) packageAudienceBanner.textContent = baselineLabel ? `Generated for: ${audienceLabel} (${baselineLabel})` : `Generated for: ${audienceLabel}`;
    const exportCard = document.getElementById('export-check-card');
    const checkCard = reader.buildExportCheckCard?.(artifacts, packageManifest, { baselineLabel, isCurrent: isCurrentBaseline });
    if (exportCard && checkCard) {
      if (exportCard.dataset) {
        exportCard.dataset.audience = checkCard.audience;
        if (checkCard.unexpectedPrivateContent) exportCard.dataset.alert = 'true';
        else delete exportCard.dataset.alert;
      }
      const sum = document.getElementById('export-check-summary');
      const det = document.getElementById('export-check-detail');
      if (sum) sum.textContent = checkCard.summary;
      if (det) det.textContent = checkCard.detail;
      exportCard.hidden = false;
    }
    const zipName = packageManifest ? window.WorkbenchView?.packageZipName?.(packageManifest.audience, packageManifest.baselineRef) : null;
    if (downloadPackageZip) downloadPackageZip.disabled = !(window.WorkbenchView?.buildStoredZip && zipName);
    const copyPkgBtn = document.getElementById('copy-package-summary');
    if (copyPkgBtn) copyPkgBtn.disabled = !artifacts || !packageManifest;
    const recipientBtn = document.getElementById('open-recipient-view');
    if (recipientBtn) {
      const canRehearse = audience === 'external_review' && typeof reader?.buildRecipientTour === 'function';
      recipientBtn.hidden = !canRehearse;
      recipientBtn.disabled = !canRehearse;
    }
    const canIssue = () => {
      const state = life.state();
      return audience === 'external_review' && packageAudienceSelect.value === audience &&
        seq === packageRequestSeq && reqSessionId === state.session?.sessionId &&
        state.snapshot?.generation === packageGeneration && state.snapshot?.digest === packageSnapshotDigest &&
        !Object.keys(state.pending ?? {}).length && !authoring.pendingRowEdit?.() && !state.conflict && !state.repairing &&
        !state.mutationUncertain && !state.saveUncertain && !state.releaseUncertain && !state.creationUncertain &&
        packageBaselineSelect.value === baselineId && state.document?.history?.baselines?.at(-1)?.id === baselineId &&
        reviewedVersion === generatedVersion && generatedVersion === packageVersion && !reviewedVersion.changed.length &&
        !blockedExternalBaselines(state).has(baselineId);
    };
    if (zipName && window.WorkbenchView?.buildStoredZip && canIssue()) {
      delivery.offerGenerated?.({ name: zipName, read: () => canIssue() ? zipForPreview(zipName) : null });
    }
    syncRefreezeNotice(life.state());
    syncPackageVersion(life.state());
    downloadedPackageKey = null;
    syncNextStep(life.state());
    document.getElementById('reader-status').classList.add('bp-confirmed');
    document.getElementById('reader-status').textContent = status.textContent =
      audience === 'internal_full'
        ? 'Internal package generated. For Squire only. Do not send to a client.'
        : 'Package generated. Review all five files before sharing.';
  });
  function showArtifact() {
    const name = artifactSelect.value;
    if (!artifacts || !Object.hasOwn(artifacts, name)) return;
    document.getElementById('package-preview').textContent = artifacts[name];
    reader.render(document, name, artifacts[name], packageManifest.audience);
  }
  artifactSelect.addEventListener('change', showArtifact);
  function adjacentFile(delta) {
    if (!artifacts) return;
    const target = reader.documents[artifactSelect.selectedIndex + delta];
    if (!target) return;
    artifactSelect.value = target[0];
    showArtifact();
    document.getElementById('reader-title').focus();
  }
  document.getElementById('reader-previous').addEventListener('click', () => adjacentFile(-1));
  document.getElementById('reader-next').addEventListener('click', () => adjacentFile(1));
  document.getElementById('copy-package-summary')?.addEventListener('click', () => {
    if (!artifacts || !packageManifest || !syncPackageVersion(life.state()) || generatedVersion !== packageVersion) return;
    const baselines = life.state().document?.history?.baselines ?? [];
    const baselineIdx = baselines.findIndex(b => b.id === packageManifest.baselineRef || b.externalRef === packageManifest.baselineRef);
    const baselineLabel = baselineIdx >= 0 ? `Baseline ${baselineIdx + 1}` : packageManifest.baselineRef;
    const isCurrent = baselineIdx >= 0 && baselineIdx === baselines.length - 1 && !(generatedVersion?.changed?.length);
    const plain = reader.buildPackagePlainTextSummary?.(artifacts, packageManifest, { baselineLabel, isCurrent }) ?? '';
    if (!plain) return;
    if (life.hasCredentialInRenderPayload?.(plain)) {
      status.textContent = document.getElementById('reader-status').textContent = 'The summary seems to hold a password or key and was not copied.';
      return;
    }
    const writer = navigator?.clipboard?.writeText;
    if (typeof writer !== 'function') {
      status.textContent = document.getElementById('reader-status').textContent = 'Clipboard copy is not available in this browser.';
      return;
    }
    void writer.call(navigator.clipboard, plain).then(
      () => {
        status.textContent = document.getElementById('reader-status').textContent =
          packageManifest.audience === 'internal_full'
            ? 'Plain-text Internal package summary copied to clipboard. For Squire only — do not send to a client.'
            : 'Plain-text External package summary copied to clipboard.';
      },
      () => {
        status.textContent = document.getElementById('reader-status').textContent = 'Could not copy the package summary to the clipboard.';
      },
    );
  });
  function mountRecipientRehearsal() {
    const openBtn = document.getElementById('open-recipient-view');
    const closeBtn = document.getElementById('close-recipient-view');
    const dialog = document.getElementById('recipient-rehearsal-dialog');
    const versionSummary = document.getElementById('recipient-version-summary');
    const briefingList = document.getElementById('recipient-briefing-list');
    const stopsNav = document.getElementById('recipient-stops');
    const stopHeading = document.getElementById('recipient-stop-heading');
    const stopPrompt = document.getElementById('recipient-stop-prompt');
    const stopPassages = document.getElementById('recipient-stop-passages');
    const passageBanner = document.getElementById('recipient-passage-banner');
    const passageDoc = document.getElementById('recipient-passage-doc');
    if (!openBtn || !dialog || !stopsNav || !passageDoc) return;
    let activeTour = null;

    function openPassage(fileName, headingText) {
      if (!activeTour || !artifacts || !Object.hasOwn(artifacts, fileName) || packageManifest?.audience !== 'external_review') return;
      if (passageBanner) {
        passageBanner.textContent = `Verified External file: ${fileName} · Frozen version: ${activeTour.baselineLabel} (${activeTour.baselineRef})`;
      }
      const target = reader.renderRecipientPassage?.(document, passageDoc, fileName, artifacts[fileName], headingText);
      if (target) {
        const header = document.getElementById('recipient-version-bar');
        const headerHeight = header?.getBoundingClientRect?.().height ?? 96;
        if (target.style) target.style.scrollMarginTop = `${Math.ceil(headerHeight) + 18}px`;
        target.scrollIntoView?.({ block: 'start' });
        target.focus?.({ preventScroll: true });
      } else if (passageBanner) {
        passageBanner.textContent = `Target passage "${headingText}" unavailable in ${fileName} · Frozen version: ${activeTour.baselineLabel} (${activeTour.baselineRef})`;
      }
    }

    function showStop(stopId, openFirstPassage = true) {
      if (!activeTour) return;
      const stop = activeTour.stops.find(s => s.id === stopId) ?? activeTour.stops[0];
      if (!stop) return;
      for (const btn of stopsNav.querySelectorAll?.('button[data-stop-id]') ?? []) {
        btn.setAttribute('aria-current', btn.dataset.stopId === stop.id ? 'step' : 'false');
      }
      if (stopHeading) stopHeading.textContent = stop.label;
      if (stopPrompt) stopPrompt.textContent = stop.prompt;
      stopPassages.replaceChildren(...stop.passages.map(item => {
        const card = document.createElement('div');
        card.className = 'bp-recipient-passage-card';
        const title = document.createElement('strong');
        title.textContent = `${item.heading} (${item.file})`;
        const preview = document.createElement('p');
        preview.textContent = item.preview;
        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.dataset.passageFile = item.file;
        linkBtn.dataset.passageHeading = item.heading;
        linkBtn.textContent = `Open exact passage · ${item.heading}`;
        linkBtn.addEventListener('click', () => openPassage(item.file, item.heading));
        card.append(title, preview, linkBtn);
        return card;
      }));
      if (openFirstPassage && stop.passages[0]) {
        openPassage(stop.passages[0].file, stop.passages[0].heading);
      }
    }

    let savedScrollY = 0;
    function unlockBackdrop() {
      document.documentElement?.classList?.remove('bp-recipient-open');
      document.body?.classList?.remove('bp-recipient-open');
      if (typeof window.scrollTo === 'function') window.scrollTo({ top: savedScrollY, behavior: 'instant' });
    }
    dialog.addEventListener('close', unlockBackdrop);

    function closeView() {
      activeTour = null;
      if (dialog.open) dialog.close?.();
      unlockBackdrop();
      openBtn.focus?.();
    }

    openBtn.addEventListener('click', () => {
      if (!artifacts || !packageManifest || packageManifest.audience !== 'external_review' || !syncPackageVersion(life.state()) || generatedVersion !== packageVersion) return;
      const baselines = life.state().document?.history?.baselines ?? [];
      const baselineIdx = baselines.findIndex(b => b.id === packageManifest.baselineRef || b.externalRef === packageManifest.baselineRef);
      const baselineLabel = baselineIdx >= 0 ? `Baseline ${baselineIdx + 1}` : packageManifest.baselineRef;
      const isCurrent = baselineIdx >= 0 && baselineIdx === baselines.length - 1 && !(generatedVersion?.changed?.length);
      const tour = reader.buildRecipientTour?.(artifacts, packageManifest, baselineLabel);
      if (!tour) return;
      const checkCard = reader.buildExportCheckCard?.(artifacts, packageManifest, { baselineLabel, isCurrent });
      activeTour = tour;
      if (versionSummary) {
        const statusTag = checkCard ? (checkCard.isCurrent ? 'current' : 'earlier version') : '';
        const refDetail = statusTag ? `${statusTag}, ${tour.baselineRef}` : tour.baselineRef;
        const notesPart = checkCard
          ? ` · ${checkCard.internalNotesCount} ${checkCard.internalNotesCount === 1 ? 'internal note' : 'internal notes'} · ${checkCard.privateQuotesCount} ${checkCard.privateQuotesCount === 1 ? 'private quote' : 'private quotes'}`
          : '';
        versionSummary.textContent = `Frozen version: ${tour.baselineLabel} (${refDetail})${tour.generatedAt ? ` · Generated ${tour.generatedAt}` : ''}${notesPart}`;
      }
      if (briefingList) {
        briefingList.replaceChildren(...tour.briefing.map(line => {
          const li = document.createElement('li');
          li.textContent = line;
          return li;
        }));
      }
      stopsNav.replaceChildren(...tour.stops.map(stop => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.stopId = stop.id;
        btn.textContent = stop.label;
        btn.addEventListener('click', () => showStop(stop.id, true));
        return btn;
      }));
      showStop(tour.stops[0]?.id, true);
      savedScrollY = window.scrollY || 0;
      document.documentElement?.classList?.add('bp-recipient-open');
      document.body?.classList?.add('bp-recipient-open');
      dialog.showModal?.();
      closeBtn?.focus?.();
    });
    closeBtn?.addEventListener('click', closeView);
    dialog.addEventListener?.('cancel', event => { event.preventDefault(); closeView(); });
  }
  mountRecipientRehearsal();
  document.getElementById('download-artifact').addEventListener('click', () => {
    if (!artifacts || !Object.hasOwn(artifacts,artifactSelect.value) || !syncPackageVersion(life.state()) || generatedVersion !== packageVersion) return;
    const url = URL.createObjectURL(new Blob([artifacts[artifactSelect.value]],{type:'application/octet-stream'})); const link = document.createElement('a'); link.href = url; link.download = artifactSelect.value; link.click(); window.setTimeout(() => URL.revokeObjectURL(url),60000);
  });
  downloadPackageZip?.addEventListener('click', () => {
    const zipName = packageManifest ? window.WorkbenchView?.packageZipName?.(packageManifest.audience, packageManifest.baselineRef) : null;
    if (!artifacts || !zipName || !window.WorkbenchView?.buildStoredZip || !syncPackageVersion(life.state()) || generatedVersion !== packageVersion) return;
    const url = URL.createObjectURL(zipForPreview(zipName));
    const link = document.createElement('a');
    link.href = url;
    link.download = zipName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    downloadedPackageKey = packageVersion?.key ?? null;
    const readerStatusEl = document.getElementById('reader-status');
    const requestedMsg = packageManifest?.audience === 'internal_full'
      ? 'Internal package ZIP download requested. For Squire only. Do not send to a client. Confirm you stored the file.'
      : 'External package ZIP download requested. Confirm you stored the exact file and review it before sharing.';
    if (readerStatusEl) readerStatusEl.textContent = requestedMsg;
    status.textContent = requestedMsg;
    syncNextStep(life.state());
  });
  document.getElementById('save-dates-separately')?.addEventListener('click', () => reveal(document.getElementById('agenda-dates')));
  function saveEligibilityMessage(eligibility) {
    if (eligibility.reason === 'pending_edits') return 'Apply or discard pending edits before saving.';
    if (eligibility.reason === 'save_pending' || eligibility.reason === 'busy') return 'Finish or cancel the current operation before saving.';
    if (eligibility.reason === 'conflict') return 'Resolve the session conflict before saving.';
    if (eligibility.reason === 'repairing') return 'Finish or cancel the repair before saving.';
    if (eligibility.reason === 'uncertain') return 'Resolve the uncertain operation before saving.';
    return 'This session is not ready to save right now.';
  }
  function saveBlock(state, { ignoreWritingFolder = false } = {}) {
    if (!ignoreWritingFolder && writingFolder) return 'Finish or cancel the current operation before saving.';
    if (typeof life.saveEligibility === 'function') {
      const eligibility = life.saveEligibility(false);
      if (!eligibility.ok) return saveEligibilityMessage(eligibility);
    } else {
      if (state.pendingSave || state.busy) return 'Finish or cancel the current operation before saving.';
      if (state.conflict) return 'Resolve the session conflict before saving.';
      if (state.repairing) return 'Finish or cancel the repair before saving.';
      if (state.releaseUncertain || state.mutationUncertain || state.saveUncertain || state.creationUncertain) return 'Resolve the uncertain operation before saving.';
      if (Object.keys(state.pending ?? {}).length) return 'Apply or discard pending edits before saving.';
    }
    if (agenda.dateSelection().stale && document.getElementById('include-dates').checked) {
      return 'Refresh open decisions to check the tracking dates before saving.';
    }
    return '';
  }
  function syncSaveButtons(state = life.state()) {
    const blocked = !!saveBlock(state);
    downloadButton.disabled = blocked;
    if (folderButton) folderButton.disabled = blocked;
  }
  downloadButton.addEventListener('click', () => {
    const problem = saveBlock(life.state());
    if (problem) return showSaveProblem(problem);
    void prepareDownload();
  });
  async function saveToFolder() {
    const before = life.state();
    const problem = saveBlock(before);
    if (problem) return showSaveProblem(problem);
    if (authoring.pendingRowEdit?.()) return showSaveProblem('Apply or cancel your inline row edit before saving to a folder.');
    writingFolder = true;
    const selection = JSON.stringify(agenda.dateSelection());
    try {
      render();
      const directory = await window.showDirectoryPicker({mode:'readwrite'});
      const current = life.state();
      if (current.sessionEpoch !== before.sessionEpoch || current.snapshot?.digest !== before.snapshot?.digest ||
          current.pendingVersion !== before.pendingVersion || selection !== JSON.stringify(agenda.dateSelection())) {
        showSaveProblem('The revision or date selection changed. Review it and try again.');
        return;
      }
      const afterProblem = saveBlock(current, { ignoreWritingFolder: true });
      if (afterProblem) {
        showSaveProblem(afterProblem);
        return;
      }
      if (authoring.pendingRowEdit?.()) {
        showSaveProblem('Apply or cancel your inline row edit before saving to a folder.');
        return;
      }
      await prepareDownload(directory);
    } catch (error) {
      showSaveProblem(error?.name === 'AbortError' ? 'Folder selection cancelled.' : 'Folder access failed. Try Prepare download instead.');
    } finally {
      writingFolder = false;
      render();
    }
  }

  async function writeRevision(directory, bytes) {
    const name = 'blueprint-' + window.crypto.randomUUID() + '.private.json';
    try {
      await directory.getFileHandle(name);
      throw Error('Already exists');
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
    const handle = await directory.getFileHandle(name, {create:true});
    if ((await handle.getFile()).size !== 0) throw Error('Already exists');
    const stream = await handle.createWritable({mode:'exclusive'});
    try {
      await stream.write(bytes);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    return name;
  }

  async function prepareDownload(directory) {
    if (authoring.pendingRowEdit?.()) {
      showSaveProblem('Apply or cancel your inline row edit before preparing a download.');
      return;
    }
    const { selected, included, omitted, stale } = agenda.dateSelection();
    if (stale && document.getElementById('include-dates').checked) {
      showSaveProblem('Refresh open decisions to check the tracking dates before saving.');
      return;
    }
    const privateDates = selected.length ? selected : undefined;
    if (!life.state().pendingSave) clearSavedCopyCheck();
    const result = await life.prepareSave(privateDates);
    if (!result.ok) {
      if (result.invalidDates || result.ineligibleDate) agenda.invalidateDates();
      render();
      showSaveProblem(life.state().saveUncertain ? 'Download preparation may have reached the server, but its receipt was not received. Copy your draft and explicitly discard the session to recover.'
        : result.savePending ? 'Cancel the pending save before preparing another download.'
          : result.ineligibleDate ? (result.message || 'Tracking dates can only be saved for open decisions that remain when the file is reopened. Refresh open decisions and try again.')
          : result.invalidDates ? 'Refresh the list of open decisions and review the dates. You can also download the engagement and dates separately.'
          : result.tooLarge && privateDates ? 'The combined file exceeds 5 MiB. Download dates separately, then clear Include tracking dates and try again.'
          : result.tooLarge ? 'The formatted save exceeds 5 MiB. Your draft was kept. If you have a source file, retain it. Use a smaller file prepared outside this workbench.'
            : 'Download could not be prepared. Your input was kept.');
      return;
    }
    agenda.rememberDates?.(result.file.saveId, privateDates);
    const savedSnapState = life.state();
    const activeSessionId = savedSnapState.session?.sessionId ?? null;
    const savedSnapshotGen = savedSnapState.snapshot?.generation ?? null;
    const savedSnapshotDigest = savedSnapState.snapshot?.digest ?? null;
    const encodedDownload = new TextEncoder().encode(result.file.bytes);
    const seq = ++verifyCopySeq;
    const downloadSha256 = await sha256BytesHex(encodedDownload);
    const postHashState = life.state();
    const sameDraftAfterHash = Boolean(
      activeSessionId &&
      postHashState.session?.sessionId === activeSessionId &&
      postHashState.snapshot?.generation === savedSnapshotGen &&
      postHashState.snapshot?.digest === savedSnapshotDigest
    );
    if (seq === verifyCopySeq && sameDraftAfterHash && downloadSha256) {
      savedCopyHash = {
        sessionId: activeSessionId,
        revision: result.file.revision,
        saveId: result.file.saveId,
        snapshotGeneration: savedSnapshotGen,
        snapshotDigest: savedSnapshotDigest,
        sha256Hex: downloadSha256,
        byteLength: encodedDownload.byteLength,
        hasDates: Boolean(privateDates?.length),
      };
      if (verifyCopyFile) verifyCopyFile.value = '';
      clearVerifyCopyResult('');
      syncSavedCopyBox(postHashState);
    }
    if (directory) {
      failedWrite = result.file.saveId;
      try {
        const name = await writeRevision(directory, result.file.bytes);
        writtenCopy = result.file.saveId;
        failedWrite = undefined;
        if (life.state().localSaveReceipt?.saveId === writtenCopy) {
          status.textContent = saveMessage.textContent = 'Saved a new private copy as ' + name + '. ' +
            included + (included === 1 ? ' date' : ' dates') + ' included · ' + omitted + ' omitted. Check the file before confirming.';
        }
      } catch {
        showSaveProblem('Could not save a new file. Nothing was confirmed. Cancel the pending save and try another folder.');
      }
      return;
    }
    saveMessage.textContent = 'Download requested. ' + included + (included === 1 ? ' date' : ' dates') + ' included · ' + omitted + ' omitted.';
    const url = URL.createObjectURL(new Blob([result.file.bytes],{type:'application/json;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url; link.download = result.file.name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = privateDates ? 'Download requested with private tracking dates. Store this exact file before confirming.'
      : 'Download requested. Confirm only after you store the exact file.';
    render();
  }
  confirmSave.addEventListener('click', async () => {
    if (authoring.pendingRowEdit?.()) {
      showSaveProblem('Apply or cancel your inline row edit before confirming storage.');
      return;
    }
    const receipt = life.state().localSaveReceipt;
    confirmingSaveId = receipt?.saveId ?? null;
    let result;
    try {
      result = await life.confirmStored();
      if (!result.ok) { showSaveProblem(life.state().mutationUncertain ? 'Confirmation outcome is uncertain. The displayed draft was kept.' : result.savePending ? 'The pending download is for an older revision. Cancel the pending save, then prepare a new download.' : 'Storage was not confirmed.'); return; }
      const confirmedState = life.state();
      const confirmed = confirmedState.session?.sessionId;
      if (savedCopyHash && receipt?.saveId && savedCopyHash.saveId === receipt.saveId && confirmed === savedCopyHash.sessionId) {
        savedCopyHash = {
          ...savedCopyHash,
          snapshotGeneration: confirmedState.snapshot?.generation ?? savedCopyHash.snapshotGeneration,
          snapshotDigest: confirmedState.snapshot?.digest ?? savedCopyHash.snapshotDigest,
        };
      }
      exampleSessions.delete(confirmed);
      const clock = saveClocks.get(confirmed);
      if (clock) clock.stored = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const dateConfirm = agenda.confirmDates?.(receipt?.saveId);
      const dateDetail = typeof dateConfirm === 'string'
        ? dateConfirm
        : dateConfirm && typeof dateConfirm === 'object'
          ? (dateConfirm.message || '')
          : dateConfirm
            ? ' Some tracking dates were not in this download. Save those dates separately or prepare another download.'
            : '';
      saveMessage.textContent = 'Storage confirmed for this revision.' + dateDetail;
      status.textContent = saveMessage.textContent;
    } finally {
      confirmingSaveId = null;
      render();
    }
  });
  verifyCopyButton?.addEventListener('click', async () => {
    const state = life.state();
    if (!state.session || !savedCopyHash || savedCopyHash.sessionId !== state.session.sessionId) {
      clearSavedCopyCheck();
      return;
    }
    const file = verifyCopyFile?.files?.[0];
    if (!file) {
      clearVerifyCopyResult('Choose a saved file to check first.');
      return;
    }
    const expectedSaveId = savedCopyHash.saveId;
    const expectedSessionId = state.session.sessionId;
    const expectedSnapGen = state.snapshot?.generation ?? null;
    const expectedSnapDigest = state.snapshot?.digest ?? null;
    const seq = ++verifyCopySeq;
    const isCurrentCheck = () => {
      const cur = life.state();
      return seq === verifyCopySeq
        && verifyCopyFile?.files?.[0] === file
        && Boolean(savedCopyHash)
        && savedCopyHash.saveId === expectedSaveId
        && cur.session?.sessionId === expectedSessionId
        && cur.snapshot?.generation === expectedSnapGen
        && cur.snapshot?.digest === expectedSnapDigest;
    };
    const showVerdict = (verdictObj, checkedRevision) => {
      if (!verifyCopyResult) return;
      verifyCopyResult.dataset.verdict = verdictObj.verdict;
      verifyCopyResult.dataset.checkedFile = file.name;
      verifyCopyResult.dataset.checkedRevision = String(checkedRevision);
      verifyCopyResult.textContent = verdictObj.message;
    };
    const maxBytes = 5 * 1024 * 1024;
    if (file.size === 0 || file.size > maxBytes) {
      if (!isCurrentCheck()) return;
      const verdict = window.WorkbenchResume.compareSavedCopy(savedCopyHash, { sessionId: state.session.sessionId, revision: state.session.revision }, { bytes: new Uint8Array(file.size > maxBytes ? maxBytes + 1 : 0), sha256Hex: '', maxBytes, fileName: file.name });
      showVerdict(verdict, state.session.revision);
      return;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      if (!isCurrentCheck()) return;
      showVerdict({ verdict: 'unreadable', message: `Unreadable — ${file.name} could not be read. Your open draft was not changed.` }, life.state().session?.revision ?? state.session.revision);
      return;
    }
    if (!isCurrentCheck()) return;
    const hash = await sha256BytesHex(bytes);
    const latest = life.state();
    if (!isCurrentCheck() || !latest.session) return;
    if (!hash) {
      showVerdict({ verdict: 'unreadable', message: `Unreadable — local SHA-256 verification is unavailable in this browser for ${file.name}. Your open draft was not changed.` }, latest.session.revision);
      return;
    }
    const verdict = window.WorkbenchResume.compareSavedCopy(
      savedCopyHash,
      { sessionId: latest.session.sessionId, revision: latest.session.revision, snapshotGeneration: latest.snapshot?.generation, snapshotDigest: latest.snapshot?.digest },
      { bytes, sha256Hex: hash, maxBytes, fileName: file.name }
    );
    showVerdict(verdict, latest.session.revision);
  });
  cancelSave.addEventListener('click', async () => {
    const cancelledSaveId = life.state().localSaveReceipt?.saveId ?? null;
    const result = await life.cancelSave();
    if (result.ok && cancelledSaveId && savedCopyHash?.saveId === cancelledSaveId) clearSavedCopyCheck();
    saveMessage.textContent = result.ok ? 'Pending save cancelled. Nothing was confirmed.' : 'Cancellation could not be confirmed. Check the session.';
    status.textContent = result.ok ? 'Pending save cancelled; no storage confirmation was made.' : 'Save cancellation could not be confirmed; retry when available.'; render();
  });
  document.getElementById('discard-stale-save-receipt').addEventListener('click', () => {
    if (!window.confirm('Discard the displayed stale local save receipt? This does not delete a downloaded file or cancel a server save.')) return;
    status.textContent=life.discardStaleSaveReceipt() ? 'Stale local save receipt discarded.' : 'The receipt was not discarded. Check the current server session.'; render();
  });
  retryCleanup.addEventListener('click', async () => {
    const complete = await life.retryCleanup();
    status.textContent = complete ? 'Unused sessions released.' : 'Cleanup could not be confirmed; retry when available.'; render();
  });
  switchSession.addEventListener('click', async () => {
    if (!intake.mayLeave()) return;
    if (authoring.pendingRowEdit?.()) {
      status.textContent = 'Apply or cancel the pending inline row edit before switching sessions.';
      return;
    }
    switchSession.disabled = true;
    try {
      if (await life.switchSessionAfter(ai?.cancelForSessionSwitch)) {
        status.textContent = 'Switched sessions; pending edits remain with their original session.';
        render();
      } else {
        status.textContent = 'Finish the current session action before switching.';
      }
    } catch {
      status.textContent = 'Discovery cancellation could not be confirmed. Retry the switch or revoke AI consent for this session.';
    } finally {
      switchSession.disabled = false;
    }
  });
  document.getElementById('analyze-import').addEventListener('click', async () => {
    const file = importFile.files[0];
    if (!file || file.size > 5 * 1024 * 1024) { status.textContent = 'Choose a file no larger than 5 MiB.'; return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (importFile.files[0] !== file) { status.textContent = 'File selection changed; analyze the selected file.'; return; }
      let result = await life.analyzeImport(bytes);
      if (result.needsDiscard && window.confirm('Replace the reviewed staged import analysis with this file? If the new file is rejected, the existing analysis will be kept.')) result = await life.analyzeImport(bytes,{discard:true});
      status.textContent = result.ok ? `Analysis ready for ${file.name}. Choose how to proceed.` : result.needsCurrentReview || result.analysisPending ? 'The staged analysis needs a current full review. Check the server session before replacing or canceling it. Your selected file and draft were kept.' : life.state().mutationUncertain ? 'Analysis outcome is uncertain; no import action can proceed. Your draft was kept.' : life.state().conflict ? 'The server changed; your selected file and draft were kept.' : 'Import was not accepted. Your selected file and draft were kept.'; render();
    } catch { status.textContent = 'The file could not be read. Your draft was kept.'; }
  });
  async function applyImport(mode) {
    if (controlLockDepth > 0 || life.state().busy) return;
    if (mode !== 'cancel' && !intake.mayLeave()) return;
    if (mode === 'replace' && authoring.pendingRowEdit?.()) {
      status.textContent = 'Apply or cancel the pending inline row edit before replacing this draft.';
      return;
    }
    let discard = false;
    const targetSession = life.state().session?.sessionId ?? repairSession;
    if (mode === 'replace') {
      const state = life.state();
      if (state.session.dirty || Object.keys(state.pending).length) {
        if (!window.confirm('Discard current unsaved changes and pending text to replace this draft?')) return;
        discard = true;
      }
    }
    if (controlLockDepth > 0 || life.state().busy) return;
    const unlock = lockControls([importFile, ...importButtons]);
    let result;
    try { result = await life.applyImport(mode,{discard}); } finally { unlock(); }
    if (!result.ok) { status.textContent = result.needsFullReview ? 'Check the server session and review every page before changing this large session.' : result.evidencePresent ? 'Review and explicitly clear the existing evidence before replacing. If it is not shown, check the server session. The staged import was kept.' : life.state().mutationUncertain ? 'The operation outcome is uncertain. The displayed draft was kept, but its server state may have changed.' : life.state().conflict ? 'The server changed; your draft was kept.' : result.savePending ? 'Confirm or cancel the pending save before replacing.' : 'Import action failed. Your draft was kept.'; render(); return; }
    if (mode === 'replace') {
      resetRepairPanel(true, targetSession);
      clearSavedCopyCheck();
    }
    status.textContent = mode === 'cancel' ? 'Analysis cancelled.' : mode === 'replace' ? 'Draft replaced; save the new revision.' : 'Another session opened. Use Switch to view it.'; render();
  }
  document.getElementById('cancel-import').addEventListener('click', () => { if (window.confirm('Cancel the displayed staged import analysis? The current draft and unsubmitted input will be kept.')) void applyImport('cancel'); });
  document.getElementById('discard-stale-import').addEventListener('click', () => {if (!window.confirm('Discard the displayed stale local analysis? This does not cancel a server import.')) return;status.textContent=life.discardStaleImportResult() ? 'Stale local analysis discarded.' : 'The analysis was not discarded. Check the current server session.';render();});
  document.getElementById('replace-import').addEventListener('click', () => { void applyImport('replace'); });
  document.getElementById('new-import').addEventListener('click', () => { void applyImport('new_session'); });
  let authoringState = adapter.snapshot();
  life.onChange?.(() => { const d = life.repairDraftState?.(); if (d && ((!d.hasDraft || !repairPanel.hidden) && (!reopenRepair || reopenRepair.hidden) && (!clearRepairDraft || clearRepairDraft.hidden))) return; syncReopenRepair(); });
  adapter.subscribe(next => {
    if (next.blocked || Object.keys(next.pending ?? {}).length || next.sessionEpoch !== authoringState.sessionEpoch ||
        next.snapshot?.digest !== authoringState.snapshot?.digest || next.snapshot?.generation !== authoringState.snapshot?.generation) {
      delivery.offerGenerated?.(null);
    }
    syncPending(next);
    updateWarning();
    const changed = next.revision !== authoringState.revision || next.dirty !== authoringState.dirty || next.blocked !== authoringState.blocked;
    const changedDesign = ai && (next.design?.catalogGeneration !== authoringState.design?.catalogGeneration
      || next.design?.bindingsGeneration !== authoringState.design?.bindingsGeneration
      || next.design?.bindingsConfirmed !== authoringState.design?.bindingsConfirmed);
    authoringState = next;
    if (changed || changedDesign) render();
  });
  window.addEventListener('beforeunload', event => {
    const state = life.state();
    if (createPending || state.session || state.pendingSave || state.saveUncertain || state.releaseUncertain || state.mutationUncertain || state.conflict || state.repairing || state.creationUncertain || state.unlocatedSessionPossible || state.cleanupPending || state.parkedAvailable || state.importResult || Object.keys(state.pending).length || authoring.pendingRowEdit?.()) { event.preventDefault(); event.returnValue = ''; }
  });
})();
