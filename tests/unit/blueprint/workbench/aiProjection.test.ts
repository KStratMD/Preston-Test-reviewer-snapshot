import type { ConsentRecord } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredDigest, createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { MAX_STRING_CHARS } from '../../../../src/blueprint/engagement/bounds';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import type { RecordRef } from '../../../../src/blueprint/engagement/records';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { compareCitation, makeCitation, type CitationRecipe } from '../../../../src/blueprint/workbench/aiCitation';
import { checkCitationRecipes, checkConsistency } from '../../../../src/blueprint/workbench/aiConsistency';
import {
  decodeCitationRecipes, decodeVerificationStatement, encodeAttribution, encodeCitationRecipes, encodeConsent,
  encodeDiscoveryStatement, encodeVerificationStatement, MAX_CITATION_RECIPES, substantiveDigest, type EvidenceRecord,
} from '../../../../src/blueprint/workbench/aiEvidence';
import {
  freezeFindings, projectRecords, type ProjectionRequest, type RecordProjection,
} from '../../../../src/blueprint/workbench/aiProjection';
import * as checks from '../../../../src/blueprint/workbench/aiStatementChecks';
import { syntheticEngagement, T0 } from '../engagement/fixtures';

function ref<T extends RecordRef['type']>(type: T, prefix: string, sequence: number) {
  return { type, id: prefix + '_' + sequence.toString(16).padStart(16, '0') };
}

const risk = ref('risk', 'risk', 1);
const requirement = ref('requirement', 'req', 1);
const other = ref('requirement', 'req', 2);
const response = ref('response', 'resp', 1);
const followUp = ref('follow_up', 'fu', 1);
const privateRisk = 'Synthetic imported risk content';
const quoteA = 'Synthetic source statement A';
const quoteB = 'Synthetic source statement B';
const model = canonicalDestination({
  role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:48881/v1', requestedModel: 'synthetic-model',
});
const d2 = ['D1', 'D2'] as const;
const d3 = ['D1', 'D2', 'D3'] as const;
const qa: ProjectionRequest = { feature: 'qa', dataClasses: d2, optIns: [] };
const commercial = { dataClasses: d3, optIns: ['commercialFields'] } as const;
const quoted = { dataClasses: d3, optIns: ['acceptedQuotes'] } as const;

