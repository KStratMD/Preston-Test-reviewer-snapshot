import './isolatedListenerHome';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
  CONTRADICTION_RUBRIC_DIGEST,
  CONTRADICTION_RUBRIC_VERSION,
  CONTRADICTION_SCREEN_FLAG,
  createContradictionCalibrationRegistry,
  type ContradictionCalibrationRegistry,
} from '../../../../src/blueprint/discovery/contradictions';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { commitAiCandidate } from '../../../../src/blueprint/workbench/aiCandidate';
import { checkConsistency } from '../../../../src/blueprint/workbench/aiConsistency';
import { createWorkbenchAiHost, type ValidatedCapability } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { ComputeRunner } from '../../../../src/blueprint/workbench/compute';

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

function calibratedRegistryFor(entries: Array<{ provider: string; endpoint: string; expectedServingModel: string }>): ContradictionCalibrationRegistry {
  const manifest = {
    schemaVersion: 1,
    entries: entries.map(entry => ({
      ...entry,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      datasetDigest: 'a'.repeat(64),
      reportDigest: 'b'.repeat(64),
      precision: 0.85,
      conflictRecall: 0.85,
      baselineConflictRecall: 0.75,
      reopenedRate: 0.05,
      baselineReopenedRate: 0.10,
      truePositives: 17,
      trapCount: 6,
      trapRejectionRate: 1.0,
      passed: true,
    })),
  };
  const rawBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const expectedSha256 = createHash('sha256').update(rawBytes).digest('hex');
  return createContradictionCalibrationRegistry({ rawBytes, expectedSha256 });
}

