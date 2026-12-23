import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsentRecord } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredContent } from '../../../../src/blueprint/engagement/baselines';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { RECORD_REGISTRY, type RecordRef } from '../../../../src/blueprint/engagement/records';
import {
  classifyRecords, guardIdentifiers, HOST_ID_PREFIXES, preserveClassification,
} from '../../../../src/blueprint/workbench/aiClassification';
import { decodeInheritance, encodeAttribution, encodeConsent, encodeInheritance, type AttributionV1 } from '../../../../src/blueprint/workbench/aiEvidence';

const now = '2026-12-02T11:00:00.000Z';
const question = { type: 'question', id: 'q_0000000000000001' } as const;
const source = { type: 'response', id: 'resp_0000000000000001' } as const;
const ordinarySource = { type: 'response', id: 'resp_0000000000000002' } as const;
const requirement = { type: 'requirement', id: 'req_0000000000000001' } as const;
const decision = { type: 'decision', id: 'dec_0000000000000001' } as const;
const risk = { type: 'risk', id: 'risk_0000000000000001' } as const;
const d3 = { tier: 'D3', withheld: true };
const d2 = { tier: 'D2', withheld: false };
const unknown = { tier: 'unclassified', withheld: true };

function setup() {
  let counter = 80;
  const deps: AuthoringDeps = {
    newId: jest.fn(prefix => prefix + '_' + (++counter).toString(16).padStart(16, '0')),
    now: jest.fn(() => now),
  };
  const doc = createEngagement(deps, { title: 'Synthetic project', customerRef: 'Synthetic customer', profile: 'business_only', responsibleStaffRole: 'Analyst' });
  doc.discovery.questions.push({ id: question.id, status: 'active', questionId: 'q-starter', text: 'What is your process?', applicability: 'applicable' });
  const sample: EngagementDocument['discovery']['responses'][number] = {
    id: source.id, status: 'active', questionId: question.id, respondentRole: 'Operator', respondentRef: 'Private origin',
    recordedByRole: 'Reviewer', recordedAt: now, sourceRef: 'Private source', text: 'Reviewed synthetic text', evidenceLabel: 'reported',
  };
  doc.discovery.responses.push(sample, { ...sample, id: ordinarySource.id, text: 'Ordinary response' });
  doc.scope.requirements.push({ id: requirement.id, status: 'active', shareable: false, statement: 'Review invoices', kind: 'business', sourceResponseIds: [] });
  doc.decisions.push({ id: decision.id, status: 'active', shareable: false, statement: 'Review completed', rationale: 'Operator rationale', responsibleRole: 'Owner', decidedAt: now });
  doc.scope.risks.push({ id: risk.id, status: 'active', statement: 'Review delay', severity: 'low' });
  jest.clearAllMocks();
  return { doc, deps };
}

function markFromAi(doc: EngagementDocument, target: RecordRef, usedD3 = true, retired = false) {
  const feature = usedD3 ? 'discovery' : 'verification';
  const input: AttributionV1 = {
    feature, statementVersion: 1, usedD3, label: 'inferred', statement: `blueprint-ai-${feature}:v1:${usedD3}:fixture`,
    target, acceptedDigest: 'a'.repeat(64), requestDigest: 'b'.repeat(64), consentId: 'fixture-consent',
    generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://localhost:45909/v1', requestedModel: 'synthetic', match: 'matched' },
    screener: null,
  };
  doc.evidence.push({
    ...encodeAttribution(input), id: 'ev_' + (doc.evidence.length + 1).toString(16).padStart(16, '0'),
    status: retired ? 'retired' : 'active',
  });
}

function derive(doc: EngagementDocument, target: RecordRef, from = source): void {
  doc.links.push({ kind: 'derived_from', id: 'link_' + (doc.links.length + 1).toString(16).padStart(16, '0'), from: target, to: from });
}

function reopen(doc: EngagementDocument): EngagementDocument {
  return EngagementDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
}

