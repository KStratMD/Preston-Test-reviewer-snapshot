import { createHash } from 'node:crypto';
import { draftGoldenInputs, GoldenDraftLimitError } from '../design/goldenDrafts';
import { mappingTestReviewStatus } from '../design/testReview';
import { digestCanonical } from './canonical';
import type { DeliveryAssessment, DeliveryState } from './deliveryAssessment';
import { CELL_LABEL, labelled, toCsv } from './deliveryCsv';
import type { BaselineRecord, EngagementDocument } from './document';
import type { Block } from './packages/blocks';
import { renderMarkdown } from './packages/markdownWriter';
import { audienceProjectionDigest, projectBaseline } from './packages/projection';
import { mappingDesignDigest, type Readiness, type TechnicalCheckResult } from './readiness';
import type { RecordRef } from './records';
import { CATEGORY_LABELS, NEWER_BASELINE, deliveredMappings, readContent, workUnits, refKey, type ScopeRef } from './workUnits';

/** Version of the columns and layout. A change here gives every row a new revision, never a new key. */
export const PACK_VERSION = 1;
export const PACK_FILES = ['work-items.csv', 'configuration.csv', 'uat.csv', 'walkthrough.md', 'delivery-manifest.private.json'] as const;
type PackFile = typeof PACK_FILES[number];
const COLUMNS = {
  'work-items.csv': ['item_key', 'revision', 'pack_status', 'work', 'record_type', 'record_id', 'title', 'requirement', 'owner', 'blocked_by', 'references'],
  'configuration.csv': ['item_key', 'revision', 'pack_status', 'system', 'record_type', 'record_id', 'setting', 'value', 'status'],
  'uat.csv': ['item_key', 'revision', 'pack_status', 'record_type', 'record_id', 'test_key', 'requirement', 'deliverable', 'criterion', 'mapping', 'input', 'expected_result', 'exception', 'owner', 'test_evidence', 'status', 'references'],
} as const;
type CsvFile = keyof typeof COLUMNS;
const CSV_FILES = Object.keys(COLUMNS) as CsvFile[];
const IMPORT_RULE = 'Match rows by item_key. When the revision differs, review and update the existing item. Never create a second item for the same key, and never close an item only because its row is missing.';
const LABEL_RULE = `A cell that starts with "${CELL_LABEL}" holds wording that a spreadsheet could read as a formula. The label is not part of the record.`;
const NOT_AN_ORDER = 'This pack is not an instruction to change any system. A person decides when work starts.';

export interface ReviewItem { ref: ScopeRef; label: string; reason: string }
export interface DeliveryPack { status: 'draft' | 'formal'; blockers: string[]; review: ReviewItem[]; files: Record<PackFile, string> }

/** The same record, kind of work and test always get the same key, in any order and on any baseline. */
export const itemKey = (engagementId: string, recordType: string, recordId: string, workKind: string, testKey = ''): string =>
  `sq_${digestCanonical([engagementId, recordType, recordId, workKind, testKey]).slice(0, 24)}`;

/** Why the pack is not accepted. A current response is shown here only when it is for a different baseline than the one in the pack. */
const STATES: Record<DeliveryState, string> = {
  unverified: 'No issued package was checked.',
  manifest_only: 'Only the package manifest was checked, not the ZIP that was sent.',
  zip_checked: 'The ZIP was checked, but no client response to it was.',
  response_recorded: 'The client response does not settle this package.',
  current_external: 'The checked package belongs to another baseline.',
  stale: 'The checked package is out of date.',
};
const active = <T extends { status: string }>(list: T[]): T[] => list.filter(row => row.status === 'active');
const distinct = (values: string[]): string => [...new Set(values.filter(value => value.trim()))].join('; ');
const named = (id: string, label: string): string => `${label} (${id})`;
const referenceCell = (refs: ScopeRef[]): string => refs.map(ref => `${ref.type} ${ref.id}`).join('; ');

