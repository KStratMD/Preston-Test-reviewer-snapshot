/* global WorkbenchPracticeAdapter, WorkbenchView, PracticeShellState, PracticeCourse, PracticeCoach, document, window, location */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const directFileNotice = $('direct-file-notice');
  if (location.protocol === 'http:') WorkbenchView.mountCompanion?.(document, location.origin, 'open-workbench-help', 'Workbench', action =>
    window.fetch('/api/blueprint/' + action, {
      method:'POST', headers:{'X-Practice-Token':token, 'Content-Type':'application/json'}, body:'{}',
    }));
  if (directFileNotice && (location.protocol === 'http:' || location.protocol === 'https:')) directFileNotice.hidden = true;
  const token = document.querySelector('meta[name="practice-token"]').content;
  const template = $('workbench').cloneNode(true);
  // Keep one live set of controls across lesson changes and workspace collapses.
  const savePane = $('save-private-heading').parentElement;
  const packagePane = $('packages-heading').parentElement;
  let current = null; let localVersion = 0; let localDirty = false; let operation = false; let failed = false; let closed = false;
  let activityKey = ''; let mountedActivities = []; let baselineSession = null; let packageRequestSeq = 0;
  let retentionTimer; let recentFocus;
  const practiceHeader = $('practice-header');
  const retentionStatus = $('session-retention-status');
  const retentionActions = $('retention-actions');
  const keepWorking = $('keep-working');
  const expired = (candidate = current) => candidate?.retention?.phase === 'expired';
  const contextFields = {
    'context.purpose': ['purpose', 'Purpose'],
    'context.currentProcess': ['currentProcess', 'Current process'],
    'context.deliveryProcess': ['deliveryProcess', 'Delivery process'],
    'context.responsibleStaffRole': ['responsibleStaffRole', 'Responsible staff role'],
  };
  const sectionControls = {
    'section-engagement': ['context-form', 'engagement'],
    'section-discovery': ['discovery-heading', 'discovery'],
    'section-scope': ['scope-heading', 'scope'],
    'section-delivery': ['delivery-heading', 'delivery and acceptance'],
    'section-technical': ['technical-heading', 'technical design'],
    'section-readiness': ['readiness-heading', 'readiness and traceability'],
    'section-packages': ['baseline', 'package options'],
  };
  const recordLists = {
    question: 'question-list', response: 'response-list', contradiction: 'contradiction-list', follow_up: 'followup-list',
    evidence: 'evidence-list', decision: 'decision-list', requirement: 'requirements-list',
    outcome: 'scope-detail-list', inclusion: 'scope-detail-list', exclusion: 'scope-detail-list',
    option: 'scope-risk-list', constraint: 'scope-risk-list', dependency: 'scope-risk-list', risk: 'scope-risk-list',
    assumption: 'assumption-list', unknown: 'unknown-list', capability: 'intention-list',
    deliverable: 'deliverables-list', milestone: 'milestone-list', acceptance_criterion: 'criterion-list', change_request: 'change-list',
    system: 'system-list', transport: 'transport-list', object: 'object-list', ownership: 'ownership-list', mapping: 'mapping-design-list',
  };
  const reasonText = {
    'context_complete:empty': 'Complete the required engagement fields.',
    'technical_fields_complete:empty': 'Complete the technical design fields named in the task.',
    'session_restored:evidence_missing': 'Save a practice file, then restore it to demonstrate recovery.',
    'legacy_exports_current:evidence_missing': 'Produce the five legacy exports and inspect each one.',
    empty: 'Fill in the required information described in the task.',
    unexpected_value: 'Review the task and correct the unexpected value or choice.',
    not_resolved: 'Resolve the record using the evidence and record the reason for the decision.',
    decision_invalid: 'Record a current decision with its statement, rationale and responsible role.',
    provenance_missing: 'Add the required attribution or source link so the work can be traced to its evidence.',
    link_missing: 'Add the required link between the active records.',
    no_baseline: 'Freeze a baseline before checking again.',
    baseline_stale: 'Freeze a new baseline to include the latest changes.',
    package_missing: 'Generate the requested package from the current baseline.',
    package_wrong_baseline: 'Generate the package from the current baseline.',
    package_wrong_audience: 'Select the audience specified by the task and generate the package.',
    package_digest_mismatch: 'Generate the package again from the current baseline and requested audience.',
    package_evidence_stale: 'Generate a new package using current technical evidence.',
    private_value_exposed: 'Review the audience and sharing settings before generating a new package.',
    no_match: 'Add or correct the record described in the task.',
    ambiguous: 'Check the matching records and resolve the ambiguity described in the task.',
    obligation_unmet: 'Complete the requirement described in the task for this record.',
    validation_missing: 'Run the contract validation.',
    validation_stale: 'Run contract validation again to include the latest changes.',
    check_missing: 'Run the required checks on the affected design.',
    check_stale: 'Rerun the checks after the latest design changes.',
    check_failed: 'Review and correct the failed checks before trying again.',
    history_missing: 'Record the required change or review step in the engagement history.',
    profile_mismatch: 'Choose the engagement profile specified by the task.',
    reason_missing: 'Record why the item is not applicable.',
    evidence_stale: 'Repeat the activity on the latest version of the engagement.',
  };
  const lookup = (entries, key) => Object.hasOwn(entries, key) ? entries[key] : undefined;
  const notice = value => { $('notice').textContent = value; };
  const headers = id => ({ 'X-Practice-Token': token, ...(id ? { 'X-Practice-Session': id } : {}), 'Content-Type': 'application/json' });
  const clockSampleToleranceMs = 20;
  async function transport(path, init) {
    const sentAt = window.performance.now();
    const sentWall = Date.now();
    const response = await fetch(path, { ...init, cache: 'no-store', credentials: 'omit' });
    let body; try { body = await response.json(); } catch { body = null; }
    const receivedAt = window.performance.now();
    const receivedWall = Date.now();
    const elapsed = receivedAt - sentAt;
    const stamp = body?.session?.serverNow;
    const age = typeof stamp === 'string' ? receivedWall - Date.parse(stamp) : NaN;
    // Use the server sample within this request. If the clocks disagree,
    // the request start bounds the deadline without giving it extra time.
    const wallElapsed = receivedWall - sentWall;
    const sampleFits = age >= 0 && age <= elapsed && Math.abs(wallElapsed - elapsed) <= clockSampleToleranceMs;
    const serverSampleAt = sampleFits ? receivedAt - age : sentAt;
    return { ok: response.ok, status: response.status, body, serverSampleAt };
  }
  const request = (path, body, id, keepalive = false) => transport(path, { method: 'POST', headers: headers(id), body: JSON.stringify(body), keepalive });
  const coach = PracticeCoach.mount((action, body, id) => request('/api/practice/ai/' + action, body, id));
  function startModule(scenario, path, playground = false, mode = 'practice') {
    const c1 = scenario.id === 'order-to-cash-discovery' && scenario.version === 1 && path === 'discovery';
    const body = { scenarioId: scenario.id, path, ...(c1 ? {} : { scenarioVersion: scenario.version, scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2, mode }) };
    void startPractice(() => request(playground ? '/api/practice/playground' : '/api/practice/sessions', body));
  }
  void (async () => {
    try {
      const result = await transport('/api/practice/course', { method: 'GET', headers: headers() });
      if (!result.ok || !result.body?.ok || !result.body.course) throw new Error('course unavailable');
      PracticeCourse.mount({ document, paths: $('course-paths'), modules: $('course-modules'), detail: $('course-detail'), course: result.body.course,
        onStartModule: (scenario, path, mode) => startModule(scenario, path, false, mode), onStartPlayground: (scenario, path) => startModule(scenario, path, true),
        onExample: async id => { const response = await transport(`/api/practice/course/examples/${id}`, { method: 'GET', headers: headers() }); if (!response.ok || !response.body?.ok) throw new Error('example unavailable'); return response.body.example; } });
      $('course-status').textContent = 'Select a path to browse lessons. Browsing does not change your practice.';
    } catch { $('course-status').textContent = 'The course could not be loaded. Practice can still be started or restored.'; }
  })();
  const release = candidate => { candidate.unsubscribe?.(); candidate.view?.unmount(); candidate.adapter?.dispose(); if (candidate.id) void request(`/api/practice/sessions/${candidate.id}/release`, {}, candidate.id, true).catch(() => {}); };
  const pending = () => current ? Object.keys(current.adapter.snapshot().pending).length + current.forms.size + (current.view?.pendingRowEdit?.() ? 1 : 0) : 0;
  const fingerprint = () => JSON.stringify([localVersion, localDirty, current?.id, current?.dto.session, current?.inputVersion, current?.adapter.snapshot().pendingVersion, current?.adapter.snapshot().busy, operation, failed]);
  const needsConsent = () => !!current && (localDirty || pending() > 0 || current.dto.session.dirty || failed || expired());
  const guards = () => ({ expectedRevision: current.dto.session.revision, expectedEpoch: current.dto.session.epoch });
  const stickyRetention = () => window.getComputedStyle(practiceHeader).position === 'sticky';
  function uncoverFocus(element) {
    if (!visible(element) || element === document.body || practiceHeader.contains(element) || !stickyRetention()) return;
    const header = practiceHeader.getBoundingClientRect();
    const focused = element.getBoundingClientRect();
    if (header.top < focused.bottom && focused.top < header.bottom) {
      if (current?.view?.scrollClear) current.view.scrollClear(element, { focus: false, includeHeading: true });
      else element.scrollIntoView({ block: 'center' });
    }
  }
  new window.ResizeObserver(() => {
    const inset = stickyRetention() ? practiceHeader.offsetHeight : 0;
    document.documentElement.style.setProperty('--practice-retention-inset', `${inset}px`);
    if (inset) uncoverFocus(document.activeElement);
  }).observe(practiceHeader);
  function updateRetention(candidate) {
    if (closed || current !== candidate) return;
    clearTimeout(retentionTimer);
    const timing = candidate?.retention;
    const now = window.performance.now();
    const phase = !timing ? 'ready' : timing.confirmed || timing.expires <= now ? 'expired' : timing.warns <= now ? 'warning' : 'ready';
    const prior = timing?.phase;
    if (timing) timing.phase = phase;
    if (phase === 'expired' && prior !== phase) {
      coach.update(null);
      state.invalidate();
      $('replace-consent').checked = false;
    }
    let next = timing?.warns;
    if (phase === 'warning') {
      const minutes = Math.ceil((timing.expires - now) / 60000);
      next = timing.expires - (minutes - 1) * 60000;
      const estimate = minutes === 1 ? 'within the next minute' : `in about ${minutes} minutes`;
      const message = `This practice session expires ${estimate}. Keep working or save a practice file now.`;
      if (retentionStatus.textContent !== message) retentionStatus.textContent = message;
    }
    if (phase !== prior) {
      syncPackage();
      syncSave();
      const hadWarningFocus = retentionActions.contains(document.activeElement);
      if (phase !== 'warning') retentionStatus.textContent = phase === 'expired'
        ? 'This practice session has expired. Restore a practice file you already saved or start again. Unsaved work cannot be saved from this session.' : '';
      if (phase === 'ready') $('save-recovery').textContent = '';
      practiceHeader.toggleAttribute('data-retention', phase !== 'ready');
      retentionActions.hidden = phase === 'ready';
      keepWorking.hidden = phase !== 'warning';
      $('retention-save').hidden = phase !== 'warning';
      $('retention-restore').hidden = phase !== 'expired';
      if (hadWarningFocus && phase === 'expired') $('retention-restore').focus();
      if (hadWarningFocus && phase === 'ready') retentionStatus.focus();
    }
    if (timing && phase !== 'expired') {
      retentionTimer = setTimeout(() => updateRetention(candidate), Math.max(0, Math.ceil(next - now)));
    }
  }
  function adoptTiming(candidate, envelope, serverSampleAt) {
    const { expiresAt, warnInMs, expiresInMs } = envelope;
    const prior = candidate.retention;
    const key = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
    if (closed || current !== candidate || prior?.confirmed || !Number.isFinite(key) || !Number.isFinite(serverSampleAt) ||
        !Number.isFinite(warnInMs) || !Number.isFinite(expiresInMs) || warnInMs < 0 || warnInMs > expiresInMs ||
        (prior && key < prior.key)) return;
    const sameDeadline = prior?.key === key;
    const warns = serverSampleAt + warnInMs;
    const expires = serverSampleAt + expiresInMs;
    candidate.retention = {
      key, phase: prior?.phase,
      warns: sameDeadline ? Math.min(prior.warns, warns) : warns,
      expires: sameDeadline ? Math.min(prior.expires, expires) : expires,
    };
    updateRetention(candidate);
  }
  function expiryResponse(candidate, result) {
    if (closed || current !== candidate || result.status !== 404 || result.body?.error !== 'unknown_session') return false;
    candidate.retention = { ...candidate.retention, confirmed: true };
    updateRetention(candidate);
    return true;
  }
  document.addEventListener('visibilitychange', () => updateRetention(current));
  document.addEventListener('focusin', event => {
    if (!retentionActions.contains(event.target) && event.target !== retentionStatus) recentFocus = event.target;
    const target = event.target;
    if (target.closest('[data-page="save-private-heading"]')) highlightJump('save');
    else if (target.closest('#workspace-panel')) highlightJump('workspace');
    else if (target.closest('#lesson-panel, #tasks')) highlightJump(target.closest('#check, #check-all') ? 'check' : 'task');
    uncoverFocus(target);
  });
  function hideUnsupported(root, dto) {
    root.querySelector('[aria-labelledby="tests-heading"]').hidden = dto.session.scenarioSchemaVersion !== 2 || !dto.lesson.visible.sections.includes('section-technical');
    if (dto.session.scenarioSchemaVersion === 2) {
      root.querySelector('[aria-labelledby="technical-heading"]').hidden = !dto.lesson.visible.sections.includes('section-technical');
      root.querySelector('#acceptance-form').hidden = !dto.lesson.visible.commands.includes('acceptance');
      return;
    }
    root.querySelector('[aria-labelledby="technical-heading"]').hidden = true;
    for (const selector of ['#acceptance-form', '[data-section="condition"]', '[data-section="revoke"]', '[data-section="profile"]', '[data-section="testtrace"]', '[data-section="importDisposition"]', '[data-section="supersede"]']) root.querySelector(selector).hidden = true;
  }
  const lessonControls = {
    baseline: ['#create-baseline'],
    questionBank: ['#load-question-bank', '#add-bank-question'],
    packages: ['#package'],
  };
  function setControlAvailability(root, selectors, noteId, reason) {
    const controls = selectors.map(selector => root.querySelector(selector)).filter(Boolean);
    if (!controls.length) return;
    let note = root.querySelector(`#${noteId}`);
    if (reason && !note) {
      note = document.createElement('span');
      note.className = 'bp-hint';
      note.id = noteId;
      note.textContent = reason;
      controls[0].insertAdjacentElement('afterend', note);
    } else if (!reason) {
      note?.remove();
    }
    for (const control of controls) {
      control.disabled = Boolean(reason);
      if (reason) control.setAttribute('aria-describedby', noteId);
      else if (control.getAttribute('aria-describedby') === noteId) control.removeAttribute('aria-describedby');
    }
  }
  function lockUnavailableControls(root, commands) {
    for (const [command, selectors] of Object.entries(lessonControls)) {
      const reason = commands.includes(command) ? '' : 'Not part of this lesson.';
      setControlAvailability(root, selectors, `unavailable-${command}`, reason);
    }
    if (root === $('practice')) syncPackage();
    setControlAvailability(root, ['#test-mapping'], 'practice-mapping-note', 'In Guided Practice, use Test mappings in the lesson panel.');
  }
  function syncSectionLinks(root) {
    // Number only the destinations this lesson offers. The shared heading IDs stay stable.
    let step = 0;
    for (const link of root.querySelectorAll('.bp-sections a[href^="#"]')) {
      const id = link.getAttribute('href').slice(1);
      const target = id && (root.querySelector(`#${window.CSS.escape(id)}`) ?? document.getElementById(id));
      link.hidden = !target || Boolean(target.closest('[hidden]'));
      if (!link.hidden) link.dataset.step = String(++step);
    }
  }
  function mount(candidate) {
    const root = template.cloneNode(true); hideUnsupported(root, candidate.dto);
    const designAids = root.querySelector('#design-aids');
    designAids.hidden = true;
    const designAidsNote = document.createElement('p');
    designAidsNote.textContent = 'Design aids are available in the standalone Workbench, not in Guided Practice.';
    designAids.insertAdjacentElement('afterend', designAidsNote);
    const checkLink = document.createElement('a');
    checkLink.id = 'context-check-link';
    checkLink.href = '#check';
    checkLink.textContent = 'Go to Check task';
    checkLink.onclick = event => {
      event.preventDefault();
      focusFeedbackTarget($('check'));
    };
    root.querySelector('#context-form').insertAdjacentElement('afterend', checkLink);
    const mappingChecks = root.querySelector('#test-mapping');
    // Shared form handlers can render without publishing another adapter snapshot.
    const mappingLock = new window.MutationObserver(() => {
      if (!mappingChecks.disabled) mappingChecks.disabled = true;
    });
    const id = candidate.id;
    const adapter = WorkbenchPracticeAdapter.create({ token, sessionId: id, initial: candidate.dto, transport: async (path, init) => {
      if (current === candidate && expired(candidate)) return { ok: false, status: 404, body: { ok: false, error: 'unknown_session' } };
      const result = await transport(path, init);
      if (!expiryResponse(candidate, result) && current === candidate && result.ok && result.body?.ok && result.body.session?.sessionId === id && result.body.session.revision === candidate.dto.session.revision + 1 && result.body.session.epoch === candidate.dto.session.epoch + 1) {
        candidate.pendingResponse = result;
      }
      return result;
    } });
    const pendingSubmits = new Map();
    let activeSubmit = null;
    let revision = adapter.snapshot().revision;
    candidate.forms = new Map(); candidate.inputVersion = 0;
    const markInlineDraftChange = () => {
      candidate.inputVersion++;
      if (current === candidate) {
        state.invalidate();
        $('replace-consent').checked = false;
        $('pending').textContent = pending() ? 'Unsubmitted workbench input must be submitted or discarded before saving.' : '';
      }
    };
    try {
      const view = WorkbenchView.mount(root, adapter, {
        businessLesson: root.querySelector('[aria-labelledby="technical-heading"]').hidden,
        statusElement: root.querySelector('[data-workbench-status]'),
        formatReference: PracticeCourse.trainingReference,
        formatInterviewNotes: value => value.replace(/^Internal (?:interview )?notes \(never shared\): PRIVATE-INTERVIEW-SENTINEL-(?:C1|D1|D3|D6|E5|K1|K3)$/, 'Private interview note for this exercise. Keep this note out of the customer copy.'),
        formatSuccessMessage: message => message.replace('The engagement is unsaved.', 'Save a practice file to keep your changes.'),
        acceptanceLabel: 'Recorded external acceptance \u2014 not authenticated by this application',
        maxVerificationBytes: 512 * 1024,
        onPendingRowChange: markInlineDraftChange,
        onSubmitStart: form => {
          const attempt = pendingSubmits.get(form) ?? null;
          if (attempt) {
            attempt.async = true;
            attempt.dispatching = false;
          }
          return attempt;
        },
        onSubmitDispatch: (_form, token, active = true) => {
          if (token) token.dispatching = active;
        },
        onSubmitEnd: (form, token) => {
          if (token) {
            token.async = false;
            token.dispatching = false;
            if (pendingSubmits.get(form) === token && !token.started) pendingSubmits.delete(form);
            if (activeSubmit === token && !token.started) activeSubmit = null;
          }
        },
      });
      lockUnavailableControls(root, candidate.dto.lesson.visible.commands);
      syncSectionLinks(root);
      candidate.root = root; candidate.adapter = adapter; candidate.view = view;
      const track = event => {
        const form = event.target?.closest?.('form');
        if (form && root.contains(form)) {
          candidate.forms.set(form, ++candidate.inputVersion);
          if (current === candidate) {
            state.invalidate();
            $('replace-consent').checked = false;
            $('pending').textContent = 'Unsubmitted workbench input must be submitted or discarded before saving.';
          }
          return;
        }
        const editor = event.target?.closest?.('.bp-row-editor');
        if (editor && root.contains(editor)) markInlineDraftChange();
      };
      root.addEventListener('input', track, true); root.addEventListener('change', track, true);
      root.addEventListener('submit', event => {
        const form = event.target;
        if (pendingSubmits.get(form)?.async) return;
        const attempt = { form, version: candidate.forms.get(form), started: false, async: false, dispatching: true };
        pendingSubmits.set(form, attempt);
        setTimeout(() => { if (pendingSubmits.get(form) === attempt && !attempt.started && !attempt.async) pendingSubmits.delete(form); }, 0);
      }, true);
      const unsubscribe = adapter.subscribe(snapshot => {
        const response = candidate.pendingResponse;
        if (response && snapshot.revision === response.body.session.revision && !snapshot.blocked) {
          candidate.dto = response.body; candidate.pendingResponse = null;
          if (current === candidate) {
            clearFeedback();
            $('projection-result').textContent = '';
            render(false);
            adoptTiming(candidate, candidate.dto.session, response.serverSampleAt);
          }
        }
        if (snapshot.busy) {
          if (!activeSubmit) {
            for (const entry of pendingSubmits.values()) if (entry.dispatching) activeSubmit = entry;
          }
          if (activeSubmit) activeSubmit.started = true;
        }
        if (snapshot.revision !== revision && activeSubmit?.started && candidate.forms.get(activeSubmit.form) === activeSubmit.version) candidate.forms.delete(activeSubmit.form);
        if (activeSubmit?.started && !snapshot.busy) {
          if (pendingSubmits.get(activeSubmit.form) === activeSubmit) pendingSubmits.delete(activeSubmit.form);
          activeSubmit = null;
        }
        revision = snapshot.revision;
        // The shared view subscribes first and can reset disabled state while rendering.
        lockUnavailableControls(current === candidate ? $('practice') : root, candidate.dto.lesson.visible.commands);
        syncSectionLinks(root);
        if (current === candidate) $('pending').textContent = pending() ? 'Unsubmitted workbench input must be submitted or discarded before saving.' : '';
      });
      mappingLock.observe(mappingChecks, { attributes: true, attributeFilter: ['disabled'] });
      candidate.unsubscribe = () => { mappingLock.disconnect(); unsubscribe(); };
      root.querySelector('#load-question-bank').onclick = () => void (async () => {
        if (expired(candidate)) return;
        try {
          const result = await transport(`/api/practice/sessions/${id}/question-bank`, { method: 'GET', headers: headers(id) });
          if (!expiryResponse(candidate, result) && current === candidate && result.ok && Array.isArray(result.body?.questions)) view.setQuestionBank(result.body.questions);
        } catch { notice('Question bank could not be loaded.'); }
      })();
      return candidate;
    } catch (error) { adapter.dispose(); throw error; }
  }
  function adopt(candidate) {
    const old = current; const oldRoot = old ? old.root : $('workbench');
    const previousDirty = localDirty; const previousVersion = localVersion; const previousFailed = failed;
    oldRoot.replaceWith(candidate.root);
    candidate.root.append(savePane, packagePane);
    try {
      current = candidate; localDirty = false; localVersion++; failed = false;
      highlightJump('task');
      activityKey = ''; $('practice').hidden = false; render(true); $('replace-consent').checked = false;
      if (candidate.dto.session.restored) window.history.replaceState(null, '', '#engagement-heading');
      current.view.openSection?.({ reset: true });
      highlightJump('task');
      if (document.activeElement && $('tasks')?.contains(document.activeElement)) document.activeElement.blur();
      scheduleJumpSpy();
      $('solution').replaceChildren(); $('package-result').replaceChildren(); $('package-audience-banner').textContent = ''; $('download-package-zip').hidden = true; $('download-package-zip').onclick = null; $('audience').value = ''; packageRequestSeq++; clearFeedback();
      closeIndependentCheck();
      $('mapping-results').textContent = '';
      $('mapping-results-raw').hidden = true;
      $('mapping-results-raw').open = false;
      $('mapping-diagnostics').replaceChildren();
      $('projection-result').textContent = '';
    } catch (error) {
      oldRoot.append(savePane, packagePane);
      candidate.root.replaceWith(oldRoot); current = old; localDirty = previousDirty; localVersion = previousVersion; failed = previousFailed;
      $('practice').hidden = !old; throw error;
    }
    adoptTiming(candidate, candidate.dto.session, candidate.serverSampleAt);
    syncSave();
  }
  function answers() {
    const choices = {}; $('questions').querySelectorAll('input:checked').forEach(input => { choices[input.name] = input.value; });
    const reflection = $('reflection').value; return reflection ? { choices, reflection } : { choices };
  }
  // The step cursor changes presentation only. Grading still uses the server's
  // current task, responses and actual submitted changes.
  let instructionKey;
  let step = 0;
  function showInstruction(index) {
    const items = [...$('instructions').children];
    step = Math.max(0, Math.min(index, items.length - 1));
    $('step-card').hidden = items.length === 0;
    $('step-controls').hidden = items.length < 2;
    $('instruction-count').textContent = items.length ? 'Step ' + (step + 1) + ' of ' + items.length : '';
    items.forEach((item, i) => { item.hidden = i !== step; });
    $('instruction-prev').disabled = step === 0;
    $('instruction-next').disabled = step >= items.length - 1;
  }
  for (const [id, delta] of [['instruction-prev', -1], ['instruction-next', 1]]) {
    $(id).onclick = () => {
      showInstruction(step + delta);
      if ($(id).disabled) $(delta === 1 ? 'instruction-prev' : 'instruction-next').focus();
    };
  }
  function highlightJump(area) {
    for (const button of $('practice-jumps').querySelectorAll('button')) {
      if (button.id === 'jump-' + area) button.setAttribute('aria-current','location');
      else button.removeAttribute('aria-current');
    }
  }
  let jumpSpyFrame = 0;
  function detectVisibleJump() {
    if ($('practice').hidden) return null;
    const jumps = $('practice-jumps');
    if (!jumps || !jumps.getBoundingClientRect().height) return null;
    const header = practiceHeader.getBoundingClientRect();
    const viewTop = Math.max(0, header.bottom);
    const viewH = Math.max(1, window.innerHeight - viewTop);
    const probeY = viewTop + 28;
    const active = document.activeElement;
    const saveVisible = !savePane.hidden && !savePane.classList.contains('bp-off-page') && savePane.getBoundingClientRect().height > 0;
    const sRect = saveVisible ? savePane.getBoundingClientRect() : null;
    const saveInView = Boolean(sRect && sRect.top < window.innerHeight && sRect.bottom > viewTop);
    const ws = $('workspace-panel');
    const wRect = ws && !ws.hidden ? ws.getBoundingClientRect() : null;
    const wsInView = Boolean(wRect && wRect.height > 0 && wRect.top < window.innerHeight && wRect.bottom > viewTop);
    if (saveInView && active?.closest?.('[data-page="save-private-heading"]')) return 'save';
    if (wsInView && active?.closest?.('#workspace-panel') && !active.closest('[data-page="save-private-heading"]')) return 'workspace';
    if (active && (active === $('check') || active === $('check-all'))) {
      const cRect = active.getBoundingClientRect();
      if (cRect.height > 0 && cRect.top < window.innerHeight && cRect.bottom > viewTop) return 'check';
    }
    if (saveInView) {
      const saveVisibleH = Math.max(0, Math.min(sRect.bottom, window.innerHeight) - Math.max(sRect.top, viewTop));
      const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8;
      if ((sRect.top <= probeY + 24 && sRect.bottom > probeY) || saveVisibleH >= viewH * 0.45 || atBottom) return 'save';
    }
    if (wsInView) {
      const wsVisibleH = Math.max(0, Math.min(wRect.bottom, window.innerHeight) - Math.max(wRect.top, viewTop));
      if ((wRect.top <= probeY + 24 && wRect.bottom > probeY) || wsVisibleH >= viewH * 0.45) return 'workspace';
    }
    const checkBtn = $('check');
    if (checkBtn && !checkBtn.hidden) {
      const cRect = checkBtn.getBoundingClientRect();
      const titleRect = $('task-title').getBoundingClientRect();
      if (cRect.height > 0 && titleRect.bottom < header.bottom && cRect.top <= probeY + 80 && cRect.bottom > header.bottom) return 'check';
    }
    return 'task';
  }
  function syncVisibleJump() {
    jumpSpyFrame = 0;
    const area = detectVisibleJump();
    if (area) highlightJump(area);
  }
  function scheduleJumpSpy() {
    if (jumpSpyFrame) return;
    jumpSpyFrame = window.requestAnimationFrame(syncVisibleJump);
  }
  window.addEventListener('scroll', scheduleJumpSpy, { passive: true });
  window.addEventListener('resize', scheduleJumpSpy, { passive: true });
  if (typeof window.IntersectionObserver === 'function') {
    const spyObserver = new window.IntersectionObserver(scheduleJumpSpy, { threshold: [0, 0.1, 0.5, 1] });
    for (const el of [$('tasks'), $('lesson-panel'), $('check'), $('workspace-panel'), savePane]) {
      if (el) spyObserver.observe(el);
    }
  }
  function jumpTo(element) {
    current?.view.revealSection?.(element);
    if (current?.view?.scrollClear) current.view.scrollClear(element, { focus: true, includeHeading: true });
    else {
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      element.focus({ preventScroll: true });
    }
    if (element.closest?.('[data-page="save-private-heading"]')) highlightJump('save');
    else if (element.closest?.('#workspace-panel')) highlightJump('workspace');
    else if (element.closest?.('#check, #check-all')) highlightJump('check');
    else if (element.closest?.('#lesson-panel, #tasks')) highlightJump('task');
  }
  $('jump-task').onclick = () => jumpTo($('task-title'));
  function showWorkspace(open, focus = false) {
    $('workspace-panel').hidden = !open;
    if (open) current.root.append(savePane, packagePane);
    else $('lesson-panel').append(savePane, packagePane);
    $('workspace-toggle').setAttribute('aria-expanded', String(open));
    $('workspace-toggle').textContent = open ? 'Hide workspace' : 'Show workspace';
    if (open && focus) {
      syncSectionLinks(current.root);
      jumpTo($('practice-workspace'));
    }
  }
  $('workspace-toggle').onclick = () => showWorkspace($('workspace-panel').hidden, true);
  $('jump-workspace').onclick = () => showWorkspace(true, true);
  $('jump-save').onclick = () => jumpTo($('save-ack'));
  $('retention-save').onclick = event => { event.preventDefault(); jumpTo($('save-ack')); };
  $('jump-check').onclick = () => jumpTo($('check'));
  $('practice-bridge').onclick = () => {
    $('open-workbench-help').open = true;
    jumpTo($('open-workbench-help').querySelector('summary'));
  };
  const summary = $('learning-summary');
  function closeSummary() {
    summary.hidden = true;
    $('learning-items').replaceChildren();
    $('learning-rubric')?.replaceChildren();
    jumpTo($('show-learning-summary'));
  }
  function renderFacilitatorRubric() {
    const rubricHost = $('learning-rubric');
    if (!rubricHost || !current) return;
    rubricHost.replaceChildren();
    const rubric = PracticeCourse.buildFacilitatorRubric?.({
      tasks: current.dto.lesson?.tasks || [],
      progress: current.dto.lesson?.progress || [],
      restoredSession: Boolean(current.dto.session?.restored),
      refreshResults: Boolean(current.refreshResults),
      independentResult: current.independentResult || null,
    });
    if (!rubric) return;
    // Use heading, table, and paragraphs (no <li>) so #learning-summary li remains the exact lesson task list.
    const heading = document.createElement('h3');
    heading.textContent = 'Facilitator rubric — evidence separation';
    const table = document.createElement('table');
    table.className = 'bp-rubric-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const label of ['Evidence class', 'Recorded status']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    for (const [label, detail] of [
      [rubric.guided.label, rubric.guided.summary],
      [rubric.restored.label, rubric.restored.summary],
      [rubric.independent.label, rubric.independent.status],
    ]) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = label;
      const td = document.createElement('td');
      td.textContent = detail;
      tr.append(th, td);
      tbody.append(tr);
    }
    table.append(thead, tbody);

    const obsHeading = document.createElement('h4');
    obsHeading.textContent = 'Facilitator observation checklist (Workbench)';
    const obsTable = document.createElement('table');
    obsTable.className = 'bp-rubric-table bp-rubric-obs';
    const obsBody = document.createElement('tbody');
    for (const criterion of rubric.observationChecklist) {
      const tr = document.createElement('tr');
      const tdBox = document.createElement('td');
      tdBox.className = 'bp-rubric-box';
      tdBox.textContent = '[  ]';
      const tdText = document.createElement('td');
      tdText.textContent = criterion;
      tr.append(tdBox, tdText);
      obsBody.append(tr);
    }
    obsTable.append(obsBody);

    const boundary = document.createElement('p');
    boundary.className = 'bp-rubric-boundary';
    boundary.textContent = rubric.boundaryNote;

    rubricHost.append(heading, table, obsHeading, obsTable, boundary);
  }
  $('show-learning-summary').onclick = () => {
    if (!current || current.dto.session.mode === 'playground') return;
    // Only lesson titles and the same grade labels as the task list. No free
    // text, answer payload, file contents, IDs or provider settings.
    $('learning-total').textContent = current.refreshResults ? 'Reopened' : $('task-progress-text').textContent;
    $('learning-items').replaceChildren(...[...$('tasks').children].map(item => {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = item.querySelector('button').textContent;
      const state = document.createElement('span');
      state.textContent = item.querySelector('.bp-task-state')?.textContent || 'No recorded result';
      row.append(title, state);
      return row;
    }));
    renderFacilitatorRubric();
    summary.hidden = false;
    jumpTo($('learning-title'));
  };
  $('print-learning-summary').onclick = () => { if (!summary.hidden) window.print(); };
  $('close-learning-summary').onclick = closeSummary;
  summary.addEventListener('keydown', event => { if (event.key === 'Escape') closeSummary(); });
  function render(force) {
    if (!current) return;
    $('practice').dataset.scenarioId = current.dto.session.scenarioId;
    $('practice').dataset.revision = String(current.dto.session.revision);
    $('practice').dataset.epoch = String(current.dto.session.epoch);
    $('practice').dataset.evidenceGen = String(current.dto.session.evidenceGen);
    const playground = current.dto.session.mode === 'playground';
    $('show-learning-summary').hidden = playground;
    $('open-independent-check').hidden = playground;
    $('jump-check').hidden = playground;
    summary.hidden = true;
    $('learning-items').replaceChildren();
    $('learning-rubric')?.replaceChildren();
    $('practice-mode').textContent = playground ? 'Playground - ungraded. Save this draft explicitly in its own playground file. No completion credit or learning report.' : current.dto.lesson.mode === 'simulation' ? 'Fixture-only simulation - synthetic events. No connection, trusted verification or execution authority.' : 'Guided practice - local synthetic work';
    for (const id of ['check', 'check-all', 'report', 'context-check-link', 'reveal-note']) $(id).hidden = playground;
    // Unaided evaluation: the server refuses hints and reveals, so the controls are not offered.
    for (const id of ['hint', 'reveal', 'reveal-note']) if (current.dto.lesson.unaidedEvaluation) $(id).hidden = true;
    $('save').textContent = playground ? 'Save playground draft' : 'Save practice file';
    $('task-progress').hidden = true;
    const lesson = current.dto.lesson; const task = lesson.tasks.find(item => item.id === lesson.currentTaskId);
    if (current.workspaceTask !== task.id) {
      current.workspaceTask = task.id;
      const collapsed = !playground && task.conceptOnly === true;
      $('workspace-toggle').hidden = !collapsed;
      showWorkspace(!collapsed);
      $('check-status').hidden = true;
    }
    const nextActivityKey = JSON.stringify([current.id, task.id, current.dto.session.revision]);
    if (nextActivityKey !== activityKey) {
      mountedActivities.forEach(a => a.dispose()); mountedActivities = []; activityKey = nextActivityKey;
      const root = $('simulation-activities'); root.replaceChildren();
      for (const activity of lesson.activities || []) {
        const own = activity.tasks.find(t => t.taskId === task.id); if (!own) continue;
        const active = current;
        mountedActivities.push(PracticeCourse.mountSimulation({ document, root, activity: { ...activity, events: activity.events.filter(e => own.eventIds.includes(e.id)) },
          run: async input => {
            if (!input.choiceId) { notice('Choose a boundary judgment first.'); return null; }
            if (current !== active || pending()) { notice('Submit or discard pending input before running a fixture.'); return null; }
            if (!await persistAnswers() || current !== active) return null;
            const body = await action('simulation', input); return body?.simulation || null;
          } }));
      }
      $('simulation-panel').hidden = mountedActivities.length === 0;
    }
    const progress = lesson.progress.find(item => item.taskId === task.id);
    const latestAttempt = progress.attempts[progress.attempts.length - 1];
    const failedCriteriaRecorded = progress.current === 'not_met' && Boolean(latestAttempt?.criteria?.some(item => item.status === 'not_met'));
    // A hint advances the epoch without changing the grading status; the classifier only reads a check from the current epoch.
    const assessmentCurrent = latestAttempt?.epoch === current.dto.session.epoch;
    const hasFailedCriteria = failedCriteriaRecorded && assessmentCurrent;
    coach.update(playground || current.dto.session.scenarioId === 'd-optional-ai' || expired() ? null : {
      id: current.id, task: task.id, epoch: current.dto.session.epoch,
      evidence: current.dto.session.coachEvidenceGen ?? current.dto.session.evidenceGen, attempts: progress.totalAttempts,
      classifierSupported: Boolean(task.classifierSupported),
      hasFailedCriteria,
      needsRecheck: failedCriteriaRecorded && !assessmentCurrent,
    });
    const currency = !playground && progress.current === 'stale' ? 'Your previous check is out of date. Check this task again.' : '';
    if ($('assessment-currency').textContent !== currency) $('assessment-currency').textContent = currency;
    $('assistance').textContent = progress.assisted ? 'Solution revealed - assisted practice.' : '';
    $('run-mappings').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('testMappings');
    $('projection-panel').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('v1Projection');
    $('legacy-export-panel').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('legacyExports');
    renderLegacyExports();
    const stateLabels = { not_started: 'Not started', in_progress: 'In progress', passed: 'Passed', stale: 'Re-check needed', not_met: 'Not met yet' };
    const lessonProgress = Array.isArray(lesson.progress) ? lesson.progress : [];
    $('tasks').replaceChildren(...lesson.tasks.map((item, index) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.taskId = item.id;
      button.textContent = item.title;
      if (item.id === lesson.currentTaskId) button.setAttribute('aria-current', 'step');
      button.onclick = () => void selectTask(item.id, { focusHeading: true });
      li.append(button);
      if (!playground) {
        const itemProgress = lessonProgress.find(p => p.taskId === item.id);
        if (itemProgress) {
          const hasInput = Boolean(itemProgress.answers?.reflection || Object.keys(itemProgress.answers?.choices ?? {}).length);
          const currentState = itemProgress.current === 'none' || (itemProgress.current === 'not_met' && itemProgress.totalAttempts === 0)
            ? (hasInput ? 'in_progress' : 'not_started') : itemProgress.current;
          const assisted = Boolean(itemProgress?.assisted);
          if (typeof currentState === 'string') li.dataset.state = currentState;
          if (assisted) li.dataset.assisted = 'true';
          const previous = itemProgress.attempts?.at(-1);
          const baseLabel = previous?.restored ? `Historical · ${previous.outcome === 'passed' ? 'Passed' : 'Not met yet'}` : typeof currentState === 'string' && Object.hasOwn(stateLabels, currentState) ? stateLabels[currentState] : '';
          const stateText = baseLabel ? (assisted ? `${baseLabel} · assisted` : baseLabel) : (assisted ? 'Assisted' : '');
          if (stateText) {
            const span = document.createElement('span');
            span.className = 'bp-task-state';
            span.id = `task-state-${index}`;
            span.textContent = stateText;
            button.setAttribute('aria-describedby', span.id);
            li.append(span);
          }
        }
      }
      return li;
    }));
    const totalTasks = lesson.tasks.length;
    if (!playground && totalTasks > 0) {
      const passedTasks = lesson.tasks.filter(item => lessonProgress.find(p => p.taskId === item.id)?.current === 'passed').length;
      $('restored-note').hidden = !current.refreshResults;
      $('task-progress-text').hidden = $('task-progress-bar').hidden = Boolean(current.refreshResults);
      $('task-progress-text').textContent = `${passedTasks} of ${totalTasks} tasks passed ${current.dto.session.restored ? 'this session' : 'in this lesson'}`;
      const progressBar = $('task-progress-bar');
      progressBar.max = totalTasks;
      progressBar.value = passedTasks;
      $('task-progress').hidden = false;
    }
    $('task-title').textContent = task.title; $('objective').textContent = PracticeCourse.lessonText(task.objective);
    $('instructions').replaceChildren(...task.instructions.map(value => { const li = document.createElement('li'); li.textContent = PracticeCourse.lessonText(value); return li; }));
    const cursorKey = JSON.stringify([current.id, task.id]);
    showInstruction(cursorKey === instructionKey ? step : 0);
    instructionKey = cursorKey;
    if (force || !localDirty) {
      $('questions').replaceChildren(...task.questions.map(question => { const group = document.createElement('fieldset'); group.dataset.questionId = question.id; const legend = document.createElement('legend'); legend.textContent = PracticeCourse.lessonText(question.prompt); group.append(legend); for (const choice of question.choices) { const label = document.createElement('label'); const input = document.createElement('input'); input.type = 'radio'; input.name = question.id; input.value = choice.id; input.checked = progress.answers.choices[question.id] === choice.id; label.append(input, document.createTextNode(PracticeCourse.lessonText(choice.text))); group.append(label); } return group; }));
      $('reflection').value = progress.answers.reflection || ''; $('reflection-label').textContent = task.reflectionPrompt;
    }
    $('hints').replaceChildren(...progress.hints.map(value => { const li = document.createElement('li'); li.textContent = PracticeCourse.lessonText(value); return li; }));
    $('pending').textContent = pending() ? 'Unsubmitted workbench input must be submitted or discarded before saving.' : '';
    const baselineSelect = $('baseline');
    const previousBaseline = baselineSession === current ? baselineSelect.value : '';
    const baselines = current.adapter.snapshot().document?.history?.baselines || [];
    const formatBaseline = (item, index) => window.WorkbenchView?.formatBaselineLabel ? window.WorkbenchView.formatBaselineLabel(item, index, baselines.length, current.adapter.snapshot().document) : item.id;
    baselineSelect.replaceChildren(...baselines.map((item, index) => { const option = document.createElement('option'); option.value = item.id; option.textContent = formatBaseline(item, index); return option; }));
    if (baselineSession !== current) { $('audience').value = ''; earlierChoice = null; }
    baselineSession = current;
    if (baselines.some(item => item.id === previousBaseline)) baselineSelect.value = previousBaseline;
    lockUnavailableControls($('practice'), lesson.visible.commands);
    syncSectionLinks(current.root);
    syncNextTaskButton(false);
  }
  function closeIndependentCheck() {
    const panel = $('independent-check-panel');
    if (!panel) return;
    panel.hidden = true;
    panel.replaceChildren();
  }
  function renderIndependentCheck() {
    const panel = $('independent-check-panel');
    if (!panel || !current || current.dto.session.mode === 'playground') return;
    panel.replaceChildren();
    const cases = PracticeCourse.INDEPENDENT_CASES || [];

    const badge = document.createElement('p');
    badge.className = 'bp-pane-label';
    badge.textContent = 'Unprompted · Independent check · Different fictional cases';
    const heading = document.createElement('h4');
    heading.id = 'independent-check-heading';
    heading.tabIndex = -1;
    heading.textContent = 'Demonstrate independent work without prompts';
    const intro = document.createElement('p');
    intro.className = 'bp-hint';
    intro.textContent = 'No hints, solution reveal, or AI coach are offered here. Your local explanation notes stay in this tab only and are never printed or exported. A facilitator must still observe live Workbench work.';
    panel.append(badge, heading, intro);

    const groups = [];
    for (const item of cases) {
      const card = document.createElement('div');
      card.className = 'bp-independent-case';
      card.dataset.independentCase = item.id;
      const title = document.createElement('h5');
      title.textContent = item.caseTitle;
      const desc = document.createElement('p');
      desc.className = 'bp-independent-summary';
      desc.textContent = item.scenarioSummary;

      const fieldset = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = item.question;
      fieldset.append(legend);
      const radios = [];
      for (const choice of item.choices) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = `independent-${item.id}`;
        input.value = choice.id;
        label.append(input, document.createTextNode(choice.text));
        fieldset.append(label);
        radios.push(input);
      }

      const noteLabel = document.createElement('label');
      noteLabel.className = 'bp-independent-note-label';
      noteLabel.textContent = item.explanationPrompt;
      const textarea = document.createElement('textarea');
      textarea.rows = 2;
      textarea.maxLength = 400;
      noteLabel.append(textarea);

      const caseOutcome = document.createElement('p');
      caseOutcome.className = 'bp-independent-case-result';
      caseOutcome.setAttribute('role', 'status');

      card.append(title, desc, fieldset, noteLabel, caseOutcome);
      panel.append(card);
      groups.push({ item, radios, caseOutcome });
    }

    const actions = document.createElement('div');
    actions.className = 'bp-finish-actions';
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.id = 'check-independent';
    checkBtn.className = 'bp-primary';
    checkBtn.textContent = 'Check independent work';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'close-independent';
    closeBtn.textContent = 'Close independent check';
    actions.append(checkBtn, closeBtn);

    const overall = document.createElement('p');
    overall.id = 'independent-check-result';
    overall.setAttribute('role', 'status');
    overall.setAttribute('aria-live', 'polite');

    checkBtn.onclick = () => {
      if (!current) return;
      const chosen = {};
      for (const group of groups) {
        const picked = group.radios.find(r => r.checked)?.value || '';
        chosen[group.item.id] = picked;
      }
      const res = PracticeCourse.evaluateIndependentCheck(chosen);
      current.independentResult = res;
      for (const group of groups) {
        const r = res.results.find(entry => entry.id === group.item.id);
        group.caseOutcome.dataset.outcome = r?.passed ? 'passed' : 'not-met';
        group.caseOutcome.textContent = r?.summary || '';
      }
      overall.dataset.outcome = res.allPassed ? 'passed' : 'not-met';
      overall.textContent = res.allAnswered
        ? `Independent evidence recorded (${res.passedCount} of ${res.totalCount} passed — unprompted). A facilitator must still observe live Workbench work; this does not certify a learner or approve any engagement.`
        : `Answer all ${res.totalCount} cases before recording complete independent evidence (${res.passedCount} of ${res.totalCount} passed so far).`;
    };
    closeBtn.onclick = () => {
      closeIndependentCheck();
      $('open-independent-check')?.focus?.();
    };

    panel.append(actions, overall);
    panel.hidden = false;
    jumpTo(heading);
  }
  $('open-independent-check').onclick = () => {
    const panel = $('independent-check-panel');
    if (!panel) return;
    if (!panel.hidden) { closeIndependentCheck(); return; }
    renderIndependentCheck();
  };

  function syncNextTaskButton(justPassed = false) {
    const button = $('next-task');
    if (!button) return;
    const transfer = $('practice-transfer');
    transfer.hidden = true;
    transfer.textContent = '';
    $('practice-bridge').removeAttribute('aria-describedby');
    if (!current || current.dto.session.mode === 'playground') {
      button.hidden = true;
      button.onclick = null;
      return;
    }
    const lesson = current.dto.lesson;
    const index = lesson.tasks.findIndex(item => item.id === lesson.currentTaskId);
    const progress = lesson.progress.find(item => item.taskId === lesson.currentTaskId);
    const nextTask = index >= 0 ? lesson.tasks[index + 1] : null;
    const handoffPrompt = (justPassed || progress?.current === 'passed')
      ? PracticeCourse.handoffPromptForTask?.(current.dto.session.scenarioId, lesson.currentTaskId, {
        unaidedEvaluation: Boolean(lesson.unaidedEvaluation),
        playground: current.dto.session.mode === 'playground',
      })
      : null;
    if (handoffPrompt) {
      transfer.textContent = handoffPrompt;
      transfer.hidden = false;
      $('practice-bridge').setAttribute('aria-describedby', transfer.id);
    }
    if ((justPassed || progress?.current === 'passed') && nextTask) {
      button.textContent = `Next task: ${nextTask.title} →`;
      button.hidden = false;
      button.onclick = () => void selectTask(nextTask.id, { focusHeading: true });
    } else {
      button.hidden = true;
      button.onclick = null;
    }
  }
  function clearReteach() {
    const box = $('practice-reteach');
    if (!box) return;
    box.hidden = true;
    box.replaceChildren();
  }
  function renderReteach(assessment, task) {
    const box = $('practice-reteach');
    if (!box) return;
    clearReteach();
    if (!current || !assessment || assessment.passed) return;
    const card = PracticeCourse.reteachForMiss?.({
      assessment,
      task,
      unaidedEvaluation: Boolean(current.dto.lesson.unaidedEvaluation),
      playground: current.dto.session.mode === 'playground',
    });
    if (!card) return;
    const label = document.createElement('p');
    label.className = 'bp-pane-label';
    label.textContent = 'Concept check · Guided practice only';
    const heading = document.createElement('h4');
    heading.id = 'reteach-heading';
    heading.textContent = `Review this concept: ${card.title}`;
    const note = document.createElement('p');
    note.className = 'bp-hint';
    note.textContent = 'Optional concept practice — separate from your task grade. Solving this fresh problem does not pass or alter the original task.';
    const counterexample = document.createElement('p');
    counterexample.className = 'bp-reteach-counterexample';
    counterexample.textContent = card.counterexample;

    const tryBtn = document.createElement('button');
    tryBtn.type = 'button';
    tryBtn.id = 'reteach-try-fresh';
    tryBtn.textContent = 'Try a fresh fictional problem';

    const problemWrap = document.createElement('div');
    problemWrap.id = 'reteach-problem';
    problemWrap.className = 'bp-reteach-problem';
    problemWrap.hidden = true;

    const fieldset = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = card.freshProblem.prompt;
    fieldset.append(legend);
    const radios = [];
    for (const choice of card.freshProblem.choices) {
      const optLabel = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'reteach-fresh-choice';
      input.value = choice.id;
      optLabel.append(input, document.createTextNode(choice.text));
      fieldset.append(optLabel);
      radios.push(input);
    }
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.id = 'reteach-check-fresh';
    checkBtn.className = 'bp-primary';
    checkBtn.textContent = 'Check concept practice';
    const freshResult = document.createElement('p');
    freshResult.id = 'reteach-fresh-result';
    freshResult.setAttribute('role', 'status');
    freshResult.setAttribute('aria-live', 'polite');

    if (!current.reteachProgress) current.reteachProgress = new Map();
    const progressKey = `${current.dto.session.scenarioId}:${task?.id || assessment?.taskId || ''}:${card.conceptId}`;
    const entry = current.reteachProgress.get(progressKey) || { attempts: 0, firstOutcome: null, lastOutcome: '', lastText: '' };
    if (entry.attempts > 0 && entry.lastText) {
      if (entry.lastOutcome) freshResult.dataset.outcome = entry.lastOutcome;
      freshResult.textContent = entry.lastText;
    }

    checkBtn.onclick = () => {
      const selected = radios.find(r => r.checked)?.value || '';
      if (!selected) {
        freshResult.textContent = 'Choose an answer option before checking.';
        return;
      }
      entry.attempts++;
      const res = PracticeCourse.checkReteachProblem(card.conceptId, selected);
      if (entry.firstOutcome === null) entry.firstOutcome = res.correct ? 'passed' : 'not-met';
      if (res.correct) {
        entry.lastOutcome = 'passed';
        freshResult.dataset.outcome = 'passed';
        const firstNote = entry.firstOutcome === 'passed' && entry.attempts === 1
          ? 'First-attempt pass'
          : entry.firstOutcome === 'passed'
            ? 'First attempt passed'
            : 'Passed on retry';
        entry.lastText = `Attempt ${entry.attempts} · Correct (${firstNote} — original task grade unchanged). ${res.explanation}`;
        freshResult.textContent = entry.lastText;
      } else {
        entry.lastOutcome = 'not-met';
        freshResult.dataset.outcome = 'not-met';
        entry.lastText = `Attempt ${entry.attempts} · Not quite. ${res.explanation} Try again or return to the task above.`;
        freshResult.textContent = entry.lastText;
      }
      current.reteachProgress.set(progressKey, entry);
    };

    tryBtn.onclick = () => {
      problemWrap.hidden = false;
      tryBtn.hidden = true;
      radios[0]?.focus?.();
    };

    problemWrap.append(fieldset, checkBtn, freshResult);
    box.append(label, heading, counterexample, note, tryBtn, problemWrap);
    box.hidden = false;
  }
  let lastFeedback = null;
  function clearFeedback() {
    lastFeedback = null;
    const result = $('result');
    result.textContent = '';
    delete result.dataset.outcome;
    $('assessment-feedback').replaceChildren();
    clearReteach();
    syncNextTaskButton(false);
  }
  const visible = element => !!element?.isConnected && !element.disabled && !element.closest('[hidden], [inert]');
  function focusFeedbackTarget(target) {
    current.view.revealSection?.(target);
    if (!visible(target)) return;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({ block: 'center' });
  }
  function addFeedbackAction(item, label, locate) {
    if (!visible(locate())) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = () => {
      if (operation || current.adapter.snapshot().busy) { notice('Wait for the current action to finish before using feedback to navigate.'); return; }
      focusFeedbackTarget(locate());
    };
    item.append(' ', button);
  }
  function addCriterionActions(item, target) {
    if (!target) return;
    for (const field of target.fields || []) {
      const route = lookup(contextFields, field);
      if (route) addFeedbackAction(item, `Go to ${route[1]}`, () => $('context-form').elements.namedItem(route[0]));
    }
    const list = lookup(recordLists, target.recordType);
    const record = () => [...($(list)?.children || [])].find(row =>
      row.dataset.recordId === target.recordId && (!row.dataset.recordType || row.dataset.recordType === target.recordType));
    if (list && target.recordId && visible(record())) {
      addFeedbackAction(item, `Go to ${target.recordType.replaceAll('_', ' ')} record`, record);
      return;
    }
    const section = lookup(sectionControls, target.section);
    if (section && !item.querySelector('button')) addFeedbackAction(item, `Go to ${section[1]}`, () => $(section[0]));
  }
  function criterionText(criterion) {
    const feedback = criterion.feedback;
    if (feedback?.kind === 'count') return `Only ${feedback.actual} of the ${feedback.required} required records qualify. Add or correct the records described in the task.`;
    if (feedback?.kind === 'findings') {
      const findings = Object.values(current.dto.readiness?.stages || {}).flatMap(stage => stage.findings || []);
      const guidance = feedback.codes.map(code => findings.find(finding => finding.code === code)?.nextAction).filter(Boolean);
      if (guidance.length) return [...new Set(guidance)].join(' ');
      return 'Review the findings in Readiness and traceability, then complete the task’s required checks.';
    }
    return lookup(reasonText, `${criterion.kind}:${feedback?.reason}`) || lookup(reasonText, feedback?.reason) ||
      'Review the task instructions and complete the remaining requirement before checking again.';
  }
  function showFeedback(assessments, all) {
    lastFeedback = { assessments, all };
    const { tasks, currentTaskId } = current.dto.lesson;
    const playground = current.dto.session.mode === 'playground';
    const total = assessments.length;
    const passed = assessments.filter(assessment => assessment.passed).length;
    const result = $('result');
    result.textContent = all ? `${passed} of ${total} tasks passed.` : passed ? 'Passed' : 'Not met yet';
    result.dataset.outcome = all
      ? (total > 0 && passed === total ? 'passed' : passed > 0 ? 'partial' : 'not-met')
      : (passed ? 'passed' : 'not-met');
    const entries = [];
    for (const assessment of assessments) {
      const task = tasks.find(item => item.id === assessment.taskId);
      if (!task || assessment.passed) continue;
      const activeTask = task.id === currentTaskId;
      const prefix = all ? `${task.title} — ` : '';
      for (const criterion of assessment.criteria.filter(item => item.status === 'not_met')) {
        const item = document.createElement('li');
        item.textContent = prefix + criterionText(criterion);
        if (activeTask) {
          addCriterionActions(item, criterion.target ?? { section: task.section });
          const taskProgress = current.dto.lesson.progress.find(p => p.taskId === assessment.taskId);
          if (!playground && !current.dto.lesson.unaidedEvaluation) {
            const hintBtn = document.createElement('button');
            hintBtn.type = 'button';
            hintBtn.className = 'bp-link';
            hintBtn.textContent = taskProgress && taskProgress.hintsUsed > 0 ? 'Show next local hint' : 'Show local hint';
            hintBtn.onclick = () => $('hint').click();
            item.append(' ', hintBtn);
            if (coach.available !== false && current.dto.session.scenarioId !== 'd-optional-ai' && !expired() && taskProgress?.totalAttempts > 0) {
              const explainBtn = document.createElement('button');
              explainBtn.type = 'button';
              explainBtn.className = 'bp-link';
              explainBtn.textContent = 'Explain this result';
              const binding = {
                taskId: assessment.taskId,
                criterionId: criterion.id,
                attemptIndex: taskProgress.totalAttempts,
                epoch: current.dto.session.epoch,
                evidenceGeneration: current.dto.session.coachEvidenceGen ?? current.dto.session.evidenceGen,
              };
              explainBtn.onclick = () => coach.explainCriterion?.(binding);
              item.append(' ', explainBtn);
            }
          }
        }
        entries.push(item);
      }
      if (assessment.failedAnchors.length) {
        const item = document.createElement('li');
        item.textContent = prefix + 'Review the task’s requirements for preserving existing records and links. Required starting evidence is missing or changed.';
        entries.push(item);
      }
      for (const question of assessment.questions.filter(item => item.status !== 'correct')) {
        const prompt = task.questions.find(item => item.id === question.id)?.prompt;
        if (!prompt) continue;
        const item = document.createElement('li');
        item.textContent = prefix + (question.status === 'unanswered' ? 'Answer the question: ' : 'Review your answer: ') + PracticeCourse.lessonText(prompt);
        if (question.status !== 'unanswered' && !current.dto.lesson.unaidedEvaluation) {
          const tips = {
            'c1-accepted': 'Check who has permission to act. Agreeing on scope and operating a system are separate decisions.',
            'c2-keep': 'The team needs to be able to trace a disagreement to both original accounts.',
            'c2-login': 'A recorded role is a statement about who spoke. Consider whether anyone verified that identity.',
            'c3-share': 'Check the recipient and whether the file contains private work or lesson progress.',
            'purpose-effect': 'A purpose gives reviewers a goal. It cannot grant approval or remove other open questions.',
            'c1-master': 'Think about which file retains the editable history across versions.',
            'c1-package': 'Compare the chosen audience and frozen version with the private working file.',
          };
          if (Object.hasOwn(tips, question.id)) item.textContent += ' ' + tips[question.id];
        }
        if (activeTask) addFeedbackAction(item, 'Go to question', () => {
          const group = [...$('questions').children].find(fieldset => fieldset.dataset.questionId === question.id);
          return group?.querySelector('input:checked') || group?.querySelector('input');
        });
        entries.push(item);
      }
    }
    $('assessment-feedback').replaceChildren(...entries);
    const activeAssessment = assessments.find(assessment => assessment.taskId === currentTaskId);
    const activeTaskObj = tasks.find(item => item.id === currentTaskId);
    renderReteach(activeAssessment, activeTaskObj);
    syncNextTaskButton(Boolean(activeAssessment?.passed));
  }
  async function action(name, extra = {}) {
    if (closed || !current || expired() || operation || failed || current.adapter.snapshot().busy || current.adapter.snapshot().blocked) return null;
    const active = current; operation = true; active.root.inert = true; syncPackage();
    try {
      if (name === 'check' || name === 'check-all') clearFeedback();
      const result = await request(`/api/practice/sessions/${active.id}/${name}`, name === 'keep-working' ? {} : { ...guards(), ...extra }, active.id);
      if (closed || current !== active) return null;
      if (expiryResponse(active, result)) return null;
      if (!result.ok || !result.body?.ok) { failed = true; notice('The operation failed or its outcome is uncertain. Your input is preserved; replace the session to continue.'); return null; }
      // Projection is a read-only worker result, not a lesson/session envelope.
      if (name === 'v1-projection') {
        if (typeof result.body.projection?.ok !== 'boolean' || !Array.isArray(result.body.roundTrips)) { failed = true; notice('The projection could not be read. Your input is preserved.'); return null; }
        return result.body;
      }
      const next = result.body.session; const previous = active.dto.session;
      if (!next || next.sessionId !== active.id || next.scenarioId !== previous.scenarioId || next.scenarioVersion !== previous.scenarioVersion || next.mode !== previous.mode || next.path !== previous.path || ['scenarioSchemaVersion', 'practiceSchemaVersion', 'curriculumVersion', 'graderVersion'].some(key => next[key] !== previous[key]) || next.revision !== previous.revision || next.epoch < previous.epoch || next.evidenceGen < previous.evidenceGen) { failed = true; notice('The session changed unexpectedly. Your input is preserved.'); return null; }
      const adopted = active.adapter.adoptLessonEnvelope(next);
      if ((next.epoch > previous.epoch || next.evidenceGen > previous.evidenceGen) && !adopted) { failed = true; notice('The session could not be synchronized. Your input is preserved.'); return null; }
      active.dto = { ...active.dto, ...result.body };
      if (name === 'check' || name === 'check-all') active.refreshResults = false;
      if (name === 'task' || (name !== 'hint' && (next.epoch !== previous.epoch || next.evidenceGen !== previous.evidenceGen))) clearFeedback();
      render(false);
      if (name === 'hint' && lastFeedback) showFeedback(lastFeedback.assessments, lastFeedback.all);
      adoptTiming(active, next, result.serverSampleAt);
      return result.body;
    } catch { failed = true; notice('The operation outcome is uncertain. Your input is preserved.'); return null; }
    finally { operation = false; active.root.inert = false; syncPackage(); }
  }
  async function persistAnswers() {
    if (!localDirty) return true;
    const version = localVersion; const taskId = current.dto.lesson.currentTaskId;
    const body = await action('answers', { taskId, answers: answers() });
    if (!body || localVersion !== version) return false;
    localDirty = false; render(false); return true;
  }
  const state = PracticeShellState.create({ fingerprint, needsConsent, current: () => current,
    open: async make => {
      const { body: dto, serverSampleAt } = await make();
      if (!dto?.ok || !dto.session?.sessionId) throw new Error('open failed');
      return { id: dto.session.sessionId, dto, serverSampleAt };
    },
    mount, adopt, release, hasPending: () => pending() > 0 || operation || failed || !current || expired() || current.adapter.snapshot().busy || !!current.adapter.snapshot().blocked,
    persistAnswers, save: async () => { const body = await action('save'); if (!body) return false; download(body.fileName, body.bytes); return true; }, reload: () => location.reload() });
  function download(name, bytes, type = 'application/json') { const url = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  function renderLegacyExports() {
    const exported = current?.dto.legacyExport;
    if (!exported || current.exportPreviewId !== exported.id || !exported.current) {
      if (current) { current.exportPreviews = {}; current.exportPreviewId = exported?.id; }
    }
    $('legacy-export-status').textContent = !exported ? 'Produce an export from the current document, then inspect all five artifacts.' : !exported.current ? 'Stale export after an edit. Regenerate and inspect all five artifacts again; stale downloads and credit are refused.' : `Current export: revision ${exported.revision}, covered digest ${exported.coveredDigest}. Inspected ${exported.inspected.length}/5. Export does not approve execution.`;
    $('legacy-export-results').replaceChildren(...(exported?.names || []).map(artifact => {
      const section = document.createElement('section'); const title = document.createElement('h4'); title.textContent = artifact;
      const inspect = document.createElement('button'); inspect.type = 'button'; inspect.textContent = `Inspect ${artifact}`; inspect.dataset.exportInspect = artifact; inspect.disabled = !exported.current;
      inspect.onclick = () => void legacyExportAction('inspect', artifact);
      const save = document.createElement('button'); save.type = 'button'; save.textContent = `Download ${artifact}`; save.dataset.exportDownload = artifact; save.disabled = !exported.current;
      save.onclick = () => void legacyExportAction('download', artifact);
      const preview = document.createElement('pre'); preview.dataset.exportPreview = artifact; preview.textContent = current.exportPreviews?.[artifact] || '';
      section.append(title, inspect, save, preview); return section;
    }));
  }
  async function legacyExportAction(mode, artifact) {
    if (!current || pending()) { notice('Submit or discard pending input before exporting or inspecting artifacts.'); return; }
    const active = current;
    if (!await persistAnswers() || current !== active) return;
    const exported = active.dto.legacyExport;
    if (mode !== 'generate' && !exported?.current) { notice('This export is stale. Regenerate and inspect all five again.'); return; }
    const body = await action('legacy-exports', { mode, ...(mode === 'generate' ? {} : { exportId: exported.id, artifact }) });
    if (!body || current !== active) return;
    if (mode === 'inspect') { active.exportPreviews[artifact] = body.preview.text; renderLegacyExports(); }
    if (mode === 'download') download(body.fileName, body.bytes);
  }
  $('produce-legacy-exports').onclick = () => void legacyExportAction('generate');
  const replacementRefused = 'Practice was not opened. Current work is unchanged; confirm replacement again if needed.';
  function clearAbandonedConsent() {
    if (state.isOpening()) return;
    state.invalidate();
    $('replace-consent').checked = false;
  }
  async function replace(make, failureMessage = () => replacementRefused) {
    if (operation || current?.adapter.snapshot().busy) {
      clearAbandonedConsent();
      notice('Wait for the current action to finish, then try again.');
      return false;
    }
    const opened = await state.replace(make);
    if (!state.hasConsent()) $('replace-consent').checked = false;
    notice(opened ? 'Practice opened.' : failureMessage());
    return opened;
  }
  async function startPractice(make) {
    const focused = document.activeElement;
    if (await replace(make) && document.activeElement === focused) $('task-title').focus();
  }
  function restoreFailure({ status, body }) {
    if (status === 413 || (body?.error === 'restore_rejected' && body.code === 'too_large')) return 'The selected file is too large to restore.';
    if (status === 422 && body?.error === 'restore_rejected') {
      if (body.code === 'wrong_format') return 'Choose a saved practice file (.squire-practice.json). Learning reports and other exports cannot be restored.';
      if (body.code === 'unsupported_version') return 'Open this practice file with the matching course version.';
      if (body.code === 'invalid_json') return 'The selected file contains invalid JSON. Choose a saved practice file.';
      return 'The selected file could not be validated. Choose a saved practice file.';
    }
    if (body?.error === 'session_capacity') return 'Save and close another practice session, then try Restore again.';
    if (body?.error === 'unaided_evaluation') return 'This unaided evaluation reopens only files saved during this launch, unchanged. Start the task here instead.';
    if (body?.error === 'compute_busy' || status === 408) return 'The practice server could not finish the restore. Try again.';
    return 'Restore failed. Check the practice server and try again.';
  }
  $('replace-consent').onchange = event => { if (event.target.checked) state.consent(); else state.invalidate(); };
  $('restore-file').addEventListener('cancel', clearAbandonedConsent);
  $('restore-file').addEventListener('change', event => { if (!event.target?.files?.length) clearAbandonedConsent(); });
  $('start-orientation').onclick = () => startModule({ id: 'd-orientation', version: 1 }, 'shared', false);
  $('start').onclick = () => void startPractice(() => request('/api/practice/sessions', { scenarioId: 'order-to-cash-discovery', path: 'discovery' }));
  $('playground').onclick = () => startModule({ id: 'order-to-cash-discovery', version: 1 }, 'discovery', true);
  $('restore').onclick = async () => {
    const picker = $('restore-file');
    const file = picker.files?.[0];
    if (!file) { clearAbandonedConsent(); notice('Choose a saved practice file to restore.'); picker.focus(); return; }
    let reason;
    const restored = await replace(async () => {
      const before = fingerprint();
      reason = 'The selected file could not be read. Choose it again.';
      const raw = await file.text();
      reason = undefined;
      if (fingerprint() !== before) throw new Error('input changed');
      reason = 'The practice server could not be reached. Try Restore again.';
      const response = await request('/api/practice/sessions', { restore: raw });
      reason = response.ok && response.body?.ok ? undefined : restoreFailure(response);
      return response;
    }, () => reason ? `${reason} Current work is unchanged.` : replacementRefused);
    if (restored && current && current.dto.session.mode !== 'playground') {
      const summary = current.dto.verification;
      const messages = ['Reopened.'];
      if (summary?.checked) {
        if (summary.passed === summary.checked) messages.push(summary.passed === 1
          ? '1 saved task still meets its requirements.' : summary.passed + ' saved tasks still meet their requirements.');
        else if (summary.checked === 1) messages.push('The saved task still needs work.');
        else messages.push(summary.passed + ' of ' + summary.checked + ' saved tasks still meet their requirements.');
      }
      if (summary?.recheck) messages.push('Run the checks again for ' + summary.recheck + ' ' + (summary.recheck === 1 ? 'task that needs' : 'tasks that need') + ' fresh session evidence.');
      else if (summary?.checked) messages.push(summary.checked === 1 ? 'Check it again to count it in this session.' : 'Check them again to count them in this session.');
      else messages.push(summary ? 'No saved answers or attempts yet.' : 'Check your work to count it in this session.');
      $('restored-note').textContent = messages.join(' ');
      current.refreshResults = true;
      render(false);
    }
    if (restored && current) jumpTo($('task-title'));
  };
  $('answers').oninput = () => { localDirty = true; localVersion++; state.invalidate(); $('replace-consent').checked = false; clearFeedback(); };
  $('answers').onsubmit = event => event.preventDefault();
  async function selectTask(taskId, options = {}) { if (!await persistAnswers()) return; const body = await action('task', { taskId }); if (body) { localDirty = false; render(true); $('solution').replaceChildren(); if (options.focusHeading && current?.dto.lesson.currentTaskId === taskId) $('task-title').focus(); } }
  $('hint').onclick = () => void (async () => { const body = await action('hint', { taskId: current.dto.lesson.currentTaskId }); if (body) render(false); })();
  $('reveal').onclick = () => void (async () => { const body = await action('reveal', { taskId: current.dto.lesson.currentTaskId }); if (body) { $('solution').replaceChildren(...body.solution.steps.map(step => { const li = document.createElement('li'); li.textContent = PracticeCourse.lessonText(step); return li; })); render(false); } })();
  $('run-mappings').onclick = () => void (async () => {
    if (!current || pending()) { notice('Submit or discard workbench input before testing mappings.'); return; }
    const mappingIds = (current.adapter.snapshot().document?.technical?.mappings || []).map(item => item.id);
    if (!mappingIds.length) { notice('There are no mappings to test.'); return; }
    const body = await action('test-mappings', { mappingIds });
    if (body) {
      $('mapping-results').textContent = JSON.stringify({ results: body.results, contractValidation: body.contractValidation }, null, 2);
      $('mapping-results-raw').hidden = false;
      $('mapping-results-raw').open = false;
      if (window.WorkbenchView?.renderMappingDiagnostics) {
        window.WorkbenchView.renderMappingDiagnostics($('mapping-diagnostics'), {
          document: current.adapter.snapshot().document,
          technicalChecks: body.results,
          contractValidation: body.contractValidation,
          onInspectField: (mappingId, fieldIndex, fieldName) => {
            showWorkspace(true, false);
            current.view?.inspectMappingField?.(mappingId, fieldIndex, fieldName);
          },
          onInspectExample: (mappingId, exampleIndex) => {
            showWorkspace(true, false);
            current.view?.inspectMappingExample?.(mappingId, exampleIndex);
          },
        });
      }
      render(false);
    }
  })();
  $('project-v1').onclick = () => void (async () => {
    if (!current || current.dto.session.scenarioSchemaVersion !== 2 || !current.dto.lesson.visible.commands.includes('v1Projection')) return;
    if (pending()) { notice('Submit or discard workbench input before inspecting the v1 projection.'); return; }
    $('projection-result').textContent = '';
    const body = await action('v1-projection');
    if (body) $('projection-result').textContent = JSON.stringify({ projection: body.projection, roundTrips: body.roundTrips }, null, 2);
  })();
  let checking = false;
  async function runCheck(name) {
    if (checking || operation || !current) return;
    const active = current;
    checking = true;
    const status = $('check-status');
    status.hidden = true;
    try {
      if (!await persistAnswers()) {
        if (current === active) {
          status.textContent = failed
            ? 'No check was recorded. Your answers are still here. Copy them before replacing the session.'
            : 'No check was recorded. Review your answers and try again.';
          status.hidden = false;
        }
        return;
      }
      if (current !== active) return;
      const version = localVersion;
      const all = name === 'check-all';
      const extra = all ? {} : { taskId: current.dto.lesson.currentTaskId, answers: answers() };
      const body = await action(name, extra);
      if (body && localVersion === version) showFeedback(all ? body.assessments : [body.assessment], all);
    } finally { checking = false; }
  }
  for (const name of ['check', 'check-all']) $(name).onclick = () => void runCheck(name);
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
  function clearPracticePackage() {
    $('package-result').replaceChildren();
    $('package-audience-banner').textContent = '';
    const zipButton = $('download-package-zip');
    zipButton.hidden = true;
    zipButton.onclick = null;
  }
  let earlierChoice = null;
  function syncPackage(confirmEarlier = false) {
    if (!current) return false;
    const state = current.adapter.snapshot();
    const rows = state.document?.history?.baselines || [];
    const selected = rows.find(row => row.id === $('baseline').value);
    const audience = $('audience').value;
    const stale = selected && (selected !== rows.at(-1) || WorkbenchView.changedSections(state.document, selected).length);
    const key = JSON.stringify([current.id, state.revision, selected?.id, audience]);
    const reason = !current.dto.lesson.visible.commands.includes('packages') ? 'Not part of this lesson.'
      : !selected ? 'Freeze a baseline before generating a package.'
        : !['external_review', 'internal_full'].includes(audience) ? 'Choose who will receive this package.'
          : expired() || failed || operation || state.busy || state.blocked ? 'Finish the current action and check the session before generating.' : '';
    if (confirmEarlier && stale && !reason) earlierChoice = key;
    const needsChoice = Boolean(stale && earlierChoice !== key);
    $('package-earlier').hidden = Boolean(reason || !needsChoice);
    $('package-reason').textContent = reason || (needsChoice ? 'Review this earlier version or freeze an updated baseline.' : stale ? 'Earlier version chosen. Later changes are excluded.' : '');
    $('package').disabled = Boolean(reason || needsChoice);
    $('package').setAttribute('aria-describedby', 'package-reason');
    return !$('package').disabled;
  }
  $('package-earlier').onclick = () => syncPackage(true);
  for (const id of ['audience', 'baseline']) $(id).addEventListener('change', () => {
    packageRequestSeq++; earlierChoice = null; clearPracticePackage(); syncPackage();
  });
  $('package').onclick = () => void (async () => {
    if (!syncPackage()) return;
    const reqSession = current;
    const seq = ++packageRequestSeq;
    const baselineId = $('baseline').value;
    const audience = $('audience').value;
    if (!['internal_full', 'external_review'].includes(audience)) {
      clearPracticePackage();
      notice('Choose who will receive this package before generating.');
      $('audience').focus();
      return;
    }
    const body = await action('packages', { baselineId, audience });
    if (seq !== packageRequestSeq || current !== reqSession || $('baseline').value !== baselineId || $('audience').value !== audience) return;
    if (!body) {
      clearPracticePackage();
      return;
    }
    if (!manifestsMatch(body.manifest, body.artifacts?.['package-manifest.json'], audience)) {
      clearPracticePackage();
      notice('Package response audience did not match the selected recipient.');
      return;
    }
    $('package-result').replaceChildren(...Object.entries(body.artifacts).map(([name, content]) => { const button = document.createElement('button'); button.textContent = `Download ${name}`; button.onclick = () => download(name, content); return button; }));
    const audienceLabel = audience === 'external_review' ? 'External review' : 'Internal';
    const ref = body.manifest.baselineRef;
    const baselines = current?.adapter?.snapshot?.()?.document?.history?.baselines ?? [];
    const baselineIndex = ref ? baselines.findIndex(b => b.id === ref || b.externalRef === ref) : -1;
    const baselineLabel = baselineIndex >= 0 ? `Baseline ${baselineIndex + 1}` : ref;
    $('package-audience-banner').textContent = baselineLabel ? `Generated for: ${audienceLabel} (${baselineLabel})` : `Generated for: ${audienceLabel}`;
    const zipButton = $('download-package-zip');
    const zipName = window.WorkbenchView?.packageZipName?.(body.manifest.audience, body.manifest.baselineRef);
    if (window.WorkbenchView?.buildStoredZip && zipName) {
      zipButton.hidden = false;
      zipButton.onclick = () => download(zipName, window.WorkbenchView.buildStoredZip(body.artifacts), 'application/zip');
    } else {
      zipButton.hidden = true;
      zipButton.onclick = null;
    }
    render(false);
  })();
  function syncSave() {
    // An expired session uses this button to explain recovery without downloading.
    $('save').disabled = !expired() && !$('save-ack').checked;
  }
  $('save-ack').addEventListener('change', syncSave);
  $('save').onclick = () => void (async () => {
    if (!expired() && !$('save-ack').checked) { notice('Confirm that submitted text is included.'); return; }
    const saved = !expired() && await state.save();
    if (expired()) $('save-recovery').textContent = 'This session has expired. Restore a previously saved practice file or start again.';
    else notice(saved ? 'Practice file downloaded.' : 'Submit or discard workbench input and check your answers before saving.');
  })();
  keepWorking.onclick = () => void (async () => {
    if (!current || expired()) return;
    const active = current;
    const snapshot = current.adapter.snapshot();
    if (operation || snapshot.busy) { notice('Wait for the current action to finish before keeping the session open.'); return; }
    if (failed || snapshot.blocked) { notice('Restore a practice file or start again to recover this session.'); return; }
    const previousFocus = recentFocus;
    const hadFocus = document.activeElement === keepWorking;
    if (await action('keep-working') && current === active && active.retention?.phase === 'ready') {
      retentionStatus.textContent = 'The session was extended. You can keep working.';
      if (hadFocus && [keepWorking, retentionStatus, document.body].includes(document.activeElement)) {
        (visible(previousFocus) ? previousFocus : retentionStatus).focus();
      }
    }
  })();
  $('report').onclick = () => void (async () => { if (!await persistAnswers()) return; const body = await action('report'); if (body) download(body.fileName, body.bytes); })();
  $('discard').onclick = () => { if (!current || operation || current.adapter.snapshot().busy || !pending() || !window.confirm('Discard all unsubmitted workbench input?')) return; current.adapter.discardPending(); current.view?.cancelRowEdit?.(); current.forms.clear(); current.inputVersion++; current.root.querySelectorAll('form').forEach(form => form.reset()); current.view.render(); render(false); };
  for (const mode of ['task', 'course']) $(`reset-${mode}`).onclick = () => void (async () => {
    if (!current || expired() || operation || failed || current.adapter.snapshot().busy || current.adapter.snapshot().blocked) return;
    const message = pending() || localDirty
      ? `Reset ${mode}? Continuing will discard unsubmitted Workbench input and unsaved lesson answers. Submitted changes since the ${mode} began may be lost.`
      : `Reset ${mode}? Submitted changes may be lost.`;
    if (!window.confirm(message)) return;
    updateRetention(current);
    if (expired()) return;
    const active = current; const version = localVersion; operation = true; active.root.inert = true;
    try {
      const response = await request(`/api/practice/sessions/${active.id}/reset`, { ...guards(), mode, confirm: true }, active.id);
      if (expiryResponse(active, response)) return;
      if (closed || !response.ok || !response.body?.ok || current !== active || localVersion !== version) { failed = true; notice('Reset failed or input changed; the displayed draft is preserved.'); return; }
      const candidate = mount({ id: active.id, dto: response.body, serverSampleAt: response.serverSampleAt });
      try { adopt(candidate); } catch (error) { candidate.view.unmount(); candidate.adapter.dispose(); throw error; }
      active.unsubscribe(); active.view.unmount(); active.adapter.dispose(); notice('Practice reset.');
    } catch { failed = true; notice('Reset could not be refreshed. The displayed draft is preserved.'); }
    finally { operation = false; active.root.inert = false; }
  })();
  window.addEventListener('pagehide', () => { closed = true; coach.update(null); clearTimeout(retentionTimer); state.pagehide(current); }); window.addEventListener('pageshow', event => state.pageshow(event.persisted));
})();
