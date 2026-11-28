import { deriveReadiness, mappingDesignDigest, type TechnicalCheckResult, type ContractValidationResult } from '../../../../src/blueprint/engagement/readiness';
import { recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { projectTechnicalContract, normalizeV1, importV1FindingsV1 } from '../../../../src/blueprint/engagement/contract';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import { importRawV1 } from '../../../../src/blueprint/engagement/interchange/v1Import';
import { contentHash } from '../../../../src/blueprint/validate';
import { syntheticEngagement, emptyEngagement, hex, T0 } from './fixtures';
import { freeze } from './freeze';
import { fixture } from '../helpers';

const deps = (): AuthoringDeps => { let n = 300; return { newId: prefix => `${prefix}_${hex(n++)}`, now: () => T0 }; };
const importedOriginal = () => { const raw = fixture(); raw.goals.push({ ...raw.goals[0] }); const original = normalizeV1(raw); return { id: 'att_' + hex(1), kind: 'raw_v1_import' as const, importedAt: T0, sha256: contentHash(original), document: original, findings: importV1FindingsV1(original) }; };
const codes = (r: ReturnType<typeof deriveReadiness>, stage: keyof typeof r.stages) => r.stages[stage].findings.map(f => f.code).sort();
const passing = (doc: ReturnType<typeof syntheticEngagement>): Record<string, TechnicalCheckResult> => Object.fromEntries(doc.technical.mappings.map(m => [m.id, { ok: true, issues: [] as string[], goldenPassed: m.goldenCases.length, goldenTotal: m.goldenCases.length, coveredDesignDigest: mappingDesignDigest(m) }]));
/** Validator evidence bound to the CURRENT contract digest (what the workbench worker produces for the document as it is now). */
const validated = (doc: ReturnType<typeof syntheticEngagement>, ok = true): ContractValidationResult => { const c = projectTechnicalContract(doc); return { coveredContractDigest: c.ok === true ? c.digest : '', ok, issues: ok ? [] : ['validator issue'], reasons: [] }; };
const evidence = (doc: ReturnType<typeof syntheticEngagement>) => ({ technicalChecks: passing(doc), contractValidation: validated(doc) });
const businessReady = (): ReturnType<typeof syntheticEngagement> => {
  const doc = syntheticEngagement();
  const resolved = applyEdit(doc, 1, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] }, deps());
  if (resolved.ok === false) throw new Error(resolved.message);
  return resolved.document;
};

