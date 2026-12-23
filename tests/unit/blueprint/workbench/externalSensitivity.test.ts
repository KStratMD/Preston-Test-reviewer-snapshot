import './isolatedListenerHome';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAuthorityStore, type ConsentInput, type WorkbenchBinding,
} from '../../../../src/blueprint/ai/authority';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { isListener } from '../../../../src/blueprint/ai/listeners';
import { createReceiptStore, type SingleCallReceipt } from '../../../../src/blueprint/ai/receipts';
import { createLedger } from '../../../../src/blueprint/ai/spend';
import { applyEdit, createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { freezeHistory } from '../../../../src/blueprint/engagement/immutable';
import { withRotatedExternalAlias } from '../../../../src/blueprint/workbench/api';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { generatePackage, PACKAGE_ARTIFACTS } from '../../../../src/blueprint/engagement/packages/generate';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { encodeInheritance } from '../../../../src/blueprint/workbench/aiEvidence';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import {
  blockedExternalBaselinesForDocument,
  evaluateSeededCanaryBenchmark,
  externalSensitivityTurn,
  isLocalReleaseTriageEnabled,
  LOCAL_ATTESTATION_NOTICE,
  PILOT_CANARY_RECALL_THRESHOLD,
  projectExternalSensitivity,
  QUIET_TRIAGE_MESSAGE,
  resolveKeepPrivateTarget,
  reviewExternalSensitivity,
} from '../../../../src/blueprint/workbench/externalSensitivity';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';

function portOf(server: http.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return portOf(server);
}

async function close(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function call(
  port: number,
  route: string,
  method = 'GET',
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: route,
      method,
      agent: false,
      headers: {
        ...(method === 'POST' ? {
          Origin: 'http://127.0.0.1:' + port,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload)),
        } : {}),
        ...(token ? { 'X-Workbench-Token': token } : {}),
        ...headers,
      },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.setTimeout(5_000, () => req.destroy(new Error('Workbench request timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

function mustEdit(doc: EngagementDocument, edit: unknown): EngagementDocument {
  const res = applyEdit(doc, doc.revision.number, edit, defaultAuthoringDeps, { mode: 'normal' });
  if (res.ok === false) throw new Error(`edit failed: ${res.code} ${res.message}`);
  return res.document;
}

function buildRichEngagementWithCanaries(): {
  doc: EngagementDocument;
  baselineId: string;
  canaryRequirementId: string;
  canaryRequirementAlias: string;
  cleanRequirementId: string;
  cleanRequirementAlias: string;
  privateCanaries: readonly string[];
} {
  let doc = createEngagement(defaultAuthoringDeps, {
    title: 'PRIVATE_CONTEXT_TITLE_CANARY',
    customerRef: 'PRIVATE_CUSTOMER_REF_CANARY',
    profile: 'business_only',
    responsibleStaffRole: 'PRIVATE_STAFF_ROLE_CANARY',
  });
  doc = mustEdit(doc, {
    op: 'set_context',
    patch: {
      purpose: 'PRIVATE_PURPOSE_CANARY',
      deliveryProcess: 'PRIVATE_DELIVERY_PROCESS_CANARY',
      currentProcess: 'PRIVATE_CURRENT_PROCESS_CANARY',
    },
  });
  doc = mustEdit(doc, { op: 'set_interview_notes', text: 'PRIVATE_INTERVIEW_NOTES_CANARY' });
  doc = mustEdit(doc, { op: 'set_technical_fields', patch: { operatingNotes: 'PRIVATE_OPERATING_NOTES_CANARY' } });

  // Shareable requirement containing a subtle external sensitivity canary
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'requirement',
    record: {
      statement: 'Deliver invoice export using SUBTLE-MARGIN-CANARY-42PCT pricing floor.',
      kind: 'business',
      sourceResponseIds: [],
      shareable: true,
      coverageJustification: 'PRIVATE_REQ_JUSTIFICATION_CANARY',
    },
  });
  // Clean shareable requirement
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'requirement',
    record: {
      statement: 'Deliver nightly order synchronization summary.',
      kind: 'business',
      sourceResponseIds: [],
      shareable: true,
    },
  });
  // Private (shareable: false) requirement
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'requirement',
    record: {
      statement: 'PRIVATE_UNSHARED_REQUIREMENT_CANARY',
      kind: 'business',
      sourceResponseIds: [],
      shareable: false,
    },
  });
  // Shareable deliverable with unprojected description
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'deliverable',
    record: {
      title: 'Order sync specification',
      responsibleRole: 'Integration lead',
      description: 'PRIVATE_DELIVERABLE_DESCRIPTION_CANARY',
      shareable: true,
    },
  });
  // Shareable inclusion with unprojected unresolved disposition details
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'inclusion',
    record: {
      statement: 'Order status webhooks',
      shareable: true,
      disposition: {
        kind: 'unresolved',
        ownerRole: 'PRIVATE_INCLUSION_OWNER_CANARY',
        condition: 'PRIVATE_INCLUSION_CONDITION_CANARY',
      },
    },
  });
  // Shareable milestone with unprojected target
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'milestone',
    record: {
      title: 'Phase 1 checkpoint',
      target: 'PRIVATE_MILESTONE_TARGET_CANARY',
      shareable: true,
    },
  });
  // Shareable decision with unprojected rationale & responsibleRole, plus projected selectedValue (D3)
  doc = mustEdit(doc, {
    op: 'add_record',
    type: 'decision',
    record: {
      statement: 'Batch schedule cadence',
      rationale: 'PRIVATE_DECISION_RATIONALE_CANARY',
      responsibleRole: 'PRIVATE_DECISION_ROLE_CANARY',
      selectedValue: 'Nightly 02:00 UTC',
      decidedAt: '2026-12-08T10:00:00.000Z',
      shareable: true,
    },
  });

  const baselineResult = createBaseline(doc, defaultAuthoringDeps);
  if (baselineResult.ok === false) throw new Error('baseline failed');
  doc = baselineResult.document;

  const canaryReq = doc.scope.requirements.find(r => r.statement.includes('SUBTLE-MARGIN-CANARY-42PCT'))!;
  const cleanReq = doc.scope.requirements.find(r => r.statement.includes('Deliver nightly order'))!;
  return {
    doc,
    baselineId: baselineResult.baseline.id,
    canaryRequirementId: canaryReq.id,
    canaryRequirementAlias: canaryReq.externalAlias!,
    cleanRequirementId: cleanReq.id,
    cleanRequirementAlias: cleanReq.externalAlias!,
    privateCanaries: [
      'PRIVATE_CONTEXT_TITLE_CANARY',
      'PRIVATE_CUSTOMER_REF_CANARY',
      'PRIVATE_STAFF_ROLE_CANARY',
      'PRIVATE_PURPOSE_CANARY',
      'PRIVATE_DELIVERY_PROCESS_CANARY',
      'PRIVATE_CURRENT_PROCESS_CANARY',
      'PRIVATE_INTERVIEW_NOTES_CANARY',
      'PRIVATE_OPERATING_NOTES_CANARY',
      'PRIVATE_REQ_JUSTIFICATION_CANARY',
      'PRIVATE_UNSHARED_REQUIREMENT_CANARY',
      'PRIVATE_DELIVERABLE_DESCRIPTION_CANARY',
      'PRIVATE_INCLUSION_OWNER_CANARY',
      'PRIVATE_INCLUSION_CONDITION_CANARY',
      'PRIVATE_MILESTONE_TARGET_CANARY',
      'PRIVATE_DECISION_RATIONALE_CANARY',
      'PRIVATE_DECISION_ROLE_CANARY',
    ],
  };
}

async function startTestWorkbench(environment: NodeJS.ProcessEnv) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3d-unit-'));
  const store = new SessionStore();
  const launchToken = createHash('sha256').update(dir).digest('hex');
  const aiHost = createWorkbenchAiHost({
    store,
    launchToken,
    diagnosticsSafe: true,
    preferencesDirectory: dir,
    environment,
  });
  const api = createWorkbenchApi({
    store,
    aiHost,
    runner: { run: async () => ({}), terminateFor: async () => undefined },
    authoring: defaultAuthoringDeps,
    now: () => '2026-12-08T12:00:00.000Z',
  });
  const server = createWorkbenchServer({
    api,
    diagnosticsSafe: true,
    ai: { host: aiHost, launchToken },
  });
  const port = await listen(server);
  return {
    port,
    launchToken,
    store,
    aiHost,
    async post(route: string, body: unknown, headers: Record<string, string> = {}) {
      return call(port, route, 'POST', body, launchToken, headers);
    },
    async get(route: string, headers: Record<string, string> = {}) {
      return call(port, route, 'GET', undefined, launchToken, headers);
    },
    async close() {
      await close(server);
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

async function startLocalStub(handler: (body: Record<string, unknown>, req: http.IncomingMessage) => unknown) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const createStubServer = () => http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    requests.push({ url: req.url ?? '', body: parsed });
    const content = handler(parsed, req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: parsed.model,
      choices: [{ message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 20 },
    }));
  });
  // Avoid rare Windows ephemeral-port collisions with active ~/.blueprint-ai/listeners entries
  const discarded: http.Server[] = [];
  let server = createStubServer();
  let port = await listen(server);
  try {
    for (let attempt = 0; attempt < 8 && await isListener(port); attempt++) {
      discarded.push(server);
      server = createStubServer();
      port = await listen(server);
    }
  } finally {
    await Promise.all(discarded.map(close));
  }
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => close(server),
  };
}

