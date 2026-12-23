import './isolatedListenerHome';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import type { SettledAttempt } from '../../../../src/blueprint/ai/dispatch';
import * as receiptFactory from '../../../../src/blueprint/ai/receipts';
import type { RunTurnReceipt } from '../../../../src/blueprint/ai/receipts';
import type { Anchor, SourceRef } from '../../../../src/blueprint/discovery/contracts';
import type { Proposal } from '../../../../src/blueprint/discovery/proposals';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { createWorkbenchAiHost, type ValidatedCapability } from '../../../../src/blueprint/workbench/aiHost';
import { checkConsistency, checkInternalBaseline } from '../../../../src/blueprint/workbench/aiConsistency';
import { decodeAttribution, decodeDiscoveryStatement, substantiveDigest } from '../../../../src/blueprint/workbench/aiEvidence';
import type { ManifestApproval, PreviewHandle, RunSelection } from '../../../../src/blueprint/workbench/aiManifest';
import type { EditedSelection, SelectionPreview } from '../../../../src/blueprint/workbench/aiSelection';
import { lookupStatementCheck } from '../../../../src/blueprint/workbench/aiStatementChecks';
import { readStageState } from '../../../../src/blueprint/workbench/aiUpload';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore, type Session } from '../../../../src/blueprint/workbench/sessions';
import { fixtureZip, parserFixtures, twoPassagePdf } from '../discovery/extraction/generatedParserFixtures';
import { emptyEngagement } from '../engagement/fixtures';

const T0 = '2026-12-03T00:00:00.000Z';
const QUESTION = 'q_0000000000000001';
const A = 'Synthetic PDF';
const B = 'Synthetic secondary evidence';
const token = 'e'.repeat(64);
const reviewerRole = 'Synthetic reviewer';
const replyUsage = { prompt_tokens: 10, completion_tokens: 4 };

beforeEach(() => jest.useRealTimers());

function toolReply(proposals: readonly Proposal[], name = 'propose', args: unknown = { proposals }) {
  return { finish_reason: 'tool_calls', message: { role: 'assistant', content: null as null, tool_calls: [{
    id: 'synthetic-discovery-call', type: 'function', function: { name, arguments: JSON.stringify(args) },
  }] } };
}