it('reports an empty draft as preservable only, without inventing completeness', () => {
  const r = deriveReadiness(emptyEngagement(), {});
  expect(r.stages.draft_preservable.status).toBe('met');
  expect(r.stages.business_review_ready.status).toBe('blocked');
  expect(codes(r, 'business_review_ready')).toEqual(['acceptance_criteria_missing', 'commercial_inputs_undispositioned', 'inclusions_exclusions_missing', 'outcomes_missing', 'purpose_missing', 'requirement_or_deliverable_missing', 'responsibility_missing']);
  expect(codes(r, 'technical_handoff_ready')).toEqual(['not_applicable_reason_missing']); // business-only without a recorded reason
  expect(r.stages.platform_preparation.status).toBe('unavailable');
  expect(JSON.stringify(r)).not.toMatch(/percent|%/);
});
it('never reports an empty or incomplete integration design as handoff-ready (Codex R6)', () => {
  const empty = emptyEngagement(); empty.context.profile = 'integration_design';
  const r = deriveReadiness(empty, {});
  expect(r.stages.technical_handoff_ready.status).toBe('blocked'); expect(r.stages.technical_handoff_ready.integrationReady).toBe(false);
  expect(codes(r, 'technical_handoff_ready')).toEqual(['no_mapping_selected', 'objects_missing', 'systems_missing']);
  const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted'; doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' };
  expect(codes(deriveReadiness(doc, evidence(doc)), 'technical_handoff_ready')).toEqual(['object_key_missing']); // the fixture's salesorder object has no external key
  const unresolvedOwner = structuredClone(doc); unresolvedOwner.technical.objects[1].keyFields = ['externalId']; delete unresolvedOwner.technical.ownership[0].ownerSystemId;
  expect(codes(deriveReadiness(unresolvedOwner, evidence(unresolvedOwner)), 'technical_handoff_ready')).toEqual(['ownership_unresolved']);
  const incompleteSystem = structuredClone(doc); incompleteSystem.technical.objects[1].keyFields = ['externalId']; delete incompleteSystem.technical.systems[0].vendor;
  expect(codes(deriveReadiness(incompleteSystem, evidence(incompleteSystem)), 'technical_handoff_ready')).toEqual(['system_incomplete']);
  const imported = structuredClone(doc); imported.technical.objects[1].keyFields = ['externalId'];
  imported.attachments = [importedOriginal()];
  expect(codes(deriveReadiness(imported, evidence(imported)), 'technical_handoff_ready')).toEqual(['imported_findings_undispositioned']);
  expect(codes(deriveReadiness(imported, {}), 'business_review_ready')).toContain('imported_findings_undispositioned');
  const dispositioned = applyEdit(imported, 1, { op: 'disposition_import_findings', attachmentId: 'att_' + hex(1), statement: 'Duplicate goal id is a legacy artifact; goals merged in scope' }, deps());
  if (dispositioned.ok === false) throw new Error(dispositioned.message);
  expect(deriveReadiness(dispositioned.document, evidence(dispositioned.document)).stages.technical_handoff_ready.status).toBe('met'); // the historical finding is acknowledged AND the current contract (which carries no duplicate here) is valid
});
it('keeps blank or mixed blank object key fields out of technical readiness and the projected contract', () => {
  const d = deps(); const ready = syntheticEngagement(); ready.discovery.contradictions[0].state = 'resolved'; ready.scope.unknowns = [];
  ready.scope.risks[0].disposition = 'accepted'; ready.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' }; ready.technical.objects[1].keyFields = ['externalId'];
  expect(deriveReadiness(ready, evidence(ready)).stages.technical_handoff_ready.status).toBe('met');
  expect(projectTechnicalContract(ready).ok).toBe(true);
  for (const keys of [[''], [' '], ['externalId', ' ']]) {
    const edited = applyEdit(ready, ready.revision.number, { op: 'update_record', type: 'object', id: ready.technical.objects[1].id, patch: { keyFields: keys } }, d);
    if (edited.ok === false) throw new Error(edited.message);
    expect(codes(deriveReadiness(edited.document, evidence(edited.document)), 'technical_handoff_ready')).toContain('object_key_missing');
    expect(projectTechnicalContract(edited.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'objects[1].keyFields' })]) });
    const parsed = parseEngagementFile(JSON.stringify(edited.document)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
    expect(codes(deriveReadiness(parsed.document, evidence(parsed.document)), 'technical_handoff_ready')).toContain('object_key_missing');
  }
});
it('blocks a parsed engagement whose legacy ownership consumers reference is scalar', () => {
  const ready = syntheticEngagement(); ready.discovery.contradictions[0].state = 'resolved'; ready.scope.unknowns = [];
  ready.scope.risks[0].disposition = 'accepted'; ready.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' }; ready.technical.objects[1].keyFields = ['externalId'];
  const priorEvidence = evidence(ready);
  ready.technical.ownership[0].legacy = { alias: 'ownership_legacy', index: 0, refs: { consumers: 'shopify' } };
  const parsed = parseEngagementFile(JSON.stringify(ready)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(projectTechnicalContract(parsed.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'ownership[0].consumers' })]) });
  const stage = deriveReadiness(parsed.document, priorEvidence).stages.technical_handoff_ready;
  expect(stage.findings.map(f => f.code)).toEqual(['contract_not_projectable']);
  expect(stage.findings[0].message).toContain('ownership[0].consumers');
});
it('never lets an import disposition stand in for current contract validity: duplicate admitted content stays blocked until repaired and re-validated, and any technical edit invalidates the evidence (Codex R24)', () => {
  const d = deps(); const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted'; doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' }; doc.technical.objects[1].keyFields = ['externalId'];
  const goal = fixture().goals[0]; doc.technical.v1.goals = [goal, { ...goal }]; // the admitted duplicate lives in the CURRENT contract, exactly as a raw import leaves it
  doc.attachments = [importedOriginal()];
  expect(codes(deriveReadiness(doc, evidence(doc)), 'technical_handoff_ready')).toEqual(['contract_semantic_issue', 'imported_findings_undispositioned']);
  const acknowledged = applyEdit(doc, 1, { op: 'disposition_import_findings', attachmentId: 'att_' + hex(1), statement: 'Legacy duplicate acknowledged' }, d); if (acknowledged.ok === false) throw new Error(acknowledged.message);
  const stillBlocked = deriveReadiness(acknowledged.document, evidence(acknowledged.document)).stages.technical_handoff_ready;
  expect(stillBlocked.status).toBe('blocked'); expect(stillBlocked.integrationReady).toBe(false); expect(stillBlocked.findings.map(f => f.code)).toEqual(['contract_semantic_issue']); expect(stillBlocked.findings[0].message).toContain(`goals: duplicate id ${goal.id}`); // disposition-only: still blocked (the round-3 rule reported met/integrationReady here — Codex's reproduction)
  expect(codes(deriveReadiness(acknowledged.document, { technicalChecks: passing(acknowledged.document), contractValidation: validated(acknowledged.document, false) }), 'technical_handoff_ready')).toEqual(['contract_semantic_issue', 'contract_validation_failed']); // the validator agrees when it runs
  const repaired = applyEdit(acknowledged.document, 2, { op: 'set_technical_fields', patch: { v1: { ...acknowledged.document.technical.v1, goals: [goal] } } }, d); if (repaired.ok === false) throw new Error(repaired.message);
  expect(codes(deriveReadiness(repaired.document, { technicalChecks: passing(repaired.document), contractValidation: validated(acknowledged.document) }), 'technical_handoff_ready')).toEqual(['contract_validation_stale']); // old evidence covers the pre-repair contract
  expect(codes(deriveReadiness(repaired.document, { technicalChecks: passing(repaired.document) }), 'technical_handoff_ready')).toEqual(['contract_validation_not_run']); // no evidence: fail closed
  expect(deriveReadiness(repaired.document, evidence(repaired.document)).stages.technical_handoff_ready).toMatchObject({ status: 'met', integrationReady: true }); // repair + fresh validation
  const mapping = repaired.document.technical.mappings[0];
  const edited = applyEdit(repaired.document, 3, { op: 'update_record', type: 'mapping', id: mapping.id, patch: { goldenCases: [...mapping.goldenCases, { ...mapping.goldenCases[0], name: 'another case' }] } }, d); if (edited.ok === false) throw new Error(edited.message);
  expect(codes(deriveReadiness(edited.document, { ...evidence(repaired.document), technicalChecks: passing(edited.document) }), 'technical_handoff_ready')).toEqual(['contract_validation_stale']); // a later technical edit invalidates the evidence again
});
it('keeps a retired requirement as a blocking obligation until its change request is dispositioned (Codex R13)', () => {
  const d = deps(); const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted'; doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' }; doc.technical.objects[1].keyFields = ['externalId'];
  const decisionId = 'dec_' + hex(999); doc.discovery.contradictions[0].decisionId = decisionId;
  doc.decisions.push({ id: decisionId, status: 'active', shareable: false, statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead', decidedAt: T0 });
  const uncovered = applyEdit(doc, 1, { op: 'add_record', type: 'requirement', record: { statement: 'Uncovered', kind: 'business', sourceResponseIds: [], shareable: false } }, d); if (uncovered.ok === false) throw new Error(uncovered.message);
  expect(codes(deriveReadiness(uncovered.document, evidence(uncovered.document)), 'technical_handoff_ready')).toEqual(['requirement_uncovered']);
  const retired = applyEdit(uncovered.document, 2, { op: 'retire_record', type: 'requirement', id: uncovered.document.scope.requirements[1].id, reason: 'Out of scope' }, d); if (retired.ok === false) throw new Error(retired.message);
  const r = deriveReadiness(retired.document, evidence(retired.document));
  expect(codes(r, 'technical_handoff_ready')).toEqual(['change_request_open']); expect(codes(r, 'business_review_ready')).toEqual(['change_request_open']); // retirement did not become readiness
  const cr = retired.document.delivery.changeRequests[0];
  const retiredRequest = applyEdit(retired.document, 3, { op: 'retire_record', type: 'change_request', id: cr.id, reason: 'Still awaiting a decision' }, d); if (retiredRequest.ok === false) throw new Error(retiredRequest.message);
  expect(codes(deriveReadiness(retiredRequest.document, evidence(retiredRequest.document)), 'business_review_ready')).toEqual(['change_request_open']);
  expect(codes(deriveReadiness(retiredRequest.document, evidence(retiredRequest.document)), 'technical_handoff_ready')).toEqual(['change_request_open']);
  expect(applyEdit(retired.document, 3, { op: 'delete_record', type: 'change_request', id: cr.id }, d)).toMatchObject({ ok: false, code: 'rejected' });
  const emptyDisposition = applyEdit(retired.document, 3, { op: 'update_record', type: 'change_request', id: cr.id, patch: { state: 'dispositioned' } }, d); if (emptyDisposition.ok === false) throw new Error(emptyDisposition.message);
  expect(codes(deriveReadiness(emptyDisposition.document, evidence(emptyDisposition.document)), 'business_review_ready')).toEqual(['change_request_open']);
  expect(codes(deriveReadiness(emptyDisposition.document, evidence(emptyDisposition.document)), 'technical_handoff_ready')).toEqual(['change_request_open']);
  const dispositioned = applyEdit(retired.document, 3, { op: 'update_record', type: 'change_request', id: cr.id, patch: { state: 'dispositioned', disposition: 'No deliverable, test or criterion depended on it' } }, d); if (dispositioned.ok === false) throw new Error(dispositioned.message);
  expect(deriveReadiness(dispositioned.document, evidence(dispositioned.document)).stages.technical_handoff_ready.status).toBe('met');
});
it('does not let a blank decision statement or selected value clear a contradiction or critical unknown', () => {
  const d = deps(); const doc = syntheticEngagement();
  expect(applyEdit(doc, 1, { op: 'resolve_contradiction', contradictionId: doc.discovery.contradictions[0].id, decision: { statement: ' ', selectedValue: ' ', rationale: 'billing', responsibleRole: 'lead' }, affectedLinks: [] }, d)).toMatchObject({ ok: false, code: 'rejected' });
  const resolved = applyEdit(doc, 1, { op: 'resolve_contradiction', contradictionId: doc.discovery.contradictions[0].id, decision: { statement: 'ERP owns the account', rationale: 'billing', responsibleRole: 'lead' }, affectedLinks: [] }, d); if (resolved.ok === false) throw new Error(resolved.message);
  const decision = resolved.document.decisions[0];
  expect(applyEdit(resolved.document, 2, { op: 'supersede_decision', decisionId: decision.id, decision: { statement: '', rationale: 'new evidence', responsibleRole: 'lead' } }, d)).toMatchObject({ ok: false, code: 'rejected' });
  const blanked = applyEdit(resolved.document, 2, { op: 'update_record', type: 'decision', id: decision.id, patch: { statement: '' } }, d); if (blanked.ok === false) throw new Error(blanked.message);
  blanked.document.scope.unknowns[0].blocks = ['business_review', 'technical_handoff'];
  blanked.document.scope.unknowns[0].resolution = { kind: 'decision', decisionId: decision.id };
  expect(codes(deriveReadiness(blanked.document, evidence(blanked.document)), 'business_review_ready')).toEqual(['contradiction_open', 'critical_unknown_unresolved']);
  expect(codes(deriveReadiness(blanked.document, evidence(blanked.document)), 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
  const parsed = parseEngagementFile(JSON.stringify(blanked.document)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, evidence(parsed.document)), 'business_review_ready')).toEqual(['contradiction_open', 'critical_unknown_unresolved']);
});
it('blocks business review on open contradictions and unresolved critical unknowns, then clears with a decision and an owned assumption', () => {
  const d = deps(); const doc = syntheticEngagement();
  expect(codes(deriveReadiness(doc, {}), 'business_review_ready')).toEqual(['contradiction_open']);
  const resolved = applyEdit(doc, 1, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] }, d);
  if (resolved.ok === false) throw new Error(resolved.message);
  expect(deriveReadiness(resolved.document, {}).stages.business_review_ready.status).toBe('met');
  const withBusinessUnknown = applyEdit(resolved.document, 2, { op: 'add_record', type: 'unknown', record: { statement: 'Who signs off scope?', critical: true, ownerRole: 'sponsor', resolutionCondition: 'Sponsor named', blocks: ['business_review'] } }, d);
  if (withBusinessUnknown.ok === false) throw new Error(withBusinessUnknown.message);
  expect(codes(deriveReadiness(withBusinessUnknown.document, {}), 'business_review_ready')).toEqual(['critical_unknown_unresolved']);
  const assumption = applyEdit(withBusinessUnknown.document, 3, { op: 'add_record', type: 'assumption', record: { statement: 'CFO signs off', ownerRole: 'sponsor', condition: 'Confirmed at review', reviewable: true } }, d);
  if (assumption.ok === false) throw new Error(assumption.message);
  const unknownId = withBusinessUnknown.document.scope.unknowns[withBusinessUnknown.document.scope.unknowns.length - 1].id; const assumptionId = assumption.document.scope.assumptions[assumption.document.scope.assumptions.length - 1].id; // ids read back from the documents, never predicted from the counter (executing the test showed the guess was off by one)
  const assumed = applyEdit(assumption.document, 4, { op: 'update_record', type: 'unknown', id: unknownId, patch: { resolution: { kind: 'assumption', assumptionId } } }, d);
  if (assumed.ok === false) throw new Error(assumed.message);
  const r = deriveReadiness(assumed.document, evidence(assumed.document));
  expect(r.stages.business_review_ready.status).toBe('met');
  expect(codes(r, 'technical_handoff_ready')).toEqual(['critical_unknown_unresolved', 'object_key_missing', 'risk_without_disposition', 'tolerance_unspecified']); // the tolerance unknown and the missing key still block handoff
});
it('requires substantive rows for each minimum business-review category without rejecting blank draft rows', () => {
  const checks: Array<[string, (doc: ReturnType<typeof syntheticEngagement>) => void, string[]]> = [
    ['outcome', doc => { doc.scope.outcomes[0].statement = ' '; }, ['outcomes_missing']],
    ['requirement or deliverable', doc => { doc.scope.requirements[0].statement = ' '; doc.delivery.deliverables[0].title = ' '; }, ['inclusion_unlinked', 'requirement_or_deliverable_missing']],
    ['inclusion', doc => { doc.scope.inclusions[0].statement = ' '; }, ['inclusions_exclusions_missing']],
    ['exclusion', doc => { doc.scope.exclusions[0].statement = ' '; }, ['inclusions_exclusions_missing']],
    ['acceptance criterion', doc => { doc.delivery.acceptanceCriteria[0].statement = ' '; }, ['acceptance_criteria_missing']],
  ];
  for (const [category, blank, expected] of checks) {
    const doc = businessReady(); blank(doc);
    expect(codes(deriveReadiness(doc, {}), 'business_review_ready')).toEqual(expected);
    if (category === 'outcome') {
      const parsed = parseEngagementFile(JSON.stringify(doc)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
      expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toEqual(expected);
    }
  }
  const mixed = businessReady(); mixed.scope.outcomes[0].statement = ' ';
  mixed.scope.outcomes.push({ ...mixed.scope.outcomes[0], id: 'out_' + hex(333), externalAlias: 'x-00000000ff04', statement: 'Real outcome' });
  expect(deriveReadiness(mixed, {}).stages.business_review_ready.status).toBe('met');
});
it('keeps an unresolved inclusion blocked until its owner and condition are substantive', () => {
  for (const field of ['ownerRole', 'condition'] as const) {
    const doc = businessReady(); doc.links = doc.links.filter(l => l.from.type !== 'inclusion');
    const disposition = { kind: 'unresolved' as const, ownerRole: 'sponsor', condition: 'Review scope' }; disposition[field] = ' ';
    doc.scope.inclusions[0].disposition = disposition;
    expect(codes(deriveReadiness(doc, {}), 'business_review_ready')).toEqual(['inclusion_unresolved_incomplete']);
    const parsed = parseEngagementFile(JSON.stringify(doc)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
    expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toEqual(['inclusion_unresolved_incomplete']);
  }
});
it('does not treat a blank-titled deliverable as inclusion or requirement coverage', () => {
  const doc = businessReady(); doc.delivery.deliverables[0].title = ' ';
  doc.links = doc.links.filter(l => l.kind !== 'tested_by');
  expect(codes(deriveReadiness(doc, {}), 'business_review_ready')).toContain('inclusion_unlinked');
  expect(codes(deriveReadiness(doc, {}), 'technical_handoff_ready')).toContain('requirement_uncovered');
});
it('does not count an unselected mapping without tests as requirement coverage', () => {
  const doc = businessReady(); doc.context.profile = 'business_only';
  doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted';
  doc.delivery.acceptanceCriteria[0].tolerance.value = '0 minor units';
  doc.technical.notApplicable = [{ section: 'integration_design', reason: 'Business-only scope' }];
  const mapping = doc.technical.mappings[0]; mapping.selectedForDelivery = false; mapping.testsApplicability = 'not_applicable'; mapping.testsNotApplicableReason = 'No mapping delivery'; mapping.fieldMappings = []; mapping.goldenCases = [];
  doc.links = doc.links.filter(l => l.kind !== 'satisfied_by'); // retain only the tested_by route for this requirement
  expect(codes(deriveReadiness(doc, {}), 'technical_handoff_ready')).toEqual(['requirement_uncovered']);
  mapping.testsApplicability = 'applicable'; mapping.testsNotApplicableReason = undefined;
  mapping.fieldMappings = syntheticEngagement().technical.mappings[0].fieldMappings;
  mapping.goldenCases = syntheticEngagement().technical.mappings[0].goldenCases;
  expect(codes(deriveReadiness(doc, {}), 'technical_handoff_ready')).toEqual(['requirement_uncovered']); // tests on an unselected mapping are not run
  mapping.selectedForDelivery = true;
  expect(codes(deriveReadiness(doc, {}), 'technical_handoff_ready')).toEqual(['profile_conflict_selected_mapping']); // same link now covers the requirement, but a business-only profile cannot select it
});
it('does not accept a worker test count smaller than the current mapping golden cases', () => {
  const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = [];
  doc.scope.risks[0].disposition = 'accepted'; doc.delivery.acceptanceCriteria[0].tolerance.value = '0 minor units'; doc.technical.objects[1].keyFields = ['externalId'];
  const good = evidence(doc);
  expect(deriveReadiness(doc, good).stages.technical_handoff_ready.status).toBe('met');
  const check = good.technicalChecks[doc.technical.mappings[0].id]; check.goldenPassed = 0; check.goldenTotal = 0;
  expect(codes(deriveReadiness(doc, good), 'technical_handoff_ready')).toEqual(['synthetic_tests_failed']);
});
it('can repair an imported blank disposition of attachment findings', () => {
  const doc = businessReady(); const rawOriginal = fixture(); rawOriginal.goals.push({ ...rawOriginal.goals[0] });
  const original = normalizeV1(rawOriginal); const attachmentId = 'att_' + hex(999);
  doc.attachments.push({ id: attachmentId, kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(original), document: original, findings: importV1FindingsV1(original) });
  doc.technical.importDispositions.push({ attachmentId, statement: ' ', decidedAt: T0 });
  const parsed = parseEngagementFile(JSON.stringify(doc)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toContain('imported_findings_undispositioned');
  const repaired = applyEdit(parsed.document, parsed.document.revision.number, { op: 'disposition_import_findings', attachmentId, statement: 'Duplicate was a legacy artifact' }, deps());
  if (repaired.ok === false) throw new Error(repaired.message);
  expect(repaired.document.technical.importDispositions).toHaveLength(1);
  expect(codes(deriveReadiness(repaired.document, {}), 'business_review_ready')).not.toContain('imported_findings_undispositioned');
});
it('does not let a whitespace-only assumption clear a critical business unknown after edit or import', () => {
  const d = deps(); const doc = businessReady();
  const withUnknown = applyEdit(doc, doc.revision.number, { op: 'add_record', type: 'unknown', record: { statement: 'Who signs?', critical: true, ownerRole: 'sponsor', resolutionCondition: 'Sponsor named', blocks: ['business_review'] } }, d);
  if (withUnknown.ok === false) throw new Error(withUnknown.message);
  const withAssumption = applyEdit(withUnknown.document, withUnknown.document.revision.number, { op: 'add_record', type: 'assumption', record: { statement: 'CFO signs', ownerRole: 'sponsor', condition: 'Confirm at review', reviewable: true } }, d);
  if (withAssumption.ok === false) throw new Error(withAssumption.message);
  const unknownId = withAssumption.document.scope.unknowns.at(-1)?.id; const assumptionId = withAssumption.document.scope.assumptions.at(-1)?.id;
  if (!unknownId || !assumptionId) throw new Error('missing synthetic records');
  const linked = applyEdit(withAssumption.document, withAssumption.document.revision.number, { op: 'update_record', type: 'unknown', id: unknownId, patch: { resolution: { kind: 'assumption', assumptionId } } }, d);
  if (linked.ok === false) throw new Error(linked.message);
  expect(deriveReadiness(linked.document, {}).stages.business_review_ready.status).toBe('met');
  const blanked = applyEdit(linked.document, linked.document.revision.number, { op: 'update_record', type: 'assumption', id: assumptionId, patch: { statement: ' ' } }, d);
  if (blanked.ok === false) throw new Error(blanked.message);
  expect(codes(deriveReadiness(blanked.document, {}), 'business_review_ready')).toEqual(['critical_unknown_unresolved']);
  const parsed = parseEngagementFile(JSON.stringify(blanked.document)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toEqual(['critical_unknown_unresolved']);
});
it('treats missing or stale synthetic checks, not-applicable conflicts and profile conflicts as blocked, never passed', () => {
  const doc = syntheticEngagement();
  doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted'; doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0 minor units' }; doc.technical.objects[1].keyFields = ['externalId'];
  expect(codes(deriveReadiness(doc, {}), 'technical_handoff_ready')).toEqual(['contract_validation_not_run', 'synthetic_tests_not_run']);
  const stale = passing(doc); stale['map_' + hex(1)].coveredDesignDigest = 'c'.repeat(64);
  expect(codes(deriveReadiness(doc, { ...evidence(doc), technicalChecks: stale }), 'technical_handoff_ready')).toEqual(['synthetic_tests_stale']);
  const failing = passing(doc); failing['map_' + hex(1)] = { ...failing['map_' + hex(1)], ok: false, issues: ['golden case mismatch'], goldenPassed: 0 };
  expect(codes(deriveReadiness(doc, { ...evidence(doc), technicalChecks: failing }), 'technical_handoff_ready')).toEqual(['synthetic_tests_failed']);
  expect(deriveReadiness(doc, evidence(doc)).stages.technical_handoff_ready.status).toBe('met');
  const na = structuredClone(doc); na.technical.mappings[0].testsApplicability = 'not_applicable'; na.technical.mappings[0].testsNotApplicableReason = 'no tests';
  expect(codes(deriveReadiness(na, evidence(na)), 'technical_handoff_ready')).toEqual(['mapping_tests_not_applicable_while_selected']);
  const business = structuredClone(doc); business.context.profile = 'business_only';
  expect(codes(deriveReadiness(business, evidence(business)), 'technical_handoff_ready')).toEqual(['not_applicable_reason_missing', 'profile_conflict_selected_mapping']); // a business-only draft that never recorded why integration design is not applicable reports both (executing the test corrected the single-code expectation)
  const businessOnly = structuredClone(business); businessOnly.technical.mappings[0].selectedForDelivery = false; businessOnly.technical.notApplicable = [{ section: 'integration_design', reason: 'Business-only engagement' }];
  const r = deriveReadiness(businessOnly, {});
  expect(r.stages.technical_handoff_ready.status).toBe('met'); expect(r.stages.technical_handoff_ready.integrationReady).toBe(false);
  const unjustified = structuredClone(businessOnly); unjustified.technical.notApplicable = [];
  expect(codes(deriveReadiness(unjustified, {}), 'technical_handoff_ready')).toEqual(['not_applicable_reason_missing']);
});
it('derives scope acceptance only from an unconditional current acceptance of the latest baseline', () => {
  const d = deps(); const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved';
  const digest = 'd'.repeat(64);
  expect(codes(deriveReadiness(doc, {}), 'scope_acceptance_recorded')).toEqual(['no_baseline']);
  const { document, baseline } = freeze(doc, d);
  expect(codes(deriveReadiness(document, { audienceDigestFor: () => digest }), 'scope_acceptance_recorded')).toEqual(['none_recorded']);
  const accepted = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest: digest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw new Error(accepted.message);
  expect(deriveReadiness(accepted.document, { audienceDigestFor: () => digest }).stages.scope_acceptance_recorded.status).toBe('met');
  expect(codes(deriveReadiness(accepted.document, {}), 'scope_acceptance_recorded')).toEqual(['audience_digest_unavailable']);
  const findings = deriveReadiness(accepted.document, { audienceDigestFor: () => digest }).stages.scope_acceptance_recorded.findings;
  expect(findings).toEqual([]);
  expect(deriveReadiness(accepted.document, { audienceDigestFor: () => digest }).stages.scope_acceptance_recorded.limit).toContain('not established');
  // Codex R22: the stage is evaluated against the SELECTED baseline, never silently against the newest one.
  const second = freeze(accepted.document, d);
  expect(codes(deriveReadiness(second.document, { audienceDigestFor: () => digest }), 'scope_acceptance_recorded')).toEqual(['none_recorded']); // default: latest (B) has no acceptance
  expect(deriveReadiness(second.document, { audienceDigestFor: () => digest, baselineId: baseline.id }).stages.scope_acceptance_recorded.status).toBe('met'); // targeted: A keeps its own acceptance context
  expect(codes(deriveReadiness(second.document, { audienceDigestFor: () => digest, baselineId: 'bl_ffffffff' }), 'scope_acceptance_recorded')).toEqual(['no_baseline']);
});

it('reports a retired ownership consumer as unsupported instead of throwing', () => {
  const doc = syntheticEngagement();
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'system', id: 'sys_' + hex(1), reason: 'No longer in scope' }, deps());
  if (retired.ok === false) throw new Error(retired.message);
  expect(() => projectTechnicalContract(retired.document)).not.toThrow();
  expect(projectTechnicalContract(retired.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'ownership[0].consumers[0]' })]) });
  expect(deriveReadiness(retired.document, {}).stages.technical_handoff_ready.status).toBe('blocked');
});