function call(
  port: number,
  route: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; json: Record<string, unknown> | null }> {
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
          Origin: `http://127.0.0.1:${port}`,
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
      res.on('end', () => {
        let json: Record<string, unknown> | null = null;
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch { /* non-JSON (HTML) */ }
        resolve({ status: res.statusCode ?? 0, body: text, json });
      });
    });
    req.setTimeout(5_000, () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function startHarness(
  env: NodeJS.ProcessEnv = {},
  options: { contradictionCalibration?: ContradictionCalibrationRegistry } = {},
) {
  const prefDir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3b-pref-'));
  const launchToken = randomBytes(32).toString('hex');
  const store = new SessionStore();
  const validations: ValidatedCapability[] = [];
  const host = createWorkbenchAiHost({
    store,
    launchToken,
    diagnosticsSafe: true,
    preferencesDirectory: prefDir,
    environment: env,
    observeValidation: result => validations.push(result),
    ...(options.contradictionCalibration ? { contradictionCalibration: options.contradictionCalibration } : {}),
  });
  const runner = new ComputeRunner();
  const api = createWorkbenchApi({
    store,
    runner,
    authoring: defaultAuthoringDeps,
    aiHost: host,
    now: () => new Date().toISOString(),
  });
  const server = createWorkbenchServer({
    api,
    diagnosticsSafe: true,
    ai: { host, launchToken },
  });
  const port = await listen(server);
  return {
    port,
    launchToken,
    host,
    store,
    validations,
    async cleanup() {
      await close(server);
      host.dispose();
      await fs.rm(prefDir, { recursive: true, force: true });
    },
  };
}

async function createSessionWithPairs(
  port: number,
  token: string,
  opts: { includeD3Pair?: boolean; includeFreeTextDate?: boolean; extraResponsesForPagination?: boolean } = {},
) {
  const created = await call(port, '/api/workbench/sessions', 'POST', {
    create: {
      title: 'Synthetic Contradiction Engagement',
      customerRef: 'Synthetic Corp',
      responsibleStaffRole: 'Lead Architect',
      profile: 'business_only',
    },
  }, token);
  expect(created.status).toBe(200);
  let state = created.json as {
    session: { sessionId: string; revision: number };
    mutationEpoch: number;
    snapshot: { digest: string; generation: number };
    releaseGuard: string;
    document: EngagementDocument;
  };

  async function edit(op: Record<string, unknown>) {
    const res = await call(port, '/api/workbench/session/edit', 'POST', {
      expectedRevision: state.session.revision,
      expectedSnapshot: state.snapshot,
      expectedRelease: state.releaseGuard,
      edit: op,
    }, token, {
      'X-Workbench-Session': state.session.sessionId,
      'X-Workbench-Epoch': String(state.mutationEpoch),
    });
    expect(res.status).toBe(200);
    state = res.json as typeof state;
    return state;
  }

  await edit({
    op: 'add_record',
    type: 'question',
    record: { questionId: 'Q1', text: 'How often are invoices synced from commerce to ERP?', applicability: 'applicable' },
  });
  const q1Id = state.document.discovery.questions[0].id;
  await edit({
    op: 'add_record',
    type: 'response',
    record: {
      questionId: q1Id,
      text: 'Invoices sync in real time via webhook on every checkout.',
      respondentRole: 'Commerce Lead',
      respondentRef: 'Private Ref A',
      recordedByRole: 'Analyst',
      recordedAt: '2026-11-10',
      evidenceLabel: 'reported',
    },
  });
  await edit({
    op: 'add_record',
    type: 'response',
    record: {
      questionId: q1Id,
      text: 'Invoices never sync in real time; they run in a nightly batch only.',
      respondentRole: 'ERP Lead',
      respondentRef: 'Private Ref B',
      recordedByRole: 'Analyst',
      recordedAt: opts.includeFreeTextDate ? 'Private exec note after board call' : '2026-11-10',
      evidenceLabel: 'reported',
    },
  });

  await edit({
    op: 'add_record',
    type: 'question',
    record: { questionId: 'Q2', text: 'What authentication method does the ERP endpoint require?', applicability: 'applicable' },
  });
  const q2Id = state.document.discovery.questions[1].id;
  await edit({
    op: 'add_record',
    type: 'response',
    record: {
      questionId: q2Id,
      text: 'Sandbox uses API key authentication.',
      respondentRole: 'QA Engineer',
      respondentRef: 'Private Ref C',
      recordedByRole: 'Analyst',
      recordedAt: '2026-10-01',
      evidenceLabel: 'reported',
    },
  });
  await edit({
    op: 'add_record',
    type: 'response',
    record: {
      questionId: q2Id,
      text: 'Production requires OAuth 2.0 client credentials.',
      respondentRole: 'Security Lead',
      respondentRef: 'Private Ref D',
      recordedByRole: 'Analyst',
      recordedAt: '2026-11-15',
      evidenceLabel: 'reported',
    },
  });

  if (opts.includeD3Pair) {
    await edit({
      op: 'add_record',
      type: 'question',
      record: { questionId: 'Q3', text: 'Which region handles settlement?', applicability: 'applicable' },
    });
    const q3Id = state.document.discovery.questions[2].id;
    await edit({
      op: 'add_record',
      type: 'response',
      record: {
        questionId: q3Id,
        text: 'Linked to internal req_1234567890abcdef for EU settlement only.',
        respondentRole: 'Finance Lead',
        respondentRef: 'Private Ref E',
        recordedByRole: 'Analyst',
        recordedAt: '2026-11-12',
        evidenceLabel: 'reported',
      },
    });
    await edit({
      op: 'add_record',
      type: 'response',
      record: {
        questionId: q3Id,
        text: 'All settlement routes through US treasury.',
        respondentRole: 'Treasury Lead',
        respondentRef: 'Private Ref F',
        recordedByRole: 'Analyst',
        recordedAt: '2026-11-12',
        evidenceLabel: 'reported',
      },
    });
  }

  if (opts.extraResponsesForPagination) {
    for (let i = 1; i <= 5; i++) {
      await edit({
        op: 'add_record',
        type: 'response',
        record: {
          questionId: q1Id,
          text: `Additional sync variant ${i}.`,
          respondentRole: 'Ops Lead',
          respondentRef: `Private Ref ${i}`,
          recordedByRole: 'Analyst',
          recordedAt: '2026-11-11',
          evidenceLabel: 'reported',
        },
      });
    }
  }

  return {
    sessionId: state.session.sessionId,
    getState: () => state,
    headers: () => ({
      'X-Workbench-Session': state.session.sessionId,
      'X-Workbench-Epoch': String(state.mutationEpoch),
    }),
    edit,
  };
}

async function startMockProvider(
  mode: 'screener' | 'generator',
  opts: { reportedModelOverride?: string; delayMs?: number } = {},
) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    requests.push({ url: req.url ?? '', body });
    if (opts.delayMs) await new Promise(resolve => setTimeout(resolve, opts.delayMs));

    const reportedModel = opts.reportedModelOverride ?? body.model;
    if (mode === 'screener') {
      const questions = body.questions as Record<string, unknown>;
      const pairId = Object.keys(questions)[0];
      const stateText = String(body.state ?? '');
      const isTrap = stateText.includes('Sandbox uses API key') || stateText.includes('Production requires OAuth');
      const label = isTrap ? 'different_scope' : 'conflicting';
      const probabilities = isTrap
        ? { consistent: 0.05, conflicting: 0.05, different_scope: 0.85, insufficient: 0.05 }
        : { consistent: 0.04, conflicting: 0.88, different_scope: 0.05, insufficient: 0.03 };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: reportedModel,
        answers: {
          [pairId]: { type: 'choice', choice: label, confidence: probabilities[label], probabilities },
        },
        usage: { input_tokens: 45, output_tokens: 5 },
      }));
      return;
    }

    const messages = body.messages as { role: string; content: unknown }[];
    const userMsg = JSON.stringify(messages.find(m => m.role === 'user')?.content ?? '');
    const pairMatch = /cp-\d+-\d+-\d+-[a-f0-9]{12}/.exec(userMsg);
    const pairId = pairMatch ? pairMatch[0] : 'cp-0000000000000000';
    const isTrap = userMsg.includes('Sandbox uses API key') || userMsg.includes('Production requires OAuth');
    const output = isTrap
      ? { pairId, label: 'different_scope', confidence: 0.86, explanation: 'Sandbox and production environments differ.' }
      : { pairId, label: 'conflicting', confidence: 0.91, explanation: 'Responses conflict on real-time vs nightly-only invoice sync.' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: reportedModel,
      choices: [{ message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 60, completion_tokens: 25 },
    }));
  });
  const port = await listen(server);
  return {
    port,
    requests,
    close: () => close(server),
  };
}