async function fixture(options: {
  transient?: boolean; holdFirst?: boolean; caps?: typeof A7_LIMITS.launch;
  transientAttempts?: readonly number[];
  reportedModel?: string;
  separateScreener?: boolean;
  screening?: 'timeout' | 'choice';
  withholdScreenerConsent?: boolean;
  reply?: (ordinal: number) => { finish_reason: string; message: { role: string; content: string | null } };
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'workbench-discovery-writer-'));
  const sent: Buffer[] = [];
  const decisionRequests: Buffer[] = [];
  const bothDecisionsReached = Promise.withResolvers<void>();
  const settled: SettledAttempt[] = [];
  const validated: ValidatedCapability[] = [];
  const minted: RunTurnReceipt[] = [];
  const admitted: string[] = [];
  const released: string[] = [];
  const reached = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let proposals: readonly Proposal[] = [];
  const peer = http.createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const bytes = Buffer.concat(parts);
    if (request.url === '/v1/systemone') {
      if (decisionRequests.push(bytes) === 2) bothDecisionsReached.resolve();
      if (options.screening === 'timeout') return;
      const { model, questions } = JSON.parse(bytes.toString('utf8'));
      const [pair] = Object.keys(questions);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        model, answers: { [pair]: { type: 'choice', choice: 'supports_text',
          probabilities: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.05, insufficient_context: 0.15 } } },
        usage: { input_tokens: 6, output_tokens: 4 },
      }));
      return;
    }
    const requestNumber = sent.push(bytes);
    if (requestNumber === 1) {
      reached.resolve();
      if (options.holdFirst) await proceed.promise;
    }
    if ((options.transient && requestNumber === 1) || options.transientAttempts?.includes(requestNumber)) {
      response.writeHead(503).end();
      return;
    }
    const { model } = JSON.parse(bytes.toString('utf8'));
    let choice = options.reply?.(requestNumber);
    if (options.screening && requestNumber === 1) {
      choice = toolReply([], 'retrieve_pairs', { candidates: [{ candidateId: 'c01', text: 'Synthetic order claim.', sourceRefs: [] }] });
    } else if (options.screening && requestNumber === 2) {
      choice = toolReply([], 'screen_pairs', { pairIds: ['pair-001', 'pair-002'] });
    }
    choice ??= requestNumber === (options.screening ? 3 : options.transient ? 2 : 1)
      ? toolReply(proposals)
      : { finish_reason: 'stop', message: { role: 'assistant', content: '' } };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ model: options.reportedModel ?? model, choices: [choice], usage: replyUsage }));
  });
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  const baseUrl = 'http://127.0.0.1:' + (peer.address() as AddressInfo).port + '/v1';
  let timeOffset = 0;
  const store = new SessionStore(() => Date.now() + timeOffset);
  const document = emptyEngagement('eng_0000000000000001');
  document.discovery.questions.push({ id: QUESTION, status: 'active', questionId: 'synthetic',
    text: 'Which system records this generated order?', applicability: 'applicable' });
  const first = await store.create(document);
  const second = await store.create(emptyEngagement('eng_0000000000000002'));
  if (!first || !second) throw new Error('Expected two live sessions');
  const realReceiptStore = receiptFactory.createReceiptStore;
  const spy = jest.spyOn(receiptFactory, 'createReceiptStore').mockImplementation((...args) => {
    const receipts = realReceiptStore(...args);
    return {
      ...receipts,
      mint(binding, bytes) {
        if (binding.kind === 'run') minted.push(binding);
        return receipts.mint(binding, bytes);
      },
      admitRun(runId, caps) {
        const result = receipts.admitRun(runId, caps);
        if (result) admitted.push(runId);
        return result;
      },
      releaseRun(runId) {
        released.push(runId);
        receipts.releaseRun(runId);
      },
    };
  });
  const host = (() => {
    try {
      return createWorkbenchAiHost({ store, launchToken: token, preferencesDirectory: directory, environment: {},
        diagnosticsSafe: true, observeSettlement: attempt => settled.push(attempt), observeValidation: result => validated.push(result) });
    } finally { spy.mockRestore(); }
  })();
  const api = createWorkbenchApi({
    store, aiHost: host, authoring: defaultAuthoringDeps, now: () => T0,
    runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
  });
  const server = createWorkbenchServer({ api, ai: { host, launchToken: token } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;

  async function call<T>(action: string, body: unknown, session: Session | null = first, upload?: { name: string; bytes: Buffer }) {
    const headers = { 'X-Workbench-Token': token, Origin: origin, 'Sec-Fetch-Site': 'same-origin',
      ...(session ? { 'X-Workbench-Session': session.id, 'X-Workbench-Epoch': String(session.mutationEpoch) } : {}),
      ...(upload ? { 'Content-Type': 'application/octet-stream', 'X-Blueprint-Size': String(upload.bytes.length),
        'X-Blueprint-Filename': encodeURIComponent(upload.name) } : { 'Content-Type': 'application/json' }),
    };
    const base = session ? '/api/workbench/sessions/' + session.id + '/ai/' : '/api/workbench/ai/';
    try {
      const response = await fetch(origin + base + action, { method: 'POST', headers, signal: AbortSignal.timeout(5_000),
        body: upload ? new Uint8Array(upload.bytes) : JSON.stringify(body) });
      return { status: response.status, body: await response.json() as T };
    } catch (cause) {
      throw new Error('Synthetic Workbench request failed at ' + action, { cause });
    }
  }

  const generator = { kind: 'openai_compatible', canonicalBaseUrl: baseUrl, requestedModel: 'synthetic-discovery' };
  const applySettings = (model = generator.requestedModel, includeScreener = false, screenerModel = 'synthetic-screener') =>
    call('settings', { action: 'apply', enabled: true,
      preferences: {
        generator: { ...generator, requestedModel: model }, caps: options.caps ?? A7_LIMITS.launch,
        ...(includeScreener ? { screener: { kind: 'local_decisions', canonicalBaseUrl: baseUrl, requestedModel: screenerModel } } : {}),
      },
    }, null);

  async function grant(session: Session = first!, installKey = false) {
    const binding = async () => {
      const value = await call<{ settings: { generator: { generation: number }; screener: { generation: number; canonicalBaseUrl: string } | null } }>(
        'settings', { action: 'read' }, null);
      const { screener } = value.body.settings;
      return [
        { role: 'generator', kind: generator.kind, canonicalBaseUrl: baseUrl, generation: value.body.settings.generator.generation },
        ...(screener && !options.withholdScreenerConsent ? [{ role: 'screener', kind: 'local_decisions', generation: screener.generation,
          canonicalBaseUrl: screener.canonicalBaseUrl }] : []),
      ];
    };
    if (installKey) {
      expect((await call('key', { action: 'set', binding: (await binding())[0], key: 'BLUEPRINT-DISCOVERY-SYNTHETIC-KEY-ONLY' }, null)).status).toBe(200);
    }
    const roles = await binding();
    expect((await call('consent', {
      action: 'grant', authorizer: 'Synthetic operator', basis: 'Synthetic discovery review',
      features: [{ feature: 'discovery', roles: roles.map(role => role.role), dataClasses: ['D2', 'D3'], optIns: [] }],
      recipients: roles.map(binding => ({ binding, nonForwardingConfirmed: true,
        restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } })),
    }, session)).status).toBe(200);
  }

  async function approve(files: readonly [string, Buffer][], session: Session = first!, confirmPatterns = false) {
    for (const [name, bytes] of files) expect((await call('uploads', undefined, session, { name, bytes })).status).toBe(200);
    const members = [...(readStageState(session)?.uploads.values() ?? [])].flatMap(upload => upload.members.flatMap(member => member.ok ? [member.source] : []));
    const selection: RunSelection = { occurrenceIds: members.map(member => member.occurrenceId), questionIds: [] };
    let preview = (await call<PreviewHandle>('manifest/preview', { selection }, session)).body;
    if (!preview.ok) throw new Error('Expected synthetic manifest preview');
    if (confirmPatterns) {
      expect(preview.confirmations.length).toBeGreaterThan(0);
      preview = (await call<PreviewHandle>('manifest/preview', {
        selection: { ...selection, exceptions: preview.confirmations },
      }, session)).body;
      if (!preview.ok) throw new Error('Expected reviewed synthetic credential pattern');
    }
    const approval = (await call<ManifestApproval>('manifest/approve', { handle: preview.handle, digest: preview.digest }, session)).body;
    if (!approval.ok) throw new Error('Expected synthetic manifest approval');
    return {
      start: { handle: approval.startHandle, digest: approval.digest },
      approval,
      ref(index: number, anchor?: Anchor, xmlDisplayPath?: string): SourceRef {
        const { id: sourceId, originalSha256, extractionSha256, occurrenceId } = approval.display.sources[index];
        const source = members.find(item => item.occurrenceId === occurrenceId);
        const chosen = anchor ?? (xmlDisplayPath
          ? source?.extraction.passages.find(passage => passage.xmlDisplayPath === xmlDisplayPath)?.anchor
          : source?.extraction.passages[0]?.anchor);
        if (!chosen) throw new Error('Expected generated passage');
        return { sourceId, originalSha256, extractionSha256, anchor: chosen };
      },
    };
  }

  async function close() {
    proceed.resolve();
    host.dispose();
    await Promise.all([server, peer].map(listener => {
      listener.closeAllConnections();
      return new Promise<void>(resolve => listener.close(() => resolve()));
    }));
    await rm(directory, { recursive: true, force: true });
  }

  try {
    expect((await applySettings(undefined, options.separateScreener)).status).toBe(200);
    await grant(first, true);
    return { host, store, first, second, sendReached: reached.promise, proceed: proceed.resolve, sent, settled, validated,
      decisionRequests, bothDecisionsReached: bothDecisionsReached.promise, minted, admitted, released, proposals: (value: readonly Proposal[]) => { proposals = value; }, approve, call, applySettings, grant, close,
      advance: (ms: number) => { timeOffset += ms; } };
  } catch (error) {
    await close();
    throw error;
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type RunView = { ok: boolean; status: string; bundle?: { proposals: Proposal[] } };
const pdf = parserFixtures().find(entry => entry[0] === 'pdf')![1];
const asPdf = (text: string) => Buffer.from(pdf.toString('latin1').replace(A, text), 'latin1');

function twoProposals(first: SourceRef, second: SourceRef): Proposal[] {
  return [
    { kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Generated response', sourceRefs: [first] },
    { kind: 'business_requirement', proposalId: 'p02', responseProposalId: 'p01', text: 'Generated requirement', sourceRefs: [second] },
  ];
}

function editsFor(first: readonly SourceRef[], second: readonly SourceRef[] = []): EditedSelection {
  return {
    reviewerRole,
    items: [
      { proposalId: 'p01', questionId: QUESTION, respondentRole: 'Synthetic operator', respondentRef: 'synthetic-person',
        text: 'Reviewed generated response', reported: true, sourceRefs: first },
      { proposalId: 'p02', text: 'Reviewed generated requirement', sourceRefs: second },
    ],
  };
}

async function start(app: Fixture, command: { handle: string; digest: string }, session = app.first) {
  const result = await app.call<{ ok: boolean; runId: string }>('run/start', command, session);
  expect(result).toMatchObject({ status: 200, body: { ok: true, runId: expect.any(String) } });
  return result.body.runId;
}

async function awaitReview(app: Fixture, runId: string, session = app.first) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const view = (await app.call<RunView>('run/review', { runId }, session)).body;
    if (!view.ok || view.status !== 'pending') return view;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Synthetic run remained pending');
}

test.each(['timeout', 'no screen call', 'choice', 'consent withheld'] as const)('saves and reopens the screener record for %s', async mode => {
  const timeoutScreens = mode === 'timeout';
  const callsDecision = timeoutScreens || mode === 'choice';
  const app = await fixture({
    separateScreener: true, screening: mode === 'no screen call' ? undefined : timeoutScreens ? 'timeout' : 'choice',
    withholdScreenerConsent: mode === 'consent withheld',
  });
  const timers = jest.spyOn(globalThis, 'setTimeout');
  try {
    const approved = await app.approve([['one.txt', Buffer.from(A)], ['two.txt', Buffer.from(B)]]);
    app.proposals(twoProposals(approved.ref(0), approved.ref(1)));
    const runId = await start(app, approved.start);
    if (timeoutScreens) {
      await app.bothDecisionsReached;
      const minimum = A7_LIMITS.request.wallTimeMs - 2_000;
      const gatewayTimers = timers.mock.calls.filter(([, delay]) => delay && delay >= minimum && delay <= A7_LIMITS.request.wallTimeMs).slice(-2);
      expect(gatewayTimers).toHaveLength(2);
      for (const [expire] of gatewayTimers) expire();
    }
    await expect(awaitReview(app, runId)).resolves.toMatchObject({ status: 'ready' });
    expect(app.decisionRequests).toHaveLength(callsDecision ? 2 : 0);
    const screenAttempts = app.settled.filter(attempt => attempt.capability === 'screening');
    expect(screenAttempts).toHaveLength(callsDecision ? 2 : 0);
    for (const attempt of screenAttempts) {
      expect(attempt).toMatchObject({ role: 'screener', receivedReply: !timeoutScreens,
        matchStatus: timeoutScreens ? null : 'matched', outcome: timeoutScreens ? 'ambiguous' : 'ok' });
      if (!timeoutScreens) expect(app.validated).toContainEqual({
        capability: 'screening', attemptIds: [attempt.attemptId], validation: 'valid_decision',
      });
    }
    const selection = (await app.call<SelectionPreview>('selection/preview', { runId, edits: editsFor([approved.ref(0)], [approved.ref(1)]) })).body;
    if (!selection.ok) throw new Error('Expected accepted screening selection');
    expect((await app.call('selection/commit', { handle: selection.handle })).status).toBe(200);
    const reopened = parseEngagementFile(serializeEngagement(app.first.document, T0));
    if (!reopened.ok) throw new Error('Expected reopened screening evidence');
    const rows = reopened.document.evidence.filter(row => row.sourceRef?.startsWith('blueprint-ai-attribution:'));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const screen = decodeAttribution(row).screener;
      if (callsDecision) expect(screen).toMatchObject({
        kind: 'local_decisions', requestedModel: 'synthetic-screener', match: timeoutScreens ? 'unavailable' : 'matched',
      });
      else expect(screen).toBeNull();
    }
  } finally {
    timers.mockRestore();
    await app.close();
  }
});

test('one physical retry has independent settlements and a reviewed response and requirement commit exactly once', async () => {
  const app = await fixture({ transient: true });
  try {
    const approved = await app.approve([['first.pdf', pdf], ['second.pdf', asPdf('Fixture proof')]]);
    app.proposals(twoProposals(approved.ref(0), approved.ref(1)));
    expect(app.sent).toHaveLength(0);
    const runId = await start(app, approved.start);
    expect((await app.call('run/start', approved.start)).status).not.toBe(200);
    expect((await app.call('run/review', { runId }, app.second)).status).not.toBe(200);
    expect(await awaitReview(app, runId)).toMatchObject({ ok: true, status: 'ready', bundle: { proposals: expect.any(Array) } });
    expect(app.sent).toHaveLength(3);
    expect(app.sent[0]).toEqual(app.sent[1]);
    expect(app.admitted).toEqual([runId]);
    expect(app.released).toEqual([runId]);
    expect(app.settled.slice(0, 2)).toEqual([
      expect.objectContaining({ attemptId: expect.any(Number), bodyBytes: app.sent[0].length, reservedTokens: expect.any(Number) }),
      expect.objectContaining({ attemptId: expect.any(Number), bodyBytes: app.sent[1].length, reservedTokens: expect.any(Number) }),
    ]);
    expect(app.settled[0].attemptId).not.toEqual(app.settled[1].attemptId);
    expect(app.settled[0].reservedTokens).toBeGreaterThan(0);
    expect(app.minted.map(({ ordinal, sha256, manifestDigest }) => ({ ordinal, sha256, manifestDigest }))).toEqual(
      app.sent.map((bytes, index) => ({ ordinal: index + 1, sha256: createHash('sha256').update(bytes).digest('hex'),
        manifestDigest: approved.start.digest })));

    const before = serializeEngagement(app.first.document, T0);
    const unrelated = serializeEngagement(app.second.document, T0);
    const originalRevision = app.first.document.revision.number;
    const validEdits = editsFor([approved.ref(0)], [approved.ref(1)]);
    const invalid = [
      { ...validEdits, items: [{ ...validEdits.items[0], quote: 'Client supplied quote' }] },
      { ...validEdits, items: [validEdits.items[1]] },
      { ...validEdits, items: [{ ...validEdits.items[0], questionId: 'q_0000000000000009' }] },
    ];
    for (const bad of invalid) {
      expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: bad })).body.ok).toBe(false);
      expect(serializeEngagement(app.first.document, T0)).toBe(before);
    }
    const superseded = (await app.call<SelectionPreview>('selection/preview', { runId, edits: validEdits })).body;
    const preview = (await app.call<SelectionPreview>('selection/preview', { runId, edits: validEdits })).body;
    if (!superseded.ok) throw new Error('Expected first selection to preview');
    if (!preview.ok) throw new Error('Expected reviewed selection');
    expect((await app.call('selection/commit', { handle: superseded.handle })).status).not.toBe(200);
    expect(preview.items.flatMap(item => item.citations.map(citation => citation.quote))).toEqual([A, 'Fixture proof']);
    expect(serializeEngagement(app.first.document, T0)).toBe(before);
    expect((await app.call('selection/commit', { handle: preview.handle })).body).toMatchObject({ ok: true, revision: originalRevision + 1 });
    const accepted = serializeEngagement(app.first.document, T0);
    expect((await app.call('selection/commit', { handle: preview.handle })).status).not.toBe(200);
    expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: validEdits })).body.ok).toBe(false);
    expect(serializeEngagement(app.first.document, T0)).toBe(accepted);
    expect(serializeEngagement(app.second.document, T0)).toBe(unrelated);
    const reopened = JSON.parse(accepted) as Session['document'];
    expect(reopened.scope.requirements).toHaveLength(1);
    expect(reopened.discovery.responses).toHaveLength(1);
    expect(reopened.evidence.filter(row => row.sourceRef?.startsWith('blueprint-ai-consent:'))).toHaveLength(1);
    const rows = reopened.evidence.filter(row => row.sourceRef?.startsWith('blueprint-ai-attribution:'));
    expect(rows).toHaveLength(2);
    expect(reopened.links).toContainEqual(expect.objectContaining({ kind: 'derived_from',
      from: { type: 'requirement', id: reopened.scope.requirements[0].id },
      to: { type: 'response', id: reopened.discovery.responses[0].id },
    }));
    expect(rows.map(row => decodeDiscoveryStatement(row.statement).citations[0].quote)).toEqual([A, 'Fixture proof']);
    for (const row of rows) {
      const attribution = decodeAttribution(row);
      expect(attribution).toMatchObject({ feature: 'discovery', usedD3: true, acceptedDigest: substantiveDigest(reopened, attribution.target) });
      expect(lookupStatementCheck('discovery', 1)?.(reopened, row)).toEqual([]);
      expect(() => lookupStatementCheck('discovery', 1)?.(reopened, { ...row, statement: row.statement + ':invalid' })).toThrow();
    }
    const baseline = createBaseline(reopened, defaultAuthoringDeps);
    if (!baseline.ok) throw new Error('Expected synthetic baseline');
    const outputs = (audience: 'external_review' | 'internal_full') => Object.values(generatePackage(
      baseline.document, baseline.baseline.id, audience, { generatedAt: T0, packageId: 'pkg_00000001' },
    ).artifacts).join('\n');
    expect(outputs('internal_full').includes(encodeURIComponent('Fixture proof'))).toBe(true);
    const outside = outputs('external_review');
    for (const privateValue of [A, 'Fixture proof', 'first.pdf', 'second.pdf', reviewerRole, 'synthetic-person', 'Synthetic operator',
      'Reviewed generated response', 'Reviewed generated requirement', ...approved.approval.display.sources.map(source => source.occurrenceId)]) {
      expect(outside.includes(privateValue) || outside.includes(encodeURIComponent(privateValue))).toBe(false);
    }
  } finally { await app.close(); }
});

