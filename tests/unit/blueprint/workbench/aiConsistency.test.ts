import type { ConsentRecord } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { applyEdit, createEngagement, revisionContentDigest, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredContent, createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import type { BaselineRecord, EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import type { RecordRef } from '../../../../src/blueprint/engagement/records';
import { commitAiCandidate, prepareCandidate, type WriteMode } from '../../../../src/blueprint/workbench/aiCandidate';
import { guardIdentifiers } from '../../../../src/blueprint/workbench/aiClassification';
import { inspectConsent } from '../../../../src/blueprint/workbench/aiConsentIntegrity';
import {
  attributionLabel, blocksConsistency, checkConsistency, checkInternalBaseline, externalProjection, repairEvidence,
  type ConsistencyIssue, type RepairSelection,
} from '../../../../src/blueprint/workbench/aiConsistency';
import {
  decodeAttribution, decodeInheritance, encodeAttribution, encodeConsent, encodeDiscoveryStatement, encodeInheritance,
  substantiveDigest, type EvidenceRecord,
} from '../../../../src/blueprint/workbench/aiEvidence';
import * as checks from '../../../../src/blueprint/workbench/aiStatementChecks';
import type { StatementChange } from '../../../../src/blueprint/workbench/aiStatementChecks';

const time = '2026-12-02T12:34:56.000Z';
const followUp = { type: 'follow_up', id: 'fu_0000000000000001' } as const;
const requirement = { type: 'requirement', id: 'req_0000000000000001' } as const;
const risk = { type: 'risk', id: 'risk_0000000000000001' } as const;
const response = { type: 'response', id: 'resp_0000000000000001' } as const;
const decision = { type: 'decision', id: 'dec_0000000000000001' } as const;
const evidence = { type: 'evidence', id: 'ev_0000000000000001' } as const;
const extra = { type: 'evidence', id: 'ev_0000000000000003' } as const;
const consentEvidence = 'ev_0000000000000002';
const grantId = 'synthetic-grant-1';
const sharedSentinel = 'VISIBLE-SHARED-TARGET-SYNTHETIC';
const quoteSentinel = 'EXCLUDED-QUOTE-SYNTHETIC';
const oldNote = 'LEGACY-NOTE-SYNTHETIC';
const newNote = 'Supports an earlier version of the target record';

type Recipe = { source: RecordRef; digest: string; role: 'citation' | 'contradiction' };
const destination = canonicalDestination({
  role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://localhost:47901/v1', requestedModel: 'synthetic-model',
});

function fixtureCheck(doc: EngagementDocument, row: EvidenceRecord): readonly StatementChange[] {
  const data = decodeAttribution(row);
  const prefix = 'blueprint-ai-verification:v1:' + data.usedD3 + ':';
  if (!row.statement.startsWith(prefix)) throw new Error('invalid_evidence');
  const chunks = row.statement.slice(prefix.length).split(':');
  if (chunks.length !== 2 || decodeURIComponent(chunks[1]) !== quoteSentinel) throw new Error('invalid_evidence');
  const recipes: Recipe[] = JSON.parse(decodeURIComponent(chunks[0]));
  return recipes.flatMap((recipe): StatementChange[] => {
    const digest = substantiveDigest(doc, recipe.source);
    if (digest === recipe.digest) return [];
    const kind = recipe.role === 'contradiction' ? 'contradiction_changed' : digest === null ? 'citation_missing' : 'citation_changed';
    return [{ kind, source: recipe.source }];
  });
}

function useFixtureLayout(): void {
  const live = checks.lookupStatementCheck;
  jest.spyOn(checks, 'lookupStatementCheck').mockImplementation((feature, version) => feature === 'verification' && version === 1
    ? fixtureCheck : live(feature, version));
}

afterEach(() => jest.restoreAllMocks());

function attributed(doc: EngagementDocument, id: string, target: RecordRef, recipes: Recipe[], idOfConsent = grantId, usedD3 = false): EvidenceRecord {
  const acceptedDigest = substantiveDigest(doc, target);
  if (!acceptedDigest) throw new Error('invalid synthetic target');
  const statement = 'blueprint-ai-verification:v1:' + usedD3 + ':' + encodeURIComponent(JSON.stringify(recipes)) + ':' + quoteSentinel;
  return {
    id, status: 'active',
    ...encodeAttribution({
      feature: 'verification', statementVersion: 1, usedD3, label: 'inferred', statement, target, acceptedDigest,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: destination.canonicalBaseUrl, requestedModel: destination.requestedModel, match: 'matched' },
      screener: null, requestDigest: 'b'.repeat(64), consentId: idOfConsent,
    }),
  };
}

function setup(withLayout = true) {
  if (withLayout) useFixtureLayout();
  let next = 90;
  const deps: AuthoringDeps = { newId: jest.fn(prefix => prefix + '_' + (++next).toString(16).padStart(16, '0')), now: () => time };
  const doc = createEngagement(deps, {
    title: 'Synthetic worksheet', customerRef: 'Synthetic customer', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  doc.discovery.followUps.push({ id: followUp.id, status: 'active', text: 'Accepted follow-up', ownerRole: 'Reviewer', condition: 'Next review', state: 'open' });
  doc.scope.requirements.push({ id: requirement.id, status: 'active', shareable: true, externalAlias: 'x-000000000001', statement: sharedSentinel, kind: 'business', sourceResponseIds: [] });
  doc.scope.risks.push({ id: risk.id, status: 'active', statement: 'Ordinary context', severity: 'low' });
  doc.discovery.questions.push({ id: 'q_0000000000000001', status: 'active', questionId: 'fixture-id', text: 'Example process?', applicability: 'applicable' });
  doc.discovery.responses.push({
    id: response.id, status: 'active', questionId: 'q_0000000000000001', respondentRole: 'Analyst', respondentRef: 'Synthetic respondent',
    recordedByRole: 'Reviewer', recordedAt: time, text: 'Sample answer', evidenceLabel: 'reported',
  });
  doc.decisions.push({ id: decision.id, status: 'active', statement: 'A real decision', rationale: 'Fixture rationale', responsibleRole: 'Owner', decidedAt: time, shareable: false });
  const recipes: Recipe[] = [requirement, risk, response].map(source => {
    const actual = substantiveDigest(doc, source);
    if (!actual) throw new Error('invalid synthetic source');
    return { source, digest: actual, role: source.type === 'response' ? 'contradiction' : 'citation' };
  });
  const c: ConsentRecord = {
    id: grantId, time, authorizer: 'Synthetic approver', basis: 'Test terms',
    scope: { app: 'workbench', sessionId: 'fixture-session', engagementId: doc.engagementId, epoch: 1, replacementGeneration: 0, revision: 1 },
    features: [{ feature: 'verification', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: [{
      binding: { role: 'generator', destination, generation: 1 }, nonForwardingConfirmed: true,
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    }],
  };
  doc.evidence.push(attributed(doc, evidence.id, followUp, recipes), { id: consentEvidence, status: 'active', ...encodeConsent(c) });
  return { doc, deps, c };
}

function frozen(doc: EngagementDocument, id = 'bl_0000000000000001'): BaselineRecord {
  const snapshot = structuredClone(coveredContent(doc));
  return {
    id, externalRef: 'x-0000000000ab', createdAt: time, profile: doc.context.profile, packageGenerationVersion: 1,
    canonicalizationVersion: 1, digest: digestCanonical(snapshot), coveredContent: snapshot,
  };
}

function selection(doc: EngagementDocument, mode: RepairSelection['mode'], attributions: readonly RecordRef[] = [evidence]): RepairSelection {
  return { mode, attributions, revision: doc.revision.number };
}

function kindOf(issues: readonly ConsistencyIssue[]) {
  return issues.map(issue => issue.kind);
}

test('uses the public attribution labels exactly and permits a current valid attribution without limitations', () => {
  const { doc } = setup();
  const issue: ConsistencyIssue = { kind: 'target_changed', attribution: evidence, target: followUp, source: null };
  const contradicted: ConsistencyIssue = { kind: 'contradiction_changed', attribution: evidence, target: followUp, source: response };
  expect(attributionLabel(null, 'workbench')).toBe('AI attribution (as recorded, not protected)');
  expect(attributionLabel(null, 'limitations')).toBe('');
  expect(attributionLabel(issue, 'workbench')).toBe('evidence for an earlier version of this record');
  expect(attributionLabel(issue, 'limitations')).toBe(newNote);
  expect(attributionLabel(contradicted, 'workbench')).toBe('explanation may be out of date; review');
  expect(attributionLabel(contradicted, 'limitations')).toBe('explanation may be out of date; review');
  expect(checkConsistency(doc)).toEqual([]);
  expect(checkInternalBaseline(frozen(doc))).toEqual([]);
});

test('recomputes the complete deterministic warning union and leaves the older baseline untouched', () => {
  const { doc, deps } = setup();
  const older = frozen(doc);
  const proposed = structuredClone(doc);
  proposed.discovery.followUps[0].text = 'Edited target';
  proposed.scope.requirements[0].statement = 'Edited citation';
  proposed.discovery.responses[0].text = 'Changed contradiction source';
  proposed.scope.risks = [];
  const changed = prepareCandidate(doc, proposed, 'ordinary', deps);
  const warnings = checkConsistency(changed);
  expect(kindOf(warnings)).toEqual(['target_changed', 'contradiction_changed', 'citation_changed', 'citation_missing']);
  expect(warnings.filter(blocksConsistency)).toEqual([]);
  expect(changed.evidence[0].limitations).toContain(newNote);
  expect(changed.evidence[0].limitations).toContain('explanation may be out of date; review');
  expect(changed.evidence[0].limitations).toContain('requirement ' + requirement.id);
  expect(changed.evidence[0].limitations).toContain('risk ' + risk.id);
  expect(proposed.evidence[0].limitations).toBeUndefined();
  expect(checkInternalBaseline(older)).toEqual([]);
  expect(checkInternalBaseline(frozen(changed, 'bl_0000000000000002'))).toEqual(warnings);
  const partial = structuredClone(changed);
  partial.scope.requirements = structuredClone(doc.scope.requirements);
  const onlyRemaining = prepareCandidate(changed, partial, 'ordinary', deps);
  expect(kindOf(checkConsistency(onlyRemaining))).toEqual(['target_changed', 'contradiction_changed', 'citation_missing']);
  expect(onlyRemaining.evidence[0].limitations).not.toContain(requirement.id);
  const restored = { ...structuredClone(doc), evidence: structuredClone(onlyRemaining.evidence) };
  const reverted = prepareCandidate(onlyRemaining, restored, 'ordinary', deps);
  expect(checkConsistency(reverted)).toEqual([]);
  expect(reverted.evidence[0].limitations ?? '').toBe('');
});

test('keeps an unrelated older note byte-for-byte while recomputing newly affected notes', () => {
  const { doc, deps } = setup();
  doc.evidence.push(attributed(doc, extra.id, decision, []));
  doc.evidence[2].limitations = oldNote;
  const changed = structuredClone(doc);
  changed.discovery.followUps[0].text = 'New operator wording';
  const result = prepareCandidate(doc, changed, 'ordinary', deps);
  expect(result.evidence[0].limitations).toBe(newNote);
  expect(result.evidence[2]).toEqual(doc.evidence[2]);
  expect(checkConsistency(result).filter(blocksConsistency)).toContainEqual({ kind: 'notes', attribution: extra, target: decision, source: null });
});

test('matches the accepted target and shows a deleted target warning unless the row is itself archived', () => {
  const { doc, deps } = setup();
  const candidate = structuredClone(doc);
  candidate.discovery.followUps = [];
  const after = prepareCandidate(doc, candidate, 'ordinary', deps);
  expect(checkConsistency(after)).toContainEqual({ kind: 'target_missing', attribution: evidence, target: followUp, source: null });
  expect(after.evidence[0].limitations).toContain(followUp.id);
  const archived = structuredClone(after);
  archived.evidence[0].status = 'retired';
  archived.evidence[0].retiredReason = 'Archived after deliberate deletion';
  const archivedResult = prepareCandidate(after, archived, 'ordinary', deps);
  expect(checkConsistency(archivedResult)).toEqual([]);
  expect(checkInternalBaseline(frozen(archivedResult))).toEqual([]);
});

test('a correct note cannot make a retired unlinked attribution visible', () => {
  const { doc, deps } = setup();
  const edit = structuredClone(doc);
  edit.scope.requirements[0].statement = 'New citation content';
  const current = prepareCandidate(doc, edit, 'ordinary', deps);
  const invisible = structuredClone(current);
  invisible.evidence[0].status = 'retired';
  invisible.evidence[0].retiredReason = 'Older editor retirement';
  const visibility = { kind: 'visibility', attribution: evidence, target: followUp, source: null };
  expect(checkConsistency(invisible).filter(blocksConsistency)).toEqual([visibility]);
  expect(checkInternalBaseline(frozen(invisible)).filter(blocksConsistency)).toEqual([visibility]);
  const notes = selection(invisible, 'repair_notes');
  expect(repairEvidence(invisible, notes)).toEqual(invisible);
  const preview = selection(invisible, 'restore_visibility');
  const reviewed = repairEvidence(invisible, preview);
  const repaired = prepareCandidate(invisible, reviewed, 'restore_visibility', deps, preview);
  expect(repaired.evidence[0]).toMatchObject({ id: evidence.id, status: 'active', sourceRef: invisible.evidence[0].sourceRef, limitations: invisible.evidence[0].limitations });
  expect(repaired.evidence[0].retiredReason).toBeUndefined();
  expect(checkConsistency(repaired).filter(blocksConsistency)).toEqual([]);
  expect(checkConsistency(repaired)).toContainEqual({ kind: 'citation_changed', attribution: evidence, target: followUp, source: requirement });
  const oldSnapshot = frozen(invisible);
  expect(checkInternalBaseline(oldSnapshot).filter(blocksConsistency)).toEqual([visibility]);
});

test('preserves consent warning identity, severity and required notes on draft and selected snapshot', () => {
  const { doc, deps } = setup();
  doc.evidence = [doc.evidence[0]];
  const expected = { attribution: evidence, consentId: grantId, kind: 'missing', severity: 'warning' };
  const missing = checkConsistency(doc);
  expect(missing).toContainEqual({ kind: 'consent', consent: expected, attribution: evidence, target: followUp, source: null });
  expect(missing.filter(blocksConsistency)).toContainEqual({ kind: 'notes', attribution: evidence, target: followUp, source: null });
  const choice = selection(doc, 'repair_notes');
  const reviewed = repairEvidence(doc, choice);
  const repaired = commitAiCandidate(doc, reviewed, 'repair_notes', null, null, deps, choice);
  expect(repaired.ok).toBe(true);
  if (!repaired.ok) return;
  const issues = checkInternalBaseline(frozen(repaired.document));
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({ kind: 'consent', consent: expected });
  expect(issues.filter(blocksConsistency)).toEqual([]);
  const damaged = structuredClone(repaired.document);
  damaged.evidence.push({ id: consentEvidence, status: 'active', label: 'reported', statement: 'Unknown consent', sourceRef: 'blueprint-ai-consent:v9:unknown' });
  expect(checkConsistency(damaged).filter(blocksConsistency)).toContainEqual({
    kind: 'consent', attribution: null, target: null, source: null,
    consent: { attribution: null, consentId: null, kind: 'malformed', severity: 'blocks_projection' },
  });
});

test('preserves unchanged rows in an unsupported statement layout and refuses edits affecting them', () => {
  const { doc, deps } = setup(false);
  expect(checks.lookupStatementCheck('verification', 1)).not.toBeNull();
  expect(checkConsistency(doc)).toContainEqual({ kind: 'unknown_layout', attribution: evidence, target: followUp, source: null });
  expect(checkInternalBaseline(frozen(doc)).filter(blocksConsistency)).toContainEqual({ kind: 'unknown_layout', attribution: evidence, target: followUp, source: null });
  expect(prepareCandidate(doc, structuredClone(doc), 'ordinary', deps)).toEqual(doc);
  const touched = structuredClone(doc);
  touched.discovery.followUps[0].text = 'Edited target with unknown envelope';
  const saved = JSON.stringify(doc);
  expect(() => prepareCandidate(doc, touched, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(commitAiCandidate(doc, touched, 'ordinary', null, null, deps)).toMatchObject({ ok: false, code: 'rejected', message: 'invalid_ai_delta', currentRevision: doc.revision.number });
  expect(JSON.stringify(doc)).toBe(saved);
  doc.evidence.push({ id: extra.id, status: 'active', statement: 'Unknown system row', label: 'reported', sourceRef: 'blueprint-ai-v99:unknown' });
  expect(checkConsistency(doc).filter(blocksConsistency)).toContainEqual({ kind: 'unknown_layout', attribution: null, target: null, source: null });
});

function addFollowUpAttribution(candidate: EngagementDocument, consent: ConsentRecord) {
  const target = { type: 'follow_up', id: 'fu_0000000000000002' } as const;
  candidate.discovery.followUps.push({
    id: target.id, status: 'active', text: 'Synthetic verification action', ownerRole: 'Analyst', condition: 'Next review', state: 'open',
  });
  candidate.evidence.push(attributed(candidate, extra.id, target, [], consent.id), {
    id: 'ev_0000000000000004', status: 'active', ...encodeConsent(consent),
  });
}

test('refuses a feature acceptance with an unsupported statement layout', () => {
  const { doc, deps, c } = setup(false);
  const fresh = { ...c, id: 'synthetic-grant-2' };
  const candidate = structuredClone(doc);
  addFollowUpAttribution(candidate, fresh);
  const saved = JSON.stringify({ doc, candidate });
  expect(inspectConsent(candidate)).toEqual([]);
  expect(checkConsistency(candidate)).toContainEqual(expect.objectContaining({ kind: 'unknown_layout', attribution: extra }));
  expect(commitAiCandidate(doc, candidate, 'verification', fresh, null, deps)).toMatchObject({
    ok: false, code: 'rejected', message: 'invalid_ai_delta', currentRevision: doc.revision.number,
  });
  expect(JSON.stringify({ doc, candidate })).toBe(saved);
});

test('refuses two verification attributions for one new follow-up under already saved consent', () => {
  const { doc, deps, c } = setup();
  const candidate = structuredClone(doc);
  addFollowUpAttribution(candidate, c);
  candidate.evidence.pop();
  const first = candidate.evidence.at(-1);
  if (!first) throw new Error('Missing synthetic attribution');
  expect(commitAiCandidate(doc, candidate, 'verification', c, null, deps).ok).toBe(true);
  candidate.evidence.push({ ...first, id: 'ev_0000000000000005' });
  expect(commitAiCandidate(doc, candidate, 'verification', c, null, deps)).toMatchObject({ ok: false, message: 'invalid_ai_delta' });
});

test.each(['edit', 'delete', 'retire', 'note', 'convert', 'consent', 'link', 'new_marker'] as const)('refuses ordinary system tamper %s even when it preserves typed reference validity', variant => {
  const { doc, deps } = setup();
  doc.evidence.push(attributed(doc, extra.id, requirement, []));
  const attached = { id: 'link_0000000000000001', kind: 'evidenced_by', from: requirement, to: extra } as const;
  doc.links.push(attached);
  const ordinaryId = 'ev_0000000000000004';
  doc.evidence.push({ id: ordinaryId, status: 'active', label: 'reported', statement: 'Ordinary row' });
  const proposed = structuredClone(doc);
  switch (variant) {
    case 'edit': proposed.evidence[0].statement += ':extra'; break;
    case 'delete': proposed.evidence.shift(); break;
    case 'retire': proposed.evidence[0].status = 'retired'; break;
    case 'note': proposed.evidence[0].limitations = oldNote; break;
    case 'convert': proposed.evidence[3] = attributed(proposed, ordinaryId, decision, []); break;
    case 'consent': proposed.evidence[1].statement = proposed.evidence[1].statement.replace('Synthetic approver', 'Altered approver'); break;
    case 'link': proposed.links = []; break;
    case 'new_marker': proposed.evidence.push({
      id: 'ev_0000000000000005', status: 'active', label: 'inferred', statement: 'D3 classification inherited from a source record',
      sourceRef: 'blueprint-ai-d3-inherited:v1:decision:' + decision.id + ':response:' + response.id,
    }); break;
  }
  const saved = JSON.stringify(doc);
  const candidateBytes = JSON.stringify(proposed);
  expect(() => prepareCandidate(doc, proposed, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(commitAiCandidate(doc, proposed, 'ordinary', null, null, deps)).toMatchObject({ ok: false, code: 'rejected', message: 'invalid_ai_delta' });
  expect(JSON.stringify(doc)).toBe(saved);
  expect(JSON.stringify(proposed)).toBe(candidateBytes);
});

test('protects consent referenced only by a retained retired attribution', () => {
  const { doc, deps } = setup();
  doc.discovery.followUps = [];
  doc.evidence[0].status = 'retired';
  const changed = structuredClone(doc);
  changed.evidence.pop();
  expect(() => prepareCandidate(doc, changed, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(prepareCandidate(doc, structuredClone(doc), 'ordinary', deps)).toEqual(doc);
});

test.each(['repair_notes', 'restore_visibility'] as const)('requires host-held mode, exact revision and candidate scope for %s at both entry points', mode => {
  const { doc, deps } = setup();
  if (mode === 'repair_notes') doc.evidence[0].limitations = oldNote;
  else {
    doc.evidence[0].status = 'retired';
    doc.evidence[0].retiredReason = 'Older edit';
  }
  doc.evidence.push(attributed(doc, extra.id, decision, []));
  const preview = selection(doc, mode);
  const repaired = repairEvidence(doc, preview);
  const before = JSON.stringify(doc);
  const failures: { selected?: RepairSelection; requested: WriteMode; result: 'stale_revision' | 'invalid_ai_delta' }[] = [
    { requested: mode, result: 'invalid_ai_delta' },
    { requested: mode, selected: { ...preview, revision: preview.revision + 1 }, result: 'stale_revision' },
    { requested: mode, selected: { ...preview, mode: mode === 'repair_notes' ? 'restore_visibility' : 'repair_notes' }, result: 'invalid_ai_delta' },
    { requested: mode, selected: { ...preview, attributions: [extra] }, result: 'invalid_ai_delta' },
    { requested: 'ordinary', selected: preview, result: 'invalid_ai_delta' },
  ];
  for (const failure of failures) {
    expect(() => prepareCandidate(doc, repaired, failure.requested, deps, failure.selected)).toThrow(failure.result);
    expect(commitAiCandidate(doc, repaired, failure.requested, null, null, deps, failure.selected)).toMatchObject({
      ok: false, code: failure.result === 'stale_revision' ? 'stale_revision' : 'rejected', currentRevision: doc.revision.number,
    });
  }
  expect(JSON.stringify(doc)).toBe(before);
  expect(prepareCandidate(doc, repaired, mode, deps, preview)).toEqual(repaired);
  expect(commitAiCandidate(doc, repaired, mode, null, null, deps, preview).ok).toBe(true);
});

test('commits a classification marker with the original parent and a single revision advance', () => {
  const { doc, deps } = setup();
  doc.evidence.push(attributed(doc, extra.id, response, [], grantId, true));
  const proposed = structuredClone(doc);
  proposed.links.push({ id: 'link_0000000000000001', kind: 'derived_from', from: decision, to: response });
  const saved = JSON.stringify(doc);
  const result = commitAiCandidate(doc, proposed, 'ordinary', null, null, deps);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.document.revision.number).toBe(doc.revision.number + 1);
  expect(result.document.revision.parentDigest).toBe(revisionContentDigest(doc));
  expect(result.document.evidence).toHaveLength(4);
  expect(decodeInheritance(result.document.evidence[3])).toEqual({ target: decision, source: response });
  expect(result.document.links[1]).toMatchObject({ kind: 'evidenced_by', from: decision });
  expect(checkConsistency(result.document)).toEqual([]);
  expect(JSON.stringify(doc)).toBe(saved);
  expect(proposed.evidence).toHaveLength(3);
});

test('guards identifiers in the complete ordinary candidate and permits removing a foreign record', () => {
  const { doc, deps } = setup();
  const foreign = structuredClone(doc);
  foreign.scope.risks.push({ id: 'clientalpha_1234567890abcdef', status: 'active', statement: 'Unrelated synthetic risk', severity: 'low' });
  const before = JSON.stringify({ doc, foreign });
  expect(guardIdentifiers(doc)).toBe(true);
  expect(guardIdentifiers(foreign)).toBe(false);
  expect(() => prepareCandidate(doc, foreign, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(commitAiCandidate(doc, foreign, 'ordinary', null, null, deps)).toMatchObject({
    ok: false, code: 'rejected', currentRevision: doc.revision.number,
  });
  expect(commitAiCandidate(foreign, doc, 'ordinary', null, null, deps).ok).toBe(true);
  expect(JSON.stringify({ doc, foreign })).toBe(before);
});

test('keeps an older draft and frozen snapshot editable without allowing a new foreign ID reference', () => {
  const { doc, deps } = setup();
  const foreignRisk = { type: 'risk', id: 'clientalpha_1234567890abcdef' } as const;
  doc.scope.risks.push({ id: foreignRisk.id, status: 'active', statement: 'Older synthetic risk', severity: 'low' });
  doc.history.baselines.push(frozen(doc));
  const candidate = structuredClone(doc);
  candidate.scope.risks[1].statement = 'Updated synthetic risk';

  expect(guardIdentifiers(doc)).toBe(false);
  expect(prepareCandidate(doc, candidate, 'ordinary', deps)).toEqual(candidate);
  const saved = commitAiCandidate(doc, candidate, 'ordinary', null, null, deps);
  expect(saved.ok).toBe(true);
  if (!saved.ok) throw new Error(saved.message);
  expect(guardIdentifiers(saved.document)).toBe(false);
  expect(saved.document.history).toEqual(doc.history);

  const linked = structuredClone(candidate);
  linked.links.push({ id: 'link_0000000000000001', kind: 'decided_by', from: foreignRisk, to: decision });
  expect(() => prepareCandidate(doc, linked, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(commitAiCandidate(doc, linked, 'ordinary', null, null, deps).ok).toBe(false);
});

test.each(['repair_notes', 'restore_visibility'] as const)('keeps reviewed %s available for a file with unchanged foreign IDs', mode => {
  const { doc, deps } = setup();
  if (mode === 'repair_notes') doc.evidence[0].limitations = oldNote;
  else doc.evidence[0].status = 'retired';
  const foreign = structuredClone(doc);
  foreign.scope.risks.push({ id: 'clientalpha_1234567890abcdef', status: 'active', statement: 'Unrelated synthetic risk', severity: 'low' });
  const preview = selection(doc, mode);
  const repaired = repairEvidence(foreign, preview);
  expect(repaired.evidence[0]).not.toEqual(foreign.evidence[0]);
  expect(commitAiCandidate(doc, repairEvidence(doc, preview), mode, null, null, deps, preview).ok).toBe(true);
  expect(guardIdentifiers(foreign)).toBe(false);
  expect(prepareCandidate(foreign, repaired, mode, deps, preview)).toEqual(repaired);
  const saved = commitAiCandidate(foreign, repaired, mode, null, null, deps, preview);
  expect(saved.ok).toBe(true);
  if (saved.ok) expect(guardIdentifiers(saved.document)).toBe(false);
});

test('the complete acceptance checks new attribution, consent and link at the commit boundary', () => {
  const { doc, deps, c } = setup();
  const newGrant: ConsentRecord = { ...c, id: 'synthetic-grant-2',
    features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }] };
  const candidate = structuredClone(doc);
  const target = { type: 'requirement', id: 'req_0000000000000002' } as const;
  candidate.scope.requirements.push({ ...doc.scope.requirements[0], id: target.id, shareable: false,
    externalAlias: 'x-000000000002', sourceResponseIds: [response.id] });
  const acceptedDigest = substantiveDigest(candidate, target);
  if (!acceptedDigest) throw new Error('Missing synthetic requirement');
  const requestDigest = 'b'.repeat(64);
  const source = { id: 's01', name: 'synthetic.txt', occurrenceId: '9d3133bb-efb2-4e33-9e26-00bab8a6492b', format: 'txt',
    originalSha256: 'a'.repeat(64), extractionSha256: 'c'.repeat(64) };
  const statement = encodeDiscoveryStatement({
    version: 1, usedD3: true, manifestDigest: requestDigest, kind: 'business_requirement', proposalId: 'p01', reviewerRole: 'Analyst',
    edited: false, sources: [source], citations: [{ sourceIndex: 0, quote: 'Synthetic', ref: {
      sourceId: source.id, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256,
      anchor: { kind: 'text', start: 0, end: 9 },
    } }],
  });
  candidate.evidence.push({ id: extra.id, status: 'active', ...encodeAttribution({
    feature: 'discovery', statementVersion: 1, usedD3: true, statement, label: 'inferred', target, acceptedDigest,
    generator: { kind: 'openai_compatible', canonicalBaseUrl: destination.canonicalBaseUrl, requestedModel: destination.requestedModel, match: 'matched' },
    screener: null, consentId: newGrant.id, requestDigest,
  }) }, {
    id: 'ev_0000000000000004', status: 'active', ...encodeConsent(newGrant),
  });
  candidate.links.push({ id: 'link_0000000000000001', kind: 'evidenced_by', from: target, to: extra });
  expect(commitAiCandidate(doc, candidate, 'discovery', null, null, deps)).toMatchObject({ ok: false, code: 'rejected' });
  expect(commitAiCandidate(doc, candidate, 'qa', newGrant, null, deps)).toMatchObject({ ok: false, code: 'rejected' });
  const withoutConsent = structuredClone(candidate);
  withoutConsent.evidence.pop();
  expect(commitAiCandidate(doc, withoutConsent, 'discovery', newGrant, null, deps)).toMatchObject({ ok: false, code: 'rejected' });
  const withoutLink = structuredClone(candidate);
  withoutLink.links = [];
  expect(commitAiCandidate(doc, withoutLink, 'discovery', newGrant, null, deps)).toMatchObject({ ok: false, code: 'rejected' });
  const result = commitAiCandidate(doc, candidate, 'discovery', newGrant, null, deps);
  expect(result.ok).toBe(true);
  if (result.ok) expect(checkConsistency(result.document)).toEqual([]);
  expect(doc.evidence).toHaveLength(2);
});

test.each(['non-ID text', 'shifted role'] as const)('keeps historical consent with %s scoped beside fresh acceptance', variant => {
  const { doc, deps, c } = setup();
  const prefix = 'blueprint-ai-consent:v1:';
  const slots = (doc.evidence[1].sourceRef ?? '').slice(prefix.length).split(':');
  if (variant === 'non-ID text') slots[1] = 'corrupted';
  else slots.splice(1, 1);
  doc.evidence[1].sourceRef = prefix + slots.join(':');
  doc.history.baselines.push(frozen(doc));
  const expected = [{ attribution: evidence, consentId: grantId, kind: 'malformed', severity: 'warning' }];
  expect(inspectConsent(doc)).toEqual(expected);
  const fresh = { ...c, id: 'synthetic-grant-2' };
  const proposed = structuredClone(doc);
  addFollowUpAttribution(proposed, fresh);
  const saved = JSON.stringify({ doc, proposed });
  const result = commitAiCandidate(doc, proposed, 'verification', fresh, null, deps);
  expect(result.ok).toBe(true);
  if (result.ok) expect(inspectConsent(result.document)).toEqual(expected);
  expect(guardIdentifiers(doc)).toBe(true);
  expect(JSON.stringify({ doc, proposed })).toBe(saved);
});

test('keeps every system row, quote, link and note out of the external projection and artifacts', () => {
  const { doc } = setup();
  doc.evidence.push(attributed(doc, extra.id, requirement, []));
  doc.evidence[2].limitations = oldNote;
  doc.links.push({ id: 'link_0000000000000001', kind: 'evidenced_by', from: requirement, to: extra });
  const marker = { type: 'evidence', id: 'ev_0000000000000006' } as const;
  doc.evidence.push({ ...encodeInheritance({ target: requirement, source: response }), id: marker.id, status: 'active' });
  doc.links.push({ id: 'link_0000000000000002', kind: 'evidenced_by', from: requirement, to: marker });
  const baseline = frozen(doc);
  doc.history.baselines.push(baseline);
  const before = JSON.stringify(baseline);
  const model = externalProjection(baseline);
  expect(model.requirements[0].statement).toBe(sharedSentinel);
  const artifacts = generatePackage(doc, baseline.id, 'external_review', { generatedAt: time, packageId: 'pkg_0000000000000001' });
  expect(artifacts.model).toEqual(model);
  const external = JSON.stringify({ model, artifacts });
  expect(external).toContain(sharedSentinel);
  for (const sentinel of [quoteSentinel, oldNote, grantId, extra.id, marker.id, 'D3 classification inherited', 'blueprint-ai-', 'evidenced_by']) {
    expect(external).not.toContain(sentinel);
  }
  expect(JSON.stringify(baseline)).toBe(before);
});

test.each(['missing_attribution', 'foreign_id', 'new_shared_target'] as const)('refuses an AI candidate with %s', scenario => {
  const { doc, deps, c } = setup();
  const proposed = structuredClone(doc);
  if (scenario === 'missing_attribution') {
    proposed.discovery.followUps[0].text = 'Unattributed AI edit';
  } else {
    const target: RecordRef = scenario === 'foreign_id'
      ? requirement : { type: 'requirement', id: 'req_0000000000000008' };
    if (scenario === 'foreign_id') proposed.scope.risks[0].id = 'clientalpha_1234567890abcdef';
    else proposed.scope.requirements.push({ ...proposed.scope.requirements[0], id: target.id, externalAlias: 'x-000000000008' });
    proposed.evidence.push(attributed(proposed, extra.id, target, []));
    proposed.links.push({ id: 'link_0000000000000001', kind: 'evidenced_by', from: target, to: extra });
  }
  expect(commitAiCandidate(doc, proposed, 'verification', c, null, deps)).toMatchObject({ ok: false, code: 'rejected', message: 'invalid_ai_delta' });
  expect(prepareCandidate(doc, structuredClone(doc), 'ordinary', deps)).toEqual(doc);
});

test('an identifiable damaged inheritance marker refuses a change to its target and allows an unrelated save', () => {
  const { doc, deps } = setup();
  doc.evidence.push({
    ...attributed(doc, extra.id, decision, []), statement: 'Damaged inheritance marker',
    sourceRef: 'blueprint-ai-d3-inherited:v1:decision:' + decision.id + ':response:' + response.id,
  });
  const revised = structuredClone(doc);
  revised.decisions[0].rationale = 'Changed rationale';
  expect(() => prepareCandidate(doc, revised, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  const unrelated = structuredClone(doc);
  unrelated.context.title = 'Unrelated title';
  expect(prepareCandidate(doc, unrelated, 'ordinary', deps)).toEqual(unrelated);
});

test.each(['baseline', 'attachments'] as const)('protects %s custody during an evidence document edit', field => {
  const { doc, deps } = setup();
  doc.history.baselines.push(frozen(doc));
  const changed = structuredClone(doc);
  if (field === 'baseline') {
    changed.history.baselines[0] = frozen({ ...doc, context: { ...doc.context, title: 'Changed historical title' } });
  } else {
    changed.attachments.push({
      id: 'att_0000000000000001', kind: 'raw_v1_import', importedAt: time,
      sha256: digestCanonical({}), document: {}, findings: [],
    });
  }
  const before = JSON.stringify(doc);
  expect(() => prepareCandidate(doc, changed, 'ordinary', deps)).toThrow(/^invalid_ai_delta$/);
  expect(prepareCandidate(doc, structuredClone(doc), 'ordinary', deps)).toEqual(doc);
  expect(JSON.stringify(doc)).toBe(before);
});

test('checks the draft before Freeze and preserves evidence across kernel history operations', () => {
  const { doc, deps } = setup();
  expect(checkConsistency(doc).filter(blocksConsistency)).toEqual([]);
  const snapshot = createBaseline(doc, deps);
  if (!snapshot.ok) throw new Error(snapshot.message);
  const accepted = recordAcceptance(snapshot.document, {
    baselineId: snapshot.baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'Reviewer',
    actorRef: 'Fixture reviewer', sourceRef: 'Fixture acceptance', disposition: 'accepted_with_conditions',
    conditions: [{ statement: 'Confirm fixture condition' }],
  }, deps);
  if (!accepted.ok) throw new Error(accepted.message);
  const acceptance = accepted.document.history.acceptances[0];
  const dispositioned = applyEdit(accepted.document, accepted.document.revision.number, {
    op: 'disposition_condition', acceptanceId: acceptance.id, conditionId: acceptance.conditions[0].id, statement: 'Confirmed',
  }, deps);
  if (!dispositioned.ok) throw new Error(dispositioned.message);
  const revoked = applyEdit(dispositioned.document, dispositioned.document.revision.number, {
    op: 'revoke_acceptance', acceptanceId: acceptance.id, reason: 'Withdrawn',
  }, deps);
  if (!revoked.ok) throw new Error(revoked.message);
  expect(revoked.document.revision.number).toBe(doc.revision.number + 4);
  expect(revoked.document.history.baselines).toEqual([snapshot.baseline]);
  expect(revoked.document.evidence).toEqual(doc.evidence);
  expect(revoked.document.links).toEqual(doc.links);
  expect(checkInternalBaseline(snapshot.baseline)).toEqual([]);
  expect(revoked.document.history.acceptances[0]).toMatchObject({ revokedReason: 'Withdrawn', conditions: [{ disposition: { statement: 'Confirmed' } }] });
});

test('requires the attribution of a retired system displayed through a field override alias', () => {
  const { doc } = setup();
  const target = { type: 'system', id: 'sys_0000000000000001' } as const;
  const owner = 'Legacy Owner';
  doc.technical.systems.push({ id: target.id, status: 'retired', vendor: 'Synthetic Vendor', legacy: { alias: owner, index: 1, refs: {} } });
  doc.technical.ownership.push({
    id: 'own_0000000000000001', status: 'active', consumerSystemIds: [], fieldOverrides: [{ field: 'fixture', owner }],
  });
  doc.evidence.push({ ...attributed(doc, extra.id, target, []), status: 'retired' });
  expect(checkConsistency(doc).filter(blocksConsistency)).toContainEqual({ kind: 'visibility', attribution: extra, target, source: null });
  const unlinked = structuredClone(doc);
  unlinked.technical.ownership[0].fieldOverrides = [];
  expect(checkConsistency(unlinked).filter(blocksConsistency)).toEqual([]);
});

test('an already correct notes selection preserves the current revision', () => {
  const { doc, deps } = setup();
  const preview = selection(doc, 'repair_notes');
  const proposed = repairEvidence(doc, preview);
  const result = commitAiCandidate(doc, proposed, 'repair_notes', null, null, deps, preview);
  expect(result).toEqual({ ok: true, document: doc });
});
