import type { ConsentRecord, RecipientConsent } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { createEngagement } from '../../../../src/blueprint/engagement/authoring';
import { MAX_STRING_CHARS } from '../../../../src/blueprint/engagement/bounds';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import type { RecordRef } from '../../../../src/blueprint/engagement/records';
import {
  decodeAttribution, decodeConsent, decodeInheritance, encodeAttribution, encodeConsent,
  encodeInheritance, substantiveDigest, type AttributionV1, type EvidenceDraft, type EvidenceRecord,
} from '../../../../src/blueprint/workbench/aiEvidence';
import { inspectConsent, validateConsentDelta, type ConsentIssue } from '../../../../src/blueprint/workbench/aiConsentIntegrity';

const timestamp = '2026-12-02T09:30:00.000Z';
const one = 'a'.repeat(64);
const two = 'b'.repeat(64);
const oldConsent = '00000000-0000-4000-8000-000000000001';
const newConsent = '00000000-0000-4000-8000-000000000002';
const requirement: RecordRef = { type: 'requirement', id: 'req_0000000000000001' };
const otherRequirement: RecordRef = { type: 'requirement', id: 'req_0000000000000002' };
const response: RecordRef = { type: 'response', id: 'resp_0000000000000001' };
const previousEvidence = 'ev_0000000000000001';
const acceptedEvidence = 'ev_0000000000000002';
const generator = canonicalDestination({
  role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:45901/v1',
  requestedModel: 'synthetic/family:v2',
});
const screener = canonicalDestination({
  role: 'screener', kind: 'openrouter_decisions', canonicalBaseUrl: 'https://openrouter.ai',
  requestedModel: 'synthetic-screen:v3',
});
const restrictions = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;

