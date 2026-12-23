import './isolatedListenerHome';
import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActivityLog } from '../../../../src/blueprint/ai/activity';
import { createAuthorityStore, type WorkbenchBinding } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry, submitKey } from '../../../../src/blueprint/ai/credentials';
import * as decisionClients from '../../../../src/blueprint/ai/decisionClients';
import type { DecisionContract } from '../../../../src/blueprint/ai/decisionDistribution';
import * as dispatch from '../../../../src/blueprint/ai/dispatch';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createPreferences } from '../../../../src/blueprint/ai/preferences';
import { createProbeController, getProbeRequest } from '../../../../src/blueprint/ai/probes';
import { createReceiptStore, type RunTurnReceipt } from '../../../../src/blueprint/ai/receipts';
import { createLedger } from '../../../../src/blueprint/ai/spend';
import type { TestTransportHooks } from '../../../../src/blueprint/ai/transport';
import { SCREEN_RUBRIC, type ScreenInput } from '../../../../src/blueprint/discovery/screening';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import decisionFixtures from '../ai/decisionFixtures.testdata.json';
import { discoveryApprovalCopy, type ManifestDisplay } from '../../../../src/blueprint/workbench/aiManifest';
import { screenAttribution } from '../../../../src/blueprint/workbench/aiEvidence';

const screener = canonicalDestination({
  role: 'screener', kind: 'openrouter_decisions', requestedModel: 'typesafe/jev-1.13',
  canonicalBaseUrl: 'https://openrouter.ai',
});

test('keeps zero sends blank, all timeouts unavailable, and mixed screening evidence order independent', () => {
  const prefix = ['openrouter_decisions', 'https://openrouter.ai', 'typesafe/jev-1.13'];
  expect(screenAttribution(0, [], screener)).toEqual(['', '', '', '']);
  expect(screenAttribution(2, [], screener)).toEqual([...prefix, 'unavailable']);
  expect(screenAttribution(2, ['matched'], screener)).toEqual([...prefix, 'matched']);
  expect(screenAttribution(2, ['matched', 'matched'], screener)).toEqual([...prefix, 'matched']);
  expect(screenAttribution(2, ['unavailable', 'unavailable'], screener)).toEqual([...prefix, 'unavailable']);
  expect(screenAttribution(2, ['unrecognized', 'unrecognized'], screener)).toEqual([...prefix, 'unrecognized']);
  const forward = screenAttribution(2, ['matched', 'unrecognized'], screener);
  expect(forward).toEqual([...prefix, 'mixed']);
  expect(JSON.stringify(forward)).toBe(JSON.stringify(screenAttribution(2, ['unrecognized', 'matched'], screener)));
  expect(screenAttribution(0, [], null)).toEqual(['', '', '', '']);
});

test('discloses actual generator and screener inputs, effect, onward transfer and quality limitation', () => {
  const recipients = [
    { role: 'generator', kind: 'openai_compatible', baseUrl: 'http://localhost:8800/v1', model: 'fixture-generator', operator: 'This computer', destinationClass: 'local' },
    { role: 'screener', kind: 'openrouter_decisions', baseUrl: 'https://openrouter.ai', model: 'typesafe/jev-1.13', operator: 'OpenRouter', destinationClass: 'hosted' },
  ];
  const copy = discoveryApprovalCopy({ recipients, separateScreening: true } as ManifestDisplay);
  expect(copy).toContain('This computer');
  expect(copy).toContain('OpenRouter');
  expect(copy).toContain('typesafe/jev-1.13');
  expect(copy).toMatch(/upstream provider/i);
  expect(copy).toMatch(/claim may reflect any selected source/i);
  expect(copy).toMatch(/pair ID.+source ID.+passage ID.+anchor.+context.+gap.+omitted.+rubric/i);
  expect(copy).toMatch(/inclusion or omission/i);
  expect(copy).toMatch(/quality not evaluated/i);
});