test.each(['', '   '])('CSV cell %j cannot support a response or be committed with a forged handle', async cell => {
  const app = await fixture();
  try {
    const approved = await app.approve([['table.csv', Buffer.from('Name,Count\n"' + cell + '",1\n')]]);
    const ref = approved.ref(0, { kind: 'csv', row: 2, firstColumn: 1, lastColumn: 1 });
    app.proposals([{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Generated response', sourceRefs: [ref] }]);
    const before = serializeEngagement(app.first.document, T0);
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: { reviewerRole, items: [editsFor([ref]).items[0]] } })).body.ok).toBe(false);
    expect((await app.call('selection/commit', { handle: crypto.randomUUID() })).status).not.toBe(200);
    expect(serializeEngagement(app.first.document, T0)).toBe(before);
  } finally { await app.close(); }
});

test.each(['cancel', 'revoke', 'role', 'add screener', 'replace unapproved screener', 'remove unapproved screener',
  'epoch', 'cancel after epoch', 'replace', 'release', 'expiry', 'ordinary edit'])(
  '%s while a provider is pending preserves the run and edit fences',
  async action => {
    const withheld = action === 'replace unapproved screener' || action === 'remove unapproved screener';
    const app = await fixture({ holdFirst: true, separateScreener: withheld, withholdScreenerConsent: withheld });
    try {
      const approved = await app.approve([['first.pdf', pdf], ['second.txt', Buffer.from(B)]]);
      app.proposals(twoProposals(approved.ref(0), approved.ref(1)));
      const scheduled = action === 'expiry' ? jest.spyOn(globalThis, 'setTimeout') : undefined;
      let runId: string;
      let fireExpiry: (() => void) | undefined;
      try {
        runId = await start(app, approved.start);
        fireExpiry = scheduled?.mock.calls.find(([, delay]) => delay === A7_LIMITS.discovery.wallTimeMs)?.[0];
      } finally { scheduled?.mockRestore(); }
      await app.sendReached;
      expect(await app.call('run/review', { runId })).toMatchObject({ status: 200, body: { ok: true, status: 'pending' } });
      const original = app.first.document;
      switch (action) {
        case 'cancel':
          expect((await app.call('run/cancel', { runId })).body).toMatchObject({ ok: true, status: 'cancelled' });
          expect((await app.call('run/cancel', { runId })).body).toMatchObject({ ok: true, status: 'cancelled' });
          expect((await app.call('run/cancel', { runId }, app.second)).status).not.toBe(200);
          break;
        case 'revoke':
          expect((await app.call('consent', { action: 'revoke' })).status).toBe(200);
          break;
        case 'role':
          expect((await app.applySettings('changed-synthetic-model')).status).toBe(200);
          break;
        case 'add screener':
          expect((await app.applySettings(undefined, true)).status).toBe(200);
          expect(app.released).toContain(runId);
          expect((await app.call('run/start', approved.start)).status).toBe(403);
          break;
        case 'replace unapproved screener':
        case 'remove unapproved screener':
          expect((await app.applySettings(undefined, action === 'replace unapproved screener', 'replacement-screener')).status).toBe(200);
          expect(app.released).toContain(runId);
          expect((await app.call('run/start', approved.start)).status).toBe(403);
          break;
        case 'epoch':
          app.first.mutationEpoch++;
          break;
        case 'cancel after epoch':
          app.first.mutationEpoch++;
          expect((await app.call('run/cancel', { runId })).body).toMatchObject({ ok: true, status: 'cancelled' });
          break;
        case 'replace':
          app.host.replaceDocument(app.first);
          app.first.document = structuredClone(original);
          break;
        case 'release':
          await app.store.release(app.first.id);
          break;
        case 'expiry':
          app.advance(A7_LIMITS.discovery.wallTimeMs + 1);
          expect(app.store.getLive(app.first.id)).toBe(app.first);
          if (!fireExpiry) throw new Error('Expected the host to schedule run expiry');
          fireExpiry();
          expect(await app.call('run/review', { runId })).toMatchObject({ status: 200, body: { status: 'cancelled' } });
          expect(await app.call('run/cancel', { runId })).toMatchObject({ status: 200, body: { status: 'cancelled' } });
          break;
        case 'ordinary edit': {
          const changed = app.host.editDraft(original, original.revision.number,
            { op: 'set_context', patch: { title: 'Manual synthetic edit' } }, defaultAuthoringDeps);
          if (!changed.ok) throw new Error('Expected ordinary edit while provider is pending');
          app.first.document = changed.document;
          break;
        }
      }
      const before = serializeEngagement(app.first.document, T0);
      app.proceed();
      const review = await awaitReview(app, runId);
      if (action === 'ordinary edit') {
        expect(review).toMatchObject({ ok: true, status: 'ready' });
        expect(app.sent).toHaveLength(2);
      } else {
        expect(review.status).not.toBe('ready');
        expect(app.sent).toHaveLength(1);
      }
      expect(app.admitted).toEqual([runId]);
      expect(app.released).toEqual([runId]);
      expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: editsFor([approved.ref(0)], [approved.ref(1)]) })).body.ok).toBe(false);
      expect(serializeEngagement(app.first.document, T0)).toBe(before);
    } finally { await app.close(); }
  },
);