function exampleDoc(): EngagementDocument {
  const doc = createEngagement({ newId: prefix => prefix + '_1234567890abcdef', now: () => timestamp }, {
    title: 'Synthetic project', customerRef: 'Synthetic customer', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  doc.scope.requirements.push(
    { id: requirement.id, status: 'active', shareable: false, statement: 'Accepted edited text', kind: 'business', sourceResponseIds: [] },
    { id: otherRequirement.id, status: 'active', shareable: false, statement: 'Another reviewed item', kind: 'business', sourceResponseIds: [] },
  );
  return doc;
}

function grant(doc: EngagementDocument, id = newConsent, withScreener = false): ConsentRecord {
  const generatorRecipient: RecipientConsent = {
    binding: { role: 'generator', destination: generator, generation: 7 },
    restrictions, nonForwardingConfirmed: true,
  };
  const screenerRecipient: RecipientConsent = { binding: { role: 'screener', destination: screener, generation: 9 }, restrictions };
  return {
    id, time: timestamp, authorizer: 'Synthetic owner', basis: 'Owner-approved: review only',
    scope: { app: 'workbench', sessionId: 'private-session-sentinel', epoch: 3, replacementGeneration: 4, revision: 5, engagementId: doc.engagementId },
    features: [{ feature: 'discovery', roles: withScreener ? ['generator', 'screener'] : ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: withScreener ? [generatorRecipient, screenerRecipient] : [generatorRecipient],
  };
}

function attribution(target = requirement, consentId = newConsent): AttributionV1 {
  return {
    feature: 'discovery', statementVersion: 1, usedD3: true, label: 'inferred',
    statement: 'blueprint-ai-discovery:v1:true:' + encodeURIComponent('Operator review: 100%'),
    target, acceptedDigest: one,
    generator: { kind: 'openai_compatible', canonicalBaseUrl: generator.canonicalBaseUrl, requestedModel: generator.requestedModel, match: 'mixed' },
    screener: null, requestDigest: two, consentId,
  };
}

const wireAttributionPrefix = 'blueprint-ai-attribution:v1:';
const wireConsentPrefix = 'blueprint-ai-consent:v1:';
const wireInheritancePrefix = 'blueprint-ai-d3-inherited:v1:';
function wireAttribution(a: AttributionV1, id = acceptedEvidence): EvidenceRecord {
  const screen = a.screener;
  const slots = [
    a.feature, a.target.type, a.target.id, a.acceptedDigest,
    a.generator.kind, a.generator.canonicalBaseUrl, a.generator.requestedModel, a.generator.match,
    screen?.kind ?? '', screen?.canonicalBaseUrl ?? '', screen?.requestedModel ?? '', screen?.match ?? '',
    a.requestDigest, a.consentId,
  ];
  return { id, status: 'active', label: a.label, statement: a.statement, sourceRef: wireAttributionPrefix + slots.map(encodeURIComponent).join(':') };
}

function wireConsent(c: ConsentRecord, recordId = 'ev_000000000000000a'): EvidenceRecord {
  const slots = [c.id, c.scope.engagementId, ...c.recipients.flatMap(recipient => {
    const { binding: { role, destination } } = recipient;
    return [role, destination.kind, destination.canonicalBaseUrl, destination.requestedModel];
  }), digestCanonical(c.features),
  String(c.scope.epoch), String(c.scope.replacementGeneration), c.time];
  const recipients = c.recipients.map(({ binding, restrictions: termsDecision, terms, nonForwardingConfirmed }) => {
    const { destination } = binding;
    const operator = terms?.operator ?? (destination.destinationClass === 'local' ? 'local endpoint' : destination.kind);
    const label = binding.role === 'generator' ? 'Generator' : 'Screener';
    return label + ' ' + JSON.stringify({
      generation: binding.generation, model: destination.requestedModel, versionLabel: destination.versionLabel,
      operator, restrictions: termsDecision,
      ...(terms ? { retention: terms.retention, training: terms.training } : {}),
      ...(nonForwardingConfirmed === true ? { nonForwardingConfirmed } : {}),
    });
  });
  const statement = [
    'Blueprint AI consent v1', 'Authorizer ' + JSON.stringify(c.authorizer), 'Basis ' + JSON.stringify(c.basis),
    ...c.features.map(feature => 'Feature ' + JSON.stringify(feature)), ...recipients,
  ].join('\n');
  return { id: recordId, status: 'active', sourceRef: wireConsentPrefix + slots.map(encodeURIComponent).join(':'), label: 'reported', statement };
}

function row(draft: EvidenceDraft): EvidenceRecord {
  return { id: acceptedEvidence, status: 'active', ...draft };
}

function attributableDoc() {
  const doc = exampleDoc();
  const old = wireAttribution(attribution(requirement, oldConsent), previousEvidence);
  const nextGrant = grant(doc);
  doc.evidence.push(old);
  return { doc, nextGrant, old };
}

test('round-trips the 14-slot attribution with escaped delimiters and fixed empty slots', () => {
  const input = attribution();
  const saved = row(encodeAttribution(input));
  expect(saved).toEqual(wireAttribution(input));
  expect(saved.sourceRef?.slice(wireAttributionPrefix.length).split(':')).toHaveLength(14);
  expect(saved.sourceRef).toContain('synthetic%2Ffamily%3Av2:mixed:::::');
  expect(decodeAttribution(saved)).toEqual(input);
});

test('distinguishes an unavailable screened run from four empty screener slots', () => {
  const input: AttributionV1 = { ...attribution(), screener: {
    kind: 'openrouter_decisions', canonicalBaseUrl: screener.canonicalBaseUrl, requestedModel: screener.requestedModel, match: 'unavailable',
  } };
  const saved = row(encodeAttribution(input));
  expect(saved).toEqual(wireAttribution(input));
  expect(decodeAttribution(saved).screener).toEqual(input.screener);
  expect(decodeAttribution(wireAttribution(attribution())).screener).toBeNull();
});

test.each([
  ['partial screener', (s: string) => s.replace('mixed:::::', 'mixed:local_decisions::::')],
  ['missing slot', (s: string) => s.replace('mixed:::::', 'mixed::::')],
  ['wrong provider role', (s: string) => s.replace('openai_compatible', 'local_decisions')],
  ['unknown wire version', (s: string) => s.replace(':v1:', ':v2:')],
  ['malformed escape', (s: string) => s.replace('%3A', '%ZZ')],
  ['encoded twice', (s: string) => s.replace('family%3A', 'family%253A')],
  ['oversized composite', (s: string) => s + ':'.repeat(MAX_STRING_CHARS)],
])('refuses %s and accepts its exact attribution control', (_case, change) => {
  const valid = wireAttribution(attribution());
  expect(() => decodeAttribution({ ...valid, sourceRef: change(valid.sourceRef ?? '') })).toThrow(/^invalid_evidence$/);
  expect(decodeAttribution(valid).target).toEqual(requirement);
});

test.each([
  ['blueprint-ai-mapping:v1:true:body', 'mapping'],
  ['blueprint-ai-discovery:v2:true:body', 'discovery'],
  ['blueprint-ai-discovery:v1:maybe:body', 'discovery'],
  ['blueprint-ai-discovery:v1:false:body', 'discovery'],
] as const)('checks the common feature and D3 contract in %s', (statement, feature) => {
  const valid = wireAttribution(attribution());
  expect(() => decodeAttribution({ ...wireAttribution({ ...attribution(), feature }), statement })).toThrow(/^invalid_evidence$/);
  expect(decodeAttribution(valid).usedD3).toBe(true);
});

test('refuses a model field above its gateway bound before composing a draft', () => {
  const input = attribution();
  expect(() => encodeAttribution({ ...input, generator: { ...input.generator, requestedModel: 'a'.repeat(129) } })).toThrow(/^invalid_evidence$/);
  expect(encodeAttribution(input).sourceRef).toBe(wireAttribution(input).sourceRef);
});

test.each([false, true])('preserves readable role-specific consent and exact wire arity with screener=%s', withScreener => {
  const doc = exampleDoc();
  const c = grant(doc, newConsent, withScreener);
  const saved = row(encodeConsent(c));
  expect(saved).toMatchObject({ label: 'reported', statement: wireConsent(c).statement, sourceRef: wireConsent(c).sourceRef });
  expect(saved.sourceRef?.slice(wireConsentPrefix.length).split(':')).toHaveLength(withScreener ? 14 : 10);
  expect(JSON.stringify(saved)).not.toContain(c.scope.sessionId);
  expect(decodeConsent(saved)).toEqual({
    id: c.id, time: c.time, authorizer: c.authorizer, basis: c.basis, features: c.features, recipients: c.recipients,
    engagementId: doc.engagementId, configurationGeneration: 3, replacementGeneration: 4,
    optInsDigest: digestCanonical(c.features),
  });
});

test('keeps custom endpoint terms in readable form and refuses overlong composite text', () => {
  const doc = exampleDoc();
  const c = grant(doc, newConsent, true);
  const remoteGenerator = canonicalDestination({ role: 'generator', kind: 'openai_compatible',
    canonicalBaseUrl: 'https://custom.example/v1', requestedModel: 'synthetic-provider:v2' });
  const terms = { operator: 'Example: hosting', retention: 'One day\nNo logs', training: '100% excluded' };
  const recipients = [
    { binding: { role: 'generator' as const, generation: 7, destination: remoteGenerator }, restrictions, terms },
    c.recipients[1],
  ];
  const updated = { ...c, recipients };
  const saved = row(encodeConsent(updated));
  expect(saved.statement).toContain('Example: hosting');
  expect(decodeConsent(saved).recipients[0].terms).toEqual(terms);
  const long = 'x'.repeat(4000);
  const oversized = { ...updated, authorizer: long, basis: long, recipients: [
    { ...recipients[0], terms: { operator: long, retention: long, training: long } }, recipients[1],
  ] };
  expect(() => encodeConsent(oversized)).toThrow(/^invalid_evidence$/);
});

test.each([
  ['duplicate role', (parts: string[]) => { parts[6] = 'generator'; }],
  ['reordered role groups', (parts: string[]) => { parts.splice(2, 8, ...parts.slice(6, 10), ...parts.slice(2, 6)); }],
  ['partial role', (parts: string[]) => { parts[8] = ''; }],
  ['missing slot', (parts: string[]) => { parts.splice(7, 1); }],
  ['invalid time', (parts: string[]) => { parts[parts.length - 1] = 'invalid'; }],
  ['ambiguous generation', (parts: string[]) => { parts[parts.length - 2] = '04'; }],
] as const)('refuses %s in saved consent and accepts the unchanged control', (_case, change) => {
  const c = grant(exampleDoc(), newConsent, true);
  const saved = wireConsent(c);
  const parts = (saved.sourceRef ?? '').slice(wireConsentPrefix.length).split(':');
  change(parts);
  expect(() => decodeConsent({ ...saved, sourceRef: wireConsentPrefix + parts.join(':') })).toThrow(/^invalid_evidence$/);
  expect(decodeConsent(saved).recipients).toEqual(c.recipients);
});

test('matches the readable recipient model and opt-ins to the encoded scope', () => {
  const valid = wireConsent(grant(exampleDoc()));
  for (const statement of [
    valid.statement.replace('synthetic/family:v2', 'synthetic/family:v9'),
    valid.statement.replace('"optIns":[]', '"optIns":["acceptedQuotes"]'),
    valid.statement.replace('"nonForwardingConfirmed":true', '"nonForwardingConfirmed":false'),
    valid.statement.replace('"operator":"local endpoint"', '"operator":"Misleading operator","operator":"local endpoint"'),
  ]) expect(() => decodeConsent({ ...valid, statement })).toThrow(/^invalid_evidence$/);
  expect(decodeConsent(valid).id).toBe(newConsent);
});

test.each(['roles', 'data classes'] as const)('the saved consent scope digest covers approved %s', field => {
  const approved = grant(exampleDoc(), newConsent, true);
  const c: ConsentRecord = {
    ...approved,
    features: [{ feature: 'discovery', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
  };
  const saved = row(encodeConsent(c));
  const changed = field === 'roles'
    ? saved.statement.replace('"roles":["generator","screener"]', '"roles":["screener","generator"]')
    : saved.statement.replace('"dataClasses":["D2"]', '"dataClasses":["D2","D3"]');
  expect(changed).not.toBe(saved.statement);
  expect(() => decodeConsent({ ...saved, statement: changed })).toThrow(/^invalid_evidence$/);
  expect(decodeConsent(saved).features).toEqual(c.features);
});

test('round-trips a four-field typed inheritance marker with a fixed derivation statement', () => {
  const input = { target: requirement, source: response };
  const saved = row(encodeInheritance(input));
  expect(saved.sourceRef).toBe(wireInheritancePrefix + ['requirement', requirement.id, 'response', response.id].join(':'));
  expect(saved.label).toBe('inferred');
  expect(saved.statement).toBe('D3 classification inherited from a source record');
  expect(decodeInheritance(saved)).toEqual(input);
  expect(() => decodeInheritance({ ...saved, sourceRef: saved.sourceRef?.replace(':response:', ':unknown_type:') })).toThrow(/^invalid_evidence$/);
});

test('digests actual substantive schema fields while ignoring identity, status, retirement, sharing and lifecycle fields', () => {
  const doc = exampleDoc();
  const original = doc.scope.requirements[0];
  expect(substantiveDigest(doc, requirement)).toBe(digestCanonical({
    statement: original.statement, kind: original.kind, sourceResponseIds: original.sourceResponseIds,
  }));
  const renamed = { ...requirement, id: 'req_0000000000000009' };
  const before = substantiveDigest(doc, requirement);
  doc.scope.requirements[0] = { ...original, id: renamed.id, status: 'retired', retiredReason: 'Synthetic retirement', shareable: true, externalAlias: 'x-1234567890ab' };
  expect(substantiveDigest(doc, renamed)).toBe(before);
  expect(substantiveDigest(doc, requirement)).toBeNull();
  expect(substantiveDigest(doc, { type: 'risk', id: renamed.id })).toBeNull();
  doc.scope.requirements[0].statement = 'Changed substantive statement';
  expect(substantiveDigest(doc, renamed)).not.toBe(before);

  doc.scope.risks.push({ id: 'risk_0000000000000001', status: 'active', statement: 'Accepted risk', severity: 'low' });
  const risk: RecordRef = { type: 'risk', id: doc.scope.risks[0].id };
  const riskDigest = substantiveDigest(doc, risk);
  doc.scope.risks[0].legacy = { alias: 'Raw alias', index: 0, refs: {} };
  expect(substantiveDigest(doc, risk)).toBe(riskDigest);
  doc.scope.risks[0].severity = 'high';
  expect(substantiveDigest(doc, risk)).not.toBe(riskDigest);

  doc.discovery.responses.push({
    id: response.id, status: 'active', questionId: 'q_0000000000000001', respondentRole: 'Reviewer', respondentRef: 'Fixture respondent',
    recordedByRole: 'Operator', recordedAt: timestamp, text: 'Response text', evidenceLabel: 'reported',
  });
  const responseDigest = substantiveDigest(doc, response);
  doc.discovery.responses[0].recordedAt = '2026-12-03T09:30:00.000Z';
  expect(substantiveDigest(doc, response)).toBe(responseDigest);
  doc.discovery.responses[0].respondentRole = 'Different reviewer';
  expect(substantiveDigest(doc, response)).not.toBe(responseDigest);

  const decision: RecordRef = { type: 'decision', id: 'dec_0000000000000001' };
  doc.decisions.push({ id: decision.id, status: 'active', shareable: false, statement: 'Chosen alternative', rationale: 'Synthetic rationale', responsibleRole: 'Owner', decidedAt: timestamp });
  const decisionDigest = substantiveDigest(doc, decision);
  Object.assign(doc.decisions[0], { decidedAt: '2026-12-03T09:30:00.000Z', supersededById: 'dec_0000000000000002', revokedReason: 'Synthetic lifecycle' });
  expect(substantiveDigest(doc, decision)).toBe(decisionDigest);
  doc.decisions[0].rationale = 'Changed rationale';
  expect(substantiveDigest(doc, decision)).not.toBe(decisionDigest);

  const evidence: RecordRef = { type: 'evidence', id: acceptedEvidence };
  doc.evidence.push({ id: evidence.id, status: 'active', label: 'reported', statement: 'A source', observedAt: timestamp });
  const evidenceDigest = substantiveDigest(doc, evidence);
  doc.evidence[0].observedAt = '2026-12-03T09:30:00.000Z';
  expect(substantiveDigest(doc, evidence)).toBe(evidenceDigest);
  doc.evidence[0].sourceRef = 'Another source';
  expect(substantiveDigest(doc, evidence)).not.toBe(evidenceDigest);
});

const missingOld: ConsentIssue = {
  attribution: { type: 'evidence', id: previousEvidence }, consentId: oldConsent, kind: 'missing', severity: 'warning',
};

test('round-trips old missing consent A and accepts one exact consent B for two new attributed records', () => {
  const { doc, nextGrant, old } = attributableDoc();
  const baseline = structuredClone(doc);
  const accepted = structuredClone(doc);
  const targetBefore = accepted.scope.requirements[1];
  targetBefore.statement = 'Edited by the accepting operator';
  const expected = digestCanonical({ statement: targetBefore.statement, kind: targetBefore.kind, sourceResponseIds: targetBefore.sourceResponseIds });
  const first = wireAttribution({ ...attribution(otherRequirement), acceptedDigest: expected });
  const third: RecordRef = { type: 'requirement', id: 'req_0000000000000003' };
  accepted.scope.requirements.push({ ...targetBefore, id: third.id });
  const second = wireAttribution({ ...attribution(third), acceptedDigest: expected }, 'ev_0000000000000003');
  accepted.evidence.push(first, second, wireConsent(nextGrant));
  expect(() => validateConsentDelta(doc, structuredClone(doc), null, baseline)).not.toThrow();
  expect(() => validateConsentDelta(doc, accepted, nextGrant, baseline)).not.toThrow();
  expect(decodeAttribution(first).acceptedDigest).toBe(substantiveDigest(accepted, otherRequirement));
  expect(accepted.evidence.filter(e => e.sourceRef?.startsWith(wireConsentPrefix + newConsent + ':'))).toHaveLength(1);
  expect(inspectConsent(accepted)).toEqual([missingOld]);
  expect(accepted.evidence[0]).toEqual(old);
  expect(doc.evidence).toHaveLength(1);
});

test('writes no consent for a read-only request and refuses an unreferenced consent write', () => {
  const { doc, nextGrant } = attributableDoc();
  expect(() => validateConsentDelta(doc, structuredClone(doc), nextGrant, null)).not.toThrow();
  const after = structuredClone(doc);
  after.evidence.push(wireConsent(nextGrant));
  expect(() => validateConsentDelta(doc, after, nextGrant, null)).toThrow(/^invalid_consent_delta$/);
  expect(() => validateConsentDelta(doc, after, null, null)).toThrow(/^invalid_consent_delta$/);
});

test.each(['missing', 'retired', 'duplicate', 'malformed', 'scope_mismatch'] as const)('refuses %s consent B and preserves both inputs', kind => {
  const { doc, nextGrant } = attributableDoc();
  const after = structuredClone(doc);
  const accepted = wireAttribution(attribution(otherRequirement));
  const valid = wireConsent(nextGrant);
  after.evidence.push(accepted);
  switch (kind) {
    case 'retired': after.evidence.push({ ...valid, status: 'retired' }); break;
    case 'duplicate': after.evidence.push(valid, { ...valid, id: 'ev_000000000000000b' }); break;
    case 'malformed': after.evidence.push({ ...valid, statement: 'Legacy invalid' }); break;
    case 'scope_mismatch': after.evidence.push(wireConsent({ ...nextGrant, scope: { ...nextGrant.scope, engagementId: 'eng_0000000000000003' } })); break;
    case 'missing': break;
  }
  const beforeBytes = JSON.stringify(doc);
  const afterBytes = JSON.stringify(after);
  expect(inspectConsent(after)).toContainEqual({
    attribution: { type: 'evidence', id: acceptedEvidence }, consentId: newConsent, kind, severity: 'warning',
  });
  expect(() => validateConsentDelta(doc, after, nextGrant, doc)).toThrow(/^invalid_consent_delta$/);
  expect(JSON.stringify(doc)).toBe(beforeBytes);
  expect(JSON.stringify(after)).toBe(afterBytes);
});

test('refuses same-ID collision with a well-formed but different consent and accepts the exact active grant', () => {
  const { doc, nextGrant } = attributableDoc();
  const candidate = structuredClone(doc);
  candidate.evidence.push(wireAttribution(attribution(otherRequirement)), wireConsent({ ...nextGrant, authorizer: 'Other owner' }));
  expect(() => validateConsentDelta(doc, candidate, nextGrant, doc)).toThrow(/^invalid_consent_delta$/);
  candidate.evidence[2] = wireConsent(nextGrant);
  expect(() => validateConsentDelta(doc, candidate, nextGrant, doc)).not.toThrow();
});

test('preserves an existing unresolved attribution after a verified older snapshot and refuses to break a resolved reference', () => {
  const { doc, nextGrant } = attributableDoc();
  const baseline = structuredClone(doc);
  baseline.evidence.push(wireConsent(grant(doc, oldConsent), 'ev_000000000000000e'));
  expect(inspectConsent(baseline)).toEqual([]);
  expect(() => validateConsentDelta(doc, structuredClone(doc), nextGrant, baseline)).not.toThrow();
  expect(() => validateConsentDelta(baseline, doc, null, baseline)).toThrow(/^invalid_consent_delta$/);
});

test('does not let a new unresolved pair reuse the ID of a historical missing consent reference', () => {
  const { doc } = attributableDoc();
  const changed = structuredClone(doc);
  changed.evidence[0] = wireAttribution(attribution(otherRequirement, oldConsent), previousEvidence);
  expect(() => validateConsentDelta(doc, changed, null, doc)).toThrow(/^invalid_consent_delta$/);
  const newRow = structuredClone(doc);
  newRow.evidence.push(wireAttribution(attribution(otherRequirement, oldConsent), acceptedEvidence));
  expect(() => validateConsentDelta(doc, newRow, null, doc)).toThrow(/^invalid_consent_delta$/);
  expect(() => validateConsentDelta(doc, structuredClone(doc), null, doc)).not.toThrow();
});

test('retired attribution rows still require active consent and unidentifiable rows block projection', () => {
  const { doc, old } = attributableDoc();
  doc.evidence[0] = { ...old, status: 'retired' };
  doc.evidence.push({ ...old, id: acceptedEvidence, sourceRef: 'blueprint-ai-attribution:v9:unknown' });
  expect(inspectConsent(doc)).toEqual([
    missingOld,
    { attribution: { type: 'evidence', id: acceptedEvidence }, consentId: null, kind: 'unknown_target', severity: 'blocks_projection' },
  ]);
  expect(() => validateConsentDelta(doc, structuredClone(doc), null, null)).not.toThrow();
});

test('retains a null-attribution issue for an unidentifiable consent row', () => {
  const doc = exampleDoc();
  const c = wireConsent(grant(doc));
  doc.evidence.push({ ...c, sourceRef: 'blueprint-ai-consent:v2:unknown' });
  expect(inspectConsent(doc)).toEqual([
    { attribution: null, consentId: null, kind: 'malformed', severity: 'blocks_projection' },
  ]);
});

test('preserves an unidentifiable attribution on ordinary save and refuses a new acceptance beside it', () => {
  const { doc, nextGrant, old } = attributableDoc();
  doc.evidence[0] = { ...old, sourceRef: 'blueprint-ai-attribution:v9:unknown' };
  const beforeBytes = JSON.stringify(doc);
  expect(() => validateConsentDelta(doc, structuredClone(doc), null, null)).not.toThrow();
  const proposed = structuredClone(doc);
  proposed.evidence.push(wireAttribution(attribution(otherRequirement)), wireConsent(nextGrant));
  expect(() => validateConsentDelta(doc, proposed, nextGrant, null)).toThrow(/^invalid_consent_delta$/);
  expect(JSON.stringify(doc)).toBe(beforeBytes);
});

test.each(['affected target', 'prior reference', 'baseline consent collision', 'baseline evidence collision'] as const)(
  'refuses the isolated consent fence for %s and preserves inputs',
  scenario => {
    const { doc, nextGrant } = attributableDoc();
    const baseline = structuredClone(doc);
    let comparison: EngagementDocument | null = null;
    let target = otherRequirement;
    if (scenario === 'affected target') target = requirement;
    if (scenario === 'prior reference') doc.evidence[0] = wireAttribution(attribution(requirement, newConsent), previousEvidence);
    if (scenario === 'baseline consent collision') {
      baseline.evidence.push(wireConsent({ ...nextGrant, basis: 'Another recorded basis' }));
      comparison = baseline;
    }
    if (scenario === 'baseline evidence collision') {
      baseline.evidence.push(wireAttribution(attribution(requirement, oldConsent)));
      comparison = baseline;
    }
    const proposed = structuredClone(doc);
    proposed.evidence.push(wireAttribution(attribution(target)), wireConsent(nextGrant));
    const beforeBytes = JSON.stringify({ doc, proposed, comparison });
    expect(() => validateConsentDelta(doc, proposed, nextGrant, comparison)).toThrow(/^invalid_consent_delta$/);
    expect(JSON.stringify({ doc, proposed, comparison })).toBe(beforeBytes);

    const ordinary = attributableDoc();
    const accepted = structuredClone(ordinary.doc);
    accepted.evidence.push(wireAttribution(attribution(otherRequirement)), wireConsent(ordinary.nextGrant));
    expect(() => validateConsentDelta(ordinary.doc, accepted, ordinary.nextGrant, ordinary.doc)).not.toThrow();
  },
);

test('an unreadable inheritance identity blocks AI acceptance and can survive ordinary save', () => {
  const { doc, nextGrant } = attributableDoc();
  doc.evidence.push({
    id: 'ev_0000000000000009', status: 'active', label: 'inferred', statement: 'Unresolved inheritance',
    sourceRef: 'blueprint-ai-d3-inherited:v9:unknown',
  });
  const candidate = structuredClone(doc);
  candidate.evidence.push(wireAttribution(attribution(otherRequirement)), wireConsent(nextGrant));
  expect(() => validateConsentDelta(doc, candidate, nextGrant, null)).toThrow(/^invalid_consent_delta$/);
  expect(() => validateConsentDelta(doc, structuredClone(doc), null, null)).not.toThrow();
});

test('a new attribution must cite the active grant even when an older consent resolves', () => {
  const { doc, nextGrant } = attributableDoc();
  doc.evidence.push(wireConsent(grant(doc, oldConsent), 'ev_000000000000000e'));
  const proposed = structuredClone(doc);
  proposed.evidence.push(wireAttribution(attribution(otherRequirement, oldConsent)), wireConsent(nextGrant));
  expect(inspectConsent(proposed)).toEqual([]);
  const before = JSON.stringify({ doc, proposed });
  expect(() => validateConsentDelta(doc, proposed, nextGrant, null)).toThrow(/^invalid_consent_delta$/);
  expect(JSON.stringify({ doc, proposed })).toBe(before);
  const control = structuredClone(proposed);
  control.evidence[2] = wireAttribution(attribution(otherRequirement));
  expect(() => validateConsentDelta(doc, control, nextGrant, null)).not.toThrow();
});

test.each([
  { feature: 'mapping', usedD3: false, classes: ['D2'], authorized: ['D1', 'D2'] },
  { feature: 'discovery', usedD3: true, classes: ['D3'], authorized: ['D2', 'D3'] },
  { feature: 'verification', usedD3: false, classes: ['D3'], authorized: ['D2', 'D3'] },
  { feature: 'qa', usedD3: false, classes: ['D3'], authorized: ['D2', 'D3'] },
] as const)('requires the baseline consent class for $feature', ({ feature, usedD3, classes, authorized }) => {
  const before = exampleDoc();
  const next = structuredClone(before);
  const sample = attribution();
  const row = wireAttribution({
    ...sample, feature, usedD3, statement: `blueprint-ai-${feature}:v1:${usedD3}:fixture`,
    generator: { ...sample.generator, match: 'matched' },
  });
  const source = grant(before);
  const restricted: ConsentRecord = { ...source, features: [{ ...source.features[0], feature, dataClasses: classes }] };
  next.evidence.push(row, wireConsent(restricted));
  expect(inspectConsent(next)).toEqual([{
    attribution: { type: 'evidence', id: row.id }, consentId: newConsent, kind: 'scope_mismatch', severity: 'warning',
  }]);
  expect(() => validateConsentDelta(before, next, restricted, null)).toThrow(/^invalid_consent_delta$/);
  const covered: ConsentRecord = { ...source, features: [{ ...restricted.features[0], dataClasses: authorized }] };
  next.evidence[1] = wireConsent(covered);
  expect(inspectConsent(next)).toEqual([]);
  expect(() => validateConsentDelta(before, next, covered, null)).not.toThrow();
});

describe('shared attribution codec', () => {
  const discovery = attribution();
  const responseQuote: AttributionV1 = { ...discovery, label: 'reported', target: response };
  const verification: AttributionV1 = {
    ...discovery, feature: 'verification', usedD3: false, statement: 'blueprint-ai-verification:v1:false:fixture',
    generator: { ...discovery.generator, match: 'matched' },
  };
  test('preserves valid discovery response quotes and verification inference', () => {
    expect(decodeAttribution(wireAttribution(responseQuote))).toEqual(responseQuote);
    expect(decodeAttribution(wireAttribution(verification))).toEqual(verification);
  });
  test.each<[string, AttributionV1]>([
    ['mixed outside discovery', { ...verification, generator: discovery.generator }],
    ['reported discovery requirement', { ...discovery, label: 'reported' }],
    ['reported verification response', { ...verification, label: 'reported', target: response }],
    ['an evidence row as an attribution target', { ...verification, target: { type: 'evidence', id: acceptedEvidence } }],
    ['screener outside discovery', { ...verification, screener: {
      kind: 'openrouter_decisions', canonicalBaseUrl: screener.canonicalBaseUrl, requestedModel: screener.requestedModel, match: 'matched',
    } }],
  ])('rejects %s at both codec boundaries', (_label, invalid) => {
    expect(() => decodeAttribution(wireAttribution(invalid))).toThrow(/^invalid_evidence$/);
    expect(() => encodeAttribution(invalid)).toThrow(/^invalid_evidence$/);
  });
});