test('constructs a closed prefix inventory independently from the source and record registry', () => {
  const content = join(process.cwd(), 'src', 'blueprint', 'engagement');
  const sources = readdirSync(content, { recursive: true }).filter(path => typeof path === 'string' && path.endsWith('.ts'));
  const callSites = sources.flatMap(path => [...readFileSync(join(content, String(path)), 'utf8').matchAll(/\bnewId\(\s*['"]([a-z]+)['"]\s*\)/g)].map(match => match[1]));
  expect(sources).toEqual(expect.arrayContaining(['authoring.ts', 'baselines.ts', join('interchange', 'v1Import.ts')]));
  expect(callSites).toEqual(expect.arrayContaining(['eng', 'link', 'att', 'bl', 'acc', 'cond']));
  const expected = [...new Set([...Object.values(RECORD_REGISTRY).map(entry => entry.prefix), ...callSites])].sort();
  expect([...HOST_ID_PREFIXES].sort()).toEqual(expected);
});

test.each([
  ['known-length foreign prefix', 'clientalpha_1234567890abcdef'],
  ['short foreign prefix from a hand-edited file', 'clientalpha_12345678'],
  ['short legal prefix', 'risk_12345678'],
  ['uppercase hex', 'risk_1234567890ABCDEF'],
] as const)('rejects only the %s identifier variant', (_label, invalid) => {
  const { doc } = setup();
  const broken = structuredClone(doc);
  broken.scope.risks[0].id = invalid;
  expect(guardIdentifiers(broken)).toBe(false);
  expect(guardIdentifiers(doc)).toBe(true);
});

test('validates nested acceptance and frozen covered identifiers while leaving archived raw prose unaltered', () => {
  const { doc } = setup();
  const covered = structuredClone(coveredContent(doc));
  doc.history.baselines.push({
    id: 'bl_0000000000000001', externalRef: 'x-000000000001', createdAt: now, profile: 'business_only',
    packageGenerationVersion: 1, canonicalizationVersion: 1, digest: digestCanonical(covered), coveredContent: covered,
  });
  doc.history.acceptances.push({
    id: 'acc_0000000000000001', audience: 'internal_full', audienceDigest: 'a'.repeat(64), actorRole: 'Reviewer',
    actorRef: 'Raw actor ref', sourceRef: 'Raw source text', baselineId: doc.history.baselines[0].id, recordedAt: now,
    disposition: 'accepted_with_conditions', imported: false, conditions: [{ id: 'cond_0000000000000001', statement: 'Check legacy_ref_12345678' }],
  });
  const brokenCondition = structuredClone(doc);
  brokenCondition.history.acceptances[0].conditions[0].id = 'clientalpha_1234567890abcdef';
  expect(guardIdentifiers(brokenCondition)).toBe(false);
  const badSnapshot = structuredClone(doc);
  const changed = structuredClone(doc);
  changed.scope.risks[0].id = 'clientalpha_1234567890abcdef';
  const injected = coveredContent(changed);
  badSnapshot.history.baselines[0].coveredContent = injected;
  badSnapshot.history.baselines[0].digest = digestCanonical(injected);
  expect(guardIdentifiers(badSnapshot)).toBe(false);
  expect(guardIdentifiers(doc)).toBe(true);
});

test('applies the host identifier grammar to the engagement recorded inside consent', () => {
  const { doc } = setup();
  const consent: ConsentRecord = {
    id: 'fixture-consent', time: now, authorizer: 'Synthetic approver', basis: 'Fixture basis',
    scope: { app: 'workbench', sessionId: 'fixture-session', engagementId: doc.engagementId, epoch: 1, replacementGeneration: 0, revision: 1 },
    features: [{ feature: 'verification', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
    recipients: [{
      binding: { role: 'generator', generation: 1,
        destination: canonicalDestination({ role: 'generator', kind: 'openai', requestedModel: 'fixture-model' }) },
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    }],
  };
  const id = 'ev_0000000000000001';
  doc.evidence.push({ id, status: 'active', ...encodeConsent(consent) });
  const foreign = structuredClone(doc);
  foreign.evidence[0] = { id, status: 'active', ...encodeConsent({
    ...consent, scope: { ...consent.scope, engagementId: 'clientalpha_1234567890abcdef' },
  }) };
  expect(guardIdentifiers(foreign)).toBe(false);
  foreign.evidence[0].statement = 'Damaged statement with a foreign engagement ID';
  expect(guardIdentifiers(foreign)).toBe(false);
  expect(guardIdentifiers(doc)).toBe(true);
  doc.evidence[0].statement = 'Identifiable legacy consent with an unreadable statement';
  expect(guardIdentifiers(doc)).toBe(true);
});

test('checks the typed source ID of an inheritance marker with a damaged statement', () => {
  const { doc } = setup();
  const record = { statement: 'Damaged inheritance statement', status: 'active', id: 'ev_0000000000000001' } as const;
  doc.evidence.push({ ...encodeInheritance({ target: requirement, source }), ...record });
  const foreign = structuredClone(doc);
  foreign.evidence[0] = { ...encodeInheritance({
    target: requirement, source: { type: 'response', id: 'clientalpha_1234567890abcdef' },
  }), ...record };
  expect(guardIdentifiers(foreign)).toBe(false);
  expect(guardIdentifiers(doc)).toBe(true);
});

test.each(['derived_from', 'sourceResponseIds'] as const)('withholds the surviving target of a dangling %s relationship', via => {
  const { doc } = setup();
  if (via === 'derived_from') derive(doc, requirement);
  else doc.scope.requirements[0].sourceResponseIds = [source.id];
  expect(classifyRecords(doc).lookup(requirement, 'statement')).toEqual(d2);
  const dangling = structuredClone(doc);
  dangling.discovery.responses.shift();
  expect(classifyRecords(dangling).lookup(requirement, 'statement')).toEqual(d3);
  expect(classifyRecords(dangling).lookup(ordinarySource, 'text')).toEqual(d2);
});

test('classifies ordinary, embedded and deleted internal ID tokens before retrieval', () => {
  const { doc } = setup();
  doc.scope.requirements[0].statement = 'The ordinary business process';
  doc.delivery.changeRequests.push({
    id: 'cr_0000000000000001', status: 'active', state: 'open',
    statement: 'Review deleted requirement req_0123456789012345 from the earlier scope',
  });
  const changed = structuredClone(doc);
  changed.scope.requirements[0].statement = 'Review __req_0123456789012345__ exactly as captured';
  const original = changed.scope.requirements[0].statement;
  const classified = classifyRecords(changed);
  expect(classifyRecords(doc).lookup(requirement, 'statement')).toEqual(d2);
  expect(classified.lookup(requirement, 'statement')).toEqual(d3);
  expect(classified.lookup({ type: 'change_request', id: 'cr_0000000000000001' }, 'statement')).toEqual(d3);
  expect(changed.scope.requirements[0].statement).toBe(original);
  expect(classified.lookup(requirement, 'unknownField')).toEqual(unknown);
  expect(classified.lookup(requirement, 'kind')).toEqual({ tier: 'D1', withheld: false });
  expect(classified.lookup(ordinarySource, 'respondentRef')).toEqual(d3);
});

test('refuses to downgrade either of two ID-bearing fields on a surviving record', () => {
  const { doc, deps } = setup();
  doc.decisions[0].statement = 'Earlier work included __req_0123456789012345__';
  doc.decisions[0].rationale = 'Origin still records resp_0123456789012345';
  expect(classifyRecords(doc).lookup(decision, 'statement')).toEqual(d3);
  expect(classifyRecords(doc).lookup(decision, 'rationale')).toEqual(d3);

  const candidate = structuredClone(doc);
  candidate.decisions[0].statement = 'Earlier work included the requirement';
  expect(() => preserveClassification(doc, candidate, deps)).toThrow(/^classification_downgrade$/);

  candidate.decisions[0].statement = doc.decisions[0].statement;
  candidate.decisions[0].responsibleRole = 'Another reviewer';
  expect(preserveClassification(doc, candidate, deps)).toEqual(candidate);
});

test.each(['derived_from', 'sourceResponseIds'] as const)('persists D3 inherited from an ID-bearing prose field through %s', via => {
  const { doc, deps } = setup();
  doc.discovery.responses[0].text = 'Revisit the earlier __req_0123456789012345__';
  expect(classifyRecords(doc).lookup(source, 'text')).toEqual(d3);
  expect(classifyRecords(doc).lookup(source, 'respondentRole')).toEqual(d2);
  expect(classifyRecords(doc).lookup(requirement, 'statement')).toEqual(d2);

  const candidate = structuredClone(doc);
  if (via === 'derived_from') derive(candidate, requirement);
  else candidate.scope.requirements[0].sourceResponseIds = [source.id];
  expect(classifyRecords(candidate).lookup(requirement, 'statement')).toEqual(d3);
  expect(classifyRecords(candidate).lookup(ordinarySource, 'text')).toEqual(d2);
  const stored = preserveClassification(doc, candidate, deps);
  expect(stored.evidence).toHaveLength(1);
  expect(decodeInheritance(stored.evidence[0])).toEqual({ target: requirement, source });
  const older = reopen(stored);
  older.links = older.links.filter(link => link.kind !== 'derived_from');
  older.scope.requirements[0].sourceResponseIds = [];
  expect(classifyRecords(reopen(older)).lookup(requirement, 'statement')).toEqual(d3);
});

test.each(['sourceResponseIds', 'derived_from'] as const)('keeps an ordinary trace D2 through %s when only source identity fields are D3', relation => {
  const { doc, deps } = setup();
  expect(classifyRecords(doc).lookup(source, 'respondentRef')).toEqual(d3);
  expect(classifyRecords(doc).lookup(source, 'sourceRef')).toEqual(d3);
  expect(classifyRecords(doc).lookup(source, 'text')).toEqual(d2);

  const candidate = structuredClone(doc);
  if (relation === 'sourceResponseIds') candidate.scope.requirements[0].sourceResponseIds = [source.id];
  else derive(candidate, requirement);
  expect(classifyRecords(candidate).lookup(requirement, 'statement')).toEqual(d2);

  const stored = preserveClassification(doc, candidate, deps);
  expect(stored.evidence).toEqual([]);
  expect(classifyRecords(reopen(stored)).lookup(requirement, 'statement')).toEqual(d2);
});

test('keeps an old retired D3 attribution, withholds evidence and treats copied legacy fields as D3', () => {
  const { doc } = setup();
  markFromAi(doc, question, true, true);
  markFromAi(doc, question, false);
  doc.scope.risks[0].legacy = { alias: 'synthetic raw import', index: 0, refs: {} };
  const index = classifyRecords(reopen(doc));
  expect(index.lookup(question, 'text')).toEqual(d3);
  expect(index.lookup(risk, 'statement')).toEqual(d3);
  expect(index.lookup(ordinarySource, 'text')).toEqual(d2);
  expect(index.lookup({ type: 'evidence', id: doc.evidence[0].id }, 'statement')).toEqual(unknown);
});

test('preserves a promoted decision and an existing requirement after an older editor removes the reviewed relation', () => {
  for (const target of [decision, requirement]) {
    const { doc, deps } = setup();
    markFromAi(doc, source, true, true);
    const candidate = structuredClone(doc);
    derive(candidate, target);
    const marker = preserveClassification(doc, candidate, deps);
    expect(candidate.evidence).toHaveLength(1);
    expect(marker.evidence).toHaveLength(2);
    expect(decodeInheritance(marker.evidence[1])).toEqual({ target, source });
    expect(marker.evidence[1]).toMatchObject({
      id: 'ev_0000000000000052', observedAt: now, status: 'active', label: 'inferred',
    });
    expect(marker.links[1]).toEqual({
      id: 'link_0000000000000053', from: target, to: { type: 'evidence', id: 'ev_0000000000000052' }, kind: 'evidenced_by',
    });
    expect(deps.newId).toHaveBeenNthCalledWith(1, 'ev');
    expect(deps.newId).toHaveBeenNthCalledWith(2, 'link');
    expect(deps.now).toHaveBeenCalledTimes(1);
    const saved = reopen(marker);
    saved.links = saved.links.filter(link => link.kind !== 'derived_from');
    expect(classifyRecords(reopen(saved)).lookup(target, 'statement')).toEqual(d3);
  }
});

test('persists a new requirement derived by sourceResponseIds with mixed sources and deduplicates equivalent links', () => {
  const { doc, deps } = setup();
  markFromAi(doc, source);
  const target = { type: 'requirement', id: 'req_0000000000000002' } as const;
  const candidate = structuredClone(doc);
  candidate.scope.requirements.push({ ...candidate.scope.requirements[0], id: target.id, sourceResponseIds: [ordinarySource.id, source.id] });
  derive(candidate, target);
  const stored = preserveClassification(doc, candidate, deps);
  expect(stored.evidence).toHaveLength(2);
  expect(decodeInheritance(stored.evidence[1])).toEqual({ target, source });
  const older = reopen(stored);
  older.scope.requirements[1].sourceResponseIds = [];
  older.links = older.links.filter(link => link.kind !== 'derived_from');
  expect(classifyRecords(reopen(older)).lookup(target, 'statement')).toEqual(d3);
  expect(classifyRecords(older).lookup(ordinarySource, 'text')).toEqual(d2);
});

test('rejects both unmarked downgrades and allows co-deletion of the target and source', () => {
  const { doc, deps } = setup();
  markFromAi(doc, source);
  derive(doc, requirement);
  doc.scope.requirements[0].sourceResponseIds = [ordinarySource.id];
  const unlink = structuredClone(doc);
  unlink.links = [];
  expect(() => preserveClassification(doc, unlink, deps)).toThrow(/^classification_downgrade$/);
  const deleteSource = structuredClone(unlink);
  deleteSource.discovery.responses.shift();
  expect(() => preserveClassification(doc, deleteSource, deps)).toThrow(/^classification_downgrade$/);
  expect(doc.links).toHaveLength(1);
  expect(doc.discovery.responses).toHaveLength(2);
  const coDelete = structuredClone(deleteSource);
  coDelete.scope.requirements = [];
  expect(preserveClassification(doc, coDelete, deps)).toEqual(coDelete);
  expect(deps.newId).not.toHaveBeenCalled();
});

test('checks the complete surviving graph after an intermediate record disappears', () => {
  const { doc, deps } = setup();
  markFromAi(doc, source);
  derive(doc, requirement);
  // Current authoring only creates requirement/decision to response. This in-memory
  // chain pins how the classifier follows typed refs independently of route wiring.
  doc.links.push({ id: 'link_0000000000000002', kind: 'derived_from', from: decision, to: requirement });
  expect(classifyRecords(doc).lookup(decision, 'statement')).toEqual(d3);
  const candidate = structuredClone(doc);
  candidate.scope.requirements = [];
  candidate.links = [];
  expect(() => preserveClassification(doc, candidate, deps)).toThrow(/^classification_downgrade$/);
});

test('withholds identifiable damaged provenance and fails closed on unidentified scope', () => {
  const { doc } = setup();
  markFromAi(doc, source);
  doc.evidence[0].statement = 'Unknown statement version';
  expect(classifyRecords(doc).lookup(source, 'text')).toEqual(d3);
  expect(classifyRecords(doc).lookup(ordinarySource, 'text')).toEqual(d2);
  doc.evidence[0].sourceRef = 'blueprint-ai-attribution:v9:unknown';
  expect(classifyRecords(doc).lookup(ordinarySource, 'text').withheld).toBe(true);
});