test('saves host XML paths and distinguishes identical member bytes in two selected archives', async () => {
  const app = await fixture();
  const deep = '<order><shipment><details><schedule>' + B + '</schedule></details></shipment></order>';
  try {
    const approved = await app.approve([
      ['a.zip', fixtureZip({ 'source/note.xml': deep })],
      ['b.zip', fixtureZip({ 'source/note.xml': deep, 'other.txt': 'Archive identity sentinel' })],
    ]);
    const sameMembers = approved.approval.display.sources.flatMap((source, index) => source.memberPath === 'source/note.xml' ? [index] : []);
    const refs = sameMembers.map(index => approved.ref(index, undefined, '/order/shipment/details/schedule'));
    expect(refs[0].originalSha256).toEqual(refs[1].originalSha256);
    app.proposals([{ ...twoProposals(refs[0], refs[1])[0], sourceRefs: refs }]);
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    const preview = (await app.call<SelectionPreview>('selection/preview', { runId, edits: { reviewerRole, items: [editsFor(refs).items[0]] } })).body;
    if (!preview.ok) throw new Error('Expected archived XML preview');
    expect((await app.call('selection/commit', { handle: preview.handle })).status).toBe(200);
    const reopened = JSON.parse(serializeEngagement(app.first.document, T0)) as Session['document'];
    const row = reopened.evidence.find(value => value.sourceRef?.startsWith('blueprint-ai-attribution:'));
    if (!row) throw new Error('Expected saved XML attribution');
    const statement = decodeDiscoveryStatement(row.statement);
    expect(statement.sources).toHaveLength(2);
    expect(new Set(statement.sources.map(source => source.archiveSha256)).size).toBe(2);
    expect(new Set(statement.sources.map(source => source.occurrenceId)).size).toBe(2);
    expect(statement.citations).toEqual(refs.map(ref => expect.objectContaining({
      ref, quote: B, xmlDisplayPath: expect.stringContaining('schedule'),
    })));
  } finally { await app.close(); }
});