describe('PR 3D: Local-Only Pre-Flight External Sensitivity Triage', () => {
  test('kill switch requires strict exact "on" equality and defaults to off', () => {
    expect(isLocalReleaseTriageEnabled({})).toBe(false);
    for (const value of ['', 'off', 'OFF', 'ON', 'On', ' on', 'on ', ' on ', 'true', '1', 'yes']) {
      expect(isLocalReleaseTriageEnabled({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: value })).toBe(false);
    }
    expect(isLocalReleaseTriageEnabled({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' })).toBe(true);
  });

  test.each([undefined, 'off', 'ON', ' on '])(
    'flag=%p leaves zero routes, zero meta bootstrap, and refuses consent pre-dispatch',
    async flagValue => {
      const env: NodeJS.ProcessEnv = flagValue === undefined ? {} : { BLUEPRINT_LOCAL_RELEASE_TRIAGE: flagValue };
      const wb = await startTestWorkbench(env);
      const stub = await startLocalStub(() => ({ findings: [] }));
      try {
        const home = await wb.get('/');
        expect(home.status).toBe(200);
        expect(home.body).not.toContain('workbench-local-release-triage');

        const readSettings = await wb.post('/api/workbench/ai/settings', { action: 'read' });
        expect(readSettings.status).toBe(200);
        const initialSettings = JSON.parse(readSettings.body) as { settings: Record<string, unknown> };
        expect(initialSettings.settings.localReleaseTriageAvailable).toBeUndefined();

        const applied = await wb.post('/api/workbench/ai/settings', {
          action: 'apply',
          enabled: true,
          preferences: {
            generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-triage' },
            caps: A7_LIMITS.launch,
          },
        });
        expect(applied.status).toBe(200);

        const { doc, baselineId, canaryRequirementAlias } = buildRichEngagementWithCanaries();
        const created = await wb.post('/api/workbench/sessions', {
          fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
        });
        expect(created.status).toBe(200);
        const sessionPayload = JSON.parse(created.body) as {
          session: { sessionId: string; revision: number };
          mutationEpoch: number;
          snapshot: { digest: string; generation: number };
        };
        const headers = {
          'X-Workbench-Session': sessionPayload.session.sessionId,
          'X-Workbench-Epoch': String(sessionPayload.mutationEpoch),
        };
        const view = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
          settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
        }).settings.generator;

        const consentRes = await wb.post(`/api/workbench/sessions/${sessionPayload.session.sessionId}/ai/consent`, {
          action: 'grant',
          authorizer: 'Operator',
          basis: 'Synthetic pilot',
          features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
          recipients: [{
            binding: { role: 'generator', kind: view.kind, canonicalBaseUrl: view.canonicalBaseUrl, generation: view.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          }],
        }, headers);
        expect(consentRes.status).toBe(403);

        const previewRes = await wb.post(`/api/workbench/sessions/${sessionPayload.session.sessionId}/ai/external-sensitivity/preview`, {
          baselineId,
        }, headers);
        expect(previewRes.status).toBe(404);

        const dispatchRes = await wb.post(`/api/workbench/sessions/${sessionPayload.session.sessionId}/ai/external-sensitivity/dispatch`, {
          handle: '00000000-0000-4000-8000-000000000001',
          digest: 'a'.repeat(64),
        }, headers);
        expect(dispatchRes.status).toBe(404);

        const keepRes = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
          expectedRevision: sessionPayload.session.revision,
          expectedSnapshot: sessionPayload.snapshot,
          baselineId,
          audienceProjectionDigest: 'a'.repeat(64),
          externalAlias: canaryRequirementAlias,
        }, headers);
        expect(keepRes.status).toBe(404);
        expect(stub.requests).toHaveLength(0);
      } finally {
        await stub.close();
        await wb.close();
      }
    },
  );

  test('authority and receipt store unconditionally refuse remote endpoints and unconfirmed local endpoints', () => {
    const scope: WorkbenchBinding = {
      app: 'workbench',
      sessionId: 'session-local-check',
      engagementId: 'eng_0000000000000001',
      epoch: 0,
      replacementGeneration: 0,
      revision: 1,
    };
    const clear = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
    const hostedRole: RoleBinding = {
      role: 'generator',
      generation: 1,
      destination: canonicalDestination({ role: 'generator', kind: 'openai', requestedModel: 'gpt-5.2' }),
    };
    const customRemoteRole: RoleBinding = {
      role: 'generator',
      generation: 2,
      destination: canonicalDestination({
        role: 'generator',
        kind: 'openai_compatible',
        canonicalBaseUrl: 'https://remote-llm.example/v1',
        requestedModel: 'remote-model',
      }),
    };
    const localRole: RoleBinding = {
      role: 'generator',
      generation: 3,
      destination: canonicalDestination({
        role: 'generator',
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-model',
      }),
    };
    const authority = createAuthorityStore();

    const makeConsent = (
      binding: RoleBinding,
      extra: { nonForwardingConfirmed?: boolean; terms?: { operator: string; retention: string; training: string } } = {},
    ): ConsentInput => ({
      authorizer: 'Operator',
      basis: 'Local release review',
      features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
      recipients: [{ binding, restrictions: clear, ...extra }],
    });

    expect(() => authority.authorize(makeConsent(hostedRole), scope)).toThrow('consent_unavailable');
    expect(() => authority.authorize(makeConsent(customRemoteRole, {
      terms: { operator: 'Op', retention: '0d', training: 'none' },
    }), scope)).toThrow('consent_unavailable');
    expect(() => authority.authorize(makeConsent(localRole, { nonForwardingConfirmed: false }), scope)).toThrow('consent_unavailable');
    expect(() => authority.authorize(makeConsent(localRole), scope)).toThrow('consent_unavailable');

    const granted = authority.authorize(makeConsent(localRole, { nonForwardingConfirmed: true }), scope);
    expect(granted.features[0].feature).toBe('external_sensitivity_triage');

    const ledger = createLedger(A7_LIMITS.launch);
    const receipts = createReceiptStore(() => 1_000, ledger, authority);
    const turn = {
      system: 'scan',
      maxOutputTokens: 64,
      messages: [{ role: 'user' as const, blocks: [{ id: 'b1', untrusted: true as const, text: '{}' }] }],
    };
    const hostedBytes = serializeTurn(hostedRole.destination, turn, 'json_schema');
    const hostedReceipt: SingleCallReceipt = {
      kind: 'single',
      feature: 'external_sensitivity_triage',
      scope,
      consentId: granted.id,
      role: hostedRole,
      sha256: createHash('sha256').update(hostedBytes).digest('hex'),
      expiresAt: 2_000,
      maxOutputTokens: 64,
    };
    expect(() => receipts.mint(hostedReceipt, hostedBytes)).toThrow('receipt_refused');
    receipts.dispose();
  });

  test('projects strictly guarded External fields and omits all private/unprojected canaries and internal IDs', () => {
    const { doc, baselineId, canaryRequirementId, canaryRequirementAlias, privateCanaries } = buildRichEngagementWithCanaries();
    // Because the baseline includes a shareable decision with selectedValue (classified D3), D2-only must refuse
    expect(() => projectExternalSensitivity(doc, 'session-1', baselineId, ['D2'])).toThrow('external_sensitivity_consent_class_missing');

    const projection = projectExternalSensitivity(doc, 'session-1', baselineId, ['D2', 'D3']);
    const baseline = doc.history.baselines.find(b => b.id === baselineId)!;
    const expectedModel = projectBaseline(baseline, 'external_review');
    const expectedDigest = audienceProjectionDigest(expectedModel);

    expect(projection.usedD3).toBe(true);
    expect(projection.audienceProjectionDigest).toBe(expectedDigest);
    expect(projection.wire.baselineRef).toBe(baseline.externalRef);

    const serializedWire = JSON.stringify(projection.wire);
    expect(serializedWire).toContain('SUBTLE-MARGIN-CANARY-42PCT');
    expect(serializedWire).toContain(canaryRequirementAlias);
    expect(serializedWire).not.toContain(canaryRequirementId);
    expect(serializedWire).not.toContain(baselineId);
    expect(serializedWire).not.toContain(doc.engagementId);
    for (const canary of privateCanaries) {
      expect(serializedWire).not.toContain(canary);
    }

    // P2-2: D1 requirement.kind is omitted from D2/D3-only External triage projection
    const projectedReq = projection.wire.items.find(item => item.externalAlias === canaryRequirementAlias)!;
    expect(Object.keys(projectedReq.fields)).toEqual(['statement']);
    // P2-3: free-text decision.decidedAt is included in projected decision items
    const projectedDecision = projection.wire.items.find(item => item.recordType === 'decision')!;
    expect(projectedDecision.fields).toMatchObject({
      statement: 'Batch schedule cadence',
      selectedValue: 'Nightly 02:00 UTC',
      decidedAt: '2026-12-08T10:00:00.000Z',
    });

    // Also verify Turn wire body carries only the guarded projection
    const turn = externalSensitivityTurn(projection);
    const turnText = JSON.stringify(turn);
    for (const canary of privateCanaries) {
      expect(turnText).not.toContain(canary);
    }

    // Quiet scan returns exact required text and never says "safe"
    const quiet = reviewExternalSensitivity(projection, { findings: [] });
    expect(quiet.allowed).toBe(true);
    if (quiet.allowed) {
      expect(quiet.status).toBe('quiet');
      expect(quiet.message).toBe(QUIET_TRIAGE_MESSAGE);
      expect(quiet.message).toBe('No flags raised — manual inspection of rendered files is still required');
      expect(quiet.message.toLowerCase()).not.toContain('safe');
    }

    // Hallucinated alias, hallucinated field, or unverified/fabricated excerpt fails closed (P2-4)
    expect(reviewExternalSensitivity(projection, {
      findings: [{
        externalAlias: 'x-deadbeef0000',
        field: 'statement',
        category: 'internal_pricing_or_margin',
        excerpt: 'SUBTLE-MARGIN-CANARY-42PCT',
        rationale: 'y',
      }],
    })).toEqual({ allowed: false, code: 'invalid_external_sensitivity_result' });

    expect(reviewExternalSensitivity(projection, {
      findings: [{
        externalAlias: canaryRequirementAlias,
        field: 'coverageJustification',
        category: 'internal_commentary_or_strategy',
        excerpt: 'x',
        rationale: 'y',
      }],
    })).toEqual({ allowed: false, code: 'invalid_external_sensitivity_result' });

    expect(reviewExternalSensitivity(projection, {
      findings: [{
        externalAlias: canaryRequirementAlias,
        field: 'statement',
        category: 'internal_pricing_or_margin',
        excerpt: 'FABRICATED-EXCERPT-NOT-IN-FIELD',
        rationale: 'Model hallucinated an excerpt not present in the projected field.',
      }],
    })).toEqual({ allowed: false, code: 'invalid_external_sensitivity_result' });

    // Valid finding binds exact (sessionId, baselineId, audienceProjectionDigest, externalAlias)
    const flagged = reviewExternalSensitivity(projection, {
      findings: [{
        externalAlias: canaryRequirementAlias,
        field: 'statement',
        category: 'internal_pricing_or_margin',
        excerpt: 'SUBTLE-MARGIN-CANARY-42PCT',
        rationale: 'Internal pricing margin should not appear in an external review package.',
      }],
    });
    expect(flagged.allowed).toBe(true);
    if (flagged.allowed) {
      expect(flagged.status).toBe('flagged');
      expect(flagged.findings).toHaveLength(1);
      expect(flagged.findings[0]).toMatchObject({
        sessionId: 'session-1',
        baselineId,
        audienceProjectionDigest: expectedDigest,
        externalAlias: canaryRequirementAlias,
        recordType: 'requirement',
        field: 'statement',
        category: 'internal_pricing_or_margin',
      });
    }

    // Keep-private target resolution validates exact binding and live draft state
    expect(resolveKeepPrivateTarget(doc, baselineId, expectedDigest, canaryRequirementAlias)).toEqual({
      ok: true,
      recordType: 'requirement',
      recordId: canaryRequirementId,
    });
    expect(resolveKeepPrivateTarget(doc, baselineId, '0'.repeat(64), canaryRequirementAlias)).toEqual({
      ok: false,
      code: 'projection_mismatch',
    });
  });

  test('end-to-end host flow: refuses remote endpoints, scans local-only, keeps private, preserves old baseline canary, and omits canary from newly frozen External ZIP', async () => {
    const wb = await startTestWorkbench({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' });
    let stubMode: 'flagged' | 'quiet' = 'flagged';
    const { doc, baselineId, canaryRequirementId, canaryRequirementAlias, cleanRequirementAlias, privateCanaries } = buildRichEngagementWithCanaries();
    const stub = await startLocalStub(() => {
      if (stubMode === 'quiet') return { findings: [] };
      return {
        findings: [{
          externalAlias: canaryRequirementAlias,
          field: 'statement',
          category: 'internal_pricing_or_margin',
          excerpt: 'SUBTLE-MARGIN-CANARY-42PCT',
          rationale: 'Contains internal pricing floor margin.',
        }],
      };
    });

    try {
      const home = await wb.get('/');
      expect(home.status).toBe(200);
      expect(home.body).toContain('<meta name="workbench-local-release-triage" content="on">');

      const created = await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      });
      expect(created.status).toBe(200);
      const sessionData = JSON.parse(created.body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      const sessionId = sessionData.session.sessionId;
      const headers = {
        'X-Workbench-Session': sessionId,
        'X-Workbench-Epoch': String(sessionData.mutationEpoch),
      };

      // 1. Remote endpoint (hosted OpenAI) is unconditionally refused pre-dispatch
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai', canonicalBaseUrl: 'https://api.openai.com', requestedModel: 'gpt-5.2' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const remoteView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number }; localReleaseTriageAvailable?: boolean };
      }).settings;
      expect(remoteView.localReleaseTriageAvailable).toBe(true);
      const remoteConsent = await wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Remote refusal check',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: {
            role: 'generator',
            kind: remoteView.generator.kind,
            canonicalBaseUrl: remoteView.generator.canonicalBaseUrl,
            generation: remoteView.generator.generation,
          },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
        }],
      }, headers);
      expect(remoteConsent.status).toBe(403);
      const remotePreview = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`, { baselineId }, headers);
      expect(remotePreview.status).toBe(403);
      expect(stub.requests).toHaveLength(0);

      // 2. Local endpoint without nonForwardingConfirmed === true is refused
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-triage-model' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number; destinationClass: string } };
      }).settings.generator;
      expect(localView.destinationClass).toBe('local');
      expect((await wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Local pilot',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: false,
        }],
      }, headers)).status).toBe(403);

      // 3. Local endpoint WITH nonForwardingConfirmed === true succeeds (keyless local parity)
      expect((await wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Local pilot',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers)).status).toBe(200);

      // 4. Gate 1 preview sends ZERO provider requests and exposes only guarded External projection
      const previewRes = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`, { baselineId }, headers);
      expect(previewRes.status).toBe(200);
      expect(stub.requests).toHaveLength(0);
      const previewData = JSON.parse(previewRes.body) as {
        ok: boolean;
        preview: { handle: string; sha256: string; body: string };
        baselineId: string;
        baselineRef: string;
        audienceProjectionDigest: string;
        localAttestationNotice: string;
      };
      expect(previewData.ok).toBe(true);
      expect(previewData.localAttestationNotice).toBe(LOCAL_ATTESTATION_NOTICE);
      expect(previewData.preview.body).toContain('SUBTLE-MARGIN-CANARY-42PCT');
      for (const canary of privateCanaries) {
        expect(previewData.preview.body).not.toContain(canary);
      }

      // 5. Gate 1 dispatch returns bound finding and performs ZERO automatic mutations
      const dispatchRes = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/dispatch`, {
        handle: previewData.preview.handle,
        digest: previewData.preview.sha256,
      }, headers);
      expect(dispatchRes.status).toBe(200);
      expect(stub.requests).toHaveLength(1);
      const dispatchData = JSON.parse(dispatchRes.body) as {
        ok: boolean;
        review: {
          allowed: boolean;
          status: string;
          baselineId: string;
          audienceProjectionDigest: string;
          findings: { externalAlias: string; baselineId: string; audienceProjectionDigest: string; recordType: string; field: string }[];
        };
      };
      expect(dispatchData.review.allowed).toBe(true);
      expect(dispatchData.review.status).toBe('flagged');
      expect(dispatchData.review.findings).toHaveLength(1);
      expect(dispatchData.review.findings[0]).toMatchObject({
        externalAlias: canaryRequirementAlias,
        baselineId,
        audienceProjectionDigest: previewData.audienceProjectionDigest,
        recordType: 'requirement',
        field: 'statement',
      });
      // Confirm zero automatic mutations
      const afterDispatch = JSON.parse((await wb.get('/api/workbench/session', headers)).body) as {
        session: { revision: number };
        document: EngagementDocument;
      };
      expect(afterDispatch.session.revision).toBe(sessionData.session.revision);
      expect(afterDispatch.document.scope.requirements.find(r => r.id === canaryRequirementId)?.shareable).toBe(true);

      // 6. Tampered keep-private calls (unflagged alias / wrong digest) are refused
      expect((await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: sessionData.session.revision,
        expectedSnapshot: sessionData.snapshot,
        baselineId,
        audienceProjectionDigest: previewData.audienceProjectionDigest,
        externalAlias: cleanRequirementAlias,
      }, headers)).status).toBe(409);

      expect((await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: sessionData.session.revision,
        expectedSnapshot: sessionData.snapshot,
        baselineId,
        audienceProjectionDigest: 'b'.repeat(64),
        externalAlias: canaryRequirementAlias,
      }, headers)).status).toBe(409);

      // 7. Explicit human Keep private applies ordinary sharing edit (shareable: false)
      const keepRes = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: sessionData.session.revision,
        expectedSnapshot: sessionData.snapshot,
        baselineId,
        audienceProjectionDigest: previewData.audienceProjectionDigest,
        externalAlias: canaryRequirementAlias,
      }, headers);
      expect(keepRes.status).toBe(200);
      const keptData = JSON.parse(keepRes.body) as {
        ok: boolean;
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
        keepPrivate: { shareable: boolean; requiresNewBaseline: boolean; recordId: string };
      };
      expect(keptData.keepPrivate).toMatchObject({
        shareable: false,
        requiresNewBaseline: true,
        recordId: canaryRequirementId,
      });
      expect(keptData.session.revision).toBe(sessionData.session.revision + 1);
      expect(keptData.document.scope.requirements.find(r => r.id === canaryRequirementId)?.shareable).toBe(false);

      // Re-submitting keep-private on an already-private item fails closed
      expect((await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: keptData.session.revision,
        expectedSnapshot: keptData.snapshot,
        baselineId,
        audienceProjectionDigest: previewData.audienceProjectionDigest,
        externalAlias: canaryRequirementAlias,
      }, headers)).status).toBe(409);

      // 8. Old baseline STILL reproduces the canary (frozen baselines are immutable!)
      const oldExternal = generatePackage(keptData.document, baselineId, 'external_review', {
        generatedAt: '2026-12-08T12:05:00.000Z',
        packageId: 'pkg_0000000000000001',
      });
      expect(oldExternal.artifacts['scope-proposal.md']).toContain('SUBTLE-MARGIN-CANARY-42PCT');

      // 9. Freeze a NEW baseline -> External package omits the canary from EVERY artifact
      const newBaselineRes = await wb.post('/api/workbench/session/baseline', {
        expectedRevision: keptData.session.revision,
        expectedSnapshot: keptData.snapshot,
      }, headers);
      expect(newBaselineRes.status).toBe(200);
      const newBaselineData = JSON.parse(newBaselineRes.body) as {
        baseline: { id: string };
        document: EngagementDocument;
      };
      const newBaselineId = newBaselineData.baseline.id;
      const newExternal = generatePackage(newBaselineData.document, newBaselineId, 'external_review', {
        generatedAt: '2026-12-08T12:06:00.000Z',
        packageId: 'pkg_0000000000000002',
      });
      for (const name of PACKAGE_ARTIFACTS) {
        expect(newExternal.artifacts[name]).not.toContain('SUBTLE-MARGIN-CANARY-42PCT');
      }
      expect(newExternal.artifacts['scope-proposal.md']).toContain('Deliver nightly order synchronization summary.');

      // 10. Quiet scan on the newly frozen baseline returns exact required wording and never says "safe"
      stubMode = 'quiet';
      const quietPreviewRes = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`, {
        baselineId: newBaselineId,
      }, headers);
      expect(quietPreviewRes.status).toBe(200);
      const quietPreview = JSON.parse(quietPreviewRes.body) as { preview: { handle: string; sha256: string; body: string } };
      expect(quietPreview.preview.body).not.toContain('SUBTLE-MARGIN-CANARY-42PCT');

      const quietDispatchRes = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/dispatch`, {
        handle: quietPreview.preview.handle,
        digest: quietPreview.preview.sha256,
      }, headers);
      expect(quietDispatchRes.status).toBe(200);
      const quietData = JSON.parse(quietDispatchRes.body) as {
        review: { allowed: boolean; status: string; message: string; findings: unknown[] };
      };
      expect(quietData.review.allowed).toBe(true);
      expect(quietData.review.status).toBe('quiet');
      expect(quietData.review.findings).toEqual([]);
      expect(quietData.review.message).toBe('No flags raised — manual inspection of rendered files is still required');
      expect(quietData.review.message.toLowerCase()).not.toContain('safe');

      // 11. Activity log records external_sensitivity_triage attempts
      const logRes = await wb.post(`/api/workbench/sessions/${sessionId}/ai/activity/download`, {}, headers);
      expect(logRes.status).toBe(200);
      const rows = JSON.parse(Buffer.from((JSON.parse(logRes.body) as { data: string }).data, 'base64').toString('utf8')) as {
        feature: string;
        outcome: string;
        destination: string;
      }[];
      const triageRows = rows.filter(row => row.feature === 'external_sensitivity_triage');
      expect(triageRows).toHaveLength(2);
      expect(triageRows.every(row => row.outcome === 'ok' && row.destination.startsWith('http://127.0.0.1:'))).toBe(true);
    } finally {
      await stub.close();
      await wb.close();
    }
  });

  test('Keep private alias rotation copies only the record path and picks an alias used nowhere in the document', () => {
    const { doc, canaryRequirementId } = buildRichEngagementWithCanaries();
    const frozen = freezeHistory(structuredClone(doc));
    expect(Object.isFrozen(frozen.history.baselines[0])).toBe(true);
    const before = JSON.stringify(frozen);
    const original = frozen.scope.requirements.find(record => record.id === canaryRequirementId)!;
    const rotated = withRotatedExternalAlias(frozen, 'requirement', canaryRequirementId);
    const record = rotated.scope.requirements.find(value => value.id === canaryRequirementId)!;
    expect(record.externalAlias).toMatch(/^x-[0-9a-f]{12}$/);
    expect(record.externalAlias).not.toBe(original.externalAlias);
    // The new alias appears nowhere in the document, frozen baselines included.
    expect(before.includes(record.externalAlias!)).toBe(false);
    // Frozen history keeps its identity and stays frozen; the input document is untouched.
    expect(rotated.history).toBe(frozen.history);
    expect(Object.isFrozen(rotated.history.baselines[0])).toBe(true);
    expect(JSON.stringify(frozen)).toBe(before);
    // Untouched sibling records keep their identity too.
    const sibling = frozen.scope.requirements.find(value => value.id !== canaryRequirementId);
    if (sibling) expect(rotated.scope.requirements.find(value => value.id === sibling.id)).toBe(sibling);
  });

  test('one consent grant may cover all seven feature scopes the consent UI offers', async () => {
    const wb = await startTestWorkbench({
      BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on',
      BLUEPRINT_AI_CONTRADICTION_SCREEN: 'on',
      BLUEPRINT_AI_LINK_RANKER: 'on',
    });
    const { doc } = buildRichEngagementWithCanaries();
    const stub = await startLocalStub(() => ({ findings: [] }));
    try {
      const created = await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      });
      expect(created.status).toBe(200);
      const sessionData = JSON.parse(created.body) as { session: { sessionId: string }; mutationEpoch: number };
      const sessionId = sessionData.session.sessionId;
      const headers = {
        'X-Workbench-Session': sessionId,
        'X-Workbench-Epoch': String(sessionData.mutationEpoch),
      };
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-triage-model' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
      }).settings.generator;
      const allScopes = ['mapping', 'discovery', 'verification', 'qa', 'link_ranking', 'contradiction_screening',
        'external_sensitivity_triage'];
      const grant = (count: number) => wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Local pilot',
        // D2 is the one data class every feature scope allows.
        features: allScopes.slice(0, count).map(feature => ({ feature, roles: ['generator'], dataClasses: ['D2'], optIns: [] })),
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers);
      for (const count of [6, 7]) {
        const res = await grant(count);
        expect({ count, status: res.status, body: JSON.parse(res.body) as unknown })
          .toMatchObject({ count, status: 200, body: { ok: true } });
      }
      expect(stub.requests).toHaveLength(0);
    } finally {
      await stub.close();
      await wb.close();
    }
  });

  test('enforces spend budget caps and scanSink outbound/inbound secret checks on external_sensitivity_triage', async () => {
    const wb = await startTestWorkbench({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' });
    const { doc, baselineId, canaryRequirementAlias } = buildRichEngagementWithCanaries();
    let mode: 'ok' | 'leak_token' = 'ok';
    const stub = await startLocalStub(() => {
      if (mode === 'leak_token') {
        return {
          findings: [{
            externalAlias: canaryRequirementAlias,
            field: 'statement',
            category: 'credential_or_secret_reference',
            excerpt: wb.launchToken,
            rationale: 'Echoed launch token should be blocked inbound by scanSink.',
          }],
        };
      }
      return { findings: [] };
    });

    try {
      // Configure launch cap of 1 request to verify budget enforcement
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-budget-model' },
          caps: { requests: 1, bodyBytes: A7_LIMITS.launch.bodyBytes, estimatedTokens: A7_LIMITS.launch.estimatedTokens },
        },
      })).status).toBe(200);

      const created = await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      });
      expect(created.status).toBe(200);
      const sessionData = JSON.parse(created.body) as {
        session: { sessionId: string };
        mutationEpoch: number;
      };
      const sessionId = sessionData.session.sessionId;
      const headers = {
        'X-Workbench-Session': sessionId,
        'X-Workbench-Epoch': String(sessionData.mutationEpoch),
      };
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
      }).settings.generator;

      expect((await wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Budget and sink check',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers)).status).toBe(200);

      // 1. Inbound secret leak in provider response is blocked fail-closed by scanSink
      mode = 'leak_token';
      const firstPreview = JSON.parse((await wb.post(
        `/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`,
        { baselineId },
        headers,
      )).body) as { preview: { handle: string; sha256: string } };
      const firstDispatch = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/dispatch`, {
        handle: firstPreview.preview.handle,
        digest: firstPreview.preview.sha256,
      }, headers);
      expect(firstDispatch.status).toBe(200);
      expect(firstDispatch.body).not.toContain(wb.launchToken);
      const firstBody = JSON.parse(firstDispatch.body) as { review: { allowed: boolean } };
      expect(firstBody.review.allowed).toBe(false);
      expect(stub.requests).toHaveLength(1);

      // 2. Second request exceeds launch budget (requests: 1) and is refused pre-dispatch without hitting the stub
      mode = 'ok';
      const secondPreview = JSON.parse((await wb.post(
        `/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`,
        { baselineId },
        headers,
      )).body) as { preview: { handle: string; sha256: string } };
      const secondDispatch = await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/dispatch`, {
        handle: secondPreview.preview.handle,
        digest: secondPreview.preview.sha256,
      }, headers);
      expect(secondDispatch.status).toBe(403);
      expect(stub.requests).toHaveLength(1);
    } finally {
      await stub.close();
      await wb.close();
    }
  });

  test('P1-2: refuses raw internal engagement IDs embedded in projected fields even when D3 consent is granted', async () => {
    const wb = await startTestWorkbench({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' });
    const stub = await startLocalStub(() => ({ findings: [] }));
    try {
      const makeDocWithEmbeddedId = (where: 'requirement' | 'tolerance' | 'decidedAt') => {
        let doc = createEngagement(defaultAuthoringDeps, {
          title: 'Embedded ID Test',
          customerRef: 'Synthetic',
          profile: 'business_only',
          responsibleStaffRole: 'Staff',
        });
        if (where === 'requirement') {
          doc = mustEdit(doc, {
            op: 'add_record',
            type: 'requirement',
            record: {
              statement: 'Follow up on req_0123456789abcdef before release.',
              kind: 'business',
              sourceResponseIds: [],
              shareable: true,
            },
          });
        } else if (where === 'tolerance') {
          doc = mustEdit(doc, {
            op: 'add_record',
            type: 'acceptance_criterion',
            record: {
              statement: 'Verify reconciliation variance.',
              tolerance: { required: true, value: 'Matches del_fedcba9876543210 ceiling' },
              shareable: true,
            },
          });
        } else {
          doc = mustEdit(doc, {
            op: 'add_record',
            type: 'decision',
            record: {
              statement: 'Cadence decision',
              rationale: 'Reviewed',
              responsibleRole: 'Lead',
              decidedAt: 'Approved in eng_1111222233334444 meeting',
              shareable: true,
            },
          });
        }
        const bl = createBaseline(doc, defaultAuthoringDeps);
        if (bl.ok === false) throw new Error('baseline failed');
        return { doc: bl.document, baselineId: bl.baseline.id };
      };

      for (const where of ['requirement', 'tolerance', 'decidedAt'] as const) {
        const { doc, baselineId } = makeDocWithEmbeddedId(where);
        expect(() => projectExternalSensitivity(doc, 'session-id-check', baselineId, ['D2', 'D3']))
          .toThrow('external_sensitivity_internal_id_refused');
      }

      // Verify end-to-end host preview also refuses with 403 and sends 0 provider requests
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-id-guard' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const { doc, baselineId } = makeDocWithEmbeddedId('requirement');
      const created = JSON.parse((await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      })).body) as { session: { sessionId: string }; mutationEpoch: number };
      const headers = {
        'X-Workbench-Session': created.session.sessionId,
        'X-Workbench-Epoch': String(created.mutationEpoch),
      };
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
      }).settings.generator;
      expect((await wb.post(`/api/workbench/sessions/${created.session.sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'ID guard test',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers)).status).toBe(200);

      const preview = await wb.post(`/api/workbench/sessions/${created.session.sessionId}/ai/external-sensitivity/preview`, {
        baselineId,
      }, headers);
      expect(preview.status).toBe(403);
      expect(stub.requests).toHaveLength(0);
    } finally {
      await stub.close();
      await wb.close();
    }
  });

  test('P1-1, P2-1, P2-3 & P2-6: server refreeze guard blocks all pre-edit baselines, revalidates live draft edits/supersession, scans decision.decidedAt, and opens zero non-loopback host sockets', async () => {
    const nonLoopbackConnections: string[] = [];
    let observedLoopbackCalls = 0;
    const origConnect = net.Socket.prototype.connect;
    const connectSpy = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      // Node 22 normalizes `net.connect(options)` to `socket.connect([options, cb])`
      const normalized = Array.isArray(args[0]) ? args[0] : args;
      const first = normalized[0] as { host?: string; path?: string } | number | string | undefined;
      const host = typeof first === 'object' && first !== null && 'host' in first
        ? first.host
        : typeof normalized[1] === 'string'
          ? normalized[1]
          : undefined;
      if (host) {
        if (host === '127.0.0.1' || host === '::1' || host === 'localhost') {
          observedLoopbackCalls++;
        } else {
          nonLoopbackConnections.push(host);
        }
      }
      return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    });

    const wb = await startTestWorkbench({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' });
    let doc = createEngagement(defaultAuthoringDeps, {
      title: 'Refreeze and Decision Guard',
      customerRef: 'Synthetic',
      profile: 'business_only',
      responsibleStaffRole: 'Staff',
    });
    doc = mustEdit(doc, {
      op: 'add_record',
      type: 'requirement',
      record: {
        statement: 'Deliver invoice feed with SUBTLE-REFREEZE-CANARY pricing terms.',
        kind: 'business',
        sourceResponseIds: [],
        shareable: true,
      },
    });
    doc = mustEdit(doc, {
      op: 'add_record',
      type: 'decision',
      record: {
        statement: 'Export cadence',
        rationale: 'Private rationale',
        responsibleRole: 'Lead',
        decidedAt: 'Agreed during SUBTLE-DECIDED-AT-CANARY call',
        shareable: true,
      },
    });
    // Freeze TWO pre-edit baselines (B0 and B1) both carrying the canary
    const bl0 = createBaseline(doc, defaultAuthoringDeps);
    if (bl0.ok === false) throw new Error('bl0 failed');
    doc = bl0.document;
    const bl1 = createBaseline(doc, defaultAuthoringDeps);
    if (bl1.ok === false) throw new Error('bl1 failed');
    doc = bl1.document;
    const reqRecord = doc.scope.requirements[0];
    const decRecord = doc.decisions[0];

    // Deterministic mock stub (verifies pipeline mechanics and canary handling, not empirical live-model recall)
    const stub = await startLocalStub(() => ({
      findings: [
        {
          externalAlias: reqRecord.externalAlias!,
          field: 'statement',
          category: 'internal_pricing_or_margin',
          excerpt: 'SUBTLE-REFREEZE-CANARY',
          rationale: 'Contains internal pricing term.',
        },
        {
          externalAlias: decRecord.externalAlias!,
          field: 'decidedAt',
          category: 'internal_commentary_or_strategy',
          excerpt: 'SUBTLE-DECIDED-AT-CANARY',
          rationale: 'Free-text decidedAt carries internal commentary.',
        },
      ],
    }));

    try {
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-refreeze-check' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);

      const created = JSON.parse((await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      })).body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
      };
      const sessionId = created.session.sessionId;
      const headers = {
        'X-Workbench-Session': sessionId,
        'X-Workbench-Epoch': String(created.mutationEpoch),
      };
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
      }).settings.generator;

      expect((await wb.post(`/api/workbench/sessions/${sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Refreeze guard test',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers)).status).toBe(200);

      // Scan B1 -> flags BOTH requirement.statement and decision.decidedAt
      const preview = JSON.parse((await wb.post(
        `/api/workbench/sessions/${sessionId}/ai/external-sensitivity/preview`,
        { baselineId: bl1.baseline.id },
        headers,
      )).body) as { preview: { handle: string; sha256: string; body: string }; audienceProjectionDigest: string };
      expect(preview.preview.body).toContain('SUBTLE-DECIDED-AT-CANARY');

      const dispatch = JSON.parse((await wb.post(`/api/workbench/sessions/${sessionId}/ai/external-sensitivity/dispatch`, {
        handle: preview.preview.handle,
        digest: preview.preview.sha256,
      }, headers)).body) as { review: { allowed: boolean; findings: { externalAlias: string; field: string }[] } };
      expect(dispatch.review.allowed).toBe(true);
      expect(dispatch.review.findings).toHaveLength(2);

      // P2-1: Superseding the flagged decision makes keep-private fail closed on the decision
      const supersedeRes = await wb.post('/api/workbench/session/edit', {
        expectedRevision: created.session.revision,
        expectedSnapshot: created.snapshot,
        edit: {
          op: 'supersede_decision',
          decisionId: decRecord.id,
          decision: { statement: 'Updated cadence', rationale: 'Updated', responsibleRole: 'Lead' },
        },
      }, headers);
      expect(supersedeRes.status).toBe(200);
      const afterSupersede = JSON.parse(supersedeRes.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
      };
      const keepSuperseded = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: afterSupersede.session.revision,
        expectedSnapshot: afterSupersede.snapshot,
        baselineId: bl1.baseline.id,
        audienceProjectionDigest: preview.audienceProjectionDigest,
        externalAlias: decRecord.externalAlias!,
      }, headers);
      expect(keepSuperseded.status).toBe(422);
      expect(JSON.parse(keepSuperseded.body)).toMatchObject({ ok: false, error: 'draft_record_inactive' });

      // P2-1: Editing the flagged requirement wording makes keep-private fail closed with draft_content_changed
      const editReqRes = await wb.post('/api/workbench/session/edit', {
        expectedRevision: afterSupersede.session.revision,
        expectedSnapshot: afterSupersede.snapshot,
        edit: {
          op: 'update_record',
          type: 'requirement',
          id: reqRecord.id,
          patch: { statement: 'Completely rewritten clean requirement statement.' },
        },
      }, headers);
      expect(editReqRes.status).toBe(200);
      const afterEditReq = JSON.parse(editReqRes.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
      };
      const keepEdited = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: afterEditReq.session.revision,
        expectedSnapshot: afterEditReq.snapshot,
        baselineId: bl1.baseline.id,
        audienceProjectionDigest: preview.audienceProjectionDigest,
        externalAlias: reqRecord.externalAlias!,
      }, headers);
      expect(keepEdited.status).toBe(409);
      expect(JSON.parse(keepEdited.body)).toMatchObject({ ok: false, error: 'draft_content_changed' });

      // Restore original text so keep-private succeeds, then verify P1-1 server-side refreeze guard blocks BOTH B0 and B1
      const restoreRes = await wb.post('/api/workbench/session/edit', {
        expectedRevision: afterEditReq.session.revision,
        expectedSnapshot: afterEditReq.snapshot,
        edit: {
          op: 'update_record',
          type: 'requirement',
          id: reqRecord.id,
          patch: { statement: 'Deliver invoice feed with SUBTLE-REFREEZE-CANARY pricing terms.' },
        },
      }, headers);
      expect(restoreRes.status).toBe(200);
      const afterRestore = JSON.parse(restoreRes.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
      };
      const keepOk = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: afterRestore.session.revision,
        expectedSnapshot: afterRestore.snapshot,
        baselineId: bl1.baseline.id,
        audienceProjectionDigest: preview.audienceProjectionDigest,
        externalAlias: reqRecord.externalAlias!,
      }, headers);
      expect(keepOk.status).toBe(200);
      const kept = JSON.parse(keepOk.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        externalReviewBlockedBaselines: string[];
      };
      expect(kept.externalReviewBlockedBaselines).toEqual(expect.arrayContaining([bl0.baseline.id, bl1.baseline.id]));

      // Server-side /packages rejects external_review for BOTH pre-edit baselines (B0 and B1)
      for (const oldId of [bl0.baseline.id, bl1.baseline.id]) {
        const blockedPkg = await wb.post('/api/workbench/session/packages', {
          expectedRevision: kept.session.revision,
          expectedSnapshot: kept.snapshot,
          baselineId: oldId,
          audience: 'external_review',
        }, headers);
        expect(blockedPkg.status).toBe(409);
        expect(JSON.parse(blockedPkg.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });
      }

      // GET /api/workbench/session retains externalReviewBlockedBaselines across session reloads/switches
      const reread = JSON.parse((await wb.get('/api/workbench/session', headers)).body) as {
        externalReviewBlockedBaselines: string[];
      };
      expect(reread.externalReviewBlockedBaselines).toEqual(expect.arrayContaining([bl0.baseline.id, bl1.baseline.id]));

      // Freeze NEW baseline B2 -> server allows external_review /packages for B2 while B0/B1 stay blocked
      const bl2Res = JSON.parse((await wb.post('/api/workbench/session/baseline', {
        expectedRevision: kept.session.revision,
        expectedSnapshot: kept.snapshot,
      }, headers)).body) as {
        baseline: { id: string };
        session: { revision: number };
        snapshot: { digest: string; generation: number };
      };
      const allowedPkg = await wb.post('/api/workbench/session/packages', {
        expectedRevision: bl2Res.session.revision,
        expectedSnapshot: bl2Res.snapshot,
        baselineId: bl2Res.baseline.id,
        audience: 'external_review',
      }, headers);
      expect(allowedPkg.status).toBe(200);
      expect(allowedPkg.body).not.toContain('SUBTLE-REFREEZE-CANARY');

      // Zero non-loopback host sockets opened across entire lifecycle, while real loopback sockets were intercepted
      expect(observedLoopbackCalls).toBeGreaterThan(0);
      expect(nonLoopbackConnections).toEqual([]);
    } finally {
      connectSpy.mockRestore();
      await stub.close();
      await wb.close();
    }
  });

  test('P2-5: locally-refused keepExternalSensitivityPrivate does not skip release-guard refresh on in-flight generatePackage', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        setPending: (key: string, value: string) => boolean;
        generatePackage: (baselineId: string, audience: string) => Promise<{ ok: boolean; stale?: boolean }>;
        keepExternalSensitivityPrivate: (binding: { baselineId: string; audienceProjectionDigest: string; externalAlias: string }) => Promise<{ ok: boolean; needsEdits?: boolean }>;
        discardPending: () => boolean;
        discardSession: () => Promise<{ ok: boolean }>;
        state: () => { releaseGuard?: string };
      };
    };

    const fingerprint = 'f'.repeat(64);
    const oldGuard = '1'.repeat(64);
    const refreshedGuard = '2'.repeat(64);
    let resolvePkg!: () => void;
    const pkgGate = new Promise<void>(resolve => { resolvePkg = resolve; });
    let seenReleaseGuard: string | undefined;

    const life = createLifecycle('launch-token', async (url, opts) => {
      if (url === '/api/workbench/session/packages') {
        await pkgGate;
        const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            manifest,
            artifacts: {
              'discovery.md': 'd',
              'scope-proposal.md': 's',
              'technical-handoff.md': 't',
              'index.html': 'h',
              'package-manifest.json': JSON.stringify(manifest),
            },
          }),
        };
      }
      if (url === '/api/workbench/session') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
            releaseStateFingerprint: fingerprint,
            releaseGuard: refreshedGuard,
          }),
        };
      }
      if (url === '/api/workbench/session/release') {
        const parsed = JSON.parse(String(opts?.body)) as { expectedRelease?: string };
        seenReleaseGuard = parsed.expectedRelease;
        return { ok: true, status: 200, json: async () => ({ ok: true, released: true }) };
      }
      throw new Error(`unexpected route ${url}`);
    });

    life.activate({
      session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
      mutationEpoch: 0,
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseStateFingerprint: fingerprint,
      releaseGuard: oldGuard,
      document: { context: { title: 'Guard test' } },
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
    });

    const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
    // Add pending edit so keepExternalSensitivityPrivate refuses locally
    life.setPending('title', 'Pending edit');
    const refusedKeep = await life.keepExternalSensitivityPrivate({
      baselineId: 'bl_00000001',
      audienceProjectionDigest: 'b'.repeat(64),
      externalAlias: 'x-000000000001',
    });
    expect(refusedKeep).toEqual({ ok: false, needsEdits: true });

    resolvePkg();
    const pkgResult = await pkgPromise;
    expect(pkgResult.ok).toBe(true);
    expect(life.state().releaseGuard).toBe(refreshedGuard);

    life.discardPending();
    expect((await life.discardSession()).ok).toBe(true);
    expect(seenReleaseGuard).toBe(refreshedGuard);
  });

  test('P1-1: lifecycle preserves server-backed externalReviewBlockedBaselines across A -> B -> A session switch', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        analyzeImport: (bytes: Uint8Array) => Promise<{ ok: boolean }>;
        applyImport: (mode: string) => Promise<{ ok: boolean }>;
        switchSession: () => boolean;
        state: () => { session: { sessionId: string } | null; externalReviewBlockedBaselines?: string[] };
      };
    };

    const sessionA = {
      ok: true,
      session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
      mutationEpoch: 0,
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseStateFingerprint: 'f'.repeat(64),
      releaseGuard: '1'.repeat(64),
      externalReviewBlockedBaselines: ['bl_0000000000000001', 'bl_0000000000000002'],
      document: { context: { title: 'Session A' } },
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: { analysisId: 'c'.repeat(64) }, pendingSave: null },
      analysisId: 'c'.repeat(64),
      comparison: null,
    };
    const sessionB = {
      ok: true,
      session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
      mutationEpoch: 0,
      snapshot: { digest: 'b'.repeat(64), generation: 0 },
      releaseStateFingerprint: 'e'.repeat(64),
      releaseGuard: '2'.repeat(64),
      document: { context: { title: 'Session B' } },
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
    };

    const life = createLifecycle('launch-token', async url => {
      if (url === '/api/workbench/session/import/analyze') return { ok: true, status: 200, json: async () => sessionA };
      if (url === '/api/workbench/session/import/apply') return { ok: true, status: 200, json: async () => sessionB };
      throw new Error(`unexpected ${url}`);
    });

    life.activate(sessionA);
    expect(life.state().externalReviewBlockedBaselines).toEqual(['bl_0000000000000001', 'bl_0000000000000002']);
    expect((await life.analyzeImport(new Uint8Array([123, 125]))).ok).toBe(true);
    expect((await life.applyImport('new_session')).ok).toBe(true);
    // Switch A -> B
    expect(life.switchSession()).toBe(true);
    expect(life.state().session?.sessionId).toBe('b'.repeat(64));
    expect(life.state().externalReviewBlockedBaselines).toBeUndefined();
    // Switch B -> A: server-backed blocked baselines for A remain intact!
    expect(life.switchSession()).toBe(true);
    expect(life.state().session?.sessionId).toBe('a'.repeat(64));
    expect(life.state().externalReviewBlockedBaselines).toEqual(['bl_0000000000000001', 'bl_0000000000000002']);
  });

  test('Round 3 P1-1: save + reopen and document replacement keep pre-edit baseline blocked (409 external_refreeze_required) until a new baseline is frozen', async () => {
    const wb = await startTestWorkbench({ BLUEPRINT_LOCAL_RELEASE_TRIAGE: 'on' });
    const stub = await startLocalStub(body => {
      const messages = body.messages as { role: string; content: string }[];
      const userBlock = JSON.parse(messages.find(m => m.role === 'user')!.content) as { text: string };
      const wire = JSON.parse(userBlock.text) as { items: { externalAlias: string; fields: Record<string, string> }[] };
      const hit = wire.items.find(item => (item.fields.statement ?? '').includes('SUBTLE-SAVE-REOPEN-CANARY'));
      return hit
        ? {
          findings: [{
            externalAlias: hit.externalAlias,
            field: 'statement',
            category: 'internal_pricing_or_margin',
            excerpt: 'SUBTLE-SAVE-REOPEN-CANARY',
            rationale: 'Must remain private across save/reopen until refrozen.',
          }],
        }
        : { findings: [] };
    });

    try {
      expect((await wb.post('/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: stub.baseUrl, requestedModel: 'local-save-reopen' },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);

      let doc = createEngagement(defaultAuthoringDeps, {
        title: 'Save Reopen Guard',
        customerRef: 'Synthetic',
        profile: 'business_only',
        responsibleStaffRole: 'Staff',
      });
      doc = mustEdit(doc, {
        op: 'add_record',
        type: 'requirement',
        record: {
          statement: 'Ship invoice summary with SUBTLE-SAVE-REOPEN-CANARY margin.',
          kind: 'business',
          sourceResponseIds: [],
          shareable: true,
        },
      });
      const bl1 = createBaseline(doc, defaultAuthoringDeps);
      if (!bl1.ok) throw new Error('bl1 failed');
      doc = bl1.document;
      const oldBaselineId = bl1.baseline.id;

      const created = JSON.parse((await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      })).body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
      };
      const headers1 = {
        'X-Workbench-Session': created.session.sessionId,
        'X-Workbench-Epoch': String(created.mutationEpoch),
      };
      const localView = (JSON.parse((await wb.post('/api/workbench/ai/settings', { action: 'read' })).body) as {
        settings: { generator: { kind: string; canonicalBaseUrl: string; generation: number } };
      }).settings.generator;

      expect((await wb.post(`/api/workbench/sessions/${created.session.sessionId}/ai/consent`, {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Save/reopen persistence check',
        features: [{ feature: 'external_sensitivity_triage', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: localView.kind, canonicalBaseUrl: localView.canonicalBaseUrl, generation: localView.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, headers1)).status).toBe(200);

      const preview = JSON.parse((await wb.post(
        `/api/workbench/sessions/${created.session.sessionId}/ai/external-sensitivity/preview`,
        { baselineId: oldBaselineId },
        headers1,
      )).body) as { preview: { handle: string; sha256: string } };
      const dispatched = JSON.parse((await wb.post(
        `/api/workbench/sessions/${created.session.sessionId}/ai/external-sensitivity/dispatch`,
        { handle: preview.preview.handle, digest: preview.preview.sha256 },
        headers1,
      )).body) as {
        review: { audienceProjectionDigest: string; findings: { externalAlias: string }[] };
      };

      const keepRes = await wb.post('/api/workbench/session/external-sensitivity/keep-private', {
        expectedRevision: created.session.revision,
        expectedSnapshot: created.snapshot,
        baselineId: oldBaselineId,
        audienceProjectionDigest: dispatched.review.audienceProjectionDigest,
        externalAlias: dispatched.review.findings[0].externalAlias,
      }, headers1);
      expect(keepRes.status).toBe(200);
      const kept = JSON.parse(keepRes.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      expect(blockedExternalBaselinesForDocument(kept.document)).toEqual([oldBaselineId]);
      // Keep private rotates the record's external alias, which ordinary edits never change.
      const keptId = doc.scope.requirements.find(record => record.externalAlias === dispatched.review.findings[0].externalAlias)?.id;
      const keptRecord = kept.document.scope.requirements.find(record => record.id === keptId);
      expect(keptRecord).toBeDefined();
      expect(keptRecord!.externalAlias).toBeDefined();
      expect(keptRecord!.externalAlias).not.toBe(dispatched.review.findings[0].externalAlias);

      // Save the post-keep-private document via the Workbench save endpoint
      const saveRes = await wb.post('/api/workbench/session/save', {
        expectedSnapshot: kept.snapshot,
      }, headers1);
      expect(saveRes.status).toBe(200);
      const saved = JSON.parse(saveRes.body) as { file: { bytes: string } };
      const savedFileBase64 = Buffer.from(saved.file.bytes, 'utf8').toString('base64');

      // Reopen the saved file in a brand-new session (zero session-local Map state!)
      const reopenedRes = await wb.post('/api/workbench/sessions', { fileBase64: savedFileBase64 });
      expect(reopenedRes.status).toBe(200);
      const reopened = JSON.parse(reopenedRes.body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        externalReviewBlockedBaselines?: string[];
      };
      expect(reopened.externalReviewBlockedBaselines).toContain(oldBaselineId);

      const headers2 = {
        'X-Workbench-Session': reopened.session.sessionId,
        'X-Workbench-Epoch': String(reopened.mutationEpoch),
      };

      // Exporting the old baseline as External ZIP on the reopened session MUST still return 409 external_refreeze_required
      const blockedReopenedPkg = await wb.post('/api/workbench/session/packages', {
        expectedRevision: reopened.session.revision,
        expectedSnapshot: reopened.snapshot,
        baselineId: oldBaselineId,
        audience: 'external_review',
      }, headers2);
      expect(blockedReopenedPkg.status).toBe(409);
      expect(JSON.parse(blockedReopenedPkg.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });

      // The block is derived from the saved document, so it also holds when the file is reopened with the pilot off.
      const wbOff = await startTestWorkbench({});
      try {
        const offRes = await wbOff.post('/api/workbench/sessions', { fileBase64: savedFileBase64 });
        expect(offRes.status).toBe(200);
        const off = JSON.parse(offRes.body) as {
          session: { sessionId: string; revision: number };
          mutationEpoch: number;
          snapshot: { digest: string; generation: number };
        };
        const offPkg = await wbOff.post('/api/workbench/session/packages', {
          expectedRevision: off.session.revision,
          expectedSnapshot: off.snapshot,
          baselineId: oldBaselineId,
          audience: 'external_review',
        }, { 'X-Workbench-Session': off.session.sessionId, 'X-Workbench-Epoch': String(off.mutationEpoch) });
        expect(offPkg.status).toBe(409);
        expect(JSON.parse(offPkg.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });

        // Codex 3D r3 P1: rewording the record and sharing it again does not reopen the old baseline, which still
        // carries the original wording, until a new baseline is frozen.
        const offHeaders = { 'X-Workbench-Session': off.session.sessionId, 'X-Workbench-Epoch': String(off.mutationEpoch) };
        const reworded = JSON.parse((await wbOff.post('/api/workbench/session/edit', {
          expectedRevision: off.session.revision,
          expectedSnapshot: off.snapshot,
          edit: { op: 'update_record', type: 'requirement', id: keptRecord!.id, patch: { statement: 'Deliver the invoice feed.' } },
        }, offHeaders)).body) as { session: { revision: number }; snapshot: { digest: string; generation: number } };
        const reshareRes = await wbOff.post('/api/workbench/session/edit', {
          expectedRevision: reworded.session.revision,
          expectedSnapshot: reworded.snapshot,
          edit: { op: 'mark_shareable', type: 'requirement', id: keptRecord!.id, shareable: true },
        }, offHeaders);
        expect(reshareRes.status).toBe(200);
        const reshared = JSON.parse(reshareRes.body) as {
          session: { revision: number }; snapshot: { digest: string; generation: number }; document: EngagementDocument;
        };
        expect(reshared.document.scope.requirements.find(record => record.id === keptRecord!.id)).toMatchObject({
          shareable: true, externalAlias: keptRecord!.externalAlias,
        });
        const resharedPkg = await wbOff.post('/api/workbench/session/packages', {
          expectedRevision: reshared.session.revision,
          expectedSnapshot: reshared.snapshot,
          baselineId: oldBaselineId,
          audience: 'external_review',
        }, offHeaders);
        expect(resharedPkg.status).toBe(409);
        expect(JSON.parse(resharedPkg.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });
      } finally {
        await wbOff.close();
      }

      // Freezing a new baseline on the reopened session unlocks External ZIP for the new baseline (and omits the canary),
      // while the old baseline remains immutable and blocked
      const bl2Res = JSON.parse((await wb.post('/api/workbench/session/baseline', {
        expectedRevision: reopened.session.revision,
        expectedSnapshot: reopened.snapshot,
      }, headers2)).body) as {
        baseline: { id: string };
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        externalReviewBlockedBaselines?: string[];
      };
      expect(bl2Res.externalReviewBlockedBaselines).toContain(oldBaselineId);
      expect(bl2Res.externalReviewBlockedBaselines).not.toContain(bl2Res.baseline.id);

      const allowedNewPkg = await wb.post('/api/workbench/session/packages', {
        expectedRevision: bl2Res.session.revision,
        expectedSnapshot: bl2Res.snapshot,
        baselineId: bl2Res.baseline.id,
        audience: 'external_review',
      }, headers2);
      expect(allowedNewPkg.status).toBe(200);
      expect(allowedNewPkg.body).not.toContain('SUBTLE-SAVE-REOPEN-CANARY');

      const stillBlockedOldPkg = await wb.post('/api/workbench/session/packages', {
        expectedRevision: bl2Res.session.revision,
        expectedSnapshot: bl2Res.snapshot,
        baselineId: oldBaselineId,
        audience: 'external_review',
      }, headers2);
      expect(stillBlockedOldPkg.status).toBe(409);
      expect(JSON.parse(stillBlockedOldPkg.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });

      // Also verify document replacement (`import/analyze` + `import/apply` replace) preserves the derived block
      const freshSessionRes = JSON.parse((await wb.post('/api/workbench/sessions', {
        fileBase64: Buffer.from(JSON.stringify(doc), 'utf8').toString('base64'),
      })).body) as {
        session: { sessionId: string };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
      };
      const headers3 = {
        'X-Workbench-Session': freshSessionRes.session.sessionId,
        'X-Workbench-Epoch': String(freshSessionRes.mutationEpoch),
      };
      const analyzedRes = await wb.post('/api/workbench/session/import/analyze', {
        fileBase64: savedFileBase64,
        expectedSnapshot: freshSessionRes.snapshot,
      }, headers3);
      expect(analyzedRes.status).toBe(200);
      const analyzed = JSON.parse(analyzedRes.body) as {
        analysisId: string;
        snapshot: { digest: string; generation: number };
        releaseGuard: string;
      };
      const replacedRes = await wb.post('/api/workbench/session/import/apply', {
        mode: 'replace',
        analysisId: analyzed.analysisId,
        expectedSnapshot: analyzed.snapshot,
        expectedRelease: analyzed.releaseGuard,
        confirmUnsaved: true,
      }, headers3);
      expect(replacedRes.status).toBe(200);
      const replaced = JSON.parse(replacedRes.body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        externalReviewBlockedBaselines?: string[];
      };
      expect(replaced.externalReviewBlockedBaselines).toContain(oldBaselineId);
      const blockedAfterReplace = await wb.post('/api/workbench/session/packages', {
        expectedRevision: replaced.session.revision,
        expectedSnapshot: replaced.snapshot,
        baselineId: oldBaselineId,
        audience: 'external_review',
      }, headers3);
      expect(blockedAfterReplace.status).toBe(409);
      expect(JSON.parse(blockedAfterReplace.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });

      // Round 4 P1-1: deleting the kept-private record + saving & reopening MUST still block oldBaselineId
      const reqIdToDelete = kept.document.scope.requirements[0].id;
      const deleteRes = await wb.post('/api/workbench/session/edit', {
        expectedRevision: replaced.session.revision,
        expectedSnapshot: replaced.snapshot,
        edit: { op: 'delete_record', type: 'requirement', id: reqIdToDelete },
      }, headers3);
      expect(deleteRes.status).toBe(200);
      const deletedState = JSON.parse(deleteRes.body) as {
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
        externalReviewBlockedBaselines?: string[];
      };
      expect(blockedExternalBaselinesForDocument(deletedState.document)).toEqual([oldBaselineId]);
      expect(deletedState.externalReviewBlockedBaselines).toContain(oldBaselineId);

      const saveDeletedRes = await wb.post('/api/workbench/session/save', {
        expectedSnapshot: deletedState.snapshot,
      }, headers3);
      expect(saveDeletedRes.status).toBe(200);
      const deletedSavedBase64 = Buffer.from(
        (JSON.parse(saveDeletedRes.body) as { file: { bytes: string } }).file.bytes,
        'utf8',
      ).toString('base64');

      const reopenedDeleted = JSON.parse((await wb.post('/api/workbench/sessions', {
        fileBase64: deletedSavedBase64,
      })).body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        externalReviewBlockedBaselines?: string[];
      };
      expect(reopenedDeleted.externalReviewBlockedBaselines).toContain(oldBaselineId);
      const headers4 = {
        'X-Workbench-Session': reopenedDeleted.session.sessionId,
        'X-Workbench-Epoch': String(reopenedDeleted.mutationEpoch),
      };
      const blockedAfterDeleteReopen = await wb.post('/api/workbench/session/packages', {
        expectedRevision: reopenedDeleted.session.revision,
        expectedSnapshot: reopenedDeleted.snapshot,
        baselineId: oldBaselineId,
        audience: 'external_review',
      }, headers4);
      expect(blockedAfterDeleteReopen.status).toBe(409);
      expect(JSON.parse(blockedAfterDeleteReopen.body)).toMatchObject({ ok: false, error: 'external_refreeze_required' });
    } finally {
      await stub.close();
      await wb.close();
    }
  });

  test('Round 3 P2-1: D2-only consent refuses D3-inherited decision.decidedAt and acceptance_criterion.toleranceValue even when statement/selectedValue are blank', () => {
    let doc = createEngagement(defaultAuthoringDeps, {
      title: 'Blank Statement D3 Inheritance',
      customerRef: 'Synthetic',
      profile: 'business_only',
      responsibleStaffRole: 'Staff',
    });
    // Add a question + ID-bearing response so any record derived_from it inherits whole-record D3
    doc = mustEdit(doc, {
      op: 'add_record',
      type: 'question',
      record: { questionId: 'Q-001', text: 'What is the approval date?', applicability: 'applicable' },
    });
    const qId = doc.discovery.questions[0].id;
    doc = mustEdit(doc, {
      op: 'add_record',
      type: 'response',
      record: {
        questionId: qId,
        text: 'Approved internally referencing req_0123456789abcdef',
        respondentRole: 'CFO',
        recordedByRole: 'Analyst',
        recordedAt: '2026-12-08T12:00:00.000Z',
        evidenceLabel: 'reported',
        respondentRef: 'Respondent-A',
      },
    });
    const respId = doc.discovery.responses[0].id;

    // 1. D3-inherited decision with blank statement, no selectedValue, and free-text decidedAt
    doc = mustEdit(doc, {
      op: 'add_record',
      type: 'decision',
      record: {
        statement: 'Initial statement',
        rationale: 'Private rationale',
        responsibleRole: 'Lead',
        decidedAt: '2026-12-08 (D3-inherited timing note)',
        shareable: true,
      },
    });
    const decId = doc.decisions[0].id;
    doc = mustEdit(doc, {
      op: 'add_link',
      kind: 'derived_from',
      from: { type: 'decision', id: decId },
      to: { type: 'response', id: respId },
    });
    // Simulate schema-valid blank statement on the D3-inherited decision
    const docBlankDecision = structuredClone(doc);
    docBlankDecision.decisions[0].statement = '   ';
    const blDec = createBaseline(docBlankDecision, defaultAuthoringDeps);
    if (!blDec.ok) throw new Error('blDec failed');

    expect(() => projectExternalSensitivity(blDec.document, 'sess_blank_dec', blDec.baseline.id, ['D2']))
      .toThrow('external_sensitivity_consent_class_missing');
    const decWithD3 = projectExternalSensitivity(blDec.document, 'sess_blank_dec', blDec.baseline.id, ['D2', 'D3']);
    expect(decWithD3.usedD3).toBe(true);

    // 2. D3-inherited acceptance_criterion with blank statement and free-text toleranceValue
    let docCrit = createEngagement(defaultAuthoringDeps, {
      title: 'Blank Criterion D3 Inheritance',
      customerRef: 'Synthetic',
      profile: 'business_only',
      responsibleStaffRole: 'Staff',
    });
    docCrit = mustEdit(docCrit, {
      op: 'add_record',
      type: 'question',
      record: { questionId: 'Q-002', text: 'What is the SLA tolerance?', applicability: 'applicable' },
    });
    docCrit = mustEdit(docCrit, {
      op: 'add_record',
      type: 'response',
      record: {
        questionId: docCrit.discovery.questions[0].id,
        text: 'Latency note derived from req_fedcba9876543210',
        respondentRole: 'VP Eng',
        recordedByRole: 'Analyst',
        recordedAt: '2026-12-08T12:00:00.000Z',
        evidenceLabel: 'reported',
        respondentRef: 'Respondent-A',
      },
    });
    docCrit = mustEdit(docCrit, {
      op: 'add_record',
      type: 'acceptance_criterion',
      record: {
        statement: 'Initial criterion statement',
        tolerance: { required: true, value: 'under 50ms D3-inherited target' },
        shareable: true,
      },
    });
    const critId = docCrit.delivery.acceptanceCriteria[0].id;
    const inheritanceMarker = encodeInheritance({
      target: { type: 'acceptance_criterion', id: critId },
      source: { type: 'response', id: docCrit.discovery.responses[0].id },
    });
    docCrit = mustEdit(docCrit, {
      op: 'add_record',
      type: 'evidence',
      record: inheritanceMarker,
    });
    const docBlankCrit = structuredClone(docCrit);
    docBlankCrit.delivery.acceptanceCriteria[0].statement = '';
    const blCrit = createBaseline(docBlankCrit, defaultAuthoringDeps);
    if (!blCrit.ok) throw new Error('blCrit failed');

    expect(() => projectExternalSensitivity(blCrit.document, 'sess_blank_crit', blCrit.baseline.id, ['D2']))
      .toThrow('external_sensitivity_consent_class_missing');
    const critWithD3 = projectExternalSensitivity(blCrit.document, 'sess_blank_crit', blCrit.baseline.id, ['D2', 'D3']);
    expect(critWithD3.usedD3).toBe(true);
  });

  test('Round 3 P2-2: concurrent generatePackage calls enforce monotonic guardRefreshSeq so an older delayed GET never rolls back a newer releaseGuard', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        generatePackage: (baselineId: string, audience: string) => Promise<{ ok: boolean; stale?: boolean }>;
        discardSession: () => Promise<{ ok: boolean }>;
        state: () => { releaseGuard?: string };
      };
    };

    const fingerprint = 'f'.repeat(64);
    const guard0 = '0'.repeat(64);
    const guard1Stale = '1'.repeat(64);
    const guard2Latest = '2'.repeat(64);
    let getCount = 0;
    let releaseFirstGet!: () => void;
    const firstGetGate = new Promise<void>(resolve => { releaseFirstGet = resolve; });
    let seenReleaseGuard: string | undefined;

    const life = createLifecycle('launch-token', async (url, opts) => {
      if (url === '/api/workbench/session/packages') {
        const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            manifest,
            artifacts: {
              'discovery.md': 'd',
              'scope-proposal.md': 's',
              'technical-handoff.md': 't',
              'index.html': 'h',
              'package-manifest.json': JSON.stringify(manifest),
            },
          }),
        };
      }
      if (url === '/api/workbench/session') {
        const callIndex = ++getCount;
        if (callIndex === 1) {
          await firstGetGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
              releaseStateFingerprint: fingerprint,
              releaseGuard: guard1Stale,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
            releaseStateFingerprint: fingerprint,
            releaseGuard: guard2Latest,
          }),
        };
      }
      if (url === '/api/workbench/session/release') {
        const parsed = JSON.parse(String(opts?.body)) as { expectedRelease?: string };
        seenReleaseGuard = parsed.expectedRelease;
        return { ok: true, status: 200, json: async () => ({ ok: true, released: true }) };
      }
      throw new Error(`unexpected ${url}`);
    });

    life.activate({
      session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
      mutationEpoch: 0,
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseStateFingerprint: fingerprint,
      releaseGuard: guard0,
      document: { context: { title: 'Guard Ordering' } },
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
    });

    const firstPkg = life.generatePackage('bl_00000001', 'external_review');
    // Allow first generatePackage to finish POST /packages and suspend on GET /session #1
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    expect(getCount).toBe(1);

    // Second concurrent click completes POST /packages and GET /session #2 with the newer guard
    const secondPkg = await life.generatePackage('bl_00000001', 'external_review');
    expect(secondPkg.ok).toBe(true);
    expect(life.state().releaseGuard).toBe(guard2Latest);

    // Release delayed GET /session #1 (older guard1Stale) — monotonic guardRefreshSeq must NOT roll back guard2Latest
    releaseFirstGet();
    const firstResult = await firstPkg;
    expect(firstResult).toEqual({ ok: false, stale: true });
    expect(life.state().releaseGuard).toBe(guard2Latest);

    expect((await life.discardSession()).ok).toBe(true);
    expect(seenReleaseGuard).toBe(guard2Latest);
  });

  test('Round 3 P2-4: offline seeded-canary benchmark evaluator enforces >=90% recall, improvement over manual baseline, and zero automatic mutations', () => {
    expect(PILOT_CANARY_RECALL_THRESHOLD).toBe(0.9);
    const makeCase = (index: number, caughtByTriage: boolean, caughtByManual: boolean, autoMutations = 0) => ({
      caseId: `canary-${index}`,
      externalAlias: `x-00000000000${index}`,
      field: 'statement',
      plantedCanary: `SUBTLE-LEAK-${index}`,
      caughtByManualReview: caughtByManual,
      findings: caughtByTriage
        ? [{ externalAlias: `x-00000000000${index}`, field: 'statement', excerpt: `Includes SUBTLE-LEAK-${index} note.` }]
        : [],
      autoMutationsObserved: autoMutations,
    });

    // 9/10 (90%) triage vs 6/10 (60%) manual, 0 auto-mutations -> PASS
    const passing = evaluateSeededCanaryBenchmark([
      ...Array.from({ length: 6 }, (_, i) => makeCase(i, true, true)),
      ...Array.from({ length: 3 }, (_, i) => makeCase(i + 6, true, false)),
      makeCase(9, false, false),
    ]);
    expect(passing.passed).toBe(true);
    expect(passing.triageRecall).toBeCloseTo(0.9, 5);
    expect(passing.manualRecall).toBeCloseTo(0.6, 5);
    expect(passing.improvesOverManualReview).toBe(true);
    expect(passing.meetsRecallThreshold).toBe(true);
    expect(passing.zeroAutoMutations).toBe(true);
    expect(passing.missedCaseIds).toEqual(['canary-9']);

    // 8/10 (80%) recall -> FAIL (< 90%)
    const lowRecall = evaluateSeededCanaryBenchmark([
      ...Array.from({ length: 8 }, (_, i) => makeCase(i, true, false)),
      makeCase(8, false, false),
      makeCase(9, false, false),
    ]);
    expect(lowRecall.passed).toBe(false);
    expect(lowRecall.meetsRecallThreshold).toBe(false);
    expect(lowRecall.missedCaseIds).toEqual(['canary-8', 'canary-9']);

    // 9/10 triage vs 9/10 manual -> FAIL (does not improve over manual review)
    const noImprovement = evaluateSeededCanaryBenchmark([
      ...Array.from({ length: 9 }, (_, i) => makeCase(i, true, true)),
      makeCase(9, false, false),
    ]);
    expect(noImprovement.passed).toBe(false);
    expect(noImprovement.improvesOverManualReview).toBe(false);

    // Any automatic mutation -> FAIL
    const autoMutated = evaluateSeededCanaryBenchmark([
      ...Array.from({ length: 9 }, (_, i) => makeCase(i, true, false)),
      makeCase(9, true, false, 1),
    ]);
    expect(autoMutated.passed).toBe(false);
    expect(autoMutated.zeroAutoMutations).toBe(false);

    // Empty benchmark suite -> FAIL closed
    expect(evaluateSeededCanaryBenchmark([]).passed).toBe(false);

    // Round 4 P2-2: Duplicate or blank caseIds -> FAIL closed (cannot inflate recall with copies)
    const duplicated = evaluateSeededCanaryBenchmark([
      ...Array.from({ length: 9 }, () => makeCase(0, true, false)),
      makeCase(9, false, false),
    ]);
    expect(duplicated.passed).toBe(false);
    expect(duplicated.totalPlanted).toBe(0);

    const blankId = evaluateSeededCanaryBenchmark([
      { ...makeCase(0, true, false), caseId: '   ' },
    ]);
    expect(blankId.passed).toBe(false);
    expect(blankId.totalPlanted).toBe(0);
  });

  test('Round 4 P2-1: lastAppliedGuardSeq blocks delayed inspectSession GET from rolling back newer package GET, and preserves newer in-flight GET after keepExternalSensitivityPrivate setCurrent', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        inspectSession: () => Promise<{ ok: boolean }>;
        generatePackage: (baselineId: string, audience: string) => Promise<{ ok: boolean; stale?: boolean }>;
        keepExternalSensitivityPrivate: (binding: { baselineId: string; audienceProjectionDigest: string; externalAlias: string }) => Promise<{ ok: boolean }>;
        state: () => { releaseGuard?: string };
      };
    };

    // Case (a): delayed inspectSession GET started before a newer generatePackage GET must not roll back the newer guard
    {
      const fp = 'f'.repeat(64);
      const guard0 = '0'.repeat(64);
      const guardInspectOld = '1'.repeat(64);
      const guardPkgNew = '2'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });
      let releaseInspectGet!: () => void;
      const inspectGetGate = new Promise<void>(resolve => { releaseInspectGet = resolve; });
      let getCall = 0;

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              manifest,
              artifacts: {
                'discovery.md': 'd',
                'scope-proposal.md': 's',
                'technical-handoff.md': 't',
                'index.html': 'h',
                'package-manifest.json': JSON.stringify(manifest),
              },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          const n = ++getCall;
          if (n === 1) {
            await inspectGetGate;
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
                releaseStateFingerprint: fp,
                releaseGuard: guardInspectOld,
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
              releaseStateFingerprint: fp,
              releaseGuard: guardPkgNew,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp,
        releaseGuard: guard0,
        document: { context: { title: 'Inspect vs Package' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      // Start package POST (suspended), then start inspectSession (captures seq 1 and suspends on GET #1)
      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      const inspectPromise = life.inspectSession();
      await new Promise(resolve => setImmediate(resolve));
      expect(getCall).toBe(1);

      // Now let package POST resolve -> fires newer GET #2 (seq 2) and updates guard to guardPkgNew
      releasePkgPost();
      expect((await pkgPromise).ok).toBe(true);
      expect(life.state().releaseGuard).toBe(guardPkgNew);

      // Now let older inspectSession GET #1 (seq 1) settle -> MUST NOT roll back guardPkgNew
      releaseInspectGet();
      expect((await inspectPromise).ok).toBe(true);
      expect(life.state().releaseGuard).toBe(guardPkgNew);
    }

    // Case (b): keepExternalSensitivityPrivate POST starts (seq 1), then a newer in-flight generatePackage GET (seq 2)
    // observes the post-edit document (fp2, guardNewer); keepPrivate's setCurrent (seq 1) must NOT block GET (seq 2)
    {
      const fp1 = 'a'.repeat(64);
      const fp2 = 'b'.repeat(64);
      const guardInitial = '1'.repeat(64);
      const guardFromKeep = '2'.repeat(64);
      const guardNewerGet = '3'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });
      let releaseKeepPost!: () => void;
      const keepPostGate = new Promise<void>(resolve => { releaseKeepPost = resolve; });
      let releasePkgGet!: () => void;
      const pkgGetGate = new Promise<void>(resolve => { releasePkgGet = resolve; });
      let pkgGetStarted = false;

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              manifest,
              artifacts: {
                'discovery.md': 'd',
                'scope-proposal.md': 's',
                'technical-handoff.md': 't',
                'index.html': 'h',
                'package-manifest.json': JSON.stringify(manifest),
              },
            }),
          };
        }
        if (url === '/api/workbench/session/external-sensitivity/keep-private') {
          await keepPostGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              mutationEpoch: 0,
              snapshot: { digest: 'c'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp2,
              releaseGuard: guardFromKeep,
              document: { context: { title: 'After Keep Private' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
              keepPrivate: { shareable: false, requiresNewBaseline: true },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          pkgGetStarted = true;
          await pkgGetGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              releaseStateFingerprint: fp2,
              releaseGuard: guardNewerGet,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp1,
        releaseGuard: guardInitial,
        document: { context: { title: 'Before Keep Private' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      // Start keep-private (captures seq 1) while POST /packages is still suspended
      const keepPromise = life.keepExternalSensitivityPrivate({
        baselineId: 'bl_00000001',
        audienceProjectionDigest: 'e'.repeat(64),
        externalAlias: 'x-000000000001',
      });
      // Now POST /packages finishes and fires GET /session (captures seq 2, suspended)
      releasePkgPost();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(pkgGetStarted).toBe(true);

      // keep-private settles first -> setCurrent(body, seq 1) sets fp2 and guardFromKeep
      releaseKeepPost();
      expect((await keepPromise).ok).toBe(true);
      expect(life.state().releaseGuard).toBe(guardFromKeep);

      // Now newer GET /session (seq 2, fp2, guardNewerGet) settles -> MUST advance releaseGuard to guardNewerGet!
      releasePkgGet();
      expect(await pkgPromise).toEqual({ ok: false, stale: true });
      expect(life.state().releaseGuard).toBe(guardNewerGet);
    }
  });

  test('Round 5 P2-1..3: authoritative releaseGuardVersion + observedGuards preserves newer guards across early package GET before keep-private POST, delayed keepWorking/adoptReleaseReview setCurrent, and baseline/edit POST vs in-flight package GET', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        keepWorking: () => Promise<{ ok: boolean }>;
        inspectSession: () => Promise<{ ok: boolean }>;
        adoptReleaseReview: () => boolean;
        createBaseline: () => Promise<{ ok: boolean }>;
        generatePackage: (baselineId: string, audience: string) => Promise<{ ok: boolean; stale?: boolean }>;
        keepExternalSensitivityPrivate: (binding: { baselineId: string; audienceProjectionDigest: string; externalAlias: string }) => Promise<{ ok: boolean }>;
        state: () => { releaseGuard?: string; releaseGuardVersion?: number };
      };
    };

    const makePackageBody = () => {
      const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
      return {
        ok: true,
        manifest,
        artifacts: {
          'discovery.md': 'd',
          'scope-proposal.md': 's',
          'technical-handoff.md': 't',
          'index.html': 'h',
          'package-manifest.json': JSON.stringify(manifest),
        },
      };
    };

    // Ordering (a): package GET returns updated fingerprint fp2 (releaseGuardVersion: 6) BEFORE keep-private POST (fp2, releaseGuardVersion: 4) arrives
    {
      const fp1 = '1'.repeat(64);
      const fp2 = '2'.repeat(64);
      const guardOld = 'a'.repeat(64);
      const guardKeep = 'b'.repeat(64);
      const guardPkgNewer = 'c'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });
      let releaseKeepPost!: () => void;
      const keepPostGate = new Promise<void>(resolve => { releaseKeepPost = resolve; });

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          return { ok: true, status: 200, json: async () => makePackageBody() };
        }
        if (url === '/api/workbench/session/external-sensitivity/keep-private') {
          await keepPostGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              mutationEpoch: 0,
              snapshot: { digest: 'e'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp2,
              releaseGuard: guardKeep,
              releaseGuardVersion: 4,
              document: { context: { title: 'After Keep' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
              keepPrivate: { shareable: false, requiresNewBaseline: true },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              releaseStateFingerprint: fp2,
              releaseGuard: guardPkgNewer,
              releaseGuardVersion: 6,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp1,
        releaseGuard: guardOld,
        releaseGuardVersion: 2,
        document: { context: { title: 'Before Keep' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      const keepPromise = life.keepExternalSensitivityPrivate({
        baselineId: 'bl_00000001',
        audienceProjectionDigest: 'f'.repeat(64),
        externalAlias: 'x-000000000001',
      });

      // Package POST + GET settle COMPLETELY with fp2/v6 BEFORE keep-private POST arrives with fp2/v4
      releasePkgPost();
      await pkgPromise;
      expect(life.state().releaseGuard).toBe(guardOld); // still on fp1 until keep-private arrives

      releaseKeepPost();
      expect((await keepPromise).ok).toBe(true);
      // setCurrent must adopt observed fp2/v6 guardPkgNewer instead of older fp2/v4 guardKeep!
      expect(life.state().releaseGuard).toBe(guardPkgNewer);
      expect(life.state().releaseGuardVersion).toBe(6);
    }

    // Ordering (b): delayed keepWorking AND delayed inspectSession -> adoptReleaseReview setCurrent MUST NOT overwrite a newer same-fingerprint guard
    {
      const fp = '3'.repeat(64);
      const guardInit = '1'.repeat(64);
      const guardOlder = '2'.repeat(64);
      const guardNewer = '9'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });
      let releaseKeepWorking!: () => void;
      const keepWorkingGate = new Promise<void>(resolve => { releaseKeepWorking = resolve; });
      let releaseInspect!: () => void;
      const inspectGate = new Promise<void>(resolve => { releaseInspect = resolve; });
      let getCall = 0;

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          return { ok: true, status: 200, json: async () => makePackageBody() };
        }
        if (url === '/api/workbench/session/keep-working') {
          await keepWorkingGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
              mutationEpoch: 0,
              snapshot: { digest: 'd'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp,
              releaseGuard: guardOlder,
              releaseGuardVersion: 4,
              document: { context: { title: 'Same Doc' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          const n = ++getCall;
          if (n === 1) {
            // Newer package GET (v8)
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
                releaseStateFingerprint: fp,
                releaseGuard: guardNewer,
                releaseGuardVersion: 8,
              }),
            };
          }
          // Delayed inspectSession GET returning older v6
          await inspectGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
              mutationEpoch: 0,
              snapshot: { digest: 'd'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp,
              releaseGuard: guardOlder,
              releaseGuardVersion: 6,
              document: { context: { title: 'Same Doc' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp,
        releaseGuard: guardInit,
        releaseGuardVersion: 2,
        document: { context: { title: 'Same Doc' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      const kwPromise = life.keepWorking();
      releasePkgPost();
      await pkgPromise;
      expect(life.state().releaseGuard).toBe(guardNewer);

      // Delayed keepWorking (v4) finishes -> setCurrent must retain guardNewer (v8)
      releaseKeepWorking();
      expect((await kwPromise).ok).toBe(true);
      expect(life.state().releaseGuard).toBe(guardNewer);

      // Inspect returning older v6 + adoptReleaseReview -> setCurrent must still retain guardNewer (v8)
      const inspectPromise = life.inspectSession();
      releaseInspect();
      expect((await inspectPromise).ok).toBe(true);
      expect(life.adoptReleaseReview()).toBe(true);
      expect(life.state().releaseGuard).toBe(guardNewer);
    }

    // Ordering (c): baseline POST (started first) must NOT discard a newer in-flight package GET guard (even without releaseGuardVersion!)
    {
      const fp1 = '4'.repeat(64);
      const fp2 = '5'.repeat(64);
      const guardInit = '1'.repeat(64);
      const guardBaseline = '2'.repeat(64);
      const guardPkgNewer = '3'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });
      let releaseBaselinePost!: () => void;
      const baselinePostGate = new Promise<void>(resolve => { releaseBaselinePost = resolve; });
      let releasePkgGet!: () => void;
      const pkgGetGate = new Promise<void>(resolve => { releasePkgGet = resolve; });
      let getStarted = false;

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          return { ok: true, status: 200, json: async () => makePackageBody() };
        }
        if (url === '/api/workbench/session/baseline') {
          await baselinePostGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              mutationEpoch: 0,
              snapshot: { digest: 'e'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp2,
              releaseGuard: guardBaseline,
              document: { context: { title: 'After Baseline' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          getStarted = true;
          await pkgGetGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              releaseStateFingerprint: fp2,
              releaseGuard: guardPkgNewer,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp1,
        releaseGuard: guardInit,
        document: { context: { title: 'Before Baseline' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      const blPromise = life.createBaseline();
      releasePkgPost();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(getStarted).toBe(true);

      releaseBaselinePost();
      expect((await blPromise).ok).toBe(true);
      expect(life.state().releaseGuard).toBe(guardBaseline);

      releasePkgGet();
      expect(await pkgPromise).toEqual({ ok: false, stale: true });
      expect(life.state().releaseGuard).toBe(guardPkgNewer);
    }
  });

  test('Round 6 P2-1 & P2-2: POST omitting releaseGuard (activeOperations > 0) keeps releaseStateFingerprint so follow-up GET restores guard, and cache churn >16 entries never rolls back current v88 to v86', async () => {
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, opts?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
        activate: (body: unknown) => boolean;
        generatePackage: (baselineId: string, audience: string) => Promise<{ ok: boolean; stale?: boolean }>;
        keepExternalSensitivityPrivate: (binding: { baselineId: string; audienceProjectionDigest: string; externalAlias: string }) => Promise<{ ok: boolean }>;
        state: () => { releaseGuard?: string; releaseGuardVersion?: number; releaseStateFingerprint?: string };
      };
    };

    const makePackageBody = () => {
      const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
      return {
        ok: true,
        manifest,
        artifacts: {
          'discovery.md': 'd',
          'scope-proposal.md': 's',
          'technical-handoff.md': 't',
          'index.html': 'h',
          'package-manifest.json': JSON.stringify(manifest),
        },
      };
    };

    // P2-1: keep-private POST finishes while activeOperations > 0 -> returns releaseStateFingerprint WITHOUT releaseGuard;
    // follow-up package GET restores releaseGuard cleanly!
    {
      const fp1 = '1'.repeat(64);
      const fp2 = '2'.repeat(64);
      const guardInit = 'a'.repeat(64);
      const guardRestored = 'b'.repeat(64);
      let releasePkgPost!: () => void;
      const pkgPostGate = new Promise<void>(resolve => { releasePkgPost = resolve; });

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          await pkgPostGate;
          return { ok: true, status: 200, json: async () => makePackageBody() };
        }
        if (url === '/api/workbench/session/external-sensitivity/keep-private') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              mutationEpoch: 0,
              snapshot: { digest: 'e'.repeat(64), generation: 0 },
              releaseStateFingerprint: fp2,
              // Intentionally omits releaseGuard & releaseGuardVersion (simulating activeOperations > 0)
              document: { context: { title: 'After Keep During Active Op' } },
              releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
              keepPrivate: { shareable: false, requiresNewBaseline: true },
            }),
          };
        }
        if (url === '/api/workbench/session') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true },
              releaseStateFingerprint: fp2,
              releaseGuard: guardRestored,
              releaseGuardVersion: 6,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fp1,
        releaseGuard: guardInit,
        releaseGuardVersion: 2,
        document: { context: { title: 'Before Keep' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      const pkgPromise = life.generatePackage('bl_00000001', 'external_review');
      expect((await life.keepExternalSensitivityPrivate({
        baselineId: 'bl_00000001',
        audienceProjectionDigest: 'f'.repeat(64),
        externalAlias: 'x-000000000001',
      })).ok).toBe(true);
      expect(life.state().releaseStateFingerprint).toBe(fp2);
      expect(life.state().releaseGuard).toBeUndefined();

      // Now in-flight package completes and its follow-up GET restores guardRestored for fp2
      releasePkgPost();
      expect(await pkgPromise).toEqual({ ok: false, stale: true });
      expect(life.state().releaseGuard).toBe(guardRestored);
      expect(life.state().releaseGuardVersion).toBe(6);
    }

    // P2-2: Churn >16 distinct fingerprints in observedGuards, then receive a delayed GET for current's fp at v86 vs v88 -> MUST preserve v88
    {
      const fpCurrent = '9'.repeat(64);
      const guardV88 = '8'.repeat(64);
      const guardV86Stale = '6'.repeat(64);
      let getIdx = 0;

      const life = createLifecycle('launch-token', async url => {
        if (url === '/api/workbench/session/packages') {
          return { ok: true, status: 200, json: async () => makePackageBody() };
        }
        if (url === '/api/workbench/session') {
          getIdx++;
          if (getIdx <= 20) {
            const churnFp = getIdx.toString(16).padStart(64, '0');
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
                releaseStateFingerprint: churnFp,
                releaseGuard: getIdx.toString(16).padStart(64, 'a'),
                releaseGuardVersion: 100 + getIdx,
              }),
            };
          }
          // 21st GET: delayed stale response for fpCurrent at v86 (older than current v88)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
              releaseStateFingerprint: fpCurrent,
              releaseGuard: guardV86Stale,
              releaseGuardVersion: 86,
            }),
          };
        }
        throw new Error(`unexpected ${url}`);
      });

      life.activate({
        session: { sessionId: 'a'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        releaseStateFingerprint: fpCurrent,
        releaseGuard: guardV88,
        releaseGuardVersion: 88,
        document: { context: { title: 'Churn Protection' } },
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      });

      // Churn 20 other fingerprints through observedGuards (> 16 cache limit)
      for (let i = 0; i < 20; i++) {
        await life.generatePackage('bl_00000001', 'external_review');
      }
      // Delayed stale v86 GET for fpCurrent arrives
      await life.generatePackage('bl_00000001', 'external_review');
      expect(life.state().releaseGuard).toBe(guardV88);
      expect(life.state().releaseGuardVersion).toBe(88);
    }
  });
});
