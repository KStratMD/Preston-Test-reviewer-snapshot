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
  const authoring = window.WorkbenchView.mount(authoringRoot, adapter, { statusElement: status });
  readinessRoot.addEventListener('workbench-repair', () => openRepair());
  readinessRoot.addEventListener('workbench-navigation', () => render());
  let questionBank = []; let bankSession = null;
  const repairPaths=['context.customerRef','context.title','context.purpose','context.responsibleStaffRole','context.deliveryProcess','context.currentProcess','discovery.interviewNotes','technical.operatingNotes'];
  const repairPanel=document.getElementById('repair-panel'), repairPath=document.getElementById('repair-path'), repairValue=document.getElementById('repair-value'), repairPreview=document.getElementById('repair-preview'), repairMessage=document.getElementById('repair-message');
  let repairReview=null;
  const repairMessages={repair_credential_literal:'Repair cannot preview or send a value containing the current session credentials.',repair_lone_surrogate:'Repair cannot preview or send an unpaired UTF-16 surrogate.',repair_content_not_smaller:'Enter a shorter value of at most 20,000 UTF-16 code units.',repair_original_field_invalid:'The original field is unavailable for repair.',repair_field_changed:'The field changed; please review again.',session_changed:'The session changed, please review again.',mutation_epoch_changed:'The session changed, please review again.',repair_in_flight:'Another operation is in progress; please review again.',repair_blocker_present:'Review and clear existing evidence or cancel the staged save or import before repair.',repair_not_needed:'This document no longer needs repair.',repair_measurement_unavailable:'The document size could not be measured.',repair_original_too_large:'The current document cannot be measured within the admission limit.',repair_representation_too_large:'The resulting document exceeds the admission limit.',repair_whole_grew:'The resulting document grew and was not applied.',repair_no_content_change:'The value did not change.',repair_operation_not_allowed:'This field cannot be repaired.',repair_field_too_long:'The replacement exceeds 20,000 UTF-16 code units.',repair_digest_unavailable:'The browser could not calculate the repair digest.',repair_uncertain:'The repair outcome is uncertain. Check the session; your input was kept.'};
  function closePreview() {life.invalidateRepairPreview();repairReview=null;repairPreview.hidden=true;document.getElementById('repair-before').textContent='';document.getElementById('repair-after').textContent='';}
  function openRepair() {
    const doc=life.state().document;if(!doc)return;
    const list=document.getElementById('repair-fields');list.replaceChildren();repairPath.replaceChildren();
    for(const path of repairPaths){const [section,field]=path.split('.');const value=doc[section]?.[field];const item=document.createElement('li');item.textContent=`${path}: ${typeof value==='string' ? `${value.length} UTF-16 code units` : 'unavailable'}`;list.append(item);const option=document.createElement('option');option.value=path;option.textContent=path;repairPath.append(option);}
    const sort=value=>Array.isArray(value)?value.map(sort):value && typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sort(value[key])])):value;
    try {const formatted=JSON.stringify(sort({...doc,revision:{...doc.revision,savedAt:'2000-01-01T00:00:00.000Z'}}),null,2)+'\n';document.getElementById('repair-size').textContent=`Measured current formatted size: ${new TextEncoder().encode(formatted).length} bytes.`;}catch{document.getElementById('repair-size').textContent='Current formatted size unavailable.';}
    closePreview();repairMessage.textContent='';repairPanel.hidden=false;
  }
  repairValue.addEventListener('input',()=>{life.setPending('repair.value',repairValue.value);closePreview();});
  repairPath.addEventListener('change',closePreview);
  document.getElementById('repair-preview-button').addEventListener('click',()=>{closePreview();if(life.state().pending['repair.value']!==repairValue.value)life.setPending('repair.value',repairValue.value);const result=life.previewRepair(repairPath.value,repairValue.value);if(!result.ok){repairMessage.textContent=repairMessages[result.error] ?? 'Repair cannot be previewed.';return;}repairReview=result;document.getElementById('repair-before').textContent=result.old;document.getElementById('repair-after').textContent=result.value;repairPreview.hidden=false;repairMessage.textContent='Review both complete values before confirming.';});
  document.getElementById('repair-cancel').addEventListener('click',()=>{closePreview();repairPanel.hidden=true;repairMessage.textContent='';});
  document.getElementById('repair-confirm').addEventListener('click',async()=>{const reviewed=repairReview;if(!reviewed)return;repairReview=null;repairPreview.hidden=true;document.getElementById('repair-before').textContent='';document.getElementById('repair-after').textContent='';const result=await life.confirmRepair(reviewed);repairMessage.textContent=result.ok?'Repair applied. The engagement is unsaved.':repairMessages[result.error] ?? 'Repair was refused. Your input was kept.';if(result.ok){repairPanel.hidden=true;status.textContent=repairMessage.textContent;render();}});
  const createForm = document.getElementById('create-form');
  const contextForm = document.getElementById('context-form');
  const section = document.getElementById('context-section');
  const confirmSave = document.getElementById('confirm-save');
  const cancelSave = document.getElementById('cancel-save');
  const retryCleanup = document.getElementById('retry-cleanup');
  const switchSession = document.getElementById('switch-session');
  const importFile = document.getElementById('import-file');
  const importResult = document.getElementById('import-result');
  const importButtons = ['cancel-import','replace-import','new-import'].map(id => document.getElementById(id));
  const sectionForms = [...authoringRoot.querySelectorAll('form[data-section]')];
  const acceptanceForm = document.getElementById('acceptance-form');
  const allControls = () => [...createForm.elements, ...contextForm.elements, ...acceptanceForm.elements, ...sectionForms.flatMap(form => [...form.elements])];
  const artifactSelect = document.getElementById('package-artifact');
  let artifacts = null; let packageSession = null; let mappingSession = null;
  let createPending = false; let warningTimer; let evidenceReviewGuard = null; let largeReviewJob = null; let largeReviewTicket = null; let largeReviewIndex = 0; let recoveryIsBlocked = false;
  const recoveryBlocked = state => state.creationUncertain || state.unlocatedSessionPossible || ((state.mutationUncertain || state.saveUncertain || state.releaseUncertain) && !state.recoveryFenced);
  function updateWarning() {
    window.clearTimeout(warningTimer); const state = life.state(); const target = document.getElementById('idle-warning');
    if (!state.session) { target.textContent = ''; return; }
    const messages=[];if(state.warningInMs !== null && state.warningInMs <= 0) messages.push('This session may expire soon. Save your work or choose Keep working.');if(state.parkedWarningInMs !== null && state.parkedWarningInMs <= 0) messages.push('The other open session may expire soon. Switch to it to save or choose Keep working.');target.textContent=messages.length ? `${messages.join(' ')} Connection delays can affect timing.` : '';const future=[state.warningInMs,state.parkedWarningInMs].filter(value=>value !== null && value>0);if(future.length)warningTimer=window.setTimeout(updateWarning,Math.min(...future,2147483647));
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
    // Scan raw payloads before serialization so escaped keys and values are checked too.
    if(life.hasCredentialInRenderPayload()){section.hidden=true;repairPanel.hidden=true;closePreview();for(const id of ['release-state-review','large-review-page','release-review','import-result','conflict-review'])document.getElementById(id).textContent='';if(largeReviewJob){window.clearTimeout(largeReviewJob.timer);largeReviewJob.worker.terminate();largeReviewJob=null;}status.textContent='This document contains a current session credential and cannot be displayed or repaired. Restart the workbench to end the session.';return;}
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
    if (!state.session) { bankSession=null;authoring.clear();artifacts=null;packageSession=null;artifactSelect.disabled=true;for(const id of ['package-baseline','package-artifact'])document.getElementById(id).replaceChildren();for(const id of ['package-preview','conflict-guidance','session-timing','revision'])document.getElementById(id).textContent='';importResult.textContent='';importFile.value='';updateWarning();return; }
    if (bankSession !== state.session.sessionId) { authoring.clearBankSelection(); bankSession=state.session.sessionId; }
    if (mappingSession !== state.session.sessionId) { document.getElementById('mapping-result').textContent = ''; mappingSession = null; }
    if (packageSession !== state.session.sessionId) { artifacts = null; packageSession = null; artifactSelect.replaceChildren(); artifactSelect.disabled = true; document.getElementById('download-artifact').disabled = true; document.getElementById('package-preview').textContent = ''; }
    importResult.textContent = state.importResult ? JSON.stringify(state.importResult,null,2) : '';
    importButtons.forEach(button => { button.disabled = !state.importResult || state.mutationUncertain; });
    document.getElementById('new-import').disabled = !state.importResult || state.mutationUncertain || state.parkedAvailable;
    document.getElementById('revision').textContent = `Revision ${state.session.revision} · ${state.session.dirty ? 'unsaved' : 'stored'}`;
    document.getElementById('session-timing').textContent = typeof state.session.expiresInMs === 'number' ? `At the last server response, session time remaining was ${Math.ceil(state.session.expiresInMs / 60000)} minutes.` : '';
    document.getElementById('conflict-guidance').textContent = state.conflict || state.mutationUncertain || state.releaseUncertain ? 'Editing is blocked because the server state may differ. Check the server revision, and copy any text you need before explicitly discarding this session. A revision check cannot prove which changes were applied.' : '';
    document.getElementById('conflict-review-section').hidden = !state.reviewAvailable;
    document.getElementById('conflict-review').textContent = state.reviewText;
    if (state.repairing) document.getElementById('conflict-guidance').textContent = 'The reviewed server version is displayed. Apply the pending context explicitly; a later server change will reject the edit.';
    updateWarning();
    confirmSave.disabled = !state.pendingSave;
    cancelSave.disabled = !state.pendingSave;
    const packageBaseline = document.getElementById('package-baseline'); const previousBaseline = packageBaseline.value; packageBaseline.replaceChildren();
    for (const baseline of state.document.history?.baselines ?? []) { const option = document.createElement('option'); option.value = baseline.id; option.textContent = baseline.id; packageBaseline.append(option); }
    if ([...packageBaseline.options].some(option => option.value === previousBaseline)) packageBaseline.value = previousBaseline;
    authoring.render();

  }
  createForm.addEventListener('input', () => { createPending = true; });
  document.getElementById('load-question-bank').addEventListener('click',async()=>{
    const id=life.state().session?.sessionId;
    try {const response=await fetch('/api/workbench/question-bank',{headers:{'X-Workbench-Token':meta.content}});const body=await response.json();if(!response.ok || !body.ok || !Array.isArray(body.questions)) throw new Error('bank unavailable');questionBank=body.questions;authoring.setQuestionBank(questionBank);if(life.state().session?.sessionId!==id)authoring.clearBankSelection();status.textContent='Question bank loaded.';}catch{status.textContent='Question bank could not be loaded.';}
  });
  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    const input = Object.fromEntries(new FormData(createForm));
    const controls = allControls();
    controls.forEach(control => { control.disabled = true; });
    let result;
    try {
      result = await life.create(input);
      if (result.needsDiscard && window.confirm('Discard the current unsaved engagement and pending edits?')) result = await life.create(input,{discard:true});
    } finally { controls.forEach(control => { control.disabled = false; }); }
    if (!result.ok) { status.textContent = result.needsFullReview ? 'Check the server session and review every page before changing this large session.' : result.releaseUncertain ? 'The old session release could not be confirmed. Your displayed draft was kept, but its server session may be unavailable.' : life.state().creationUncertain ? 'Creation outcome is uncertain; another session may have been created. Your input was kept.' : result.status === 429 ? 'All eight session slots are in use. Release an open session; sessions lost after refresh remain until 30-minute idle expiry or server restart. Your input was kept.' : 'Could not start the engagement. Your input was kept.'; render(); return; }
    createPending = JSON.stringify(Object.fromEntries(new FormData(createForm))) !== JSON.stringify(input);
    status.textContent = 'Engagement started.'; render();
  });
  document.getElementById('keep-working').addEventListener('click', async () => {
    const result = await life.keepWorking();
    status.textContent = result.ok ? 'Session activity renewed.' : 'Session could not be renewed. Your displayed input was kept.'; render();
  });
  document.getElementById('inspect-session').addEventListener('click', async () => {
    const result = await life.inspectSession();
    const inspected=life.state();
    status.textContent = result.ok ? `Server reports revision ${result.serverRevision}. Your displayed draft and pending input were not changed. A check does not prove the outcome of an earlier request. ${recoveryBlocked(inspected) ? 'An earlier request may still arrive; inspecting cannot settle its outcome. Recovery is blocked and your displayed input is kept.' : inspected.releaseReviewCandidateText ? 'Review local and current server state before choosing it.' : inspected.largeReviewAvailable ? 'Prepare and review every page of the complete session state before choosing it.' : inspected.reviewAvailable ? 'Review both documents and pending context before choosing the server version.' : 'A complete review is unavailable for this state.'}` : result.alreadyGone ? 'The server reports this session unavailable. Your displayed draft and input were kept; you can explicitly discard them.' : 'Server session could not be checked. Your displayed draft and pending input were kept.';
    render();
  });
  document.getElementById('fence-recovery').addEventListener('click',async()=>{
    const result=await life.fenceRecovery();status.textContent=result.ok ? 'Earlier session requests are fenced. Check the session and review its current state before continuing.' : result.status===409 ? 'Earlier session work is still running or the session changed. Check the session and try again.' : 'The request could not be confirmed. Your draft and input were kept; retry the same recovery step.';render();
  });
  document.getElementById('adopt-reviewed').addEventListener('click', () => {
    status.textContent = life.adoptReviewed() ? 'Reviewed server version selected. Your pending context remains; apply it explicitly.' : 'The review is no longer current. Check the server session again.'; render();
  });
  document.getElementById('adopt-release-state').addEventListener('click', () => {
    if (!window.confirm('Use the reviewed server document and session state? Your unsubmitted input will be kept. Any operation with an uncertain outcome will not be retried; review its result before continuing.')) return;
    status.textContent=life.adoptReleaseReview() ? `Reviewed server state selected; unsubmitted input was kept.${life.state().unlocatedSessionPossible ? ' An earlier request may also have created another session that could not be located.' : ''}` : 'This review is no longer current. Check the server session again.'; render();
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
  document.getElementById('adopt-large-review').addEventListener('click',async()=>{if(!window.confirm('I reviewed all pages, including both documents, pending input and server state. Use this reviewed state?'))return;const result=await life.adoptLargeReview();status.textContent=result.ok ? 'Reviewed server state selected; unsubmitted input was kept.' : result.changed ? 'The server state changed during review. Nothing was adopted; check the session again.' : 'The review could not be confirmed. No state was adopted.';largeReviewTicket=null;largeReviewIndex=0;render();});
  document.getElementById('discard-pending').addEventListener('click', () => {
    if (!Object.keys(life.state().pending).length || !window.confirm('Discard all unsubmitted text and selections in this session?')) return;
    status.textContent=life.discardPending() ? 'Unsubmitted input discarded. Server state was not changed.' : 'Input was kept. Check the server session and review every page first.';render();
  });
  document.getElementById('discard-session').addEventListener('click', async () => {
    if (!window.confirm('Release this server session and discard its displayed draft and all unsubmitted input? Copy anything you need first.')) return;
    const controls = allControls(); controls.forEach(control => {control.disabled = true;});
    let result; try {result = await life.discardSession();} finally {controls.forEach(control => {control.disabled = false;});}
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
  document.getElementById('test-mapping').addEventListener('click', async () => {
    const mappingId=document.getElementById('mapping-select').value; const state=life.state(); const review=state.releaseReview;
    const overwriting=!!review?.contractValidation || Object.hasOwn(review?.technicalChecks ?? {},mappingId);
    if (overwriting && (!state.releaseGuard || evidenceReviewGuard !== state.releaseGuard)) {evidenceReviewGuard=state.releaseGuard ?? null; document.getElementById('release-review-section').open=true; status.textContent='Review the existing mapping and contract evidence below, then run checks again to confirm replacement.'; return;}
    if (overwriting && !window.confirm('Replace the reviewed mapping and contract evidence with the new check results?')) return;
    evidenceReviewGuard=null;
    const result = await life.testMappings([mappingId],{confirmEvidenceOverwrite:overwriting});
    mappingSession = life.state().session?.sessionId ?? null;
    document.getElementById('mapping-result').textContent = result.ok ? 'Mapping and contract checks completed; review readiness below.' : result.needsFullReview ? 'Check the server session and review every page first.' : result.needsEdits ? 'Apply pending edits before running checks.' : result.needsEvidenceReview ? 'Review the evidence and run checks again to confirm replacement.' : life.state().mutationUncertain ? 'Check outcome is uncertain; the displayed draft was kept.' : life.state().conflict ? 'The server changed; check the session before deciding what to discard.' : result.tooLarge ? 'Contract validation unavailable: too large for the 1 MiB compute input limit. No new validation evidence was recorded; review current readiness.' : 'Checks could not be completed.';
    if (result.ok || life.state().conflict || life.state().mutationUncertain) render();
  });
  document.getElementById('generate-package').addEventListener('click', async () => {
    const result = await life.generatePackage(document.getElementById('package-baseline').value,document.getElementById('package-audience').value);
    if (!result.ok) { status.textContent = result.status === 413 ? 'Package exceeds a safety limit: the document must fit the 1 MiB package input limit and the response must fit 5 MiB. Use a smaller document.' : 'Package could not be generated.'; return; }
    const selectedArtifact = artifactSelect.value;
    artifacts = result.artifacts; packageSession = life.state().session.sessionId; artifactSelect.replaceChildren();
    for (const name of Object.keys(artifacts)) { const option = document.createElement('option'); option.value = name; option.textContent = name; artifactSelect.append(option); }
    if (Object.hasOwn(artifacts, selectedArtifact)) artifactSelect.value = selectedArtifact;
    artifactSelect.disabled = false; document.getElementById('download-artifact').disabled = false; document.getElementById('package-preview').textContent = artifacts[artifactSelect.value];
    status.textContent = 'Package generated; preview is inert text.';
  });
  artifactSelect.addEventListener('change', () => { document.getElementById('package-preview').textContent = artifacts?.[artifactSelect.value] ?? ''; });
  document.getElementById('download-artifact').addEventListener('click', () => {
    if (!artifacts || !Object.hasOwn(artifacts,artifactSelect.value)) return;
    const url = URL.createObjectURL(new Blob([artifacts[artifactSelect.value]],{type:'application/octet-stream'})); const link = document.createElement('a'); link.href = url; link.download = artifactSelect.value; link.click(); window.setTimeout(() => URL.revokeObjectURL(url),60000);
  });
  document.getElementById('download').addEventListener('click', async () => {
    const result = await life.prepareSave();
    if (!result.ok) { status.textContent = life.state().saveUncertain ? 'Download preparation may have reached the server, but its receipt was not received. Copy your draft and explicitly discard the session to recover.' : result.savePending ? 'Cancel the pending save before preparing another download.' : result.tooLarge ? 'The formatted save exceeds 5 MiB. Your draft was kept. If you have a source file, retain it; use a smaller file prepared outside this workbench.' : 'Download could not be prepared. Apply pending edits and retry.'; render(); return; }
    const url = URL.createObjectURL(new Blob([result.file.bytes],{type:'application/json;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url; link.download = result.file.name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = 'Download requested. Confirm only after you store the exact file.'; render();
  });
  confirmSave.addEventListener('click', async () => {
    const result = await life.confirmStored();
    if (!result.ok) { status.textContent = life.state().mutationUncertain ? 'Confirmation outcome is uncertain; the displayed draft was kept.' : result.savePending ? 'The pending download is for an older revision. Cancel the pending save, then prepare a new download.' : 'Storage was not confirmed. Apply pending edits and retry.'; return; }
    status.textContent = 'Storage confirmed for this revision.'; render();
  });
  cancelSave.addEventListener('click', async () => {
    const result = await life.cancelSave();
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
  switchSession.addEventListener('click', () => { if (life.switchSession()) { status.textContent = 'Switched sessions; pending edits remain with their original session.'; render(); } });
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
    let discard = false;
    if (mode === 'replace') {
      const state = life.state();
      if (state.session.dirty || Object.keys(state.pending).length) {
        if (!window.confirm('Discard current unsaved changes and pending text to replace this draft?')) return;
        discard = true;
      }
    }
    const controls = [...allControls(), importFile, ...importButtons];
    controls.forEach(control => { control.disabled = true; });
    let result;
    try { result = await life.applyImport(mode,{discard}); } finally { controls.forEach(control => { control.disabled = false; }); }
    if (!result.ok) { status.textContent = result.needsFullReview ? 'Check the server session and review every page before changing this large session.' : result.evidencePresent ? 'Review and explicitly clear the existing evidence before replacing. If it is not shown, check the server session. The staged import was kept.' : life.state().mutationUncertain ? 'The operation outcome is uncertain. The displayed draft was kept, but its server state may have changed.' : life.state().conflict ? 'The server changed; your draft was kept.' : result.savePending ? 'Confirm or cancel the pending save before replacing.' : 'Import action failed. Your draft was kept.'; render(); return; }
    status.textContent = mode === 'cancel' ? 'Analysis cancelled.' : mode === 'replace' ? 'Draft replaced; save the new revision.' : 'Another session opened. Use Switch to view it.'; render();
  }
  document.getElementById('cancel-import').addEventListener('click', () => { if (window.confirm('Cancel the displayed staged import analysis? The current draft and unsubmitted input will be kept.')) void applyImport('cancel'); });
  document.getElementById('discard-stale-import').addEventListener('click', () => {if (!window.confirm('Discard the displayed stale local analysis? This does not cancel a server import.')) return;status.textContent=life.discardStaleImportResult() ? 'Stale local analysis discarded.' : 'The analysis was not discarded. Check the current server session.';render();});
  document.getElementById('replace-import').addEventListener('click', () => { void applyImport('replace'); });
  document.getElementById('new-import').addEventListener('click', () => { void applyImport('new_session'); });
  let authoringState = adapter.snapshot();
  adapter.subscribe(next => {
    const changed = next.revision !== authoringState.revision || next.dirty !== authoringState.dirty || next.blocked !== authoringState.blocked;
    authoringState = next;
    if (changed) render();
  });
  window.addEventListener('beforeunload', event => {
    const state = life.state();
    if (createPending || state.session || state.pendingSave || state.saveUncertain || state.releaseUncertain || state.mutationUncertain || state.conflict || state.repairing || state.creationUncertain || state.unlocatedSessionPossible || state.cleanupPending || state.parkedAvailable || state.importResult || Object.keys(state.pending).length) { event.preventDefault(); event.returnValue = ''; }
  });
})();