/** Whether the client accepted exactly this baseline, as the checked package and response show. */
function isAccepted(baseline: BaselineRecord, { state, issued }: DeliveryAssessment): boolean {
  let projectionDigest: string | undefined;
  try { projectionDigest = audienceProjectionDigest(projectBaseline(baseline, 'external_review')); } catch { /* no External projection, so no package can match */ }
  return state === 'current_external' && issued?.baselineId === baseline.id && projectionDigest !== undefined && issued.projectionDigest === projectionDigest;
}
/** Everything that keeps the pack an internal draft. */
function findBlockers(baseline: BaselineRecord, assessment: DeliveryAssessment, readiness: Readiness, accepted: boolean): string[] {
  const blockers: string[] = [];
  if (!accepted) blockers.push(`${STATES[assessment.state]}${assessment.reasons.length ? ` Reason: ${assessment.reasons.join(', ').replace(/_/g, ' ')}.` : ''}`);
  if (readiness.profile !== baseline.profile) blockers.push('The engagement profile changed after this baseline.');
  for (const name of ['business_review_ready', 'scope_acceptance_recorded', 'technical_handoff_ready'] as const) {
    const stage = readiness.stages[name];
    if (stage.status === 'met') continue;
    if (stage.findings.length) blockers.push(...stage.findings.map(item => `${item.message}. ${item.nextAction}.`));
    else blockers.push(`Readiness is not available: ${name.replace(/_/g, ' ')}.`);
  }
  return [...new Set(blockers)];
}

