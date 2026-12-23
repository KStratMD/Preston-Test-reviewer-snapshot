import './isolatedListenerHome';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FeatureConsent } from '../../../../src/blueprint/ai/authority';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredDigest } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { validateCheckedDelta } from '../../../../src/blueprint/workbench/aiCandidate';
import { checkConsistency } from '../../../../src/blueprint/workbench/aiConsistency';
import { decodeVerificationStatement, encodeAttribution, encodeDiscoveryStatement, substantiveDigest } from '../../../../src/blueprint/workbench/aiEvidence';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { freezeFindings, projectRecords } from '../../../../src/blueprint/workbench/aiProjection';
import { allowsVerificationCitations, reviewVerification } from '../../../../src/blueprint/workbench/aiVerification';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { T0 } from '../engagement/fixtures';

const riskId = 'risk_0000000000000001';
const model = 'synthetic-verification-model';
const readGrant = { feature: 'verification', roles: ['generator'], dataClasses: ['D1', 'D2'], optIns: [] } as const;
const noDraft = { type: 'follow_up', text: '', ownerRole: '', condition: '' } as const;
const completed = { type: 'follow_up', text: 'Record the mitigation after review', ownerRole: 'Analyst', condition: 'Next review' } as const;

function engagement() {
  const doc = createEngagement(defaultAuthoringDeps, {
    title: 'Synthetic assessment', customerRef: 'Synthetic', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  doc.scope.risks.push({
    id: riskId, status: 'active', statement: 'Private imported risk sentinel', severity: 'high',
    legacy: { alias: 'Synthetic import', index: 0, refs: {} },
  });
  doc.scope.requirements.push({
    id: 'req_0000000000000001', status: 'active', kind: 'business',
    statement: 'Validate the receipt lifecycle', shareable: false, sourceResponseIds: [],
  });
  return doc;
}

function reviewFixture(doc = engagement(), grant: FeatureConsent = readGrant) {
  const snapshot = freezeFindings(doc, {});
  const projection = projectRecords(doc, { ...grant, feature: 'verification', findings: snapshot });
  const finding = projection.wire.findings.find(row => row.code === 'risk_without_disposition');
  if (!finding) throw new Error('Missing synthetic risk finding');
  const subject = { ...finding.subjects[0], role: 'subject' as const };
  const requirement = projection.wire.records.find(row => row.type === 'requirement');
  if (!requirement) throw new Error('Missing synthetic supporting requirement');
  const evidence = { type: 'requirement', handle: requirement.handle, role: 'evidence', field: 'statement' } as const;
  const raw = {
    findingId: finding.handle, explanation: finding.explanation, action: 'add_follow_up',
    citations: [subject], draft: noDraft,
  };
  return { doc, snapshot, projection, raw, subject, evidence };
}

test('keeps a withheld subject as a structural reference and refuses an entire item on any invalid claim or citation', () => {
  const { snapshot, projection, raw, subject, evidence } = reviewFixture();
  expect(reviewVerification(snapshot, projection, raw)).toMatchObject({
    allowed: true, draft: noDraft, citations: [{ recipe: { role: 'subject', visibility: 'withheld', ref: { id: riskId } } }],
  });
  const allowedWithVisibleEvidence = { ...raw, citations: [subject, evidence] };
  expect(reviewVerification(snapshot, projection, allowedWithVisibleEvidence)).toMatchObject({ allowed: true });
  for (const bad of [
    { ...raw, explanation: 'I guessed the missing risk.' },
    { ...raw, draft: { ...noDraft, condition: 'Model guess about the risk' } },
    { ...raw, citations: [{ ...subject, role: 'evidence', field: 'statement' }] },
    { ...raw, citations: [] },
    { ...raw, citations: [{ ...evidence, role: 'subject' }] },
    { ...raw, citations: [subject, { ...evidence, field: 'sourceRef' }] },
    { ...raw, citations: [subject, { ...evidence, type: 'risk' }] },
    { ...raw, citations: [subject, { ...evidence, handle: 'r9999' }] },
    { ...allowedWithVisibleEvidence, claim: 'Guessed private content beside visible evidence' },
    { ...allowedWithVisibleEvidence, explanation: 'A guessed explanation with valid evidence.' },
    { ...allowedWithVisibleEvidence, draft: { ...noDraft, additionalClaim: 'Synthetic guess' } },
  ]) expect(reviewVerification(snapshot, projection, bad)).toMatchObject({ allowed: false });
});

test('accepts a follow-up about a finding without record refs', () => {
  const { snapshot, projection } = reviewFixture();
  const finding = projection.wire.findings.find(item => item.code === 'purpose_missing');
  if (!finding) throw new Error('Missing synthetic purpose finding');
  expect(reviewVerification(snapshot, projection, {
    findingId: finding.handle, explanation: 'Ask the operator to record the purpose.', action: 'add_follow_up',
    citations: [], draft: completed,
  })).toMatchObject({ allowed: true, citations: [], draft: completed });
});

test('keeps a retired record named by the kernel as a withheld verification subject', () => {
  const doc = engagement();
  const retired = { type: 'change_request', id: 'cr_0000000000000001' } as const;
  const privateText = 'Synthetic retired request content';
  doc.delivery.changeRequests.push({ id: retired.id, status: 'retired', state: 'open', statement: privateText });
  const snapshot = freezeFindings(doc, {});
  const current = snapshot.findings.find(finding => finding.code === 'change_request_open');
  if (!current) throw new Error('The kernel did not report the retired fixture');
  expect(current.refs).toEqual([retired]);
  const projection = projectRecords(doc, { ...readGrant, findings: snapshot, selectedFindings: [current.handle] });
  const finding = projection.wire.findings[0];
  const guessed = {
    findingId: current.handle, explanation: 'Guess about a retired record', action: 'add_follow_up',
    citations: [], draft: completed,
  };
  expect(reviewVerification(snapshot, projection, guessed)).toMatchObject({ allowed: false });
  expect(projection.wire.records).toEqual([{ handle: 'r01', type: retired.type, visibility: 'withheld', fields: {}, quotes: [] }]);
  expect(JSON.stringify(projection.wire)).not.toContain(privateText);
  expect(projectRecords(doc, { ...readGrant, feature: 'qa' }).wire.records.some(record => record.type === retired.type)).toBe(false);
  expect(reviewVerification(snapshot, projection, { ...guessed, explanation: finding.explanation,
    citations: [{ ...finding.subjects[0], role: 'subject' }], draft: noDraft,
  })).toMatchObject({ allowed: true, citations: [{ recipe: { ref: retired, role: 'subject', visibility: 'withheld' } }] });
});

function addAcceptedQuote(doc: EngagementDocument) {
  const target = { type: 'requirement', id: doc.scope.requirements[0].id } as const;
  const acceptedDigest = substantiveDigest(doc, target);
  if (!acceptedDigest) throw new Error('Synthetic target is missing');
  const requestDigest = 'a'.repeat(64);
  const originalSha256 = '2'.repeat(64);
  const extractionSha256 = '3'.repeat(64);
  const source = { id: 's01', occurrenceId: '6acdcc4a-1fb5-4c2b-a51b-61ea8721b2d3', format: 'txt',
    name: 'synthetic.txt', originalSha256, extractionSha256 };
  const quote = 'Synthetic source text';
  const statement = encodeDiscoveryStatement({
    version: 1, usedD3: true, manifestDigest: requestDigest, kind: 'business_requirement', proposalId: 'p01',
    reviewerRole: 'Synthetic reviewer', edited: false, sources: [source], citations: [{
      sourceIndex: 0, quote, ref: { sourceId: source.id, originalSha256, extractionSha256,
        anchor: { kind: 'text', start: 0, end: quote.length } },
    }],
  });
  doc.evidence.push({ id: 'ev_0000000000000001', status: 'active', ...encodeAttribution({
    feature: 'discovery', statementVersion: 1, usedD3: true, statement, target, acceptedDigest, label: 'inferred',
    generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:43333/v1', requestedModel: model, match: 'matched' },
    screener: null, requestDigest, consentId: 'synthetic-old-consent',
  }) });
}

test.each(['commercialFields', 'acceptedQuotes'] as const)('rechecks a persisted citation against its projection and %s at acceptance', optIn => {
  const doc = engagement();
  addAcceptedQuote(doc);
  const grant: FeatureConsent = { ...readGrant, dataClasses: ['D1', 'D2', 'D3'], optIns: [optIn] };
  const { snapshot, projection, raw, subject, evidence } = reviewFixture(doc, grant);
  const selection = optIn === 'commercialFields' ? evidence
    : { handle: evidence.handle, type: evidence.type, role: 'evidence', quoteIndex: 0 };
  const item = reviewVerification(snapshot, projection, { ...raw, citations: [subject, selection] });
  expect(item.allowed).toBe(true);
  expect(allowsVerificationCitations(projection, item, grant)).toBe(true);
  expect(allowsVerificationCitations(projection, item, { ...grant, optIns: [] })).toBe(false);
  if (optIn === 'commercialFields') {
    const entry = projection.entries.find(record => record.record.handle === evidence.handle);
    expect(entry?.d3Fields).toContain('statement');
    const fixedWording = { ...projection, wire: { ...projection.wire, findings: projection.wire.findings.map(
      ({ message: _message, nextAction: _nextAction, ...finding }) => finding,
    ) } };
    expect(allowsVerificationCitations(fixedWording, item, grant)).toBe(true);
    expect(allowsVerificationCitations(fixedWording, item, { ...grant, optIns: [] })).toBe(false);
  }
  if (!item.allowed) throw new Error('Expected an allowed verification item');
  const tampered = { ...item, citations: item.citations.map(citation => ({
    ...citation, recipe: { ...citation.recipe, projectedDigest: 'f'.repeat(64) },
  })) };
  expect(allowsVerificationCitations(projection, tampered, grant)).toBe(false);
});

test('rechecks an authorized quote in the sent projection even when the item cites only D2 text', () => {
  const doc = engagement();
  delete doc.scope.risks[0].legacy;
  addAcceptedQuote(doc);
  const grant: FeatureConsent = { ...readGrant, dataClasses: ['D1', 'D2', 'D3'], optIns: ['acceptedQuotes'] };
  const { snapshot, projection, raw, subject } = reviewFixture(doc, grant);
  expect(projection.entries.some(entry => entry.quotes.length > 0)).toBe(true);
  const item = reviewVerification(snapshot, projection, { ...raw, citations: [
    { ...subject, role: 'evidence', field: 'statement' },
  ] });
  expect(item).toMatchObject({ allowed: true, citations: [{ recipe: { fields: ['statement'], ref: { type: 'risk' } } }] });
  expect(allowsVerificationCitations(projection, item, grant)).toBe(true);
  expect(allowsVerificationCitations(projection, item, { ...grant, optIns: [] })).toBe(false);
});

test.each([
  ['technical design', (doc: EngagementDocument) => { doc.technical.architecture.summary = 'Changed'; }],
  ['risk', (doc: EngagementDocument) => { doc.scope.risks[0].statement = 'Changed'; }],
  ['existing requirement', (doc: EngagementDocument) => { doc.scope.requirements[0].statement = 'Changed'; }],
  ['context', (doc: EngagementDocument) => { doc.context.purpose = 'Changed'; }],
  ['attachments', (doc: EngagementDocument) => { doc.attachments.push({
    id: 'att_0000000000000001', kind: 'raw_v1_import', importedAt: T0, sha256: 'a'.repeat(64), document: {}, findings: [],
  }); }],
  ['history', (doc: EngagementDocument) => { doc.history.acceptances.push({
    id: 'acc_0000000000000001', baselineId: 'bl_0000000000000001', audience: 'internal_full', audienceDigest: 'a'.repeat(64),
    actorRole: 'Analyst', actorRef: '', sourceRef: '', recordedAt: T0, disposition: 'accepted', conditions: [], imported: false,
  }); }],
  ['links', (doc: EngagementDocument) => { doc.links.push({
    id: 'link_0000000000000001', kind: 'blocks', from: { type: 'risk', id: riskId },
    to: { type: 'requirement', id: doc.scope.requirements[0].id },
  }); }],
] as const)('refuses an action changing protected %s bytes even with an unprojectable contract', (_label, mutate) => {
  const before = engagement();
  before.context.profile = 'integration_design';
  before.technical.v1.metadata = { name: 'Incomplete synthetic contract' };
  const after = structuredClone(before);
  after.discovery.followUps.push({ id: 'fu_0000000000000001', status: 'active', state: 'open',
    text: completed.text, ownerRole: completed.ownerRole, condition: completed.condition });
  expect(() => validateCheckedDelta(before, after, 'verification')).not.toThrow();
  mutate(after);
  expect(() => validateCheckedDelta(before, after, 'verification')).toThrow('invalid_ai_delta');
});

async function origin(server: http.Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function close(server: http.Server) {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test('uses the guarded verification routes with generator-only authority and atomically refuses stale or invalid acceptance', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'workbench-verification-'));
  const token = randomBytes(32).toString('hex');
  const store = new SessionStore();
  const settlements = jest.fn();
  const valid = jest.fn();
  const host = createWorkbenchAiHost({
    store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir, environment: {},
    observeSettlement: settlements, observeValidation: valid,
  });
  const app = createWorkbenchServer({
    ai: { host, launchToken: token }, api: createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => T0,
      runner: { run: async () => { throw new Error('Unexpected worker operation'); }, terminateFor: async () => undefined },
    }),
  });
  let raw: unknown;
  const requests: { path: string; body: string }[] = [];
  const peer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(raw) } }],
      usage: { prompt_tokens: 61, completion_tokens: 23 } }));
  });
  const connected = jest.fn();
  peer.on('connection', connected);
  try {
    const base = await origin(app);
    const provider = await origin(peer);
    async function post(url: string, body: unknown, session?: { id: string; epoch: number }) {
      const response = await fetch(base + url, {
        method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'x-workbench-token': token,
          ...(session ? { 'x-workbench-session': session.id, 'x-workbench-epoch': String(session.epoch) } : {}) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
      });
      return { status: response.status, body: await response.json() };
    }
    async function open(doc: EngagementDocument) {
      const response = await post('/api/workbench/sessions', { fileBase64: Buffer.from(serializeEngagement(doc, T0)).toString('base64') });
      expect(response.status).toBe(200);
      const id = response.body.session.sessionId as string;
      return { id, epoch: response.body.mutationEpoch as number, snapshot: response.body.snapshot,
        ai: '/api/workbench/sessions/' + id + '/ai/' };
    }
    const settings = '/api/workbench/ai/settings';
    const generator = { kind: 'openai_compatible', canonicalBaseUrl: provider + '/v1', requestedModel: model };
    expect((await post(settings, { action: 'apply', enabled: true, preferences: {
      generator, screener: { kind: 'local_decisions', canonicalBaseUrl: provider, requestedModel: 'synthetic-decision' },
      caps: A7_LIMITS.launch,
    } })).status).toBe(200);
    async function generatorBinding() {
      const { kind, canonicalBaseUrl, generation } = (await post(settings, { action: 'read' })).body.settings.generator;
      return { role: 'generator', kind, canonicalBaseUrl, generation };
    }
    expect((await post('/api/workbench/ai/key', {
      action: 'set', binding: await generatorBinding(), key: 'WORKBENCH-VERIFICATION-FIXTURE-KEY',
    })).status).toBe(200);
    const grant = { action: 'grant', authorizer: 'Analyst', basis: 'Synthetic review', features: [readGrant], recipients: [{
      binding: await generatorBinding(), nonForwardingConfirmed: true,
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    }] };
    const session = await open(engagement());
    const live = store.getLive(session.id);
    if (!live) throw new Error('Fixture session missing');
    const setFailedChecks = () => {
      live.technicalChecks = { map_0000000000000001: {
        coveredDesignDigest: 'b'.repeat(64), goldenPassed: 0, goldenTotal: 1, issues: ['Synthetic failure'], ok: false,
      } };
      live.contractValidation = { coveredContractDigest: 'c'.repeat(64), ok: false, issues: ['Stale failure'], reasons: [] };
    };
    setFailedChecks();
    expect((await post(session.ai + 'consent', grant, session)).status).toBe(200);
    const fit = reviewFixture(live.document);
    const commands = { findingIds: [fit.raw.findingId], optIns: [] };
    const preview = async () => {
      const response = await post(session.ai + 'verification/preview', commands, session);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ ok: true, preview: { handle: expect.any(String), sha256: expect.any(String), body: expect.any(String) } });
      expect(JSON.stringify(response.body)).not.toMatch(/screener|Private imported risk sentinel/);
      return response.body.preview as { handle: string; sha256: string; body: string };
    };
    // Select one finding, so its subject is the only record in the outbound projection.
    raw = { ...fit.raw, citations: [{ ...fit.subject, handle: 'r01', role: 'evidence', field: 'statement' }] };
    const first = await preview();
    expect(connected).not.toHaveBeenCalled();
    const dispatch = (p: Awaited<ReturnType<typeof preview>>) =>
      post(session.ai + 'verification/dispatch', { handle: p.handle, digest: p.sha256 }, session);
    expect((await dispatch(first)).body.item).toMatchObject({ allowed: false });
    expect(live.document.evidence).toHaveLength(0);
    raw = { ...fit.raw, citations: [{ ...fit.subject, handle: 'r01' }] };
    const second = await preview();
    const result = await dispatch(second);
    expect(result.body.item).toMatchObject({ allowed: true, draft: noDraft });
    expect(requests.map(request => request.path)).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
    expect(requests[1].body).toBe(second.body);
    expect(valid).toHaveBeenCalledWith(expect.objectContaining({ capability: 'verification', validation: 'valid_feature' }));
    const selection = await post(session.ai + 'verification/selection/preview',
      { reviewId: result.body.reviewId, draft: completed, reviewerRole: 'Analyst' }, session);
    expect(selection.body.draft.text).toContain(fit.raw.explanation);
    const previous = live.document;
    const checks = JSON.stringify([live.technicalChecks, live.contractValidation]);
    const priorChecks = live.technicalChecks;
    live.technicalChecks = { ...priorChecks, map_0000000000000001: {
      ...priorChecks.map_0000000000000001, issues: ['Newly computed failure'],
    } };
    const changedChecks = JSON.stringify(live.technicalChecks);
    const staleChecks = await post(session.ai + 'verification/selection/commit', { handle: selection.body.handle }, session);
    expect(staleChecks.status).toBe(403);
    expect(live.document).toBe(previous);
    expect(JSON.stringify(live.technicalChecks)).toBe(changedChecks);
    live.technicalChecks = priorChecks;
    const selectionBeforeBaseline = await post(session.ai + 'verification/selection/preview',
      { reviewId: result.body.reviewId, draft: completed, reviewerRole: 'Analyst' }, session);
    expect(selectionBeforeBaseline.status).toBe(200);
    expect((await post('/api/workbench/session/baseline', {
      expectedRevision: previous.revision.number, expectedSnapshot: session.snapshot,
    }, session)).status).toBe(200);
    expect(coveredDigest(live.document)).toBe(coveredDigest(previous));
    const afterBaseline = live.document;
    const stale = await post(session.ai + 'verification/selection/commit', { handle: selectionBeforeBaseline.body.handle }, session);
    expect(stale.status).toBe(403);
    expect(live.document).toBe(afterBaseline);
    expect(JSON.stringify([live.technicalChecks, live.contractValidation])).toBe(checks);

    // Run a fresh review against the new baseline.
    const updated = await post(session.ai + 'consent', grant, session);
    expect(updated.status).toBe(200);
    const final = await dispatch(await preview());
    const reviewed = await post(session.ai + 'verification/selection/preview',
      { reviewId: final.body.reviewId, draft: completed, reviewerRole: 'Analyst' }, session);
    const accepted = await post(session.ai + 'verification/selection/commit', { handle: reviewed.body.handle }, session);
    expect(accepted.status).toBe(200);
    expect(live.document.discovery.followUps[0].text).toContain(completed.text);
    expect(JSON.stringify([live.technicalChecks, live.contractValidation])).toBe(checks);
    const reopened = await open(live.document);
    const saved = store.getLive(reopened.id)?.document;
    expect(saved?.evidence).toHaveLength(2);
    if (!saved) throw new Error('Saved fixture missing');
    const savedAttribution = saved.evidence.find(item => item.sourceRef?.startsWith('blueprint-ai-attribution:'));
    if (!savedAttribution) throw new Error('Saved verification attribution missing');
    const originalSnapshot = decodeVerificationStatement(savedAttribution.statement).snapshotDigest;
    expect(freezeFindings(saved, {}).digest).not.toBe(originalSnapshot);
    expect(checkConsistency(saved)).toEqual([]);
    const malformed = structuredClone(saved);
    const row = malformed.evidence.find(item => item.sourceRef?.startsWith('blueprint-ai-attribution:'));
    if (!row) throw new Error('Saved attribution missing');
    row.statement = 'blueprint-ai-verification:v1:false:malformed';
    expect(checkConsistency(malformed)).toContainEqual(expect.objectContaining({ kind: 'unknown_layout' }));
    const log = await post(session.ai + 'activity/download', {}, session);
    expect(Buffer.from(log.body.data, 'base64').toString('utf8')).not.toMatch(/screener|screening|synthetic-decision/);

    const pattern = 'sk-proj-' + 'SyntheticCredentialPattern'.repeat(2);
    const sensitive = engagement();
    delete sensitive.scope.risks[0].legacy;
    sensitive.scope.risks[0].statement = pattern;
    sensitive.scope.requirements[0].statement = pattern;
    const exception = await open(sensitive);
    expect((await post(exception.ai + 'consent', grant, exception)).status).toBe(200);
    const sensitiveFixture = reviewFixture(sensitive);
    const riskCommand = { findingIds: [sensitiveFixture.raw.findingId], optIns: [] };
    const challenged = await post(exception.ai + 'verification/preview', riskCommand, exception);
    expect(challenged.body).toMatchObject({ code: 'confirm_false_positive', confirmationHandle: expect.any(String) });
    expect(challenged.body).not.toHaveProperty('preview');
    const requirementFinding = sensitiveFixture.projection.wire.findings.find(item => item.code === 'requirement_uncovered');
    if (!requirementFinding) throw new Error('Missing synthetic requirement finding');
    const switched = await post(exception.ai + 'verification/preview', {
      ...riskCommand, findingIds: [requirementFinding.handle], confirmationHandle: challenged.body.confirmationHandle,
    }, exception);
    expect(switched.status).toBe(403);
    const repeated = await post(exception.ai + 'verification/preview', riskCommand, exception);
    const confirmed = await post(exception.ai + 'verification/preview',
      { ...riskCommand, confirmationHandle: repeated.body.confirmationHandle }, exception);
    expect(confirmed.body.preview.body).toContain(pattern);
    raw = { ...sensitiveFixture.raw, explanation: pattern, citations: [{ ...sensitiveFixture.subject, handle: 'r01' }] };
    const modelOccurrence = await post(exception.ai + 'verification/dispatch',
      { handle: confirmed.body.preview.handle, digest: confirmed.body.preview.sha256 }, exception);
    expect(modelOccurrence.body.item).toMatchObject({ allowed: false });
    expect(store.getLive(exception.id)?.document.evidence).toHaveLength(0);
    const exceptionActivity = await post(exception.ai + 'activity/download', {}, exception);
    const activityBytes = Buffer.from(exceptionActivity.body.data, 'base64').toString('utf8');
    expect(JSON.parse(activityBytes)).toEqual([expect.objectContaining({ feature: 'verification', exceptionCount: 1 })]);
    expect(activityBytes).not.toContain(pattern);

    const foreign = engagement();
    foreign.scope.risks[0].id = 'clientalpha_12345678';
    const blocked = await open(foreign);
    const connectionCount = connected.mock.calls.length;
    const attemptCount = settlements.mock.calls.length;
    const lookups = jest.spyOn(dns, 'lookup');
    try {
      expect((await post(blocked.ai + 'consent', grant, blocked)).status).toBe(403);
      const denied = await post(blocked.ai + 'verification/preview', commands, blocked);
      expect(denied.status).toBe(403);
      expect(denied.body).not.toHaveProperty('preview');
      expect(lookups).not.toHaveBeenCalled();
      expect(connected).toHaveBeenCalledTimes(connectionCount);
      expect(settlements).toHaveBeenCalledTimes(attemptCount);
    } finally {
      lookups.mockRestore();
    }
  } finally {
    await close(app);
    await close(peer);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('PR 1B verification/findings returns full finding identities with occurrenceIndex and verification/preview disambiguates duplicates and rejects stale snapshots', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-verify-identities-'));
  let capturedBodies: string[] = [];
  const peer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString('utf8');
    capturedBodies.push(bodyText);
    const { model: reqModel } = JSON.parse(bodyText) as { model: string };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: reqModel,
      choices: [{ message: { role: 'assistant', content: JSON.stringify({
        findingId: 'f01', explanation: 'Synthetic', draft: noDraft, citations: [],
      }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
  });
  await new Promise<void>(resolve => peer.listen(0, '127.0.0.1', resolve));
  const peerPort = (peer.address() as AddressInfo).port;
  const store = new SessionStore();
  const host = createWorkbenchAiHost({
    diagnosticsSafe: true, store, launchToken: 'verify-id-token',
    preferencesDirectory: dir, environment: {},
  });
  const api = createWorkbenchApi({
    store, authoring: defaultAuthoringDeps, now: () => T0, aiHost: host,
    runner: { run: async () => undefined, terminateFor: async () => undefined },
  });
  const app = createWorkbenchServer({ api, ai: { host, launchToken: 'verify-id-token' } });
  await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
  const appPort = (app.address() as AddressInfo).port;
  const reqJson = (route: string, body: unknown, session?: { id: string; epoch: number }) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: appPort, path: route, method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${appPort}`,
        'Content-Type': 'application/json',
        'X-Workbench-Token': 'verify-id-token',
        ...(session ? { 'X-Workbench-Session': session.id, 'X-Workbench-Epoch': String(session.epoch) } : {}),
      },
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(Buffer.from(c)));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(payload);
  });

  try {
    const canonicalBaseUrl = `http://127.0.0.1:${peerPort}/v1`;
    expect((await reqJson('/api/workbench/ai/settings', {
      action: 'apply', enabled: true,
      preferences: {
        generator: { kind: 'openai_compatible', canonicalBaseUrl, requestedModel: model },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const { kind, canonicalBaseUrl: resolvedUrl, generation } = (await reqJson('/api/workbench/ai/settings', { action: 'read' })).body.settings.generator;
    const binding = { role: 'generator' as const, kind, canonicalBaseUrl: resolvedUrl, generation };
    expect((await reqJson('/api/workbench/ai/key', {
      action: 'set', binding, key: 'WORKBENCH-VERIFICATION-IDENTITIES-KEY',
    })).status).toBe(200);

    const doc = engagement();
    const created = await reqJson('/api/workbench/sessions', { fileBase64: Buffer.from(serializeEngagement(doc, T0)).toString('base64') });
    expect(created.status).toBe(200);
    const sid = created.body.session.sessionId as string;
    const sessionCtx = { id: sid, epoch: created.body.mutationEpoch as number };

    const { kind: k2, canonicalBaseUrl: u2, generation: g2 } = (await reqJson('/api/workbench/ai/settings', { action: 'read' })).body.settings.generator;
    const grantBinding = { role: 'generator' as const, kind: k2, canonicalBaseUrl: u2, generation: g2 };
    const grant = {
      action: 'grant', authorizer: 'Analyst', basis: 'Synthetic verification',
      features: [readGrant],
      recipients: [{
        binding: grantBinding, nonForwardingConfirmed: true,
        restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
      }],
    };
    expect((await reqJson(`/api/workbench/sessions/${sid}/ai/consent`, grant, sessionCtx)).status).toBe(200);

    const listRes = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
    expect(listRes.status).toBe(200);
    expect(listRes.body.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
    const rows = listRes.body.findings as Array<{
      handle: string; stage: string; explanation: string;
      snapshotDigest: string; findingCode: string; message: string; nextAction: string;
      recordRefs: Array<{ type: string; id: string }>; occurrenceIndex: number;
    }>;
    const liveSession = store.getLive(sid)!;
    const expected = freezeFindings(liveSession.document, {
      technicalChecks: liveSession.technicalChecks,
      contractValidation: liveSession.contractValidation,
    });
    expect(rows).toHaveLength(expected.findings.length);
    for (let i = 0; i < rows.length; i++) {
      expect(rows[i]).toMatchObject({
        handle: expected.findings[i].handle,
        stage: expected.findings[i].stage,
        snapshotDigest: expected.digest,
        findingCode: expected.findings[i].code,
        message: expected.findings[i].message,
        nextAction: expected.findings[i].nextAction,
        recordRefs: expected.findings[i].refs,
        occurrenceIndex: expected.findings[i].occurrence,
      });
    }

    const chosen = rows.find(r => r.findingCode === 'risk_without_disposition')!;
    const { handle: _h, explanation: _e, ...chosenIdentity } = chosen;
    const prevOk = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
      findingIdentities: [chosenIdentity], optIns: [],
    }, sessionCtx);
    expect(prevOk.status).toBe(200);
    expect(prevOk.body.preview.body).toContain(chosen.handle);

    // Duplicate findings sharing identical metadata are disambiguated strictly by occurrenceIndex.
    const readinessMod = await import('../../../../src/blueprint/engagement/readiness');
    const origDerive = readinessMod.deriveReadiness;
    const dupSpy = jest.spyOn(readinessMod, 'deriveReadiness').mockImplementation((docArg, inputsArg) => {
      const real = origDerive(docArg, inputsArg);
      const dupTemplate = {
        code: 'risk_without_disposition',
        message: 'Duplicate risk disposition finding',
        nextAction: 'Record risk disposition',
        records: chosenIdentity.recordRefs,
      };
      return {
        ...real,
        stages: {
          ...real.stages,
          scope_acceptance_recorded: {
            ...real.stages.scope_acceptance_recorded,
            findings: [dupTemplate, { ...dupTemplate }, ...real.stages.scope_acceptance_recorded.findings],
          },
        },
      } as typeof real;
    });
    try {
      const dupListRes = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
      expect(dupListRes.status).toBe(200);
      expect(dupListRes.body.verificationConsented).toBe(true);
      const dupRows = (dupListRes.body.findings as typeof rows).filter(r => r.message === 'Duplicate risk disposition finding');
      expect(dupRows.map(r => r.occurrenceIndex)).toEqual([0, 1]);
      expect(dupRows[0].handle).not.toBe(dupRows[1].handle);

      const { handle: _h1, explanation: _e1, ...dupSecondId } = dupRows[1];
      const dupPreview = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
        findingIdentities: [dupSecondId], optIns: [],
      }, sessionCtx);
      expect(dupPreview.status).toBe(200);
      expect(dupPreview.body.preview.body).toContain(dupRows[1].handle);
      expect(dupPreview.body.preview.body).not.toContain(dupRows[0].handle);

      const dupConflict = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
        findingIdentities: [dupSecondId, dupSecondId], optIns: [],
      }, sessionCtx);
      expect(dupConflict.status).toBe(403);
    } finally {
      dupSpy.mockRestore();
    }

    // Findings > 20,000 chars verify cleanly via messageSha256 / nextActionSha256 digests without hitting MAX_STRING_CHARS.
    const longMsg = 'M'.repeat(25_000);
    const longSpy = jest.spyOn(readinessMod, 'deriveReadiness').mockImplementation((docArg, inputsArg) => {
      const real = origDerive(docArg, inputsArg);
      return {
        ...real,
        stages: {
          ...real.stages,
          scope_acceptance_recorded: {
            ...real.stages.scope_acceptance_recorded,
            findings: [{
              code: 'risk_without_disposition',
              message: longMsg,
              nextAction: 'Record risk disposition',
              records: chosenIdentity.recordRefs,
            }, ...real.stages.scope_acceptance_recorded.findings],
          },
        },
      } as typeof real;
    });
    try {
      const longListRes = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
      expect(longListRes.status).toBe(200);
      const longRow = (longListRes.body.findings as Array<typeof rows[number] & { messageSha256?: string; nextActionSha256?: string }>)
        .find(r => r.message === longMsg)!;
      expect(longRow.messageSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(longRow.nextActionSha256).toMatch(/^[a-f0-9]{64}$/);
      const longPreview = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
        findingIdentities: [{
          snapshotDigest: longRow.snapshotDigest,
          stage: longRow.stage,
          findingCode: longRow.findingCode,
          messageSha256: longRow.messageSha256,
          nextActionSha256: longRow.nextActionSha256,
          recordRefs: longRow.recordRefs,
          occurrenceIndex: longRow.occurrenceIndex,
        }],
        optIns: [],
      }, sessionCtx);
      expect(longPreview.status).toBe(200);
      expect(longPreview.body.preview.body).toContain(longRow.handle);

      // Distinct lone UTF-16 surrogates remain unambiguous via UTF-16LE digest hashing.
      const surSpy = jest.spyOn(readinessMod, 'deriveReadiness').mockImplementation((docArg, inputsArg) => {
        const real = origDerive(docArg, inputsArg);
        return {
          ...real,
          stages: {
            ...real.stages,
            scope_acceptance_recorded: {
              ...real.stages.scope_acceptance_recorded,
              findings: [
                { code: 'risk_without_disposition', message: 'A\uD800B', nextAction: 'Fix', records: chosenIdentity.recordRefs },
                { code: 'risk_without_disposition', message: 'A\uD801B', nextAction: 'Fix', records: chosenIdentity.recordRefs },
              ],
            },
          },
        } as typeof real;
      });
      try {
        const surList = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
        expect(surList.status).toBe(200);
        const surRows = surList.body.findings as Array<typeof rows[number] & { messageSha256: string; nextActionSha256: string }>;
        expect(surRows[0].messageSha256).not.toBe(surRows[1].messageSha256);
        const surPrev = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
          findingIdentities: [{
            snapshotDigest: surRows[1].snapshotDigest,
            stage: surRows[1].stage,
            findingCode: surRows[1].findingCode,
            messageSha256: surRows[1].messageSha256,
            nextActionSha256: surRows[1].nextActionSha256,
            recordRefs: surRows[1].recordRefs,
            occurrenceIndex: surRows[1].occurrenceIndex,
          }],
          optIns: [],
        }, sessionCtx);
        expect(surPrev.status).toBe(200);
        expect(surPrev.body.preview.body).toContain(surRows[1].handle);
      } finally {
        surSpy.mockRestore();
      }
    } finally {
      longSpy.mockRestore();
    }

    // Same-revision technical-evidence change invalidates snapshotDigest and technicalEvidenceDigest and rejects stale identity.
    const beforeMeta = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
    expect(beforeMeta.status).toBe(200);
    expect(beforeMeta.body.sessionSnapshotDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(beforeMeta.body.technicalEvidenceDigest).toMatch(/^[a-f0-9]{64}$/);
    const live = store.getLive(sid)!;
    live.contractValidation = { ok: false, issues: ['Evidence changed'], reasons: [], coveredContractDigest: '0'.repeat(64) };
    const afterMeta = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/findings`, {}, sessionCtx);
    expect(afterMeta.status).toBe(200);
    expect(afterMeta.body.sessionSnapshotDigest).toBe(beforeMeta.body.sessionSnapshotDigest);
    expect(afterMeta.body.technicalEvidenceDigest).not.toBe(beforeMeta.body.technicalEvidenceDigest);
    const staleRes = await reqJson(`/api/workbench/sessions/${sid}/ai/verification/preview`, {
      findingIdentities: [chosenIdentity], optIns: [],
    }, sessionCtx);
    expect(staleRes.status).toBe(403);
    expect(capturedBodies).toHaveLength(0);
  } finally {
    await close(app);
    await close(peer);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