function setup() {
  let count = 90;
  const deps: AuthoringDeps = {
    newId: prefix => prefix + '_' + (++count).toString(16).padStart(16, '0'),
    now: () => T0,
  };
  const doc = createEngagement(deps, {
    title: 'Synthetic engagement', customerRef: 'Context sentinel', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  doc.scope.requirements.push(
    { id: requirement.id, status: 'active', shareable: false, kind: 'business', statement: 'Confirm record ownership', sourceResponseIds: [] },
    { id: other.id, status: 'active', shareable: false, kind: 'business', statement: 'Verify receipt delivery', sourceResponseIds: [] },
  );
  doc.scope.risks.push({ id: risk.id, status: 'active', severity: 'low', statement: privateRisk,
    legacy: { alias: 'Synthetic import alias', index: 0, refs: {} } });
  doc.discovery.followUps.push({ id: followUp.id, status: 'active', text: 'Follow-up action', ownerRole: 'Analyst', condition: 'Next review', state: 'open' });
  return { doc, deps };
}

function reopen(doc: EngagementDocument): EngagementDocument {
  const result = parseEngagementFile(serializeEngagement(doc, T0));
  if (!result.ok) throw new Error(result.errors.join(', '));
  return result.document;
}

function projectVerification(doc: EngagementDocument, options: Pick<ProjectionRequest, 'dataClasses' | 'optIns'> = { dataClasses: d2, optIns: [] }) {
  return projectRecords(doc, { ...options, feature: 'verification', findings: freezeFindings(doc, {}) });
}

function handle(projection: RecordProjection, target: RecordRef): string {
  const entry = projection.entries.find(({ ref: source }) => source.type === target.type && source.id === target.id);
  if (!entry) throw new Error('Expected a projected record');
  return entry.record.handle;
}

function oneFinding(doc: EngagementDocument, code: string): RecordProjection {
  const snapshot = freezeFindings(doc, {});
  const finding = snapshot.findings.find(item => item.code === code);
  if (!finding) throw new Error('Expected a readiness finding');
  return projectRecords(doc, { ...qa, feature: 'verification', findings: snapshot, selectedFindings: [finding.handle] });
}

function attributable(doc: EngagementDocument, target: RecordRef, id: string, feature: 'discovery' | 'verification' | 'qa',
  statement: string, usedD3 = feature === 'discovery'): EvidenceRecord {
  const acceptedDigest = substantiveDigest(doc, target);
  if (!acceptedDigest) throw new Error('Missing attributed fixture record');
  return {
    id, status: 'active', ...encodeAttribution({
      target, acceptedDigest, feature, statementVersion: 1, statement, label: 'inferred', usedD3,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: model.canonicalBaseUrl, requestedModel: model.requestedModel, match: 'matched' },
      screener: null, requestDigest: 'a'.repeat(64), consentId: 'synthetic-projection-consent',
    }),
  };
}

function addQuote(doc: EngagementDocument): void {
  const question = ref('question', 'q', 1);
  doc.discovery.questions.push({ id: question.id, status: 'active', questionId: 'q-fixture', text: 'Source question?', applicability: 'applicable' });
  doc.discovery.responses.push({
    id: response.id, status: 'active', questionId: question.id, respondentRole: 'Analyst', respondentRef: 'Private respondent reference',
    recordedByRole: 'Reviewer', recordedAt: T0, text: 'Private response context', evidenceLabel: 'reported', sourceRef: 'Private raw reference',
  });
  const source = {
    id: 's01', occurrenceId: 'af460874-262e-4a56-8e22-f7e7611fb2f0', name: 'Private source filename.txt',
    format: 'txt', originalSha256: '1'.repeat(64), extractionSha256: '2'.repeat(64),
  };
  const statement = encodeDiscoveryStatement({
    version: 1, usedD3: true, manifestDigest: 'a'.repeat(64), kind: 'response', proposalId: 'p01',
    reviewerRole: 'Private reviewer label', edited: false, sources: [source],
    citations: [quoteA, quoteB].map((quote, index) => ({
      sourceIndex: 0, quote, ref: {
        sourceId: source.id, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256,
        anchor: { kind: 'text', start: index * 30, end: index * 30 + quote.length },
      },
    })),
  });
  doc.evidence.push(attributable(doc, response, ref('evidence', 'ev', 1).id, 'discovery', statement));
}

afterEach(() => jest.restoreAllMocks());

test('projects only requested finding subjects and keeps durable refs outside the wire data', () => {
  const { doc } = setup();
  const projection = oneFinding(doc, 'risk_without_disposition');
  expect(projection.usedD3).toBe(false);
  expect(projection.wire.records).toEqual([{ handle: 'r01', type: 'risk', visibility: 'withheld', fields: {}, quotes: [] }]);
  expect(projection.wire.findings).toEqual([expect.objectContaining({
    code: 'risk_without_disposition', stage: 'technical_handoff_ready',
    subjects: [{ handle: 'r01', type: 'risk' }],
  })]);
  expect(handle(projection, risk)).toBe('r01');
  const wire = JSON.stringify(projection.wire);
  for (const withheld of [risk.id, privateRisk, 'Synthetic import alias', 'Context sentinel', 'Confirm record ownership']) {
    expect(wire).not.toContain(withheld);
  }
  expect(wire).not.toMatch(/digest|nextAction|message/);
});

test('round-trips v1 import provenance while withholding copied text outside authorized record fields', () => {
  const { doc } = setup();
  doc.technical.v1.metadata = { name: 'Private copied metadata' };
  doc.technical.architecture.summary = 'Private copied architecture';
  doc.technical.v1.goals.push({ id: 'private-copy', statement: 'Private copied goal', successCriteria: [], measurable: false });
  const reloaded = reopen(doc);
  for (const projection of [projectVerification(reloaded), projectRecords(reloaded, qa)]) {
    expect(JSON.stringify(projection.wire)).not.toContain(privateRisk);
    expect(projection.usedD3).toBe(false);
  }
  for (const accepted of [projectVerification(reloaded, commercial), projectRecords(reloaded, { ...qa, ...commercial })]) {
    const wire = JSON.stringify(accepted.wire);
    expect(wire).toContain(privateRisk);
    for (const field of ['Private copied metadata', 'Private copied architecture', 'Private copied goal', 'Synthetic import alias']) {
      expect(wire).not.toContain(field);
    }
    expect(accepted.usedD3).toBe(true);
  }
});

test('keeps deleted records absent and gates ID-shaped prose on the per-request commercial opt-in', () => {
  const { doc } = setup();
  const id = 'req_0123456789012345';
  const embedded = '__req_0123456789012345__';
  const statement = 'Disposition for deleted requirement ' + embedded;
  doc.scope.requirements.push({ ...doc.scope.requirements[0], id, status: 'retired', statement: 'Deleted record sentinel' });
  doc.delivery.changeRequests.push({ id: ref('change_request', 'cr', 1).id, status: 'active', statement, state: 'open' });
  doc.scope.requirements.pop();
  const projected = reopen(doc);
  for (const off of [projectVerification(projected), projectRecords(projected, qa),
    projectVerification(projected, { dataClasses: d3, optIns: [] })]) {
    expect(JSON.stringify(off.wire)).not.toContain(id);
  }
  for (const on of [projectVerification(projected, commercial), projectRecords(projected, { ...qa, ...commercial })]) {
    const wire = JSON.stringify(on.wire);
    expect(wire).toContain(statement);
    expect(wire).not.toContain('Deleted record sentinel');
    expect(on.usedD3).toBe(true);
  }
});

test('refuses all eligible projections for engagements carrying foreign-shaped record IDs', () => {
  const { doc } = setup();
  doc.scope.risks[0].id = 'clientalpha_12345678';
  expect(() => projectRecords(reopen(doc), qa)).toThrow('ai_identifiers_unavailable');
  expect(() => projectVerification(reopen(doc))).toThrow('ai_identifiers_unavailable');
});

function duplicateGoals(id: string): EngagementDocument {
  const padded = JSON.stringify(syntheticEngagement()).replace(/([a-z]+_)([a-f0-9]{8})(?=")/g,
    (_, prefix: string, suffix: string) => prefix + '00000000' + suffix);
  const doc = JSON.parse(padded) as EngagementDocument;
  doc.technical.objects[1].keyFields = ['externalId'];
  const goal = { id, statement: 'Synthetic valid goal', successCriteria: [], measurable: true };
  const distinct = { ...goal, id: 'separate-synthetic-goal' };
  doc.technical.v1.goals = [goal, goal, goal, distinct, distinct].map(value => ({ ...value }));
  return reopen(doc);
}

test('assigns distinct occurrences to identical readiness findings without leaking a withheld identifier in the request', () => {
  const before = duplicateGoals('private-duplicate-alpha');
  const after = duplicateGoals('private-duplicate-beta');
  const snapshot = freezeFindings(before, {});
  const duplicates = snapshot.findings.filter(item => item.code === 'contract_semantic_issue');
  const repeats = duplicates.filter(item => item.message.includes('private-duplicate-alpha'));
  const distinct = duplicates.filter(item => item.message.includes('separate-synthetic-goal'));
  expect(repeats).toHaveLength(2);
  expect(repeats.map(item => item.occurrence)).toEqual([0, 1]);
  expect(repeats[0].digest).toBe(repeats[1].digest);
  expect(distinct).toHaveLength(1);
  expect(distinct[0].digest).not.toBe(repeats[0].digest);
  expect(new Set(duplicates.map(item => item.handle)).size).toBe(3);
  expect(freezeFindings(after, {}).digest).not.toBe(snapshot.digest);
  expect(JSON.stringify(projectVerification(before).wire)).toBe(JSON.stringify(projectVerification(after).wire));
  const on = projectVerification(before, commercial);
  expect(on.usedD3).toBe(true);
  expect(JSON.stringify(on.wire)).toContain('private-duplicate-alpha');
});

test('a baseline-only change creates a fresh readiness snapshot without changing covered content', () => {
  const { doc, deps } = setup();
  const before = freezeFindings(doc, {});
  const result = createBaseline(doc, deps);
  if (!result.ok) throw new Error('Expected to create a baseline');
  expect(coveredDigest(result.document)).toBe(before.coveredDigest);
  expect(freezeFindings(result.document, {}).digest).not.toBe(before.digest);
  const inputs = { contractValidation: { coveredContractDigest: 'd'.repeat(64), ok: true, issues: [], reasons: [] } };
  expect(freezeFindings(doc, inputs).digest).not.toBe(before.digest);
});

test('a record citation survives reordering and unrelated edits and detects a changed or missing cited field', () => {
  const { doc } = setup();
  const projection = projectRecords(doc, qa);
  const recipe = makeCitation(projection, handle(projection, requirement), 'evidence', { fields: ['statement'] });
  expect(recipe).toMatchObject({ version: 1, role: 'evidence', visibility: 'visible', ref: requirement, fields: ['statement'] });
  expect(JSON.stringify(recipe)).not.toContain(handle(projection, requirement));
  expect(compareCitation(reopen(doc), recipe)).toBe('unchanged');
  doc.scope.requirements.reverse();
  doc.context.title = 'Another title';
  doc.scope.requirements[1].coverageJustification = 'An unrelated field';
  expect(compareCitation(reopen(doc), recipe)).toBe('unchanged');
  doc.scope.requirements[1].statement = 'New authorized wording';
  expect(compareCitation(reopen(doc), recipe)).toBe('changed');
  doc.scope.requirements.splice(1, 1);
  expect(compareCitation(reopen(doc), recipe)).toBe('missing');
});

test('a withheld subject can be cited by existence only and never supplies supporting evidence', () => {
  const { doc } = setup();
  const projection = oneFinding(doc, 'risk_without_disposition');
  const id = handle(projection, risk);
  expect(() => makeCitation(projection, id, 'evidence')).toThrow('invalid_citation');
  const subject = makeCitation(projection, id, 'subject');
  expect(subject).toMatchObject({ role: 'subject', ref: risk, visibility: 'withheld', fields: [], projectedDigest: null });
  doc.scope.risks[0].statement = 'Edited withheld content';
  expect(compareCitation(reopen(doc), subject)).toBe('unchanged');
  doc.scope.risks[0].status = 'retired';
  expect(compareCitation(reopen(doc), subject)).toBe('unchanged');
  doc.scope.risks = [];
  expect(compareCitation(reopen(doc), subject)).toBe('missing');
  const otherFinding = oneFinding(setup().doc, 'commercial_inputs_undispositioned');
  expect(otherFinding.wire.records).toEqual([]);
});

test('a saved D2 citation becomes stale when new provenance protects the same text as D3', () => {
  const { doc } = setup();
  delete doc.scope.risks[0].legacy;
  const before = projectRecords(doc, qa);
  const [recipe] = decodeCitationRecipes(encodeCitationRecipes([
    makeCitation(before, handle(before, risk), 'evidence', { fields: ['statement'] }),
  ]));
  expect(compareCitation(reopen(doc), recipe)).toBe('unchanged');
  doc.scope.risks[0].legacy = { alias: 'Recovered provenance for the same text', index: 0, refs: {} };
  const restored = reopen(doc);
  expect(projectRecords(restored, qa).entries.some(entry => entry.ref.id === risk.id)).toBe(false);
  expect(compareCitation(restored, recipe)).toBe('changed');
  const approved = projectRecords(restored, { ...qa, ...commercial });
  const [privateRecipe] = decodeCitationRecipes(encodeCitationRecipes([
    makeCitation(approved, handle(approved, risk), 'evidence', { fields: ['statement'] }),
  ]));
  expect(compareCitation(restored, privateRecipe)).toBe('unchanged');
});

test('opted-in quotes disclose only current quote text and bind the specific attribution and quote index', () => {
  const { doc } = setup();
  addQuote(doc);
  const withCommercial = projectRecords(reopen(doc), { ...qa, ...commercial });
  expect(JSON.stringify(withCommercial.wire)).not.toContain(quoteA);
  const projection = projectRecords(reopen(doc), { ...qa, ...quoted });
  const wire = JSON.stringify(projection.wire);
  expect(wire).toContain(quoteA);
  expect(wire).toContain(quoteB);
  for (const withheld of ['Private source filename', 'Private response context', 'Private raw reference', 'Private reviewer label', response.id]) {
    expect(wire).not.toContain(withheld);
  }
  expect(projection.usedD3).toBe(true);
  const citation = makeCitation(projection, handle(projection, response), 'evidence', { quoteIndex: 1 });
  expect(citation.quote).toEqual({ attributionId: doc.evidence[0].id, quoteIndex: 1 });
  expect(compareCitation(reopen(doc), citation)).toBe('unchanged');
  const superseded = structuredClone(doc);
  superseded.discovery.responses[0].text = 'Response changed since the quotation';
  expect(compareCitation(reopen(superseded), citation)).toBe('changed');
  expect(JSON.stringify(projectRecords(reopen(superseded), { ...qa, ...quoted }).wire)).not.toContain(quoteB);
  doc.evidence[0].status = 'retired';
  expect(compareCitation(reopen(doc), citation)).toBe('missing');
});

test('holds D3 for a follow-up derived from a quoted response even after saving and reopening', () => {
  const { doc } = setup();
  addQuote(doc);
  doc.discovery.followUps[0].text = 'Synthetic action based on private response';
  doc.evidence.push(attributable(doc, followUp, ref('evidence', 'ev', 2).id, 'qa',
    'blueprint-ai-qa:v1:true:synthetic-quote-follow-up', true));
  const restored = reopen(doc);
  expect(JSON.stringify(projectRecords(restored, qa).wire)).not.toContain(doc.discovery.followUps[0].text);
  expect(JSON.stringify(projectRecords(restored, { ...qa, ...commercial }).wire)).toContain(doc.discovery.followUps[0].text);
});

const visibleRecipe: CitationRecipe = {
  version: 1, feature: 'qa', role: 'evidence', visibility: 'visible', ref: requirement,
  projectedDigest: 'a'.repeat(64), fields: ['statement'],
};
const withheldRecipe: CitationRecipe = {
  version: 1, feature: 'qa', role: 'subject', visibility: 'withheld', ref: risk,
  projectedDigest: null, fields: [],
};

test('round-trips closed role and visibility combinations and refuses malformed or incompatible recipes', () => {
  const recipes = [visibleRecipe, { ...visibleRecipe, role: 'subject' } as const, withheldRecipe,
    { ...visibleRecipe, fields: [], quote: { attributionId: ref('evidence', 'ev', 1).id, quoteIndex: 1 } }];
  expect(decodeCitationRecipes(encodeCitationRecipes(recipes))).toEqual(recipes);
  for (const invalid of [
    { ...withheldRecipe, role: 'evidence' }, { ...visibleRecipe, projectedDigest: 'invalid' },
    { ...visibleRecipe, unknown: 'unexpected' }, { ...visibleRecipe, fields: ['statement', 'statement'] },
    { ...visibleRecipe, d3Fields: ['unselectedField'] },
    { ...visibleRecipe, ref: { ...requirement, type: 'unrecognized' } },
  ]) expect(() => encodeCitationRecipes([invalid as CitationRecipe])).toThrow('invalid_evidence');
  expect(() => decodeCitationRecipes('malformed')).toThrow('invalid_evidence');
});

test('verification statement decoding refuses private fields or quotes under a contradictory D3 flag', () => {
  const base = { ...visibleRecipe, feature: 'verification' as const };
  const privateCitations = [
    { ...base, d3Fields: ['statement'] },
    { ...base, fields: [], quote: { attributionId: ref('evidence', 'ev', 1).id, quoteIndex: 0 } },
  ];
  for (const citation of privateCitations) {
    const statement = { version: 1 as const, usedD3: true, requestDigest: 'b'.repeat(64), findingDigest: 'c'.repeat(64),
      occurrence: 0, snapshotDigest: 'd'.repeat(64), reviewerRole: 'Analyst', citations: [citation] };
    expect(decodeVerificationStatement(encodeVerificationStatement(statement))).toEqual(statement);
    const contradicted = { ...statement, usedD3: false };
    const saved = 'blueprint-ai-verification:v1:false:' + encodeURIComponent(JSON.stringify({
      ...contradicted, citations: contradicted.citations,
    }));
    expect(() => decodeVerificationStatement(saved)).toThrow('invalid_evidence');
    expect(() => encodeVerificationStatement(contradicted)).toThrow('invalid_evidence');
  }
});

test('verification citation bounds account for the containing statement, without a second escape layer', () => {
  const statement = { version: 1 as const, usedD3: false, requestDigest: 'b'.repeat(64), findingDigest: 'c'.repeat(64),
    occurrence: 0, snapshotDigest: 'd'.repeat(64), reviewerRole: 'Analyst', citations: [] as CitationRecipe[] };
  const recipe: CitationRecipe = { ...withheldRecipe, feature: 'verification' };
  const size = () => 'blueprint-ai-verification:v1:false:'.length + encodeURIComponent(JSON.stringify(statement)).length;
  while (size() <= MAX_STRING_CHARS) statement.citations.push(recipe);
  statement.citations.pop();
  const rest = MAX_STRING_CHARS - size();
  statement.citations[0] = { ...recipe, ref: { ...recipe.ref, id: 'r'.repeat(rest) + recipe.ref.id } };
  const atLimit = encodeVerificationStatement(statement);
  expect(atLimit).toHaveLength(MAX_STRING_CHARS);
  expect(decodeVerificationStatement(atLimit)).toEqual(statement);
  expect(() => encodeVerificationStatement({ ...statement, reviewerRole: 'Analysts' })).toThrow('invalid_evidence');
});

test('bounds the recipe count before reading any supplied item and checks the encoded statement boundary', () => {
  const shortest: CitationRecipe = { ...withheldRecipe, ref: { type: 'risk', id: 'a_00000000' } };
  const atLimit = Array<CitationRecipe>(MAX_CITATION_RECIPES).fill(shortest);
  expect(decodeCitationRecipes(encodeCitationRecipes(atLimit))).toHaveLength(MAX_CITATION_RECIPES);
  const visited = jest.fn();
  const overLimit = new Proxy([...atLimit, shortest], {
    get(list, key, receiver) {
      if (key === '0') visited();
      return Reflect.get(list, key, receiver);
    },
  });
  expect(() => encodeCitationRecipes(overLimit)).toThrow('invalid_evidence');
  expect(visited).not.toHaveBeenCalled();
  const rest = MAX_STRING_CHARS - encodeCitationRecipes([visibleRecipe]).length;
  const edge = { ...visibleRecipe, ref: { ...requirement, id: 'r'.repeat(rest) + requirement.id } };
  const encoded = encodeCitationRecipes([edge]);
  expect(encoded).toHaveLength(MAX_STRING_CHARS);
  expect(decodeCitationRecipes(encoded)).toEqual([edge]);
  expect(() => encodeCitationRecipes([{ ...edge, ref: { ...edge.ref, id: 'r' + edge.ref.id } }])).toThrow('invalid_evidence');
  expect(() => decodeCitationRecipes(encoded + 'r')).toThrow('invalid_evidence');
});

test('checks multiple persisted recipes through consistency after edits and deletion while refusing a malformed layout', () => {
  const { doc } = setup();
  const verification = projectVerification(doc);
  const riskSubject = makeCitation(verification, handle(verification, risk), 'subject');
  const projected = projectRecords(doc, qa);
  const recipes = [
    makeCitation(projected, handle(projected, requirement), 'evidence', {fields: ['statement']}),
    makeCitation(projected, handle(projected, other), 'evidence'),
    riskSubject,
  ];
  const grant: ConsentRecord = {
    id: 'synthetic-projection-consent', time: T0, authorizer: 'Analyst', basis: 'Synthetic review',
    scope: { app: 'workbench', engagementId: doc.engagementId, sessionId: 'synthetic-session', epoch: 1, replacementGeneration: 0, revision: 1 },
    features: [{ feature: 'verification', roles: ['generator'], dataClasses: d2, optIns: [] }],
    recipients: [{ binding: { role: 'generator', destination: model, generation: 1 },
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' }, nonForwardingConfirmed: true }],
  };
  const good = ref('evidence', 'ev', 2);
  const bad = ref('evidence', 'ev', 3);
  doc.evidence.push({ id: ref('evidence', 'ev', 1).id, status: 'active', ...encodeConsent(grant) });
  doc.evidence.push(attributable(doc, followUp, good.id, 'verification',
    'blueprint-ai-verification:v1:false:' + encodeURIComponent(encodeCitationRecipes(recipes))));
  doc.evidence.push(attributable(doc, followUp, bad.id, 'verification', 'blueprint-ai-verification:v1:false:malformed'));
  jest.spyOn(checks, 'lookupStatementCheck').mockImplementation((feature, version) =>
    feature === 'verification' && version === 1 ? (candidate, row) =>
      checkCitationRecipes(candidate, decodeCitationRecipes(decodeURIComponent(row.statement.slice('blueprint-ai-verification:v1:false:'.length)))) : null);

  const relevant = (candidate: EngagementDocument) => checkConsistency(reopen(candidate))
    .filter(({ kind }) => kind === 'citation_changed' || kind === 'citation_missing');
  expect(relevant(doc)).toEqual([]);
  expect(checkConsistency(reopen(doc))).toContainEqual(expect.objectContaining({ kind: 'unknown_layout', attribution: bad }));
  doc.scope.requirements[0].statement = 'Edited cited record';
  doc.scope.risks[0].statement = 'Edited withheld subject';
  expect(relevant(doc)).toEqual([expect.objectContaining({ kind: 'citation_changed', source: requirement, attribution: good })]);
  doc.scope.requirements.splice(0, 1);
  doc.scope.risks = [];
  expect(relevant(doc)).toEqual([
    expect.objectContaining({ kind: 'citation_missing', source: requirement, attribution: good }),
    expect.objectContaining({ kind: 'citation_missing', source: risk, attribution: good }),
  ]);
});
