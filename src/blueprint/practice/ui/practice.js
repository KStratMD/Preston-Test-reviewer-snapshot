/* global WorkbenchPracticeAdapter, WorkbenchView, PracticeShellState, PracticeCourse, document, window, location */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const token = document.querySelector('meta[name="practice-token"]').content;
  const template = $('workbench').cloneNode(true);
  let current = null; let localVersion = 0; let localDirty = false; let operation = false; let failed = false; let closed = false;
  let activityKey = ''; let mountedActivities = [];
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
  const pending = () => current ? Object.keys(current.adapter.snapshot().pending).length + current.forms.size : 0;
  const fingerprint = () => JSON.stringify([localVersion, localDirty, current?.id, current?.dto.session, current?.inputVersion, current?.adapter.snapshot().pendingVersion, current?.adapter.snapshot().busy, operation, failed]);
  const needsConsent = () => !!current && (localDirty || pending() > 0 || current.dto.session.dirty || failed || expired());
  const guards = () => ({ expectedRevision: current.dto.session.revision, expectedEpoch: current.dto.session.epoch });
  const stickyRetention = () => window.getComputedStyle(practiceHeader).position === 'sticky';
  function uncoverFocus(element) {
    if (!visible(element) || element === document.body || practiceHeader.contains(element) || !stickyRetention()) return;
    const header = practiceHeader.getBoundingClientRect();
    const focused = element.getBoundingClientRect();
    if (header.top < focused.bottom && focused.top < header.bottom) element.scrollIntoView({ block: 'center' });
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
    uncoverFocus(event.target);
  });
  function hideUnsupported(root, dto) {
    if (dto.session.scenarioSchemaVersion === 2) {
      root.querySelector('[aria-labelledby="technical-heading"]').hidden = !dto.lesson.visible.sections.includes('section-technical');
      root.querySelector('#acceptance-form').hidden = !dto.lesson.visible.commands.includes('acceptance');
      return;
    }
    root.querySelector('[aria-labelledby="technical-heading"]').hidden = true;
    for (const selector of ['#acceptance-form', '[data-section="condition"]', '[data-section="revoke"]', '[data-section="profile"]', '[data-section="testtrace"]', '[data-section="importDisposition"]', '[data-section="supersede"]']) root.querySelector(selector).hidden = true;
  }
  function mount(candidate) {
    const root = template.cloneNode(true); hideUnsupported(root, candidate.dto);
    const checkLink = document.createElement('a');
    checkLink.id = 'context-check-link';
    checkLink.href = '#check';
    checkLink.textContent = 'Go to Check task';
    checkLink.onclick = event => {
      event.preventDefault();
      focusFeedbackTarget($('check'));
    };
    root.querySelector('#context-form').insertAdjacentElement('afterend', checkLink);
    const id = candidate.id;
    const adapter = WorkbenchPracticeAdapter.create({ token, sessionId: id, initial: candidate.dto, transport: async (path, init) => {
      if (current === candidate && expired(candidate)) return { ok: false, status: 404, body: { ok: false, error: 'unknown_session' } };
      const result = await transport(path, init);
      if (!expiryResponse(candidate, result) && current === candidate && result.ok && result.body?.ok && result.body.session?.sessionId === id && result.body.session.revision === candidate.dto.session.revision + 1 && result.body.session.epoch === candidate.dto.session.epoch + 1) {
        candidate.pendingResponse = result;
      }
      return result;
    } });
    try {
      const view = WorkbenchView.mount(root, adapter, {
        statusElement: root.querySelector('[data-workbench-status]'),
        formatSuccessMessage: message => message.replace('The engagement is unsaved.', 'Save a practice file to keep your changes.'),
        acceptanceLabel: 'Recorded external acceptance \u2014 not authenticated by this application',
      });
      candidate.root = root; candidate.adapter = adapter; candidate.view = view; candidate.forms = new Map(); candidate.inputVersion = 0;
      let submitted = null; let revision = adapter.snapshot().revision;
      const track = event => { const form = event.target.closest('form'); if (form && root.contains(form)) { candidate.forms.set(form, ++candidate.inputVersion); if (current === candidate) $('pending').textContent = 'Unsubmitted workbench input must be submitted or discarded before saving.'; } };
      root.addEventListener('input', track, true); root.addEventListener('change', track, true);
      root.addEventListener('submit', event => { const form = event.target; const attempt = { form, version: candidate.forms.get(form), started: false }; submitted = attempt; setTimeout(() => { if (submitted === attempt && !attempt.started) submitted = null; }, 0); }, true);
      candidate.unsubscribe = adapter.subscribe(snapshot => {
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
        if (submitted && snapshot.busy) submitted.started = true;
        if (snapshot.revision !== revision && submitted?.started && candidate.forms.get(submitted.form) === submitted.version) candidate.forms.delete(submitted.form);
        if (submitted?.started && !snapshot.busy) submitted = null;
        revision = snapshot.revision;
        if (current === candidate) $('pending').textContent = pending() ? 'Unsubmitted workbench input must be submitted or discarded before saving.' : '';
      });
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
    try {
      current = candidate; localDirty = false; localVersion++; failed = false;
      activityKey = ''; $('practice').hidden = false; render(true); $('replace-consent').checked = false;
      $('solution').replaceChildren(); $('package-result').replaceChildren(); clearFeedback();
      $('mapping-results').textContent = '';
      $('projection-result').textContent = '';
    } catch (error) {
      candidate.root.replaceWith(oldRoot); current = old; localDirty = previousDirty; localVersion = previousVersion; failed = previousFailed;
      $('practice').hidden = !old; throw error;
    }
    adoptTiming(candidate, candidate.dto.session, candidate.serverSampleAt);
  }
  function answers() {
    const choices = {}; $('questions').querySelectorAll('input:checked').forEach(input => { choices[input.name] = input.value; });
    const reflection = $('reflection').value; return reflection ? { choices, reflection } : { choices };
  }
  function render(force) {
    if (!current) return;
    $('practice').dataset.scenarioId = current.dto.session.scenarioId;
    $('practice').dataset.revision = String(current.dto.session.revision);
    $('practice').dataset.epoch = String(current.dto.session.epoch);
    $('practice').dataset.evidenceGen = String(current.dto.session.evidenceGen);
    const playground = current.dto.session.mode === 'playground';
    $('practice-mode').textContent = playground ? 'Playground - ungraded. Save this draft explicitly in its own playground file. No completion credit or learning report.' : current.dto.lesson.mode === 'simulation' ? 'Fixture-only simulation - synthetic events. No connection, trusted verification or execution authority.' : 'Guided practice - local synthetic work';
    for (const id of ['check', 'check-all', 'report', 'context-check-link']) $(id).hidden = playground;
    $('save').textContent = playground ? 'Save playground draft' : 'Save practice file';
    const lesson = current.dto.lesson; const task = lesson.tasks.find(item => item.id === lesson.currentTaskId);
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
            if (current !== active || pending() || localDirty) { notice('Submit or discard pending input before running a fixture.'); return null; }
            const body = await action('simulation', input); return body?.simulation || null;
          } }));
      }
      $('simulation-panel').hidden = mountedActivities.length === 0;
    }
    const progress = lesson.progress.find(item => item.taskId === task.id);
    const currency = !playground && progress.current === 'stale' ? 'Your previous check is out of date. Check this task again.' : '';
    if ($('assessment-currency').textContent !== currency) $('assessment-currency').textContent = currency;
    $('assistance').textContent = progress.assisted ? 'Solution revealed - assisted practice.' : '';
    $('run-mappings').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('testMappings');
    $('projection-panel').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('v1Projection');
    $('legacy-export-panel').hidden = current.dto.session.scenarioSchemaVersion !== 2 || !lesson.visible.commands.includes('legacyExports');
    renderLegacyExports();
    $('tasks').replaceChildren(...lesson.tasks.map(item => { const li = document.createElement('li'); const button = document.createElement('button'); button.type = 'button'; button.dataset.taskId = item.id; button.textContent = item.title; button.onclick = () => void selectTask(item.id); li.append(button); return li; }));
    $('task-title').textContent = task.title; $('objective').textContent = task.objective;
    $('instructions').replaceChildren(...task.instructions.map(value => { const li = document.createElement('li'); li.textContent = value; return li; }));
    if (force || !localDirty) {
      $('questions').replaceChildren(...task.questions.map(question => { const group = document.createElement('fieldset'); group.dataset.questionId = question.id; const legend = document.createElement('legend'); legend.textContent = question.prompt; group.append(legend); for (const choice of question.choices) { const label = document.createElement('label'); const input = document.createElement('input'); input.type = 'radio'; input.name = question.id; input.value = choice.id; input.checked = progress.answers.choices[question.id] === choice.id; label.append(input, document.createTextNode(choice.text)); group.append(label); } return group; }));
      $('reflection').value = progress.answers.reflection || ''; $('reflection-label').textContent = task.reflectionPrompt;
    }
    $('hints').replaceChildren(...progress.hints.map(value => { const li = document.createElement('li'); li.textContent = value; return li; }));
    $('pending').textContent = pending() ? 'Unsubmitted workbench input must be submitted or discarded before saving.' : '';
    const baselines = current.adapter.snapshot().document?.history?.baselines || [];
    $('baseline').replaceChildren(...baselines.map(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = item.id; return option; }));
  }
  function clearFeedback() {
    $('result').textContent = '';
    $('assessment-feedback').replaceChildren();
  }
  const visible = element => !!element?.isConnected && !element.disabled && !element.closest('[hidden], [inert]');
  function focusFeedbackTarget(target) {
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
    const { tasks, currentTaskId } = current.dto.lesson;
    const passed = assessments.filter(assessment => assessment.passed).length;
    $('result').textContent = all ? `${passed} of ${assessments.length} tasks passed.` : passed ? 'Passed' : 'Not met yet';
    const entries = [];
    for (const assessment of assessments) {
      const task = tasks.find(item => item.id === assessment.taskId);
      if (!task || assessment.passed) continue;
      const activeTask = task.id === currentTaskId;
      const prefix = all ? `${task.title} — ` : '';
      for (const criterion of assessment.criteria.filter(item => item.status === 'not_met')) {
        const item = document.createElement('li');
        item.textContent = prefix + criterionText(criterion);
        if (activeTask) addCriterionActions(item, criterion.target ?? { section: task.section });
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
        item.textContent = prefix + (question.status === 'unanswered' ? 'Answer the question: ' : 'Review your answer: ') + prompt;
        if (activeTask) addFeedbackAction(item, 'Go to question', () => {
          const group = [...$('questions').children].find(fieldset => fieldset.dataset.questionId === question.id);
          return group?.querySelector('input:checked') || group?.querySelector('input');
        });
        entries.push(item);
      }
    }
    $('assessment-feedback').replaceChildren(...entries);
  }
  async function action(name, extra = {}) {
    if (closed || !current || expired() || operation || failed || current.adapter.snapshot().busy || current.adapter.snapshot().blocked) return null;
    const active = current; operation = true; active.root.inert = true;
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
      if (name === 'task' || next.epoch !== previous.epoch || next.evidenceGen !== previous.evidenceGen) clearFeedback();
      render(false);
      adoptTiming(active, next, result.serverSampleAt);
      return result.body;
    } catch { failed = true; notice('The operation outcome is uncertain. Your input is preserved.'); return null; }
    finally { operation = false; active.root.inert = false; }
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
  function download(name, bytes) { const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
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
    if (!current || pending() || localDirty) { notice('Submit or discard pending input and save answers before exporting or inspecting artifacts.'); return; }
    const active = current; const exported = active.dto.legacyExport;
    if (mode !== 'generate' && !exported?.current) { notice('This export is stale. Regenerate and inspect all five again.'); return; }
    const body = await action('legacy-exports', { mode, ...(mode === 'generate' ? {} : { exportId: exported.id, artifact }) });
    if (!body || current !== active) return;
    if (mode === 'inspect') { active.exportPreviews[artifact] = body.preview.text; renderLegacyExports(); }
    if (mode === 'download') download(body.fileName, body.bytes);
  }
  $('produce-legacy-exports').onclick = () => void legacyExportAction('generate');
  const replacementRefused = 'Practice was not opened. Current work is unchanged; confirm replacement again if needed.';
  async function replace(make, failureMessage = () => replacementRefused) {
    if (operation || current?.adapter.snapshot().busy) {
      notice('Wait for the current action to finish, then try again.');
      return false;
    }
    const opened = await state.replace(make);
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
    if (body?.error === 'compute_busy' || status === 408) return 'The practice server could not finish the restore. Try again.';
    return 'Restore failed. Check the practice server and try again.';
  }
  $('replace-consent').onchange = event => { if (event.target.checked) state.consent(); else state.invalidate(); };
  $('start').onclick = () => void startPractice(() => request('/api/practice/sessions', { scenarioId: 'order-to-cash-discovery', path: 'discovery' }));
  $('playground').onclick = () => startModule({ id: 'order-to-cash-discovery', version: 1 }, 'discovery', true);
  $('restore').onclick = async () => {
    const picker = $('restore-file');
    const file = picker.files[0];
    if (!file) { notice('Choose a saved practice file to restore.'); picker.focus(); return; }
    const before = fingerprint();
    let reason;
    await replace(async () => {
      reason = 'The selected file could not be read. Choose it again.';
      const raw = await file.text();
      reason = undefined;
      if (fingerprint() !== before) throw new Error('input changed');
      reason = 'The practice server could not be reached. Try Restore again.';
      const response = await request('/api/practice/sessions', { restore: raw });
      reason = response.ok && response.body?.ok ? undefined : restoreFailure(response);
      return response;
    }, () => reason ? `${reason} Current work is unchanged.` : replacementRefused);
  };
  $('answers').oninput = () => { localDirty = true; localVersion++; state.invalidate(); $('replace-consent').checked = false; clearFeedback(); };
  $('answers').onsubmit = event => { event.preventDefault(); void persistAnswers(); };
  async function selectTask(taskId) { if (!await persistAnswers()) return; const body = await action('task', { taskId }); if (body) { localDirty = false; render(true); $('solution').replaceChildren(); } }
  $('hint').onclick = () => void (async () => { const body = await action('hint', { taskId: current.dto.lesson.currentTaskId }); if (body) render(false); })();
  $('reveal').onclick = () => void (async () => { const body = await action('reveal', { taskId: current.dto.lesson.currentTaskId }); if (body) { $('solution').replaceChildren(...body.solution.steps.map(step => { const li = document.createElement('li'); li.textContent = step; return li; })); render(false); } })();
  $('run-mappings').onclick = () => void (async () => {
    if (!current || pending()) { notice('Submit or discard workbench input before testing mappings.'); return; }
    const mappingIds = (current.adapter.snapshot().document?.technical?.mappings || []).map(item => item.id);
    if (!mappingIds.length) { notice('There are no mappings to test.'); return; }
    const body = await action('test-mappings', { mappingIds });
    if (body) { $('mapping-results').textContent = JSON.stringify({ results: body.results, contractValidation: body.contractValidation }, null, 2); render(false); }
  })();
  $('project-v1').onclick = () => void (async () => {
    if (!current || current.dto.session.scenarioSchemaVersion !== 2 || !current.dto.lesson.visible.commands.includes('v1Projection')) return;
    if (pending()) { notice('Submit or discard workbench input before inspecting the v1 projection.'); return; }
    $('projection-result').textContent = '';
    const body = await action('v1-projection');
    if (body) $('projection-result').textContent = JSON.stringify({ projection: body.projection, roundTrips: body.roundTrips }, null, 2);
  })();
  for (const name of ['check', 'check-all']) $(name).onclick = () => void (async () => {
    if (!await persistAnswers()) return;
    const version = localVersion;
    const all = name === 'check-all';
    const extra = all ? {} : { taskId: current.dto.lesson.currentTaskId, answers: answers() };
    const body = await action(name, extra);
    if (body && localVersion === version) showFeedback(all ? body.assessments : [body.assessment], all);
  })();
  $('package').onclick = () => void (async () => { const body = await action('packages', { baselineId: $('baseline').value, audience: $('audience').value }); if (body) { $('package-result').replaceChildren(...Object.entries(body.artifacts).map(([name, content]) => { const button = document.createElement('button'); button.textContent = `Download ${name}`; button.onclick = () => download(name, content); return button; })); render(false); } })();
  $('save').onclick = () => void (async () => {
    if (!expired() && !$('save-ack').checked) { notice('Confirm that submitted text is included.'); return; }
    const saved = !expired() && await state.save();
    if (expired()) $('save-recovery').textContent = 'This session has expired. Restore a previously saved practice file or start again.';
    else notice(saved ? 'Practice file downloaded.' : 'Submit or discard workbench input and save answers before saving.');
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
  $('discard').onclick = () => { if (!current || operation || current.adapter.snapshot().busy || !pending() || !window.confirm('Discard all unsubmitted workbench input?')) return; current.adapter.discardPending(); current.forms.clear(); current.inputVersion++; current.root.querySelectorAll('form').forEach(form => form.reset()); current.view.render(); render(false); };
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
  window.addEventListener('pagehide', () => { closed = true; clearTimeout(retentionTimer); state.pagehide(current); }); window.addEventListener('pageshow', event => state.pageshow(event.persisted));
})();