test.each([
  ['requests', { ...A7_LIMITS.launch, requests: 1 }, 1],
  ['bytes', { ...A7_LIMITS.launch, bodyBytes: 100 }, 0],
  ['tokens', { ...A7_LIMITS.launch, estimatedTokens: 1 }, 0],
] as const)('an independent %s bottleneck prevents the next physical attempt', async (_name, caps, physical) => {
  const app = await fixture({ caps, transient: true });
  try {
    const approval = await app.approve([['first.pdf', pdf]]);
    const runId = await start(app, approval.start);
    expect(await awaitReview(app, runId)).toMatchObject({ ok: true, status: 'failed' });
    expect(app.sent).toHaveLength(physical);
    expect(app.admitted).toEqual([runId]);
    expect(app.released).toEqual([runId]);
  } finally { await app.close(); }
});

test('a second session cannot spend a launch request reserved by a pending run', async () => {
  const app = await fixture({ caps: { ...A7_LIMITS.launch, requests: 1 }, holdFirst: true });
  try {
    await app.grant(app.second);
    const first = await app.approve([['first.pdf', pdf]]);
    const second = await app.approve([['other.pdf', pdf]], app.second);
    app.proposals(twoProposals(first.ref(0), first.ref(0)));
    const runId = await start(app, first.start);
    await app.sendReached;
    expect((await app.call('run/start', second.start, app.second)).status).not.toBe(200);
    expect(app.sent).toHaveLength(1);
    expect(app.minted).toHaveLength(1);
    expect(app.admitted).toEqual([runId]);
    expect((await app.call('run/cancel', { runId })).status).toBe(200);
    expect(app.released).toEqual([runId]);
  } finally { await app.close(); }
});

