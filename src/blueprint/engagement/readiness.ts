import { validateMappingSet } from '../../domain/mapping/MappingContract';
import type { EngagementDocument, MappingRecord } from './document';
import type { RecordRef } from './records';
import { acceptanceState, latestBaseline } from './baselines';
import { digestCanonical } from './canonical';
import { projectTechnicalContract, semanticFindings } from './contract';

export interface TechnicalCheckResult { ok: boolean; issues: string[]; goldenPassed: number; goldenTotal: number; coveredDesignDigest: string }
/** Machine validation of the WHOLE current technical contract (Codex R24/R25): produced by the workbench worker (`validate_contract`, a non-executing linear pass over every mapping, not a batch), bound to the contract digest it covered. Execution evidence is the separate per-mapping `TechnicalCheckResult`; neither substitutes for the other. `reasons` is reserved for the executable-envelope question and never gates — no runtime or approval authority is implied. */
export interface ContractValidationResult { coveredContractDigest: string; ok: boolean; issues: string[]; reasons: string[] }
/** `baselineId` selects the baseline the scope-acceptance stage is evaluated against (a package for a historical baseline passes its own id — Codex R22); absent, the latest baseline is used. */
export interface ReadinessInputs { technicalChecks?: Record<string, TechnicalCheckResult>; contractValidation?: ContractValidationResult; audienceDigestFor?: (baselineId: string, audience: 'internal_full' | 'external_review') => string | undefined; baselineId?: string }
export interface Finding { code: string; message: string; records: RecordRef[]; nextAction: string }
export interface StageResult { status: 'met' | 'blocked' | 'unavailable'; findings: Finding[]; limit: string; integrationReady?: boolean }
export interface Readiness { profile: EngagementDocument['context']['profile']; stages: { draft_preservable: StageResult; business_review_ready: StageResult; scope_acceptance_recorded: StageResult; technical_handoff_ready: StageResult; platform_preparation: StageResult } }

/** The exact subset the compute worker tests; a check is current only when its digest equals this value. */
export function mappingDesignDigest(mapping: Pick<MappingRecord, 'id' | 'fieldMappings' | 'goldenCases'>): string {
  return digestCanonical({ id: mapping.id, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases });
}
const active = <T extends { status: string }>(list: T[]): T[] => list.filter(r => r.status === 'active');
const substantive = (text: string): boolean => !!text.trim();
const finding = (code: string, message: string, nextAction: string, records: RecordRef[] = []): Finding => ({ code, message, records, nextAction });
const stage = (findings: Finding[], limit: string, extra: Partial<StageResult> = {}): StageResult => ({ status: findings.length ? 'blocked' : 'met', findings, limit, ...extra });
const resolvedByDecision = (doc: EngagementDocument, id: string | undefined): boolean => !!id && doc.decisions.some(d => d.id === id && d.status === 'active' && !d.supersededById && d.revokedReason === undefined && (!!d.statement.trim() || !!d.selectedValue?.trim()) && !!d.rationale.trim() && !!d.responsibleRole.trim());

