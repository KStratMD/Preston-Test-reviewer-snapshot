/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchPracticeAdapter = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const freeze = value => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) freeze(child); } return value; };
  const copy = value => structuredClone(value);
  const coreD = { 'd-orientation':'shared', 'd-profile-comparison':'shared', 'd-discovery':'discovery', 'd-scope-delivery':'discovery', 'd-landscape':'technical', 'd-mappings':'technical', 'd-handoff':'technical', 'd-import':'technical', 'd-review':'reviewer', 'd-capstone-discovery':'discovery', 'd-capstone-technical':'technical', 'd-capstone-combined':'combined' };
  const optionalD = { 'd-optional-ai':'simulation', 'd-optional-connectors':'simulation', 'd-optional-customer':'practice', 'd-optional-reconciliation':'simulation', 'd-optional-workflow':'simulation', 'd-maintainer-v1':'simulation' };
  const contextKeys = ['title', 'customerRef', 'purpose', 'responsibleStaffRole', 'deliveryProcess', 'currentProcess'];
  const fieldEditors = {
    followupEdit: ['follow_up', ['ownerRole', 'condition']],
    assumptionEdit: ['assumption', ['ownerRole', 'condition', 'reviewable']],
    unknownEdit: ['unknown', ['ownerRole', 'resolutionCondition', 'critical', 'blocks']],
    systemAuth: ['system', ['authModel']],
    ruleEdit: ['rule', ['description']],
    objectKeys: ['object', ['keyFields']],
    securityEdit: ['security_requirement', ['statement']],
    deliverableRole: ['deliverable', ['title', 'responsibleRole']],
    milestoneTarget: ['milestone', ['target']],
    riskDisposition: ['risk', ['statement', 'disposition']],
    transportEdit: ['transport', ['product']],
    mappingDelivery: ['mapping', ['selectedForDelivery']],
    criterionDelivery: ['acceptance_criterion', ['deliverableId']],
  };
  const dSections = new Set(['technical', 'system', 'object', 'transport', 'ownership', 'fieldEdit', 'configEdit', 'profile', 'condition', 'revoke', 'testtrace', 'importDisposition', 'supersede']);
  const editable = { 'edit.option':['option','statement'], 'edit.constraint':['constraint','statement'], 'edit.dependency':['dependency','statement'], 'edit.risk':['risk','statement'], 'edit.outcome':['outcome','statement'], 'edit.inclusion':['inclusion','statement'], 'edit.exclusion':['exclusion','statement'], 'edit.criterion':['acceptance_criterion','statement'], 'edit.response':['response','text'], 'edit.deliverable':['deliverable','title'], 'edit.milestone':['milestone','title'] };
  const sections = new Set(['discovery', 'question', 'response', 'contradiction', 'resolveContradiction', 'promote', 'outcome', 'exclusion', 'inclusion', 'criterion', 'commercial', 'delivery', 'intention', 'decision', 'scope', 'deliverable', 'trace', 'derived', 'evidence', 'evidenceLink', 'sharing', 'requirement', 'assumption', 'unknown', 'resolveAssumption', 'resolveUnknown', 'option', 'constraint', 'dependency', 'risk', 'milestone', 'followup', 'includeLink', 'applicability', 'retireRequirement', 'retireScope', 'changeRequest', 'changeDisposition', 'completeFollowup', 'editInclusion', 'editTolerance', 'riskDetail', 'assumptionEdit', 'editEvidence']);
  for (const section of ['systemAuth', 'ruleEdit', 'objectKeys', 'securityEdit', 'transportEdit', 'mappingDelivery', 'goldenRename', 'technicalDetails', 'exception', 'transportEvidence', 'technicalApplicability', 'retireOwnership']) dSections.add(section);
  for (const section of ['followupEdit', 'unknownEdit', 'deliverableRole', 'milestoneTarget', 'riskDisposition', 'criterionDelivery', 'deliveryDetails', 'commercialBasis', 'removeLink']) sections.add(section);
  function create({ token, sessionId, initial, transport }) {
    const s = initial?.session;
    const optional = !!s && own(optionalD, s.scenarioId) && s.path === (s.scenarioId === 'd-maintainer-v1' ? 'maintainer' : 'optional') && initial.lesson?.mode === optionalD[s.scenarioId] && s.mode === undefined;
    const d2 = !!s && ((own(coreD, s.scenarioId) && coreD[s.scenarioId] === s.path) || optional) && s.scenarioVersion === 1 && ['scenarioSchemaVersion', 'practiceSchemaVersion', 'curriculumVersion', 'graderVersion'].every(key => s[key] === 2) && initial.lesson?.scenarioId === s.scenarioId && initial.lesson.scenarioVersion === s.scenarioVersion;
    const c1 = s?.scenarioId === 'order-to-cash-discovery' && s.path === 'discovery';
    if (typeof token !== 'string' || !token || typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId) || typeof transport !== 'function' || s?.sessionId !== sessionId || (!c1 && !d2) || (s.mode !== undefined && s.mode !== 'playground') || initial.lesson?.path !== s.path || !initial.document || !Number.isSafeInteger(s.revision) || !Number.isSafeInteger(s.epoch) || initial.document.revision?.number !== s.revision) throw new Error('Invalid practice session');
    let credential = sessionId; let launchToken = token; let disposed = false; let generation = 0;
    let session = copy(initial.session); let document = copy(initial.document); let readiness = copy(initial.readiness ?? null);
    const visible = copy(initial.lesson.visible ?? {}); const listeners = new Set(); let pending = {}; let pendingVersions = {}; let pendingVersion = 0; let busy = false; let blocked = null;
    const containsCredential = value => { const serialized = JSON.stringify(value); return [credential, launchToken].some(secret => secret && serialized?.includes(secret)); };
    function snapshot() {
      const sensitive = containsCredential([document, readiness, pending]);
      return freeze(copy({ document: sensitive ? null : document, readiness: sensitive ? null : readiness, technicalChecks: null, contractValidation: null, revision: session?.revision ?? null, dirty: !!session?.dirty, pending: sensitive ? {} : pending, pendingVersion, busy, blocked: sensitive ? 'uncertain' : blocked, editUncertain: sensitive || blocked === 'uncertain', editConflict: blocked === 'conflict', message: sensitive ? 'A credential cannot be displayed. Restart practice.' : blocked ? 'Practice state needs review before further changes.' : '' }));
    }
    function publish() { for (const listener of [...listeners]) { if (disposed) break; listener(snapshot()); } }
    const can = name => Array.isArray(visible.commands) && visible.commands.includes(name);
    async function mutate(action, edit, consumed = {}, extra = {}) {
      if (disposed || busy || blocked || containsCredential([document, readiness, pending]) || !can(action === 'baseline' ? 'baseline' : action === 'acceptance' ? 'acceptance' : 'edit')) return { ok: false };
      const captured = { id: credential, revision: session.revision, epoch: session.epoch, generation, pendingVersions: { ...pendingVersions } };
      busy = true; publish();
      if (disposed || generation !== captured.generation) return { ok: false, stale: true };
      let response;
      try {
        response = await transport(`/api/practice/sessions/${captured.id}/${action}`, { method: 'POST', headers: { 'X-Practice-Token': launchToken, 'X-Practice-Session': captured.id, 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: captured.revision, expectedEpoch: captured.epoch, ...(edit ? { edit } : {}), ...extra }) });
      } catch {
        if (!disposed && generation === captured.generation) { blocked = 'uncertain'; busy = false; publish(); }
        return { ok: false };
      }
      if (disposed || generation !== captured.generation || credential !== captured.id || session.revision !== captured.revision || session.epoch !== captured.epoch) return { ok: false, stale: true };
      const body = response?.body; const next = body?.session;
      if (!response?.ok || !body?.ok) {
        if (response?.status === 409 && body?.error !== 'compute_busy') blocked = 'conflict';
        else if (!response || response.status === 408 || response.status >= 500 || response.ok) blocked = 'uncertain';
        busy = false; publish(); return { ok: false, ...(response?.status ? { status: response.status } : {}), ...(action === 'acceptance' && typeof body?.error === 'string' ? { error: body.error } : {}), ...(action === 'acceptance' && (body?.actualAudience === 'internal_full' || body?.actualAudience === 'external_review') ? { actualAudience: body.actualAudience } : {}) };
      }
      if (!next || next.sessionId !== captured.id || next.scenarioId !== session.scenarioId || next.path !== session.path || next.mode !== session.mode || (d2 && (next.scenarioVersion !== session.scenarioVersion || ['scenarioSchemaVersion', 'practiceSchemaVersion', 'curriculumVersion', 'graderVersion'].some(key => next[key] !== 2))) || next.revision !== captured.revision + 1 || next.epoch !== captured.epoch + 1 || !body.document || body.document.revision?.number !== next.revision || !body.readiness || containsCredential([body.document, body.readiness])) {
        blocked = 'uncertain'; busy = false; publish(); return { ok: false, stale: true };
      }
      session = copy(next); document = copy(body.document); readiness = copy(body.readiness);
      const bindings = [['intention.capability','intention.'], ['editEvidence.id','editEvidence.'], ...[...Object.keys(fieldEditors), 'retireOwnership', 'technicalApplicability'].map(section => [`${section}.${section === 'technicalApplicability' ? 'section' : 'id'}`, `${section}.`])];
      const retained = new Set(bindings.filter(([key, prefix]) => own(consumed, key) && Object.keys(pending).some(other => other.startsWith(prefix) && other !== key && pendingVersions[other] !== captured.pendingVersions[other])).map(([key]) => key));
      // The sharing record and choice are one draft, judged by value: clear it only when all three still equal what
      // was saved (even if the user moved it away and back), and otherwise keep all three so the choice stays bound to its record.
      const sharingSaved = own(consumed, 'sharing.id'); const sharingSame = sharingSaved && ['sharing.type', 'sharing.id', 'sharing.value'].every(key => pending[key] === consumed[key]);
      for (const key of Object.keys(consumed)) if (sharingSaved && key.startsWith('sharing.') ? sharingSame : !retained.has(key) && pendingVersions[key] === captured.pendingVersions[key]) { delete pending[key]; delete pendingVersions[key]; }
      busy = false; publish(); return { ok: true };
    }
    function applySection(section, sourcePending) {
      if (disposed || (!sections.has(section) && !own(editable, section) && section !== 'decided' && !(d2 && (dSections.has(section) || section === 'edit.system'))) || (section === 'intention' && !visible.capabilityIntentions)) return Promise.resolve({ ok: false });
      const patch = Object.fromEntries(Object.entries(sourcePending ?? pending).filter(([key]) => key.startsWith(`${section}.`)));
      const current = { document }; let edit;
      if (d2) {
        if (section === 'profile' && ['business_only', 'integration_design'].includes(patch['profile.value'])) edit = { op: 'set_profile', profile: patch['profile.value'] };
        if (section === 'technical' && own(patch, 'technical.operatingNotes')) edit = { op: 'set_technical_fields', patch: { operatingNotes: patch['technical.operatingNotes'] } };
        if (section === 'system' && patch['system.vendor']?.trim()) edit = { op: 'add_record', type: 'system', record: { vendor: patch['system.vendor'], ...(patch['system.role'] ? { role: patch['system.role'] } : {}), ...(patch['system.auth'] ? { authModel: patch['system.auth'] } : {}) } };
        if (section === 'edit.system' && patch['edit.system.id'] && own(patch, 'edit.system.value')) edit = { op: 'update_record', type: 'system', id: patch['edit.system.id'], patch: { vendor: patch['edit.system.value'] } };
        if (section === 'object' && patch['object.system'] && patch['object.name']?.trim()) edit = { op: 'add_record', type: 'object', record: { systemId: patch['object.system'], apiObject: patch['object.name'], keyFields: (patch['object.keys'] || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean) } };
        if (section === 'transport' && patch['transport.from'] && patch['transport.to'] && ['existing_vendor_connector','partner_product','customer_built','ipaas','squire'].includes(patch['transport.owner']) && ['observe_and_propose','observe_reconcile_apply','own_transport'].includes(patch['transport.role'])) edit = { op: 'add_record', type: 'transport', record: { fromSystemId: patch['transport.from'], toSystemId: patch['transport.to'], owner: patch['transport.owner'], ...(patch['transport.product'] ? { product: patch['transport.product'] } : {}), squireRole: patch['transport.role'] } };
        if (section === 'ownership' && patch['ownership.object'] && patch['ownership.owner'] && ['source_wins','target_wins','reject_with_alert','merge_field_level','queue_for_human'].includes(patch['ownership.policy'])) edit = { op: 'add_record', type: 'ownership', record: { objectId: patch['ownership.object'], ownerSystemId: patch['ownership.owner'], consumerSystemIds: patch['ownership.consumer'] ? [patch['ownership.consumer']] : [], conflictPolicy: patch['ownership.policy'], fieldOverrides: [] } };
        if (section === 'condition' && ['condition.acceptance','condition.id','condition.statement'].every(key => patch[key]?.trim())) edit = { op: 'disposition_condition', acceptanceId: patch['condition.acceptance'], conditionId: patch['condition.id'], statement: patch['condition.statement'] };
        if (section === 'revoke' && patch['revoke.acceptance'] && patch['revoke.reason']?.trim()) edit = { op: 'revoke_acceptance', acceptanceId: patch['revoke.acceptance'], reason: patch['revoke.reason'] };
        if (section === 'testtrace' && patch['testtrace.requirement'] && patch['testtrace.mapping']) edit = { op: 'add_link', kind: 'tested_by', from: { type: 'requirement', id: patch['testtrace.requirement'] }, to: { type: 'mapping', id: patch['testtrace.mapping'] } };
        if (section === 'importDisposition' && patch['importDisposition.id'] && patch['importDisposition.statement']?.trim()) edit = { op: 'disposition_import_findings', attachmentId: patch['importDisposition.id'], statement: patch['importDisposition.statement'] };
        if (section === 'supersede' && ['supersede.id','supersede.statement','supersede.rationale','supersede.role'].every(key => patch[key]?.trim())) edit = { op: 'supersede_decision', decisionId: patch['supersede.id'], decision: { statement: patch['supersede.statement'], rationale: patch['supersede.rationale'], responsibleRole: patch['supersede.role'], ...(patch['supersede.value'] ? { selectedValue: patch['supersede.value'] } : {}) } };
        const mapping = (document.technical?.mappings || []).find(item => item.id === patch[`${section}.mapping`]);
        const index = Number(patch[`${section}.index`]);
        if (section === 'goldenRename' && mapping && /^(0|[1-9]\d*)$/.test(patch['goldenRename.index'] || '') && Number.isSafeInteger(index) && mapping.goldenCases[index] && patch['goldenRename.name']?.trim() && patch['goldenRename.name'].length <= 20000) {
          const cases = copy(mapping.goldenCases); cases[index].name = patch['goldenRename.name'];
          edit = {op:'update_record', type:'mapping', id:mapping.id, patch:{goldenCases:cases}};
        }
        if (mapping && /^(0|[1-9]\d*)$/.test(patch[`${section}.index`] || '') && Number.isSafeInteger(index) && mapping.fieldMappings[index]) {
          const rows = copy(mapping.fieldMappings); const row = rows[index];
          if (section === 'fieldEdit' && patch['fieldEdit.source']?.trim() && patch['fieldEdit.target']?.trim()) {
            row.sourceField = patch['fieldEdit.source']; row.targetField = patch['fieldEdit.target'];
            edit = { op: 'update_record', type: 'mapping', id: mapping.id, patch: { fieldMappings: rows } };
          }
          if (section === 'configEdit' && ['direct','lookup','calculation','concatenation'].includes(patch['configEdit.mode'])) {
            const type = patch['configEdit.mode']; const same = row.transformationType === type;
            let valid = same || patch['configEdit.confirm'] === 'yes';
            const config = same ? { ...row.transformationConfig, type } : { type };
            if (type === 'calculation') { config.expression = patch['configEdit.expression']; valid = valid && !!config.expression?.trim(); }
            if (type === 'concatenation') { config.fields = (patch['configEdit.parts'] || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean); config.separator = patch['configEdit.separator'] || ''; valid = valid && config.fields.length > 0; }
            if (type === 'lookup') {
              const inline = typeof config.lookupTable === 'string' && config.lookupTable.trimStart().startsWith('{');
              // Rewriting embedded JSON requires the existing explicit shared-view confirmation.
              let values;
              try { values = inline ? JSON.parse(config.lookupTable) : { ...config.mappings }; } catch { valid = false; }
              if (!values || typeof values !== 'object' || Array.isArray(values)) valid = false;
              const seen = new Set(); const entries = (patch['configEdit.lookup'] || '').split(/\r?\n/).filter(Boolean);
              for (const entry of entries) {
                const position = entry.indexOf('='); const key = entry.slice(0, position); const value = entry.slice(position + 1);
                if (position < 1 || ['__proto__','constructor','prototype'].includes(key) || seen.has(key) || (values && own(values, key) && typeof values[key] !== 'string')) { valid = false; break; }
                seen.add(key); if (values) values[key] = value;
              }
              if (!same && !entries.length) valid = false;
              if (inline && entries.length && patch['configEdit.rewrite'] !== 'yes') valid = false;
              if (valid) { if (inline) config.lookupTable = JSON.stringify(values); else { config.lookupTable = config.lookupTable || 'inline'; config.mappings = values; } }
            }
            if (valid) { row.transformationType = type; if (type === 'direct') { if (!same) delete row.transformationConfig; } else row.transformationConfig = config; edit = { op: 'update_record', type: 'mapping', id: mapping.id, patch: { fieldMappings: rows } }; }
          }
        }
      }
      if (own(editable, section) && patch[`${section}.id`] && own(patch, `${section}.value`)) edit = { op: 'update_record', type: editable[section][0], id: patch[`${section}.id`], patch: { [editable[section][1]]: patch[`${section}.value`] } };
      if (section === 'decided' && patch['decided.requirement'] && patch['decided.decision']) edit = { op: 'add_link', kind: 'decided_by', from: { type: 'requirement', id: patch['decided.requirement'] }, to: { type: 'decision', id: patch['decided.decision'] } };
      if (section === 'riskDetail' && patch['riskDetail.id'] && ['low','medium','high'].includes(patch['riskDetail.severity'])) {const prior=(current?.document.scope?.risks ?? []).find(item=>item.id===patch['riskDetail.id']);if(prior) {const value=patch['riskDetail.mitigation'] ?? '';const change=value !== (prior.mitigation ?? '');edit={op:'update_record',type:'risk',id:prior.id,patch:{severity:patch['riskDetail.severity'],...(change && value ? {mitigation:value} : {})},...(change && !value ? {clear:['mitigation']} : {})};}}
      if (section === 'editInclusion' && patch['editInclusion.id'] && ['linked','unresolved'].includes(patch['editInclusion.kind']) && (patch['editInclusion.kind'] === 'linked' || (patch['editInclusion.owner']?.trim() && patch['editInclusion.condition']?.trim()))) edit={op:'update_record',type:'inclusion',id:patch['editInclusion.id'],patch:{disposition:patch['editInclusion.kind'] === 'linked' ? {kind:'linked'} : {kind:'unresolved',ownerRole:patch['editInclusion.owner'],condition:patch['editInclusion.condition']}}};
      if (section === 'editTolerance' && patch['editTolerance.id'] && ['yes','no'].includes(patch['editTolerance.required'])) {const prior=(current?.document.delivery?.acceptanceCriteria ?? []).find(item=>item.id === patch['editTolerance.id']);const value=patch['editTolerance.value'] ?? '';edit={op:'update_record',type:'acceptance_criterion',id:patch['editTolerance.id'],patch:{tolerance:{required:patch['editTolerance.required'] === 'yes',...(value || prior?.tolerance?.value === '' ? {value} : {})}}};}
      if (section === 'completeFollowup' && patch['completeFollowup.id']) edit={op:'update_record',type:'follow_up',id:patch['completeFollowup.id'],patch:{state:'done'}};
      if (section === 'retireScope' && ['outcome','inclusion','exclusion','acceptance_criterion','option','constraint','dependency','risk'].includes(patch['retireScope.type']) && patch['retireScope.id'] && patch['retireScope.reason']?.trim()) edit={op:'retire_record',type:patch['retireScope.type'],id:patch['retireScope.id'],reason:patch['retireScope.reason']};
      if (section === 'changeRequest' && patch['changeRequest.statement']?.trim()) edit={op:'add_record',type:'change_request',record:{statement:patch['changeRequest.statement'],state:'open'}};
      if (['option','constraint','dependency'].includes(section) && patch[`${section}.statement`]?.trim()) edit={op:'add_record',type:section,record:{statement:patch[`${section}.statement`]}};
      if (section === 'risk' && patch['risk.statement']?.trim() && ['low','medium','high'].includes(patch['risk.severity'])) edit={op:'add_record',type:'risk',record:{statement:patch['risk.statement'],severity:patch['risk.severity'],...(patch['risk.mitigation'] ? {mitigation:patch['risk.mitigation']} : {})}};
      if (section === 'outcome' && patch['outcome.statement']?.trim()) edit={op:'add_record',type:'outcome',record:{statement:patch['outcome.statement'],shareable:false}};
      if (section === 'exclusion' && patch['exclusion.statement']?.trim()) edit={op:'add_record',type:'exclusion',record:{statement:patch['exclusion.statement'],shareable:false}};
      if (section === 'inclusion' && patch['inclusion.statement']?.trim() && ['linked','unresolved'].includes(patch['inclusion.kind']) && (patch['inclusion.kind'] === 'linked' || (patch['inclusion.owner']?.trim() && patch['inclusion.condition']?.trim()))) edit={op:'add_record',type:'inclusion',record:{statement:patch['inclusion.statement'],shareable:false,disposition:patch['inclusion.kind'] === 'linked' ? {kind:'linked'} : {kind:'unresolved',ownerRole:patch['inclusion.owner'],condition:patch['inclusion.condition']}}};
      if (section === 'criterion' && patch['criterion.statement']?.trim() && ['yes','no'].includes(patch['criterion.required'])) edit={op:'add_record',type:'acceptance_criterion',record:{statement:patch['criterion.statement'],...(patch['criterion.deliverable'] ? {deliverableId:patch['criterion.deliverable']} : {}),tolerance:{required:patch['criterion.required'] === 'yes',...(patch['criterion.tolerance'] ? {value:patch['criterion.tolerance']} : {})},shareable:false}};
      if (section === 'commercial' && ['unknown','provided','deferred'].includes(patch['commercial.disposition']) && current?.document.delivery?.commercialInputs) edit={op:'set_delivery_fields',patch:{commercialInputs:{...structuredClone(current.document.delivery.commercialInputs),disposition:patch['commercial.disposition']}}};
      if (section === 'applicability' && patch['applicability.id'] && ['applicable','not_applicable','undecided'].includes(patch['applicability.value']) && (patch['applicability.value'] !== 'not_applicable' || patch['applicability.reason']?.trim())) edit={op:'update_record',type:'question',id:patch['applicability.id'],patch:{applicability:patch['applicability.value'],...(patch['applicability.value'] === 'not_applicable' ? {notApplicableReason:patch['applicability.reason']} : {})}};
      if (section === 'followup' && ['followup.text','followup.owner','followup.condition'].every(key => patch[key]?.trim())) edit={op:'add_record',type:'follow_up',record:{text:patch['followup.text'],ownerRole:patch['followup.owner'],condition:patch['followup.condition'],state:'open'}};
      if (section === 'includeLink' && patch['includeLink.inclusion'] && patch['includeLink.deliverable']) edit={op:'add_link',kind:'delivers',from:{type:'inclusion',id:patch['includeLink.inclusion']},to:{type:'deliverable',id:patch['includeLink.deliverable']}};
      if (section === 'promote' && patch['promote.response'] && ['requirement','decision'].includes(patch['promote.kind']) && patch['promote.statement']?.trim() && (patch['promote.kind'] !== 'decision' || (patch['promote.rationale']?.trim() && patch['promote.role']?.trim()))) edit={op:'promote_response',responseId:patch['promote.response'],kind:patch['promote.kind'],statement:patch['promote.statement'],...(patch['promote.kind'] === 'decision' ? {rationale:patch['promote.rationale'],responsibleRole:patch['promote.role']} : {})};
      if (section === 'evidence' && patch['evidence.statement']?.trim() && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['evidence.label'])) edit={op:'add_record',type:'evidence',record:{statement:patch['evidence.statement'],label:patch['evidence.label'],...(patch['evidence.source'] ? {sourceRef:patch['evidence.source']} : {}),...Object.fromEntries(['observedAt','environment','limitations'].filter(field=>patch[`evidence.${field}`]).map(field=>[field,patch[`evidence.${field}`]]))}};
      if (section === 'intention' && ['customer_collaboration','ai_design_assistance','suitecentral_connected_pilot','schema_tools'].includes(patch['intention.capability']) && patch['intention.rationale']?.trim()) edit={op:'set_capability_intention',capability:patch['intention.capability'],rationale:patch['intention.rationale']};
      if (section === 'editEvidence' && (document.evidence ?? []).some(record => record.id === patch['editEvidence.id']) && patch['editEvidence.statement']?.trim() && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['editEvidence.label'])) {
        const fields = { source: 'sourceRef', observedAt: 'observedAt', environment: 'environment', limitations: 'limitations' }; const changes = { statement: patch['editEvidence.statement'], label: patch['editEvidence.label'] }; const clear = [];
        for (const [key, field] of Object.entries(fields)) if (own(patch, `editEvidence.${key}`)) { if (patch[`editEvidence.${key}`]) changes[field] = patch[`editEvidence.${key}`]; else clear.push(field); }
        edit = { op: 'update_record', type: 'evidence', id: patch['editEvidence.id'], patch: changes, ...(clear.length ? { clear } : {}) };
      }
      if (section === 'evidenceLink' && patch['evidenceLink.requirement'] && patch['evidenceLink.evidence']) edit={op:'add_link',kind:'evidenced_by',from:{type:'requirement',id:patch['evidenceLink.requirement']},to:{type:'evidence',id:patch['evidenceLink.evidence']}};
      if (section === 'changeDisposition' && patch['changeDisposition.id'] && patch['changeDisposition.statement']?.trim()) edit={op:'update_record',type:'change_request',id:patch['changeDisposition.id'],patch:{state:'dispositioned',disposition:patch['changeDisposition.statement']}};
      if (section === 'contradiction' && patch['contradiction.question'] && patch['contradiction.first'] && patch['contradiction.second'] && patch['contradiction.first'] !== patch['contradiction.second'] && [patch['contradiction.first'],patch['contradiction.second']].every(id => (current?.document.discovery?.responses ?? []).some(response => response.id === id && response.questionId === patch['contradiction.question']))) edit = {op:'add_record',type:'contradiction',record:{questionId:patch['contradiction.question'],responseIds:[patch['contradiction.first'],patch['contradiction.second']]}};
      if (section === 'resolveContradiction' && patch['resolveContradiction.id'] && ['resolveContradiction.statement','resolveContradiction.rationale','resolveContradiction.role'].every(key => patch[key]?.trim())) edit = {op:'resolve_contradiction',contradictionId:patch['resolveContradiction.id'],decision:{statement:patch['resolveContradiction.statement'],rationale:patch['resolveContradiction.rationale'],responsibleRole:patch['resolveContradiction.role'],...(patch['resolveContradiction.value'] ? {selectedValue:patch['resolveContradiction.value']} : {})},affectedLinks:[]};
      if (section === 'resolveAssumption' && patch['resolveAssumption.id'] && patch['resolveAssumption.assumption']) edit = {op:'update_record',type:'unknown',id:patch['resolveAssumption.id'],patch:{resolution:{kind:'assumption',assumptionId:patch['resolveAssumption.assumption']}}};
      if (section === 'resolveUnknown' && patch['resolveUnknown.id'] && patch['resolveUnknown.decision']) edit = {op:'update_record',type:'unknown',id:patch['resolveUnknown.id'],patch:{resolution:{kind:'decision',decisionId:patch['resolveUnknown.decision']}}};
      if (section === 'unknown' && ['unknown.statement','unknown.owner','unknown.condition'].every(key => patch[key]?.trim()) && ['yes','no'].includes(patch['unknown.critical']) && ['none','business_review','technical_handoff','both'].includes(patch['unknown.blocks'])) edit = {op:'add_record',type:'unknown',record:{statement:patch['unknown.statement'],ownerRole:patch['unknown.owner'],resolutionCondition:patch['unknown.condition'],critical:patch['unknown.critical'] === 'yes',blocks:patch['unknown.blocks'] === 'both' ? ['business_review','technical_handoff'] : patch['unknown.blocks'] === 'none' ? [] : [patch['unknown.blocks']]}};
      if (section === 'assumptionEdit' && patch['assumptionEdit.id'] && Object.hasOwn(patch,'assumptionEdit.statement')) edit = {op:'update_record',type:'assumption',id:patch['assumptionEdit.id'],patch:{statement:patch['assumptionEdit.statement']}};
      if (section === 'retireRequirement' && patch['retireRequirement.id'] && patch['retireRequirement.reason']?.trim()) edit = {op:'retire_record',type:'requirement',id:patch['retireRequirement.id'],reason:patch['retireRequirement.reason']};
      if (section === 'decision' && ['decision.statement','decision.rationale','decision.role','decision.at'].every(key => patch[key]?.trim())) edit = {op:'add_record',type:'decision',record:{statement:patch['decision.statement'],rationale:patch['decision.rationale'],responsibleRole:patch['decision.role'],decidedAt:patch['decision.at'],...(patch['decision.value'] ? {selectedValue:patch['decision.value']} : {}),shareable:false}};
      if (section === 'assumption' && ['assumption.statement','assumption.owner','assumption.condition'].every(key => patch[key]?.trim()) && ['yes','no'].includes(patch['assumption.reviewable'])) edit = {op:'add_record',type:'assumption',record:{statement:patch['assumption.statement'],ownerRole:patch['assumption.owner'],condition:patch['assumption.condition'],reviewable:patch['assumption.reviewable'] === 'yes'}};
      if (section === 'milestone' && patch['milestone.title']?.trim()) edit = {op:'add_record',type:'milestone',record:{title:patch['milestone.title'],...(patch['milestone.target'] ? {target:patch['milestone.target']} : {}),shareable:false}};
      if (section === 'discovery' && Object.hasOwn(patch,'discovery.notes')) edit = {op:'set_interview_notes',text:patch['discovery.notes']};
      if (section === 'question' && patch['question.ref']?.trim() && patch['question.text']?.trim()) edit = {op:'add_record',type:'question',record:{questionId:patch['question.ref'],text:patch['question.text'],applicability:'undecided'}};
      if (section === 'response' && ['response.question','response.text','response.role','response.ref','response.recordedRole','response.recordedAt'].every(key => patch[key]?.trim()) && ['reported','assumed','inferred','synthetic_test','recorded_external_observation'].includes(patch['response.label'] ?? 'reported')) edit = {op:'add_record',type:'response',record:{questionId:patch['response.question'],text:patch['response.text'],respondentRole:patch['response.role'],respondentRef:patch['response.ref'],recordedByRole:patch['response.recordedRole'],recordedAt:patch['response.recordedAt'],evidenceLabel:patch['response.label'] ?? 'reported',...(patch['response.sourceRef'] ? {sourceRef:patch['response.sourceRef']} : {})}};
      if (section === 'requirement' && patch['requirement.id'] && Object.hasOwn(patch,'requirement.statement')) edit = {op:'update_record',type:'requirement',id:patch['requirement.id'],patch:{statement:patch['requirement.statement']}};
      if (section === 'sharing' && ['requirement','deliverable','outcome','inclusion','exclusion','acceptance_criterion','milestone'].includes(patch['sharing.type']) && patch['sharing.id'] && ['share','private'].includes(patch['sharing.value'])) edit = {op:'mark_shareable',type:patch['sharing.type'],id:patch['sharing.id'],shareable:patch['sharing.value'] === 'share'};
      if (section === 'delivery' && Object.hasOwn(patch,'delivery.supportRole')) edit = patch['delivery.supportRole'] === '' ? {op:'set_delivery_fields',patch:{},clear:['supportRole']} : {op:'set_delivery_fields',patch:{supportRole:patch['delivery.supportRole']}};
      if (section === 'scope' && patch['scope.requirement'] && ['business','integration'].includes(patch['scope.kind'] ?? 'business')) edit = {op:'add_record',type:'requirement',record:{statement:patch['scope.requirement'],kind:patch['scope.kind'] ?? 'business',sourceResponseIds:[],shareable:false}};
      if (section === 'deliverable' && patch['deliverable.title']?.trim() && patch['deliverable.role']?.trim()) edit = {op:'add_record',type:'deliverable',record:{title:patch['deliverable.title'],responsibleRole:patch['deliverable.role'],shareable:false}};
      if (section === 'trace' && patch['trace.requirement'] && patch['trace.deliverable']) edit = {op:'add_link',kind:'satisfied_by',from:{type:'requirement',id:patch['trace.requirement']},to:{type:'deliverable',id:patch['trace.deliverable']}};
      if (section === 'derived' && patch['derived.requirement'] && patch['derived.response']) edit = {op:'add_link',kind:'derived_from',from:{type:'requirement',id:patch['derived.requirement']},to:{type:'response',id:patch['derived.response']}};
      if (own(fieldEditors, section)) {
        const [type, fields] = fieldEditors[section];
        const update = Object.fromEntries(fields.filter(field => own(patch, `${section}.${field}`)).map(field => [field, patch[`${section}.${field}`]]));
        if (Object.values(update).some(value => typeof value !== 'string' || value.length > 20000)) return Promise.resolve({ok:false});
        for (const field of ['reviewable', 'critical', 'selectedForDelivery']) if (own(update, field)) {
          if (!['yes', 'no'].includes(update[field])) return Promise.resolve({ok:false});
          update[field] = update[field] === 'yes';
        }
        if (own(update, 'keyFields')) update.keyFields = update.keyFields.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
        if (own(update, 'blocks')) {
          if (!['none', 'business_review', 'technical_handoff', 'both'].includes(update.blocks)) return Promise.resolve({ok:false});
          update.blocks = update.blocks === 'none' ? [] : update.blocks === 'both' ? ['business_review', 'technical_handoff'] : [update.blocks];
        }
        if (section === 'assumptionEdit' && own(patch, 'assumptionEdit.statement')) update.statement = patch['assumptionEdit.statement'];
        if (!patch[`${section}.id`] || !Object.keys(update).length || Object.values(update).some(value => typeof value === 'string' && value.length > 20000)) return Promise.resolve({ok:false});
        edit = {op:'update_record', type, id:patch[`${section}.id`], patch:update};
      }
      if (section === 'technicalApplicability') {
        const target = patch['technicalApplicability.section']; const value = patch['technicalApplicability.value']; const reason = patch['technicalApplicability.reason'];
        if (!['integration_design','mapping_tests'].includes(target) || !['applicable','not_applicable'].includes(value) || (value === 'not_applicable' && (!reason?.trim() || reason.length > 20000))) return Promise.resolve({ok:false});
        const markers = (document.technical?.notApplicable ?? []).filter(item => item.section !== target);
        if (value === 'not_applicable') markers.push({section:target, reason});
        edit = {op:'set_technical_fields', patch:{notApplicable:markers}};
      }
      if (section === 'retireOwnership') {
        if (!patch['retireOwnership.id'] || !patch['retireOwnership.reason']?.trim() || patch['retireOwnership.reason'].length > 20000) return Promise.resolve({ok:false});
        edit = {op:'retire_record', type:'ownership', id:patch['retireOwnership.id'], reason:patch['retireOwnership.reason']};
      }
      if (section === 'removeLink' && (document.links ?? []).some(link => link.id === patch['removeLink.id'])) edit = {op:'remove_link', id:patch['removeLink.id']};
      if (section === 'transportEvidence' && patch['transportEvidence.transport'] && patch['transportEvidence.evidence']) edit = {op:'add_link', kind:'evidenced_by', from:{type:'transport', id:patch['transportEvidence.transport']}, to:{type:'evidence', id:patch['transportEvidence.evidence']}};
      if (section === 'deliveryDetails') {
        const fields = ['estimateBasis', 'handoffRole'];
        const update = Object.fromEntries(fields.filter(field => Object.hasOwn(patch, `deliveryDetails.${field}`)).map(field => [field, patch[`deliveryDetails.${field}`]]));
        if (Object.keys(update).length) edit = {op:'set_delivery_fields', patch:update};
      }
      if (section === 'commercialBasis' && Object.hasOwn(patch, 'commercialBasis.basis')) edit = {op:'set_delivery_fields', patch:{commercialInputs:{...document.delivery.commercialInputs, basis:patch['commercialBasis.basis']}}};
      if (section === 'technicalDetails') {
        const prior = document.technical;
        edit = {op:'set_technical_fields', patch:{architecture:{...prior.architecture, ...(Object.hasOwn(patch, 'technicalDetails.summary') ? {summary:patch['technicalDetails.summary']} : {}), ...(Object.hasOwn(patch, 'technicalDetails.diagramText') ? {diagramText:patch['technicalDetails.diagramText']} : {})}, ...(Object.hasOwn(patch, 'technicalDetails.implementationNotes') ? {implementationNotes:patch['technicalDetails.implementationNotes']} : {})}};
      }
      if (section === 'exception') {
        const record = Object.fromEntries(['id','type','description','severity','disposition'].map(field => [field, patch[`exception.${field}`]]));
        if (Object.values(record).some(value => !value?.trim()) || (document.technical.v1.exceptions ?? []).some(item => item.id === record.id)) return Promise.resolve({ok:false});
        edit = {op:'set_technical_fields', patch:{v1:{...document.technical.v1, exceptions:[...document.technical.v1.exceptions, record]}}};
      }
      if (["removeLink","transportEvidence","deliveryDetails","commercialBasis","technicalDetails","exception"].includes(section) && Object.values(patch).some(value => typeof value !== 'string' || value.length > 20000)) return Promise.resolve({ok:false});
      if (!edit) return Promise.resolve({ ok: false });
      if (section === 'inclusion' && patch['inclusion.kind'] === 'linked') for (const key of ['inclusion.owner', 'inclusion.condition']) if (patch[key]) delete patch[key];
      if (section === 'applicability' && patch['applicability.value'] !== 'not_applicable' && patch['applicability.reason']) delete patch['applicability.reason'];
      if (section === 'promote' && patch['promote.kind'] === 'requirement') for (const key of ['promote.rationale', 'promote.role']) if (patch[key]) delete patch[key];
      return mutate('edit', edit, sourcePending ? {} : patch);
    }
    return Object.freeze({
      snapshot,
      subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
      adoptLessonEnvelope(envelope) {
        if (disposed || busy || blocked || containsCredential([document, readiness, pending]) || !envelope || own(envelope, 'document') || envelope.sessionId !== credential || envelope.scenarioId !== session.scenarioId || envelope.path !== session.path || envelope.mode !== session.mode || (d2 && (envelope.scenarioVersion !== session.scenarioVersion || ['scenarioSchemaVersion', 'practiceSchemaVersion', 'curriculumVersion', 'graderVersion'].some(key => envelope[key] !== 2))) || envelope.revision !== session.revision || !Number.isSafeInteger(envelope.epoch) || envelope.epoch < session.epoch || (envelope.epoch === session.epoch && envelope.evidenceGen <= (session.evidenceGen ?? 0)) || !Number.isSafeInteger(envelope.evidenceGen) || envelope.evidenceGen < (session.evidenceGen ?? 0)) return false;
        session = copy(envelope); publish(); return true;
      },
      dispose() { if (disposed) return; disposed = true; generation++; listeners.clear(); credential = ''; launchToken = ''; document = null; readiness = null; session = null; pending = {}; pendingVersions = {}; busy = false; },
      setPending(key, value) { if (disposed || typeof key !== 'string' || typeof value !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) return false; pending = { ...pending, [key]: value }; pendingVersion++; pendingVersions[key] = pendingVersion; publish(); return true; },
      discardPending() { if (disposed) return false; pending = {}; pendingVersions = {}; pendingVersion++; publish(); return true; },
      editContext() { const patch = Object.fromEntries(contextKeys.filter(key => own(pending, key)).map(key => [key, pending[key]])); return Object.keys(patch).length ? mutate('edit', { op: 'set_context', patch }, patch) : Promise.resolve({ ok: false }); },
      applySection,
      removeEvidence(id) { return (document?.evidence ?? []).some(item => item.id === id) ? mutate('edit', { op: 'delete_record', type: 'evidence', id }) : Promise.resolve({ ok: false }); },
      removeIntention(id) { return visible.capabilityIntentions && (document?.capabilities ?? []).some(item => item.id === id) ? mutate('edit', { op: 'remove_capability_intention', id }) : Promise.resolve({ ok: false }); },
      addBankQuestion(entry) { if (!document || !can('questionBank') || typeof entry?.path !== 'string' || !entry.path.trim() || typeof entry.question !== 'string' || !entry.question.trim()) return Promise.resolve({ ok: false }); if ((document.discovery?.questions ?? []).some(item => item.questionId === entry.path)) return Promise.resolve({ ok: false, duplicate: true }); return mutate('edit', { op: 'add_record', type: 'question', record: { questionId: entry.path, text: entry.question, applicability: 'undecided' } }); },
      recordAcceptance(verification) {
        if (!d2 || !can('acceptance')) return Promise.resolve({ ok: false });
        const values = Object.fromEntries(Object.entries(pending).filter(([key]) => key.startsWith('acceptance.')));
        const get = key => values[`acceptance.${key}`];
        if (!['baselineId','actorRole','actorRef','sourceRef'].every(key => get(key)?.trim()) || !['internal_full','external_review'].includes(get('audience')) || !['accepted','accepted_with_conditions','rejected'].includes(get('disposition'))) return Promise.resolve({ ok: false });
        return mutate('acceptance', null, values, { baselineId: get('baselineId'), audience: get('audience'), actorRole: get('actorRole'), actorRef: get('actorRef'), sourceRef: get('sourceRef'), disposition: get('disposition'), conditions: (get('conditions') || '').split(/\r?\n/).filter(value => value.trim()).map(statement => ({ statement })), ...(get('supersedes') ? { supersedes: get('supersedes') } : {}), ...(verification ? { packageVerification: verification } : {}) });
      },
      createBaseline() { return Object.keys(pending).length ? Promise.resolve({ ok: false }) : mutate('baseline'); },
    });
  }
  return { create };
}));