describe('PR 3B kill switch enforcement (off by default)', () => {
  test.each([
    ['unset', {}],
    ['off', { [CONTRADICTION_SCREEN_FLAG]: 'off' }],
    ['uppercase ON', { [CONTRADICTION_SCREEN_FLAG]: 'ON' }],
    ['padded on', { [CONTRADICTION_SCREEN_FLAG]: ' on ' }],
  ])('refuses all routes, omits HTML meta, and refuses consent when flag is %s', async (_label, env) => {
    const harness = await startHarness(env);
    try {
      expect(harness.host.contradictionScreenAvailable).toBe(false);
      const home = await call(harness.port, '/', 'GET');
      expect(home.status).toBe(200);
      expect(home.body).toContain('<meta name="workbench-ai" content="available">');
      expect(home.body).not.toContain('workbench-ai-contradiction-screen');

      const sess = await createSessionWithPairs(harness.port, harness.launchToken);
      for (const action of ['contradictions/pairs', 'contradictions/preview', 'contradictions/dispatch', 'contradictions/selection/preview', 'contradictions/selection/commit']) {
        const route = `/api/workbench/sessions/${sess.sessionId}/ai/${action}`;
        expect(harness.host.hasRoute(route)).toBe(false);
        const res = await call(harness.port, route, 'POST', {}, harness.launchToken, sess.headers());
        expect(res.status).toBe(404);
      }

      const applyRes = await call(harness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', requestedModel: 'synth-gen' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, harness.launchToken);
      expect(applyRes.status).toBe(200);
      const readRes = await call(harness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, harness.launchToken);
      const gen = (readRes.json?.settings as { generator: { kind: string; canonicalBaseUrl: string; generation: number } }).generator;
      const consentRes = await call(harness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Synthetic test',
        features: [{ feature: 'contradiction_screening', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: gen.kind, canonicalBaseUrl: gen.canonicalBaseUrl, generation: gen.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, harness.launchToken, sess.headers());
      expect(consentRes.status).toBe(403);
    } finally {
      await harness.cleanup();
    }
  });
});

describe('PR 3B runtime calibration gate and serving-model confirmation', () => {
  test('fails closed with shipped empty manifest and rejects alias echo when pinned versionLabel differs', async () => {
    const provider = await startMockProvider('screener', { reportedModelOverride: 'screener-alias' });
    // 1. Default shipped manifest (empty) refuses pre-dispatch with zero provider calls
    const uncalibratedHarness = await startHarness({ [CONTRADICTION_SCREEN_FLAG]: 'on' });
    try {
      const sess = await createSessionWithPairs(uncalibratedHarness.port, uncalibratedHarness.launchToken);
      await call(uncalibratedHarness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${provider.port}`, requestedModel: 'screener-alias' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, uncalibratedHarness.launchToken);
      const settings = (await call(uncalibratedHarness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, uncalibratedHarness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
        screener: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(uncalibratedHarness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Uncalibrated fail-closed test',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, uncalibratedHarness.launchToken, sess.headers());

      const preview = await call(
        uncalibratedHarness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        uncalibratedHarness.launchToken,
        sess.headers(),
      );
      expect(preview.status).toBe(200);
      expect(preview.json).toMatchObject({ ok: false, code: 'contradiction_uncalibrated', reason: 'calibration_entry_missing' });
      expect(provider.requests).toHaveLength(0);
    } finally {
      await uncalibratedHarness.cleanup();
    }

    // 1b. Base-URL-only manifest entry (missing full request URL path /v1/systemone) fails closed! (P1-1)
    const baseOnlyHarness = await startHarness(
      { [CONTRADICTION_SCREEN_FLAG]: 'on' },
      {
        contradictionCalibration: calibratedRegistryFor([{
          provider: 'local_decisions',
          endpoint: `http://127.0.0.1:${provider.port}`,
          expectedServingModel: 'screener-v2',
        }]),
      },
    );
    try {
      const sess = await createSessionWithPairs(baseOnlyHarness.port, baseOnlyHarness.launchToken);
      await call(baseOnlyHarness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${provider.port}`, requestedModel: 'screener-alias', versionLabel: 'screener-v2' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, baseOnlyHarness.launchToken);
      const settings = (await call(baseOnlyHarness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, baseOnlyHarness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
        screener: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(baseOnlyHarness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Full URL binding test',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, baseOnlyHarness.launchToken, sess.headers());
      const baseOnlyPreview = await call(
        baseOnlyHarness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        baseOnlyHarness.launchToken,
        sess.headers(),
      );
      expect(baseOnlyPreview.status).toBe(200);
      expect(baseOnlyPreview.json).toMatchObject({ ok: false, code: 'contradiction_uncalibrated', reason: 'calibration_entry_missing' });
    } finally {
      await baseOnlyHarness.cleanup();
    }

    // 1c. A manifest pinning a mutable alias fails closed even for the full request URL (2B parity).
    const aliasPinnedHarness = await startHarness(
      { [CONTRADICTION_SCREEN_FLAG]: 'on' },
      {
        contradictionCalibration: calibratedRegistryFor([{
          provider: 'local_decisions',
          endpoint: `http://127.0.0.1:${provider.port}/v1/systemone`,
          expectedServingModel: 'screener-current',
        }]),
      },
    );
    try {
      const sess = await createSessionWithPairs(aliasPinnedHarness.port, aliasPinnedHarness.launchToken);
      await call(aliasPinnedHarness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${provider.port}`, requestedModel: 'screener-alias', versionLabel: 'screener-current' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, aliasPinnedHarness.launchToken);
      const settings = (await call(aliasPinnedHarness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, aliasPinnedHarness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
        screener: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(aliasPinnedHarness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Full URL binding test',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, aliasPinnedHarness.launchToken, sess.headers());
      const aliasPinnedPreview = await call(
        aliasPinnedHarness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        aliasPinnedHarness.launchToken,
        sess.headers(),
      );
      expect(aliasPinnedPreview.status).toBe(200);
      expect(aliasPinnedPreview.json).toMatchObject({ ok: false, code: 'contradiction_uncalibrated', reason: 'mutable_model_alias' });
    } finally {
      await aliasPinnedHarness.cleanup();
    }

    // 2. Calibrated for full request URL + pinned versionLabel 'screener-v2', but provider only echoes alias 'screener-alias' -> 0 proposals!
    const pinnedHarness = await startHarness(
      { [CONTRADICTION_SCREEN_FLAG]: 'on' },
      {
        contradictionCalibration: calibratedRegistryFor([{
          provider: 'local_decisions',
          endpoint: `http://127.0.0.1:${provider.port}/v1/systemone`,
          expectedServingModel: 'screener-v2',
        }]),
      },
    );
    try {
      const sess = await createSessionWithPairs(pinnedHarness.port, pinnedHarness.launchToken);
      await call(pinnedHarness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${provider.port}`, requestedModel: 'screener-alias', versionLabel: 'screener-v2' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, pinnedHarness.launchToken);
      const settings = (await call(pinnedHarness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, pinnedHarness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
        screener: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(pinnedHarness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Serving identity test',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, pinnedHarness.launchToken, sess.headers());

      const preview = await call(
        pinnedHarness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        pinnedHarness.launchToken,
        sess.headers(),
      );
      expect(preview.status).toBe(200);
      expect(preview.json?.ok).toBe(true);
      const dispatched = await call(
        pinnedHarness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/dispatch`,
        'POST',
        { handle: preview.json?.handle, digest: preview.json?.digest },
        pinnedHarness.launchToken,
        sess.headers(),
      );
      expect(dispatched.status).toBe(200);
      // Provider echoed alias 'screener-alias' instead of pinned 'screener-v2' -> unavailable, ZERO proposals!
      expect(dispatched.json?.proposals).toEqual([]);
      expect((dispatched.json?.screenedPairs as Array<{ status: string }>).every(p => p.status === 'unavailable')).toBe(true);
    } finally {
      await pinnedHarness.cleanup();
      await provider.close();
    }
  });
});