function businessReview(doc: EngagementDocument): Finding[] {
  const f: Finding[] = [];
  if (!doc.context.purpose.trim()) f.push(finding('purpose_missing', 'Engagement purpose is empty', 'Record the purpose in Engagement'));
  if (!active(doc.scope.outcomes).some(o => substantive(o.statement))) f.push(finding('outcomes_missing', 'No substantive active outcome', 'Add at least one outcome in Scope'));
  if (!active(doc.scope.requirements).some(r => substantive(r.statement)) && !active(doc.delivery.deliverables).some(d => substantive(d.title))) f.push(finding('requirement_or_deliverable_missing', 'No substantive active requirement or deliverable', 'Promote an answer or add a deliverable'));
  if (!active(doc.scope.inclusions).some(i => substantive(i.statement)) || !active(doc.scope.exclusions).some(e => substantive(e.statement))) f.push(finding('inclusions_exclusions_missing', 'Inclusions and exclusions must both be explicit', 'Add substantive inclusions and exclusions in Scope'));
  const unowned = active(doc.delivery.deliverables).filter(d => !d.responsibleRole.trim());
  if (!doc.context.responsibleStaffRole.trim() || unowned.length) f.push(finding('responsibility_missing', 'Responsibility is unassigned', 'Name the responsible staff role and a responsible role per deliverable', unowned.map(d => ({ type: 'deliverable', id: d.id }))));
  if (!active(doc.delivery.acceptanceCriteria).some(a => substantive(a.statement))) f.push(finding('acceptance_criteria_missing', 'No substantive active acceptance criterion', 'Add acceptance criteria in Delivery'));
  if (doc.delivery.commercialInputs.disposition === 'unknown') f.push(finding('commercial_inputs_undispositioned', 'Commercial inputs have no disposition', 'Mark commercial inputs provided or explicitly deferred; empty prices stay unknown'));
  for (const inc of active(doc.scope.inclusions)) {
    if (inc.disposition.kind === 'linked' && !doc.links.some(l => l.kind === 'delivers' && l.from.id === inc.id && active(doc.delivery.deliverables).some(d => d.id === l.to.id && substantive(d.title)))) f.push(finding('inclusion_unlinked', `Inclusion ${inc.id} links to no substantive active deliverable`, 'Link it to a deliverable or record an unresolved disposition with owner and condition', [{ type: 'inclusion', id: inc.id }]));
    if (inc.disposition.kind === 'unresolved' && (!substantive(inc.disposition.ownerRole) || !substantive(inc.disposition.condition))) f.push(finding('inclusion_unresolved_incomplete', `Inclusion ${inc.id} lacks an unresolved owner or condition`, 'Record both a responsible owner and a resolution condition', [{ type: 'inclusion', id: inc.id }]));
  }
  for (const c of doc.discovery.contradictions) if (c.state === 'open' || !resolvedByDecision(doc, c.decisionId)) f.push(finding('contradiction_open', `Contradiction ${c.id} has no selected value`, 'Resolve it with a decision, rationale and responsible role', [{ type: 'contradiction', id: c.id }]));
  for (const u of doc.scope.unknowns) {
    if (!u.critical || !u.blocks.includes('business_review')) continue;
    const res = u.resolution; // narrow once; TypeScript does not narrow optional chains inside callbacks
    const assumptionId = res && res.kind === 'assumption' ? res.assumptionId : undefined; const decisionId = res && res.kind === 'decision' ? res.decisionId : undefined;
    const assumption = assumptionId ? active(doc.scope.assumptions).find(a => a.id === assumptionId) : undefined;
    const resolved = decisionId ? resolvedByDecision(doc, decisionId) : !!assumption && assumption.reviewable && substantive(assumption.statement) && substantive(assumption.ownerRole) && substantive(assumption.condition);
    if (!resolved) f.push(finding('critical_unknown_unresolved', `Critical unknown ${u.id} blocks business review`, 'Resolve by decision or an explicitly reviewable assumption with owner and condition', [{ type: 'unknown', id: u.id }]));
  }
  f.push(...openObligations(doc));
  return f;
}
/** Obligations that block both review stages regardless of profile (Codex R13/R6): undispositioned change requests and undispositioned import findings. */
function openObligations(doc: EngagementDocument): Finding[] {
  const f: Finding[] = [];
  for (const cr of doc.delivery.changeRequests) if (cr.state !== 'dispositioned' || !cr.disposition?.trim()) f.push(finding('change_request_open', `Change request ${cr.id} awaits disposition`, 'Record the disposition of affected deliverables, tests and acceptance criteria, then mark the change request dispositioned', [{ type: 'change_request', id: cr.id }]));
  for (const a of doc.attachments) if (a.findings.length && !doc.technical.importDispositions.some(d => d.attachmentId === a.id && d.statement.trim())) f.push(finding('imported_findings_undispositioned', `Imported original ${a.id} carries ${a.findings.length} semantic finding(s)`, 'Review the migration report and record a disposition; the original is preserved, never repaired'));
  return f;
}
function technicalHandoff(doc: EngagementDocument, inputs: ReadinessInputs): StageResult {
  const f: Finding[] = []; const integration = doc.context.profile === 'integration_design';
  const selected = active(doc.technical.mappings).filter(m => m.selectedForDelivery);
  f.push(...openObligations(doc));
  if (!integration) {
    if (selected.length) f.push(finding('profile_conflict_selected_mapping', 'Business-only profile cannot select mappings for delivery', 'Change the profile or deselect the mappings', selected.map(m => ({ type: 'mapping', id: m.id }))));
    if (!doc.technical.notApplicable.some(n => n.section === 'integration_design' && n.reason.trim())) f.push(finding('not_applicable_reason_missing', 'Integration design is not applicable without a recorded reason', 'Record why integration sections are not applicable'));
  } else if (doc.technical.notApplicable.some(n => n.section === 'integration_design')) f.push(finding('not_applicable_conflicts_profile', 'Integration design cannot be not applicable under the integration profile', 'Remove the not-applicable marker or change the profile'));
  const covered = (id: string) => doc.links.some(l => {
    if (l.from.type !== 'requirement' || l.from.id !== id) return false;
    if (l.kind === 'satisfied_by' && l.to.type === 'deliverable') return active(doc.delivery.deliverables).some(d => d.id === l.to.id && substantive(d.title));
    if (l.kind === 'tested_by' && l.to.type === 'mapping') return active(doc.technical.mappings).some(m => m.id === l.to.id && m.selectedForDelivery && m.testsApplicability === 'applicable' && m.fieldMappings.length > 0 && m.goldenCases.length > 0);
    return false;
  });
  for (const r of active(doc.scope.requirements)) if (!covered(r.id) && !r.coverageJustification?.trim()) f.push(finding('requirement_uncovered', `Requirement ${r.id} has no deliverable/test coverage or justification`, 'Link a deliverable or mapping test, or record a nontechnical justification', [{ type: 'requirement', id: r.id }]));
  for (const a of active(doc.delivery.acceptanceCriteria)) if (a.tolerance.required && !a.tolerance.value?.trim()) f.push(finding('tolerance_unspecified', `Acceptance criterion ${a.id} requires a tolerance`, 'Specify the tolerance value', [{ type: 'acceptance_criterion', id: a.id }]));
  for (const u of doc.scope.unknowns) { const res = u.resolution; const decisionId = res && res.kind === 'decision' ? res.decisionId : undefined; if (u.critical && u.blocks.includes('technical_handoff') && !resolvedByDecision(doc, decisionId)) f.push(finding('critical_unknown_unresolved', `Critical technical unknown ${u.id} is unresolved`, 'A decision with rationale and responsible role (not an assumption) must resolve technical unknowns', [{ type: 'unknown', id: u.id }])); }
  for (const r of active(doc.scope.risks)) if (!r.disposition?.trim()) f.push(finding('risk_without_disposition', `Risk ${r.id} has no disposition`, 'Record accept/mitigate/transfer with rationale', [{ type: 'risk', id: r.id }]));
  if (integration) {
    // Codex R6: applicable sections must be complete and resolved; an empty design is never handoff-ready.
    const systems = active(doc.technical.systems); const objects = active(doc.technical.objects); const ownership = active(doc.technical.ownership);
    if (!systems.length) f.push(finding('systems_missing', 'No active system in the technical design', 'Add the systems in scope'));
    if (!objects.length) f.push(finding('objects_missing', 'No active object in the technical design', 'Add the objects and keys in scope'));
    if (!selected.length) f.push(finding('no_mapping_selected', 'No mapping is selected for delivery', 'Select the mappings to deliver, or change the profile to business-only with a reason'));
    for (const s of systems) if (!s.role || !s.vendor?.trim() || !s.authModel?.trim()) f.push(finding('system_incomplete', `System ${s.id} lacks role, vendor or auth model`, 'Complete the system record', [{ type: 'system', id: s.id }]));
    for (const o of objects) {
      if (!o.systemId || !systems.some(s => s.id === o.systemId)) f.push(finding('object_system_unresolved', `Object ${o.id} does not resolve to an active system`, 'Select the owning system', [{ type: 'object', id: o.id }]));
      if (!o.apiObject?.trim()) f.push(finding('object_api_missing', `Object ${o.id} has no API object`, 'Name the API object', [{ type: 'object', id: o.id }]));
      if (!o.keyFields.length || o.keyFields.some(key => !key.trim())) f.push(finding('object_key_missing', `Object ${o.id} has no usable key field`, 'Record nonblank external/primary key fields', [{ type: 'object', id: o.id }]));
    }
    for (const o of ownership) if (!o.objectId || !objects.some(x => x.id === o.objectId) || !o.ownerSystemId || !systems.some(s => s.id === o.ownerSystemId) || !o.conflictPolicy) f.push(finding('ownership_unresolved', `Ownership ${o.id} lacks a resolved entity, owner or conflict policy`, 'Complete the ownership rule', [{ type: 'ownership', id: o.id }]));
    for (const t of active(doc.technical.transports)) if (!t.fromSystemId || !t.toSystemId || !t.owner || !systems.some(s => s.id === t.fromSystemId) || !systems.some(s => s.id === t.toSystemId)) f.push(finding('transport_unresolved', `Transport ${t.id} lacks resolved endpoints or an owner`, 'Complete the transport record', [{ type: 'transport', id: t.id }]));
  }
  if (integration) for (const m of selected) {
    const ref: RecordRef[] = [{ type: 'mapping', id: m.id }];
    if (m.testsApplicability === 'not_applicable') { f.push(finding('mapping_tests_not_applicable_while_selected', `Mapping ${m.id} is selected for delivery but its tests are marked not applicable`, 'Restore test applicability or deselect the mapping', ref)); continue; }
    const objects = active(doc.technical.objects);
    if (!m.sourceObjectId || !m.targetObjectId || !objects.some(o => o.id === m.sourceObjectId) || !objects.some(o => o.id === m.targetObjectId)) f.push(finding('design_reference_unresolved', `Mapping ${m.id} does not resolve both objects`, 'Select active source and target objects', ref));
    if (!active(doc.technical.ownership).some(o => o.objectId === m.targetObjectId)) f.push(finding('ownership_missing', `No ownership rule for the target of mapping ${m.id}`, 'Add an ownership rule for the target object', ref));
    const contract = validateMappingSet(m.fieldMappings);
    if (contract.ok === false) f.push(finding('mapping_contract_invalid', `Mapping ${m.id}: ${contract.issues.join('; ')}`, 'Repair the field mappings against the canonical contract', ref));
    if (!m.goldenCases.length) f.push(finding('golden_cases_missing', `Mapping ${m.id} has no synthetic golden case`, 'Add at least one golden case', ref));
    const check = inputs.technicalChecks?.[m.id];
    if (!check) f.push(finding('synthetic_tests_not_run', `Mapping ${m.id} has no synthetic test result`, 'Run the synthetic tests in the workbench; a skipped check is not a pass', ref));
    else if (check.coveredDesignDigest !== mappingDesignDigest(m)) f.push(finding('synthetic_tests_stale', `Mapping ${m.id} changed since its last synthetic test`, 'Re-run the synthetic tests', ref));
    else if (check.ok === false || check.goldenPassed !== check.goldenTotal || check.goldenTotal !== m.goldenCases.length) f.push(finding('synthetic_tests_failed', `Mapping ${m.id}: ${check.issues.join('; ') || 'golden cases failed'}`, 'Fix the mapping or the expected result', ref));
  }
  if (integration && selected.length) {
    // Codex R24 (spec §7/§10.8): acknowledging HISTORICAL import findings (`disposition_import_findings`) never substitutes for machine-checked validity of the CURRENT technical contract. Two checks on current content: the synchronous semantic rule set, and validator evidence bound to the contract digest (absent or stale evidence fails closed; a skipped check is not a pass).
    const contract = projectTechnicalContract(doc);
    if (contract.ok === false) { if (!f.length) f.push(finding('contract_not_projectable', `The technical contract cannot be stated: ${contract.unsupported.map(x => `${x.path}: ${x.reason}`).join('; ')}`, 'Complete the technical records named; nothing is synthesized', [])); }
    else {
      for (const issue of semanticFindings(contract.contract)) f.push(finding('contract_semantic_issue', `Current technical contract: ${issue}`, 'Repair the current design (retire or re-alias the duplicate, resolve the reference, rename the golden case); an import disposition does not clear this', []));
      const v = inputs.contractValidation;
      if (!v) f.push(finding('contract_validation_not_run', 'The current technical contract has no validation result', 'Run the synthetic tests in the workbench, which also validates the contract; an unavailable validator is not a pass', []));
      else if (v.coveredContractDigest !== contract.digest) f.push(finding('contract_validation_stale', 'The technical contract changed since it was validated', 'Re-run the synthetic tests to re-validate the contract', []));
      else if (v.ok === false) f.push(finding('contract_validation_failed', `Contract validation: ${v.issues.join('; ')}`, 'Repair the design and re-validate', []));
    }
  }
  return stage(f, 'Synthetic tests do not prove live vendor compatibility, credentials or deployment readiness.', { integrationReady: integration && !f.length });
}
export function deriveReadiness(doc: EngagementDocument, inputs: ReadinessInputs): Readiness {
  const baseline = inputs.baselineId !== undefined ? doc.history.baselines.find(b => b.id === inputs.baselineId) : latestBaseline(doc); const scope: Finding[] = [];
  if (!baseline) scope.push(finding('no_baseline', inputs.baselineId !== undefined ? `Baseline ${inputs.baselineId} does not exist` : 'No review baseline exists', 'Choose Freeze baseline in Delivery and acceptance'));
  else { const state = acceptanceState(doc, baseline.id, inputs.audienceDigestFor ?? (() => undefined)); if (!state.current && state.reason) scope.push(finding(state.reason, `Scope acceptance is not current: ${state.reason}`, 'Record or reconfirm an unconditional external acceptance of the current baseline', [])); }
  return { profile: doc.context.profile, stages: {
    draft_preservable: stage([], 'No implication of business or technical completeness.'),
    business_review_ready: stage(businessReview(doc), 'Means ready to review, not accepted or legally approved.'),
    scope_acceptance_recorded: stage(scope, 'Identity/authenticity and omitted-content acceptance are not established.'),
    technical_handoff_ready: technicalHandoff(doc, inputs),
    platform_preparation: { status: 'unavailable', findings: [], limit: 'Unavailable in P2. No proposed capability, business acceptance or green technical check grants runtime authority.' },
  } };
}
