/* Session credentials stay in memory and are sent only in headers. */
(function (root) {
  'use strict';
  const repairPaths = ['context.customerRef','context.title','context.purpose','context.responsibleStaffRole','context.deliveryProcess','context.currentProcess','discovery.interviewNotes','technical.operatingNotes'];
  const loneSurrogate = value => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
  async function repairDigest(path,value) {
    if (!repairPaths.includes(path) || typeof value !== 'string' || loneSurrogate(value)) throw new Error('Invalid repair value');
    const bytes = new TextEncoder().encode(JSON.stringify({path,value}));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), byte => byte.toString(16).padStart(2,'0')).join('');
  }
  function createLifecycle(token, fetcher, monotonic = () => performance.now()) {
    const transport=fetcher;
    fetcher=(url,options)=>{if(options?.method==='POST' && options.headers?.['X-Workbench-Session']){const id=options.headers['X-Workbench-Session'];const epoch=id===current?.session?.sessionId?current.mutationEpoch:0;options={...options,headers:{...options.headers,...(Number.isSafeInteger(epoch) && epoch>=0?{'X-Workbench-Epoch':String(epoch)}:{})}};}return transport(url,options);};
    // Scan keys before parsing an inline table; escaped-equivalent and nested
    // duplicate/prototype keys would otherwise be silently normalized.
    function parseInlineTable(raw, maxChars = 20000) {
      if (typeof raw !== 'string' || raw.length > maxChars) throw new Error('invalid lookup table');
      const stack=[];
      for (let i=0;i<raw.length;i++) {
        const char=raw[i],frame=stack[stack.length-1];
        if (char === '"') {const start=i++;while (i<raw.length && raw[i] !== '"') {if(raw[i] === '\\') i++;i++;}const value=JSON.parse(raw.slice(start,i+1));if(value.length>20000)throw new Error('lookup string too long');if(frame?.object && frame.key) {if(['__proto__','prototype','constructor'].includes(value) || frame.keys.has(value)) throw new Error('ambiguous lookup key');frame.keys.add(value);frame.key=false;}}
        else if (char === '-' || /[0-9]/.test(char)) {const match=/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(raw.slice(i));if(!match || !parsePreservedNumber(match[0]).ok)throw new Error('numeric value cannot be preserved');i+=match[0].length-1;}
        else if (char === '{' || char === '[') {if(stack.length>32)throw new Error('lookup too deep');stack.push({object:char === '{',key:char === '{',keys:new Set()});}
        else if (char === '}' || char === ']') stack.pop();else if(char === ',' && frame?.object)frame.key=true;
      }
      const parsed=JSON.parse(raw);if(!parsed || typeof parsed !== 'object' || Array.isArray(parsed))throw new Error('not a lookup object');
      const pending=[parsed];while(pending.length){const value=pending.pop();if(typeof value === 'number' && (!Number.isFinite(value) || Object.is(value,-0)))throw new Error('numeric value cannot be preserved');if(value && typeof value === 'object')pending.push(...Object.values(value));}
      return parsed;
    }
    function parsePreservedNumber(raw) {
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) return {ok:false};
      const value=Number(raw);const decimal=text=>{const [mantissa,power='0']=text.toLowerCase().split('e');const negative=mantissa.startsWith('-');const unsigned=negative ? mantissa.slice(1) : mantissa;const [whole,fraction='']=unsigned.split('.');let digits=(whole+fraction).replace(/^0+/,'');if(!digits)return '0';let exponent=Number(power)-fraction.length;const zeros=/0+$/.exec(digits);if(zeros){exponent+=zeros[0].length;digits=digits.slice(0,-zeros[0].length);}return `${negative ? '-' : ''}${digits}:${exponent}`;};
      if(!Number.isFinite(value) || Object.is(value,-0) || (Number.isInteger(value) && !Number.isSafeInteger(value)) || decimal(raw)!==decimal(String(value))) return {ok:false};
      return {ok:true,value};
    }
    const contextKeys = ['title','customerRef','purpose','responsibleStaffRole','deliveryProcess','currentProcess'];
    const fieldEditors = {
      followupEdit: ['follow_up', ['ownerRole', 'condition']],
      assumptionEdit: ['assumption', ['ownerRole', 'condition', 'reviewable']],
    unknownEdit: ['unknown', ['ownerRole', 'resolutionCondition', 'critical', 'blocks']],
      systemAuth: ['system', ['authModel']],
      ruleEdit: ['rule', ['description']],
    objectKeys: ['object', ['keyFields']],
    securityEdit: ['security_requirement', ['statement']],
    deliverableRole: ['deliverable', ['responsibleRole']],
    milestoneTarget: ['milestone', ['target']],
    riskDisposition: ['risk', ['disposition']],
    transportEdit: ['transport', ['product']],
    mappingDelivery: ['mapping', ['selectedForDelivery']],
    criterionDelivery: ['acceptance_criterion', ['deliverableId']],
    };
    const extraSectionKeys = {
      removeLink: ['removeLink.id'],
      transportEvidence: ['transportEvidence.transport', 'transportEvidence.evidence'],
      deliveryDetails: ['deliveryDetails.estimateBasis', 'deliveryDetails.handoffRole'],
      commercialBasis: ['commercialBasis.basis'],
      technicalDetails: ['technicalDetails.summary', 'technicalDetails.diagramText', 'technicalDetails.implementationNotes'],
      exception: ['exception.id', 'exception.type', 'exception.description', 'exception.severity', 'exception.disposition'],
      ...Object.fromEntries(Object.entries(fieldEditors).map(([section, [, fields]]) => [section, ['id', ...fields].map(field => `${section}.${field}`)])),
      technicalApplicability: ['technicalApplicability.section', 'technicalApplicability.value', 'technicalApplicability.reason'],
      retireOwnership: ['retireOwnership.id', 'retireOwnership.reason'],
    };
    const sectionKeys = ['goldenValue.mapping','goldenValue.index','goldenValue.side','goldenValue.action','goldenValue.key','goldenValue.type','goldenValue.value','goldenValue.confirm','consumerAdd.ownership','consumerAdd.system','consumerAdd.confirm','consumerRemove.ownership','consumerRemove.index','consumerRemove.confirm','overrideAdd.ownership','overrideAdd.field','overrideAdd.owner','overrideRemove.ownership','overrideRemove.index','edit.option.id','edit.option.value','edit.constraint.id','edit.constraint.value','edit.dependency.id','edit.dependency.value','edit.risk.id','edit.risk.value','riskDetail.id','riskDetail.severity','riskDetail.mitigation','editInclusion.id','editInclusion.kind','editInclusion.owner','editInclusion.condition','editTolerance.id','editTolerance.required','editTolerance.value','edit.outcome.id','edit.outcome.value','edit.inclusion.id','edit.inclusion.value','edit.exclusion.id','edit.exclusion.value','edit.criterion.id','edit.criterion.value','completeFollowup.id','retireScope.type','retireScope.id','retireScope.reason','changeRequest.statement','option.statement','constraint.statement','dependency.statement','risk.statement','risk.severity','risk.mitigation','outcome.statement','inclusion.statement','inclusion.kind','inclusion.owner','inclusion.condition','exclusion.statement','criterion.statement','criterion.deliverable','criterion.required','criterion.tolerance','commercial.disposition','applicability.id','applicability.value','applicability.reason','followup.text','followup.owner','followup.condition','includeLink.inclusion','includeLink.deliverable','profile.value','promote.response','promote.kind','promote.statement','promote.rationale','promote.role','evidence.statement','evidence.label','evidence.source','evidenceLink.requirement','evidenceLink.evidence','importDisposition.id','importDisposition.statement','changeDisposition.id','changeDisposition.statement','goldenRename.mapping','goldenRename.index','goldenRename.name','configEdit.mapping','configEdit.index','configEdit.mode','configEdit.expression','configEdit.parts','configEdit.separator','configEdit.lookup','configEdit.confirm','configEdit.rewrite','golden.inputKey2','golden.inputValue2','golden.inputType2','golden.expectedKey2','golden.expectedValue2','golden.expectedType2','golden.expectedKind','golden.error','system.role','system.auth','object.system','object.name','object.keys','transport.from','transport.to','transport.owner','transport.product','transport.role','ownership.object','ownership.owner','ownership.consumer','ownership.policy','mappingCreate.selected','mappingCreate.source','mappingCreate.target','field.mapping','field.source','field.target','field.type','field.required','field.lookup','field.expression','field.parts','field.separator','fieldEdit.mapping','fieldEdit.index','fieldEdit.source','fieldEdit.target','golden.mapping','golden.name','golden.inputKey','golden.inputValue','golden.inputType','golden.expectedKey','golden.expectedValue','golden.expectedType','supersede.id','supersede.statement','supersede.rationale','supersede.role','supersede.value','edit.response.id','edit.response.value','edit.system.id','edit.system.value','edit.deliverable.id','edit.deliverable.value','edit.milestone.id','edit.milestone.value','contradiction.question','contradiction.first','contradiction.second','resolveContradiction.id','resolveContradiction.statement','resolveContradiction.rationale','resolveContradiction.role','resolveContradiction.value','resolveAssumption.id','resolveAssumption.assumption','resolveUnknown.id','resolveUnknown.decision','unknown.statement','unknown.owner','unknown.condition','unknown.critical','unknown.blocks','assumptionEdit.id','assumptionEdit.statement','retireRequirement.id','retireRequirement.reason','decision.statement','decision.rationale','decision.role','decision.at','decision.value','decided.requirement','decided.decision','assumption.statement','assumption.owner','assumption.condition','assumption.reviewable','milestone.title','milestone.target','discovery.notes','question.ref','question.text','response.question','response.text','response.role','response.ref','response.recordedRole','response.recordedAt','response.label','response.sourceRef','system.vendor','requirement.id','requirement.statement','sharing.type','sharing.id','sharing.value','technical.operatingNotes','scope.requirement','scope.kind','delivery.supportRole','deliverable.title','deliverable.role','trace.requirement','trace.deliverable','testtrace.requirement','testtrace.mapping','derived.requirement','derived.response','acceptance.baselineId','acceptance.audience','acceptance.actorRole','acceptance.actorRef','acceptance.sourceRef','acceptance.disposition','acceptance.conditions','condition.acceptance','condition.id','condition.statement','revoke.acceptance','revoke.reason'];
    sectionKeys.push(...Object.values(extraSectionKeys).flat(), 'acceptance.supersedes', 'designDraft.name', 'designDraft.input', 'designDraft.expected');
    let current = null; let parked = null; let pending = {}; let epoch = 0; let pendingVersion = 0; let busy = false; let releaseUncertain = false; let mutationUncertain = false; let conflict = false; let creationUncertain = false; let unlocatedSessionPossible = false; let switching = false; let pendingSave = null; let saveUncertain = false; let importResult = null; let observedAt = 0; let reviewCandidate = null; let releaseReviewCandidate = null; let repairing = false; let contextConflict = false;
    const cleanup = new Map();
    const listeners = new Set();
    function notify() { for (const listener of [...listeners]) { try { listener(); } catch { /* Listeners must not interrupt lifecycle changes. */ } } }
    const validSnapshot = value => !!value && /^[a-f0-9]{64}$/.test(value.digest ?? '') && Number.isSafeInteger(value.generation) && value.generation >= 0;
    function reviewFits(value) {const work=[value];let budget=256*1024;while(work.length && budget>0){const item=work.pop();budget-=16;if(typeof item==='string')budget-=item.length*6;else if(item && typeof item==='object'){if(Array.isArray(item) && item.length>16384)return false;for(const key in item){if(!Object.hasOwn(item,key))continue;budget-=key.length*6+16;if(budget<=0)return false;work.push(item[key]);}}}return budget>0;}
    let reviewLarge=false;let reviewedGuard=null;let reviewedPendingVersion=-1;let reviewSerial=0;let confirmedMissing=null;let recoveryFenced=false;let pendingFence=null;
    function invalidateReviewedState() { reviewCandidate=null;releaseReviewCandidate=null;reviewedGuard=null;reviewedPendingVersion=-1;recoveryFenced=false;pendingFence=null; }
    function markMutationUncertain(){mutationUncertain=true;invalidateReviewedState();}
    function markSaveUncertain(){saveUncertain=true;invalidateReviewedState();}
    function markReleaseUncertain(){releaseUncertain=true;invalidateReviewedState();}
    function markCreationUncertain(){creationUncertain=true;invalidateReviewedState();}
    let designLocal = null; let designRequest = 0; let designActivation = 0;
    function designState() {
      if (designLocal && (!current || designLocal.epoch !== epoch || designLocal.session !== current.session.sessionId || designLocal.catalogGeneration !== current.catalogGeneration || designLocal.documentGeneration !== current.snapshot?.generation)) designLocal = null;
      if (designLocal && designLocal.bindingsGeneration !== current.bindingsGeneration) {designLocal.bindings=null;designLocal.bindingsConfirmed=false;designLocal.bindingsGeneration=current.bindingsGeneration;}
      return { activation:[epoch,designActivation], snapshot:current?.snapshot ?? null, catalogGeneration:current?.catalogGeneration ?? null, bindingsGeneration:current?.bindingsGeneration ?? null, catalog:designLocal?.catalog ?? null, bindings:designLocal?.bindings ?? null, bindingsConfirmed:!!designLocal?.bindingsConfirmed };
    }
    function setCurrent(value) { current = value; designState(); confirmedMissing=null; releaseReviewCandidate = null;reviewLarge=!reviewFits({document:value.document,releaseReview:value.releaseReview ?? null});reviewedGuard=null;reviewedPendingVersion=-1; observedAt = monotonic(); }
    const reviewNeeded=()=>reviewLarge || !reviewFits({pending,localSaveReceipt:pendingSave,localImportAnalysis:importResult});
    const reviewLocked=()=>reviewNeeded() && (!current?.releaseGuard || reviewedGuard!==current.releaseGuard || reviewedPendingVersion!==pendingVersion);
    function refreshGuard(body) {if(current && /^[a-f0-9]{64}$/.test(body?.releaseStateFingerprint ?? '') && body.releaseStateFingerprint === current.releaseStateFingerprint && /^[a-f0-9]{64}$/.test(body.releaseGuard ?? '')) {if(body.releaseGuard!==current.releaseGuard)releaseReviewCandidate=null;if(reviewedGuard===current.releaseGuard)reviewedGuard=body.releaseGuard;current.releaseGuard=body.releaseGuard;return true;}return false;}
    function activate(result) {
      if (current) return false; // An existing session must be released through create().
      if (!result || !result.session || !result.document || typeof result.session.sessionId !== 'string') return false;
      setCurrent(structuredClone(result)); pending = {}; pendingSave = null; saveUncertain = false; conflict = false; importResult = null; reviewCandidate = null; repairing = false; contextConflict = false; epoch++; return true;
    }
    function state() {const reviewAvailable=!!reviewCandidate;const reviewText=reviewCandidate?.text ?? '';const releaseReviewCandidateText=releaseReviewCandidate?.text ?? '';const largeReviewAvailable=!!releaseReviewCandidate?.large;const largeReviewPages=releaseReviewCandidate?.pages ?? 0;const largeReviewVisited=releaseReviewCandidate?.visited ?? 0;const warningInMs=current && Number.isFinite(current.session.warnInMs)?Math.max(0,current.session.warnInMs-Math.max(0,monotonic()-observedAt)):null;const parkedWarningInMs=parked && Number.isFinite(parked.current.session.warnInMs)?Math.max(0,parked.current.session.warnInMs-Math.max(0,monotonic()-parked.observedAt)):null;if(!current)return {session:null,document:null,pending:{...pending},pendingVersion,busy,releaseUncertain,mutationUncertain,conflict,creationUncertain,unlocatedSessionPossible,saveUncertain,recoveryFenced,cleanupPending:cleanup.size,pendingSave:false,localSaveReceipt:null,staleLocalSaveReceipt:false,importResult:null,parkedAvailable:!!parked,warningInMs,parkedWarningInMs,reviewAvailable,reviewText,releaseReviewCandidateText,largeReviewAvailable,largeReviewPages,largeReviewVisited,repairing};const {releaseReview,...rest}=current;const summary=reviewLarge && releaseReview?{technicalChecks:Object.fromEntries(Object.keys(releaseReview.technicalChecks ?? {}).map(id=>[id,{}])),contractValidation:releaseReview.contractValidation?{}:null,pendingImport:releaseReview.pendingImport?{analysisId:releaseReview.pendingImport.analysisId}:null,pendingSave:releaseReview.pendingSave ?? null}:releaseReview;return {...structuredClone(rest),releaseReview:structuredClone(summary),releaseReviewIsLarge:reviewNeeded(),releaseReviewAcknowledged:reviewNeeded()&&!reviewLocked(),pending:{...pending},pendingVersion,busy,releaseUncertain,mutationUncertain,conflict,creationUncertain,unlocatedSessionPossible,saveUncertain,recoveryFenced,cleanupPending:cleanup.size,pendingSave:!!pendingSave,localSaveReceipt:structuredClone(pendingSave),staleLocalSaveReceipt:!!pendingSave && !!releaseReview && releaseReview.pendingSave?.saveId!==pendingSave.saveId,importResult:structuredClone(importResult),staleLocalImportResult:!!importResult && !!releaseReview && releaseReview.pendingImport?.analysisId!==importResult.analysisId,parkedAvailable:!!parked,warningInMs,parkedWarningInMs,reviewAvailable,reviewText,releaseReviewCandidateText,largeReviewAvailable,largeReviewPages,largeReviewVisited,repairing};}
    function setPending(key, value) {
      if (![...contextKeys,...sectionKeys,'repair.value','evidence.observedAt','evidence.environment','evidence.limitations','intention.capability','intention.rationale',...['id','statement','label','source','observedAt','environment','limitations'].map(field=>`editEvidence.${field}`)].includes(key) || typeof value !== 'string') throw new Error('Unsupported field');
      if (switching) return false;
      pending[key] = value; pendingVersion++; reviewCandidate = null; releaseReviewCandidate = null; notify(); return true;
    }
    function hasCredentialInRenderPayload(extra) {
      const credentials=[token,current?.session?.sessionId].filter(Boolean);
      const stack=[current?.document,current?.releaseReview,importResult,reviewCandidate?.body?.document,releaseReviewCandidate?.body?.document,releaseReviewCandidate?.body?.releaseReview,releaseReviewCandidate?.view,extra];
      while(stack.length){const item=stack.pop();if(typeof item==='string' && credentials.some(secret=>item.includes(secret)))return true;if(item && typeof item==='object')for(const [key,child] of Object.entries(item))stack.push(key,child);}
      return false;
    }
    let repairPreviewGeneration=0;
    function invalidateRepairPreview() { repairPreviewGeneration++; }
    function previewRepair(path,value) {
      if (!current || busy || !repairPaths.includes(path) || typeof value !== 'string') return {ok:false,error:'invalid_edit'};
      const [section,field]=path.split('.'); const old=current.document?.[section]?.[field];
      if (typeof old !== 'string') return {ok:false,error:'repair_original_field_invalid'};
      if ([old,value].some(text => (token && text.includes(token)) || (current.session.sessionId && text.includes(current.session.sessionId)))) return {ok:false,error:'repair_credential_literal'};
      if ([old,value].some(loneSurrogate)) return {ok:false,error:'repair_lone_surrogate'};
      if (value.length >= old.length || value.length > 20000) return {ok:false,error:'repair_content_not_smaller'};
      return {ok:true,old,value,path,session:current.session.sessionId,revision:current.session.revision,snapshot:JSON.stringify(current.snapshot),guard:current.releaseGuard,mutationEpoch:current.mutationEpoch,epoch,version:pendingVersion,previewGeneration:repairPreviewGeneration};
    }
    async function confirmRepair(preview) {
      if (!preview?.ok || !current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict) return {ok:false,error:'session_changed'};
      const fresh=previewRepair(preview.path,preview.value);
      const same = () => fresh.ok && current && !busy && !mutationUncertain && !saveUncertain && !releaseUncertain && !creationUncertain && !conflict && preview.previewGeneration===repairPreviewGeneration && preview.session===current.session.sessionId && preview.revision===current.session.revision && preview.snapshot===JSON.stringify(current.snapshot) && preview.guard===current.releaseGuard && preview.mutationEpoch===current.mutationEpoch && preview.epoch===epoch && preview.version===pendingVersion && fresh.old===preview.old && pending['repair.value']===preview.value;
      if (!same() || !validSnapshot(current.snapshot) || !/^[a-f0-9]{64}$/.test(current.releaseGuard ?? '')) return {ok:false,error:'session_changed'};
      let digest; try { digest=await repairDigest(preview.path,preview.old); } catch { return {ok:false,error:'repair_digest_unavailable'}; }
      const checked=previewRepair(preview.path,preview.value);
      if (!same() || !checked.ok || checked.old!==preview.old) return {ok:false,error:checked.error ?? 'session_changed'};
      const [section,field]=preview.path.split('.');
      const edit=section==='context'?{op:'set_context',patch:{[field]:preview.value}}:section==='discovery'?{op:'set_interview_notes',text:preview.value}:{op:'set_technical_fields',patch:{operatingNotes:preview.value}};
      if (!same()) return {ok:false,error:'session_changed'};
      busy=true;
      try {
        const response=await fetcher('/api/workbench/session/edit',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':preview.session},body:JSON.stringify({expectedRevision:preview.revision,expectedSnapshot:JSON.parse(preview.snapshot),expectedRelease:preview.guard,edit,confirmRepair:true,expectedOldValueDigest:digest})});
        const body=await response.json();
        if (!current || epoch!==preview.epoch || current.session.sessionId!==preview.session) return {ok:false,error:'session_changed'};
        if (!response.ok || !body.ok || body.session?.sessionId!==preview.session || !body.document) {if (!response.ok) refreshGuard(body); if (response.status===408 || response.status>=500 || response.ok) markMutationUncertain();return {ok:false,error:body.error ?? 'invalid_edit'};}
        setCurrent(body); if (pending['repair.value']===preview.value) delete pending['repair.value']; return {ok:true};
      } catch {markMutationUncertain();return {ok:false,error:'repair_uncertain'};} finally {busy=false;notify();}
    }
    function discardPending() { if (busy || switching || reviewLocked()) return false; pending = {}; repairing = false; pendingVersion++; reviewCandidate = null; releaseReviewCandidate = null; notify(); return true; }
    async function release(id, proof) {
      try {
        const response = await fetcher('/api/workbench/session/release',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify(proof)});
        const body = await response.json(); return response.ok && body.ok === true && body.released === true ? 'released' : response.status === 404 && body.error === 'unknown_session' ? 'gone' : response.status === 409 && ['session_changed','mutation_epoch_changed'].includes(body.error) ? 'refused' : 'uncertain';
      } catch { return 'uncertain'; }
    }
    async function clean(id, cleanupToken) { if (!cleanupToken) return; if (await release(id,{cleanupToken}) === 'released') cleanup.delete(id); else cleanup.set(id,cleanupToken); }
    async function retryCleanup() { if (busy) return false; busy = true; try { for (const [id,token] of [...cleanup]) await clean(id,token); return cleanup.size === 0; } finally { busy = false; notify(); } }
    // Called only after the user explicitly chooses to abandon this session.
    async function discardSession() {
      if (!current || busy) return {ok:false};
      const missing=confirmedMissing?.id===current.session.sessionId && confirmedMissing.epoch===epoch;
      if (!missing && (mutationUncertain || saveUncertain || releaseUncertain || creationUncertain)) return {ok:false,unsettled:true};
      if (reviewLocked() && !missing) return {ok:false,needsFullReview:true};
      const id = current.session.sessionId; busy = true; switching = true;
      try {
        const result=missing ? 'gone' : await release(id,{expectedRelease:current.releaseGuard}); if (result !== 'released' && result !== 'gone') { if (result === 'refused') {conflict=true;return {ok:false,refused:true};} markReleaseUncertain(); return {ok:false}; }
        suggestionRecovery=null; current = null; pending = {}; pendingSave = null; saveUncertain = false; importResult = null; conflict = false; releaseUncertain = false; mutationUncertain = false; reviewCandidate = null; repairing = false; contextConflict = false; epoch++; pendingVersion++;
        confirmedMissing=null;releaseReviewCandidate=null; if (parked) { ({current,pending,pendingSave,saveUncertain,conflict,importResult,observedAt} = parked);reviewLarge=!reviewFits({document:current.document,releaseReview:current.releaseReview ?? null});reviewedGuard=null;reviewedPendingVersion=-1; parked = null; }
        return result === 'gone' ? {ok:true,alreadyGone:true} : {ok:true};
      } finally { switching = false; busy = false; notify(); }
    }
    async function keepWorking() {
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing) return {ok:false};
      const id = current.session.sessionId; const generation = epoch; busy = true;
      try {
        const response = await fetcher('/api/workbench/session/keep-working',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({expectedSnapshot:current.snapshot})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) {if (response.status === 409) conflict = true;return {ok:false,status:response.status};}
        setCurrent(body); return {ok:true};
      } catch { return {ok:false}; } finally { busy = false; notify(); }
    }
    async function inspectSession() {
      if (!current || busy) return {ok:false};
      const id = current.session.sessionId; const generation = epoch; const version = pendingVersion; confirmedMissing=null; reviewCandidate = null; releaseReviewCandidate = null; busy = true;
      try {
        const response = await fetcher('/api/workbench/session',{method:'GET',headers:{'X-Workbench-Token':token,'X-Workbench-Session':id}});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok || !body.ok || body.session?.sessionId !== id || !Number.isInteger(body.session.revision)) {if(response.status===404 && body.error==='unknown_session'){confirmedMissing={id,epoch:generation};return {ok:false,status:response.status,alreadyGone:true};}return {ok:false,status:response.status};}
        if(!recoveryFenced && (mutationUncertain || saveUncertain || releaseUncertain) && Number.isSafeInteger(body.mutationEpoch) && body.mutationEpoch>=0 && body.mutationEpoch!==current.mutationEpoch){current.mutationEpoch=body.mutationEpoch;pendingFence=null;}
        // An identical full-state fingerprint permits refreshing only the guard;
        // it does not adopt the server document or clear uncertainty flags.
        refreshGuard(body);
        // An inspection is read-only. Repair requires a bounded, explicitly reviewed full snapshot.
        reviewCandidate = null;
        const keys = Object.keys(pending);
        const snapshot = body.snapshot;
        if (body.document && body.releaseReview && /^[a-f0-9]{64}$/.test(body.releaseGuard ?? '') && validSnapshot(snapshot)) {
          const view={localDocument:current.document,localDirty:current.session.dirty,serverDocument:body.document,pending,localSaveReceipt:pendingSave,saveOutcomeUncertain:saveUncertain,localImportAnalysis:importResult,releaseOutcomeUncertain:releaseUncertain,mutationOutcomeUncertain:mutationUncertain,creationOutcomeUncertain:creationUncertain,unlocatedSessionPossible,serverDirty:body.session.dirty,sourceWholeFileDigest:body.wholeFileDigest ?? null,releaseReview:body.releaseReview};
          if(reviewFits(view)) {const text=JSON.stringify(view,null,2);if(text.length <= 256*1024)releaseReviewCandidate={body:structuredClone(body),text,id,generation,version};}
          else releaseReviewCandidate={body:structuredClone(body),view:structuredClone(view),large:true,ticket:++reviewSerial,id,generation,version};
        }
        if (contextConflict && conflict && !repairing && !releaseUncertain && !mutationUncertain && !creationUncertain && !pendingSave && !saveUncertain && !importResult && version === pendingVersion && keys.length && keys.every(key => contextKeys.includes(key)) && body.document && snapshot && /^[a-f0-9]{64}$/.test(snapshot.digest) && Number.isSafeInteger(snapshot.generation) && snapshot.generation >= 0) {
          const view={local:current.document,server:body.document,pending,snapshot};
          if(reviewFits(view)){const text=JSON.stringify(view,null,2);if (text.length <= 256 * 1024) reviewCandidate = {body:structuredClone(body),text,id,generation,version};}
        }
        return {ok:true,serverRevision:body.session.revision};
      } catch { return {ok:false}; } finally { busy = false; notify(); }
    }
    async function fenceRecovery() {
      if(!current || busy || creationUncertain || unlocatedSessionPossible || !(mutationUncertain || saveUncertain || releaseUncertain) || !Number.isSafeInteger(current.mutationEpoch) || current.mutationEpoch<0)return {ok:false};
      const id=current.session.sessionId;const generation=epoch;const expected=current.mutationEpoch;
      if(!pendingFence || pendingFence.id!==id || pendingFence.generation!==generation || pendingFence.expected!==expected){try{const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);pendingFence={id,generation,expected,nonce:Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('')};}catch{return {ok:false};}}
      const fence=pendingFence;busy=true;try{const response=await fetcher('/api/workbench/session/recovery-fence',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({fenceId:fence.nonce})});const body=await response.json();if(!current || epoch!==generation || current.session.sessionId!==id || pendingFence!==fence)return {ok:false,stale:true};if(!response.ok || body.ok!==true || body.mutationEpoch!==expected+1)return {ok:false,status:response.status};current.mutationEpoch=body.mutationEpoch;pendingFence=null;reviewCandidate=null;releaseReviewCandidate=null;reviewedGuard=null;reviewedPendingVersion=-1;recoveryFenced=true;return {ok:true};}catch{return {ok:false};}finally{busy=false;notify();}
    }
    function adoptReleaseReview() {
      const candidate=releaseReviewCandidate;
      if (!candidate || candidate.large || busy || !current || creationUncertain || unlocatedSessionPossible || ((mutationUncertain || saveUncertain || releaseUncertain) && !recoveryFenced) || candidate.id !== current.session.sessionId || candidate.generation !== epoch || candidate.version !== pendingVersion || repairing) return false;
      saveUncertain=false;setCurrent(candidate.body); suggestionRecovery=null; recoveryFenced=false;releaseReviewCandidate=null; reviewCandidate=null; conflict=false; releaseUncertain=false; mutationUncertain=false; contextConflict=false; notify(); return true;
    }
    function largeReviewPayload(){const c=releaseReviewCandidate;if(!c?.large || busy || !current || c.id!==current.session.sessionId || c.generation!==epoch || c.version!==pendingVersion)return null;return {ticket:c.ticket,view:c.view};}
    function startLargeReview(ticket,text){const p=largeReviewPayload();if(!p || p.ticket!==ticket || typeof text!=='string' || !text.length || text.length>32*1024*1024 || (token && text.includes(token)) || (/^[a-f0-9]{64}$/.test(current.session.sessionId) && text.includes(current.session.sessionId)))return false;const bounds=[0];while(bounds[bounds.length-1]<text.length){const start=bounds[bounds.length-1];let end=Math.min(start+64*1024,text.length);if(end<text.length && text.charCodeAt(end-1)>=0xd800 && text.charCodeAt(end-1)<=0xdbff && text.charCodeAt(end)>=0xdc00 && text.charCodeAt(end)<=0xdfff)end--;bounds.push(end);}releaseReviewCandidate.largeText=text;releaseReviewCandidate.bounds=bounds;releaseReviewCandidate.pages=bounds.length-1;releaseReviewCandidate.visited=1;notify();return true;}
    function visitLargeReviewPage(ticket,index){const p=largeReviewPayload();const c=releaseReviewCandidate;if(!p || p.ticket!==ticket || !c.largeText || !Number.isSafeInteger(index) || index<0 || index>=c.pages || index>c.visited)return false;c.visited=Math.max(c.visited,index+1);notify();return true;}
    function largeReviewPage(ticket,index){const p=largeReviewPayload();const c=releaseReviewCandidate;if(!p || p.ticket!==ticket || !c.largeText || !Number.isSafeInteger(index) || index<0 || index>=c.visited)return null;return c.largeText.slice(c.bounds[index],c.bounds[index+1]);}
    function largeReviewProgress(){const p=largeReviewPayload();const c=releaseReviewCandidate;return p ? {ticket:p.ticket,pages:c.pages ?? 0,visited:c.visited ?? 0} : null;}
    function cancelLargeReview(ticket){const p=largeReviewPayload();if(!p || p.ticket!==ticket)return false;releaseReviewCandidate=null;notify();return true;}
    async function adoptLargeReview(){
      const c=releaseReviewCandidate;if(!c?.large || busy || !current || creationUncertain || unlocatedSessionPossible || ((mutationUncertain || saveUncertain || releaseUncertain) && !recoveryFenced) || c.id!==current.session.sessionId || c.generation!==epoch || c.version!==pendingVersion || repairing || !Number.isSafeInteger(c.pages) || c.pages<1 || c.visited!==c.pages || !/^[a-f0-9]{64}$/.test(c.body.releaseStateFingerprint ?? ''))return {ok:false};
      busy=true;try {const response=await fetcher('/api/workbench/session',{method:'GET',headers:{'X-Workbench-Token':token,'X-Workbench-Session':c.id}});const fresh=await response.json();if(releaseReviewCandidate!==c || !current || c.id!==current.session.sessionId || c.generation!==epoch || c.version!==pendingVersion)return {ok:false,stale:true};if(!response.ok || fresh.session?.sessionId!==c.id || !/^[a-f0-9]{64}$/.test(fresh.releaseGuard ?? ''))return {ok:false};if(fresh.releaseStateFingerprint!==c.body.releaseStateFingerprint){releaseReviewCandidate=null;conflict=true;return {ok:false,changed:true};}if(recoveryFenced || (!c.body.releaseReview.pendingSave && !pendingSave))saveUncertain=false;c.body.session=fresh.session;c.body.releaseGuard=fresh.releaseGuard;c.body.mutationEpoch=fresh.mutationEpoch;setCurrent(c.body);suggestionRecovery=null;recoveryFenced=false;reviewedGuard=current.releaseGuard;reviewedPendingVersion=pendingVersion;reviewCandidate=null;conflict=false;releaseUncertain=false;mutationUncertain=false;contextConflict=false;return {ok:true};}catch{return {ok:false};}finally{busy=false;notify();}
    }
    function discardStaleSaveReceipt() {
      if (reviewLocked()) return false;
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !pendingSave || !current.releaseReview || !/^[a-f0-9]{64}$/.test(current.releaseGuard ?? '') || current.releaseReview.pendingSave?.saveId === pendingSave.saveId) return false;
      pendingSave=null; saveUncertain=false; pendingVersion++; releaseReviewCandidate=null; notify(); return true;
    }
    function discardStaleImportResult() {
      if (reviewLocked()) return false;
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !importResult || !current.releaseReview || !/^[a-f0-9]{64}$/.test(current.releaseGuard ?? '') || current.releaseReview.pendingImport?.analysisId === importResult.analysisId) return false;
      importResult=null;pendingVersion++;releaseReviewCandidate=null;notify();return true;
    }
    function adoptReviewed() {
      const candidate = reviewCandidate;
      if (!candidate || busy || !current || !conflict || !contextConflict || repairing || releaseUncertain || mutationUncertain || creationUncertain || pendingSave || saveUncertain || importResult || candidate.id !== current.session.sessionId || candidate.generation !== epoch || candidate.version !== pendingVersion || !Object.keys(pending).length || Object.keys(pending).some(key => !contextKeys.includes(key))) return false;
      setCurrent(candidate.body); reviewCandidate = null; conflict = false; contextConflict = false; repairing = true; notify(); return true;
    }
    async function create(input, options = {}) {
      if (current && reviewLocked()) return {ok:false,needsFullReview:true};
      if (busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain) return {ok:false};
      if (current && (current.session.dirty || conflict || repairing || pendingSave || saveUncertain || importResult || Object.keys(pending).length) && !options.discard) return {ok:false,needsDiscard:true};
      const generation = epoch; const version = pendingVersion; busy = true;
      try {
        const response = await fetcher('/api/workbench/sessions', {method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token},body:JSON.stringify({create:input})});
        const body = await response.json();
        if (!response.ok || !body.ok || !body.session || typeof body.session.sessionId !== 'string' || !body.document) { if (response.status === 408 || response.status >= 500 || response.ok) markCreationUncertain(); return {ok:false,status:response.status}; }
        const newId = body.session.sessionId;
        if (epoch !== generation || pendingVersion !== version) { await clean(newId,body.cleanupToken); return {ok:false,stale:true}; }
        if (current) {
          switching = true;
          const result=await release(current.session.sessionId,{expectedRelease:current.releaseGuard}); if (result !== 'released' && result !== 'gone') { if (result === 'refused') conflict=true; else markReleaseUncertain(); await clean(newId,body.cleanupToken); return result === 'refused' ? {ok:false,refused:true} : {ok:false,releaseUncertain:true}; }
          current = null;
        }
        if (!activate(body)) { await clean(newId,body.cleanupToken); return {ok:false}; }
        return {ok:true};
      } catch { markCreationUncertain(); return {ok:false}; } finally { switching = false; busy = false; notify(); }
    }
    async function sendEdit(edit, patch) {
      // Same-revision imports can change the target of any edit.
      if (!validSnapshot(current?.snapshot)) return {ok:false};
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || !Object.keys(patch).length || (repairing && (edit.op !== 'set_context' || !current.snapshot))) return {ok:false};
      busy = true; const generation = epoch; const id = current.session.sessionId;
      try {
        const response = await fetcher('/api/workbench/session/edit', {method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({expectedRevision:current.session.revision,expectedSnapshot:current.snapshot,edit})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) { if (response.status === 409 && body.error === 'evidence_present') return {ok:false,status:409,evidencePresent:true}; if (response.status === 409) { conflict = true; contextConflict = edit.op === 'set_context'; reviewCandidate = null; repairing = false; } else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return {ok:false,status:response.status,...(body.error === 'evidence_referenced' ? {error:'evidence_referenced'} : {}),...(body.error === 'document_too_large' ? {documentTooLarge:true} : {}),...(body.error === 'repair_confirmation_required' ? {repairRequired:true} : {})}; }
        setCurrent(body); repairing = false; contextConflict = false;
        const bindings = [['editEvidence.id','editEvidence.'],['revoke.acceptance','revoke.'],['intention.capability','intention.']];
        for (const section of [...Object.keys(fieldEditors), 'retireOwnership', 'technicalApplicability']) bindings.push([`${section}.${section === 'technicalApplicability' ? 'section' : 'id'}`, `${section}.`]);
        const retained = new Set(bindings.filter(([target,prefix]) => Object.hasOwn(patch,target) && Object.keys(pending).some(key => key.startsWith(prefix) && key !== target && (!Object.hasOwn(patch,key) || pending[key] !== patch[key]))).map(([target]) => target));
        for (const key of Object.keys(patch)) if (!retained.has(key) && pending[key] === patch[key]) delete pending[key];
        return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function editContext() {
      const patch = Object.fromEntries(contextKeys.filter(key => Object.hasOwn(pending,key)).map(key => [key,pending[key]]));
      return sendEdit({op:'set_context',patch},patch);
    }
    async function removeEvidence(id) {
      if (!(current?.document.evidence ?? []).some(record=>record.id===id)) return {ok:false};
      return sendEdit({op:'delete_record',type:'evidence',id},{removeEvidence:id});
    }
    async function removeIntention(id) {
      if (!(current?.document.capabilities ?? []).some(record=>record.id===id)) return {ok:false};
      return sendEdit({op:'remove_capability_intention',id},{removeIntention:id});
    }
    async function addBankQuestion(entry) {
      if (!current || typeof entry?.path !== 'string' || !entry.path.trim() || typeof entry.question !== 'string' || !entry.question.trim()) return {ok:false};
      if ((current.document.discovery?.questions ?? []).some(question=>question.questionId===entry.path)) return {ok:false,duplicate:true};
      return sendEdit({op:'add_record',type:'question',record:{questionId:entry.path,text:entry.question,applicability:'undecided'}},{bankQuestion:entry.path});
    }
    async function applySection(section) {
      if (!current?.document) return {ok:false};
      const editable = { 'edit.option':['option','statement'], 'edit.constraint':['constraint','statement'], 'edit.dependency':['dependency','statement'], 'edit.risk':['risk','statement'], 'edit.outcome':['outcome','statement'], 'edit.inclusion':['inclusion','statement'], 'edit.exclusion':['exclusion','statement'], 'edit.criterion':['acceptance_criterion','statement'], 'edit.response':['response','text'], 'edit.system':['system','vendor'], 'edit.deliverable':['deliverable','title'], 'edit.milestone':['milestone','title'] };
      const keys = section === 'goldenValue' ? ['goldenValue.mapping','goldenValue.index','goldenValue.side','goldenValue.action','goldenValue.key','goldenValue.type','goldenValue.value','goldenValue.confirm'] : section === 'consumerAdd' ? ['consumerAdd.ownership','consumerAdd.system','consumerAdd.confirm'] : section === 'consumerRemove' ? ['consumerRemove.ownership','consumerRemove.index','consumerRemove.confirm'] : section === 'overrideAdd' ? ['overrideAdd.ownership','overrideAdd.field','overrideAdd.owner'] : section === 'overrideRemove' ? ['overrideRemove.ownership','overrideRemove.index'] : section === 'riskDetail' ? ['riskDetail.id','riskDetail.severity','riskDetail.mitigation'] : section === 'editInclusion' ? ['editInclusion.id','editInclusion.kind','editInclusion.owner','editInclusion.condition'] : section === 'editTolerance' ? ['editTolerance.id','editTolerance.required','editTolerance.value'] : section === 'completeFollowup' ? ['completeFollowup.id'] : section === 'retireScope' ? ['retireScope.type','retireScope.id','retireScope.reason'] : section === 'changeRequest' ? ['changeRequest.statement'] : ['option','constraint','dependency'].includes(section) ? [`${section}.statement`] : section === 'risk' ? ['risk.statement','risk.severity','risk.mitigation'] : section === 'outcome' ? ['outcome.statement'] : section === 'inclusion' ? ['inclusion.statement','inclusion.kind','inclusion.owner','inclusion.condition'] : section === 'exclusion' ? ['exclusion.statement'] : section === 'criterion' ? ['criterion.statement','criterion.deliverable','criterion.required','criterion.tolerance'] : section === 'commercial' ? ['commercial.disposition'] : section === 'applicability' ? ['applicability.id','applicability.value','applicability.reason'] : section === 'followup' ? ['followup.text','followup.owner','followup.condition'] : section === 'includeLink' ? ['includeLink.inclusion','includeLink.deliverable'] : section === 'profile' ? ['profile.value'] : section === 'promote' ? ['promote.response','promote.kind','promote.statement','promote.rationale','promote.role'] : section === 'evidence' ? ['evidence.statement','evidence.label','evidence.source'] : section === 'evidenceLink' ? ['evidenceLink.requirement','evidenceLink.evidence'] : section === 'importDisposition' ? ['importDisposition.id','importDisposition.statement'] : section === 'changeDisposition' ? ['changeDisposition.id','changeDisposition.statement'] : section === 'goldenRename' ? ['goldenRename.mapping','goldenRename.index','goldenRename.name'] : section === 'configEdit' ? ['configEdit.mapping','configEdit.index','configEdit.mode','configEdit.expression','configEdit.parts','configEdit.separator','configEdit.lookup','configEdit.confirm','configEdit.rewrite'] : section === 'object' ? ['object.system','object.name','object.keys'] : section === 'transport' ? ['transport.from','transport.to','transport.owner','transport.product','transport.role'] : section === 'ownership' ? ['ownership.object','ownership.owner','ownership.consumer','ownership.policy'] : section === 'mappingCreate' ? ['mappingCreate.selected','mappingCreate.source','mappingCreate.target'] : section === 'field' ? ['field.mapping','field.source','field.target','field.type','field.required','field.lookup','field.expression','field.parts','field.separator'] : section === 'fieldEdit' ? ['fieldEdit.mapping','fieldEdit.index','fieldEdit.source','fieldEdit.target'] : section === 'golden' ? ['golden.mapping','golden.name','golden.inputKey','golden.inputValue','golden.inputType','golden.inputKey2','golden.inputValue2','golden.inputType2','golden.expectedKey','golden.expectedValue','golden.expectedType','golden.expectedKey2','golden.expectedValue2','golden.expectedType2','golden.expectedKind','golden.error'] : section === 'supersede' ? ['supersede.id','supersede.statement','supersede.rationale','supersede.role','supersede.value'] : editable[section] ? [`${section}.id`,`${section}.value`] : section === 'contradiction' ? ['contradiction.question','contradiction.first','contradiction.second'] : section === 'resolveContradiction' ? ['resolveContradiction.id','resolveContradiction.statement','resolveContradiction.rationale','resolveContradiction.role','resolveContradiction.value'] : section === 'resolveAssumption' ? ['resolveAssumption.id','resolveAssumption.assumption'] : section === 'resolveUnknown' ? ['resolveUnknown.id','resolveUnknown.decision'] : section === 'unknown' ? ['unknown.statement','unknown.owner','unknown.condition','unknown.critical','unknown.blocks'] : section === 'assumptionEdit' ? ['assumptionEdit.id','assumptionEdit.statement'] : section === 'retireRequirement' ? ['retireRequirement.id','retireRequirement.reason'] : section === 'decision' ? ['decision.statement','decision.rationale','decision.role','decision.at','decision.value'] : section === 'decided' ? ['decided.requirement','decided.decision'] : section === 'assumption' ? ['assumption.statement','assumption.owner','assumption.condition','assumption.reviewable'] : section === 'milestone' ? ['milestone.title','milestone.target'] : section === 'discovery' ? ['discovery.notes'] : section === 'question' ? ['question.ref','question.text'] : section === 'response' ? ['response.question','response.text','response.role','response.ref','response.recordedRole','response.recordedAt','response.label','response.sourceRef'] : section === 'system' ? ['system.vendor','system.role','system.auth'] : section === 'requirement' ? ['requirement.id','requirement.statement'] : section === 'sharing' ? ['sharing.type','sharing.id','sharing.value'] : section === 'technical' ? ['technical.operatingNotes'] : section === 'delivery' ? ['delivery.supportRole'] : section === 'scope' ? ['scope.requirement','scope.kind'] : section === 'deliverable' ? ['deliverable.title','deliverable.role'] : section === 'trace' ? ['trace.requirement','trace.deliverable'] : section === 'testtrace' ? ['testtrace.requirement','testtrace.mapping'] : section === 'derived' ? ['derived.requirement','derived.response'] : section === 'condition' ? ['condition.acceptance','condition.id','condition.statement'] : section === 'revoke' ? ['revoke.acceptance','revoke.reason'] : [];
      if (section === 'evidence') keys.push('evidence.observedAt','evidence.environment','evidence.limitations');
      keys.push(...(extraSectionKeys[section] ?? []));
      if (section === 'intention') keys.push('intention.capability','intention.rationale');
      if (section === 'editEvidence') keys.push(...['id','statement','label','source','observedAt','environment','limitations'].map(field=>`editEvidence.${field}`));
      const patch = Object.fromEntries(keys.filter(key => Object.hasOwn(pending,key)).map(key => [key,pending[key]]));
      let edit;
      const mapping = (current?.document.technical?.mappings ?? []).find(item => item.id === (patch['field.mapping'] ?? patch['fieldEdit.mapping'] ?? patch['configEdit.mapping'] ?? patch['goldenRename.mapping'] ?? patch['goldenValue.mapping'] ?? patch['golden.mapping']));
      if (['consumerAdd','consumerRemove','overrideAdd','overrideRemove'].includes(section)) {
        const record=(current?.document.technical?.ownership ?? []).find(item=>item.id === patch[`${section}.ownership`]);const indexValue=patch[`${section}.index`] ?? '';const index=/^(0|[1-9]\d*)$/.test(indexValue) ? Number(indexValue) : -1;
        if (record && (section.startsWith('override') || record.legacy?.refs?.consumers === undefined || record.legacy?.consumerSelectionEdited || patch[`${section}.confirm`] === 'yes')) {
          if (section === 'consumerAdd' && (current?.document.technical?.systems ?? []).some(item=>item.id === patch['consumerAdd.system'] && item.status !== 'retired')) edit={op:'update_record',type:'ownership',id:record.id,patch:{consumerSystemIds:[...record.consumerSystemIds,patch['consumerAdd.system']]}};
          else if (section === 'consumerRemove' && Number.isSafeInteger(index) && index >= 0 && index < record.consumerSystemIds.length) {const consumers=[...record.consumerSystemIds];consumers.splice(index,1);edit={op:'update_record',type:'ownership',id:record.id,patch:{consumerSystemIds:consumers}};}
          else if (section === 'overrideAdd' && patch['overrideAdd.field']?.trim() && patch['overrideAdd.owner']?.trim() && (current?.document.technical?.systems ?? []).filter(item=>item.status === 'active' && (item.legacy?.alias ?? item.id) === patch['overrideAdd.owner']).length === 1) edit={op:'update_record',type:'ownership',id:record.id,patch:{fieldOverrides:[...structuredClone(record.fieldOverrides),{field:patch['overrideAdd.field'],owner:patch['overrideAdd.owner']}]}};
          else if (section === 'overrideRemove' && Number.isSafeInteger(index) && index >= 0 && index < record.fieldOverrides.length) {const overrides=structuredClone(record.fieldOverrides);overrides.splice(index,1);edit={op:'update_record',type:'ownership',id:record.id,patch:{fieldOverrides:overrides}};}
        }
      }
      else if (section === 'riskDetail' && patch['riskDetail.id'] && ['low','medium','high'].includes(patch['riskDetail.severity'])) {const prior=(current?.document.scope?.risks ?? []).find(item=>item.id===patch['riskDetail.id']);if(prior) {const value=patch['riskDetail.mitigation'] ?? '';const change=value !== (prior.mitigation ?? '');edit={op:'update_record',type:'risk',id:prior.id,patch:{severity:patch['riskDetail.severity'],...(change && value ? {mitigation:value} : {})},...(change && !value ? {clear:['mitigation']} : {})};}}
      else if (section === 'editInclusion' && patch['editInclusion.id'] && ['linked','unresolved'].includes(patch['editInclusion.kind']) && (patch['editInclusion.kind'] === 'linked' || (patch['editInclusion.owner']?.trim() && patch['editInclusion.condition']?.trim()))) edit={op:'update_record',type:'inclusion',id:patch['editInclusion.id'],patch:{disposition:patch['editInclusion.kind'] === 'linked' ? {kind:'linked'} : {kind:'unresolved',ownerRole:patch['editInclusion.owner'],condition:patch['editInclusion.condition']}}};
      else if (section === 'editTolerance' && patch['editTolerance.id'] && ['yes','no'].includes(patch['editTolerance.required'])) {const prior=(current?.document.delivery?.acceptanceCriteria ?? []).find(item=>item.id === patch['editTolerance.id']);const value=patch['editTolerance.value'] ?? '';edit={op:'update_record',type:'acceptance_criterion',id:patch['editTolerance.id'],patch:{tolerance:{required:patch['editTolerance.required'] === 'yes',...(value || prior?.tolerance?.value === '' ? {value} : {})}}};}
      else if (section === 'completeFollowup' && patch['completeFollowup.id']) edit={op:'update_record',type:'follow_up',id:patch['completeFollowup.id'],patch:{state:'done'}};
      else if (section === 'retireScope' && ['outcome','inclusion','exclusion','acceptance_criterion','option','constraint','dependency','risk'].includes(patch['retireScope.type']) && patch['retireScope.id'] && patch['retireScope.reason']?.trim()) edit={op:'retire_record',type:patch['retireScope.type'],id:patch['retireScope.id'],reason:patch['retireScope.reason']};
      else if (section === 'changeRequest' && patch['changeRequest.statement']?.trim()) edit={op:'add_record',type:'change_request',record:{statement:patch['changeRequest.statement'],state:'open'}};
      else if (['option','constraint','dependency'].includes(section) && patch[`${section}.statement`]?.trim()) edit={op:'add_record',type:section,record:{statement:patch[`${section}.statement`]}};
      else if (section === 'risk' && patch['risk.statement']?.trim() && ['low','medium','high'].includes(patch['risk.severity'])) edit={op:'add_record',type:'risk',record:{statement:patch['risk.statement'],severity:patch['risk.severity'],...(patch['risk.mitigation'] ? {mitigation:patch['risk.mitigation']} : {})}};
      else if (section === 'outcome' && patch['outcome.statement']?.trim()) edit={op:'add_record',type:'outcome',record:{statement:patch['outcome.statement'],shareable:false}};
      else if (section === 'exclusion' && patch['exclusion.statement']?.trim()) edit={op:'add_record',type:'exclusion',record:{statement:patch['exclusion.statement'],shareable:false}};
      else if (section === 'inclusion' && patch['inclusion.statement']?.trim() && ['linked','unresolved'].includes(patch['inclusion.kind']) && (patch['inclusion.kind'] === 'linked' || (patch['inclusion.owner']?.trim() && patch['inclusion.condition']?.trim()))) edit={op:'add_record',type:'inclusion',record:{statement:patch['inclusion.statement'],shareable:false,disposition:patch['inclusion.kind'] === 'linked' ? {kind:'linked'} : {kind:'unresolved',ownerRole:patch['inclusion.owner'],condition:patch['inclusion.condition']}}};
      else if (section === 'criterion' && patch['criterion.statement']?.trim() && ['yes','no'].includes(patch['criterion.required'])) edit={op:'add_record',type:'acceptance_criterion',record:{statement:patch['criterion.statement'],...(patch['criterion.deliverable'] ? {deliverableId:patch['criterion.deliverable']} : {}),tolerance:{required:patch['criterion.required'] === 'yes',...(patch['criterion.tolerance'] ? {value:patch['criterion.tolerance']} : {})},shareable:false}};
      else if (section === 'commercial' && ['unknown','provided','deferred'].includes(patch['commercial.disposition']) && current?.document.delivery?.commercialInputs) edit={op:'set_delivery_fields',patch:{commercialInputs:{...structuredClone(current.document.delivery.commercialInputs),disposition:patch['commercial.disposition']}}};
      else if (section === 'applicability' && patch['applicability.id'] && ['applicable','not_applicable','undecided'].includes(patch['applicability.value']) && (patch['applicability.value'] !== 'not_applicable' || patch['applicability.reason']?.trim())) edit={op:'update_record',type:'question',id:patch['applicability.id'],patch:{applicability:patch['applicability.value'],...(patch['applicability.value'] === 'not_applicable' ? {notApplicableReason:patch['applicability.reason']} : {})}};
      else if (section === 'followup' && ['followup.text','followup.owner','followup.condition'].every(key => patch[key]?.trim())) edit={op:'add_record',type:'follow_up',record:{text:patch['followup.text'],ownerRole:patch['followup.owner'],condition:patch['followup.condition'],state:'open'}};
      else if (section === 'includeLink' && patch['includeLink.inclusion'] && patch['includeLink.deliverable']) edit={op:'add_link',kind:'delivers',from:{type:'inclusion',id:patch['includeLink.inclusion']},to:{type:'deliverable',id:patch['includeLink.deliverable']}};
      else if (section === 'profile' && ['business_only','integration_design'].includes(patch['profile.value'])) edit={op:'set_profile',profile:patch['profile.value']};
      else if (section === 'promote' && patch['promote.response'] && ['requirement','decision'].includes(patch['promote.kind']) && patch['promote.statement']?.trim() && (patch['promote.kind'] !== 'decision' || (patch['promote.rationale']?.trim() && patch['promote.role']?.trim()))) edit={op:'promote_response',responseId:patch['promote.response'],kind:patch['promote.kind'],statement:patch['promote.statement'],...(patch['promote.kind'] === 'decision' ? {rationale:patch['promote.rationale'],responsibleRole:patch['promote.role']} : {})};
      else if (section === 'evidence' && patch['evidence.statement']?.trim() && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['evidence.label'])) edit={op:'add_record',type:'evidence',record:{statement:patch['evidence.statement'],label:patch['evidence.label'],...(patch['evidence.source'] ? {sourceRef:patch['evidence.source']} : {}),...Object.fromEntries(['observedAt','environment','limitations'].filter(field=>patch[`evidence.${field}`]).map(field=>[field,patch[`evidence.${field}`]]))}};
      else if (section === 'intention' && ['customer_collaboration','ai_design_assistance','suitecentral_connected_pilot','schema_tools'].includes(patch['intention.capability']) && patch['intention.rationale']?.trim()) edit={op:'set_capability_intention',capability:patch['intention.capability'],rationale:patch['intention.rationale']};
      else if (section === 'editEvidence' && (current?.document.evidence ?? []).some(record=>record.id===patch['editEvidence.id']) && patch['editEvidence.statement']?.trim() && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['editEvidence.label'])) {
        const fields={source:'sourceRef',observedAt:'observedAt',environment:'environment',limitations:'limitations'};const changes={statement:patch['editEvidence.statement'],label:patch['editEvidence.label']};const clear=[];
        for(const [key,field] of Object.entries(fields)) if(Object.hasOwn(patch,`editEvidence.${key}`)) {if(patch[`editEvidence.${key}`]) changes[field]=patch[`editEvidence.${key}`];else clear.push(field);}
        edit={op:'update_record',type:'evidence',id:patch['editEvidence.id'],patch:changes,...(clear.length ? {clear} : {})};
      }
      else if (section === 'evidenceLink' && patch['evidenceLink.requirement'] && patch['evidenceLink.evidence']) edit={op:'add_link',kind:'evidenced_by',from:{type:'requirement',id:patch['evidenceLink.requirement']},to:{type:'evidence',id:patch['evidenceLink.evidence']}};
      else if (section === 'importDisposition' && patch['importDisposition.id'] && patch['importDisposition.statement']?.trim()) edit={op:'disposition_import_findings',attachmentId:patch['importDisposition.id'],statement:patch['importDisposition.statement']};
      else if (section === 'changeDisposition' && patch['changeDisposition.id'] && patch['changeDisposition.statement']?.trim()) edit={op:'update_record',type:'change_request',id:patch['changeDisposition.id'],patch:{state:'dispositioned',disposition:patch['changeDisposition.statement']}};
      else if (section === 'object' && patch['object.system'] && patch['object.name']?.trim()) edit = {op:'add_record',type:'object',record:{systemId:patch['object.system'],apiObject:patch['object.name'],keyFields:(patch['object.keys'] ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean)}};
      else if (section === 'transport' && patch['transport.from'] && patch['transport.to'] && ['existing_vendor_connector','partner_product','customer_built','ipaas','squire'].includes(patch['transport.owner']) && ['observe_and_propose','observe_reconcile_apply','own_transport'].includes(patch['transport.role'])) edit = {op:'add_record',type:'transport',record:{fromSystemId:patch['transport.from'],toSystemId:patch['transport.to'],owner:patch['transport.owner'],...(patch['transport.product'] ? {product:patch['transport.product']} : {}),squireRole:patch['transport.role']}};
      else if (section === 'ownership' && patch['ownership.object'] && patch['ownership.owner'] && ['source_wins','target_wins','reject_with_alert','merge_field_level','queue_for_human'].includes(patch['ownership.policy'])) edit = {op:'add_record',type:'ownership',record:{objectId:patch['ownership.object'],ownerSystemId:patch['ownership.owner'],consumerSystemIds:patch['ownership.consumer'] ? [patch['ownership.consumer']] : [],conflictPolicy:patch['ownership.policy'],fieldOverrides:[]}};
      else if (section === 'mappingCreate' && ['yes','no'].includes(patch['mappingCreate.selected'])) edit = {op:'add_record',type:'mapping',record:{...(patch['mappingCreate.source'] ? {sourceObjectId:patch['mappingCreate.source']} : {}),...(patch['mappingCreate.target'] ? {targetObjectId:patch['mappingCreate.target']} : {}),fieldMappings:[],goldenCases:[],selectedForDelivery:patch['mappingCreate.selected'] === 'yes',testsApplicability:'applicable'}};
      else if (section === 'field' && mapping && patch['field.source']?.trim() && patch['field.target']?.trim() && ['direct','lookup','calculation','concatenation'].includes(patch['field.type']) && ['yes','no'].includes(patch['field.required'])) {
        const type=patch['field.type']; const row={sourceField:patch['field.source'],targetField:patch['field.target'],transformationType:type,isRequired:patch['field.required'] === 'yes'};
        let valid=true;
        if (type === 'calculation') { if (!patch['field.expression']?.trim()) valid=false; else row.transformationConfig={type,expression:patch['field.expression']}; }
        if (type === 'concatenation') { const fields=(patch['field.parts'] ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean); if (!fields.length) valid=false; else row.transformationConfig={type,fields,separator:patch['field.separator'] ?? ''}; }
        if (type === 'lookup') { const entries=(patch['field.lookup'] ?? '').split(/\r?\n/).filter(Boolean); const values=Object.create(null); for (const entry of entries) { const position=entry.indexOf('='); const key=entry.slice(0,position); if (position < 1 || ['__proto__','prototype','constructor'].includes(key) || Object.hasOwn(values,key)) { valid=false; break; } values[key]=entry.slice(position+1); } if (!entries.length) valid=false; if (valid) row.transformationConfig={type,lookupTable:'inline',mappings:values}; }
        if (valid) edit={op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:[...structuredClone(mapping.fieldMappings),row]}};
      }
      else if (section === 'configEdit' && mapping && /^(0|[1-9]\d*)$/.test(patch['configEdit.index'] ?? '') && ['direct','lookup','calculation','concatenation'].includes(patch['configEdit.mode'])) {
        const index=Number(patch['configEdit.index']); const original=mapping.fieldMappings[index]; const type=patch['configEdit.mode'];
        if (Number.isSafeInteger(index) && original && (original.transformationType === type || patch['configEdit.confirm'] === 'yes')) {
          const row=structuredClone(original); const same=original.transformationType === type; row.transformationType=type; let valid=true;
          if (type === 'direct') { if (!same) delete row.transformationConfig; }
          else { const config=same ? {...(row.transformationConfig ?? {type})} : {type};
            if (type === 'calculation') { if (!patch['configEdit.expression']?.trim()) valid=false; else config.expression=patch['configEdit.expression']; }
            if (type === 'concatenation') { const raw=patch['configEdit.parts'] ?? ''; const fields=same && Array.isArray(config.fields) && raw === config.fields.join('\n') ? config.fields : raw.split(/\r?\n/).map(value=>value.trim()).filter(Boolean); if (!fields.length) valid=false; else {config.fields=fields;if (!same || config.separator !== undefined || (patch['configEdit.separator'] ?? '') !== '') config.separator=patch['configEdit.separator'] ?? ''; } }
            if (type === 'lookup') {
              const entries=(patch['configEdit.lookup'] ?? '').split(/\r?\n/).filter(Boolean);const inline=same && typeof config.lookupTable === 'string' && config.lookupTable.trimStart().startsWith('{');const seen=new Set();const changes=[];
              for (const entry of entries) {const position=entry.indexOf('=');const key=entry.slice(0,position);if(position < 1 || ['__proto__','prototype','constructor'].includes(key) || seen.has(key)) {valid=false;break;}seen.add(key);changes.push([key,entry.slice(position+1)]);}
              if (!entries.length && !same) valid=false;
              if (valid && inline && entries.length) {try {const table=parseInlineTable(config.lookupTable);let changed=false;for(const [key,value] of changes) {if(Object.hasOwn(table,key) && typeof table[key] !== 'string') {valid=false;break;}if(!Object.hasOwn(table,key) || table[key] !== value) {table[key]=value;changed=true;}}if(changed && patch['configEdit.rewrite'] !== 'yes')valid=false;if(valid && changed) {const rewritten=JSON.stringify(table);if(rewritten.length>20000)valid=false;else config.lookupTable=rewritten;}}catch{valid=false;}}
              else if (valid && !inline) {const values=Object.assign(Object.create(null),same ? config.mappings ?? {} : {});for(const [key,value] of changes) {if(Object.hasOwn(values,key) && typeof values[key] !== 'string') {valid=false;break;}values[key]=value;}if(valid) {config.lookupTable=config.lookupTable ?? 'inline';config.mappings=values;}}
            }
            row.transformationConfig=config;
          }
          if (valid) {const rows=structuredClone(mapping.fieldMappings);rows[index]=row;edit={op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:rows}};}
        }
      }
      else if (section === 'fieldEdit' && mapping && /^(0|[1-9]\d*)$/.test(patch['fieldEdit.index'] ?? '') && patch['fieldEdit.source']?.trim() && patch['fieldEdit.target']?.trim()) { const index=Number(patch['fieldEdit.index']); if (Number.isSafeInteger(index) && index < mapping.fieldMappings.length) { const rows=structuredClone(mapping.fieldMappings); rows[index]={...rows[index],sourceField:patch['fieldEdit.source'],targetField:patch['fieldEdit.target']}; edit={op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:rows}}; } }
      else if (section === 'goldenValue' && mapping && patch['goldenValue.confirm'] === 'yes' && /^(0|[1-9]\d*)$/.test(patch['goldenValue.index'] ?? '') && ['input','expected','error'].includes(patch['goldenValue.side'])) {
        const index=Number(patch['goldenValue.index']);const original=mapping.goldenCases[index];const side=patch['goldenValue.side'];const action=patch['goldenValue.action'] ?? 'set';const raw=patch['goldenValue.value'] ?? '';const type=patch['goldenValue.type'];let value;let valid=!!original && Number.isSafeInteger(index) && ['set','add','remove','replace'].includes(action);
        if (side === 'error') {valid=valid && action === 'set' && typeof original.expected?.error === 'string' && raw.trim().length > 0 && raw.length <= 200;value=raw;}
        else if (action !== 'remove') {
          if (type === 'text') value=raw;
          else if (type === 'number') {const parsed=parsePreservedNumber(raw);valid=parsed.ok;value=parsed.value;}
          else if (type === 'boolean' && ['true','false'].includes(raw)) value=raw === 'true';else if (type === 'null' && raw === '') value=null;else if (type === 'object' && raw === '') value={};else if (type === 'array' && raw === '') value=[];else valid=false;
        }
        const key=patch['goldenValue.key'] ?? '';const pointer=key.startsWith('/');let parts=[];
        if (side !== 'error') {
          if (!key.trim() || (pointer && /~(?![01])/.test(key))) valid=false;
          parts=(pointer ? key.slice(1).split('/').map(part=>part.replace(/~1/g,'/').replace(/~0/g,'~')) : [key]);
          if (parts.length > 24 || parts.some(part=>!part || ['__proto__','prototype','constructor'].includes(part))) valid=false;
        }
        const cases=valid ? structuredClone(mapping.goldenCases) : null;
        if (valid && side === 'error') cases[index].expected.error=value;
        if (valid && side !== 'error') {
          let parent=side === 'input' ? cases[index].input?.fields : cases[index].expected?.fields;
          if (!parent || typeof parent !== 'object' || Array.isArray(parent)) valid=false;
          for (let n=0;valid && n<parts.length;n++) {
            const part=parts[n];const last=n===parts.length-1;const array=Array.isArray(parent);const exists=Object.hasOwn(parent,part);
            if (array && (!/^(0|[1-9]\d*)$/.test(part) || Number(part)>=10000 || parent.length>10000 || Number(part)>parent.length || (Number(part)===parent.length && (!last || action !== 'add')))) {valid=false;break;}
            if (!last) {if(!exists){valid=false;break;}parent=parent[part];if (!parent || typeof parent !== 'object')valid=false;continue;}
            if (action === 'add') {if(exists || (!array && Object.keys(parent).length>=10000) || (array && Number(part)!==parent.length)) {valid=false;break;}if(array)parent.push(value);else parent[part]=value;}
            else if (action === 'remove') {if(!exists){valid=false;break;}if(array)parent.splice(Number(part),1);else delete parent[part];}
            else if (action === 'replace') {if(!exists){valid=false;break;}parent[part]=value;}
            else {if (!exists && pointer){valid=false;break;}if(exists) {const previous=parent[part];if ((previous !== null && typeof previous === 'object') || (previous === null ? value !== null : value === null || typeof previous !== typeof value)) {valid=false;break;}}else if(Object.keys(parent).length>=10000){valid=false;break;}parent[part]=value;}
          }
        }
        if (valid) edit={op:'update_record',type:'mapping',id:mapping.id,patch:{goldenCases:cases}};
      }
      else if (section === 'goldenRename' && mapping && /^(0|[1-9]\d*)$/.test(patch['goldenRename.index'] ?? '') && patch['goldenRename.name']?.trim()) {const index=Number(patch['goldenRename.index']);if (Number.isSafeInteger(index) && index < mapping.goldenCases.length) {const cases=structuredClone(mapping.goldenCases);cases[index]={...cases[index],name:patch['goldenRename.name']};edit={op:'update_record',type:'mapping',id:mapping.id,patch:{goldenCases:cases}};}}
      else if (section === 'golden' && mapping && patch['golden.name']?.trim() && patch['golden.inputKey']?.trim()) {
        const scalar=(value,type) => { if (type === 'text') return {ok:true,value}; if (type === 'number') return parsePreservedNumber(value); if (type === 'boolean' && ['true','false'].includes(value)) return {ok:true,value:value === 'true'}; if (type === 'null' && value === '') return {ok:true,value:null}; return {ok:false}; };
        const fields=(prefix) => {const result=Object.create(null);for (const suffix of ['', '2']) {const key=patch[`golden.${prefix}Key${suffix}`] ?? '';if (!key && suffix === '2') continue;if (!key.trim() || ['__proto__','prototype','constructor'].includes(key) || Object.hasOwn(result,key)) return null;const parsed=scalar(patch[`golden.${prefix}Value${suffix}`] ?? '',patch[`golden.${prefix}Type${suffix}`] ?? 'text');if(!parsed.ok)return null;result[key]=parsed.value;}return result;};
        const input=fields('input');const kind=patch['golden.expectedKind'] ?? 'fields';const output=kind === 'fields' ? fields('expected') : null;const expected=kind === 'error' && patch['golden.error']?.trim() && patch['golden.error'].length <= 200 ? {error:patch['golden.error']} : output ? {fields:output} : null;
        if (input && expected) {const example={name:patch['golden.name'],input:{fields:input,metadata:{}},expected};edit={op:'update_record',type:'mapping',id:mapping.id,patch:{goldenCases:[...structuredClone(mapping.goldenCases),example]}};}
      }
      else if (section === 'supersede'  && patch['supersede.id'] && ['supersede.statement','supersede.rationale','supersede.role'].every(key => patch[key]?.trim())) edit = {op:'supersede_decision',decisionId:patch['supersede.id'],decision:{statement:patch['supersede.statement'],rationale:patch['supersede.rationale'],responsibleRole:patch['supersede.role'],...(patch['supersede.value'] ? {selectedValue:patch['supersede.value']} : {})}};
      else if (editable[section] && patch[`${section}.id`] && Object.hasOwn(patch,`${section}.value`)) edit = {op:'update_record',type:editable[section][0],id:patch[`${section}.id`],patch:{[editable[section][1]]:patch[`${section}.value`]}};
      else if (section === 'contradiction' && patch['contradiction.question'] && patch['contradiction.first'] && patch['contradiction.second'] && patch['contradiction.first'] !== patch['contradiction.second'] && [patch['contradiction.first'],patch['contradiction.second']].every(id => (current?.document.discovery?.responses ?? []).some(response => response.id === id && response.questionId === patch['contradiction.question']))) edit = {op:'add_record',type:'contradiction',record:{questionId:patch['contradiction.question'],responseIds:[patch['contradiction.first'],patch['contradiction.second']]}};
      else if (section === 'resolveContradiction' && patch['resolveContradiction.id'] && ['resolveContradiction.statement','resolveContradiction.rationale','resolveContradiction.role'].every(key => patch[key]?.trim())) edit = {op:'resolve_contradiction',contradictionId:patch['resolveContradiction.id'],decision:{statement:patch['resolveContradiction.statement'],rationale:patch['resolveContradiction.rationale'],responsibleRole:patch['resolveContradiction.role'],...(patch['resolveContradiction.value'] ? {selectedValue:patch['resolveContradiction.value']} : {})},affectedLinks:[]};
      else if (section === 'resolveAssumption' && patch['resolveAssumption.id'] && patch['resolveAssumption.assumption']) edit = {op:'update_record',type:'unknown',id:patch['resolveAssumption.id'],patch:{resolution:{kind:'assumption',assumptionId:patch['resolveAssumption.assumption']}}};
      else if (section === 'resolveUnknown' && patch['resolveUnknown.id'] && patch['resolveUnknown.decision']) edit = {op:'update_record',type:'unknown',id:patch['resolveUnknown.id'],patch:{resolution:{kind:'decision',decisionId:patch['resolveUnknown.decision']}}};
      else if (section === 'unknown' && ['unknown.statement','unknown.owner','unknown.condition'].every(key => patch[key]?.trim()) && ['yes','no'].includes(patch['unknown.critical']) && ['none','business_review','technical_handoff','both'].includes(patch['unknown.blocks'])) edit = {op:'add_record',type:'unknown',record:{statement:patch['unknown.statement'],ownerRole:patch['unknown.owner'],resolutionCondition:patch['unknown.condition'],critical:patch['unknown.critical'] === 'yes',blocks:patch['unknown.blocks'] === 'both' ? ['business_review','technical_handoff'] : patch['unknown.blocks'] === 'none' ? [] : [patch['unknown.blocks']]}};
      else if (section === 'assumptionEdit' && patch['assumptionEdit.id'] && Object.hasOwn(patch,'assumptionEdit.statement')) edit = {op:'update_record',type:'assumption',id:patch['assumptionEdit.id'],patch:{statement:patch['assumptionEdit.statement']}};
      else if (section === 'retireRequirement' && patch['retireRequirement.id'] && patch['retireRequirement.reason']?.trim()) edit = {op:'retire_record',type:'requirement',id:patch['retireRequirement.id'],reason:patch['retireRequirement.reason']};
      else if (section === 'decision' && ['decision.statement','decision.rationale','decision.role','decision.at'].every(key => patch[key]?.trim())) edit = {op:'add_record',type:'decision',record:{statement:patch['decision.statement'],rationale:patch['decision.rationale'],responsibleRole:patch['decision.role'],decidedAt:patch['decision.at'],...(patch['decision.value'] ? {selectedValue:patch['decision.value']} : {}),shareable:false}};
      else if (section === 'decided' && patch['decided.requirement'] && patch['decided.decision']) edit = {op:'add_link',kind:'decided_by',from:{type:'requirement',id:patch['decided.requirement']},to:{type:'decision',id:patch['decided.decision']}};
      else if (section === 'assumption' && ['assumption.statement','assumption.owner','assumption.condition'].every(key => patch[key]?.trim()) && ['yes','no'].includes(patch['assumption.reviewable'])) edit = {op:'add_record',type:'assumption',record:{statement:patch['assumption.statement'],ownerRole:patch['assumption.owner'],condition:patch['assumption.condition'],reviewable:patch['assumption.reviewable'] === 'yes'}};
      else if (section === 'milestone' && patch['milestone.title']?.trim()) edit = {op:'add_record',type:'milestone',record:{title:patch['milestone.title'],...(patch['milestone.target'] ? {target:patch['milestone.target']} : {}),shareable:false}};
      else if (section === 'discovery' && Object.hasOwn(patch,'discovery.notes')) edit = {op:'set_interview_notes',text:patch['discovery.notes']};
      else if (section === 'question' && patch['question.ref']?.trim() && patch['question.text']?.trim()) edit = {op:'add_record',type:'question',record:{questionId:patch['question.ref'],text:patch['question.text'],applicability:'undecided'}};
      else if (section === 'response' && ['response.question','response.text','response.role','response.ref','response.recordedRole','response.recordedAt'].every(key => patch[key]?.trim()) && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['response.label'] ?? 'reported')) edit = {op:'add_record',type:'response',record:{questionId:patch['response.question'],text:patch['response.text'],respondentRole:patch['response.role'],respondentRef:patch['response.ref'],recordedByRole:patch['response.recordedRole'],recordedAt:patch['response.recordedAt'],evidenceLabel:patch['response.label'] ?? 'reported',...(patch['response.sourceRef'] ? {sourceRef:patch['response.sourceRef']} : {})}};
      else if (section === 'system' && patch['system.vendor']?.trim()) edit = {op:'add_record',type:'system',record:{vendor:patch['system.vendor'],...(patch['system.role'] ? {role:patch['system.role']} : {}),...(patch['system.auth'] ? {authModel:patch['system.auth']} : {})}};
      else if (section === 'requirement' && patch['requirement.id'] && Object.hasOwn(patch,'requirement.statement')) edit = {op:'update_record',type:'requirement',id:patch['requirement.id'],patch:{statement:patch['requirement.statement']}};
      else if (section === 'sharing' && ['requirement','deliverable','outcome','inclusion','exclusion','acceptance_criterion','milestone'].includes(patch['sharing.type']) && patch['sharing.id'] && ['share','private'].includes(patch['sharing.value'])) edit = {op:'mark_shareable',type:patch['sharing.type'],id:patch['sharing.id'],shareable:patch['sharing.value'] === 'share'};
      else if (section === 'technical' && Object.hasOwn(patch,'technical.operatingNotes')) edit = {op:'set_technical_fields',patch:{operatingNotes:patch['technical.operatingNotes']}};
      else if (section === 'delivery' && Object.hasOwn(patch,'delivery.supportRole')) edit = patch['delivery.supportRole'] === '' ? {op:'set_delivery_fields',patch:{},clear:['supportRole']} : {op:'set_delivery_fields',patch:{supportRole:patch['delivery.supportRole']}};
      else if (section === 'scope' && patch['scope.requirement'] && ['business','integration'].includes(patch['scope.kind'] ?? 'business')) edit = {op:'add_record',type:'requirement',record:{statement:patch['scope.requirement'],kind:patch['scope.kind'] ?? 'business',sourceResponseIds:[],shareable:false}};
      else if (section === 'deliverable' && patch['deliverable.title']?.trim() && patch['deliverable.role']?.trim()) edit = {op:'add_record',type:'deliverable',record:{title:patch['deliverable.title'],responsibleRole:patch['deliverable.role'],shareable:false}};
      else if (section === 'trace' && patch['trace.requirement'] && patch['trace.deliverable']) edit = {op:'add_link',kind:'satisfied_by',from:{type:'requirement',id:patch['trace.requirement']},to:{type:'deliverable',id:patch['trace.deliverable']}};
      else if (section === 'testtrace' && patch['testtrace.requirement'] && patch['testtrace.mapping']) edit = {op:'add_link',kind:'tested_by',from:{type:'requirement',id:patch['testtrace.requirement']},to:{type:'mapping',id:patch['testtrace.mapping']}};
      else if (section === 'derived' && patch['derived.requirement'] && patch['derived.response']) edit = {op:'add_link',kind:'derived_from',from:{type:'requirement',id:patch['derived.requirement']},to:{type:'response',id:patch['derived.response']}};
      else if (section === 'condition' && patch['condition.acceptance'] && patch['condition.id'] && patch['condition.statement']?.trim()) edit = {op:'disposition_condition',acceptanceId:patch['condition.acceptance'],conditionId:patch['condition.id'],statement:patch['condition.statement']};
      else if (section === 'revoke' && (current?.document.history?.acceptances ?? []).some(record=>record.id===patch['revoke.acceptance'] && !record.revokedAt) && patch['revoke.reason']?.trim()) edit = {op:'revoke_acceptance',acceptanceId:patch['revoke.acceptance'],reason:patch['revoke.reason']};
      if (Object.hasOwn(fieldEditors, section)) {
        const [type, fields] = fieldEditors[section];
        const update = Object.fromEntries(fields.filter(field => Object.hasOwn(patch, `${section}.${field}`)).map(field => [field, patch[`${section}.${field}`]]));
        if (Object.values(update).some(value => typeof value !== 'string' || value.length > 20000)) return {ok:false};
        for (const field of ['reviewable', 'critical', 'selectedForDelivery']) if (Object.hasOwn(update, field)) {
          if (!['yes', 'no'].includes(update[field])) return {ok:false};
          update[field] = update[field] === 'yes';
        }
        if (Object.hasOwn(update, 'keyFields')) update.keyFields = update.keyFields.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
        if (Object.hasOwn(update, 'blocks')) {
          if (!['none', 'business_review', 'technical_handoff', 'both'].includes(update.blocks)) return {ok:false};
          update.blocks = update.blocks === 'none' ? [] : update.blocks === 'both' ? ['business_review', 'technical_handoff'] : [update.blocks];
        }
        if (section === 'assumptionEdit' && Object.hasOwn(patch, 'assumptionEdit.statement')) update.statement = patch['assumptionEdit.statement'];
        if (!patch[`${section}.id`] || !Object.keys(update).length || Object.values(update).some(value => typeof value === 'string' && value.length > 20000)) return {ok:false};
        edit = {op:'update_record', type, id:patch[`${section}.id`], patch:update};
      }
      if (section === 'technicalApplicability') {
        const target = patch['technicalApplicability.section']; const value = patch['technicalApplicability.value']; const reason = patch['technicalApplicability.reason'];
        if (!['integration_design','mapping_tests'].includes(target) || !['applicable','not_applicable'].includes(value) || (value === 'not_applicable' && (!reason?.trim() || reason.length > 20000))) return {ok:false};
        const markers = (current?.document.technical?.notApplicable ?? []).filter(item => item.section !== target);
        if (value === 'not_applicable') markers.push({section:target, reason});
        edit = {op:'set_technical_fields', patch:{notApplicable:markers}};
      }
      if (section === 'retireOwnership') {
        if (!patch['retireOwnership.id'] || !patch['retireOwnership.reason']?.trim() || patch['retireOwnership.reason'].length > 20000) return {ok:false};
        edit = {op:'retire_record', type:'ownership', id:patch['retireOwnership.id'], reason:patch['retireOwnership.reason']};
      }
      if (section === 'removeLink' && (current?.document.links ?? []).some(link => link.id === patch['removeLink.id'])) edit = {op:'remove_link', id:patch['removeLink.id']};
      if (section === 'transportEvidence' && patch['transportEvidence.transport'] && patch['transportEvidence.evidence']) edit = {op:'add_link', kind:'evidenced_by', from:{type:'transport', id:patch['transportEvidence.transport']}, to:{type:'evidence', id:patch['transportEvidence.evidence']}};
      if (section === 'deliveryDetails') {
        const fields = ['estimateBasis', 'handoffRole'];
        const update = Object.fromEntries(fields.filter(field => Object.hasOwn(patch, `deliveryDetails.${field}`)).map(field => [field, patch[`deliveryDetails.${field}`]]));
        if (Object.keys(update).length) edit = {op:'set_delivery_fields', patch:update};
      }
      if (section === 'commercialBasis' && Object.hasOwn(patch, 'commercialBasis.basis')) edit = {op:'set_delivery_fields', patch:{commercialInputs:{...current?.document.delivery.commercialInputs, basis:patch['commercialBasis.basis']}}};
      if (section === 'technicalDetails') {
        const prior = current?.document.technical;
        edit = {op:'set_technical_fields', patch:{architecture:{...prior.architecture, ...(Object.hasOwn(patch, 'technicalDetails.summary') ? {summary:patch['technicalDetails.summary']} : {}), ...(Object.hasOwn(patch, 'technicalDetails.diagramText') ? {diagramText:patch['technicalDetails.diagramText']} : {})}, ...(Object.hasOwn(patch, 'technicalDetails.implementationNotes') ? {implementationNotes:patch['technicalDetails.implementationNotes']} : {})}};
      }
      if (section === 'exception') {
        const record = Object.fromEntries(['id','type','description','severity','disposition'].map(field => [field, patch[`exception.${field}`]]));
        if (Object.values(record).some(value => !value?.trim()) || (current?.document.technical.v1.exceptions ?? []).some(item => item.id === record.id)) return {ok:false};
        edit = {op:'set_technical_fields', patch:{v1:{...current.document.technical.v1, exceptions:[...current.document.technical.v1.exceptions, record]}}};
      }
      if (["removeLink","transportEvidence","deliveryDetails","commercialBasis","technicalDetails","exception"].includes(section) && Object.values(patch).some(value => typeof value !== 'string' || value.length > 20000)) return {ok:false};
      if (!edit) return {ok:false};
      if (section === 'inclusion' && patch['inclusion.kind'] === 'linked') {if (patch['inclusion.owner']) delete patch['inclusion.owner'];if (patch['inclusion.condition']) delete patch['inclusion.condition'];}
      if (section === 'applicability' && patch['applicability.value'] !== 'not_applicable' && patch['applicability.reason']) delete patch['applicability.reason'];
      if (section === 'promote' && patch['promote.kind'] === 'requirement') {if (patch['promote.rationale']) delete patch['promote.rationale'];if (patch['promote.role']) delete patch['promote.role'];}
      return sendEdit(edit,patch);
    }
    async function save(confirm) {
      if (confirm && reviewLocked()) return {ok:false,needsFullReview:true};
      if (pendingSave && (!confirm || pendingSave.revision !== current?.session.revision)) return {ok:false,savePending:true};
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || Object.keys(pending).length || (!confirm && pendingSave) || (confirm && (!pendingSave || pendingSave.revision !== current.session.revision))) return {ok:false};
      busy = true; const id = current.session.sessionId; const generation = epoch;
      try {
        const request = confirm ? {expectedSnapshot:current.snapshot,expectedRelease:current.releaseGuard,confirm:{revision:pendingSave.revision,digest:pendingSave.digest,saveId:pendingSave.saveId}} : {expectedSnapshot:current.snapshot};
        const response = await fetcher('/api/workbench/session/save',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify(request)});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) { if (response.status === 409 && ['stale_save','session_changed','mutation_epoch_changed'].includes(body.error)) conflict = true; else if (response.status === 408 || response.status >= 500 || response.ok) { if (confirm) markMutationUncertain(); else markSaveUncertain(); } return {ok:false,status:response.status,...(body.error === 'save_too_large' ? {tooLarge:true} : {})}; }
        if (!confirm) {
          const file = body.file;
          if (!file || typeof file.name !== 'string' || typeof file.bytes !== 'string' || file.revision !== current.session.revision || !/^[a-f0-9]{64}$/.test(file.digest) || !/^[a-f0-9]{64}$/.test(file.saveId ?? '')) { markSaveUncertain(); return {ok:false}; }
          pendingSave = {revision:file.revision,digest:file.digest,saveId:file.saveId}; setCurrent(body); return {ok:true,file};
        }
        pendingSave = null; setCurrent(body); return {ok:true};
      } catch { if (confirm) markMutationUncertain(); else markSaveUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function cancelSave() {
      if (reviewLocked()) return {ok:false,needsFullReview:true};
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !pendingSave) return {ok:false};
      busy = true; const id = current.session.sessionId; const generation = epoch;
      try {
        const response = await fetcher('/api/workbench/session/save',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({cancel:true,saveId:pendingSave.saveId,expectedSnapshot:current.snapshot,expectedRelease:current.releaseGuard})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.saveCancelled || !body.session || body.session.sessionId !== id || !body.document) { if(response.status===409 && ['stale_save','session_changed','mutation_epoch_changed'].includes(body.error))conflict=true;else markSaveUncertain(); return {ok:false,status:response.status}; }
        setCurrent(body); pendingSave = null; saveUncertain = false; return {ok:true};
      } catch { markSaveUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function revisionAction(route, fields, consumed = {}) {
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || Object.keys(pending).some(key => !Object.hasOwn(consumed,key))) return {ok:false};
      const id = current.session.sessionId; const generation = epoch; busy = true;
      try {
        const response = await fetcher(`/api/workbench/session/${route}`,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({expectedRevision:current.session.revision,expectedSnapshot:current.snapshot,...fields})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) { if (response.status === 409) conflict = true; else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return {ok:false,status:response.status}; }
        setCurrent(body); for (const key of Object.keys(consumed)) if (pending[key] === consumed[key]) delete pending[key]; return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function recordAcceptance() {
      const keys = ['acceptance.baselineId','acceptance.audience','acceptance.actorRole','acceptance.actorRef','acceptance.sourceRef','acceptance.disposition','acceptance.conditions'];
      keys.push('acceptance.supersedes');
      const consumed = Object.fromEntries(keys.filter(key => Object.hasOwn(pending,key)).map(key => [key,pending[key]]));
      const conditions = (consumed['acceptance.conditions'] ?? '').split(/\r?\n/).filter(value => value.trim()).map(statement => ({statement}));
      const fields = {baselineId:consumed['acceptance.baselineId'],audience:consumed['acceptance.audience'] ?? 'internal_full',actorRole:consumed['acceptance.actorRole'],actorRef:consumed['acceptance.actorRef'],sourceRef:consumed['acceptance.sourceRef'],disposition:consumed['acceptance.disposition'] ?? 'accepted',conditions};
      if (consumed['acceptance.supersedes']) fields.supersedes = consumed['acceptance.supersedes'];
      if (![fields.baselineId,fields.actorRole,fields.actorRef,fields.sourceRef].every(value => typeof value === 'string' && value.trim()) || !['internal_full','external_review'].includes(fields.audience) || !['accepted','accepted_with_conditions','rejected'].includes(fields.disposition) || (fields.disposition === 'accepted_with_conditions' ? conditions.length === 0 : conditions.length !== 0)) return {ok:false};
      return revisionAction('acceptance',fields,consumed);
    }
    async function generatePackage(baselineId,audience) {
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || typeof baselineId !== 'string' || !baselineId || !['internal_full','external_review'].includes(audience)) return {ok:false};
      const id = current.session.sessionId; const generation = epoch; busy = true;
      try {
        const response = await fetcher('/api/workbench/session/packages',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({expectedRevision:current.session.revision,expectedSnapshot:current.snapshot,baselineId,audience})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        // Package DTOs must not carry session authority. Refresh it separately,
        // and only if the entire previously displayed state is unchanged.
        try {const check=await fetcher('/api/workbench/session',{method:'GET',headers:{'X-Workbench-Token':token,'X-Workbench-Session':id}});const fresh=await check.json();if(epoch === generation && current?.session.sessionId === id && check.ok && fresh.session?.sessionId === id)refreshGuard(fresh);} catch { /* Keep the old guard; later actions fail closed. */ }
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok || !body.ok) return {ok:false,status:response.status};
        const names = ['discovery.md','scope-proposal.md','technical-handoff.md','index.html','package-manifest.json'];
        if (!body.artifacts || Object.keys(body.artifacts).length !== names.length || names.some(name => typeof body.artifacts[name] !== 'string') || JSON.stringify(body).includes(token) || JSON.stringify(body).includes(id)) return {ok:false};
        return {ok:true,artifacts:body.artifacts};
      } catch { return {ok:false}; } finally { busy = false; notify(); }
    }
    async function testMappings(mappingIds, options = {}) {
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !Array.isArray(mappingIds) || !mappingIds.length || mappingIds.length > 2000 || mappingIds.some(id => typeof id !== 'string') || new Set(mappingIds).size !== mappingIds.length) return {ok:false};
      if (Object.keys(pending).length) return {ok:false,needsEdits:true};
      const review=current.releaseReview; const overwriting=!!review?.contractValidation || mappingIds.some(key=>Object.hasOwn(review?.technicalChecks ?? {},key));
      if (overwriting && reviewLocked()) return {ok:false,needsFullReview:true};
      if (overwriting && (!options.confirmEvidenceOverwrite || !/^[a-f0-9]{64}$/.test(current.releaseGuard ?? ''))) return {ok:false,needsEvidenceReview:true};
      const id = current.session.sessionId; const generation = epoch; busy = true;
      try {
        const response = await fetcher('/api/workbench/session/test-mappings',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({mappingIds,expectedSnapshot:current.snapshot,...(overwriting ? {expectedRelease:current.releaseGuard,confirmEvidenceOverwrite:true} : {})})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) { const unchanged=!response.ok && refreshGuard(body); if (response.status === 409 && ['session_changed','mutation_epoch_changed'].includes(body.error) && !unchanged) conflict = true; else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return unchanged && response.status === 409 && body.error === 'session_changed' ? {ok:false,status:409,needsEvidenceReview:true} : {ok:false,status:response.status,...(body.error === 'contract_validation_unavailable_too_large' ? {tooLarge:true} : {})}; }
        setCurrent(body); return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function clearEvidence() {
      if (reviewLocked()) return {ok:false,needsFullReview:true};
      const review = current?.releaseReview;
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !review || !/^[a-f0-9]{64}$/.test(current.releaseGuard ?? '') || (!Object.keys(review.technicalChecks ?? {}).length && !review.contractValidation)) return {ok:false};
      const id=current.session.sessionId; const generation=epoch; busy=true;
      try {
        const response=await fetcher('/api/workbench/session/clear-evidence',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({expectedRelease:current.releaseGuard})});
        const body=await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok || !body.ok || body.session?.sessionId !== id || !body.document) { if (response.status === 409) conflict=true; else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return {ok:false,status:response.status}; }
        setCurrent(body); return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy=false; notify(); }
    }
    async function cancelReviewedBlocker(kind) {
      if (reviewLocked()) return {ok:false,needsFullReview:true};
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !validSnapshot(current.snapshot)) return {ok:false};
      const review=current.releaseReview; const entry=review?.[kind];
      const key=kind === 'pendingSave' ? 'saveId' : kind === 'pendingImport' ? 'analysisId' : null;
      if (!key || !entry || !/^[a-f0-9]{64}$/.test(entry[key] ?? '')) return {ok:false};
      const id=current.session.sessionId; const generation=epoch; const request=kind === 'pendingSave' ? {cancel:true,saveId:entry.saveId,expectedSnapshot:current.snapshot,expectedRelease:current.releaseGuard} : {mode:'cancel',analysisId:entry.analysisId,expectedSnapshot:current.snapshot,expectedRelease:current.releaseGuard}; busy=true;
      try {
        const response=await fetcher(kind === 'pendingSave' ? '/api/workbench/session/save' : '/api/workbench/session/import/apply',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify(request)});
        const body=await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || body.session?.sessionId !== id || !body.document) { if (response.status === 409) conflict=true; else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return {ok:false,status:response.status}; }
        setCurrent(body); if (kind === 'pendingSave') {pendingSave=null;saveUncertain=false;} else importResult=null; return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy=false; notify(); }
    }
    async function analyzeImport(bytes, options = {}) {
      if (current?.releaseReview?.pendingImport && reviewLocked()) return {ok:false,needsFullReview:true};
      if (!validSnapshot(current?.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !(bytes instanceof Uint8Array)) return {ok:false};
      if (importResult && !options.discard) return {ok:false,needsDiscard:true};
      if (importResult && (!/^[a-f0-9]{64}$/.test(current.releaseGuard ?? '') || current.releaseReview?.pendingImport?.analysisId !== importResult.analysisId)) return {ok:false,needsCurrentReview:true};
      if (bytes.byteLength > 5 * 1024 * 1024) return {ok:false,status:413};
      let binary = ''; for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset,offset + 32768));
      const id = current.session.sessionId; const generation = epoch; busy = true;
      try {
        const response = await fetcher('/api/workbench/session/import/analyze',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify({fileBase64:btoa(binary),expectedSnapshot:current.snapshot,...(importResult ? {priorAnalysisId:importResult.analysisId,expectedRelease:current.releaseGuard,confirmReplaceAnalysis:true} : {})})});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok) refreshGuard(body);
        if (!response.ok || !body.ok || !body.session || body.session.sessionId !== id || !body.document) { if (response.status === 409 && body.error === 'analysis_pending') return {ok:false,status:409,analysisPending:true}; if (response.status === 409 && ['session_changed','mutation_epoch_changed'].includes(body.error)) conflict = true; else if (response.status === 408 || response.status >= 500 || response.ok) markMutationUncertain(); return {ok:false,status:response.status}; }
        if (!/^[a-f0-9]{64}$/.test(body.analysisId ?? '') || !validSnapshot(body.snapshot)) {markMutationUncertain();return {ok:false};} setCurrent(body); importResult = {analysisId:body.analysisId,snapshot:body.snapshot,comparison:body.comparison ?? null,report:body.report ?? null,summary:body.summary ?? null,sourceFormat:body.sourceFormat}; return {ok:true};
      } catch { markMutationUncertain(); return {ok:false}; } finally { busy = false; notify(); }
    }
    async function applyImport(mode, options = {}) {
      if (reviewLocked()) return {ok:false,needsFullReview:true};
      if (!current || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || !importResult || !['replace','cancel','new_session'].includes(mode) || (mode === 'new_session' && parked)) return {ok:false};
      if (mode === 'replace' && (pendingSave || saveUncertain)) return {ok:false,savePending:true};
      if (mode === 'replace' && (current.session.dirty || Object.keys(pending).length) && !options.discard) return {ok:false,needsDiscard:true};
      const id = current.session.sessionId; const generation = epoch; busy = true; switching = mode === 'replace';
      try {
        const request = {mode,analysisId:importResult.analysisId,expectedSnapshot:importResult.snapshot,expectedRelease:current.releaseGuard,...(mode === 'replace' ? {confirmUnsaved:true} : {})};
        const response = await fetcher('/api/workbench/session/import/apply',{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify(request)});
        const body = await response.json();
        if (epoch !== generation || !current || current.session.sessionId !== id) return {ok:false,stale:true};
        if (!response.ok || !body.ok || !body.session || typeof body.session.sessionId !== 'string' || (mode === 'new_session' ? body.session.sessionId === id : body.session.sessionId !== id) || !body.document) { if (!response.ok) refreshGuard(body); if (response.status === 409 && body.error === 'evidence_present') return {ok:false,status:409,evidencePresent:true}; if (response.status === 409 && ['analysis_stale','session_changed','mutation_epoch_changed'].includes(body.error)) conflict = true; else if (response.status === 408 || response.status >= 500 || response.ok) {markMutationUncertain();if(mode === 'new_session')unlocatedSessionPossible=true;} return {ok:false,status:response.status}; }
        if (mode === 'new_session') { parked = {current:body,pending:{},pendingSave:null,saveUncertain:false,conflict:false,importResult:null,observedAt:monotonic()}; importResult = null; return {ok:true}; }
        setCurrent(body); importResult = null; if (mode === 'replace') { pending = {}; pendingSave = null; } return {ok:true};
      } catch { markMutationUncertain();if(mode === 'new_session')unlocatedSessionPossible=true; return {ok:false}; } finally { switching = false; busy = false; notify(); }
    }
    let suggestionLocal=null,suggestionVersion=0,suggestionBusy=false,suggestionRecovery=null;
    const suggestionDigest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
    const suggestionInteger=value=>Number.isSafeInteger(value)&&value>=0;
    const suggestionBasis=()=>JSON.stringify([epoch,designActivation,current?.session.sessionId,current?.mutationEpoch,current?.session.revision,current?.snapshot,current?.catalogGeneration,current?.bindingsGeneration]);
    function suggestionData(){const basis=suggestionBasis();if(suggestionLocal?.basis!==basis)suggestionLocal=null;return suggestionLocal ??= {basis,mappingId:null,requestPreview:null,dispatchReady:false,attemptId:null,attemptRequestDigest:null,result:null,selectionPreview:null};}
    function suggestionState(){const {basis: _basis,...local}=suggestionData();return structuredClone({configured:current?.designSuggestions?.configured===true,...local,working:suggestionBusy,acceptBlocked:!!pendingSave||!!importResult||Object.keys(pending).length>0,recoveryPending:!!suggestionRecovery});}
    function discardDesignSuggestions(){suggestionVersion++;suggestionLocal=null;if(suggestionRecovery)markSuggestionUncertain(suggestionRecovery);notify();}
    function invalidateDesignSuggestionSelection(){suggestionVersion++;if(suggestionLocal)suggestionLocal.selectionPreview=null;notify();}
    function markSuggestionUncertain(recovery){if(recovery && suggestionRecovery===recovery && current?.session.sessionId===recovery.session && epoch===recovery.activation){recovery.uncertain=true;markMutationUncertain();}}
    function suggestionAdmission(passive=false){return !!current && validSnapshot(current.snapshot) && !releaseUncertain && !creationUncertain && !saveUncertain && !repairing && !conflict && (!mutationUncertain || passive) && (!busy || passive);}
    function suggestionContext(body,allowChanged=false){const value=body?.context;return value && suggestionInteger(value.revision) && validSnapshot(value.snapshot) && value.mutationEpoch===current?.mutationEpoch && (allowChanged || value.revision===current.session.revision && JSON.stringify(value.snapshot)===JSON.stringify(current.snapshot));}
    function safeSuggestionBody(body){try{return !!body && typeof body==='object' && new TextEncoder().encode(JSON.stringify(body)).byteLength<=2*1024*1024 && !hasCredentialInRenderPayload(body);}catch{return false;}}
    async function suggestionTransport(action,payload){
      const response=await fetcher('/api/workbench/session/design/suggest/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':current.session.sessionId},body:JSON.stringify(payload)});
      const body=await response.json();if(!safeSuggestionBody(body))throw new Error('invalid suggestion response');
      return {response,body};
    }
    function validSuggestionStatus(body){
      if(!body?.ok || !(body.attemptId===null || suggestionDigest(body.attemptId)) || !suggestionContext(body,true))return false;
      const result=body.result;if(body.attemptId===null)return result===null;
      if(!result || !['running','ready','unavailable','rejected','stale','cancelled','accepted'].includes(result.state))return false;
      if(result.state==='accepted')return suggestionDigest(result.selectionDigest)&&suggestionInteger(result.revision);
      if(result.state==='ready')return suggestionDigest(result.batchDigest)&&Array.isArray(result.suggestions)&&result.suggestions.length<=20&&new Set(result.suggestions.map(row=>row?.suggestionId)).size===result.suggestions.length&&result.suggestions.every(row=>/^g(0[1-9]|1[0-9]|20)$/.test(row?.suggestionId)&&/^s[0-9]{3,4}$/.test(row.sourceFieldKey)&&/^t[0-9]{3,4}$/.test(row.targetFieldKey)&&['direct','lookup'].includes(row.transformationType)&&typeof row.rationale==='string');
      return true;
    }
    async function refreshAcceptedSuggestion(body,version,basis,recovery){
      const id=current?.session.sessionId,startEpoch=epoch,serverEpoch=current?.mutationEpoch;
      if(recovery && (body.attemptId!==recovery.attemptId || body.result?.selectionDigest!==recovery.selectionDigest || id!==recovery.session || startEpoch!==recovery.activation || serverEpoch!==recovery.serverEpoch)){markSuggestionUncertain(recovery);return {ok:false,uncertain:true};}
      if(mutationUncertain && !recovery?.uncertain)return {ok:false,needsRecovery:true};
      try{
        const response=await fetcher('/api/workbench/session',{method:'GET',headers:{'X-Workbench-Token':token,'X-Workbench-Session':id}});const fresh=await response.json();
        if(version!==suggestionVersion || basis!==suggestionBasis() || epoch!==startEpoch || current?.session.sessionId!==id){markSuggestionUncertain(recovery);return {ok:false,stale:true};}
        if(!response.ok || !fresh?.ok || fresh.session?.sessionId!==id || fresh.mutationEpoch!==serverEpoch || !validSnapshot(fresh.snapshot) || !fresh.document || hasCredentialInRenderPayload([fresh.document,fresh.readiness,fresh.releaseReview])){markSuggestionUncertain(recovery);return {ok:false,uncertain:true};}
        setCurrent({...fresh,results:fresh.releaseReview?.technicalChecks ?? null,contractValidation:fresh.releaseReview?.contractValidation ?? null});
        if(recovery && suggestionRecovery===recovery){if(recovery.uncertain)mutationUncertain=false;suggestionRecovery=null;}
        const local=suggestionData();local.attemptId=body.attemptId;local.result=structuredClone(body.result);
        return {...body,recovered:true};
      }catch{markSuggestionUncertain(recovery);return {ok:false,uncertain:true};}
    }
    function acceptedSuggestionStatus(body,version,basis){
      if(suggestionRecovery)return refreshAcceptedSuggestion(body,version,basis,suggestionRecovery);
      // Historical acceptance is not another edit. Its current context proves
      // whether this document is already current without disturbing an open review.
      const local=suggestionData();local.attemptId=body.attemptId;local.result=structuredClone(body.result);local.requestPreview=null;local.selectionPreview=null;local.dispatchReady=false;local.attemptRequestDigest=null;
      if(!suggestionContext(body)){conflict=true;return {...body,needsCurrentReview:true};}
      return {...body,documentCurrent:true};
    }
    async function readSuggestionStatus(version,basis,lookupCurrent=false){
      const local=suggestionData(),expectedId=!lookupCurrent?local.attemptId:null;const {response,body}=await suggestionTransport('status',expectedId?{attemptId:expectedId}:{});
      if(version!==suggestionVersion || basis!==suggestionBasis())return {ok:false,stale:true};
      if(!response.ok || !validSuggestionStatus(body) || expectedId && body.attemptId!==expectedId)return {ok:false,status:response.status,error:body.error ?? 'operation_failed'};
      if(body.result?.state==='accepted')return acceptedSuggestionStatus(body,version,basis);
      if(!suggestionContext(body))return {ok:false,stale:true};
      local.attemptId=body.attemptId;local.result=structuredClone(body.result);if(body.result?.state!=='ready')local.selectionPreview=null;
      return body;
    }
    async function previewDesignSuggestions(mappingId,optInKeys=[]){
      if(current?.designSuggestions?.configured!==true)return {ok:false,error:'not_configured'};
      if(!suggestionAdmission() || suggestionBusy || reviewLocked())return {ok:false};
      if(typeof mappingId!=='string'||!mappingId.trim()||!Array.isArray(optInKeys)||new Set(optInKeys).size!==optInKeys.length||!optInKeys.every(key=>/^[st][0-9]{3,4}$/.test(key)))return {ok:false,error:'invalid_request'};
      const version=++suggestionVersion,basis=suggestionBasis(),local=suggestionData();suggestionBusy=true;local.selectionPreview=null;local.dispatchReady=false;notify();
      try{const {response,body}=await suggestionTransport('preview',{kind:'request',mappingId,optInKeys,expectedRevision:current.session.revision,expectedSnapshot:current.snapshot});
        if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};
        if(!response.ok)return {ok:false,status:response.status,error:body.error};
        if(!body.ok||body.kind!=='request'||!suggestionContext(body)||!suggestionDigest(body.requestPreviewId)||!suggestionDigest(body.requestDigest)||typeof body.canonicalRequest!=='string'||!Array.isArray(body.fields)||body.fields.length>2000||!body.fields.every(field=>/^[st][0-9]{3,4}$/.test(field?.key)&&typeof field.path==='string'&&typeof field.enumAvailable==='boolean')||!Array.isArray(body.optInKeys)||JSON.stringify([...body.optInKeys].sort())!==JSON.stringify([...optInKeys].sort()))return {ok:false,error:'operation_failed'};
        local.mappingId=mappingId;local.requestPreview=structuredClone(body);local.dispatchReady=true;local.attemptId=null;local.attemptRequestDigest=null;local.result=null;return body;
      }catch{return {ok:false,error:'operation_failed'};}finally{suggestionBusy=false;notify();}
    }
    async function requestDesignSuggestions(){
      if(!suggestionAdmission()||suggestionBusy||reviewLocked())return {ok:false};const local=suggestionData(),preview=local.requestPreview;if(!preview||!local.dispatchReady)return {ok:false,error:'preview_missing'};
      const version=suggestionVersion,basis=suggestionBasis();suggestionBusy=true;local.dispatchReady=false;notify();
      try{const {response,body}=await suggestionTransport('request',{requestPreviewId:preview.requestPreviewId,requestDigest:preview.requestDigest,expectedRevision:current.session.revision,expectedSnapshot:current.snapshot});
        if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};
        if(!response.ok)return {ok:false,status:response.status,error:body.error};
        if(response.status!==202||!body.ok||body.state!=='running'||!suggestionDigest(body.attemptId)||!suggestionContext(body))throw new Error('invalid dispatch response');
        local.attemptId=body.attemptId;local.attemptRequestDigest=preview.requestDigest;local.result={state:'running'};return body;
      }catch{
        if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};
        try{const recovered=await readSuggestionStatus(version,basis,true);if(recovered.ok&&recovered.attemptId){local.attemptRequestDigest=null;local.selectionPreview=null;return {...recovered,recovered:true};}return recovered;}catch{return {ok:false,error:'operation_failed'};}
      }finally{suggestionBusy=false;notify();}
    }
    async function pollDesignSuggestions(){if(!suggestionAdmission(true)||suggestionBusy)return {ok:false};const version=suggestionVersion,basis=suggestionBasis();suggestionBusy=true;try{return await readSuggestionStatus(version,basis);}catch{return {ok:false,error:'operation_failed'};}finally{suggestionBusy=false;notify();}}
    async function cancelDesignSuggestions(){
      if(!suggestionAdmission(true)||suggestionBusy)return {ok:false};const local=suggestionData();if(!local.attemptId)return {ok:false,error:'attempt_missing'};
      const version=++suggestionVersion,basis=suggestionBasis();local.selectionPreview=null;suggestionBusy=true;
      try{const {response,body}=await suggestionTransport('cancel',{attemptId:local.attemptId});if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};if(!response.ok||!validSuggestionStatus(body)||body.attemptId!==local.attemptId)return {ok:false,status:response.status,error:body.error ?? 'operation_failed'};if(body.result?.state==='accepted')return acceptedSuggestionStatus(body,version,basis);local.result=structuredClone(body.result);return body;}catch{return {ok:false,error:'operation_failed'};}finally{suggestionBusy=false;notify();}
    }
    async function previewDesignSuggestionSelection(suggestionIds){
      if(!suggestionAdmission()||suggestionBusy||reviewLocked())return {ok:false};const local=suggestionData();if(local.result?.state!=='ready'||!local.mappingId||!local.requestPreview||local.attemptRequestDigest!==local.requestPreview.requestDigest)return {ok:false,error:'not_ready'};
      if(!Array.isArray(suggestionIds)||!suggestionIds.length||new Set(suggestionIds).size!==suggestionIds.length||!suggestionIds.every(id=>local.result.suggestions.some(row=>row.suggestionId===id)))return {ok:false,error:'invalid_request'};
      const version=++suggestionVersion,basis=suggestionBasis();local.selectionPreview=null;suggestionBusy=true;notify();
      try{const {response,body}=await suggestionTransport('preview',{kind:'selection',attemptId:local.attemptId,suggestionIds,expectedRevision:current.session.revision,expectedSnapshot:current.snapshot});if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};if(!response.ok)return {ok:false,status:response.status,error:body.error};if(!body.ok||body.kind!=='selection'||!suggestionContext(body)||body.attemptId!==local.attemptId||!suggestionDigest(body.selectionPreviewId)||!suggestionDigest(body.selectionDigest)||!Array.isArray(body.suggestionIds)||JSON.stringify([...body.suggestionIds].sort())!==JSON.stringify([...suggestionIds].sort())||!Array.isArray(body.fieldMappings)||!body.diagnostics)throw new Error('invalid selection');local.selectionPreview=structuredClone(body);return body;}catch{return {ok:false,error:'operation_failed'};}finally{suggestionBusy=false;notify();}
    }
    async function acceptDesignSuggestions(reviewerRole){
      if(!suggestionAdmission()||suggestionBusy||reviewLocked())return {ok:false};if(Object.keys(pending).length)return {ok:false,needsEdits:true};if(pendingSave||importResult)return {ok:false,needsConfirmation:true};
      const local=suggestionData(),selection=local.selectionPreview;if(!selection)return {ok:false,error:'preview_missing'};if(typeof reviewerRole!=='string'||!reviewerRole.trim()||reviewerRole.trim().length>200)return {ok:false,error:'invalid_request'};
      const version=suggestionVersion,basis=suggestionBasis(),recovery={session:current.session.sessionId,activation:epoch,serverEpoch:current.mutationEpoch,attemptId:local.attemptId,selectionDigest:selection.selectionDigest,uncertain:false};suggestionRecovery=recovery;suggestionBusy=true;busy=true;notify();
      try{const {response,body}=await suggestionTransport('accept',{attemptId:local.attemptId,selectionPreviewId:selection.selectionPreviewId,selectionDigest:selection.selectionDigest,reviewerRole,expectedRevision:current.session.revision,expectedSnapshot:current.snapshot});
        if(version!==suggestionVersion||basis!==suggestionBasis()){markSuggestionUncertain(recovery);return {ok:false,stale:true};}
        if(!response.ok){refreshGuard(body);if(response.status===408||response.status>=500){markSuggestionUncertain(recovery);return {ok:false,uncertain:true};}suggestionRecovery=null;return {ok:false,status:response.status,error:body.error,evidencePresent:body.error==='evidence_present'};}
        if(!validSuggestionStatus(body)||body.result?.state!=='accepted')throw new Error('invalid acceptance');return await refreshAcceptedSuggestion(body,version,basis,recovery);
      }catch{
        markSuggestionUncertain(recovery);if(version!==suggestionVersion||basis!==suggestionBasis())return {ok:false,stale:true};
        try{const recovered=await readSuggestionStatus(version,basis,true);if(recovered.ok&&recovered.result?.state==='accepted')return {...recovered,recovered:true};}catch{/* Ordinary fenced recovery remains required. */}return {ok:false,uncertain:true};
      }finally{busy=false;suggestionBusy=false;notify();}
    }
    function designStamp() { return JSON.stringify([epoch,designActivation,current?.session.sessionId,current?.snapshot,current?.catalogGeneration,current?.bindingsGeneration,pendingVersion]); }
    async function designCommand(route, fields = {}, passive = false) {
      if (!current || !validSnapshot(current.snapshot) || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || conflict || repairing || reviewLocked()) return {ok:false};
      if (!passive && Object.keys(pending).length) return {ok:false,needsEdits:true};
      const stamp = designStamp(); const id = current.session.sessionId; const startEpoch = epoch;
      const request = {expectedSnapshot:current.snapshot,...fields};
      if (route.startsWith('catalog/')) Object.assign(request,{expectedCatalogGeneration:current.catalogGeneration,expectedBindingsGeneration:current.bindingsGeneration});
      if (route === 'design/test-review') request.expectedRevision = current.session.revision;
      if (!passive) {busy=true;notify();}
      try {
        const response = await fetcher(`/api/workbench/session/${route}`,{method:'POST',headers:{'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id},body:JSON.stringify(request)});
        const body = await response.json();
        if (stamp !== designStamp()) {designLocal=null;if(!passive && response.ok && body.ok && epoch===startEpoch && current?.session.sessionId===id)markMutationUncertain();return {ok:false,stale:true};}
        if (!response.ok || !body.ok) {
          if (!passive) refreshGuard(body);
          if (['stale_snapshot','stale_catalog','stale_bindings','session_changed','mutation_epoch_changed'].includes(body.error)) {designLocal=null;return {ok:false,stale:true,error:body.error};}
          if (!passive && (response.status === 408 || response.status >= 500 || response.ok)) markMutationUncertain();
          return {ok:false,status:response.status,code:body.code,error:body.error};
        }
        if (passive) {
          if (JSON.stringify(body.snapshot)!==JSON.stringify(current.snapshot) || body.catalogGeneration!==current.catalogGeneration || body.bindingsGeneration!==current.bindingsGeneration) {designLocal=null;return {ok:false,stale:true};}
          if (hasCredentialInRenderPayload(body)) return {ok:false,code:'design_result_unavailable'};
          return body;
        }
        if (body.session?.sessionId!==id || !body.document || !validSnapshot(body.snapshot)) {markMutationUncertain();return {ok:false};}
        setCurrent({...body,results:body.releaseReview?.technicalChecks ?? null,contractValidation:body.releaseReview?.contractValidation ?? null}); return {ok:true};
      } catch {if(!passive)markMutationUncertain();return {ok:false,code:'design_result_unavailable'};}
      finally {if(!passive)busy=false;notify();}
    }
    async function importDesignCatalog(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > 2*1024*1024) return {ok:false,error:'catalog_too_large'};
      let catalog;try {catalog=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));} catch {return {ok:false,error:'invalid_catalog'};}
      if(hasCredentialInRenderPayload(catalog))return {ok:false,error:'invalid_catalog'};
      const request=++designRequest;const activation=epoch;const session=current?.session.sessionId;
      let binary='';for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
      const result=await designCommand('catalog/import',{fileBase64:btoa(binary)});
      if(result.ok && request===designRequest && epoch===activation && current?.session.sessionId===session) {designLocal={epoch,session,catalogGeneration:current.catalogGeneration,bindingsGeneration:current.bindingsGeneration,documentGeneration:current.snapshot.generation,catalog,bindings:{}};notify();}
      return result;
    }
    async function clearDesignCatalog() {const result=await designCommand('catalog/clear');if(result.ok){designLocal=null;designRequest++;notify();}return result;}
    async function bindDesignCatalog(bindings) {
      const local=designState().catalog;const result=await designCommand('catalog/bind',{bindings});
      if(result.ok && local && designLocal){designLocal.bindings=structuredClone(bindings);designLocal.bindingsConfirmed=true;designLocal.bindingsGeneration=current.bindingsGeneration;notify();}return result;
    }
    async function addDesignDraft(mappingId,name,inputText,expectedText,snapshot) {
      if(JSON.stringify(snapshot)!==JSON.stringify(current?.snapshot))return {ok:false,stale:true};
      if(Object.keys(pending).some(key=>!key.startsWith('designDraft.')))return {ok:false,needsEdits:true};
      const mapping=current?.document.technical.mappings.find(row=>row.id===mappingId && row.status==='active');
      if(!mapping || !name?.trim() || !expectedText?.trim())return {ok:false};
      if(mapping.goldenCases.length>=10)return {ok:false,capacity:true};
      let input,expected;try{input=parseInlineTable(inputText,2*1024*1024);expected=parseInlineTable(expectedText,2*1024*1024);}catch{return {ok:false};}
      return sendEdit({op:'update_record',type:'mapping',id:mappingId,patch:{goldenCases:[...structuredClone(mapping.goldenCases),{name,input,expected}]}},Object.keys(pending).length?{...pending}:{designDraft:true});
    }
    function switchSession() {
      if (!current || !parked || busy || releaseUncertain || mutationUncertain || saveUncertain || creationUncertain || repairing) return false;
      const old = {current,pending,pendingSave,saveUncertain,conflict,importResult,observedAt};
      ({current,pending,pendingSave,saveUncertain,conflict,importResult,observedAt} = parked);reviewLarge=!reviewFits({document:current.document,releaseReview:current.releaseReview ?? null});reviewedGuard=null;reviewedPendingVersion=-1; parked = old; reviewCandidate = null; releaseReviewCandidate = null; contextConflict = false; epoch++; pendingVersion++; notify(); return true;
    }
    return {suggestionState,previewDesignSuggestions,requestDesignSuggestions,pollDesignSuggestions,cancelDesignSuggestions,previewDesignSuggestionSelection,acceptDesignSuggestions,discardDesignSuggestions,invalidateDesignSuggestionSelection,endDesignActivation(){designActivation++;designRequest++;designLocal=null;discardDesignSuggestions();notify();},discardDesignDraft(){for(const key of Object.keys(pending))if(key.startsWith('designDraft.'))delete pending[key];pendingVersion++;notify();},designState,importDesignCatalog,clearDesignCatalog,bindDesignCatalog,designDiagnostics:()=>designCommand('design/diagnostics',{},true),designDrafts:mappingId=>designCommand('design/test-drafts',{mappingId},true),reviewDesignTests:(mappingId,reviewerRole,statement)=>designCommand('design/test-review',{mappingId,reviewerRole,statement}),addDesignDraft,activate: result => { const activated = activate(result); if (activated) notify(); return activated; },onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },state,setPending,hasCredentialInRenderPayload,previewRepair,confirmRepair,invalidateRepairPreview,discardPending,discardSession,create,fenceRecovery,editContext,applySection,removeEvidence,removeIntention,addBankQuestion,retryCleanup,keepWorking,inspectSession,adoptReviewed,adoptReleaseReview,adoptLargeReview,largeReviewPayload,startLargeReview,visitLargeReviewPage,largeReviewPage,largeReviewProgress,cancelLargeReview,discardStaleSaveReceipt,discardStaleImportResult,prepareSave:() => save(false),confirmStored:() => save(true),cancelSave,createBaseline:() => revisionAction('baseline',{}),recordAcceptance,generatePackage,testMappings,clearEvidence,cancelReviewedBlocker,analyzeImport,applyImport,switchSession};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {createLifecycle,repairDigest};
  else root.WorkbenchLifecycle = {createLifecycle,repairDigest};
})(typeof globalThis === 'object' ? globalThis : this);