/** Makes the private files for the delivery team. It reads only the frozen baseline, and it never calls a project system. `checks` are the session's mapping tests; one counts only for the exact mapping it ran on. */
export function buildDeliveryPack(baseline: BaselineRecord, assessment: DeliveryAssessment, readiness: Readiness, checks: Readonly<Record<string, TechnicalCheckResult>> = {}, newerBaseline = false): DeliveryPack {
  const c = readContent(baseline);
  if (!c) throw new Error('baseline_invalid');
  const accepted = isAccepted(baseline, assessment); const notAccepted = accepted ? '' : 'Blocked: the client has not accepted this baseline';
  const blockers = [...(newerBaseline ? [NEWER_BASELINE] : []), ...findBlockers(baseline, assessment, readiness, accepted)];
  const status = blockers.length ? 'draft' as const : 'formal' as const;
  const packStatus = status === 'formal' ? 'Ready for handoff review' : 'Internal draft';
  const { units, unestimated } = workUnits(c);
  const review: ReviewItem[] = [...unestimated];
  const requirements = active(c.scope.requirements); const deliverables = active(c.delivery.deliverables); const criteria = active(c.delivery.acceptanceCriteria);
  const mappings = deliveredMappings(c); const integration = c.context.profile === 'integration_design';

  // What each record belongs to.
  const as = (type: ScopeRef['type']) => (row: { id: string }) => ({ type, id: row.id }) as ScopeRef;
  const linkSet = new Set(c.links.map(link => `${link.kind} ${refKey(link.from)} ${refKey(link.to)}`));
  const linked = (kind: string, from: ScopeRef, to: ScopeRef) => linkSet.has(`${kind} ${refKey(from)} ${refKey(to)}`);
  const carriedBy = new Map<string, Set<string>>();
  for (const link of c.links) if (link.kind === 'satisfied_by' || link.kind === 'tested_by') carriedBy.set(refKey(link.to), (carriedBy.get(refKey(link.to)) ?? new Set()).add(refKey(link.from)));
  const requirementsFor = (refs: ScopeRef[]) => { const from = new Set(refs.flatMap(ref => [...carriedBy.get(refKey(ref)) ?? []])); return from.size ? requirements.filter(row => from.has(refKey(as('requirement')(row)))) : []; };
  const accepts = (criterion: string, deliverable: string): boolean => linked('accepts', { type: 'acceptance_criterion', id: criterion }, { type: 'deliverable', id: deliverable }) || criteria.some(item => item.id === criterion && item.deliverableId === deliverable);
  const deliverablesFor = (ref: ScopeRef) => deliverables.filter(row => {
    if (ref.type === 'deliverable') return row.id === ref.id;
    if (ref.type === 'acceptance_criterion') return accepts(ref.id, row.id);
    if (ref.type === 'mapping') return requirementsFor([ref]).some(item => linked('satisfied_by', as('requirement')(item), as('deliverable')(row))) || criteria.some(item => linked('tested_by', as('acceptance_criterion')(item), ref) && accepts(item.id, row.id));
    return false;
  });
  const requirementCell = (ref: ScopeRef): string => {
    const refs = ref.type === 'acceptance_criterion' ? deliverablesFor(ref).map(as('deliverable')) : [ref];
    return distinct(requirementsFor(refs).map(row => named(row.id, row.statement)));
  };
  const ownerCell = (ref: ScopeRef): string => {
    let roles: string[];
    if (ref.type === 'unknown') roles = c.scope.unknowns.filter(row => row.id === ref.id).map(row => row.ownerRole);
    else if (ref.type === 'follow_up') roles = c.discovery.followUps.filter(row => row.id === ref.id).map(row => row.ownerRole);
    else if (ref.type === 'contradiction' || ref.type === 'milestone') roles = [c.context.responsibleStaffRole];
    else roles = deliverablesFor(ref).map(row => row.responsibleRole);
    return distinct(roles) || 'Owner to confirm';
  };

  // The client agreed only to records it could see. Other rows say so, even when the pack as a whole is ready.
  const notShared = <T extends { id: string; shareable: boolean }>(list: T[], type: ScopeRef['type']) => list.filter(row => !row.shareable).map(row => refKey(as(type)(row)));
  const unsharedRefs = new Set([...notShared(requirements, 'requirement'), ...notShared(deliverables, 'deliverable'), ...notShared(criteria, 'acceptance_criterion')]);
  const rowStatus = (ref: ScopeRef): string => status === 'formal' && unsharedRefs.has(refKey(ref)) ? 'Not shared with the client' : packStatus;
  const table: Record<CsvFile, string[][]> = { 'work-items.csv': [], 'configuration.csv': [], 'uat.csv': [] };
  const keys = new Set<string>();
  const push = (file: CsvFile, ref: ScopeRef, label: string, kind: string, testKey: string, values: string[]) => {
    const cells = values.map(labelled);
    const key = itemKey(c.engagementId, ref.type, ref.id, kind, testKey);
    if (keys.has(key)) { review.push({ ref, label, reason: `Two rows have the same name, "${testKey}". Only the first is exported. Rename one of them.` }); return; }
    keys.add(key);
    const revision = digestCanonical({ key, baseline: baseline.digest, version: PACK_VERSION, packStatus: rowStatus(ref), cells }).slice(0, 24);
    table[file].push([key, revision, rowStatus(ref), ...cells]);
  };

  // Work items.
  const unresolved = new Map(c.scope.unknowns.filter(row => units.some(unit => unit.ref.type === 'unknown' && unit.ref.id === row.id)).map(row => [row.id, row.statement]));
  for (const unit of units) {
    const around = new Set([unit.ref, ...unit.references].map(refKey));
    const blocking = c.links.filter(link => link.kind === 'blocks' && link.from.type === 'unknown' && unresolved.has(link.from.id) && around.has(refKey(link.to))).map(link => named(link.from.id, unresolved.get(link.from.id) ?? ''));
    const owner = unit.category === 'training' ? c.delivery.handoffRole?.trim() : unit.category === 'support' ? c.delivery.supportRole?.trim() : ownerCell(unit.ref);
    push('work-items.csv', unit.ref, unit.label, unit.category, '', [CATEGORY_LABELS[unit.category], unit.ref.type, unit.ref.id, unit.label, requirementCell(unit.ref), owner ?? '', distinct(blocking), referenceCell(unit.references)]);
  }

  // Configuration. A business-only engagement has none.
  const systems = integration ? active(c.technical.systems) : []; const objects = integration ? active(c.technical.objects) : [];
  const systemName = (id: string | undefined) => systems.find(row => row.id === id)?.vendor?.trim() || 'System not chosen';
  const objectName = (id: string | undefined) => objects.find(row => row.id === id)?.apiObject?.trim() || 'Object not chosen';
  const systemOf = (objectId: string | undefined) => objects.find(row => row.id === objectId)?.systemId;
  const live = (id: string | undefined) => systems.some(row => row.id === id);
  const missing: { systemId: string | undefined; text: string }[] = [];
  const setting = (ref: RecordRef, systemId: string | undefined, name: string, value: string | undefined) => {
    const text = value?.trim() ?? ''; const system = systemName(systemId);
    if (!text) missing.push({ systemId: live(systemId) ? systemId : undefined, text: named(ref.id, name) });
    push('configuration.csv', ref, name, 'setting', name, [system, ref.type, ref.id, name, text, text ? 'Recorded, not checked against a live system' : 'Missing']);
  };
  for (const row of systems) {
    for (const [name, value] of [['Role', row.role], ['Product', row.vendor], ['Edition', row.edition], ['API version', row.apiVersion], ['Sign-in method', row.authModel]] as const) setting({ type: 'system', id: row.id }, row.id, name, value);
  }
  for (const row of objects) {
    setting({ type: 'object', id: row.id }, row.systemId, 'API object', row.apiObject);
    setting({ type: 'object', id: row.id }, row.systemId, 'Key fields', row.keyFields.some(key => key.trim()) ? `Keys: ${row.keyFields.join(', ')}` : '');
  }
  if (integration) {
    for (const row of active(c.technical.ownership)) {
      setting({ type: 'ownership', id: row.id }, systemOf(row.objectId), 'Owner of the record', live(row.ownerSystemId) ? `${objectName(row.objectId)} is owned by ${systemName(row.ownerSystemId)}` : '');
      setting({ type: 'ownership', id: row.id }, systemOf(row.objectId), 'When values conflict', row.conflictPolicy);
      for (const { field, owner } of row.fieldOverrides) setting({ type: 'ownership', id: row.id }, systemOf(row.objectId), `Owner of field: ${field}`, owner);
    }
    for (const row of active(c.technical.transports)) setting({ type: 'transport', id: row.id }, row.fromSystemId, 'Connection', live(row.fromSystemId) && live(row.toSystemId) && row.owner ? `${systemName(row.fromSystemId)} to ${systemName(row.toSystemId)}, run by ${row.owner}${row.product ? ` (${row.product})` : ''}` : '');
  }
  for (const row of mappings) for (const { sourceField, targetField, transformationType, isRequired, ...rest } of row.fieldMappings) {
    setting({ type: 'mapping', id: row.id }, systemOf(row.targetObjectId), `Field: ${targetField}`, `From ${sourceField}, ${transformationType}, ${isRequired ? 'required' : 'optional'}${Object.keys(rest).length ? `, settings ${JSON.stringify(rest)}` : ''}`);
  }

  const rules = integration ? [...active(c.technical.rules).map(row => ({ type: 'rule' as const, id: row.id, name: 'Rule', text: row.description })), ...active(c.technical.securityRequirements).map(row => ({ type: 'security_requirement' as const, id: row.id, name: 'Security need', text: row.statement }))] : [];
  for (const row of rules) push('configuration.csv', row, row.name, 'setting', row.name, ['All systems', row.type, row.id, row.name, row.text.trim(), row.text.trim() ? 'Recorded, not checked against a live system' : 'Missing']);

  // User acceptance tests. A mapping counts as tested only for the version in this baseline.
  const problemsOf = new Map(mappings.map(row => [row.id, readiness.stages.technical_handoff_ready.findings.filter(item => item.records.some(record => record.type === 'mapping' && record.id === row.id)).map(item => item.message)]));
  const passedTest = new Set(mappings.filter(row => checks[row.id]?.ok === true && checks[row.id].coveredDesignDigest === mappingDesignDigest(row)).map(row => row.id));
  const untested = (id: string): boolean => !passedTest.has(id) || !!problemsOf.get(id)?.length;
  const deliverableRefs = (ref: ScopeRef): RecordRef[] => deliverablesFor(ref).map(row => ({ type: 'deliverable', id: row.id }));
  const deliverableCell = (ref: ScopeRef) => distinct(deliverablesFor(ref).map(row => named(row.id, row.title)));
  for (const row of criteria) {
    const ref: RecordRef = { type: 'acceptance_criterion', id: row.id }; const tolerance = row.tolerance.value?.trim();
    const blocked = !row.statement.trim() ? 'Blocked: the criterion has no text' : !row.shareable ? 'Blocked: the client has not seen this criterion' : row.tolerance.required && !tolerance ? 'Blocked: the tolerance is not stated' : notAccepted;
    const expected = blocked ? '' : `${row.statement.trim().replace(/\.$/, '')}.${tolerance ? ` Tolerance: ${tolerance}` : ''}`;
    const tested = mappings.filter(item => linked('tested_by', ref, as('mapping')(item))).map((item): RecordRef => ({ type: 'mapping', id: item.id }));
    push('uat.csv', ref, row.statement, 'uat', 'criterion', [ref.type, ref.id, 'criterion', requirementCell(ref), deliverableCell(ref), named(row.id, row.statement), distinct(tested.map(item => item.id)), '', expected, '', ownerCell(ref), 'Not recorded', blocked || (tested.some(item => untested(item.id)) ? 'Blocked: a mapping it relies on has not passed its test' : 'Ready to test'), referenceCell([...deliverableRefs(ref), ...tested])]);
  }
  for (const row of mappings) {
    const ref: RecordRef = { type: 'mapping', id: row.id }; const label = `${objectName(row.sourceObjectId)} to ${objectName(row.targetObjectId)}`;
    const problems = problemsOf.get(row.id) ?? [];
    const reviewed = mappingTestReviewStatus(c as unknown as EngagementDocument, row.id) === 'current'; // reads links, evidence and mappings only
    const passed = passedTest.has(row.id);
    const evidence = !passed ? distinct(['Not tested for this baseline', ...problems]) : problems.length ? distinct(problems) : `Workbench test passed for this version. ${reviewed ? 'Its review is recorded.' : 'No review of it is recorded.'}`;
    const about = [requirementCell(ref), deliverableCell(ref), distinct(criteria.filter(item => linked('tested_by', as('acceptance_criterion')(item), ref)).map(item => named(item.id, item.statement))), named(row.id, label)];
    for (const golden of row.goldenCases) {
      push('uat.csv', ref, label, 'uat', `golden:${golden.name}`, [ref.type, ref.id, `golden:${golden.name}`, ...about, JSON.stringify(golden.input), JSON.stringify(golden.expected), 'error' in golden.expected ? `Expected error: ${golden.expected.error}` : '', ownerCell(ref), evidence, !passed || problems.length ? 'Blocked: see the test evidence' : notAccepted || 'Ready to test', referenceCell(deliverableRefs(ref))]);
    }
    try {
      // Inputs only. The expected result has to come from a person, not from the mapping under test.
      for (const draft of draftGoldenInputs(row, null)) {
        const field = draft.fieldMappingIndex === undefined ? undefined : row.fieldMappings[draft.fieldMappingIndex];
        const name = `suggested:${draft.reason}${field ? `:${field.targetField}` : ''}`;
        push('uat.csv', ref, label, 'uat', name, [ref.type, ref.id, name, ...about, JSON.stringify(draft.input), '', draft.reason.replace(/_/g, ' '), ownerCell(ref), 'Not run', 'Suggested: a person has to state the expected result', referenceCell(deliverableRefs(ref))]);
      }
    } catch (cause) {
      if (!(cause instanceof GoldenDraftLimitError)) throw cause;
      review.push({ ref, label, reason: 'Test inputs could not be suggested, because a field path is too long or too deep. Write them by hand.' });
    }
  }
  const unshared: ReviewItem[] = [
    ...requirements.filter(row => !row.shareable).map(row => ({ ref: { type: 'requirement' as const, id: row.id }, label: row.statement })),
    ...deliverables.filter(row => !row.shareable).map(row => ({ ref: { type: 'deliverable' as const, id: row.id }, label: row.title })),
    ...criteria.filter(row => !row.shareable).map(row => ({ ref: { type: 'acceptance_criterion' as const, id: row.id }, label: row.statement })),
  ].map(item => ({ ...item, reason: 'This record is not shared with the client, so the client has not agreed to it.' }));
  review.push(...unshared);

  // Walkthrough.
  const h = (level: 1 | 2 | 3, text: string): Block => ({ kind: 'heading', level, text }); const p = (text: string): Block => ({ kind: 'paragraph', text });
  const list = (items: string[], empty: string): Block => items.length ? { kind: 'list', items } : p(empty);
  const workOn = (wanted: (ref: ScopeRef) => boolean) => units.filter(unit => wanted(unit.ref)).map(unit => `${CATEGORY_LABELS[unit.category]}: ${named(unit.ref.id, unit.label)}`);
  const systemBlocks = systems.flatMap((system): Block[] => {
    const own = objects.filter(row => row.systemId === system.id); const ids = new Set<string | undefined>(own.map(row => row.id));
    const here = new Set(mappings.filter(row => ids.has(row.sourceObjectId) || ids.has(row.targetObjectId)).map(row => row.id));
    return [
      h(2, systemName(system.id)), p(`Role: ${system.role ?? 'not recorded'}. Sign-in method: ${system.authModel?.trim() || 'not recorded'}.`),
      h(3, 'Objects and keys'), list(own.map(row => `${objectName(row.id)}: ${row.keyFields.filter(key => key.trim()).join(', ') || 'no key recorded'}`), 'No object is recorded.'),
      h(3, 'Missing settings'), list(missing.filter(row => row.systemId === system.id).map(row => row.text), 'No setting is missing from the records. Check each one in the system itself.'),
      h(3, 'Work in this system'), list(workOn(ref => ref.type === 'mapping' && here.has(ref.id)), 'No mapping uses this system.'),
    ];
  });
  const mapped = new Set(mappings.map(row => row.id));
  const noDesign = c.technical.notApplicable.find(row => row.section === 'integration_design')?.reason.trim();
  const walkthrough = renderMarkdown([
    h(1, 'Implementation walkthrough'), { kind: 'note', text: `${packStatus}. Private, for the delivery team. Baseline ${baseline.externalRef}.` }, p(NOT_AN_ORDER),
    h(2, 'Before handoff'), list(blockers, 'The client response and the readiness checks are current. A person still reviews this pack.'),
    h(2, 'Needs review'), list(review.map(item => `${named(item.ref.id, item.label)}: ${item.reason}`), 'Nothing is waiting for review.'),
    ...(integration ? [...systemBlocks,
      ...(missing.some(row => !row.systemId) ? [h(2, 'Missing settings without a system'), list(missing.filter(row => !row.systemId).map(row => row.text), '')] : []),
      h(2, 'Rules and security needs'), list(rules.map(row => `${row.name}: ${named(row.id, row.text)}`), 'None is recorded.'),
    ] : [h(2, 'Integration design'), p(`This engagement has no integration work. Reason: ${noDesign || 'not recorded'}`)]),
    h(2, 'Other work'), list(workOn(ref => !(ref.type === 'mapping' && mapped.has(ref.id))), 'No other work is recorded.'),
    h(2, 'Recorded exceptions'), list(c.technical.v1.exceptions.map(row => `${named(row.id, row.description)}: ${row.disposition.replace(/_/g, ' ')}`), 'No exception is recorded.'),
    h(2, 'Importing the CSV files'), p(IMPORT_RULE), p(LABEL_RULE),
  ]);

  const csv = Object.fromEntries(CSV_FILES.map(name => [name, toCsv(name, COLUMNS[name], table[name])])) as Record<CsvFile, string>;
  const describe = (name: string, text: string) => ({ name, sha256: createHash('sha256').update(text, 'utf8').digest('hex') });
  const manifest = {
    kind: 'squire-delivery-pack', version: PACK_VERSION, status, engagementId: c.engagementId, baselineId: baseline.id, baselineRef: baseline.externalRef, baselineDigest: baseline.digest,
    ...(status === 'formal' ? { packageId: assessment.issued?.packageId } : {}), importRule: IMPORT_RULE, note: NOT_AN_ORDER, blockers, needsReview: review.length,
    files: [...CSV_FILES.map(name => ({ ...describe(name, csv[name]), rows: table[name].length, columns: COLUMNS[name] })), describe('walkthrough.md', walkthrough)],
  };
  return { status, blockers, review, files: { ...csv, 'walkthrough.md': walkthrough, 'delivery-manifest.private.json': `${JSON.stringify(manifest, null, 2)}\n` } };
}