test('discloses a configured screener without transfer when the role is unavailable', () => {
  const recipients = [
    { role: 'generator', kind: 'openai_compatible', baseUrl: 'http://localhost:8800/v1', model: 'fixture-generator', operator: 'This computer', destinationClass: 'local' },
  ];
  const copy = discoveryApprovalCopy({ recipients, separateScreening: true } as ManifestDisplay);
  expect(copy).toMatch(/separate screener is unavailable/i);
  expect(copy).toMatch(/screening results will be unavailable/i);
});

const screeningRole = { role: 'screener', destination: screener, generation: 0 } as const;
const generator = canonicalDestination({
  role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:8850/v1',
  requestedModel: 'fixture-generator',
});
const generatorRole = { role: 'generator', destination: generator, generation: 0 } as const;
const probeScope = { app: 'workbench', launchId: 'test-launch' } as const;
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const contract: DecisionContract = {
  kind: 'openrouter_decisions', framing: 'openrouter_decisions', precision: null, modelField: 'required',
  confidenceField: 'optional',
  usage: { input: 'synthetic_input', output: 'synthetic_output' },
};
const screen = (pairId: string): ScreenInput => ({
  pairId, claim: 'Fixture claim',
  excerpt: { sourceId: 'fixture', passageId: 'passage', anchor: { kind: 'text', start: 0, end: 7 }, text: 'fixture' },
  context: [], gaps: [], gapsOmitted: 0, rubric: SCREEN_RUBRIC,
});

