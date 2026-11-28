/* global self */
(function (globalRoot, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else globalRoot.WorkbenchView = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function proposeDesignBindings(doc,catalog) {
    return doc.technical.objects.filter(object=>object.status==='active').map(object=>({objectId:object.id,candidates:object.apiObject?.trim()?catalog.systems.flatMap(system=>system.objects.filter(candidate=>candidate.apiObject.trim() && candidate.apiObject===object.apiObject).map(candidate=>({systemKey:system.systemKey,objectKey:candidate.objectKey}))):[]}));
  }
  function designNotice(result) {
    const notices={
      draft_array_index_limit:'Draft array index exceeds the advisory limit. Continue with the manual editor.',
      draft_array_property_conflict:'Draft paths write a named field into a list. Continue with the manual editor.',
      draft_array_size_limit:'Draft array size exceeds the advisory limit. Continue with the manual editor.',
      draft_path_depth_limit:'Draft path depth exceeds the advisory limit. Continue with the manual editor.',
      design_response_limit:'The complete advisory response exceeds its limit. Continue with the manual editor.',
      design_diagnostic_work_limit:'The diagnostic traversal exceeds its work limit. Continue with the manual editor.',
      design_result_unavailable:'Design aids are unavailable. Continue with the manual editor.',
      invalid_catalog:'The catalog was refused. Continue with the manual editor.',catalog_too_large:'The catalog exceeds 2 MiB. Continue with the manual editor.',
      invalid_bindings:'These bindings were refused. Continue with the manual editor.',check_missing:'Run current mapping and contract checks before recording a review.',stale_check:'Run current checks before recording a review.',review_ineligible:'Review requires current passing synthetic checks and an explicit reviewer role and statement.',
      document_too_large:'The review exceeds the document limit. Use the ordinary repair workflow.',commit_failed:'The review could not be recorded. Continue with the manual editor.'
    };
    return result?.stale?'The design context changed. Discard the old result and request a fresh one.':result?.needsEdits?'Apply or discard pending manual edits first.':result?.capacity?'The existing worker limit is ten golden cases. Continue with the manual editor.':result?.evidencePresent?'Review and explicitly clear existing evidence before applying this edit. Your input was kept.':(Object.hasOwn(notices,result?.code)?notices[result.code]:undefined) ?? (Object.hasOwn(notices,result?.error)?notices[result.error]:undefined) ?? 'The action was refused. Check the current session. Continue with the manual editor.';
  }
  // Source: acb1ca4456. Only fixed selectors are used; finding text and IDs are inert.
  // Each route fixes both the control and the option type/resolution rule.
  const findingTargets = {
    purpose_missing: ['#context-form [name="purpose"]', 'none'], outcomes_missing: ['[name="outcome.statement"]', 'none'],
    requirement_or_deliverable_missing: ['[name="deliverable.title"]', 'none'], inclusions_exclusions_missing: ['[name="inclusion.statement"]', 'none'],
    responsibility_missing: ['#context-form [name="responsibleStaffRole"]', 'none'], acceptance_criteria_missing: ['[name="criterion.statement"]', 'none'],
    commercial_inputs_undispositioned: ['[name="commercial.disposition"]', 'none'], imported_findings_undispositioned: ['#import-disposition', 'none'],
    change_request_open: ['#change-disposition', 'change_request'], no_baseline: ['#create-baseline', 'none'],
    none_recorded: ['#acceptance-baseline', 'none'], revoked_or_superseded: ['#acceptance-baseline', 'none'],
    rejected: ['#acceptance-baseline', 'none'], awaiting_reconfirmation: ['#acceptance-baseline', 'none'], conditional: ['#condition-select', 'none'],
    audience_digest_unavailable: ['#acceptance-baseline', 'none'], audience_digest_mismatch: ['#acceptance-baseline', 'none'], draft_changed_since_baseline: ['#create-baseline', 'none'],
    inclusion_unlinked: ['#disposition-inclusion', 'inclusion'], inclusion_unresolved_incomplete: ['#disposition-inclusion', 'inclusion'],
    contradiction_open: ['#resolve-contradiction', 'contradiction'], critical_unknown_unresolved: ['#resolve-unknown', 'unknown'],
    requirement_uncovered: ['#trace-requirement', 'requirement'], tolerance_unspecified: ['#tolerance-criterion', 'acceptance_criterion'], risk_without_disposition: ['#risk-detail-select', 'risk'],
    profile_conflict_selected_mapping: ['[name="profile.value"]', 'none'], not_applicable_reason_missing: ['[name="profile.value"]', 'none'], not_applicable_conflicts_profile: ['[name="profile.value"]', 'none'],
    systems_missing: ['[name="system.vendor"]', 'none'], objects_missing: ['[name="object.system"]', 'none'], no_mapping_selected: ['#mapping-select', 'none'],
    system_incomplete: ['#edit-system-select', 'system'], object_system_unresolved: ['#object-system', 'object_system'], object_api_missing: ['#object-system', 'object_system'], object_key_missing: ['#object-system', 'object_system'],
    ownership_unresolved: ['#ownership-object', 'ownership_object'], ownership_missing: ['#ownership-object', 'mapping_target'], transport_unresolved: ['#transport-from', 'transport_system'],
    mapping_tests_not_applicable_while_selected: ['#mapping-select', 'mapping'], design_reference_unresolved: ['#mapping-select', 'mapping'],
    mapping_contract_invalid: ['#field-edit-choice', 'mapping_field'], golden_cases_missing: ['#golden-mapping', 'mapping'],
    synthetic_tests_not_run: ['#mapping-select', 'mapping'], synthetic_tests_stale: ['#mapping-select', 'mapping'], synthetic_tests_failed: ['#mapping-select', 'mapping'],
    contract_semantic_issue: ['#technical-heading', 'none'], contract_not_projectable: ['#mapping-select', 'none'],
    contract_validation_not_run: ['#test-mapping', 'none'], contract_validation_stale: ['#test-mapping', 'none'], contract_validation_failed: ['#test-mapping', 'none'],
    records: {
    requirement: ['#requirement-edit-select', 'requirement'], deliverable: ['#edit-deliverable-select', 'deliverable'], inclusion: ['#edit-inclusion-select', 'inclusion'],
    contradiction: ['#resolve-contradiction', 'contradiction'], unknown: ['#resolve-unknown', 'unknown'], change_request: ['#change-disposition', 'change_request'],
    mapping: ['#mapping-select', 'mapping'], system: ['#edit-system-select', 'system'], object: ['#object-system', 'object_system'], ownership: ['#ownership-object', 'ownership_object'],
    acceptance_criterion: ['#tolerance-criterion', 'acceptance_criterion'], risk: ['#risk-detail-select', 'risk']
    }
  };
  function mount(root, adapter, { statusElement, formatSuccessMessage = message => message, acceptanceLabel = '' } = {}) {
    const document = root.ownerDocument;
    function recordRow(record, type) {
      const row = document.createElement('li');
      row.dataset.recordId = record.id;
      if (type) row.dataset.recordType = type;
      return row;
    }
    const scope = { getElementById: id => root.querySelector(`#${id}`), querySelector: selector => root.querySelector(selector), querySelectorAll: selector => root.querySelectorAll(selector) };
    const readinessRoot = scope.getElementById('readiness-list');
    const status = statusElement ?? scope.querySelector('[data-workbench-status]') ?? { textContent: '' };
    let buttonListeners = [];
    let mounted = true;
  function navigateFinding(finding) {
    const records = finding.records ?? [];
    const fallback = records.find(record => Object.hasOwn(findingTargets.records, record.type));
    const route = finding.code !== 'records' && Object.hasOwn(findingTargets, finding.code) ? findingTargets[finding.code] : fallback && findingTargets.records[fallback.type];
    let target = route ? scope.querySelector(route[0]) : null;
    if (!target || target.disabled || target.closest('[hidden]')) target = scope.getElementById('readiness-heading');
    const rule = route?.[1];
    const technical = adapter.snapshot().document?.technical;
    const ref = type => records.find(record => record.type === type);
    let selectedId;
    if (rule === 'object_system') selectedId = technical?.objects?.find(row => row.id === ref('object')?.id)?.systemId;
    else if (rule === 'ownership_object') selectedId = technical?.ownership?.find(row => row.id === ref('ownership')?.id)?.objectId;
    else if (rule === 'mapping_target') selectedId = technical?.mappings?.find(row => row.id === ref('mapping')?.id)?.targetObjectId;
    else if (rule === 'transport_system') selectedId = technical?.transports?.find(row => row.id === ref('transport')?.id)?.fromSystemId;
    else if (rule === 'mapping_field') {
      const mapping = technical?.mappings?.find(row => row.id === ref('mapping')?.id);
      if (mapping?.fieldMappings?.length) selectedId = `${mapping.id}:0`;
      else target = scope.getElementById('readiness-heading');
    } else if (target.id === 'acceptance-baseline') selectedId = adapter.snapshot().document?.history?.baselines?.at(-1)?.id;
    else if (rule && rule !== 'none') selectedId = ref(rule)?.id;
    if (target.tagName === 'SELECT' && selectedId) {
      if (![...target.options].some(option => option.value === selectedId)) {
        status.textContent = 'The referenced record is unavailable in this control.'; return;
      }
      const pending = adapter.snapshot().pending;
      if (target.value !== selectedId || (target.id === 'acceptance-baseline' && pending['acceptance.baselineId'] !== selectedId)) {
        const section = target.form?.dataset.section;
        const conflict = target.id === 'acceptance-baseline'
          ? Object.keys(pending).some(key => key.startsWith('acceptance.') && (key !== target.name || pending[key] !== selectedId))
          : section && Object.keys(pending).some(key => key.startsWith(section+'.') && key !== target.name);
        if (conflict) { status.textContent = 'Apply or discard the pending form before choosing the referenced record.'; return; }
        target.value = selectedId;
        const sectionKey = { 'disposition-inclusion': 'editInclusion.id', 'tolerance-criterion': 'editTolerance.id', 'risk-detail-select': 'riskDetail.id' }[target.id];
        if (target.id === 'field-edit-choice') {
          const [id, index] = selectedId.split(':');
          adapter.setPending('fieldEdit.mapping', id);
          adapter.setPending('fieldEdit.index', index);
        } else if (sectionKey) adapter.setPending(sectionKey, selectedId);
        else if (target.id === 'requirement-edit-select') {
          const record = adapter.snapshot().document?.scope?.requirements?.find(item => item.id === selectedId);
          if (record) { adapter.setPending('requirement.id', selectedId); adapter.setPending('requirement.statement', record.statement); }
        } else if (target.id.startsWith('edit-') && target.id.endsWith('-select')) {
          const type = target.id.slice(5, -7);
          const paths = { system: ['technical','systems','vendor'], deliverable: ['delivery','deliverables','title'], inclusion: ['scope','inclusions','statement'] };
          const path = paths[type];
          const record = path && adapter.snapshot().document?.[path[0]]?.[path[1]]?.find(item => item.id === selectedId);
          if (record) { adapter.setPending(`edit.${type}.id`, selectedId); adapter.setPending(`edit.${type}.value`, record[path[2]] ?? ''); }
        } else if (target.name) adapter.setPending(target.name, selectedId);
        renderAuthoring();
        if (document.defaultView) readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-navigation'));
      }
    }
    if (!target.hasAttribute('tabindex') && target.tagName === 'H2') target.tabIndex = -1;
    target.focus();
    target.scrollIntoView({block:'center'});
  }
    function render() {
      if (!mounted) return;
      for (const [button, handler] of buttonListeners) button.removeEventListener('click', handler);
      buttonListeners = [];
      const state = adapter.snapshot();
      if (!state.document) { readinessRoot.replaceChildren(); return; }
    readinessRoot.replaceChildren();
    for (const [name, stage] of Object.entries(state.readiness?.stages ?? {})) { const item = document.createElement('li'); const title=document.createElement('strong'); title.textContent=`${name}: ${stage.status}`; item.append(title); if (stage.limit) {const limit=document.createElement('p');limit.textContent=stage.limit;item.append(limit);} const list=document.createElement('ul');for(const finding of stage.findings ?? []) {const entry=document.createElement('li');const refs=(finding.records ?? []).map(record=>`${record.type} ${record.id}`).join(', ');entry.textContent=`${finding.message} Next: ${finding.nextAction}${refs ? `; records: ${refs}` : ''} `;const button=document.createElement('button');button.type='button';button.textContent='Go to authoring';const handler=()=>navigateFinding(finding); button.addEventListener('click',handler); buttonListeners.push([button,handler]);entry.append(button);list.append(entry);}item.append(list);readinessRoot.append(item); }
    }
    const window = document.defaultView;
    const contextForm = scope.getElementById('context-form');
    const acceptanceForm = scope.getElementById('acceptance-form');
    const sectionForms = contextForm ? [...scope.querySelectorAll('form[data-section]')] : [];
    const detailEditors = {
      objectKeys: ['object-keys-select', 'technical', 'objects', ['keyFields'], 'apiObject'],
      securityEdit: ['security-edit-select', 'technical', 'securityRequirements', ['statement'], 'statement'],
      deliverableRole: ['deliverable-role-select', 'delivery', 'deliverables', ['responsibleRole'], 'title'],
      milestoneTarget: ['milestone-target-select', 'delivery', 'milestones', ['target'], 'title'],
      riskDisposition: ['risk-disposition-select', 'scope', 'risks', ['disposition'], 'statement'],
      transportEdit: ['transport-edit-select', 'technical', 'transports', ['product'], 'product'],
      mappingDelivery: ['mapping-delivery-select', 'technical', 'mappings', ['selectedForDelivery'], 'id'],
      criterionDelivery: ['criterion-delivery-select', 'delivery', 'acceptanceCriteria', ['deliverableId'], 'statement'],
      followupEdit: ['followup-edit-select', 'discovery', 'followUps', ['ownerRole', 'condition'], 'text'],
      unknownEdit: ['unknown-edit-select', 'scope', 'unknowns', ['ownerRole', 'resolutionCondition', 'critical', 'blocks'], 'statement'],
      systemAuth: ['system-auth-select', 'technical', 'systems', ['authModel'], 'vendor'],
      ruleEdit: ['rule-edit-select', 'technical', 'rules', ['description'], 'description'],
      retireOwnership: ['retire-ownership-select', 'technical', 'ownership', ['reason'], 'id'],
    };
    let questionBank = [];
    const listeners = [];
    let dynamicListeners = [];
    function listen(element, type, handler) { element.addEventListener(type, handler); listeners.push([element, type, handler]); }
    function listenDynamic(element, type, handler) { element.addEventListener(type, handler); dynamicListeners.push([element, type, handler]); }
    function clearDynamic() { for (const [element, type, handler] of dynamicListeners) element.removeEventListener(type, handler); dynamicListeners = []; }
    function clearAuthoring() {
      if (!mounted || !contextForm) return;
      clearDynamic();
      scope.getElementById('question-bank').value = '';
      scope.getElementById('intention-list').replaceChildren();
      contextForm.reset(); acceptanceForm.reset(); sectionForms.forEach(form => form.reset());
      for (const [id] of Object.values(detailEditors)) scope.getElementById(id)?.replaceChildren();
      scope.getElementById('acceptance-supersedes')?.replaceChildren();
      for (const id of ['remove-link-select', 'transport-evidence-transport', 'transport-evidence-record']) scope.getElementById(id)?.replaceChildren();
      for (const id of ['ownership-consumer-list','ownership-override-list','consumer-add-ownership','consumer-add-system','consumer-remove-choice','override-add-ownership','override-add-owner','override-remove-choice','risk-detail-select','edit-option-select','edit-constraint-select','edit-dependency-select','edit-risk-select','disposition-inclusion','tolerance-criterion','edit-outcome-select','edit-inclusion-select','edit-exclusion-select','edit-criterion-select','complete-followup','retire-scope-select','scope-risk-list','applicability-question','followup-list','scope-detail-list','criterion-list','criterion-deliverable','include-link-inclusion','include-link-deliverable','promote-response','evidence-list','evidence-requirement','evidence-link','change-list','change-disposition','import-findings-list','import-disposition','golden-rename-choice','golden-value-choice','config-edit-choice','object-list','transport-list','ownership-list','object-system','transport-from','transport-to','ownership-object','ownership-owner','ownership-consumer','mapping-create-source','mapping-create-target','mapping-design-list','field-mapping','field-edit-choice','golden-mapping','supersede-decision','edit-response-select','edit-system-select','edit-deliverable-select','edit-milestone-select','contradiction-list','contradiction-question','contradiction-first','contradiction-second','resolve-contradiction','assumption-unknown','resolving-assumption','resolve-unknown','resolve-decision','unknown-list','assumption-edit-select','retire-requirement-select','decision-list','decided-requirement','decided-decision','assumption-list','milestone-list','requirements-list','question-list','response-list','system-list','deliverables-list','trace-list','mapping-evidence','acceptance-list','requirement-edit-select','response-question','trace-requirement','trace-deliverable','testtrace-requirement','testtrace-mapping','derived-requirement','derived-response','sharing-record','condition-select','revoke-select','mapping-select','acceptance-baseline']) scope.getElementById(id).replaceChildren();
      scope.getElementById('mapping-result').textContent = '';
    }
    function renderAuthoring() {
      if (!mounted || !contextForm) return;
      clearDynamic();
      const state = adapter.snapshot();
      if (!state.document) { clearAuthoring(); return; }
    for (const element of contextForm.elements) {
      if (!element.name) continue;
      element.value = Object.prototype.hasOwnProperty.call(state.pending,element.name) ? state.pending[element.name] : (state.document.context[element.name] || '');
    }
    const requirementSelect = scope.getElementById('requirement-edit-select'); const previousRequirement = requirementSelect.value; requirementSelect.replaceChildren();
    for (const requirement of state.document.scope?.requirements ?? []) { const option = document.createElement('option'); option.value = requirement.id; option.textContent = `${requirement.statement} (${requirement.status})`; requirementSelect.append(option); }
    const chosenRequirement = state.pending['requirement.id'] ?? previousRequirement; if ([...requirementSelect.options].some(option => option.value === chosenRequirement)) requirementSelect.value = chosenRequirement;
    const currentRequirement = (state.document.scope?.requirements ?? []).find(record => record.id === requirementSelect.value);
    const assumptionSelect = scope.getElementById('assumption-edit-select'); const previousAssumption = assumptionSelect.value; assumptionSelect.replaceChildren();
    for (const record of state.document.scope?.assumptions ?? []) { const option=document.createElement('option'); option.value=record.id; option.textContent=`${record.statement} (${record.status})`; assumptionSelect.append(option); }
    const chosenAssumption = state.pending['assumptionEdit.id'] ?? previousAssumption; if ([...assumptionSelect.options].some(option => option.value === chosenAssumption)) assumptionSelect.value = chosenAssumption;
    const currentAssumption = (state.document.scope?.assumptions ?? []).find(record => record.id === assumptionSelect.value);
    const editors = [['option',state.document.scope?.options ?? [],'statement'],['constraint',state.document.scope?.constraints ?? [],'statement'],['dependency',state.document.scope?.dependencies ?? [],'statement'],['risk',state.document.scope?.risks ?? [],'statement'],['outcome',state.document.scope?.outcomes ?? [],'statement'],['inclusion',state.document.scope?.inclusions ?? [],'statement'],['exclusion',state.document.scope?.exclusions ?? [],'statement'],['criterion',state.document.delivery?.acceptanceCriteria ?? [],'statement'],['response',state.document.discovery?.responses ?? [],'text'],['system',state.document.technical?.systems ?? [],'vendor'],['deliverable',state.document.delivery?.deliverables ?? [],'title'],['milestone',state.document.delivery?.milestones ?? [],'title']];
    const editorValues = {};
    for (const [type,records,field] of editors) { const select=scope.getElementById(`edit-${type}-select`); const previous=select.value; select.replaceChildren(); for (const record of records) { const option=document.createElement('option'); option.value=record.id; option.textContent=`${record[field] ?? '(not set)'} (${record.status})`; select.append(option); } const chosen=state.pending[`edit.${type}.id`] ?? previous; if ([...select.options].some(option => option.value === chosen)) select.value=chosen; const record=records.find(item => item.id === select.value); editorValues[`edit.${type}.id`]=select.value; editorValues[`edit.${type}.value`]=record?.[field] ?? ''; }
    const values = {...editorValues,'consumerAdd.confirm':'','consumerRemove.ownership':'','consumerRemove.index':'','consumerRemove.confirm':'','overrideAdd.field':'','overrideRemove.ownership':'','overrideRemove.index':'','riskDetail.id':'','riskDetail.severity':'low','riskDetail.mitigation':'','editInclusion.id':'','editInclusion.kind':'linked','editInclusion.owner':'','editInclusion.condition':'','editTolerance.id':'','editTolerance.required':'no','editTolerance.value':'','retireScope.type':'','retireScope.id':'','retireScope.reason':'','changeRequest.statement':'','option.statement':'','constraint.statement':'','dependency.statement':'','risk.statement':'','risk.severity':'low','risk.mitigation':'','profile.value':state.document.context.profile,'outcome.statement':'','inclusion.statement':'','inclusion.kind':'linked','inclusion.owner':'','inclusion.condition':'','exclusion.statement':'','criterion.statement':'','criterion.required':'no','criterion.tolerance':'','commercial.disposition':state.document.delivery?.commercialInputs?.disposition ?? 'unknown','applicability.value':'undecided','applicability.reason':'','followup.text':'','followup.owner':'','followup.condition':'','promote.kind':'requirement','promote.statement':'','promote.rationale':'','promote.role':'','evidence.statement':'','evidence.label':'reported','evidence.source':'','importDisposition.statement':'','changeDisposition.statement':'','system.role':'','system.auth':'','object.name':'','object.keys':'','transport.owner':'existing_vendor_connector','transport.product':'','transport.role':'observe_and_propose','ownership.policy':'source_wins','mappingCreate.selected':'yes','field.source':'','field.target':'','field.type':'direct','field.required':'yes','field.lookup':'','field.expression':'','field.parts':'','field.separator':'','fieldEdit.mapping':'','fieldEdit.index':'','fieldEdit.source':'','fieldEdit.target':'','goldenRename.mapping':'','goldenRename.index':'','goldenRename.name':'','goldenValue.mapping':'','goldenValue.index':'','goldenValue.side':'input','goldenValue.action':'set','goldenValue.key':'','goldenValue.type':'text','goldenValue.value':'','goldenValue.confirm':'','configEdit.mapping':'','configEdit.index':'','configEdit.mode':'direct','configEdit.expression':'','configEdit.parts':'','configEdit.separator':'','configEdit.lookup':'','configEdit.confirm':'','configEdit.rewrite':'','golden.inputKey2':'','golden.inputValue2':'','golden.inputType2':'text','golden.expectedKey2':'','golden.expectedValue2':'','golden.expectedType2':'text','golden.expectedKind':'fields','golden.error':'','golden.name':'','golden.inputKey':'','golden.inputValue':'','golden.inputType':'text','golden.expectedKey':'','golden.expectedValue':'','golden.expectedType':'text','supersede.statement':'','supersede.rationale':'','supersede.role':'','supersede.value':'','resolveContradiction.statement':'','resolveContradiction.rationale':'','resolveContradiction.role':'','resolveContradiction.value':'','unknown.statement':'','unknown.owner':'','unknown.condition':'','unknown.critical':'no','unknown.blocks':'none','assumptionEdit.id':assumptionSelect.value,'assumptionEdit.statement':currentAssumption?.statement ?? '','retireRequirement.reason':'','decision.statement':'','decision.rationale':'','decision.role':'','decision.at':'','decision.value':'','assumption.statement':'','assumption.owner':'','assumption.condition':'','assumption.reviewable':'yes','milestone.title':'','milestone.target':'','discovery.notes':state.document.discovery?.interviewNotes ?? '', 'question.ref':'','question.text':'','response.text':'','response.role':'','response.ref':'','response.recordedRole':'','response.recordedAt':'','response.label':'reported','response.sourceRef':'','system.vendor':'','requirement.id':requirementSelect.value,'requirement.statement':currentRequirement?.statement ?? '', 'sharing.type':'','sharing.id':'','sharing.value':'private','technical.operatingNotes':state.document.technical?.operatingNotes ?? '', 'delivery.supportRole':state.document.delivery?.supportRole ?? '', 'scope.requirement':'', 'scope.kind':'business', 'deliverable.title':'', 'deliverable.role':'', 'condition.acceptance':'','condition.id':'','condition.statement':'','revoke.reason':''};
    for (const [id,records,label] of [['consumer-add-ownership',state.document.technical?.ownership ?? [],'id'],['consumer-add-system',(state.document.technical?.systems ?? []).filter(record=>record.status === 'active'),'vendor'],['override-add-ownership',state.document.technical?.ownership ?? [],'id'],['complete-followup',(state.document.discovery?.followUps ?? []).filter(record=>record.status === 'active' && record.state === 'open'),'text'],['applicability-question',state.document.discovery?.questions ?? [],'text'],['criterion-deliverable',state.document.delivery?.deliverables ?? [],'title'],['include-link-inclusion',state.document.scope?.inclusions ?? [],'statement'],['include-link-deliverable',state.document.delivery?.deliverables ?? [],'title'],['promote-response',state.document.discovery?.responses ?? [],'text'],['evidence-requirement',state.document.scope?.requirements ?? [],'statement'],['evidence-link',state.document.evidence ?? [],'statement'],['change-disposition',(state.document.delivery?.changeRequests ?? []).filter(record=>record.status === 'active' && record.state === 'open'),'statement'],['import-disposition',(state.document.attachments ?? []).filter(record=>record.findings?.length && !(state.document.technical?.importDispositions ?? []).some(item=>item.attachmentId === record.id && item.statement?.trim())),'id'],['object-system',state.document.technical?.systems ?? [],'vendor'],['transport-from',state.document.technical?.systems ?? [],'vendor'],['transport-to',state.document.technical?.systems ?? [],'vendor'],['ownership-object',state.document.technical?.objects ?? [],'apiObject'],['ownership-owner',state.document.technical?.systems ?? [],'vendor'],['ownership-consumer',state.document.technical?.systems ?? [],'vendor'],['mapping-create-source',state.document.technical?.objects ?? [],'apiObject'],['mapping-create-target',state.document.technical?.objects ?? [],'apiObject'],['field-mapping',state.document.technical?.mappings ?? [],'id'],['golden-mapping',state.document.technical?.mappings ?? [],'id'],['supersede-decision',(state.document.decisions ?? []).filter(record => record.status === 'active' && !record.supersededById),'statement'],['contradiction-question',state.document.discovery?.questions ?? [],'text'],['contradiction-first',state.document.discovery?.responses ?? [],'text'],['contradiction-second',state.document.discovery?.responses ?? [],'text'],['resolve-contradiction',(state.document.discovery?.contradictions ?? []).filter(record => record.state === 'open' && record.status === 'active'),'id'],['assumption-unknown',(state.document.scope?.unknowns ?? []).filter(record => record.status === 'active'),'statement'],['resolving-assumption',(state.document.scope?.assumptions ?? []).filter(record => record.status === 'active'),'statement'],['resolve-unknown',(state.document.scope?.unknowns ?? []).filter(record => record.status === 'active'),'statement'],['resolve-decision',(state.document.decisions ?? []).filter(record => record.status === 'active'),'statement'],['retire-requirement-select',(state.document.scope?.requirements ?? []).filter(record => record.status === 'active'),'statement'],['decided-requirement',state.document.scope?.requirements ?? [],'statement'],['decided-decision',state.document.decisions ?? [],'statement'],['response-question',state.document.discovery?.questions ?? [],'text'],['trace-requirement',state.document.scope?.requirements ?? [],'statement'],['trace-deliverable',state.document.delivery?.deliverables ?? [],'title'],['testtrace-requirement',state.document.scope?.requirements ?? [],'statement'],['testtrace-mapping',state.document.technical?.mappings ?? [],'id'],['derived-requirement',state.document.scope?.requirements ?? [],'statement'],['derived-response',state.document.discovery?.responses ?? [],'text']]) {
      const select = scope.getElementById(id); const previous = select.value; select.replaceChildren();
      if (id === 'ownership-consumer' || id === 'criterion-deliverable') { const option=document.createElement('option'); option.value=''; option.textContent='None'; select.append(option); }
      for (const record of records) { const option = document.createElement('option'); option.value = record.id; option.textContent = `${record[label]} (${record.status})`; select.append(option); }
      const chosen = state.pending[select.name] ?? previous; if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    }
    const evidenceSelect=scope.getElementById('edit-evidence-select');const previousEvidence=state.pending['editEvidence.id'] ?? evidenceSelect.value;evidenceSelect.replaceChildren();for(const record of state.document.evidence ?? []) evidenceSelect.append(new window.Option(record.statement,record.id));if ([...evidenceSelect.options].some(option=>option.value===previousEvidence)) evidenceSelect.value=previousEvidence;
    const editableEvidence=(state.document.evidence ?? []).find(record=>record.id===evidenceSelect.value);
    Object.assign(values,{'evidence.observedAt':'','evidence.environment':'','evidence.limitations':'','intention.capability':'customer_collaboration','intention.rationale':'','editEvidence.id':evidenceSelect.value,'editEvidence.statement':editableEvidence?.statement ?? '','editEvidence.label':editableEvidence?.label ?? 'reported','editEvidence.source':editableEvidence?.sourceRef ?? '','editEvidence.observedAt':editableEvidence?.observedAt ?? '','editEvidence.environment':editableEvidence?.environment ?? '','editEvidence.limitations':editableEvidence?.limitations ?? ''});
    for (const form of sectionForms) for (const element of form.elements) if (element.name && !['editEvidence.id','consumerAdd.ownership','consumerAdd.system','overrideAdd.ownership','overrideAdd.owner','completeFollowup.id','applicability.id','criterion.deliverable','includeLink.inclusion','includeLink.deliverable','promote.response','evidenceLink.requirement','evidenceLink.evidence','changeDisposition.id','importDisposition.id','object.system','transport.from','transport.to','ownership.object','ownership.owner','ownership.consumer','mappingCreate.source','mappingCreate.target','field.mapping','golden.mapping','supersede.id','contradiction.question','contradiction.first','contradiction.second','resolveContradiction.id','resolveAssumption.id','resolveAssumption.assumption','resolveUnknown.id','resolveUnknown.decision','retireRequirement.id','decided.requirement','decided.decision','response.question','trace.requirement','trace.deliverable','testtrace.requirement','testtrace.mapping','derived.requirement','derived.response','revoke.acceptance'].includes(element.name)) element.value = Object.prototype.hasOwnProperty.call(state.pending,element.name) ? state.pending[element.name] : values[element.name];
    for (const [section, [id, group, collection, fields, label]] of Object.entries(detailEditors)) {
      const select = scope.getElementById(id); if (!select) continue;
      const previous = state.pending[`${section}.id`] ?? select.value;
      const records = (state.document[group]?.[collection] ?? []).filter(record => record.status === 'active');
      select.replaceChildren();
      for (const record of records) { const option = document.createElement('option'); option.value = record.id; option.textContent = `${record[label] ?? record.id} (${record.id})`; select.append(option); }
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
      const record = records.find(item => item.id === select.value);
      for (const field of ['id', ...fields]) {
        const name = `${section}.${field}`; const element = scope.querySelector(`[name="${name}"]`); if (!element) continue;
        if (field === 'deliverableId') {
          element.replaceChildren();
          for (const item of state.document.delivery?.deliverables ?? []) element.append(new window.Option(item.title, item.id));
        }
        let value = field === 'id' ? select.value : record?.[field] ?? '';
        if (['critical', 'selectedForDelivery'].includes(field)) value = record?.[field] ? 'yes' : 'no';
        if (field === 'keyFields') value = (record?.keyFields ?? []).join('\n');
        if (field === 'blocks') value = record?.blocks?.length === 2 ? 'both' : record?.blocks?.[0] ?? 'none';
        element.value = state.pending[name] ?? value;
      }
    }
    for (const field of ['ownerRole', 'condition', 'reviewable']) {
      const name = `assumptionEdit.${field}`; const element = scope.querySelector(`[name="${name}"]`);
      if (element) element.value = state.pending[name] ?? (field === 'reviewable' ? (currentAssumption?.reviewable ? 'yes' : 'no') : currentAssumption?.[field] ?? '');
    }
    const applicabilitySection = scope.querySelector('[name="technicalApplicability.section"]');
    const extraValues = {
      'deliveryDetails.estimateBasis': state.document.delivery?.estimateBasis ?? '',
      'deliveryDetails.handoffRole': state.document.delivery?.handoffRole ?? '',
      'commercialBasis.basis': state.document.delivery?.commercialInputs?.basis ?? '',
      'technicalDetails.summary': state.document.technical?.architecture?.summary ?? '',
      'technicalDetails.diagramText': state.document.technical?.architecture?.diagramText ?? '',
      'technicalDetails.implementationNotes': state.document.technical?.implementationNotes ?? '',
      ...Object.fromEntries(['id','type','description','disposition'].map(field => [`exception.${field}`, ''])),
      'exception.severity': 'low',
    };
    for (const [name, value] of Object.entries(extraValues)) { const element = scope.querySelector(`[name="${name}"]`); if (element) element.value = state.pending[name] ?? value; }
    for (const [id, records, label] of [
      ['remove-link-select', state.document.links ?? [], item => `${item.kind}: ${item.from.type} ${item.from.id} -> ${item.to.type} ${item.to.id}`],
      ['transport-evidence-transport', state.document.technical?.transports ?? [], item => item.product ?? item.id],
      ['transport-evidence-record', state.document.evidence ?? [], item => item.statement],
    ]) {
      const select = scope.getElementById(id); if (!select) continue;
      const previous = state.pending[select.name] ?? select.value; select.replaceChildren();
      for (const record of records) select.append(new window.Option(label(record), record.id));
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    }
    if (applicabilitySection) {
      applicabilitySection.value = state.pending['technicalApplicability.section'] ?? 'integration_design';
      const marker = (state.document.technical?.notApplicable ?? []).find(item => item.section === applicabilitySection.value);
      for (const [field, value] of [['value', marker ? 'not_applicable' : 'applicable'], ['reason', marker?.reason ?? '']]) scope.querySelector(`[name="technicalApplicability.${field}"]`).value = state.pending[`technicalApplicability.${field}`] ?? value;
    }
    const fieldChoice=scope.getElementById('field-edit-choice'); const previousField=fieldChoice.value; fieldChoice.replaceChildren();
    const mappingList=scope.getElementById('mapping-design-list'); mappingList.replaceChildren();
    for (const mapping of state.document.technical?.mappings ?? []) { const item=recordRow(mapping); item.textContent=`${mapping.id}: ${mapping.fieldMappings.length} fields, ${mapping.goldenCases.length} examples`; mappingList.append(item); mapping.fieldMappings.forEach((row,index) => { const option=document.createElement('option'); option.value=`${mapping.id}:${index}`; option.textContent=`${mapping.id}: ${row.sourceField} to ${row.targetField} (${row.transformationType})`; fieldChoice.append(option); }); }
    const chosenField=state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.index'] !== undefined ? `${state.pending['fieldEdit.mapping']}:${state.pending['fieldEdit.index']}` : previousField; if ([...fieldChoice.options].some(option => option.value === chosenField)) fieldChoice.value=chosenField;
    const [fieldId,fieldIndex]=fieldChoice.value.split(':'); const selectedRow=(state.document.technical?.mappings ?? []).find(item => item.id === fieldId)?.fieldMappings[Number(fieldIndex)];
    for (const [name,value] of [['fieldEdit.mapping',fieldId ?? ''],['fieldEdit.index',fieldIndex ?? ''],['fieldEdit.source',selectedRow?.sourceField ?? ''],['fieldEdit.target',selectedRow?.targetField ?? '']]) { const element=scope.querySelector(`[name="${name}"]`); element.value=Object.hasOwn(state.pending,name) ? state.pending[name] : value; }
    const configChoice=scope.getElementById('config-edit-choice');const previousConfig=configChoice.value;configChoice.replaceChildren();for (const option of fieldChoice.options) configChoice.append(option.cloneNode(true));
    const desiredConfig=state.pending['configEdit.mapping'] && state.pending['configEdit.index'] !== undefined ? `${state.pending['configEdit.mapping']}:${state.pending['configEdit.index']}` : previousConfig; if ([...configChoice.options].some(option=>option.value===desiredConfig)) configChoice.value=desiredConfig;
    const [configId,configIndex]=configChoice.value.split(':');const configRow=(state.document.technical?.mappings ?? []).find(item=>item.id===configId)?.fieldMappings[Number(configIndex)];
    for (const [name,value] of [['configEdit.mapping',configId ?? ''],['configEdit.index',configIndex ?? ''],['configEdit.mode',configRow?.transformationType ?? 'direct'],['configEdit.expression',configRow?.transformationConfig?.expression ?? ''],['configEdit.parts',(configRow?.transformationConfig?.fields ?? []).join('\n')],['configEdit.separator',configRow?.transformationConfig?.separator ?? ''],['configEdit.lookup','']]) {const element=scope.querySelector(`[name="${name}"]`); element.value=Object.hasOwn(state.pending,name) ? state.pending[name] : value;}
    const goldenChoice=scope.getElementById('golden-rename-choice');const previousGolden=goldenChoice.value;goldenChoice.replaceChildren();for (const mapping of state.document.technical?.mappings ?? []) mapping.goldenCases.forEach((item,index)=>{const option=document.createElement('option');option.value=`${mapping.id}:${index}`;option.textContent=`${mapping.id}: ${item.name}`;goldenChoice.append(option);});
    const desiredGolden=state.pending['goldenRename.mapping'] && state.pending['goldenRename.index'] !== undefined ? `${state.pending['goldenRename.mapping']}:${state.pending['goldenRename.index']}` : previousGolden;if([...goldenChoice.options].some(option=>option.value===desiredGolden)) goldenChoice.value=desiredGolden;
    const [goldenId,goldenIndex]=goldenChoice.value.split(':');const selectedGolden=(state.document.technical?.mappings ?? []).find(item=>item.id===goldenId)?.goldenCases[Number(goldenIndex)];for(const [name,value] of [['goldenRename.mapping',goldenId ?? ''],['goldenRename.index',goldenIndex ?? ''],['goldenRename.name',selectedGolden?.name ?? '']]) {const element=scope.querySelector(`[name="${name}"]`);element.value=Object.hasOwn(state.pending,name)?state.pending[name]:value;}
    const valueChoice=scope.getElementById('golden-value-choice');const previousValue=valueChoice.value;valueChoice.replaceChildren();for (const option of goldenChoice.options) valueChoice.append(option.cloneNode(true));const desiredValue=state.pending['goldenValue.mapping'] && state.pending['goldenValue.index'] !== undefined ? `${state.pending['goldenValue.mapping']}:${state.pending['goldenValue.index']}` : previousValue;if([...valueChoice.options].some(option=>option.value===desiredValue)) valueChoice.value=desiredValue;
    for (const [section,selectId,records] of [['editInclusion','disposition-inclusion',state.document.scope?.inclusions ?? []],['editTolerance','tolerance-criterion',state.document.delivery?.acceptanceCriteria ?? []]]) {const select=scope.getElementById(selectId);const previous=select.value;select.replaceChildren();for(const record of records) {const option=document.createElement('option');option.value=record.id;option.textContent=`${record.statement} (${record.status})`;select.append(option);}const chosen=state.pending[`${section}.id`] ?? previous;if ([...select.options].some(option=>option.value===chosen)) select.value=chosen;const record=records.find(item=>item.id===select.value);const fields=section === 'editInclusion' ? {'id':select.value,'kind':record?.disposition?.kind ?? 'linked','owner':record?.disposition?.ownerRole ?? '','condition':record?.disposition?.condition ?? ''} : {'id':select.value,'required':record?.tolerance?.required ? 'yes' : 'no','value':record?.tolerance?.value ?? ''};for(const [key,value] of Object.entries(fields)) {const name=`${section}.${key}`;scope.querySelector(`[name="${name}"]`).value=Object.hasOwn(state.pending,name) ? state.pending[name] : value;}}
    const riskDetail=scope.getElementById('risk-detail-select');const oldRisk=riskDetail.value;riskDetail.replaceChildren();for(const record of state.document.scope?.risks ?? []) {const option=document.createElement('option');option.value=record.id;option.textContent=`${record.statement} (${record.status})`;riskDetail.append(option);}const chosenRisk=state.pending['riskDetail.id'] ?? oldRisk;if([...riskDetail.options].some(option=>option.value===chosenRisk))riskDetail.value=chosenRisk;const selectedRisk=(state.document.scope?.risks ?? []).find(record=>record.id===riskDetail.value);for(const [name,value] of [['riskDetail.id',riskDetail.value],['riskDetail.severity',selectedRisk?.severity ?? 'low'],['riskDetail.mitigation',selectedRisk?.mitigation ?? '']])scope.querySelector(`[name="${name}"]`).value=Object.hasOwn(state.pending,name)?state.pending[name]:value;
    const ownerSelect=scope.getElementById('override-add-owner');const oldOwner=ownerSelect.value;ownerSelect.replaceChildren();const activeSystems=(state.document.technical?.systems ?? []).filter(system=>system.status === 'active');const activeIds=new Set(activeSystems.map(system=>system.id));const aliasCounts=new Map();for(const system of activeSystems) {const alias=system.legacy?.alias ?? system.id;aliasCounts.set(alias,(aliasCounts.get(alias) ?? 0)+1);}for(const system of activeSystems) {const option=document.createElement('option');option.value=system.legacy?.alias ?? system.id;option.disabled=aliasCounts.get(option.value) !== 1;option.textContent=`${system.vendor ?? system.id} (contract alias: ${option.value}${option.disabled ? '; ambiguous' : ''})`;ownerSelect.append(option);}const chosenOwner=state.pending['overrideAdd.owner'] ?? oldOwner;if([...ownerSelect.options].some(option=>option.value===chosenOwner))ownerSelect.value=chosenOwner;
    const consumerList=scope.getElementById('ownership-consumer-list');const overrideList=scope.getElementById('ownership-override-list');const consumerRemove=scope.getElementById('consumer-remove-choice');const overrideRemove=scope.getElementById('override-remove-choice');const oldConsumer=consumerRemove.value;const oldOverride=overrideRemove.value;consumerList.replaceChildren();overrideList.replaceChildren();consumerRemove.replaceChildren();overrideRemove.replaceChildren();
    for(const record of state.document.technical?.ownership ?? []) {const item=document.createElement('li');const original=record.legacy?.refs?.consumers;const described=Array.isArray(original) ? original.map((alias,index)=>{const bound=record.legacy?.originalConsumerIds?.[index];const state=aliasCounts.get(alias) > 1 ? 'ambiguous' : bound === null ? 'unresolved' : bound && !activeIds.has(bound) ? 'bound system not active' : bound ? `bound to ${bound}` : 'resolution unavailable';return `${JSON.stringify(alias)} (${state})`;}).join(', ') : original === undefined ? '(none)' : `${JSON.stringify(original)} (invalid alias list)`;item.textContent=`${record.id}: selected system IDs ${record.consumerSystemIds.join(', ') || '(none)'}; original consumer aliases ${described}${record.legacy?.consumerSelectionEdited ? ' (projection uses selected systems)' : ''}`;consumerList.append(item);record.consumerSystemIds.forEach((id,index)=>{const option=document.createElement('option');option.value=`${record.id}:${index}`;option.textContent=`${record.id}: consumer ${id} (entry ${index+1})`;consumerRemove.append(option);});record.fieldOverrides.forEach((entry,index)=>{const item=document.createElement('li');item.textContent=`${record.id}: ${entry.field} owned by ${entry.owner}`;overrideList.append(item);const option=document.createElement('option');option.value=`${record.id}:${index}`;option.textContent=`${record.id}: ${entry.field} owned by ${entry.owner} (entry ${index+1})`;overrideRemove.append(option);});}
    for(const [select,section,previous] of [[consumerRemove,'consumerRemove',oldConsumer],[overrideRemove,'overrideRemove',oldOverride]]) {const chosen=state.pending[`${section}.ownership`] && state.pending[`${section}.index`] !== undefined ? `${state.pending[`${section}.ownership`]}:${state.pending[`${section}.index`]}` : previous;if([...select.options].some(option=>option.value===chosen))select.value=chosen;}
    const sharing = scope.getElementById('sharing-record'); const oldSharing = sharing.value; sharing.replaceChildren();
    for (const [type,records,label] of [['requirement',state.document.scope?.requirements ?? [],'statement'],['deliverable',state.document.delivery?.deliverables ?? [],'title'],['outcome',state.document.scope?.outcomes ?? [],'statement'],['inclusion',state.document.scope?.inclusions ?? [],'statement'],['exclusion',state.document.scope?.exclusions ?? [],'statement'],['acceptance_criterion',state.document.delivery?.acceptanceCriteria ?? [],'statement'],['milestone',state.document.delivery?.milestones ?? [],'title']]) for (const record of records) { const option=document.createElement('option'); option.value=`${type}:${record.id}`; option.dataset.type=type; option.dataset.id=record.id; option.textContent=`${type}: ${record[label]} (${record.shareable ? 'shareable' : 'private'})`; sharing.append(option); }
    const chosenSharing = state.pending['sharing.type'] && state.pending['sharing.id'] ? `${state.pending['sharing.type']}:${state.pending['sharing.id']}` : oldSharing; if ([...sharing.options].some(option => option.value === chosenSharing)) sharing.value = chosenSharing;
    const retireSelect=scope.getElementById('retire-scope-select');const oldRetire=retireSelect.value;retireSelect.replaceChildren();for (const [type,records] of [['option',state.document.scope?.options ?? []],['constraint',state.document.scope?.constraints ?? []],['dependency',state.document.scope?.dependencies ?? []],['risk',state.document.scope?.risks ?? []],['outcome',state.document.scope?.outcomes ?? []],['inclusion',state.document.scope?.inclusions ?? []],['exclusion',state.document.scope?.exclusions ?? []],['acceptance_criterion',state.document.delivery?.acceptanceCriteria ?? []]]) for (const record of records.filter(item=>item.status === 'active')) {const option=document.createElement('option');option.value=`${type}:${record.id}`;option.dataset.type=type;option.dataset.id=record.id;option.textContent=`${type}: ${record.statement}`;retireSelect.append(option);}const chosenRetire=state.pending['retireScope.type'] && state.pending['retireScope.id'] ? `${state.pending['retireScope.type']}:${state.pending['retireScope.id']}` : oldRetire;if ([...retireSelect.options].some(option=>option.value===chosenRetire)) retireSelect.value=chosenRetire;
    const conditionSelect = scope.getElementById('condition-select'); const revokeSelect = scope.getElementById('revoke-select');
    const oldCondition = conditionSelect.value; const oldRevoke = revokeSelect.value; conditionSelect.replaceChildren(); revokeSelect.replaceChildren();
    const acceptanceList = scope.getElementById('acceptance-list'); acceptanceList.replaceChildren();
    for (const acceptance of state.document.history?.acceptances ?? []) {
      const item = document.createElement('li'); item.textContent = `${acceptance.id}: ${acceptance.disposition}${acceptance.revokedAt ? ` (revoked)${acceptance.revokedReason ? `: ${acceptance.revokedReason}` : ''}` : ''}${acceptanceLabel ? ` - ${acceptanceLabel}` : ''}`; acceptanceList.append(item);
      if (!acceptance.revokedAt) {const option = document.createElement('option'); option.value = acceptance.id; option.textContent = `${acceptance.id}: ${acceptance.disposition}`; revokeSelect.append(option);}
      for (const condition of acceptance.conditions) { const entry = document.createElement('option'); entry.value = `${acceptance.id}:${condition.id}`; entry.dataset.acceptance = acceptance.id; entry.dataset.condition = condition.id; entry.textContent = `${acceptance.id}: ${condition.statement}${condition.disposition ? ' (dispositioned)' : ''}`; conditionSelect.append(entry); }
    }
    const pendingCondition = state.pending['condition.acceptance'] && state.pending['condition.id'] ? `${state.pending['condition.acceptance']}:${state.pending['condition.id']}` : oldCondition;
    for (const [select,chosen] of [[conditionSelect,pendingCondition],[revokeSelect,state.pending['revoke.acceptance'] ?? oldRevoke]]) if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    const mappingSelect = scope.getElementById('mapping-select'); const oldMapping = mappingSelect.value; mappingSelect.replaceChildren();
    for (const mapping of state.document.technical?.mappings ?? []) { const option = document.createElement('option'); option.value = mapping.id; option.textContent = `${mapping.id} (${mapping.testsApplicability})`; mappingSelect.append(option); }
    if ([...mappingSelect.options].some(option => option.value === oldMapping)) mappingSelect.value = oldMapping;
    scope.getElementById('test-mapping').disabled = !mappingSelect.value;
    const evidence = scope.getElementById('mapping-evidence'); evidence.replaceChildren();
    for (const [id,result] of Object.entries(state.technicalChecks ?? {})) { const item = document.createElement('li'); item.textContent = `${id}: ${result.ok ? 'passed' : 'failed'} (${result.goldenPassed}/${result.goldenTotal} examples)`; evidence.append(item); }
    if (state.contractValidation) { const item = document.createElement('li'); item.textContent = `Contract: ${state.contractValidation.ok ? 'passed' : 'failed'}`; evidence.append(item); }
    for (const select of [scope.getElementById('acceptance-baseline')]) {
      const previous = select.value; select.replaceChildren();
      for (const baseline of state.document.history?.baselines ?? []) { const option = document.createElement('option'); option.value = baseline.id; option.textContent = baseline.id; select.append(option); }
      const chosen = select.id === 'acceptance-baseline' ? state.pending['acceptance.baselineId'] ?? previous : previous; if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    }
    const supersedes = scope.getElementById('acceptance-supersedes');
    if (supersedes) {
      const previous = state.pending['acceptance.supersedes'] ?? supersedes.value;
      supersedes.replaceChildren(new window.Option('New acceptance', ''));
      const baselineId = scope.getElementById('acceptance-baseline').value;
      for (const acceptance of state.document.history?.acceptances ?? []) if (!acceptance.supersededById && acceptance.baselineId === baselineId) supersedes.append(new window.Option(`${acceptance.id}: ${acceptance.disposition}`, acceptance.id));
      if ([...supersedes.options].some(option => option.value === previous)) supersedes.value = previous;
    }
    for (const element of acceptanceForm.elements) if (element.name && !['acceptance.baselineId', 'acceptance.supersedes'].includes(element.name)) element.value = state.pending[element.name] ?? ({'acceptance.audience':'internal_full','acceptance.disposition':'accepted'}[element.name] ?? '');
    for (const [id,records,describe] of [['scope-risk-list',[...(state.document.scope?.options ?? []).map(record=>({...record,displayKind:'option'})),...(state.document.scope?.constraints ?? []).map(record=>({...record,displayKind:'constraint'})),...(state.document.scope?.dependencies ?? []).map(record=>({...record,displayKind:'dependency'})),...(state.document.scope?.risks ?? []).map(record=>({...record,displayKind:'risk'}))],record => `${record.displayKind}: ${record.statement} (${record.status}${record.displayKind === 'risk' ? `; ${record.severity}${record.mitigation ? `; mitigation: ${record.mitigation}` : ''}` : ''})`],['followup-list',state.document.discovery?.followUps ?? [],record => `${record.text} (${record.ownerRole}; ${record.state})`],['scope-detail-list',[...(state.document.scope?.outcomes ?? []).map(record=>({...record,displayKind:'outcome'})),...(state.document.scope?.inclusions ?? []).map(record=>({...record,displayKind:'inclusion'})),...(state.document.scope?.exclusions ?? []).map(record=>({...record,displayKind:'exclusion'}))],record => `${record.displayKind}: ${record.statement} (${record.status}${record.displayKind === 'inclusion' ? `; ${record.disposition.kind}${record.disposition.kind === 'unresolved' ? `; ${record.disposition.ownerRole}; ${record.disposition.condition}` : ''}` : ''})`],['criterion-list',state.document.delivery?.acceptanceCriteria ?? [],record => `${record.statement} (tolerance ${record.tolerance.required ? record.tolerance.value ?? 'required, not supplied' : 'not required'})`],['evidence-list',state.document.evidence ?? [],record => `${record.statement} (${record.label}${record.sourceRef ? `; ${record.sourceRef}` : ''})`],['change-list',state.document.delivery?.changeRequests ?? [],record => `${record.statement} (${record.state}${record.disposition ? `; ${record.disposition}` : ''})`],['import-findings-list',(state.document.attachments ?? []).filter(record=>record.findings?.length),record => `${record.id}: ${record.findings.length} findings${(state.document.technical?.importDispositions ?? []).some(item=>item.attachmentId === record.id && item.statement?.trim()) ? ' (disposition recorded)' : ' (not dispositioned)'}: ${record.findings.join('; ')}`],['object-list',state.document.technical?.objects ?? [],record => `${record.apiObject ?? '(unnamed)'} (${record.status})`],['transport-list',state.document.technical?.transports ?? [],record => `${record.fromSystemId ?? '?'} to ${record.toSystemId ?? '?'} (${record.owner ?? 'unknown'})`],['ownership-list',state.document.technical?.ownership ?? [],record => `${record.objectId ?? '?'} owned by ${record.ownerSystemId ?? '?'} (${record.conflictPolicy ?? 'unknown'})`],['contradiction-list',state.document.discovery?.contradictions ?? [],record => `${record.id}: ${record.state} (${record.responseIds.length} responses)`],['unknown-list',state.document.scope?.unknowns ?? [],record => `${record.statement} (${record.critical ? 'critical' : 'not critical'}, ${record.resolution ? 'resolution recorded; check readiness' : 'unresolved'})`],['decision-list',state.document.decisions ?? [],record => `${record.statement} (${record.responsibleRole})`],['assumption-list',state.document.scope?.assumptions ?? [],record => `${record.statement} (${record.ownerRole}, ${record.reviewable ? 'reviewable' : 'not reviewable'})`],['milestone-list',state.document.delivery?.milestones ?? [],record => `${record.title}${record.target ? ` (${record.target})` : ''}`]]) { const list = scope.getElementById(id); list.replaceChildren(); for (const record of records) { const item = recordRow(record, record.displayKind); item.textContent = describe(record); list.append(item); } }
    const requirements = scope.getElementById('requirements-list'); requirements.replaceChildren();
    const evidenceList=scope.getElementById('evidence-list');
    for (const [index,record] of (state.document.evidence ?? []).entries()) {
      const item=evidenceList.children[index];
      item.append(document.createTextNode([record.observedAt,record.environment,record.limitations].filter(Boolean).map(value=>`; ${value}`).join('')));
      const remove=document.createElement('button'); remove.type='button'; remove.textContent='Remove';
      listenDynamic(remove,'click',async()=>{if(!window.confirm('Remove this evidence record?'))return;const result=await adapter.removeEvidence(record.id); if (!mounted) return;status.textContent=result.ok?'Evidence removed.':result.error==='evidence_referenced'?'Evidence cannot be removed because it has live references.':'Evidence was not removed.';renderAuthoring();});item.append(' ',remove);
    }
    const intentions=scope.getElementById('intention-list');intentions.replaceChildren();
    for(const record of state.document.capabilities ?? []) {const item=recordRow(record);item.textContent=`${record.capability}: ${record.rationale} (${record.status}) `;const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';listenDynamic(remove,'click',async()=>{if(!window.confirm('Remove this capability intention?'))return;const result=await adapter.removeIntention(record.id); if (!mounted) return;status.textContent=result.ok?'Intention removed.':'Intention was not removed.';renderAuthoring();});item.append(remove);intentions.append(item);}
    for(const disposition of state.document.technical?.importDispositions ?? []) {const item=document.createElement('li');item.textContent=`Disposition for ${disposition.attachmentId}: ${disposition.statement}`;scope.getElementById('import-findings-list').append(item);}
    for(const [index,record] of (state.document.decisions ?? []).entries()) if(record.supersededById) scope.getElementById('decision-list').children[index].append(document.createTextNode(`; superseded by ${record.supersededById}. Existing links remain on this decision and must be relinked explicitly.`));
    for (const requirement of state.document.scope?.requirements ?? []) { const item = recordRow(requirement); item.textContent = `${requirement.statement} (${requirement.kind}, ${requirement.status}, ${requirement.shareable ? 'shareable' : 'private'})`; requirements.append(item); }
    const questions = scope.getElementById('question-list'); questions.replaceChildren();
    for (const question of state.document.discovery?.questions ?? []) { const item = recordRow(question); item.textContent = `${question.questionId}: ${question.text} (${question.applicability}${question.notApplicableReason ? `; ${question.notApplicableReason}` : ''})`; questions.append(item); }
    const responses = scope.getElementById('response-list'); responses.replaceChildren();
    for (const response of state.document.discovery?.responses ?? []) { const item = recordRow(response); item.textContent = `${response.text} (${response.respondentRole}, ${response.evidenceLabel})`; responses.append(item); }
    const systems = scope.getElementById('system-list'); systems.replaceChildren();
    for (const system of state.document.technical?.systems ?? []) { const item = recordRow(system); item.textContent = `${system.vendor ?? '(vendor not set)'} (${system.status})`; systems.append(item); }
    const deliverables = scope.getElementById('deliverables-list'); deliverables.replaceChildren();
    for (const deliverable of state.document.delivery?.deliverables ?? []) { const item = recordRow(deliverable); item.textContent = `${deliverable.title} (${deliverable.responsibleRole}, ${deliverable.status}, ${deliverable.shareable ? 'shareable' : 'private'})`; deliverables.append(item); }
    const links = scope.getElementById('trace-list'); links.replaceChildren();
    for (const link of state.document.links ?? []) { const item = document.createElement('li'); item.textContent = `${link.kind}: ${link.from.type} ${link.from.id} \u00e2\u2020\u2019 ${link.to.type} ${link.to.id}`; links.append(item); }
    }
    if (contextForm) {
  listen(scope.getElementById('add-bank-question'),'click',async()=>{const entry=questionBank.find(question=>question.path===scope.getElementById('question-bank').value);const result=await adapter.addBankQuestion(entry); if (!mounted) return;status.textContent=result.ok?'Question added; responses remain unchanged.':result.duplicate?'That question already exists, including retained history.':'Question was not added.';renderAuthoring();});
  listen(scope.getElementById('edit-evidence-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['editEvidence.id'];if(previous && previous!==event.target.value && Object.keys(state.pending).some(key=>key.startsWith('editEvidence.') && key!=='editEvidence.id')) {event.target.value=previous;status.textContent='Apply or discard the pending evidence edit before choosing another record.';return;}renderAuthoring();});
  listen(contextForm,'input', event => { if (event.target.name) adapter.setPending(event.target.name,event.target.value); });
  listen(scope.getElementById('condition-select'),'change', event => {
    const selected = event.target.selectedOptions[0];
    if (selected) { adapter.setPending('condition.acceptance',selected.dataset.acceptance); adapter.setPending('condition.id',selected.dataset.condition); }
  });
  listen(scope.getElementById('sharing-record'),'change', event => { const state=adapter.snapshot();const previous=state.pending['sharing.type'] && state.pending['sharing.id'] ? `${state.pending['sharing.type']}:${state.pending['sharing.id']}` : '';if(previous && previous !== event.target.value && Object.hasOwn(state.pending,'sharing.value') && !window.confirm('Apply the pending sharing choice to a different record?')) {event.target.value=previous;return;}const selected=event.target.selectedOptions[0]; if (selected) { adapter.setPending('sharing.type',selected.dataset.type); adapter.setPending('sharing.id',selected.dataset.id); } });
  listen(scope.getElementById('requirement-edit-select'),'change', event => {
    const state = adapter.snapshot(); const previous = state.pending['requirement.id']; const selected = event.target.value;
    if (Object.hasOwn(state.pending,'requirement.statement') && previous && previous !== selected && !window.confirm('Discard the pending requirement statement and select another requirement?')) { event.target.value = previous; return; }
    const record = (state.document.scope?.requirements ?? []).find(item => item.id === selected); if (!record) return;
    adapter.setPending('requirement.id',selected); adapter.setPending('requirement.statement',record.statement);
    scope.querySelector('[name="requirement.statement"]').value = record.statement;
  });
  listen(scope.getElementById('assumption-edit-select'),'change', event => {
    const state=adapter.snapshot(); const previous=state.pending['assumptionEdit.id']; const selected=event.target.value;
    if (Object.keys(state.pending).some(key => key.startsWith('assumptionEdit.') && key !== 'assumptionEdit.id') && previous && previous !== selected && !window.confirm('Discard the pending assumption edits and select another assumption?')) { event.target.value=previous; return; }
    const record=(state.document.scope?.assumptions ?? []).find(item => item.id === selected); if (!record) return;
    adapter.setPending('assumptionEdit.id',selected); adapter.setPending('assumptionEdit.statement',record.statement); scope.querySelector('[name="assumptionEdit.statement"]').value=record.statement;
    for (const field of ['ownerRole','condition','reviewable']) { const name = `assumptionEdit.${field}`; const value = field === 'reviewable' ? (record.reviewable ? 'yes' : 'no') : record[field]; adapter.setPending(name, value ?? ''); const element = scope.querySelector(`[name="${name}"]`); if (element) element.value = value ?? ''; }
  });
  for (const [section, [id]] of Object.entries(detailEditors)) {
    const select = scope.getElementById(id); if (!select) continue;
    listen(select, 'change', event => {
      const pending = adapter.snapshot().pending; const previous = pending[`${section}.id`];
      if (previous && previous !== event.target.value && Object.keys(pending).some(key => key.startsWith(`${section}.`) && key !== `${section}.id`)) { event.target.value = previous; status.textContent = 'Apply or explicitly discard the pending edit before selecting another record.'; return; }
      if (previous) adapter.setPending(`${section}.id`, event.target.value);
      renderAuthoring();
    });
  }
  const technicalSection = scope.querySelector('[name="technicalApplicability.section"]');
  if (technicalSection) listen(technicalSection, 'change', renderAuthoring);
  listen(scope.getElementById('acceptance-baseline'), 'change', renderAuthoring);
  listen(scope.getElementById('retire-requirement-select'),'change', event => {
    const state=adapter.snapshot(); const previous=state.pending['retireRequirement.id'];
    if (state.pending['retireRequirement.reason'] && previous && previous !== event.target.value && !window.confirm('Apply this pending retirement reason to a different requirement?')) { event.target.value=previous; return; }
    adapter.setPending('retireRequirement.id',event.target.value);
  });
  for (const [type,collection,field] of [['option','scope.options','statement'],['constraint','scope.constraints','statement'],['dependency','scope.dependencies','statement'],['risk','scope.risks','statement'],['outcome','scope.outcomes','statement'],['inclusion','scope.inclusions','statement'],['exclusion','scope.exclusions','statement'],['criterion','delivery.acceptanceCriteria','statement'],['response','discovery.responses','text'],['system','technical.systems','vendor'],['deliverable','delivery.deliverables','title'],['milestone','delivery.milestones','title']]) {
    listen(scope.getElementById(`edit-${type}-select`),'change', event => {
      const state=adapter.snapshot(); const section=`edit.${type}`; const previous=state.pending[`${section}.id`]; const selected=event.target.value;
      if (Object.hasOwn(state.pending,`${section}.value`) && previous && previous !== selected && !window.confirm('Discard the pending edit and select another record?')) { event.target.value=previous; return; }
      const [group,key]=collection.split('.'); const record=(state.document[group]?.[key] ?? []).find(item => item.id === selected); if (!record) return;
      adapter.setPending(`${section}.id`,selected); adapter.setPending(`${section}.value`,record[field] ?? ''); scope.querySelector(`[name="${section}.value"]`).value=record[field] ?? '';
    });
  }
  listen(scope.getElementById('supersede-decision'),'change', event => { const state=adapter.snapshot(); const previous=state.pending['supersede.id']; if (previous && previous !== event.target.value && ['supersede.statement','supersede.rationale','supersede.role','supersede.value'].some(key => state.pending[key]) && !window.confirm('Apply the pending replacement decision to a different decision?')) { event.target.value=previous; return; } adapter.setPending('supersede.id',event.target.value); });
  listen(scope.getElementById('field-edit-choice'),'change', event => { const state=adapter.snapshot(); const previous=state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.index'] !== undefined ? `${state.pending['fieldEdit.mapping']}:${state.pending['fieldEdit.index']}` : ''; if (previous && previous !== event.target.value && (Object.hasOwn(state.pending,'fieldEdit.source') || Object.hasOwn(state.pending,'fieldEdit.target'))) { event.target.value=previous; status.textContent='Apply or explicitly discard the pending field edit before choosing another row.'; return; } renderAuthoring(); });
  listen(scope.getElementById('config-edit-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['configEdit.mapping'] && state.pending['configEdit.index'] !== undefined ? `${state.pending['configEdit.mapping']}:${state.pending['configEdit.index']}` : '';if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('configEdit.') && !['configEdit.mapping','configEdit.index'].includes(key))) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending configuration edit before choosing another row.';return;}renderAuthoring();});
  listen(scope.getElementById('golden-value-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['goldenValue.mapping'] && state.pending['goldenValue.index'] !== undefined ? `${state.pending['goldenValue.mapping']}:${state.pending['goldenValue.index']}` : '';if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('goldenValue.') && !['goldenValue.mapping','goldenValue.index'].includes(key))) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending example field edit before choosing another.';return;}renderAuthoring();});
  listen(scope.getElementById('golden-rename-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['goldenRename.mapping'] && state.pending['goldenRename.index'] !== undefined ? `${state.pending['goldenRename.mapping']}:${state.pending['goldenRename.index']}` : '';if(previous && previous !== event.target.value && Object.hasOwn(state.pending,'goldenRename.name')) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending example edit before choosing another.';return;}renderAuthoring();});
  listen(scope.getElementById('retire-scope-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['retireScope.type'] && state.pending['retireScope.id'] ? `${state.pending['retireScope.type']}:${state.pending['retireScope.id']}` : '';if(previous && previous !== event.target.value && state.pending['retireScope.reason']) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending retirement before selecting another record.';return;}});
  for (const [section,selectId] of [['editInclusion','disposition-inclusion'],['editTolerance','tolerance-criterion']]) listen(scope.getElementById(selectId),'change',event=>{const state=adapter.snapshot();const previous=state.pending[`${section}.id`];if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${section}.`) && key !== `${section}.id`)) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending edit before choosing another record.';return;}renderAuthoring();});
  listen(scope.getElementById('risk-detail-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['riskDetail.id'];if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('riskDetail.') && key !== 'riskDetail.id')) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending risk edit before selecting another record.';return;}renderAuthoring();});
  listen(contextForm,'submit', async event => {
    event.preventDefault(); const result = await adapter.editContext(); if (!mounted) return;
    if (result.repairRequired) {readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-repair'));status.textContent='Review the repair panel. Your input was kept.';renderAuthoring();return;}
    if (!result.ok) { status.textContent = result.evidencePresent ? 'Review and explicitly clear the existing evidence before applying the edit. If it is not shown, check the server session. Your input was kept.' : adapter.snapshot().editUncertain ? 'Edit outcome is uncertain; your input was kept.' : adapter.snapshot().editConflict ? 'The server changed; your input was kept. Check the session before deciding what to discard.' : result.documentTooLarge ? 'This edit would make the formatted save exceed 5 MiB. The draft was kept. If you have a source file, retain it; use a smaller file prepared outside this workbench.' : 'The edit was not applied. Your input was kept; check the session and retry.'; renderAuthoring(); return; }
    status.textContent = formatSuccessMessage('Context applied. The engagement is unsaved.'); renderAuthoring();
  });
  for (const form of sectionForms) {
    listen(form,'input', event => {
      const section = form.dataset.section;
      if (Object.hasOwn(detailEditors, section) && event.target.name && !adapter.snapshot().pending[`${section}.id`]) adapter.setPending(`${section}.id`, scope.getElementById(detailEditors[section][0]).value);
      if (section === 'assumptionEdit' && event.target.name && !adapter.snapshot().pending['assumptionEdit.id']) adapter.setPending('assumptionEdit.id', scope.getElementById('assumption-edit-select').value);
      if (section === 'technicalApplicability' && event.target.name) {
        const pending = adapter.snapshot().pending; const name = 'technicalApplicability.section'; const selected = form.elements.namedItem(name);
        if (event.target.name === name && pending[name] && pending[name] !== selected.value && Object.keys(pending).some(key => key.startsWith('technicalApplicability.') && key !== name)) { selected.value = pending[name]; status.textContent = 'Apply or discard the pending applicability before selecting another section.'; return; }
        if (!pending[name]) adapter.setPending(name, selected.value);
      }
      if(form.dataset.section==='editEvidence' && event.target.name==='editEvidence.id') {const state=adapter.snapshot();const old=state.pending['editEvidence.id'];if(old && old!==event.target.value && Object.keys(state.pending).some(key=>key.startsWith('editEvidence.') && key!=='editEvidence.id')) {event.target.value=old;status.textContent='Apply or discard the pending evidence edit before choosing another record.';return;}}
      if(form.dataset.section==='editEvidence' && event.target.name!=='editEvidence.id' && !adapter.snapshot().pending['editEvidence.id']) adapter.setPending('editEvidence.id',scope.getElementById('edit-evidence-select').value);
      if(form.dataset.section==='intention' && event.target.name==='intention.capability') {const state=adapter.snapshot();const old=state.pending['intention.capability'];if(old && old!==event.target.value && state.pending['intention.rationale']) {event.target.value=old;status.textContent='Apply or discard the pending rationale before changing capability.';return;}}
      if(form.dataset.section==='intention' && event.target.name==='intention.rationale' && !adapter.snapshot().pending['intention.capability']) adapter.setPending('intention.capability',form.elements.namedItem('intention.capability').value);
      if(form.dataset.section==='revoke' && event.target.name==='revoke.reason' && !adapter.snapshot().pending['revoke.acceptance']) adapter.setPending('revoke.acceptance',form.elements.namedItem('revoke.acceptance').value);
      if(form.dataset.section==='revoke' && event.target.name==='revoke.acceptance') {const state=adapter.snapshot();const old=state.pending['revoke.acceptance'];if(old && old!==event.target.value && state.pending['revoke.reason']) {event.target.value=old;status.textContent='Apply or discard the pending revocation reason before choosing another acceptance.';return;}}
      if (['consumerAdd','overrideAdd'].includes(form.dataset.section) && event.target.name && event.target.name !== `${form.dataset.section}.ownership` && !adapter.snapshot().pending[`${form.dataset.section}.ownership`]) adapter.setPending(`${form.dataset.section}.ownership`,form.elements.namedItem(`${form.dataset.section}.ownership`).value);
      if (['consumerAdd.ownership','overrideAdd.ownership'].includes(event.target.name)) {const state=adapter.snapshot();const old=state.pending[event.target.name];if(old && old !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && state.pending[key])) {event.target.value=old;status.textContent='Apply or explicitly discard the pending edit before selecting another ownership record.';return;}}
      if (['applicability','criterion'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['promote','importDisposition','changeDisposition'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['object','transport','ownership'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['field','golden'].includes(form.dataset.section) && event.target.name !== `${form.dataset.section}.mapping` && !adapter.snapshot().pending[`${form.dataset.section}.mapping`]) adapter.setPending(`${form.dataset.section}.mapping`,form.elements.namedItem(`${form.dataset.section}.mapping`).value);
      if (form.dataset.section === 'goldenValue' && event.target.name && !adapter.snapshot().pending['goldenValue.mapping']) {const [id,index]=scope.getElementById('golden-value-choice').value.split(':');adapter.setPending('goldenValue.mapping',id ?? '');adapter.setPending('goldenValue.index',index ?? '');}
      if (form.dataset.section === 'goldenRename' && event.target.name && !adapter.snapshot().pending['goldenRename.mapping']) {const [id,index]=scope.getElementById('golden-rename-choice').value.split(':');adapter.setPending('goldenRename.mapping',id ?? '');adapter.setPending('goldenRename.index',index ?? '');}
      if (form.dataset.section === 'configEdit' && event.target.name && !adapter.snapshot().pending['configEdit.mapping']) {const [id,index]=scope.getElementById('config-edit-choice').value.split(':');adapter.setPending('configEdit.mapping',id ?? '');adapter.setPending('configEdit.index',index ?? '');}
      if (form.dataset.section === 'fieldEdit' && event.target.name && !adapter.snapshot().pending['fieldEdit.mapping']) { const [id,index]=scope.getElementById('field-edit-choice').value.split(':'); adapter.setPending('fieldEdit.mapping',id ?? ''); adapter.setPending('fieldEdit.index',index ?? ''); }
      if (form.dataset.section === 'riskDetail' && event.target.name && !adapter.snapshot().pending['riskDetail.id']) adapter.setPending('riskDetail.id',scope.getElementById('risk-detail-select').value);
      if (['editInclusion','editTolerance'].includes(form.dataset.section) && event.target.name && !adapter.snapshot().pending[`${form.dataset.section}.id`]) adapter.setPending(`${form.dataset.section}.id`,scope.getElementById(form.dataset.section === 'editInclusion' ? 'disposition-inclusion' : 'tolerance-criterion').value);
      if (form.dataset.section === 'sharing' && event.target.name === 'sharing.value' && !adapter.snapshot().pending['sharing.id']) {const selected=scope.getElementById('sharing-record').selectedOptions[0];adapter.setPending('sharing.type',selected?.dataset.type ?? '');adapter.setPending('sharing.id',selected?.dataset.id ?? '');}
      if (form.dataset.section === 'retireScope' && event.target.name === 'retireScope.reason' && !adapter.snapshot().pending['retireScope.id']) {const selected=scope.getElementById('retire-scope-select').selectedOptions[0];adapter.setPending('retireScope.type',selected?.dataset.type ?? '');adapter.setPending('retireScope.id',selected?.dataset.id ?? '');}
      if (form.dataset.section === 'supersede' && event.target.name !== 'supersede.id' && !adapter.snapshot().pending['supersede.id']) adapter.setPending('supersede.id',scope.getElementById('supersede-decision').value);
      if (form.dataset.section.startsWith('edit.') && event.target.name === `${form.dataset.section}.value` && !adapter.snapshot().pending[`${form.dataset.section}.id`]) adapter.setPending(`${form.dataset.section}.id`,scope.getElementById(`edit-${form.dataset.section.slice(5)}-select`).value);
      if (form.dataset.section === 'assumptionEdit' && event.target.name === 'assumptionEdit.statement' && !adapter.snapshot().pending['assumptionEdit.id']) adapter.setPending('assumptionEdit.id',scope.getElementById('assumption-edit-select').value);
      if (form.dataset.section === 'retireRequirement' && event.target.name === 'retireRequirement.reason' && !adapter.snapshot().pending['retireRequirement.id']) adapter.setPending('retireRequirement.id',scope.getElementById('retire-requirement-select').value);
      if (form.dataset.section === 'requirement' && event.target.name === 'requirement.statement' && !adapter.snapshot().pending['requirement.id']) adapter.setPending('requirement.id',scope.getElementById('requirement-edit-select').value);
      if (['applicability.id','criterion.deliverable','promote.response','importDisposition.id','changeDisposition.id'].includes(event.target.name)) { const state=adapter.snapshot(); const old=state.pending[event.target.name]; if (old !== undefined && old !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && state.pending[key])) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another record.'; return; } }
      if (['object.system','transport.from','transport.to','ownership.object','ownership.owner','ownership.consumer'].includes(event.target.name)) { const state=adapter.snapshot(); const old=state.pending[event.target.name]; if (old !== undefined && old !== event.target.value && Object.keys(state.pending).some(key => key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && !['transport.owner','transport.role','ownership.policy'].includes(key))) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another record.'; return; } }
      if (['field.mapping','golden.mapping'].includes(event.target.name)) { const state=adapter.snapshot(); const section=form.dataset.section; const old=state.pending[event.target.name]; if (old && old !== event.target.value && Object.keys(state.pending).some(key => key.startsWith(`${section}.`) && key !== event.target.name)) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another mapping.'; return; } }
      if (event.target.name && event.target.name !== 'retireRequirement.id' && event.target.name !== 'supersede.id') adapter.setPending(event.target.name,event.target.value);
    });
    listen(form,'submit', async event => {
      event.preventDefault();
      if (['deliveryDetails','commercialBasis','technicalDetails','exception','transportEvidence','removeLink'].includes(form.dataset.section)) {
        if (form.dataset.section === 'removeLink' && !window.confirm('Remove this typed link? The linked records will remain.')) return;
        for (const element of form.elements) if (element.name) adapter.setPending(element.name, element.value);
      }
      if (Object.hasOwn(detailEditors, form.dataset.section)) {
        const section = form.dataset.section; const selected = scope.getElementById(detailEditors[section][0]).value; const previous = adapter.snapshot().pending[`${section}.id`];
        if (!selected || (previous && previous !== selected)) { status.textContent = 'The selected record is no longer available. Your input was kept.'; return; }
        if (section === 'retireOwnership' && !window.confirm('Retire this ownership record? Its references and history will remain.')) return;
        form.elements.namedItem(`${section}.id`).value = selected;
      }
      if (Object.hasOwn(detailEditors, form.dataset.section) || form.dataset.section === 'technicalApplicability') for (const element of form.elements) if (element.name) adapter.setPending(element.name, element.value);
      if (form.dataset.section === 'intention') for (const element of form.elements) if (element.name) adapter.setPending(element.name,element.value);
      if (form.dataset.section === 'editEvidence') {const selected=scope.getElementById('edit-evidence-select').value;if(adapter.snapshot().pending['editEvidence.id'] && adapter.snapshot().pending['editEvidence.id']!==selected){status.textContent='The selected evidence is no longer available. Your input was kept.';return;}for(const element of form.elements) if(element.name) adapter.setPending(element.name,element.value);}
      if (form.dataset.section === 'revoke') {const selected=form.elements.namedItem('revoke.acceptance').value;const prior=adapter.snapshot().pending['revoke.acceptance'];if(prior && prior!==selected){status.textContent='The selected acceptance is no longer available. Your reason was kept.';return;}}
      if (form.dataset.section === 'riskDetail') {const selected=scope.getElementById('risk-detail-select').value;const previous=adapter.snapshot().pending['riskDetail.id'];if(previous && previous !== selected) {status.textContent='The selected risk is no longer available. Your input was kept.';return;}form.elements.namedItem('riskDetail.id').value=selected;}
      if (['editInclusion','editTolerance'].includes(form.dataset.section)) {const name=form.dataset.section;const selected=scope.getElementById(name === 'editInclusion' ? 'disposition-inclusion' : 'tolerance-criterion').value;const state=adapter.snapshot();if (state.pending[`${name}.id`] && state.pending[`${name}.id`] !== selected) {status.textContent='The selected record is no longer available. Your input was kept.';return;}if (name === 'editInclusion') {const row=(state.document.scope?.inclusions ?? []).find(item=>item.id===selected);if (row?.disposition.kind === 'unresolved' && form.elements.namedItem('editInclusion.kind').value === 'linked' && !window.confirm('Replace the unresolved owner and condition with a linked disposition?')) return;}form.elements.namedItem(`${name}.id`).value=selected;}
      if (form.dataset.section === 'completeFollowup' && adapter.snapshot().pending['completeFollowup.id'] && adapter.snapshot().pending['completeFollowup.id'] !== form.elements.namedItem('completeFollowup.id').value) {status.textContent='The selected follow-up is no longer available.';return;}
      if (form.dataset.section === 'retireScope') {const selected=scope.getElementById('retire-scope-select').selectedOptions[0];const state=adapter.snapshot();if (!selected || (state.pending['retireScope.id'] && (state.pending['retireScope.id'] !== selected.dataset.id || state.pending['retireScope.type'] !== selected.dataset.type))) {status.textContent='The selected record is no longer available. Your reason was kept.';return;}if (!window.confirm('Retire the selected record? Its references and history will remain.')) return;form.elements.namedItem('retireScope.id').value=selected.dataset.id;form.elements.namedItem('retireScope.type').value=selected.dataset.type;}
      if (['consumerAdd','overrideAdd'].includes(form.dataset.section) && [...form.elements].some(element=>element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) {status.textContent='A selected ownership or system is no longer available. Your input was kept.';return;}
      if (['consumerRemove','overrideRemove'].includes(form.dataset.section)) {const selected=scope.getElementById(form.dataset.section === 'consumerRemove' ? 'consumer-remove-choice' : 'override-remove-choice').value;const [id,index]=selected.split(':');if(!id || index === undefined) return;const state=adapter.snapshot();if ((state.pending[`${form.dataset.section}.ownership`] && state.pending[`${form.dataset.section}.ownership`] !== id) || (state.pending[`${form.dataset.section}.index`] !== undefined && state.pending[`${form.dataset.section}.index`] !== index)) {status.textContent='The selected entry is no longer available. Your input was kept.';return;}if (!window.confirm('Remove this selected entry?')) return;form.elements.namedItem(`${form.dataset.section}.ownership`).value=id;form.elements.namedItem(`${form.dataset.section}.index`).value=index;}
      if (['consumerAdd','consumerRemove'].includes(form.dataset.section)) {const id=form.elements.namedItem(`${form.dataset.section}.ownership`).value;const record=(adapter.snapshot().document.technical?.ownership ?? []).find(item=>item.id===id);if(!record)return;let confirmed='';if(record.legacy?.refs?.consumers !== undefined && !record.legacy?.consumerSelectionEdited) {if(!window.confirm('The original consumer aliases shown above, including unresolved or repeated entries, will be replaced by selected systems in the projected contract. The original import stays unchanged. Continue?')) return;confirmed='yes';}form.elements.namedItem(`${form.dataset.section}.confirm`).value=confirmed;}
      if (['applicability','criterion','includeLink','promote','evidenceLink','importDisposition','changeDisposition'].includes(form.dataset.section) && [...form.elements].some(element=>element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) {status.textContent='A selected record is no longer available. Your input was kept.';return;}
      if (form.dataset.section === 'profile' && !window.confirm('Change the profile? Readiness checks will change, while existing records remain.')) return;
      if (['importDisposition','changeDisposition'].includes(form.dataset.section) && !window.confirm('Record this disposition? Review the referenced finding or change first.')) return;
      if (['object','transport','ownership'].includes(form.dataset.section) && [...form.elements].some(element => element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) { status.textContent='A selected technical record is no longer available. Your input was kept.'; return; }
      if (['field','golden'].includes(form.dataset.section) && adapter.snapshot().pending[`${form.dataset.section}.mapping`] && adapter.snapshot().pending[`${form.dataset.section}.mapping`] !== form.elements.namedItem(`${form.dataset.section}.mapping`).value) { status.textContent='The selected mapping is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'goldenValue') {const [id,index]=scope.getElementById('golden-value-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['goldenValue.mapping'] && state.pending['goldenValue.mapping'] !== id) || (state.pending['goldenValue.index'] !== undefined && state.pending['goldenValue.index'] !== index)) {status.textContent='The selected example is no longer available. Your input was kept.';return;}const action=form.elements.namedItem('goldenValue.action').value;const message=action === 'remove' ? 'Remove this example value and all its descendants? Removing an array item shifts later indexes.' : action === 'replace' ? 'Replace this example value and all its descendants with the selected type? This discards the existing value.' : 'Apply this example value change? Existing sibling values are preserved.';if (!window.confirm(message)) return;form.elements.namedItem('goldenValue.confirm').value='yes';form.elements.namedItem('goldenValue.mapping').value=id ?? '';form.elements.namedItem('goldenValue.index').value=index ?? '';}
      if (form.dataset.section === 'goldenRename') {const [id,index]=scope.getElementById('golden-rename-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['goldenRename.mapping'] && state.pending['goldenRename.mapping'] !== id) || (state.pending['goldenRename.index'] !== undefined && state.pending['goldenRename.index'] !== index)) {status.textContent='The selected example is no longer available. Your input was kept.';return;}form.elements.namedItem('goldenRename.mapping').value=id ?? '';form.elements.namedItem('goldenRename.index').value=index ?? '';}
      if (form.dataset.section === 'configEdit') {const [id,index]=scope.getElementById('config-edit-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['configEdit.mapping'] && state.pending['configEdit.mapping'] !== id) || (state.pending['configEdit.index'] !== undefined && state.pending['configEdit.index'] !== index)) {status.textContent='The selected transformation row is no longer available. Your input was kept.';return;}const row=(state.document.technical?.mappings ?? []).find(item=>item.id===id)?.fieldMappings[Number(index)];if (!row) return;let confirmed='';if(row.transformationType !== form.elements.namedItem('configEdit.mode').value) {if (!window.confirm('Replace the old transformation configuration? Hidden settings for that configuration will be discarded.')) return;confirmed='yes';}let rewrite='';if(row.transformationType === 'lookup' && form.elements.namedItem('configEdit.mode').value === 'lookup' && (row.transformationConfig?.lookupTable ?? '').trimStart().startsWith('{') && form.elements.namedItem('configEdit.lookup').value.split(/\r?\n/).some(Boolean)) {if(!window.confirm('Rewrite the inline lookup table with these entries? Unchanged nested values are preserved.')) return;rewrite='yes';}form.elements.namedItem('configEdit.rewrite').value=rewrite;form.elements.namedItem('configEdit.mapping').value=id;form.elements.namedItem('configEdit.index').value=index;form.elements.namedItem('configEdit.confirm').value=confirmed;}
      if (form.dataset.section === 'fieldEdit') { const [id,index]=scope.getElementById('field-edit-choice').value.split(':'); const state=adapter.snapshot(); if ((state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.mapping'] !== id) || (state.pending['fieldEdit.index'] !== undefined && state.pending['fieldEdit.index'] !== index)) { status.textContent='The selected field row is no longer available. Your input was kept.'; return; } form.elements.namedItem('fieldEdit.mapping').value=id ?? ''; form.elements.namedItem('fieldEdit.index').value=index ?? ''; }
      if (form.dataset.section === 'supersede' && adapter.snapshot().pending['supersede.id'] && adapter.snapshot().pending['supersede.id'] !== scope.getElementById('supersede-decision').value) { status.textContent='The selected decision is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'supersede' && !window.confirm('Supersede this decision with the replacement and preserve its history?')) return;
      if (form.dataset.section.startsWith('edit.')) { const name=form.dataset.section; const selected=scope.getElementById(`edit-${name.slice(5)}-select`).value; const old=adapter.snapshot().pending[`${name}.id`]; if (old && old !== selected) { status.textContent='The selected record is no longer available. Your text was kept.'; return; } form.elements.namedItem(`${name}.id`).value=selected; for (const element of form.elements) if (element.name) adapter.setPending(element.name,element.value); }
      if (form.dataset.section === 'condition') { const selected = scope.getElementById('condition-select').selectedOptions[0]; form.elements.namedItem('condition.acceptance').value = selected?.dataset.acceptance ?? ''; form.elements.namedItem('condition.id').value = selected?.dataset.condition ?? ''; }
      if (form.dataset.section === 'sharing') { const selected = scope.getElementById('sharing-record').selectedOptions[0];const state=adapter.snapshot();if (!selected || (state.pending['sharing.id'] && (state.pending['sharing.id'] !== selected.dataset.id || state.pending['sharing.type'] !== selected.dataset.type))) {status.textContent='The selected sharing record is no longer available. Your choice was kept.';return;} if (form.elements.namedItem('sharing.value').value === 'share' && !window.confirm('Allow this record to appear in external packages?')) return; form.elements.namedItem('sharing.type').value = selected?.dataset.type ?? ''; form.elements.namedItem('sharing.id').value = selected?.dataset.id ?? ''; }
      if (['contradiction','resolveContradiction','resolveAssumption'].includes(form.dataset.section) && [...form.elements].some(element => element.tagName === 'SELECT' && adapter.snapshot().pending[element.name] && adapter.snapshot().pending[element.name] !== element.value)) { status.textContent = 'A previously selected record is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'resolveAssumption' && !window.confirm('Record this assumption as the unknown resolution? This replaces any existing resolution; check readiness afterward.')) return;
      if (form.dataset.section === 'resolveContradiction' && !window.confirm('Resolve this contradiction by recording a new decision?')) return;
      if (form.dataset.section === 'resolveUnknown' && ['resolveUnknown.id','resolveUnknown.decision'].some(name => adapter.snapshot().pending[name] && adapter.snapshot().pending[name] !== form.elements.namedItem(name).value)) { status.textContent = 'The selected unknown or decision is no longer available. Your choices were kept.'; return; }
      if (form.dataset.section === 'retireRequirement' && adapter.snapshot().pending['retireRequirement.id'] && adapter.snapshot().pending['retireRequirement.id'] !== scope.getElementById('retire-requirement-select').value) { status.textContent = 'The selected requirement is no longer available. Your retirement reason was kept.'; return; }
      if (form.dataset.section === 'assumptionEdit' && adapter.snapshot().pending['assumptionEdit.id'] && adapter.snapshot().pending['assumptionEdit.id'] !== scope.getElementById('assumption-edit-select').value) { status.textContent = 'The selected assumption is no longer available. Your text was kept.'; return; }
      if (form.dataset.section === 'assumptionEdit') form.elements.namedItem('assumptionEdit.id').value = scope.getElementById('assumption-edit-select').value;
      if (form.dataset.section === 'retireRequirement' && !window.confirm('Retire this requirement? Its references remain, and a change request will be created.')) return;
      if (form.dataset.section === 'requirement') form.elements.namedItem('requirement.id').value = scope.getElementById('requirement-edit-select').value;
      if (['response','trace','testtrace','derived','condition','revoke','requirement','sharing','assumption','milestone','decision','decided','assumptionEdit','retireRequirement','unknown','resolveUnknown','supersede','contradiction','resolveContradiction','resolveAssumption','mappingCreate','field','fieldEdit','configEdit','goldenRename','goldenValue','golden','system','object','transport','ownership','promote','evidence','evidenceLink','importDisposition','changeDisposition','profile','outcome','inclusion','exclusion','criterion','commercial','applicability','followup','includeLink','option','constraint','dependency','risk','changeRequest','completeFollowup','retireScope','editInclusion','editTolerance','riskDetail','consumerAdd','consumerRemove','overrideAdd','overrideRemove'].includes(form.dataset.section)) for (const element of form.elements) if (element.name) adapter.setPending(element.name,element.value);
      const result = await adapter.applySection(form.dataset.section); if (!mounted) return;
      if (result.repairRequired) {readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-repair'));status.textContent='Review the repair panel. Your input was kept.';renderAuthoring();return;}
      if (!result.ok) { status.textContent = result.evidencePresent ? 'Review and explicitly clear the existing evidence before applying the edit. If it is not shown, check the server session. Your input was kept.' : adapter.snapshot().editUncertain ? 'Edit outcome is uncertain; the displayed draft and input were kept.' : adapter.snapshot().editConflict ? 'The server changed; your input was kept. Check the session before deciding what to discard.' : result.documentTooLarge ? 'This edit would make the formatted save exceed 5 MiB. The draft and input were kept. If you have a source file, retain it; use a smaller file prepared outside this workbench.' : form.dataset.section === 'goldenValue' ? 'The field was not changed. Check the action, type, path, and value; nested additions require an existing parent and the next array index. Your input was kept.' : form.dataset.section === 'configEdit' ? 'The transformation was not changed. Check lookup keys and value types; ambiguous inline tables cannot be rewritten. Your input was kept.' : 'The edit was not applied. Your input was kept.'; renderAuthoring(); return; }
      status.textContent = formatSuccessMessage('Edit applied. The engagement is unsaved.'); renderAuthoring();
    });
  }
  listen(acceptanceForm,'input', event => { if (event.target.name) adapter.setPending(event.target.name,event.target.value); });
  listen(acceptanceForm,'submit', async event => {
    event.preventDefault();
    for (const name of ['acceptance.baselineId', 'acceptance.supersedes']) { const pending = adapter.snapshot().pending[name]; const element = acceptanceForm.elements.namedItem(name); if (pending && element && pending !== element.value) { status.textContent = 'The selected baseline or acceptance is no longer available. Your input was kept.'; return; } }
    for (const element of acceptanceForm.elements) if (element.name) adapter.setPending(element.name,element.value);
    const result = await adapter.recordAcceptance(); if (!mounted) return;
    if (!result.ok) { status.textContent = adapter.snapshot().editUncertain ? 'Acceptance outcome is uncertain; input was kept.' : adapter.snapshot().editConflict ? 'The server changed; acceptance input was kept.' : 'Acceptance was not recorded. Apply other pending edits and retry.'; renderAuthoring(); return; }
    status.textContent = formatSuccessMessage('Acceptance recorded. The engagement is unsaved.'); acceptanceForm.reset(); renderAuthoring();
  });
  listen(scope.getElementById('create-baseline'),'click', async () => {
    const result = await adapter.createBaseline(); if (!mounted) return;
    if (!result.ok) { status.textContent = adapter.snapshot().editUncertain ? 'Baseline outcome is uncertain.' : adapter.snapshot().editConflict ? 'The server changed; check the session before deciding what to discard.' : 'Baseline was not created. Apply pending edits and retry.'; renderAuthoring(); return; }
    status.textContent = formatSuccessMessage('Baseline frozen. The engagement is unsaved.'); renderAuthoring();
  });
    }
    const designPanel=mountDesignAids(root,adapter);
    let last = adapter.snapshot();
    const unsubscribe = adapter.subscribe(next => {
      if (!mounted) return;
      const changed = next.revision !== last.revision || next.dirty !== last.dirty || next.blocked !== last.blocked;
      const pendingCleared = Object.keys(last.pending).length > 0 && Object.keys(next.pending).length === 0;
      last = next;
      render();
      if (changed || pendingCleared) renderAuthoring();
    });
    render();
    renderAuthoring();
    return { render: renderAuthoring, clear: clearAuthoring, clearBankSelection() { if (mounted) scope.getElementById('question-bank').value = ''; }, setQuestionBank(entries) { if (!mounted) return; questionBank = entries; const select = scope.getElementById('question-bank'); select.replaceChildren(new window.Option('Choose a bank question','')); for (const question of entries) select.append(new window.Option(`${question.path}: ${question.question}`,question.path)); }, unmount() { if (!mounted) return; mounted = false; designPanel.unmount(); unsubscribe(); clearDynamic(); for (const [element, type, handler] of listeners) element.removeEventListener(type, handler); for (const [button, handler] of buttonListeners) button.removeEventListener('click', handler); buttonListeners = []; } };
  }
  function mountDesignSuggestions(root,adapter){
    const document=root.ownerDocument,node=id=>root.querySelector('#design-suggest-'+id),mapping=()=>root.querySelector('#design-mapping')?.value ?? '';
    if(!node('panel')||!adapter.previewDesignSuggestions)return {unmount(){}};
    let mounted=true,serial=0,localBusy=false,lastContext='',fieldKey='',proposalKey='';const optIns=new Set(),selected=new Set(),listeners=[],fieldListeners=[],proposalListeners=[];
    const listen=(element,event,handler,collection=listeners)=>{element.addEventListener(event,handler);collection.push([element,event,handler]);};
    const remove=collection=>{for(const [element,event,handler] of collection.splice(0))element.removeEventListener(event,handler);};
    const text=(tag,value)=>{const element=document.createElement(tag);element.textContent=value;return element;};
    const message=value=>{if(mounted)node('message').textContent=value;};
    const context=()=>{const state=adapter.snapshot();return JSON.stringify([state.design?.activation,state.design?.snapshot,state.design?.catalogGeneration,state.design?.bindingsGeneration,mapping()]);};
    function reset(cancel=true){if(cancel)serial++;fieldKey='';proposalKey='';optIns.clear();selected.clear();remove(fieldListeners);remove(proposalListeners);node('fields').replaceChildren();node('proposals').replaceChildren();node('canonical').textContent='';node('digest').textContent='';node('diff').textContent='';node('diagnostics').replaceChildren();}
    function render(){
      if(!mounted)return;const state=adapter.snapshot(),review=state.suggestions ?? {},configured=review.configured===true,basis=context();
      if(lastContext&&lastContext!==basis){reset(false);message('The design context changed. Request a fresh preview; manual input was kept.');}lastContext=basis;
      node('controls').hidden=!configured;node('availability').textContent=configured?'Scripted mock (replay) is configured. Suggestions are advisory; review and accept explicitly.':'Suggestions are not configured. Manual editing remains available.';
      const disabled=!state.document||!!state.blocked||state.busy||localBusy||review.working;
      for(const id of ['preview','request','selection-preview','accept'])node(id).disabled=!configured||disabled;
      node('preview').disabled=!configured||disabled||!mapping();node('request').disabled=!configured||disabled||!review.dispatchReady;
      node('poll').disabled=!configured||!state.document||localBusy||review.working;
      node('cancel').disabled=node('poll').disabled||!review.attemptId;
      const preview=review.mappingId===mapping()?review.requestPreview:null;
      node('canonical').textContent=preview?.canonicalRequest ?? '';node('digest').textContent=preview?.requestDigest ?? '';
      if(preview){const next=JSON.stringify(preview.fields);if(fieldKey!==next){fieldKey=next;remove(fieldListeners);node('fields').replaceChildren();
        for(const field of preview.fields.filter(row=>row.enumAvailable)){
          const input=document.createElement('input');input.type='checkbox';input.id='design-suggest-optin-'+field.key;input.checked=optIns.has(field.key);
          const label=document.createElement('label');label.htmlFor=input.id;label.append(input,text('span',`Include ${field.key[0]==='s'?'source':'target'} enum values for ${field.path} (${field.key})`));
          listen(input,'change',()=>{if(input.checked)optIns.add(field.key);else optIns.delete(field.key);adapter.discardDesignSuggestions?.();message('Enum opt-in changed. Preview the exact request again before requesting suggestions.');render();},fieldListeners);node('fields').append(label);
        }
      }}
      const canReview=!!preview&&review.attemptRequestDigest===preview.requestDigest&&review.mappingId===mapping();
      const ready=review.result?.state==='ready'&&canReview,nextProposal=ready?JSON.stringify([review.attemptId,review.result.batchDigest]):'';
      if(proposalKey!==nextProposal){proposalKey=nextProposal;selected.clear();remove(proposalListeners);node('proposals').replaceChildren();
        if(ready){const paths=new Map(preview.fields.map(field=>[field.key,field.path]));for(const proposal of review.result.suggestions){
          const item=document.createElement('li'),input=document.createElement('input');input.type='checkbox';input.id='design-suggest-choice-'+proposal.suggestionId;input.checked=false;
          const label=document.createElement('label');label.htmlFor=input.id;label.append(input,text('span',`${proposal.suggestionId}: ${paths.get(proposal.sourceFieldKey) ?? proposal.sourceFieldKey} → ${paths.get(proposal.targetFieldKey) ?? proposal.targetFieldKey} (${proposal.transformationType})`));
          item.append(label,text('p',proposal.rationale));if(proposal.lookup)item.append(text('pre',JSON.stringify(proposal.lookup,null,2)));listen(input,'change',()=>{if(input.checked)selected.add(proposal.suggestionId);else selected.delete(proposal.suggestionId);adapter.invalidateDesignSuggestionSelection?.();render();},proposalListeners);node('proposals').append(item);
        }}
      }
      const selection=review.selectionPreview;
      node('selection-preview').disabled=!configured||disabled||!ready||!selected.size;
      node('diff').textContent=selection?JSON.stringify(selection.fieldMappings,null,2):'';node('diagnostics').replaceChildren();
      if(selection){for(const [side,label] of [['before','Before'],['after','After']]){const result=selection.diagnostics;node('diagnostics').append(text('h6',`${label} — omitted: ${result[side+'Omitted']}`));const list=document.createElement('ul');for(const row of result[side])list.append(text('li',`${row.severity}: ${row.message} Next: ${row.nextAction}`));if(!result[side].length)list.append(text('li','No advisory findings.'));node('diagnostics').append(list);}}
      node('accept').disabled=!configured||disabled||review.acceptBlocked||!selection||!node('reviewer').value.trim()||JSON.stringify([...(selection.suggestionIds ?? [])].sort())!==JSON.stringify([...selected].sort());
    }
    async function command(action,success){
      if(localBusy)return;const request=++serial,basis=context();localBusy=true;render();
      try{const result=await action();if(!mounted||request!==serial)return;
        if(!result?.ok){message(result?.needsEdits?'Apply or discard pending manual edits before acceptance.':result?.needsConfirmation?'Finish or cancel the pending save/import confirmation first.':result?.uncertain||result?.needsRecovery?'Acceptance is unresolved. Check status or use the ordinary session review; do not resubmit.':designNotice(result));return;}
        const review=adapter.snapshot().suggestions;
        if(review?.result?.state==='accepted'){message(result.needsCurrentReview?'Accepted history was found, but the server document changed. Check the server session and complete the ordinary review before continuing.':`Accepted at revision ${review.result.revision}. The displayed document is current.`);return;}
        if(basis!==context()){message('The design context changed. Request a fresh preview.');return;}
        if(result.recovered&&!review?.attemptRequestDigest){message('A previous attempt was recovered for polling or cancellation. Cancel it and request a fresh reviewed preview before acceptance.');return;}
        const outcome=review?.result;
        if(outcome?.state==='unavailable'){const reasons={deadline:'deadline reached',not_configured:'not configured',adapter_failure:'adapter failure',replay_entry_missing:'scripted entry missing',replay_entry_reused:'scripted entry already used'};message(`Suggestions unavailable: ${reasons[outcome.reason] ?? 'attempt unavailable'}. Manual editing remains available.`);return;}
        if(outcome?.state==='rejected'){const reasons={invalid_response:'invalid response',invalid_candidate:'invalid candidate',response_too_large:'response too large'};message(`Suggestions rejected: ${reasons[outcome.reason] ?? 'response refused'}. No edit was accepted.`);return;}
        if(outcome?.state==='cancelled'){message('Suggestions cancelled. No mapping edit was requested.');return;}
        if(outcome?.state==='stale'){message('Suggestions are stale because the design binding changed. Request a fresh preview.');return;}
        if(outcome?.state==='ready'&&!outcome.suggestions.length){message('The scripted mock returned no suggestions. Continue with manual editing.');return;}
        message(success);
      }catch{message('Suggestions are unavailable. Manual editing remains available.');}finally{if(mounted){localBusy=false;render();}}
    }
    listen(root.querySelector('#design-mapping'),'change',()=>{reset();adapter.discardDesignSuggestions?.();message('Mapping changed. Preview a fresh suggestion request.');render();});
    listen(node('preview'),'click',()=>command(()=>adapter.previewDesignSuggestions(mapping(),[...optIns]),'Review the exact request. Enum opt-ins apply only to the selected side.'));
    listen(node('request'),'click',()=>command(()=>adapter.requestDesignSuggestions(),'Scripted mock request started. Check suggestion status; no edit has been accepted.'));
    listen(node('poll'),'click',()=>command(()=>adapter.pollDesignSuggestions(), 'Suggestion status refreshed. Select proposals explicitly before previewing acceptance.'));
    listen(node('cancel'),'click',()=>command(()=>adapter.cancelDesignSuggestions(),'Suggestions cancelled or rejected; no mapping edit was requested.'));
    listen(node('selection-preview'),'click',()=>command(()=>adapter.previewDesignSuggestionSelection([...selected]),'Review the complete proposed mapping and advisory diagnostics before accepting.'));
    listen(node('accept'),'click',()=>command(()=>adapter.acceptDesignSuggestions(node('reviewer').value),'Acceptance recorded.'));
    listen(node('reviewer'),'input',render);
    const unsubscribe=adapter.subscribe(render);render();
    return {unmount(){if(!mounted)return;mounted=false;serial++;unsubscribe();remove(listeners);remove(fieldListeners);remove(proposalListeners);adapter.discardDesignSuggestions?.();}};
  }
  function mountDesignAids(root,adapter) {
    const document=root.ownerDocument;const node=id=>root.querySelector(`#design-${id}`);
    if(!node('aids') || !adapter.designDiagnostics)return {unmount(){}};
    let mounted=true,serial=0,draftBasis=null,lastContext='',bindingContext='',localBusy=false;
    const listeners=[],bindingListeners=[],draftListeners=[];let lastDraftPending=false,lastActivation=null;
    const context=()=>{const state=adapter.snapshot();return JSON.stringify([state.design?.activation,state.design?.snapshot,state.design?.catalogGeneration,state.design?.bindingsGeneration,!!state.design?.catalog]);};
    const selectedContext=()=>JSON.stringify([context(),node('mapping').value]);
    const listen=(element,type,handler,collection=listeners)=>{element.addEventListener(type,handler);collection.push([element,type,handler]);};
    const remove=collection=>{for(const [element,type,handler] of collection.splice(0))element.removeEventListener(type,handler);};
    const message=text=>{if(mounted)node('message').textContent=text;};
    function text(tag,value){const element=document.createElement(tag);element.textContent=value;return element;}
    function option(value,label){const element=text('option',label);element.value=value;return element;}
    function invalidate(cancel=true){if(cancel)serial++;draftBasis=null;remove(draftListeners);node('drafts').replaceChildren();node('diagnostics').replaceChildren();}
    function render(){
      if(!mounted)return;const state=adapter.snapshot(),design=state.design;
      const activation=JSON.stringify(design?.activation ?? null),draftPending=Object.keys(state.pending ?? {}).some(key=>key.startsWith('designDraft.'));
      if(lastActivation!==null && lastActivation!==activation){draftBasis=null;remove(draftListeners);for(const id of ['draft-name','draft-input','draft-expected','review-role','review-statement','catalog-file'])node(id).value='';}
      else if(draftBasis && lastDraftPending && !draftPending && !localBusy){draftBasis=null;for(const id of ['draft-name','draft-input','draft-expected'])node(id).value='';}
      lastActivation=activation;lastDraftPending=draftPending;
      if(lastContext!==context()){if(lastContext){invalidate(false);message('The design context changed. Existing typed input was kept; request a fresh preview.');}lastContext=context();}
      const selected=node('mapping').value;const ids=(state.document?.technical?.mappings ?? []).filter(row=>row.status==='active').map(row=>row.id);
      node('mapping').replaceChildren(option('','Choose a mapping'),...ids.map(id=>option(id,id)));node('mapping').value=ids.includes(selected)?selected:'';
      const disabled=!state.document || !!state.blocked || state.busy || localBusy;
      for(const id of ['catalog-import','catalog-clear','catalog-bind','diagnostics-run','drafts-run','draft-add','review-record'])node(id).disabled=disabled;
      node('catalog-bind').disabled=disabled || !design?.catalog;
      node('catalog-state').textContent=design?.catalog?`Confirmed session catalog: ${design.catalog.label}. Origin: ${design.catalog.origin}. ${design.catalog.origin==='operator_supplied'?'Operator-supplied catalog may contain customer-specific fields. ':''}Choices are ephemeral.`:'Catalog choices are unknown. Import catalog to use catalog-dependent aids. Catalog-independent diagnostics and manual editing remain available.';
      const key=JSON.stringify([design?.activation,design?.catalogGeneration,design?.bindingsGeneration,!!design?.catalog,design?.bindings,state.document?.technical?.objects]);
      if(bindingContext!==key){bindingContext=key;remove(bindingListeners);node('bindings').replaceChildren();
        if(design?.catalog){
          const proposals=proposeDesignBindings(state.document,design.catalog);
          const catalog=design.catalog;
          for(const [index,proposal] of proposals.entries()){
            const label=text('label',`Catalog object for ${proposal.objectId}${proposal.candidates.length>1?' — ambiguous; choose explicitly':''}`);
            const select=document.createElement('select');select.id=`design-binding-${index}`;label.htmlFor=select.id;
            select.append(option('','Unbound'));
            const choices=catalog.systems.flatMap(system=>system.objects.map(object=>({system,object})));
            for(const {system,object} of choices)select.append(option(JSON.stringify({systemKey:system.systemKey,objectKey:object.objectKey}),`${system.label} / ${object.objectKey} (${object.apiObject})`));
            const bound=design.bindings?.[proposal.objectId];select.value=bound?JSON.stringify(bound):design.bindingsConfirmed?'':proposal.candidates.length===1?JSON.stringify(proposal.candidates[0]):'';
            select.dataset.objectId=proposal.objectId;
            node('bindings').append(label,select);
            const preview=text('pre','');const refresh=()=>{const value=choices.find(({system,object})=>JSON.stringify({systemKey:system.systemKey,objectKey:object.objectKey})===select.value);preview.textContent=value?value.object.fields.map(field=>`${field.path}: ${field.type}`).join('\n'):'';};
            listen(select,'change',refresh,bindingListeners);refresh();node('bindings').append(preview);
          }
        }
      }
    }
    async function command(action,success,{selection=false}={}){
      if(localBusy)return;const request=++serial,basis=selection?selectedContext():context();localBusy=true;render();
      try{const result=await action();if(!mounted || request!==serial)return;
        if(!result.ok){message(designNotice(result));return;}
        // Tracked catalog/review commands deliberately change context themselves.
        if(selection && basis!==selectedContext()){message(designNotice({stale:true}));return;}
        success(result);
      }catch{message(designNotice({code:'design_result_unavailable'}));}
      finally{if(mounted){localBusy=false;render();}}
    }
    listen(node('catalog-import'),'click',async()=>{
      const file=node('catalog-file').files?.[0];if(!file){message('Choose a catalog file first.');return;}
      if(file.size>2*1024*1024){message(designNotice({error:'catalog_too_large'}));return;}
      const basis=context();const request=++serial;let bytes;try{bytes=new Uint8Array(await file.arrayBuffer());}catch{message(designNotice({error:'invalid_catalog'}));return;}
      if(!mounted || request!==serial || basis!==context()){message(designNotice({stale:true}));return;}
      await command(()=>adapter.importDesignCatalog(bytes),()=>message('Catalog imported into this session only. Review bindings before applying them.'));
    });
    listen(node('catalog-clear'),'click',()=>command(()=>adapter.clearDesignCatalog(),()=>message('Session catalog cleared. Manual editing remains available.')));
    listen(node('catalog-bind'),'click',()=>{
      const bindings=Object.create(null);
      for(const select of node('bindings').children)if(select.tagName==='SELECT' && select.value)bindings[select.dataset.objectId]=JSON.parse(select.value);
      return command(()=>adapter.bindDesignCatalog(bindings),()=>message('Reviewed bindings applied to this session only.'));
    });
    listen(node('diagnostics-run'),'click',()=>command(()=>adapter.designDiagnostics(),result=>{
      node('diagnostics').replaceChildren(...result.diagnostics.map(row=>text('li',`${row.severity}: ${row.code} — ${row.message} Next: ${row.nextAction}`)));
      message(`Advisory diagnostics refreshed. Omitted: ${result.omitted}.`);
    }));
    listen(node('mapping'),'change',()=>{invalidate();message('Mapping selection changed. Request a fresh draft preview.');});
    listen(node('drafts-run'),'click',()=>{
      const mappingId=node('mapping').value;if(!mappingId){message('Choose a mapping first.');return;}
      return command(()=>adapter.designDrafts(mappingId),result=>{
        node('drafts').replaceChildren();remove(draftListeners);
        if(!result.drafts.length){message('No draft inputs are available. The existing worker limit is ten golden cases. Manual editing remains available.');return;}
        const basis=selectedContext();
        for(const draft of result.drafts){const item=text('li',`${draft.draftId}: ${draft.reason}`);const preview=text('pre',JSON.stringify(draft.input,null,2));const button=text('button','Edit this draft');button.type='button';
          listen(button,'click',()=>{
            if(!mounted || basis!==selectedContext()){message(designNotice({stale:true}));return;}
            if(node('draft-input').value || node('draft-expected').value){message('Discard the existing draft editor explicitly before choosing another draft.');return;}
            node('draft-input').value=JSON.stringify(draft.input,null,2);node('draft-name').value=draft.draftId;node('draft-expected').value='';draftBasis={context:basis,snapshot:structuredClone(adapter.snapshot().design.snapshot),mappingId};
            for(const id of ['draft-name','draft-input','draft-expected'])adapter.setPending?.(`designDraft.${id.slice(6)}`,node(id).value); message('Review the complete input and enter expected JSON yourself before adding.');
          },draftListeners);item.append(preview,button);node('drafts').append(item);}
      },{selection:true});
    });
    for(const id of ['draft-name','draft-input','draft-expected'])listen(node(id),'input',()=>{if(draftBasis)adapter.setPending?.(`designDraft.${id.slice(6)}`,node(id).value);});
    listen(node('draft-discard'),'click',()=>{draftBasis=null;for(const id of ['draft-name','draft-input','draft-expected'])node(id).value='';adapter.discardDesignDraft?.();message('Draft preview discarded.');});
    listen(node('draft-add'),'click',()=>{
      if(!draftBasis || draftBasis.context!==selectedContext()){message(designNotice({stale:true}));return;}
      const basis=draftBasis;
      const submitted=['draft-name','draft-input','draft-expected'].map(id=>node(id).value);
      return command(()=>adapter.addDesignDraft(basis.mappingId,...submitted,basis.snapshot),()=>{draftBasis=null;if(['draft-name','draft-input','draft-expected'].some((id,index)=>node(id).value!==submitted[index])){message('Example added. Newer typed input was kept; request a fresh preview before another insertion.');return;}for(const id of ['draft-name','draft-input','draft-expected'])node(id).value='';message('Reviewed example added through the manual edit route. The engagement is unsaved.');});
    });
    listen(node('review-record'),'click',()=>command(()=>adapter.reviewDesignTests(node('mapping').value,node('review-role').value,node('review-statement').value),()=>message('Operator-recorded synthetic test review added. Session checks are preserved; this does not authenticate the reviewer.')));
    const suggestionPanel=mountDesignSuggestions(root,adapter);
    const unsubscribe=adapter.subscribe(render);render();
    return {unmount(){if(!mounted)return;mounted=false;serial++;suggestionPanel.unmount();unsubscribe();remove(listeners);remove(bindingListeners);remove(draftListeners);adapter.endDesignActivation?.();}};
  }
  return { mount, mountDesignAids, mountDesignSuggestions, proposeDesignBindings, designNotice };
}));