it('keeps unresolved retired contradictions and critical unknowns blocking review', () => {
  const doc = syntheticEngagement();
  doc.discovery.contradictions[0].status = 'retired';
  doc.scope.unknowns[0].status = 'retired';
  doc.scope.unknowns[0].blocks = ['business_review', 'technical_handoff'];
  const r = deriveReadiness(doc, {});
  expect(codes(r, 'business_review_ready')).toContain('contradiction_open');
  expect(codes(r, 'business_review_ready')).toContain('critical_unknown_unresolved');
  expect(codes(r, 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
});

it('requires a responsible decision with rationale to resolve a critical unknown', () => {
  const doc = syntheticEngagement(); const id = 'dec_' + hex(1);
  doc.scope.unknowns[0].blocks = ['business_review', 'technical_handoff'];
  doc.scope.unknowns[0].resolution = { kind: 'decision', decisionId: id };
  doc.decisions.push({ id, status: 'active', shareable: false, statement: 'Choose a value', rationale: '', responsibleRole: '', decidedAt: T0 });
  const r = deriveReadiness(doc, {});
  expect(codes(r, 'business_review_ready')).toContain('critical_unknown_unresolved');
  expect(codes(r, 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
});

it('does not count a wrong-type link with a colliding ID as requirement coverage', () => {
  const doc = syntheticEngagement(); const requirementId = 'req_' + hex(1);
  doc.links = doc.links.filter(l => l.from.type !== 'requirement');
  doc.delivery.acceptanceCriteria[0].id = requirementId;
  doc.links.push({ id: 'link_' + hex(9), kind: 'tested_by', from: { type: 'acceptance_criterion', id: requirementId }, to: { type: 'mapping', id: 'map_' + hex(1) } });
  const parsed = parseEngagementFile(JSON.stringify(doc));
  if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'technical_handoff_ready')).toContain('requirement_uncovered');
});

it('keeps a resolved contradiction blocking when its decision loses its rationale or is retired', () => {
  const d = deps(); const doc = syntheticEngagement();
  const resolved = applyEdit(doc, doc.revision.number, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead' }, affectedLinks: [] }, d);
  if (resolved.ok === false) throw new Error(resolved.message);
  expect(deriveReadiness(resolved.document, {}).stages.business_review_ready.status).toBe('met');
  const decisionId = resolved.document.discovery.contradictions[0].decisionId as string;
  const weakened = applyEdit(resolved.document, resolved.document.revision.number, { op: 'update_record', type: 'decision', id: decisionId, patch: { rationale: ' ', responsibleRole: ' ' } }, d);
  if (weakened.ok === false) throw new Error(weakened.message);
  expect(codes(deriveReadiness(weakened.document, {}), 'business_review_ready')).toContain('contradiction_open');
  const retired = applyEdit(resolved.document, resolved.document.revision.number, { op: 'retire_record', type: 'decision', id: decisionId, reason: 'Decision withdrawn' }, d);
  if (retired.ok === false) throw new Error(retired.message);
  expect(codes(deriveReadiness(retired.document, {}), 'business_review_ready')).toContain('contradiction_open');
});

it('does not treat a parsed resolved contradiction without a decision as ready', () => {
  const doc = syntheticEngagement(); doc.discovery.contradictions[0].state = 'resolved';
  const parsed = parseEngagementFile(JSON.stringify(doc));
  if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toContain('contradiction_open');
});

it('moves critical unknowns to the new decision on supersession and blocks them if it is withdrawn', () => {
  const d = deps(); const doc = syntheticEngagement();
  const resolved = applyEdit(doc, doc.revision.number, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead' }, affectedLinks: [] }, d);
  if (resolved.ok === false) throw new Error(resolved.message);
  const oldDecisionId = resolved.document.discovery.contradictions[0].decisionId as string;
  const added = applyEdit(resolved.document, resolved.document.revision.number, { op: 'add_record', type: 'unknown', record: { statement: 'Who signs off?', critical: true, ownerRole: 'sponsor', resolutionCondition: 'Sponsor named', blocks: ['business_review', 'technical_handoff'] } }, d);
  if (added.ok === false) throw new Error(added.message);
  const unknownId = added.document.scope.unknowns[added.document.scope.unknowns.length - 1].id;
  const linked = applyEdit(added.document, added.document.revision.number, { op: 'update_record', type: 'unknown', id: unknownId, patch: { resolution: { kind: 'decision', decisionId: oldDecisionId } } }, d);
  if (linked.ok === false) throw new Error(linked.message);
  expect(codes(deriveReadiness(linked.document, {}), 'business_review_ready')).not.toContain('critical_unknown_unresolved');
  const superseded = applyEdit(linked.document, linked.document.revision.number, { op: 'supersede_decision', decisionId: oldDecisionId, decision: { statement: 'Storefront owns customer', rationale: 'new evidence', responsibleRole: 'engagement_lead' } }, d);
  if (superseded.ok === false) throw new Error(superseded.message);
  const newDecisionId = superseded.document.discovery.contradictions[0].decisionId as string;
  expect(superseded.document.scope.unknowns.find(u => u.id === unknownId)?.resolution).toEqual({ kind: 'decision', decisionId: newDecisionId });
  expect(codes(deriveReadiness(superseded.document, {}), 'business_review_ready')).not.toContain('critical_unknown_unresolved');
  const withdrawn = applyEdit(superseded.document, superseded.document.revision.number, { op: 'retire_record', type: 'decision', id: newDecisionId, reason: 'Withdrawn' }, d);
  if (withdrawn.ok === false) throw new Error(withdrawn.message);
  expect(codes(deriveReadiness(withdrawn.document, {}), 'business_review_ready')).toEqual(expect.arrayContaining(['contradiction_open', 'critical_unknown_unresolved']));
  expect(codes(deriveReadiness(withdrawn.document, {}), 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
});

it('does not accept parsed references to a superseded decision as current', () => {
  const doc = syntheticEngagement(); const oldId = 'dec_' + hex(900); const newId = 'dec_' + hex(901);
  doc.decisions.push({ id: oldId, status: 'active', shareable: false, statement: 'ERP owns', rationale: 'billing', responsibleRole: 'lead', decidedAt: T0, supersededById: newId });
  doc.decisions.push({ id: newId, status: 'active', shareable: false, statement: 'Storefront owns', rationale: 'new evidence', responsibleRole: 'lead', decidedAt: T0 });
  doc.discovery.contradictions[0].state = 'resolved'; doc.discovery.contradictions[0].decisionId = oldId;
  doc.scope.unknowns[0].critical = true; doc.scope.unknowns[0].blocks = ['business_review', 'technical_handoff']; doc.scope.unknowns[0].resolution = { kind: 'decision', decisionId: oldId };
  const parsed = parseEngagementFile(JSON.stringify(doc)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toEqual(expect.arrayContaining(['contradiction_open', 'critical_unknown_unresolved']));
  expect(codes(deriveReadiness(parsed.document, {}), 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
});

it('does not accept parsed references to a revoked decision as current', () => {
  const doc = syntheticEngagement(); const id = 'dec_' + hex(900);
  doc.decisions.push({ id, status: 'active', shareable: false, statement: 'ERP owns', rationale: 'billing', responsibleRole: 'lead', decidedAt: T0, revokedReason: 'Withdrawn' });
  doc.discovery.contradictions[0].state = 'resolved'; doc.discovery.contradictions[0].decisionId = id;
  doc.scope.unknowns[0].critical = true; doc.scope.unknowns[0].blocks = ['business_review', 'technical_handoff']; doc.scope.unknowns[0].resolution = { kind: 'decision', decisionId: id };
  const parsed = parseEngagementFile(JSON.stringify(doc)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(codes(deriveReadiness(parsed.document, {}), 'business_review_ready')).toEqual(expect.arrayContaining(['contradiction_open', 'critical_unknown_unresolved']));
  expect(codes(deriveReadiness(parsed.document, {}), 'technical_handoff_ready')).toContain('critical_unknown_unresolved');
});
it('keeps unselected imported mapping obligations separate from current selected-mapping and whole-contract checks', async () => {
  const spec = fixture(); const validMapping = structuredClone(spec.mappings[0]); validMapping.id = 'm_valid';
  spec.mappings[0].fieldMappings.push({ ...spec.mappings[0].fieldMappings[0] });
  spec.mappings[0].goldenCases.push({ ...spec.mappings[0].goldenCases[0] });
  spec.mappings.push(validMapping);
  const result = await importRawV1(JSON.stringify(spec), deps()); if (!result.ok) throw new Error(result.errors.join('; '));
  expect(result.report.findings).toEqual(expect.arrayContaining([expect.stringContaining('duplicate targetField'), expect.stringContaining('repeated golden case')]));
  const doc = result.document;
  const count = (d: typeof doc, stage: 'business_review_ready' | 'technical_handoff_ready', code: string) => codes(deriveReadiness(d, {}), stage).filter(c => c === code).length;
  for (const stage of ['business_review_ready', 'technical_handoff_ready'] as const) {
    expect(count(doc, stage, 'imported_findings_undispositioned')).toBe(1);
    expect(count(doc, stage, 'mapping_contract_invalid')).toBe(0);
    expect(count(doc, stage, 'contract_semantic_issue')).toBe(0);
  }
  const recorded = applyEdit(doc, doc.revision.number, { op: 'disposition_import_findings', attachmentId: result.attachmentId, statement: 'Recorded legacy defects; delivery selection remains a separate obligation' }, deps());
  if (!recorded.ok) throw new Error(recorded.message);
  for (const stage of ['business_review_ready', 'technical_handoff_ready'] as const) expect(count(recorded.document, stage, 'imported_findings_undispositioned')).toBe(0);
  const badSelected = structuredClone(recorded.document); badSelected.technical.mappings[0].selectedForDelivery = true;
  expect(count(badSelected, 'technical_handoff_ready', 'mapping_contract_invalid')).toBe(1);
  expect(count(badSelected, 'technical_handoff_ready', 'contract_semantic_issue')).toBe(1);
  const otherSelected = structuredClone(recorded.document); otherSelected.technical.mappings[1].selectedForDelivery = true;
  expect(count(otherSelected, 'technical_handoff_ready', 'mapping_contract_invalid')).toBe(0);
  expect(count(otherSelected, 'technical_handoff_ready', 'contract_semantic_issue')).toBe(1);
});