test('preserves the named hosted model through saved settings, the approved probe, and screening', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blueprint-screener-preferences-'));
  const authority = createAuthorityStore();
  const registry = createSecretRegistry(() => undefined);
  const receipts = createReceiptStore(Date.now, createLedger(A7_LIMITS.launch), authority);
  const hooks = jest.spyOn(decisionClients, 'decisionContract').mockReturnValue(contract);
  const observed: dispatch.SettledAttempt[] = [];
  const peerRequests: { body: Buffer; path: string | undefined; auth: string | undefined }[] = [];
  const key = 'test-openrouter-bearer-fixture-only';
  const { certificateDer, privateKeyDer } = decisionFixtures.localHostedControlTls;
  const cert = new X509Certificate(Buffer.from(certificateDer, 'base64')).toString();
  const tlsKey = createPrivateKey({ key: Buffer.from(privateKeyDer, 'base64'), format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
  const peer = createServer({ cert, key: tlsKey }, async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    peerRequests.push({ body, path: request.url, auth: request.headers.authorization });
    const approved = JSON.parse(body.toString('utf8'));
    const [pair] = Object.keys(approved.questions);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      model: approved.model,
      answers: { [pair]: { type: 'choice', choice: 'supports_text',
        probabilities: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.05, insufficient_context: 0.15 } } },
      usage: { synthetic_input: 20, synthetic_output: 10 },
    }));
  });
  try {
    const prefs = createPreferences(directory, {}, registry);
    await prefs.savePreferences('workbench', {
      generator: { kind: generator.kind, requestedModel: generator.requestedModel, canonicalBaseUrl: generator.canonicalBaseUrl },
      screener: { kind: screener.kind, requestedModel: screener.requestedModel, canonicalBaseUrl: screener.canonicalBaseUrl },
      caps: A7_LIMITS.launch,
    });
    const reopened = await prefs.loadPreferences('workbench');
    expect(reopened?.screener?.requestedModel).toBe('typesafe/jev-1.13');
    const destination = canonicalDestination({ ...reopened?.screener, role: 'screener' });
    const initial = { ...screeningRole, destination };
    const role = submitKey({ binding: initial, key }, initial, registry);
    if (!role) throw new Error('Expected synthetic hosted bearer key');
    peer.listen(0, '127.0.0.1');
    await once(peer, 'listening');
    const address = peer.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback peer');
    const lookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 as const }]);
    const connectTestPeer: jest.MockedFunction<TestTransportHooks['connect']> = jest.fn(() =>
      connect({ host: '127.0.0.1', port: address.port }));
    const state = dispatch.createDispatchStateForTest({
      receipts, authority, activity: createActivityLog(registry), registry, now: Date.now,
      live: {
        current: binding => binding.role.role === 'screener' && binding.role.generation === role.generation,
        disabled: () => false, deadline: () => Number.MAX_SAFE_INTEGER,
        turn: () => null, rebuild: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.bytes ?? null : null,
      },
      logContext: () => ({ scope: { ...probeScope, kind: 'launch' }, engagementHandle: null }),
      observeSettlement: attempt => { observed.push(attempt); },
    }, { lookup, connect: connectTestPeer, ca: Buffer.from(cert) });
    const probes = createProbeController(state, receipts, { current: () => true, currentAck: authority.currentAck });
    const [probe] = probes.prepareProbes(role, probeScope);
    expect(probe).toMatchObject({ probeKind: 'decision_choice', destination: 'https://openrouter.ai/api/alpha/decisions' });
    expect(JSON.parse(probe.body)).toMatchObject({ model: 'typesafe/jev-1.13' });
    expect(peerRequests).toHaveLength(0);
    expect(await probes.runApprovedProbe(probe.handle, probe.sha256, probeScope)).toMatchObject({ status: 'ok', probeKind: 'decision_choice' });
    expect(peerRequests[0].body).toEqual(Buffer.from(probe.body));

    const scope: WorkbenchBinding = {
      app: 'workbench', sessionId: 'synthetic-hosted-session', engagementId: 'fixture-engagement', epoch: 0,
      replacementGeneration: 0, revision: 1,
    };
    const restrictions = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
    const consent = authority.authorize({
      authorizer: 'Fixture owner', basis: 'Synthetic test',
      features: [{ feature: 'discovery', roles: ['generator', 'screener'], dataClasses: ['D2', 'D3'], optIns: [] }],
      recipients: [{ binding: generatorRole, restrictions, nonForwardingConfirmed: true }, { binding: role, restrictions }],
    }, scope);
    const runId = 'synthetic-hosted-run';
    expect(receipts.admitRun(runId, { requests: 4, bodyBytes: 60_000, estimatedTokens: 60_000 })).toBe(true);
    const adapter = decisionClients.createDecisionAdapter(role.destination, contract, async (body, expected, context) => {
      const binding: RunTurnReceipt = {
        kind: 'run', feature: 'screening', scope, consentId: consent.id, runId, manifestDigest: 'a'.repeat(64),
        role, ordinal: 1, sha256: digest(body), expiresAt: Date.now() + 5000, maxOutputTokens: 0,
      };
      const attempt = dispatch.createDecisionDispatchState(state, contract, expected, body);
      return dispatch.dispatch(receipts.mint(binding, body).handle, attempt, context.signal);
    });
    expect(await adapter.screen(screen('pair-1'), { signal: new AbortController().signal, attempt: 1 }))
      .toMatchObject({ kind: 'ok', value: [{ pairId: 'pair-1', modelId: 'typesafe/jev-1.13' }] });
    expect(peerRequests).toHaveLength(2);
    expect(JSON.parse(peerRequests[1].body.toString('utf8'))).toMatchObject({ model: 'typesafe/jev-1.13' });
    for (const request of peerRequests) expect(request).toMatchObject({ path: '/api/alpha/decisions', auth: 'Bearer ' + key });
    expect(lookup.mock.calls).toEqual([['openrouter.ai'], ['openrouter.ai']]);
    expect(connectTestPeer.mock.calls).toEqual(Array(2).fill([expect.objectContaining({ host: '93.184.216.34', port: 443 })]));
    expect(observed).toMatchObject([
      { capability: 'decision_choice', matchStatus: 'matched', model: 'typesafe/jev-1.13' },
      { capability: 'screening', matchStatus: 'matched', model: 'typesafe/jev-1.13' },
    ]);
    hooks.mockReturnValue(null);
    expect(probes.prepareProbes(role, probeScope)).toHaveLength(0);
    expect(peerRequests).toHaveLength(2);
  } finally {
    hooks.mockRestore();
    receipts.dispose();
    if (peer.listening) {
      peer.closeAllConnections();
      await new Promise<void>(resolve => peer.close(() => resolve()));
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test.each(['generator', 'screener'] as const)('changing the %s invalidates the shared authorization and both roles’ active and pending receipts', changed => {
  const authority = createAuthorityStore();
  const now = () => 100;
  const receipts = createReceiptStore(now, createLedger(A7_LIMITS.launch), authority);
  const scope: WorkbenchBinding = {
    app: 'workbench', sessionId: 'fixture-session', engagementId: 'fixture-engagement', epoch: 0, replacementGeneration: 0, revision: 1,
  };
  const restrictions = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
  const roles = [generatorRole, screeningRole];
  const authorize = (active: typeof roles) => authority.authorize({
    authorizer: 'Fixture owner', basis: 'Synthetic test',
    features: [{ feature: 'discovery', roles: ['generator', 'screener'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: active.map(binding => ({ binding, restrictions, nonForwardingConfirmed: true })),
  }, scope);
  const started = authorize(roles);
  const turn = { system: 'fixture', messages: [{ role: 'user' as const, blocks: [{ id: 'fixture', text: 'fixture', untrusted: true as const }] }],
    maxOutputTokens: 64 };
  const claimBothRoles = (runId: string, consentId: string, active: typeof roles) => {
    expect(receipts.admitRun(runId, { requests: 10, bodyBytes: 100_000, estimatedTokens: 100_000 })).toBe(true);
    return active.map((role, index) => {
      const bytes = role.role === 'generator' ? serializeTurn(role.destination, turn, 'json_schema')
        : decisionClients.serializeDecision(role.destination, screen('pair-1'), contract);
      const base: RunTurnReceipt = {
        kind: 'run', scope, consentId, runId, manifestDigest: 'a'.repeat(64), ordinal: index + 1,
        feature: role.role === 'generator' ? 'discovery' : 'screening', role, sha256: digest(bytes),
        expiresAt: 500, maxOutputTokens: role.role === 'generator' ? turn.maxOutputTokens : 0,
      };
      const state = receipts.createClaimState({
        current: () => true, rebuild: () => bytes, turn: () => turn, deadline: () => 500, disabled: () => false,
      });
      const pending = receipts.mint({ ...base, ordinal: index + 3 }, bytes);
      const claim = receipts.claim(receipts.mint(base, bytes).handle, state);
      return { state, claim, pending };
    });
  };
  try {
    const old = claimBothRoles('initial', started.id, roles);
    for (const item of old) expect(receipts.isCurrent(item.claim, item.state)).toBe(true);
    const changedRole = roles.find(role => role.role === changed)!;
    authority.invalidateRole(changedRole);
    for (const item of old) {
      expect(item.claim.signal.aborted).toBe(true);
      expect(receipts.isCurrent(item.claim, item.state)).toBe(false);
      expect(() => receipts.claim(item.pending.handle, item.state)).toThrow('receipt_refused');
      receipts.settle(item.claim, null, false);
    }
    receipts.releaseRun('initial');
    const reconfigured = roles.map(role => role.role === changed ? { ...role, generation: role.generation + 1 } : role);
    const fresh = authorize(reconfigured);
    for (const item of claimBothRoles('fresh', fresh.id, reconfigured)) {
      expect(receipts.isCurrent(item.claim, item.state)).toBe(true);
      receipts.settle(item.claim, null, false);
    }
  } finally {
    receipts.dispose();
  }
});
