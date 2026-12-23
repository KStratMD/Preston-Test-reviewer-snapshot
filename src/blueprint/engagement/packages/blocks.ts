import type { ProjectedPackageModel, CoveredContent } from './projection';

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string } | { kind: 'paragraph'; text: string } | { kind: 'list'; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] } | { kind: 'code'; text: string } | { kind: 'note'; text: string };
const h = (level: 1 | 2 | 3, text: string): Block => ({ kind: 'heading', level, text });
const p = (text: string): Block => ({ kind: 'paragraph', text });
const list = (items: string[], empty: string): Block => items.length ? { kind: 'list', items } : p(empty);
const table = (headers: string[], rows: string[][], empty: string): Block => rows.length ? { kind: 'table', headers, rows } : p(empty);
const note = (text: string): Block => ({ kind: 'note', text });
const readable = (key: string): string => key.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
const OMITTED = 'This section is not included in the external review package.';
/** Every artifact carries the generation time (spec §6), so artifact bytes differ per generation while the audience digest, computed over the model only, does not. */
const status = (m: ProjectedPackageModel, generatedAt: string): Block => note(`Draft for review · baseline ${m.baselineRef} · ${m.audience === 'external_review' ? 'external review package' : 'internal full package'} · generated ${generatedAt} · not a signed or legally approved document.`);
const active = <T extends { status: string }>(l: T[]): T[] => l.filter(r => r.status === 'active');
const linked = (c: CoveredContent, type: string, id: string): boolean => c.links.some(l => (l.from.type === type && l.from.id === id) || (l.to.type === type && l.to.id === id));
const retiredSuffix = (record: { status: string; retiredReason?: string }): string => record.status === 'retired' ? ` (retired: ${record.retiredReason?.trim() || 'reason not recorded'})` : '';
const uniqueLabel = <T extends { id: string }>(rows: T[], row: T, label: (record: T) => string): string => {
  const text = label(row);
  return `${text}${rows.some(other => other.id !== row.id && label(other) === text) ? ` (${row.id})` : ''}`;
};
const ownershipConsumers = (o: CoveredContent['technical']['ownership'][number], systems: CoveredContent['technical']['systems']): string => {
  const legacyRef = o.legacy?.refs.consumers;
  const legacyConsumers = Array.isArray(legacyRef) ? legacyRef : undefined;
  const originalIds = o.legacy?.originalConsumerIds;
  const mappedIds = originalIds && originalIds.length === legacyConsumers?.length
    ? originalIds.filter((id): id is string => id !== null)
    : legacyConsumers?.map(alias => systems.find(s => s.legacy?.alias === alias)?.id).filter((id): id is string => id !== undefined);
  const unchanged = !o.legacy?.consumerSelectionEdited && mappedIds !== undefined && mappedIds.length === o.consumerSystemIds.length && mappedIds.every((id, i) => id === o.consumerSystemIds[i]);
  return unchanged && legacyConsumers
    ? legacyConsumers.map(alias => { const system = systems.find(s => s.legacy?.alias === alias); return system ? `${uniqueLabel(systems, system, s => s.legacy?.alias ?? s.id)}${retiredSuffix(system)}` : `unresolved: ${alias}`; }).join(', ')
    : o.consumerSystemIds.map(id => { const system = systems.find(s => s.id === id); return system ? `${uniqueLabel(systems, system, s => s.legacy?.alias ?? s.id)}${retiredSuffix(system)}` : id; }).join(', ');
};
const decisionState = (d: CoveredContent['decisions'][number]): string => [d.status === 'retired' ? 'retired' : '', d.supersededById !== undefined ? 'superseded' : '', d.revokedReason !== undefined ? 'revoked' : ''].filter(Boolean).join(', ') || 'current';
const canonicalSettings = ({ transformationConfig, defaultValue, cardinality }: CoveredContent['technical']['mappings'][number]['fieldMappings'][number]): string => {
  // JSON omits absent settings while preserving explicit null, false, zero and empty defaults.
  const settings = JSON.stringify({ transformationConfig, defaultValue, cardinality });
  return settings === '{}' ? '' : settings;
};
/** Retained declarations remain separate from current engagement records and readiness/approval evidence. */
function retainedV1Blocks(v: CoveredContent['technical']['v1']): Block[] {
  return [
    h(2, 'Retained v1 declarations (draft; not executed or approved)'),
    note('Recorded metadata and approval settings are assertions, not current verification or approval.'),
    h(3, 'Metadata assertions'), table(['Metadata field', 'Recorded value'], Object.entries(v.metadata).map(([key, value]) => [key, value]), '{}'),
    h(3, 'Goals and success criteria'), table(['Id', 'Statement', 'Success criteria', 'Measurable'], v.goals.map(g => [g.id, g.statement, JSON.stringify(g.successCriteria), String(g.measurable)]), '[]'),
    h(3, 'Exception dispositions'), table(['Id', 'Type', 'Description', 'Severity', 'Disposition'], v.exceptions.map(e => [e.id, e.type, e.description, e.severity, e.disposition]), '[]'),
    h(3, 'Approval settings'), table(['Separation of duties', 'Required approvers', 'Roles'], v.approvals ? [[String(v.approvals.separationOfDuties), String(v.approvals.requiredApprovers), JSON.stringify(v.approvals.roles)]] : [], 'No explicit approval settings recorded.'),
    h(3, 'Test-plan terms'), table(['Test-plan term', 'Recorded value'], [['Fixture sets', JSON.stringify(v.testPlan.fixtureSets)], ['Golden records', JSON.stringify(v.testPlan.goldenRecords)], ['Acceptance terms', JSON.stringify(v.testPlan.acceptance)], ['Amount tolerance (minor units)', v.testPlan.tolerances.amountMinorUnits === undefined ? 'Not recorded.' : String(v.testPlan.tolerances.amountMinorUnits)]], ''),
    h(3, 'Adapter requirements'), table(['System', 'Capabilities'], v.adapterRequirements.map(a => [a.system, JSON.stringify(a.capabilities)]), '[]'),
    h(3, 'Open questions'), list(v.openQuestions, '[]'),
    h(3, 'Retained exclusions'), list(v.exclusions, '[]'),
    h(3, 'Proposal inputs'), table(['Phases', 'Pricing placeholder', 'SOW sections'], v.proposalInputs ? [[JSON.stringify(v.proposalInputs.phases), v.proposalInputs.pricingPlaceholder, JSON.stringify(v.proposalInputs.sowSections)]] : [], 'No explicit proposal inputs recorded.'),
    h(3, 'Outcome terms'), table(['Id', 'Unit', 'Verification', 'Attribution rule'], v.outcomes.map(o => [o.id, o.unit, o.verification, o.attributionRule]), '[]'),
    h(3, 'Transformation declarations (inert; not executed)'), { kind: 'code', text: JSON.stringify(v.transformations, null, 2) },
  ];
}