test('the approved pattern travels only in its frozen host passage and a model echo aborts the run', async () => {
  const marker = 'sk-proj-' + 'SyntheticXyZ'.repeat(3);
  const app = await fixture({ reply: ordinal => ordinal === 1
    ? toolReply([], 'read_passage', { sourceId: 's01', passageId: 'p1', adjacentContext: 0 })
    : { finish_reason: 'stop', message: { role: 'assistant', content: marker } } });
  try {
    const approved = await app.approve([['note.txt', Buffer.from(marker)]], app.first, true);
    const runId = await start(app, approved.start);
    expect(await awaitReview(app, runId)).toMatchObject({ ok: true, status: 'failed' });
    expect(app.sent).toHaveLength(2);
    expect(app.sent[0].includes(marker)).toBe(false);
    expect(app.sent[1].includes(marker)).toBe(true);
    expect(app.sent.every(bytes => !bytes.includes(approved.start.digest))).toBe(true);
  } finally { await app.close(); }
});

test('same-generator screening has its own billed receipt and publishes the exact supported pair', async () => {
  const provide = (ordinal: number) => {
    if (ordinal === 1) return toolReply([], 'retrieve_pairs', { candidates: [{ candidateId: 'c01', text: A, sourceRefs: [] }] });
    if (ordinal === 2) return toolReply([], 'screen_pairs', { pairIds: ['pair-001'] });
    return { finish_reason: 'stop', message: { role: 'assistant', content: ordinal === 3
      ? JSON.stringify({ pairId: 'pair-001', label: 'supports_text' }) : '' } };
  };
  const app = await fixture({ reply: provide });
  try {
    const approved = await app.approve([['first.pdf', pdf]]);
    const runId = await start(app, approved.start);
    const review = await awaitReview(app, runId);
    expect(review).toMatchObject({ ok: true, status: 'ready',
      bundle: { screens: [{ pairId: 'pair-001', availability: 'available', reason: null }] } });
    // Phase 1 calibration guard strips qualitative verdicts and probability distributions from browser review DTO.
    const rawScreens = (review as unknown as { bundle: { screens: Record<string, unknown>[] } }).bundle.screens;
    expect('label' in rawScreens[0]).toBe(false);
    expect('distribution' in rawScreens[0]).toBe(false);
    expect(app.minted.map(receipt => receipt.feature)).toEqual(['discovery', 'discovery', 'screening', 'discovery']);
    expect(app.minted.every(receipt => receipt.role.role === 'generator' && receipt.runId === runId)).toBe(true);
    expect(app.settled[2]).toMatchObject({ capability: 'screening', usage: { inputTokens: 10, outputTokens: 4 } });
  } finally { await app.close(); }
});