describe('PR 3B gated contradiction screening end-to-end host workflow', () => {
  test('screens via calibrated screener, omits free-text recordedAt, preserves selection on wrong handle, binds question+date digests, and exposes attribution in describeDraft', async () => {
    const provider = await startMockProvider('screener');
    const harness = await startHarness(
      { [CONTRADICTION_SCREEN_FLAG]: 'on' },
      {
        contradictionCalibration: calibratedRegistryFor([{
          provider: 'local_decisions',
          endpoint: `http://127.0.0.1:${provider.port}/v1/systemone`,
          expectedServingModel: 'synth-screener',
        }]),
      },
    );
    try {
      expect(harness.host.contradictionScreenAvailable).toBe(true);
      const home = await call(harness.port, '/', 'GET');
      expect(home.body).toContain('<meta name="workbench-ai-contradiction-screen" content="available">');

      const sess = await createSessionWithPairs(harness.port, harness.launchToken, {
        includeD3Pair: true,
        includeFreeTextDate: true,
      });
      const initialRev = sess.getState().session.revision;

      await call(harness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${provider.port}`, requestedModel: 'synth-screener' },
          caps: { requests: 10, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, harness.launchToken);
      const settings = (await call(harness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, harness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
        screener: { kind: string; canonicalBaseUrl: string; generation: number };
      };

      // Pre-consent preview is refused
      const unconsented = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      expect(unconsented.status).toBe(403);
      expect(provider.requests).toHaveLength(0);

      // Grant D2-only contradiction_screening consent with screener -> Q3 (D3) withheld
      const consentRes = await call(harness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead Architect',
        basis: 'PR 3B screening trial',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, harness.launchToken, sess.headers());
      expect(consentRes.status).toBe(200);

      const pairsRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      expect(pairsRes.status).toBe(200);
      expect(pairsRes.json?.withheldD3Count).toBe(1);
      expect(pairsRes.json?.usesScreener).toBe(true);
      expect(pairsRes.json?.calibrated).toBe(true);
      expect(pairsRes.json?.rubricNote).toBe(CONTRADICTION_RUBRIC_DATE_ENV_NOTE);

      // Gate 1 Preview — zero provider requests sent; free-text recordedAt never serialized!
      const previewRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      expect(previewRes.status).toBe(200);
      expect(previewRes.json?.role).toBe('screener');
      expect(previewRes.json?.pairCount).toBe(2);
      expect(previewRes.json?.usedD3).toBe(false);
      expect(previewRes.json?.rubricDigest).toBe(CONTRADICTION_RUBRIC_DIGEST);
      expect(JSON.stringify(previewRes.json?.pairs)).not.toContain('Private exec note after board call');
      expect(provider.requests).toHaveLength(0);

      const handle = String(previewRes.json?.handle);
      const digest = String(previewRes.json?.digest);

      // Gate 1 Dispatch
      const dispatchRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/dispatch`,
        'POST',
        { handle, digest },
        harness.launchToken,
        sess.headers(),
      );
      expect(dispatchRes.status).toBe(200);
      expect(provider.requests).toHaveLength(2);
      expect(JSON.stringify(provider.requests)).not.toContain('Private exec note after board call');
      const proposals = dispatchRes.json?.proposals as Array<{
        proposalId: string;
        kind: string;
        selectedByDefault: boolean;
        label: string;
        questionRef: string;
        explanation: string;
      }>;
      expect(proposals).toHaveLength(1);
      expect(proposals[0]).toMatchObject({
        kind: 'open_contradiction',
        label: 'conflicting',
        selectedByDefault: false,
        questionRef: 'Q1',
      });
      expect(harness.store.getLive(sess.sessionId)?.document.revision.number).toBe(initialRev);
      expect(harness.store.getLive(sess.sessionId)?.document.discovery.contradictions).toHaveLength(0);

      // Single-use handle replay refused
      const replay = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/dispatch`,
        'POST',
        { handle, digest },
        harness.launchToken,
        sess.headers(),
      );
      expect(replay.status).toBe(403);
      expect(provider.requests).toHaveLength(2);

      // Activity log records contradiction_screening feature with screener role
      const activityRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/activity/download`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      expect(activityRes.status).toBe(200);
      const logRows = JSON.parse(Buffer.from(String(activityRes.json?.data), 'base64').toString('utf8')) as Array<{ feature: string; role: string }>;
      expect(logRows).toHaveLength(2);
      expect(logRows.every(r => r.feature === 'contradiction_screening' && r.role === 'screener')).toBe(true);
      expect(harness.validations.some(v => v.capability === 'contradiction_screening' && v.validation === 'valid_decision')).toBe(true);

      // Gate 2 Selection Preview
      const reviewId = String(dispatchRes.json?.reviewId);
      const selPreview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/selection/preview`,
        'POST',
        { reviewId, reviewerRole: 'Lead Architect', items: [{ proposalId: proposals[0].proposalId, explanation: 'Accepted conflict review explanation.' }] },
        harness.launchToken,
        sess.headers(),
      );
      expect(selPreview.status).toBe(200);

      // Stale/wrong reviewId on selection/preview refuses WITHOUT clearing the valid staged selection (P2-6)
      const staleSelectionPreview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/selection/preview`,
        'POST',
        { reviewId: '00000000-0000-4000-8000-000000000000', reviewerRole: 'Lead Architect', items: [{ proposalId: proposals[0].proposalId }] },
        harness.launchToken,
        sess.headers(),
      );
      expect(staleSelectionPreview.status).toBe(403);

      // Stale/wrong handle on commit refuses WITHOUT clearing the valid staged selection (P2-7)
      const wrongCommit = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/selection/commit`,
        'POST',
        { handle: '00000000-0000-4000-8000-000000000000' },
        harness.launchToken,
        sess.headers(),
      );
      expect(wrongCommit.status).toBe(403);

      // Genuine handle still commits cleanly!
      const commitRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/selection/commit`,
        'POST',
        { handle: selPreview.json?.handle },
        harness.launchToken,
        sess.headers(),
      );
      expect(commitRes.status).toBe(200);
      const updatedDoc = harness.store.getLive(sess.sessionId)?.document!;
      expect(updatedDoc.revision.number).toBe(initialRev + 1);
      expect(updatedDoc.discovery.contradictions).toHaveLength(1);
      expect(updatedDoc.discovery.contradictions[0]).toMatchObject({ status: 'active', state: 'open' });
      expect(updatedDoc.discovery.contradictions[0].decisionId).toBeUndefined();
      expect(updatedDoc.decisions).toHaveLength(0);
      expect(checkConsistency(updatedDoc)).toEqual([]);

      // Saved-evidence view via describeDraft includes accepted contradiction explanation (P2-9)
      const described = harness.host.describeDraft(updatedDoc) as {
        aiContradictionAttributions: Array<{ explanation: string; reviewerRole: string; screener: { requestedModel: string } | null }>;
      };
      expect(described.aiContradictionAttributions).toHaveLength(1);
      expect(described.aiContradictionAttributions[0]).toMatchObject({
        explanation: 'Accepted conflict review explanation.',
        reviewerRole: 'Lead Architect',
        screener: expect.objectContaining({ requestedModel: 'synth-screener' }),
      });

      // D3 consent allows screening Q3 while redacting raw internal IDs on the wire
      const d3ConsentRes = await call(harness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead Architect',
        basis: 'PR 3B D3 redaction test',
        features: [{ feature: 'contradiction_screening', roles: ['generator', 'screener'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [
          {
            binding: { role: 'generator', kind: settings.generator.kind, canonicalBaseUrl: settings.generator.canonicalBaseUrl, generation: settings.generator.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
          {
            binding: { role: 'screener', kind: settings.screener.kind, canonicalBaseUrl: settings.screener.canonicalBaseUrl, generation: settings.screener.generation },
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
            nonForwardingConfirmed: true,
          },
        ],
      }, harness.launchToken, sess.headers());
      expect(d3ConsentRes.status).toBe(200);
      const d3Preview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      expect(d3Preview.status).toBe(200);
      expect(d3Preview.json?.usedD3).toBe(true);
      const previewSerialized = JSON.stringify(d3Preview.json?.pairs);
      expect(previewSerialized).not.toContain('req_1234567890abcdef');
      expect(previewSerialized).toContain('[redacted-internal-id]');
      expect(previewSerialized).not.toContain('evidenceLabel');

      // Editing response text, question text, OR response recordedAt date marks saved explanation stale (P2-8)
      const editedResp = structuredClone(updatedDoc);
      const targetRespId = updatedDoc.discovery.contradictions[0].responseIds[0];
      editedResp.discovery.responses.find(r => r.id === targetRespId)!.text = 'Updated response wording after review.';
      expect(checkConsistency(editedResp).some(issue => issue.kind === 'contradiction_changed')).toBe(true);

      const editedQuestion = structuredClone(updatedDoc);
      editedQuestion.discovery.questions.find(q => q.id === updatedDoc.discovery.contradictions[0].questionId)!.text = 'Edited question wording?';
      expect(checkConsistency(editedQuestion).some(issue => issue.kind === 'contradiction_changed')).toBe(true);

      const editedDate = structuredClone(updatedDoc);
      editedDate.discovery.responses.find(r => r.id === targetRespId)!.recordedAt = '2026-12-01';
      expect(checkConsistency(editedDate).some(issue => issue.kind === 'contradiction_changed')).toBe(true);

      // Backwards compatibility with actual Round 1 legacy v1 statements (top-level questionId, no question digest or recordedDate) (P2-1)
      const legacyDoc = structuredClone(updatedDoc);
      const attributionRow = legacyDoc.evidence.find(ev => ev.sourceRef?.startsWith('blueprint-ai-attribution:v1:contradiction_screening:'))!;
      const prefix = 'blueprint-ai-contradiction_screening:v1:false:';
      expect(attributionRow.statement.startsWith(prefix)).toBe(true);
      const decodedJson = JSON.parse(decodeURIComponent(attributionRow.statement.slice(prefix.length))) as Record<string, unknown>;
      const legacyQId = (decodedJson.question as { id: string }).id;
      delete decodedJson.question;
      decodedJson.questionId = legacyQId;
      const legacyResponses = (decodedJson.responses as Array<Record<string, unknown>>).map(({ type, id, digest }) => ({ type, id, digest }));
      decodedJson.responses = legacyResponses;
      attributionRow.statement = prefix + encodeURIComponent(JSON.stringify(decodedJson));
      // Must remain readable with ZERO unknown_layout blocking issues and remain visible in describeDraft!
      expect(checkConsistency(legacyDoc)).toEqual([]);
      const describedLegacy = harness.host.describeDraft(legacyDoc) as {
        aiContradictionAttributions: Array<{ questionId: string | null; explanation: string }>;
      };
      expect(describedLegacy.aiContradictionAttributions).toHaveLength(1);
      expect(describedLegacy.aiContradictionAttributions[0]).toMatchObject({
        questionId: legacyQId,
        explanation: 'Accepted conflict review explanation.',
      });
      const editedLegacy = structuredClone(legacyDoc);
      editedLegacy.discovery.responses.find(r => r.id === targetRespId)!.text = 'Changed after legacy v1 save.';
      expect(checkConsistency(editedLegacy).some(issue => issue.kind === 'contradiction_changed')).toBe(true);
    } finally {
      await harness.cleanup();
      await provider.close();
    }
  });

  test('supports pagination beyond 12 pairs, generator fallback, pattern exception audit count, spend caps, and kernel open-only guard', async () => {
    const provider = await startMockProvider('generator');
    const harness = await startHarness(
      { [CONTRADICTION_SCREEN_FLAG]: 'on' },
      {
        contradictionCalibration: calibratedRegistryFor([{
          provider: 'openai_compatible',
          endpoint: `http://127.0.0.1:${provider.port}/v1/chat/completions`,
          expectedServingModel: 'synth-gen',
        }]),
      },
    );
    try {
      const sess = await createSessionWithPairs(harness.port, harness.launchToken, { extraResponsesForPagination: true });
      // Add a response with a confirmable pattern (PEM-like or generic token) to verify exceptionCount audit
      const q2Id = sess.getState().document.discovery.questions[1].id;
      await sess.edit({
        op: 'add_record',
        type: 'response',
        record: {
          questionId: q2Id,
          text: 'Sample auth token pattern: sk-proj-' + 'TestABC123'.repeat(4),
          respondentRole: 'Dev Lead',
          respondentRef: 'Private Ref G',
          recordedByRole: 'Analyst',
          recordedAt: '2026-11-16',
          evidenceLabel: 'reported',
        },
      });

      await call(harness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          caps: { requests: 1, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, harness.launchToken);
      const settingsLowCap = (await call(harness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, harness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(harness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Pagination and budget test',
        features: [{ feature: 'contradiction_screening', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: settingsLowCap.generator.kind, canonicalBaseUrl: settingsLowCap.generator.canonicalBaseUrl, generation: settingsLowCap.generator.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, harness.launchToken, sess.headers());

      // Paginate pairs beyond the first 12 (Q1 has 7 responses -> 21 pairs; Q2 has 3 responses -> 3 pairs; total 24)
      const page1 = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 0, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      expect(page1.status).toBe(200);
      expect(page1.json?.hasMore).toBe(true);
      expect(page1.json?.nextOffset).toBe(12);
      expect(page1.json?.totalEligibleCount).toBeNull();
      const page1Pairs = page1.json?.pairs as Array<{ pairId: string; questionRef: string }>;

      const page2 = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 12, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      expect(page2.status).toBe(200);
      expect(page2.json?.hasMore).toBe(false);
      expect(page2.json?.totalEligibleCount).toBe(24);
      const page2Pairs = page2.json?.pairs as Array<{ pairId: string; questionRef: string }>;
      expect(page2Pairs).toHaveLength(12);
      const allPairs = [...page1Pairs, ...page2Pairs];
      const page2Q1Pairs = page2Pairs.filter(p => p.questionRef === 'Q1');
      expect(page2Q1Pairs.length).toBeGreaterThanOrEqual(2);

      // Spend cap of 1 refuses a 2-pair batch
      const overCap = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        { pairIds: [page2Q1Pairs[0].pairId, page2Q1Pairs[1].pairId] },
        harness.launchToken,
        sess.headers(),
      );
      expect(overCap.status).toBe(403);
      expect(provider.requests).toHaveLength(0);

      // Raise cap to 5, preview a pair BEYOND index 12 (direct pairIds reachability!)
      await call(harness.port, '/api/workbench/ai/settings', 'POST', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${provider.port}/v1`, requestedModel: 'synth-gen' },
          caps: { requests: 5, bodyBytes: 100_000, estimatedTokens: 50_000 },
        },
      }, harness.launchToken);
      const targetPair = page2Q1Pairs[0]; // guaranteed beyond index 12 and free of pattern triggers
      const preview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        { pairIds: [targetPair.pairId] },
        harness.launchToken,
        sess.headers(),
      );
      expect(preview.status).toBe(200);
      expect(preview.json?.role).toBe('generator');
      expect(preview.json?.pairCount).toBe(1);

      const dispatched = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/dispatch`,
        'POST',
        { handle: preview.json?.handle, digest: preview.json?.digest },
        harness.launchToken,
        sess.headers(),
      );
      expect(dispatched.status).toBe(200);
      expect(provider.requests).toHaveLength(1);
      const proposals = dispatched.json?.proposals as Array<{ proposalId: string; kind: string; selectedByDefault: boolean }>;
      expect(proposals).toHaveLength(1);
      expect(proposals[0].kind).toBe('open_contradiction');
      expect(proposals[0].selectedByDefault).toBe(false);

      // Pattern challenge on a mixed 2-pair batch (1 clean Q1 pair + 1 flagged Q2 pair):
      // returns ONLY non-secret coordinates (questionRef, pairIndex, field, category) without echoing raw field text,
      // AND logs exceptionCount per pair (0 on clean, >0 on flagged) (P2-5)
      const q2Pairs = allPairs.filter(p => p.questionRef === 'Q2');
      const cleanQ1Pair = page2Q1Pairs[1];
      expect(q2Pairs.length).toBeGreaterThan(0);
      let patternPreview: { status: number; json: Record<string, unknown> | null } | null = null;
      let challengePairId = q2Pairs[0].pairId;
      for (const candidate of q2Pairs) {
        const res = await call(
          harness.port,
          `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
          'POST',
          { pairIds: [cleanQ1Pair.pairId, candidate.pairId] },
          harness.launchToken,
          sess.headers(),
        );
        if (res.json?.code === 'confirm_false_positive') {
          patternPreview = res;
          challengePairId = candidate.pairId;
          break;
        }
      }
      expect(patternPreview?.json?.code).toBe('confirm_false_positive');
      const challengeMatches = patternPreview?.json?.matches as Array<{
        origin: string;
        category: string;
        questionRef?: string;
        pairIndex?: number;
        field?: string;
        respondentRole?: string;
      }>;
      expect(challengeMatches.length).toBeGreaterThan(0);
      expect(challengeMatches[0]).toMatchObject({
        questionRef: 'Q2',
        pairIndex: 2,
        category: 'credential_prefix',
      });
      expect(challengeMatches[0].field).toMatch(/^Response [AB] text$/);
      expect(challengeMatches[0].respondentRole).toBeUndefined();

      const confirmedPreview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        { pairIds: [cleanQ1Pair.pairId, challengePairId], confirmationHandle: patternPreview?.json?.confirmationHandle },
        harness.launchToken,
        sess.headers(),
      );
      expect(confirmedPreview.status).toBe(200);
      expect(confirmedPreview.json?.ok).toBe(true);
      expect(Number(confirmedPreview.json?.exceptionCount)).toBeGreaterThan(0);
      const confirmedDispatch = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/dispatch`,
        'POST',
        { handle: confirmedPreview.json?.handle, digest: confirmedPreview.json?.digest },
        harness.launchToken,
        sess.headers(),
      );
      expect(confirmedDispatch.status).toBe(200);
      const activityRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/activity/download`,
        'POST',
        {},
        harness.launchToken,
        sess.headers(),
      );
      const logRows = JSON.parse(Buffer.from(String(activityRes.json?.data), 'base64').toString('utf8')) as Array<{ exceptionCount: number }>;
      // Last two rows correspond to [cleanQ1Pair, challengePairId]: clean pair MUST log 0, flagged pair MUST log > 0!
      const lastTwo = logRows.slice(-2);
      expect(lastTwo[0].exceptionCount).toBe(0);
      expect(lastTwo[1].exceptionCount).toBeGreaterThan(0);

      // Credential-like respondentRole must NEVER be echoed back in confirm_false_positive response (P2-5)
      const secretRole = 'sk-proj-' + 'RoleSecret99'.repeat(4);
      await sess.edit({
        op: 'add_record',
        type: 'response',
        record: {
          questionId: q2Id,
          text: 'Plain response text without tokens.',
          respondentRole: secretRole,
          respondentRef: 'Private Ref H',
          recordedByRole: 'Analyst',
          recordedAt: '2026-11-17',
          evidenceLabel: 'reported',
        },
      });
      const updatedPairsRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 0, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      const updatedPairsRes2 = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 12, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      const updatedPairsRes3 = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 24, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      const allQ2After = [
        ...(updatedPairsRes.json?.pairs as Array<{ pairId: string; questionRef: string }>),
        ...(updatedPairsRes2.json?.pairs as Array<{ pairId: string; questionRef: string }>),
        ...(updatedPairsRes3.json?.pairs as Array<{ pairId: string; questionRef: string }>),
      ].filter(p => p.questionRef === 'Q2');
      let roleChallenge: { status: number; json: Record<string, unknown> | null } | null = null;
      for (const candidate of allQ2After) {
        const res = await call(
          harness.port,
          `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
          'POST',
          { pairIds: [candidate.pairId] },
          harness.launchToken,
          sess.headers(),
        );
        const matches = (res.json?.matches as Array<{ field?: string }> | undefined) ?? [];
        if (res.json?.code === 'confirm_false_positive' && matches.some(m => /^Response [AB] role$/.test(m.field ?? ''))) {
          roleChallenge = res;
          break;
        }
      }
      expect(roleChallenge?.json?.code).toBe('confirm_false_positive');
      expect(JSON.stringify(roleChallenge?.json)).not.toContain('RoleSecret99');
      expect(JSON.stringify(roleChallenge?.json)).not.toContain('sk-proj-');

      // Host accepts high offsets up to MAX_CONTRADICTION_OFFSET (2_000_000) without schema refusal (P2-2)
      const highOffsetRes = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 1_000_008, limit: 12, metadataOnly: true },
        harness.launchToken,
        sess.headers(),
      );
      expect(highOffsetRes.status).toBe(200);
      expect(highOffsetRes.json?.ok).toBe(true);
      expect(highOffsetRes.json?.hasMore).toBe(false);

      // Credential-bearing batch 1 question refuses preview & full pairs, yet metadataOnly cursor still advances to clean batch 2 (P2-1)
      const registeredSecret = 'REGISTERED-SYNTH-CREDENTIAL-KEY-9876543210';
      // Place the string in the FIRST sorted active question BEFORE registering it as a provider key
      const sortedQuestions = [...sess.getState().document.discovery.questions]
        .filter(q => q.status === 'active' && q.applicability === 'applicable')
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const firstQ = sortedQuestions[0];
      const secondQ = sortedQuestions[1];
      const cleanQuestionTarget = firstQ.questionId === 'Q1' ? secondQ : firstQ;
      const firstQRespCount = sess.getState().document.discovery.responses.filter(r => r.questionId === firstQ.id && r.status === 'active').length;
      for (let extra = firstQRespCount; extra < 6; extra++) {
        await sess.edit({
          op: 'add_record',
          type: 'response',
          record: {
            questionId: firstQ.id,
            text: `Clean first-question statement #${extra}.`,
            respondentRole: 'Analyst',
            respondentRef: `Ref ${extra}`,
            recordedByRole: 'Analyst',
            recordedAt: '2026-11-18',
            evidenceLabel: 'reported',
          },
        });
      }
      await sess.edit({
        op: 'update_record',
        type: 'question',
        id: firstQ.id,
        patch: { text: `Question leaking ${registeredSecret}?` },
      });
      expect(cleanQuestionTarget).toBeDefined();

      // Now register that key on the generator binding and re-grant consent for the updated generation
      const currentSettings = (await call(harness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, harness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      const keyRes = await call(harness.port, '/api/workbench/ai/key', 'POST', {
        action: 'set',
        binding: {
          role: 'generator',
          kind: currentSettings.generator.kind,
          canonicalBaseUrl: currentSettings.generator.canonicalBaseUrl,
          generation: currentSettings.generator.generation,
        },
        key: registeredSecret,
      }, harness.launchToken);
      expect(keyRes.status).toBe(200);
      const settingsAfterKey = (await call(harness.port, '/api/workbench/ai/settings', 'POST', { action: 'read' }, harness.launchToken)).json?.settings as {
        generator: { kind: string; canonicalBaseUrl: string; generation: number };
      };
      await call(harness.port, `/api/workbench/sessions/${sess.sessionId}/ai/consent`, 'POST', {
        action: 'grant',
        authorizer: 'Lead',
        basis: 'Batch 1 credential isolation test',
        features: [{ feature: 'contradiction_screening', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: settingsAfterKey.generator.kind, canonicalBaseUrl: settingsAfterKey.generator.canonicalBaseUrl, generation: settingsAfterKey.generator.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      }, harness.launchToken, sess.headers());

      // Batch 1 (offset 0): preview is refused (403) AND non-metadata pairs is refused by browser_response scan
      const blockedPreview = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
        'POST',
        { offset: 0, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      expect(blockedPreview.status).toBe(403);
      const blockedPairs = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 0, limit: 12 },
        harness.launchToken,
        sess.headers(),
      );
      expect(blockedPairs.status).not.toBe(200);

      // metadataOnly: true returns prose-free cursor metadata (HTTP 200, ZERO secret echo, hasMore: true, nextOffset: 12)!
      const metaCursor = await call(
        harness.port,
        `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
        'POST',
        { offset: 0, limit: 12, metadataOnly: true },
        harness.launchToken,
        sess.headers(),
      );
      expect(metaCursor.status).toBe(200);
      expect(metaCursor.json?.ok).toBe(true);
      expect(metaCursor.json?.hasMore).toBe(true);
      expect(metaCursor.json?.nextOffset).toBe(12);
      expect(metaCursor.json?.pairs).toBeUndefined();
      expect(JSON.stringify(metaCursor.json)).not.toContain(registeredSecret);

      // Following metadataOnly nextOffset cursor reaches the clean later batch!
      let cleanOffset = Number(metaCursor.json?.nextOffset);
      let reachedCleanBatch = false;
      for (let hop = 0; hop < 4; hop++) {
        const nextPreview = await call(
          harness.port,
          `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/preview`,
          'POST',
          { offset: cleanOffset, limit: 1 },
          harness.launchToken,
          sess.headers(),
        );
        if (nextPreview.status === 200) {
          reachedCleanBatch = true;
          break;
        }
        const hopMeta = await call(
          harness.port,
          `/api/workbench/sessions/${sess.sessionId}/ai/contradictions/pairs`,
          'POST',
          { offset: cleanOffset, limit: 12, metadataOnly: true },
          harness.launchToken,
          sess.headers(),
        );
        expect(hopMeta.status).toBe(200);
        if (!hopMeta.json?.hasMore) break;
        cleanOffset = Number(hopMeta.json?.nextOffset);
      }
      expect(reachedCleanBatch).toBe(true);

      // Kernel guard check: commitAiCandidate with mode='contradiction_screening' rejects resolved contradictions
      const liveDoc = harness.store.getLive(sess.sessionId)!.document;
      const forged = structuredClone(liveDoc);
      forged.discovery.contradictions.push({
        id: 'contra_aaaaaaaaaaaaaaaa',
        status: 'active',
        state: 'resolved',
        questionId: liveDoc.discovery.questions[0].id,
        responseIds: [liveDoc.discovery.responses[0].id, liveDoc.discovery.responses[1].id],
      });
      const rejected = commitAiCandidate(liveDoc, forged, 'contradiction_screening', null, null, defaultAuthoringDeps);
      expect(rejected.ok).toBe(false);

      const emptyDoc = createEngagement(defaultAuthoringDeps, {
        title: 'Empty', customerRef: 'None', responsibleStaffRole: 'Lead', profile: 'business_only',
      });
      expect(emptyDoc.discovery.contradictions).toEqual([]);
    } finally {
      await harness.cleanup();
      await provider.close();
    }
  });
});