export function buildDiscoveryBlocks(m: ProjectedPackageModel, generatedAt: string): Block[] {
  const out: Block[] = [h(1, `Discovery: ${m.title}`), status(m, generatedAt), h(2, 'Purpose'), p(m.purpose || 'Purpose not yet recorded.')];
  if (!m.internal) return [...out, h(2, 'Outcomes'), table(['Outcome', 'Reference'], m.outcomes.map(item => [item.statement, item.ref]), 'No shared outcomes.'), h(2, 'Open items'), list(m.gaps, 'No open items in the shared scope.'), h(2, 'Questionnaire, responses, contradictions and provenance'), p(OMITTED)];
  const c: CoveredContent = m.internal.content;
  const questionRefs = new Set([...c.discovery.responses.map(r => r.questionId), ...c.discovery.contradictions.map(x => x.questionId)]);
  const responseRefs = new Set([...c.discovery.contradictions.flatMap(x => x.responseIds), ...c.scope.requirements.flatMap(r => r.sourceResponseIds)]);
  return [...out,
    h(2, 'Current customer reference'), table(['Current customer reference'], [[c.context.customerRef.trim() ? c.context.customerRef : 'Not recorded.']], ''),
    h(2, 'Responsibilities and delivery process'), table(['Responsible staff role', 'Delivery process'], [[c.context.responsibleStaffRole.trim() ? c.context.responsibleStaffRole : 'Not recorded.', c.context.deliveryProcess.trim() ? c.context.deliveryProcess : 'Not recorded.']], ''),
    h(2, 'Current process'), p(c.context.currentProcess || 'Not recorded.'),
    h(2, 'Questionnaire coverage'), table(['Id', 'Status', 'Retired reason', 'Question', 'Applicability', 'Reason'], c.discovery.questions.filter(q => q.status === 'active' || questionRefs.has(q.id)).map(q => [q.id, q.status, q.retiredReason ?? '', q.text, q.applicability, q.notApplicableReason ?? '']), 'No questions recorded.'),
    h(2, 'Responses'), table(['Id', 'Status', 'Retired reason', 'Question ID', 'Question', 'Respondent', 'Recorded', 'Evidence label', 'Response', 'Source'], c.discovery.responses.filter(r => r.status === 'active' || responseRefs.has(r.id) || linked(c, 'response', r.id)).map(r => [r.id, r.status, r.retiredReason ?? '', r.questionId, c.discovery.questions.find(q => q.id === r.questionId)?.text ?? r.questionId, `${r.respondentRole} (${r.respondentRef})`, `${r.recordedByRole} @ ${r.recordedAt}`, r.evidenceLabel, r.text, r.sourceRef ?? '']), 'No responses recorded.'),
    h(2, 'Contradictions'), table(['Id', 'Question ID', 'Status', 'Retired reason', 'State', 'Responses', 'Decision'], c.discovery.contradictions.map(x => [x.id, x.questionId, x.status, x.retiredReason ?? '', x.state, x.responseIds.join(', '), x.decisionId ?? 'unresolved']), 'No contradictions recorded.'),
    h(2, 'Assumptions'), table(['Id', 'Status', 'Retired reason', 'Statement', 'Owner', 'Condition', 'Reviewable'], c.scope.assumptions.filter(a => a.status === 'active' || c.scope.unknowns.some(u => u.resolution?.kind === 'assumption' && u.resolution.assumptionId === a.id) || linked(c, 'assumption', a.id)).map(a => [a.id, a.status, a.retiredReason ?? '', a.statement, a.ownerRole, a.condition, String(a.reviewable)]), 'No assumptions.'),
    h(2, 'Risks'), table(['Id', 'Status', 'Retired reason', 'Statement', 'Severity', 'Disposition', 'Mitigation'], c.scope.risks.filter(r => r.status === 'active' || linked(c, 'risk', r.id)).map(r => [r.id, r.status, r.retiredReason ?? '', r.statement, r.severity, r.disposition ?? 'undispositioned', r.mitigation?.trim() ? r.mitigation : 'Not recorded.']), 'No risks.'),
    h(2, 'Unknowns'), table(['Id', 'Status', 'Retired reason', 'Statement', 'Critical', 'Owner', 'Resolution condition', 'Resolution', 'Potential blocking stages'], c.scope.unknowns.map(u => [u.id, u.status, u.retiredReason ?? '', u.statement, String(u.critical), u.ownerRole, u.resolutionCondition, u.resolution ? `${u.resolution.kind}: ${u.resolution.kind === 'decision' ? u.resolution.decisionId : u.resolution.assumptionId}` : 'Unresolved', u.blocks.join(', ')]), 'No unknowns.'),
    h(2, 'Follow-ups'), table(['Text', 'Owner', 'Condition', 'State'], active(c.discovery.followUps).map(f => [f.text, f.ownerRole, f.condition, f.state]), 'No follow-ups.'),
    h(2, 'Source provenance'), table(['Id', 'Status', 'Retired reason', 'Label', 'Statement', 'Source', 'Observed at', 'Environment', 'Limitations'], c.evidence.filter(e => e.status === 'active' || linked(c, 'evidence', e.id)).map(e => [e.id, e.status, e.retiredReason ?? '', e.label, e.statement, e.sourceRef ?? '', e.observedAt?.trim() ? e.observedAt : 'Not recorded.', e.environment?.trim() ? e.environment : 'Not recorded.', e.limitations ?? '']), 'No evidence recorded.'),
    h(2, 'Interview notes'), p(c.discovery.interviewNotes || 'None.')];
}
const tolerance = (t: { required: boolean; value?: string }): string => t.value ? `${t.value}${t.required ? '' : ' (optional)'}` : t.required ? 'REQUIRED — not yet stated' : 'not required';
export function buildScopeProposalBlocks(m: ProjectedPackageModel, generatedAt: string): Block[] {
  const head: Block[] = [h(1, `Scope and proposal: ${m.title}`), status(m, generatedAt), note('Draft layout. Confirm the format with your team before sharing a final proposal.')];
  if (!m.internal) return [...head,
    h(2, 'Included work'), table(['Included work', 'Reference'], m.inclusions.map(item => [item.statement, item.ref]), 'No shared inclusions.'), h(2, 'Excluded work'), table(['Excluded work', 'Reference'], m.exclusions.map(item => [item.statement, item.ref]), 'No shared exclusions.'),
    h(2, 'Requirements'), table(['Statement', 'Type', 'Reference'], m.requirements.map(r => [r.statement, readable(r.kind), r.ref]), 'No shared requirements.'),
    h(2, 'Decisions'), table(['Decision', 'Selected value', 'Decided', 'Reference'], m.decisions.map(d => [d.statement, d.selectedValue ?? '', d.decidedAt, d.ref]), 'No shared decisions.'),
    h(2, 'Deliverables and responsibilities'), table(['Deliverable', 'Responsible role', 'Reference'], m.deliverables.map(d => [d.title, /^[a-z]+(?:_[a-z]+)+$/.test(d.responsibleRole) ? readable(d.responsibleRole) : d.responsibleRole, d.ref]), 'No shared deliverables.'),
    h(2, 'Milestones'), table(['Milestone', 'Reference'], m.milestones.map(item => [item.title, item.ref]), 'No shared milestones.'),
    h(2, 'Acceptance matrix'), table(['Criterion', 'Tolerance', 'Deliverable reference', 'Reference'], m.acceptanceCriteria.map(a => [a.statement, tolerance(a.tolerance), a.deliverableRefs?.join(', ') ?? '', a.ref]), 'No shared acceptance criteria.'),
    h(2, 'Traceability'), table(['Relationship', 'Item reference', 'Deliverable reference'], m.links.map(l => [l.kind === 'satisfied_by' ? 'Met by' : l.kind === 'delivers' ? 'Delivered in' : readable(l.kind), l.from, l.to]), 'No shared links.'),
    h(2, 'Open items'), list(m.gaps, 'No open items in the shared scope.'),
    h(2, 'Estimate basis and commercial inputs'), p(OMITTED)];
  // Codex R8: the internal full package renders the complete typed covered content; sharing classification is shown, never used as a filter here.
  const c = m.internal.content; const ci = c.delivery.commercialInputs; const share = (r: { shareable: boolean; externalAlias?: string }) => r.shareable ? `shared as ${r.externalAlias ?? '(alias missing)'}` : 'internal';
  const decisionShare = (d: CoveredContent['decisions'][number]): string => {
    const state = decisionState(d); if (state === 'current') return share(d);
    return `${d.shareable ? 'marked shareable' : 'internal'}; omitted from external review (${state})${d.externalAlias ? `; persisted alias ${d.externalAlias}` : ''}`;
  };
  const dl = (id?: string) => { const deliverable = c.delivery.deliverables.find(d => d.id === id); return deliverable ? `${uniqueLabel(c.delivery.deliverables, deliverable, d => d.title)}${retiredSuffix(deliverable)}` : ''; };
  const historicalScope: string[][] = [
    ...c.scope.inclusions.filter(r => r.status === 'retired' && linked(c, 'inclusion', r.id)).map(r => ['inclusion', r.id, r.status, r.retiredReason ?? '', r.statement, r.disposition.kind]),
    ...c.scope.requirements.filter(r => r.status === 'retired' && linked(c, 'requirement', r.id)).map(r => ['requirement', r.id, r.status, r.retiredReason ?? '', r.statement, `${r.kind}; sources: ${r.sourceResponseIds.join(', ')}`]),
    ...c.scope.options.filter(r => r.status === 'retired' && linked(c, 'option', r.id)).map(r => ['option', r.id, r.status, r.retiredReason ?? '', r.statement, `decision: ${r.decisionId ?? 'unresolved'}`]),
    ...c.delivery.acceptanceCriteria.filter(r => r.status === 'retired' && linked(c, 'acceptance_criterion', r.id)).map(r => ['acceptance_criterion', r.id, r.status, r.retiredReason ?? '', r.statement, `deliverable: ${dl(r.deliverableId)}; tolerance: ${tolerance(r.tolerance)}`]),
    ...c.delivery.deliverables.filter(r => r.status === 'retired' && (linked(c, 'deliverable', r.id) || c.delivery.acceptanceCriteria.some(a => a.deliverableId === r.id))).map(r => ['deliverable', r.id, r.status, r.retiredReason ?? '', r.title, `${r.responsibleRole}; ${r.description ?? ''}`]),
  ];
  const out: Block[] = [...head,
    h(2, 'Included work'), table(['Id', 'Statement', 'Disposition', 'Sharing'], active(c.scope.inclusions).map(i => [i.id, i.statement, i.disposition.kind === 'linked' ? 'linked to deliverables' : `unresolved — ${i.disposition.ownerRole}: ${i.disposition.condition}`, share(i)]), 'No inclusions.'),
    h(2, 'Excluded work'), table(['Id', 'Statement', 'Sharing'], active(c.scope.exclusions).map(e => [e.id, e.statement, share(e)]), 'No exclusions.'),
    h(2, 'Requirements'), table(['Id', 'Kind', 'Statement', 'Sources', 'Sharing'], active(c.scope.requirements).map(r => [r.id, r.kind, r.statement, r.sourceResponseIds.join(', '), share(r)]), 'No requirements.'),
    h(2, 'Outcomes'), table(['Id', 'Statement', 'Sharing'], active(c.scope.outcomes).map(o => [o.id, o.statement, share(o)]), 'No outcomes.'),
    h(2, 'Decisions (including history)'), table(['Id', 'Decision', 'State', 'Rationale', 'Responsible', 'Decided', 'Selected value', 'Superseded by', 'Revoked reason', 'Retired reason', 'Sharing'], c.decisions.map(d => [d.id, d.statement, decisionState(d), d.rationale, d.responsibleRole, d.decidedAt, d.selectedValue ?? '', d.supersededById ?? '', d.revokedReason ?? '', d.retiredReason ?? '', decisionShare(d)]), 'No decisions.'),
    h(2, 'Deliverables and responsibilities'), table(['Id', 'Deliverable', 'Responsible role', 'Description', 'Sharing'], active(c.delivery.deliverables).map(d => [d.id, d.title, d.responsibleRole, d.description ?? '', share(d)]), 'No deliverables.'),
    h(2, 'Milestones'), table(['Id', 'Milestone', 'Target', 'Sharing'], active(c.delivery.milestones).map(x => [x.id, x.title, x.target ?? '', share(x)]), 'No milestones.'),
    h(2, 'Acceptance matrix'), table(['Id', 'Criterion', 'Deliverable', 'Tolerance', 'Sharing'], active(c.delivery.acceptanceCriteria).map(a => [a.id, a.statement, dl(a.deliverableId), tolerance(a.tolerance), share(a)]), 'No acceptance criteria.'),
    h(2, 'Traceability'), table(['From', 'Link', 'To'], c.links.map(l => [`${l.from.type} ${l.from.id}`, l.kind, `${l.to.type} ${l.to.id}`]), 'No links.'),
    h(2, 'Linked retired scope records (historical)'), table(['Record type', 'Id', 'Status', 'Retired reason', 'Statement or title', 'Recorded context'], historicalScope, 'No linked retired scope records.'),
    h(2, 'Open items (shared-scope view)'), list(m.gaps, 'No open items in the shared scope.'),
    h(2, 'Estimate basis'), p(c.delivery.estimateBasis ?? 'Not recorded.')];
  return [...out,
    h(2, 'Commercial inputs (internal)'), table(['Disposition', 'Price', 'Basis', 'Internal notes'], [[ci.disposition, ci.price ?? 'unknown', ci.basis ?? '', ci.internalNotes ?? '']], ''),
    h(2, 'Options, constraints and dependencies'), list([...active(c.scope.options).map(o => `Option ${o.id}: ${o.statement} (decision: ${o.decisionId ?? 'unresolved'})`), ...active(c.scope.constraints).map(x => `Constraint: ${x.statement}`), ...active(c.scope.dependencies).map(x => `Dependency: ${x.statement}`)], 'None recorded.'),
    h(2, 'Change requests'), table(['Id', 'Status', 'Retired reason', 'Statement', 'State', 'Disposition'], c.delivery.changeRequests.map(x => [x.id, x.status, x.retiredReason ?? '', x.statement, x.state, x.disposition ?? '']), 'None.')];
}
export function buildTechnicalHandoffBlocks(m: ProjectedPackageModel, generatedAt: string): Block[] {
  const out: Block[] = [h(1, `Technical handoff: ${m.title}`), status(m, generatedAt)];
  if (!m.internal) return [...out, h(2, 'Requirements to be delivered'), table(['Statement', 'Type', 'Reference'], m.requirements.map(r => [r.statement, readable(r.kind), r.ref]), 'No shared requirements.'), h(2, 'Systems, transport, ownership, mappings, tests, architecture and operating notes'), p(OMITTED)];
  const c = m.internal.content; const t = c.technical; const na = t.notApplicable.map(n => `${n.section}: ${n.reason}`);
  const targetLabel = <T extends { id: string; legacy?: { alias: string }; status: string; retiredReason?: string }>(rows: T[], id?: string, legacy?: unknown): string => {
    if (id === undefined) return typeof legacy === 'string' ? `unresolved: ${legacy}` : 'unresolved';
    const row = rows.find(x => x.id === id);
    if (!row) return id;
    return `${uniqueLabel(rows, row, x => x.legacy?.alias ?? x.id)}${retiredSuffix(row)}`;
  };
  const sys = (id?: string, legacy?: unknown) => targetLabel(t.systems, id, legacy);
  const originalRef = (row: { legacy?: { refs: Record<string, string | string[]>; editedRefFields?: string[] } }, field: string, key: string): unknown => row.legacy?.editedRefFields?.includes(field) ? undefined : row.legacy?.refs[key];
  const overrideOwner = (owner: string) => {
    const matches = t.systems.filter(s => s.id === owner || s.legacy?.alias === owner);
    if (matches.length > 1) return `ambiguous owner ${owner} (matches ${matches.map(s => s.id).join(', ')})`;
    return matches.length === 1 ? sys(matches[0].id) : owner;
  };
  const obj = (id?: string, legacy?: unknown) => targetLabel(t.objects, id, legacy);
  const mappingLabel = (id: string) => { const mapping = t.mappings.find(x => x.id === id); return mapping ? `${uniqueLabel(t.mappings, mapping, x => x.legacy?.alias ?? x.id)}${retiredSuffix(mapping)}` : id; };
  const deliverableLabel = (id: string) => { const deliverable = c.delivery.deliverables.find(x => x.id === id); return deliverable ? `${uniqueLabel(c.delivery.deliverables, deliverable, d => d.title)}${retiredSuffix(deliverable)}` : id; };
  const systemFieldRefs = new Set([
    ...t.transports.flatMap(x => [x.fromSystemId, x.toSystemId]), ...t.objects.map(x => x.systemId),
    ...t.ownership.flatMap(x => [x.ownerSystemId, ...x.consumerSystemIds, ...x.fieldOverrides.map(f => f.owner)]),
  ]);
  const objectFieldRefs = new Set([
    ...t.ownership.map(x => x.objectId), ...t.mappings.flatMap(x => [x.sourceObjectId, x.targetObjectId]),
  ]);
  return [...out,
    ...(c.context.profile === 'business_only' ? [note('Business-only profile: integration sections are unassessed or not applicable; this document is never integration-ready.')] : []),
    h(2, 'Not-applicable technical sections'), list(na, 'No not-applicable reasons recorded.'),
    h(2, 'System catalog'), table(['Id', 'System', 'Role', 'Vendor', 'Edition', 'API version', 'Auth model', 'Evidence rung', 'Status', 'Retired reason'], t.systems.filter(s => s.status === 'active' || linked(c, 'system', s.id) || systemFieldRefs.has(s.id) || (s.legacy?.alias !== undefined && systemFieldRefs.has(s.legacy.alias))).map(s => [s.id, sys(s.id), s.role ?? '', s.vendor ?? '', s.edition?.trim() ? s.edition : 'Not recorded.', s.apiVersion ?? '', s.authModel ?? '', s.evidenceRung === undefined ? 'unassessed' : String(s.evidenceRung), s.status, s.retiredReason ?? '']), 'No systems recorded.'),
    h(2, 'Existing transport'), table(['Id', 'From', 'To', 'Owner', 'Product', 'Squire role', 'Status', 'Retired reason'], t.transports.filter(x => x.status === 'active' || linked(c, 'transport', x.id)).map(x => [x.id, sys(x.fromSystemId, originalRef(x, 'fromSystemId', 'from')), sys(x.toSystemId, originalRef(x, 'toSystemId', 'to')), x.owner ?? '', x.product ?? '', x.squireRole ?? '', x.status, x.retiredReason ?? '']), 'No transport recorded.'),
    h(2, 'Objects and keys'), table(['Object', 'System', 'API object', 'Key fields', 'Status', 'Retired reason'], t.objects.filter(o => o.status === 'active' || objectFieldRefs.has(o.id)).map(o => [obj(o.id), sys(o.systemId, originalRef(o, 'systemId', 'system')), o.apiObject ?? '', o.keyFields.join(', ') || 'missing', o.status, o.retiredReason ?? '']), 'No objects recorded.'),
    h(2, 'Ownership'), table(['Entity', 'Owner', 'Consumers', 'Conflict policy', 'Field overrides'], active(t.ownership).map(o => [obj(o.objectId, originalRef(o, 'objectId', 'entity')), sys(o.ownerSystemId, originalRef(o, 'ownerSystemId', 'owner')), ownershipConsumers(o, t.systems), o.conflictPolicy ?? '', o.fieldOverrides.map(f => `${f.field}: ${overrideOwner(f.owner)}`).join(', ')]), 'No ownership rules.'),
    ...active(t.mappings).flatMap(mp => [h(3, `Mapping ${mp.legacy?.alias ? `${mp.legacy.alias} (${mp.id})` : mp.id}: ${obj(mp.sourceObjectId, originalRef(mp, 'sourceObjectId', 'sourceObject'))} → ${obj(mp.targetObjectId, originalRef(mp, 'targetObjectId', 'targetObject'))}${mp.selectedForDelivery ? ' (selected for delivery)' : ''}`),
      table(['Tests applicability', 'Not-applicable reason'], [[mp.testsApplicability, mp.testsNotApplicableReason?.trim() ? mp.testsNotApplicableReason : 'Not recorded.']], ''),
      table(['Source field', 'Target field', 'Transform', 'Required', 'Canonical settings'], mp.fieldMappings.map(f => [f.sourceField, f.targetField, f.transformationType, String(f.isRequired), canonicalSettings(f)]), 'No field mappings.'),
      table(['Test example', 'Input', 'Expected'], mp.goldenCases.map(g => [g.name, JSON.stringify(g.input), JSON.stringify(g.expected)]), 'No test examples.')]),
    h(2, 'Linked retired mappings (historical)'), table(['Mapping ID', 'Status', 'Retired reason', 'Source object', 'Target object', 'Field mappings', 'Test examples'], t.mappings.filter(mp => mp.status === 'retired' && linked(c, 'mapping', mp.id)).map(mp => [mp.id, mp.status, mp.retiredReason ?? '', obj(mp.sourceObjectId, originalRef(mp, 'sourceObjectId', 'sourceObject')), obj(mp.targetObjectId, originalRef(mp, 'targetObjectId', 'targetObject')), JSON.stringify(mp.fieldMappings), JSON.stringify(mp.goldenCases)]), 'No linked retired mappings.'),
    h(2, 'Requirements-to-tests matrix'), table(['Requirement', 'Tested by mapping', 'Delivered by', 'Coverage justification'], active(c.scope.requirements).map(r => [r.statement, c.links.filter(l => l.from.type === 'requirement' && l.from.id === r.id && l.kind === 'tested_by').map(l => mappingLabel(l.to.id)).join(', ') || 'none', c.links.filter(l => l.from.type === 'requirement' && l.from.id === r.id && l.kind === 'satisfied_by').map(l => deliverableLabel(l.to.id)).join(', ') || 'none', r.coverageJustification?.trim() || 'none']), 'No requirements.'),
    h(2, 'Proposed rules (recorded, not executed)'), list(active(t.rules).map(r => r.description), 'None.'),
    h(2, 'DLP policy (v1 draft; not executed)'), table(['DLP posture', 'Allow PII', 'Sensitive fields'], t.v1.dlp ? [[t.v1.dlp.posture, String(t.v1.dlp.allowPII), t.v1.dlp.sensitiveFields.join(', ') || 'None recorded.']] : [], 'No explicit DLP policy recorded.'),
    h(2, 'Security and access requirements'), list(active(t.securityRequirements).map(s => s.statement), 'None recorded.'),
    h(2, 'Architecture'), p(t.architecture.summary || 'Not recorded.'), { kind: 'code', text: t.architecture.diagramText || '(no diagram text)' },
    h(2, 'Backlog and blockers (v1 draft)'), table(['Id', 'Item', 'Phase', 'Estimate (days)'], t.v1.backlog.map(b => [b.id, b.title, b.phase, String(b.estimateDays)]), 'No backlog items.'), table(['Id', 'Blocker', 'Owner'], t.v1.blockers.map(b => [b.id, b.statement, b.owner]), 'No blockers.'),
    h(2, 'Support and handoff responsibilities'), table(['Support role', 'Handoff role'], [[c.delivery.supportRole || 'Not recorded.', c.delivery.handoffRole || 'Not recorded.']], ''),
    h(2, 'Operating and support notes'), p(t.operatingNotes || 'None.'), p(t.implementationNotes || ''),
    h(2, 'Imported source dispositions'), table(['Attachment', 'Disposition', 'Decided'], t.importDispositions.map(d => [d.attachmentId, d.statement, d.decidedAt]), 'No import dispositions recorded.'),
    h(2, 'Capability intentions (proposed only)'), list(c.capabilities.map(x => `${x.capability}: ${x.rationale} (${x.status}; no runtime resource exists)`), 'None.'),
    ...retainedV1Blocks(t.v1)];
}