test('an operator-edited contradiction explanation binds both independent response digests', async () => {
  const app = await fixture();
  try {
    const approved = await app.approve([['first.pdf', pdf], ['second.txt', Buffer.from(B)]]);
    const refs = [approved.ref(0), approved.ref(1)];
    app.proposals([
      { kind: 'question', proposalId: 'p01', text: 'Synthetic question', sourceRefs: [] },
      { kind: 'response', proposalId: 'p02', questionProposalId: 'p01', text: 'First synthetic answer', sourceRefs: [refs[0]] },
      { kind: 'response', proposalId: 'p03', questionProposalId: 'p01', text: 'Second synthetic answer', sourceRefs: [refs[1]] },
      { kind: 'open_contradiction', proposalId: 'p04', questionProposalId: 'p01', responseProposalIds: ['p02', 'p03'],
        text: 'Generated explanation', sourceRefs: [] },
    ]);
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    const reviewed = (await app.call<SelectionPreview>('selection/preview', { runId, edits: {
      reviewerRole, items: [{ proposalId: 'p01', sourceRefs: [] }, { proposalId: 'p02', respondentRole: 'First', respondentRef: 'One', sourceRefs: [refs[0]] },
        { proposalId: 'p03', respondentRole: 'Second', respondentRef: 'Two', sourceRefs: [refs[1]] },
        { proposalId: 'p04', text: 'Operator explains the generated discrepancy', sourceRefs: [] }],
    } })).body;
    if (!reviewed.ok) throw new Error('Expected contradictory proposal preview');
    expect(reviewed.items[3]).toMatchObject({ originalText: 'Generated explanation', edited: true,
      text: 'Operator explains the generated discrepancy' });
    expect(reviewed.items.slice(1, 3).map(item => item.edited)).toEqual([false, false]);
    expect((await app.call('selection/commit', { handle: reviewed.handle })).status).toBe(200);
    const original = app.first.document;
    const attribution = original.evidence.find(row => row.sourceRef?.startsWith('blueprint-ai-attribution:v1:discovery:contradiction:'));
    if (!attribution) throw new Error('Expected a recorded contradiction');
    const ids = original.discovery.contradictions[0].responseIds;
    const note = decodeDiscoveryStatement(attribution.statement).contradiction;
    expect(note?.explanation).toBe('Operator explains the generated discrepancy');
    expect(note?.responses.map(({ id, digest }) => [id, digest])).toEqual(ids.map(id =>
      [id, substantiveDigest(original, { type: 'response', id })]));
    expect(checkConsistency(original)).toEqual([]);
    const second = { type: 'response' as const, id: ids[1] };
    const changed = app.host.editDraft(original, original.revision.number, { op: 'update_record', ...second,
      patch: { text: 'Changed second synthetic answer' } }, defaultAuthoringDeps);
    if (changed.ok === false) throw new Error('Expected response edit: ' + changed.code);
    expect(checkConsistency(changed.document)).toContainEqual(expect.objectContaining({ kind: 'contradiction_changed', source: second }));
    const baseline = createBaseline(changed.document, defaultAuthoringDeps);
    if (!baseline.ok) throw new Error('Expected changed baseline');
    expect(checkInternalBaseline(baseline.baseline)).toContainEqual(expect.objectContaining({ kind: 'contradiction_changed', source: second }));
    const removed = structuredClone(original);
    removed.discovery.responses = removed.discovery.responses.filter(response => response.id !== ids[0]);
    expect(lookupStatementCheck('discovery', 1)?.(removed, attribution))
      .toEqual([{ kind: 'contradiction_changed', source: { type: 'response', id: ids[0] } }]);
  } finally { await app.close(); }
});

test.each(['ordinary edit', 'technical checks', 'contract validation'])('a previously previewed selection refuses commit after %s', async change => {
  const app = await fixture();
  try {
    const approved = await app.approve([['first.pdf', pdf], ['second.txt', Buffer.from(B)]]);
    app.proposals(twoProposals(approved.ref(0), approved.ref(1)));
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    const validEdits = editsFor([approved.ref(0)], [approved.ref(1)]);
    const preview = (await app.call<SelectionPreview>('selection/preview', { runId, edits: validEdits })).body;
    if (!preview.ok) throw new Error('Expected a current selection preview');
    if (change === 'ordinary edit') {
      const original = app.first.document;
      const changed = app.host.editDraft(original, original.revision.number, {
        op: 'set_context', patch: { title: 'Edited after selection preview' },
      }, defaultAuthoringDeps);
      if (changed.ok === false) throw new Error('Expected ordinary edit after selection preview');
      app.first.document = changed.document;
    } else if (change === 'technical checks') {
      app.first.technicalChecks = { synthetic: { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: 'synthetic' } };
    } else {
      app.first.contractValidation = { ok: true, coveredContractDigest: 'synthetic', issues: [], reasons: [] };
    }
    const before = serializeEngagement(app.first.document, T0);
    const revision = app.first.document.revision.number;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await app.call('selection/commit', { handle: preview.handle })).status).not.toBe(200);
      expect(serializeEngagement(app.first.document, T0)).toBe(before);
      expect(app.first.document.revision.number).toBe(revision);
    }
    expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: validEdits })).body.ok).toBe(false);
  } finally { await app.close(); }
});

test('an approval is unusable after changing the generator and after restoring and reauthorizing it', async () => {
  const app = await fixture();
  try {
    const approval = await app.approve([['first.pdf', pdf]]);
    expect((await app.applySettings('changed-synthetic-model')).status).toBe(200);
    expect((await app.call('run/start', approval.start)).status).not.toBe(200);
    expect((await app.applySettings()).status).toBe(200);
    await app.grant(app.first, true);
    expect((await app.call('run/start', approval.start)).status).not.toBe(200);
    expect(app.sent).toHaveLength(0);
    expect(app.admitted).toHaveLength(0);
  } finally { await app.close(); }
});

test('an expired pending run cannot block a fresh run under the current session grant', async () => {
  const app = await fixture({ holdFirst: true });
  try {
    const approval = await app.approve([['old.pdf', pdf]]);
    const oldRun = await start(app, approval.start);
    await app.sendReached;
    app.advance(A7_LIMITS.discovery.wallTimeMs + 1);
    expect(app.store.getLive(app.first.id)).toBe(app.first);
    const fresh = await app.approve([['new.pdf', pdf]]);
    const currentRun = await start(app, fresh.start);
    app.proceed();
    expect(await awaitReview(app, currentRun)).toMatchObject({ ok: true, status: 'ready' });
    expect((await app.call('run/review', { runId: oldRun })).status).not.toBe(200);
    expect(app.admitted).toEqual([oldRun, currentRun]);
    expect(app.released).toEqual([oldRun, currentRun]);
    expect(app.sent).toHaveLength(2);
  } finally { await app.close(); }
});

test('cancels exactly the approved start on either side of the start acknowledgement', async () => {
  const app = await fixture({ holdFirst: true });
  const cancelled = { status: 200, body: { ok: true, status: 'cancelled' } };
  try {
    const first = await app.approve([['before.pdf', pdf]]);
    await app.grant(app.second);
    expect(await app.call('run/cancel', { startHandle: first.start.handle }, app.second)).toMatchObject(cancelled);
    expect(await app.call('run/cancel', { startHandle: first.start.handle })).toMatchObject(cancelled);
    expect((await app.call('run/start', first.start)).status).not.toBe(200);
    expect(app.sent).toHaveLength(0);

    const second = await app.approve([['after.pdf', pdf]]);
    const runId = await start(app, second.start);
    await app.sendReached;
    expect(await app.call('run/cancel', { startHandle: second.start.handle }, app.second)).toMatchObject(cancelled);
    expect(await app.call('run/cancel', { startHandle: crypto.randomUUID() })).toMatchObject(cancelled);
    expect(await app.call('run/review', { runId })).toMatchObject({ status: 200, body: { status: 'pending' } });
    expect(await app.call('run/cancel', { startHandle: second.start.handle })).toMatchObject(cancelled);
    expect(await app.call('run/cancel', { startHandle: second.start.handle })).toMatchObject(cancelled);
    expect(await app.call('run/review', { runId })).toMatchObject(cancelled);
    app.proceed();
    expect(app.sent).toHaveLength(1);
    expect(app.released).toEqual([runId]);
  } finally { await app.close(); }
});

test('a current run fails without a retained bundle when the answer names another model', async () => {
  const app = await fixture({ reportedModel: 'different-generated-model' });
  try {
    const approval = await app.approve([['source.pdf', pdf]]);
    const runId = await start(app, approval.start);
    expect(await awaitReview(app, runId)).toEqual({ ok: true, status: 'failed' });
    expect(app.sent).toHaveLength(1);
    expect(app.released).toEqual([runId]);
  } finally { await app.close(); }
});

test('cancelling a sent call keeps it charged against a different session retry', async () => {
  const app = await fixture({ caps: { ...A7_LIMITS.launch, requests: 2 }, holdFirst: true, transientAttempts: [2] });
  try {
    await app.grant(app.second);
    const first = await app.approve([['first.pdf', pdf]]);
    const firstRun = await start(app, first.start);
    await app.sendReached;
    expect((await app.call('run/cancel', { runId: firstRun })).status).toBe(200);
    const second = await app.approve([['second.pdf', pdf]], app.second);
    expect(second.approval.display.caps.requests).toBe(1);
    const secondRun = await start(app, second.start, app.second);
    expect(await awaitReview(app, secondRun, app.second)).toMatchObject({ ok: true, status: 'failed' });
    expect(app.sent).toHaveLength(2);
    expect(app.minted.map(receipt => [receipt.runId, receipt.ordinal])).toEqual([[firstRun, 1], [secondRun, 1]]);
    expect(app.released).toEqual([firstRun, secondRun]);
  } finally { await app.close(); }
});

test('two independently resolved passages from one PDF share one saved source entry', async () => {
  const app = await fixture();
  try {
    const approved = await app.approve([['two.pdf', twoPassagePdf()]]);
    const refs = [1, 2].map(run => approved.ref(0, { kind: 'pdf', page: 1, firstRun: run, lastRun: run }));
    app.proposals([{ kind: 'response', proposalId: 'p01', text: 'Generated PDF comparison', questionProposalId: null, sourceRefs: refs }]);
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    const preview = (await app.call<SelectionPreview>('selection/preview',
      { runId, edits: { reviewerRole, items: [editsFor(refs).items[0]] } })).body;
    if (!preview.ok) throw new Error('Expected two PDF anchors to resolve');
    expect((await app.call('selection/commit', { handle: preview.handle })).status).toBe(200);
    const reopened = JSON.parse(serializeEngagement(app.first.document, T0)) as Session['document'];
    const row = reopened.evidence.find(value => value.sourceRef?.startsWith('blueprint-ai-attribution:'));
    if (!row) throw new Error('Expected reopened PDF attribution');
    const statement = decodeDiscoveryStatement(row.statement);
    expect(statement.sources).toHaveLength(1);
    expect(statement.citations.map(({ sourceIndex, quote, ref }) => [sourceIndex, quote, ref]))
      .toEqual([[0, A, refs[0]], [0, 'Second synthetic PDF passage', refs[1]]]);
  } finally { await app.close(); }
});

test.each(parserFixtures().map(row => [...row] as [string, Buffer, string]))('a %s reference survives a reviewed save', async (format, bytes, quote) => {
  const app = await fixture();
  try {
    const approved = await app.approve([['source.' + format, bytes]]);
    const csv: Anchor | undefined = format === 'csv' ? { kind: 'csv', row: 2, firstColumn: 1, lastColumn: 1 } : undefined;
    const ref = approved.ref(0, csv);
    app.proposals([{ kind: 'response', proposalId: 'p01', text: 'Generated comparison', questionProposalId: null, sourceRefs: [ref] }]);
    const runId = await start(app, approved.start);
    await awaitReview(app, runId);
    const preview = (await app.call<SelectionPreview>('selection/preview',
      { runId, edits: { reviewerRole, items: [editsFor([ref]).items[0]] } })).body;
    if (!preview.ok) throw new Error('Expected reviewed ' + format + ' source');
    expect((await app.call('selection/commit', { handle: preview.handle })).status).toBe(200);
    const reopened = JSON.parse(serializeEngagement(app.first.document, T0)) as Session['document'];
    const row = reopened.evidence.find(value => value.sourceRef?.startsWith('blueprint-ai-attribution:'));
    if (!row) throw new Error('Expected reopened ' + format + ' attribution');
    expect(decodeDiscoveryStatement(row.statement).citations[0]).toMatchObject({ quote, ref });
  } finally { await app.close(); }
});
