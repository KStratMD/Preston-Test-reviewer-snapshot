import './isolatedListenerHome';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CALIBRATION_MANIFEST_FORMAT,
  createCalibrationRegistry,
  DISCOVERY_TRIAGE_TRIAL_ENV,
  SERVING_IDENTITY_ATTESTATION_NOTICE,
  type CalibrationRegistry,
  type TrustedCalibrationEntry,
} from '../../../../src/blueprint/ai/calibrationRegistry';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import {
  CALIBRATION_TASK,
  MEASURED_CALIBRATION_QUALITY_EVIDENCE,
  MEASURED_CALIBRATION_RECORD_FORMAT,
} from '../../../../src/blueprint/discovery/calibration';
import { SCREEN_RUBRIC, SCREEN_RUBRIC_DIGEST } from '../../../../src/blueprint/discovery/screening';
import { canonicalJson } from '../../../../src/blueprint/discovery/canonical';
import type { Anchor, SourceRef } from '../../../../src/blueprint/discovery/contracts';
import type { Proposal } from '../../../../src/blueprint/discovery/proposals';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { decodeDiscoveryStatement } from '../../../../src/blueprint/workbench/aiEvidence';
import { createWorkbenchAiHostForTest } from '../../../../src/blueprint/workbench/aiHost';
import type { ManifestApproval, PreviewHandle, RunSelection } from '../../../../src/blueprint/workbench/aiManifest';
import type { DiscoveryCitation, SelectionPreview } from '../../../../src/blueprint/workbench/aiSelection';
import { readStageState } from '../../../../src/blueprint/workbench/aiUpload';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore, type Session } from '../../../../src/blueprint/workbench/sessions';
import { fixtureZip } from '../discovery/extraction/generatedParserFixtures';
import { emptyEngagement } from '../engagement/fixtures';

const T0 = '2026-12-08T00:00:00.000Z';
const QUESTION = 'q_0000000000000001';
const token = 'c'.repeat(64);
const reviewerRole = 'Solutions Architect';
const replyUsage = { prompt_tokens: 10, completion_tokens: 4 };
const sha256Text = (value: string) => createHash('sha256').update(Buffer.from(value, 'utf16le')).digest('hex');

beforeEach(() => jest.useRealTimers());

interface ScreenBindingDto {
  runId: string;
  candidateId: string;
  pairId: string;
  sourceId: string;
  passageId: string;
  anchor: Anchor;
  claimSha256: string;
  contextSha256: string;
  requestedModel: string;
  versionLabel: string | null;
  rubricVersion: number;
  availability: string;
  reason: string | null;
  formulaCacheDependent: boolean;
  fullQuoteScreened: boolean;
  gaps: readonly unknown[];
  gapsOmitted: number;
}

interface SourcePassagesDto {
  sourceId: string;
  occurrenceId: string;
  name: string;
  memberPath?: string;
  passages: readonly {
    passageId: string;
    anchor: Anchor;
    eligibleForScreening: boolean;
    formulaCacheDependent: boolean;
    gaps: readonly { code: string; anchor: Anchor | null; detail: string }[];
    citation: DiscoveryCitation;
  }[];
  passagesOmitted: number;
}

interface DiscoveryReviewDto {
  ok: boolean;
  status: string;
  bundle?: { proposals: readonly Proposal[]; screens: readonly Record<string, unknown>[] };
  passages?: readonly {
    proposalId: string;
    citations: readonly (DiscoveryCitation & {
      formulaCacheDependent?: boolean;
      gaps?: readonly { code: string; anchor: Anchor | null; detail: string }[];
    })[];
  }[];
  citationOptions?: readonly DiscoveryCitation[];
  citationOptionsOmitted?: number;
  sourcePassages?: readonly SourcePassagesDto[];
  screenBindings?: readonly (ScreenBindingDto & {
    label?: string;
    distribution?: Record<string, number>;
    excerptScreen?: { label: string; distribution: Record<string, number>; excerpt: string; excerptTruncated: boolean };
  })[];
  triageConflictPassages?: readonly { sourceId: string; anchor: Anchor; citation: DiscoveryCitation }[];
  proposalClaimDigests?: Readonly<Record<string, string>>;
  existingRoles?: readonly string[];
  calibrationStatus?: 'verified' | 'unverified';
  calibrationReason?: string | null;
  calibratedTriageActive?: boolean;
  triageMode?: 'inactive' | 'trial' | 'released';
}

function toolReply(name: string, args: unknown) {
  return {
    finish_reason: 'tool_calls',
    message: {
      role: 'assistant',
      content: null as null,
      tool_calls: [{ id: 'synthetic-call', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
  };
}

async function createFixture(options: {
  separateScreener?: boolean;
  screenerVersionLabel?: string;
  screenerReplyModel?: string;
  screenerChoiceForPair?: (pairId: string) => { choice: string; probabilities: Record<string, number> };
  candidateText?: string;
  candidates?: readonly { candidateId: string; text: string; sourceRefs: readonly SourceRef[] }[];
  screenPairIds?: readonly string[];
  customizeDoc?: (doc: EngagementDocument) => void;
  environment?: Readonly<NodeJS.ProcessEnv>;
  makeCalibrationRegistry?: (screenerOrigin: string) => CalibrationRegistry;
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'workbench-ai-selection-'));
  const sent: Buffer[] = [];
  let proposals: readonly Proposal[] = [];
  const peer = http.createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const bytes = Buffer.concat(parts);
    if (request.url === '/v1/systemone') {
      const { model, questions } = JSON.parse(bytes.toString('utf8'));
      const [pair] = Object.keys(questions);
      const verdict = options.screenerChoiceForPair?.(pair) ?? {
        choice: 'supports_text',
        probabilities: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.1, insufficient_context: 0.1 },
      };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        model: options.screenerReplyModel ?? model,
        answers: {
          [pair]: {
            type: 'choice',
            ...verdict,
          },
        },
        usage: { input_tokens: 6, output_tokens: 4 },
      }));
      return;
    }
    const requestNumber = sent.push(bytes);
    const { model } = JSON.parse(bytes.toString('utf8'));
    let choice;
    if (options.candidateText || options.candidates) {
      if (requestNumber === 1) {
        const list = options.candidates ?? [{ candidateId: 'c01', text: options.candidateText!, sourceRefs: [] }];
        choice = toolReply('retrieve_pairs', { candidates: list });
      } else if (requestNumber === 2) {
        choice = toolReply('screen_pairs', { pairIds: options.screenPairIds ?? ['pair-001'] });
      } else if (requestNumber === 3) {
        choice = toolReply('propose', { proposals });
      } else {
        choice = { finish_reason: 'stop', message: { role: 'assistant', content: '' } };
      }
    } else {
      choice = requestNumber === 1
        ? toolReply('propose', { proposals })
        : { finish_reason: 'stop', message: { role: 'assistant', content: '' } };
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ model, choices: [choice], usage: replyUsage }));
  });
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  const screenerOrigin = 'http://127.0.0.1:' + (peer.address() as AddressInfo).port;
  const baseUrl = screenerOrigin + '/v1';
  const store = new SessionStore();
  const document = emptyEngagement('eng_0000000000000010');
  document.discovery.questions.push({
    id: QUESTION,
    status: 'active',
    questionId: 'synthetic',
    text: 'Which system records the synthetic order?',
    applicability: 'applicable',
  });
  options.customizeDoc?.(document);
  const session = await store.create(document);
  if (!session) throw new Error('Expected live session');
  const host = createWorkbenchAiHostForTest({
    store,
    launchToken: token,
    preferencesDirectory: directory,
    environment: options.environment ?? {},
    diagnosticsSafe: true,
    ...(options.makeCalibrationRegistry ? { calibrationRegistry: options.makeCalibrationRegistry(screenerOrigin) } : {}),
  });
  const api = createWorkbenchApi({
    store,
    aiHost: host,
    authoring: defaultAuthoringDeps,
    now: () => T0,
    runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
  });
  const server = createWorkbenchServer({ api, ai: { host, launchToken: token } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;

  async function call<T>(action: string, body: unknown, target: Session | null = session, upload?: { name: string; bytes: Buffer }) {
    const headers = {
      'X-Workbench-Token': token,
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin',
      ...(target ? { 'X-Workbench-Session': target.id, 'X-Workbench-Epoch': String(target.mutationEpoch) } : {}),
      ...(upload
        ? { 'Content-Type': 'application/octet-stream', 'X-Blueprint-Size': String(upload.bytes.length), 'X-Blueprint-Filename': encodeURIComponent(upload.name) }
        : { 'Content-Type': 'application/json' }),
    };
    const base = target ? '/api/workbench/sessions/' + target.id + '/ai/' : '/api/workbench/ai/';
    const response = await fetch(origin + base + action, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(5_000),
      body: upload ? new Uint8Array(upload.bytes) : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as T };
  }

  async function approve(files: readonly [string, Buffer][]) {
    for (const [name, bytes] of files) expect((await call('uploads', undefined, session, { name, bytes })).status).toBe(200);
    const members = [...(readStageState(session)?.uploads.values() ?? [])].flatMap(upload => upload.members.flatMap(member => member.ok ? [member.source] : []));
    const selection: RunSelection = { occurrenceIds: members.map(member => member.occurrenceId), questionIds: [] };
    const preview = (await call<PreviewHandle>('manifest/preview', { selection })).body;
    if (!preview.ok) throw new Error('Expected manifest preview');
    const approval = (await call<ManifestApproval>('manifest/approve', { handle: preview.handle, digest: preview.digest })).body;
    if (!approval.ok) throw new Error('Expected manifest approval');
    return {
      start: { handle: approval.startHandle, digest: approval.digest },
      ref(index: number, passageIndex = 0): SourceRef {
        const { id: sourceId, originalSha256, extractionSha256, occurrenceId } = approval.display.sources[index];
        const source = members.find(item => item.occurrenceId === occurrenceId);
        const passage = source?.extraction.passages[passageIndex];
        if (!passage) throw new Error('Expected passage at index ' + passageIndex);
        return { sourceId, originalSha256, extractionSha256, anchor: passage.anchor };
      },
    };
  }

  async function runAndReview(files: readonly [string, Buffer][], buildProposals: (approved: Awaited<ReturnType<typeof approve>>) => readonly Proposal[]) {
    const approved = await approve(files);
    proposals = buildProposals(approved);
    const started = await call<{ ok: boolean; runId: string }>('run/start', approved.start);
    expect(started).toMatchObject({ status: 200, body: { ok: true } });
    const runId = started.body.runId;
    for (let attempt = 0; attempt < 100; attempt++) {
      const view = (await call<DiscoveryReviewDto>('run/review', { runId })).body;
      if (!view.ok || view.status !== 'pending') return { runId, approved, view };
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error('Discovery run remained pending');
  }

  async function close() {
    host.dispose();
    await Promise.all([server, peer].map(listener => {
      listener.closeAllConnections();
      return new Promise<void>(resolve => listener.close(() => resolve()));
    }));
    await rm(directory, { recursive: true, force: true });
  }

  try {
    expect((await call('settings', {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: { kind: 'openai_compatible', canonicalBaseUrl: baseUrl, requestedModel: 'synthetic-discovery' },
        ...(options.separateScreener ? {
          screener: {
            kind: 'local_decisions',
            canonicalBaseUrl: baseUrl,
            requestedModel: 'synthetic-screener',
            ...(options.screenerVersionLabel ? { versionLabel: options.screenerVersionLabel } : {}),
          },
        } : {}),
        caps: A7_LIMITS.launch,
      },
    }, null)).status).toBe(200);
    const readBindings = async () => {
      const read = await call<{ settings: { generator: { generation: number }; screener: { generation: number; canonicalBaseUrl: string } | null } }>('settings', { action: 'read' }, null);
      return [
        { role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: baseUrl, generation: read.body.settings.generator.generation },
        ...(read.body.settings.screener ? [{
          role: 'screener',
          kind: 'local_decisions',
          canonicalBaseUrl: read.body.settings.screener.canonicalBaseUrl,
          generation: read.body.settings.screener.generation,
        }] : []),
      ];
    };
    expect((await call('key', { action: 'set', binding: (await readBindings())[0], key: 'BLUEPRINT-SELECTION-SYNTHETIC-KEY-ONLY' }, null)).status).toBe(200);
    const roles = await readBindings();
    expect((await call('consent', {
      action: 'grant',
      authorizer: 'Synthetic operator',
      basis: 'Synthetic PR 1D tests',
      features: [{ feature: 'discovery', roles: roles.map(item => item.role), dataClasses: ['D2', 'D3'], optIns: [] }],
      recipients: roles.map(binding => ({
        binding,
        nonForwardingConfirmed: true,
        restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
      })),
    })).status).toBe(200);
    return { session, sent, call, runAndReview, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test('rejects omitted sourceRefs at preview and refuses commit, and rejects empty sourceRefs for response and business_requirement', async () => {
  const app = await createFixture();
  try {
    const { runId, approved, view } = await app.runAndReview(
      [['one.txt', Buffer.from('Synthetic evidence one')], ['two.txt', Buffer.from('Synthetic evidence two')]],
      a => [
        { kind: 'question', proposalId: 'p01', text: 'Synthetic question?', sourceRefs: [] },
        { kind: 'response', proposalId: 'p02', questionProposalId: 'p01', text: 'Synthetic response', sourceRefs: [a.ref(0)] },
        { kind: 'business_requirement', proposalId: 'p03', responseProposalId: 'p02', text: 'Synthetic requirement', sourceRefs: [a.ref(1)] },
        { kind: 'unknown_draft', proposalId: 'p04', text: 'Synthetic unknown', sourceRefs: [] },
      ],
    );
    expect(view.status).toBe('ready');
    const before = serializeEngagement(app.session.document, T0);

    // 1. Omitted sourceRefs on question, response, or business_requirement must be rejected (no inheritance from proposal.sourceRefs).
    const omittedCases = [
      { reviewerRole, items: [{ proposalId: 'p01' }] },
      { reviewerRole, items: [{ proposalId: 'p02', questionId: QUESTION, respondentRole: 'Op', respondentRef: 'ref-1' }] },
      {
        reviewerRole,
        items: [
          { proposalId: 'p02', questionId: QUESTION, respondentRole: 'Op', respondentRef: 'ref-1', sourceRefs: [approved.ref(0)] },
          { proposalId: 'p03' },
        ],
      },
    ];
    for (const bad of omittedCases) {
      expect((await app.call<SelectionPreview>('selection/preview', { runId, edits: bad })).body).toEqual({
        ok: false,
        code: 'selection_refused',
      });
    }
    expect((await app.call('selection/commit', { handle: crypto.randomUUID() })).status).not.toBe(200);
    expect(serializeEngagement(app.session.document, T0)).toBe(before);

    // 2. Empty sourceRefs[] must be rejected on response and business_requirement.
    expect((await app.call<SelectionPreview>('selection/preview', {
      runId,
      edits: {
        reviewerRole,
        items: [{ proposalId: 'p02', questionId: QUESTION, respondentRole: 'Op', respondentRef: 'ref-1', sourceRefs: [] }],
      },
    })).body).toEqual({ ok: false, code: 'selection_refused' });

    expect((await app.call<SelectionPreview>('selection/preview', {
      runId,
      edits: {
        reviewerRole,
        items: [
          { proposalId: 'p02', questionId: QUESTION, respondentRole: 'Op', respondentRef: 'ref-1', sourceRefs: [approved.ref(0)] },
          { proposalId: 'p03', sourceRefs: [] },
        ],
      },
    })).body).toEqual({ ok: false, code: 'selection_refused' });
    expect(serializeEngagement(app.session.document, T0)).toBe(before);

    // 3. Explicit empty sourceRefs[] is allowed on question and unknown_draft; explicit non-empty sourceRefs works for response & requirement.
    const valid = (await app.call<SelectionPreview>('selection/preview', {
      runId,
      edits: {
        reviewerRole,
        items: [
          { proposalId: 'p01', sourceRefs: [] },
          { proposalId: 'p02', respondentRole: 'Op', respondentRef: 'ref-1', sourceRefs: [approved.ref(0)] },
          { proposalId: 'p03', sourceRefs: [approved.ref(1)] },
          { proposalId: 'p04', ownerRole: 'Op', condition: 'Confirm with stakeholder', sourceRefs: [] },
        ],
      },
    })).body;
    expect(valid.ok).toBe(true);
    if (!valid.ok) throw new Error('Expected valid explicit selection');
    expect((await app.call('selection/commit', { handle: valid.handle })).status).toBe(200);
  } finally {
    await app.close();
  }
});

test('exposes >2 eligible passages per source in source order and allows selecting a passage beyond the first two', async () => {
  const app = await createFixture();
  try {
    const csv = [
      'Item,Detail',
      'RowOne,Alpha evidence',
      'RowTwo,Beta evidence',
      'RowThree,Gamma evidence',
      'RowFour,Delta evidence',
      'RowFive,Epsilon evidence',
    ].join('\n') + '\n';
    const { runId, view } = await app.runAndReview(
      [['rows.csv', Buffer.from(csv)]],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Generated row claim', sourceRefs: [a.ref(0, 1)] }],
    );
    expect(view.status).toBe('ready');
    expect(view.citationOptionsOmitted).toBe(0);
    expect(view.sourcePassages).toHaveLength(1);
    const eligible = view.sourcePassages![0].passages;
    expect(view.sourcePassages![0].sourceId).toBe('s01');
    expect(view.sourcePassages![0].occurrenceId).toBe(eligible[0].citation.source.occurrenceId);
    expect(view.sourcePassages![0].occurrenceId).not.toBe(view.sourcePassages![0].sourceId);
    expect(eligible.length).toBe(5);
    expect(view.citationOptions!.length).toBe(5);
    expect(eligible.map(item => item.citation.quote)).toEqual([
      'RowOne\tAlpha evidence',
      'RowTwo\tBeta evidence',
      'RowThree\tGamma evidence',
      'RowFour\tDelta evidence',
      'RowFive\tEpsilon evidence',
    ]);

    // Select the 4th eligible passage (index 3, beyond the old cap of 2) explicitly.
    const fourth = eligible.find(item => item.citation.quote.includes('RowFour'));
    expect(fourth).toBeDefined();
    const preview = (await app.call<SelectionPreview>('selection/preview', {
      runId,
      edits: {
        reviewerRole,
        items: [{
          proposalId: 'p01',
          questionId: QUESTION,
          respondentRole: 'Data Lead',
          respondentRef: 'person-4',
          sourceRefs: [fourth!.citation.ref],
        }],
      },
    })).body;
    if (!preview.ok) throw new Error('Expected fourth eligible passage to be selectable');
    expect(preview.items[0].edited).toBe(true);
    expect(preview.items[0].citations[0].quote).toContain('RowFour');
    expect((await app.call('selection/commit', { handle: preview.handle })).status).toBe(200);
    const row = app.session.document.evidence.find(item => item.sourceRef?.startsWith('blueprint-ai-attribution:'));
    expect(row).toBeDefined();
    expect(decodeDiscoveryStatement(row!.statement).citations[0].quote).toContain('RowFour');
  } finally {
    await app.close();
  }
});

test('Phase 1 browser review strips screen verdicts/distributions, binds exact Phase 1 fields, and keeps PR 1D review metadata out of model-facing tool outputs', async () => {
  const candidateText = 'Synthetic order claim from CSV.';
  const app = await createFixture({
    separateScreener: true,
    screenerVersionLabel: 'v2026-12-synthetic',
    candidateText,
    screenPairIds: ['pair-001'],
  });
  try {
    const csv = 'Item,Status\nOrder100,Synthetic order claim from CSV.\n';
    const { runId, view } = await app.runAndReview(
      [['orders.csv', Buffer.from(csv)]],
      a => [
        { kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Different wording than screened candidate.', sourceRefs: [a.ref(0, 1)] },
        { kind: 'response', proposalId: 'p02', questionProposalId: null, text: candidateText, sourceRefs: [a.ref(0, 1)] },
      ],
    );
    expect(view.status).toBe('ready');
    expect(view.screenBindings).toHaveLength(1);
    const binding = view.screenBindings![0];
    const expectedContextSha = sha256Text(canonicalJson([{ passageId: 'r1', text: 'Item\tStatus' }]));
    expect(binding).toMatchObject({
      runId,
      candidateId: 'c01',
      pairId: 'pair-001',
      sourceId: 's01',
      passageId: 'r2',
      anchor: { kind: 'csv', row: 2, firstColumn: 1, lastColumn: 2 },
      claimSha256: sha256Text(candidateText),
      contextSha256: expectedContextSha,
      requestedModel: 'synthetic-screener',
      versionLabel: 'v2026-12-synthetic',
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      availability: 'available',
      reason: null,
      formulaCacheDependent: false,
      fullQuoteScreened: true,
      gaps: [],
      gapsOmitted: 0,
    });

    // Phase 1 calibration guard: ZERO label or distribution fields anywhere in the browser run/review DTO
    // (neither in bundle.screens nor in screenBindings).
    expect(view.bundle?.screens).toEqual([{
      pairId: 'pair-001',
      availability: 'available',
      modelId: 'synthetic-screener',
      reason: null,
    }]);
    expect('label' in binding).toBe(false);
    expect('distribution' in binding).toBe(false);
    const serializedReview = JSON.stringify(view);
    for (const leaked of ['"label"', '"distribution"', 'supports_text', 'contradicts_text', 'does_not_address', 'insufficient_context']) {
      expect(serializedReview).not.toContain(leaked);
    }

    // Proposal claim digests use lossless UTF-16LE hashing and distinguish changed wording.
    expect(view.proposalClaimDigests?.p01).toBe(sha256Text('Different wording than screened candidate.'));
    expect(view.proposalClaimDigests?.p01).not.toBe(binding.claimSha256);
    expect(view.proposalClaimDigests?.p02).toBe(binding.claimSha256);

    // PR 1D browser-review metadata (screenBindings, proposalClaimDigests, sourcePassages, existingRoles,
    // citationOptions, rubricVersion, versionLabel) never enters model-facing tool results.
    // (Existing D5 screen_pairs tool responses are intentionally unchanged per design spec §7.)
    const modelPayloads = app.sent.map(buf => buf.toString('utf8')).join('\n');
    for (const forbidden of [
      'screenBindings',
      'claimSha256',
      'contextSha256',
      'proposalClaimDigests',
      'existingRoles',
      'sourcePassages',
      'citationOptions',
      'fullQuoteScreened',
      'rubricVersion',
      'v2026-12-synthetic',
    ]) {
      expect(modelPayloads).not.toContain(forbidden);
    }
  } finally {
    await app.close();
  }
});

test('existingRoles extracts <=200-char roles strictly from the engagement document and excludes AI-invented or oversized roles', async () => {
  const exact200 = 'R'.repeat(200);
  const over200 = 'X'.repeat(201);
  const app = await createFixture({
    customizeDoc(doc) {
      doc.context.responsibleStaffRole = 'Engagement Lead';
      doc.discovery.responses.push({
        id: 'resp_0000000000000001',
        status: 'active',
        questionId: QUESTION,
        respondentRole: 'Warehouse Supervisor',
        respondentRef: 'person-1',
        recordedByRole: 'Discovery Analyst',
        recordedAt: T0,
        text: 'Existing response',
        evidenceLabel: 'reported',
      });
      doc.discovery.followUps.push({
        id: 'fu_0000000000000001',
        status: 'active',
        text: 'Existing follow-up',
        ownerRole: exact200,
        condition: 'Verify schedule',
        state: 'open',
      });
      doc.scope.unknowns.push({
        id: 'unk_0000000000000001',
        status: 'active',
        statement: 'Existing unknown',
        critical: false,
        ownerRole: over200,
        resolutionCondition: 'Confirm cutoff',
        blocks: [],
      });
      doc.delivery.supportRole = 'Support Manager';
      doc.delivery.handoffRole = 'Handoff Coordinator';
    },
  });
  try {
    const invented = 'Invented AI Chief Quantum Role';
    const { view } = await app.runAndReview(
      [['notes.txt', Buffer.from(`Spoke with ${invented} about orders.`)]],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: `The ${invented} approved exports.`, sourceRefs: [a.ref(0)] }],
    );
    expect(view.status).toBe('ready');
    expect(view.existingRoles).toContain(exact200);
    expect(view.existingRoles).not.toContain(over200);
    expect(view.existingRoles).not.toContain(invented);
    expect(view.existingRoles).toEqual([
      'Discovery Analyst',
      'Engagement Lead',
      'Handoff Coordinator',
      exact200,
      'Support Manager',
      'Warehouse Supervisor',
    ].sort((left, right) => left.localeCompare(right)));
  } finally {
    await app.close();
  }
});

test('allocates bounded passages fairly across many large sources without starving later sources', async () => {
  const app = await createFixture();
  try {
    const makeCsv = (prefix: string, rows: number) =>
      ['Key,Val', ...Array.from({ length: rows }, (_, i) => `${prefix}${i + 1},Detail${i + 1}`)].join('\n') + '\n';
    // 5 sources x 70 eligible rows = 350 eligible (> MAX_REVIEW_PASSAGES_TOTAL 256).
    const files: [string, Buffer][] = [
      ['s1.csv', Buffer.from(makeCsv('A', 70))],
      ['s2.csv', Buffer.from(makeCsv('B', 70))],
      ['s3.csv', Buffer.from(makeCsv('C', 70))],
      ['s4.csv', Buffer.from(makeCsv('D', 70))],
      ['s5.csv', Buffer.from(makeCsv('E', 70))],
    ];
    const { view } = await app.runAndReview(files, a => [
      { kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Multi-source claim', sourceRefs: [a.ref(4, 1)] },
    ]);
    expect(view.status).toBe('ready');
    expect(view.sourcePassages).toHaveLength(5);
    expect(view.citationOptions).toHaveLength(256);
    expect(view.citationOptionsOmitted).toBe(350 - 256);
    // Every single source — including the 5th source — receives a fair share (~51-52 passages), zero starvation.
    for (const source of view.sourcePassages!) {
      expect(source.passages.length).toBeGreaterThanOrEqual(51);
      expect(source.passages.length).toBeLessThanOrEqual(52);
    }
  } finally {
    await app.close();
  }
});

test('attaches formula-cache and extraction-gap metadata directly to partial sub-anchor citations and flags DOCX multi-passage shared anchors as partial', async () => {
  const ct = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const rd = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const docNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const longPara = 'A'.repeat(9000) + ' tail-segment';
  const longDocx = fixtureZip({
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="' + docNs + '"><w:body><w:p><w:r><w:t>' + longPara + '</w:t></w:r></w:p></w:body></w:document>',
  });
  const formulaXlsx = fixtureZip({
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + sheetNs + '" xmlns:r="' + rd + '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheetNs + '"><sheetData>'
      + '<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Total</t></is></c></row>'
      + '<row r="2"><c r="A2" t="inlineStr"><is><t>Orders</t></is></c><c r="B2" t="str"><f>SUM(C1:C2)</f><v>99</v></c></row>'
      + '</sheetData></worksheet>',
  });

  const candidateText = 'Long paragraph tail claim.';
  const app = await createFixture({
    separateScreener: true,
    candidateText,
    screenPairIds: ['pair-002'],
  });
  try {
    const { view } = await app.runAndReview(
      [['long.docx', longDocx], ['sheet.xlsx', formulaXlsx]],
      a => {
        const docxRef = a.ref(0, 0);
        const xlsxRow = a.ref(1, 1);
        // Sub-anchor citing only cell B2 inside row A2:B2.
        const subCellRef: SourceRef = {
          ...xlsxRow,
          anchor: { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'B2' },
        };
        return [
          { kind: 'response', proposalId: 'p01', questionProposalId: null, text: candidateText, sourceRefs: [docxRef] },
          { kind: 'response', proposalId: 'p02', questionProposalId: null, text: 'Cached total is 99.', sourceRefs: [subCellRef] },
        ];
      },
    );
    expect(view.status).toBe('ready');
    // DOCX tail passage (pair-002) shares the paragraph anchor with the 8000-char first slice,
    // so passage.text !== full resolved paragraph quote -> fullQuoteScreened must be false!
    expect(view.screenBindings).toHaveLength(1);
    expect(view.screenBindings![0].fullQuoteScreened).toBe(false);
    // Shared-anchor split DOCX chunks are deduplicated to 1 review passage slot (zero duplicate full-paragraph quotes),
    // and oversized display quotes (>8,192 chars) are bounded in review.passages, sourcePassages, and citationOptions.
    const docxSourcePassages = view.sourcePassages!.find(s => s.name === 'long.docx')!;
    expect(docxSourcePassages.passages).toHaveLength(1);
    expect(docxSourcePassages.passagesOmitted).toBe(0);
    expect(docxSourcePassages.passages[0].citation.quote.length).toBeLessThanOrEqual(8192);
    expect(docxSourcePassages.passages[0].citation.quote.endsWith('…')).toBe(true);
    const p01Citation = view.passages!.find(p => p.proposalId === 'p01')!.citations[0];
    expect(p01Citation.quote.length).toBeLessThanOrEqual(8192);
    expect(p01Citation.quote.endsWith('…')).toBe(true);

    // Partial sub-anchor citation B2 on p02 carries formulaCacheDependent and formula_not_evaluated gap directly.
    const p02Passages = view.passages!.find(p => p.proposalId === 'p02')!;
    expect(p02Passages.citations).toHaveLength(1);
    expect(p02Passages.citations[0].formulaCacheDependent).toBe(true);
    expect(p02Passages.citations[0].gaps?.map(g => g.code)).toContain('formula_not_evaluated');
  } finally {
    await app.close();
  }
});

test('beyond-cap original citations preserve context-passage formula-cache and extraction-gap warnings', async () => {
  const ct = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const rd = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const dataRows = Array.from({ length: 68 }, (_, i) => {
    const r = i + 2;
    return `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Row${r}</t></is></c></row>`;
  }).join('');
  const xlsx = fixtureZip({
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + sheetNs + '" xmlns:r="' + rd + '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheetNs + '"><sheetData>'
      + '<row r="1"><c r="A1" t="str"><f>CONCAT("Header","1")</f><v>Header1</v></c></row>'
      + dataRows
      + '</sheetData></worksheet>',
  });

  const app = await createFixture();
  try {
    const { view } = await app.runAndReview(
      [['tall.xlsx', xlsx]],
      a => {
        const firstData = a.ref(0, 1);
        const beyondCapRow68: SourceRef = {
          ...firstData,
          anchor: { kind: 'xlsx', sheet: 1, firstCell: 'A68', lastCell: 'A68' },
        };
        return [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Row 68 claim', sourceRefs: [beyondCapRow68] }];
      },
    );
    expect(view.status).toBe('ready');
    expect(view.sourcePassages![0].passages).toHaveLength(64);
    expect(view.sourcePassages![0].passagesOmitted).toBe(4);
    // Row 68 is beyond the 64-passage display cap, yet its citation in review.passages inherits
    // the formula-cache & formula_not_evaluated warning from header A1 via contextPassageIds.
    const p01Citation = view.passages!.find(p => p.proposalId === 'p01')!.citations[0];
    expect(p01Citation.quote).toBe('Row68');
    expect(p01Citation.formulaCacheDependent).toBe(true);
    expect(p01Citation.gaps?.map(g => g.code)).toContain('formula_not_evaluated');
  } finally {
    await app.close();
  }
});

test('allocates the 1 MiB review quote-char budget round-robin across sources so long earlier passages never starve later sources', async () => {
  const app = await createFixture();
  try {
    // 3 sources x 40 x 7,800-char passages (~1.87M emitted chars each if sequential -> 1 MiB budget hits ~67 passages total).
    const makeLongTxt = (label: string) =>
      Array.from({ length: 40 }, (_, i) => `${label}-${i + 1}: ` + 'x'.repeat(7_800)).join('\n\n');
    const files: [string, Buffer][] = [
      ['long1.txt', Buffer.from(makeLongTxt('S1'))],
      ['long2.txt', Buffer.from(makeLongTxt('S2'))],
      ['long3.txt', Buffer.from(makeLongTxt('S3') + '\n\nShort trailing passage.')],
    ];
    const { view } = await app.runAndReview(files, a => [
      { kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Long multi-source claim', sourceRefs: [a.ref(2, 0)] },
    ]);
    expect(view.status).toBe('ready');
    expect(view.sourcePassages).toHaveLength(3);
    const counts = view.sourcePassages!.map(s => s.passages.length);
    // Round-robin distributes ~22 long passages to every source (zero starvation of source 3),
    // and shorter subsequent passages that fit in remaining budget are still included!
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(20);
    expect(view.sourcePassages![2].passages.some(p => p.citation.quote === 'Short trailing passage.')).toBe(true);
    const totalEmittedChars = view.citationOptions!.reduce((sum, item) => sum + 2 * item.quote.length, 0);
    expect(totalEmittedChars).toBeLessThanOrEqual(1024 * 1024);
  } finally {
    await app.close();
  }
});

test('PR 2C: host viewDiscovery strips label/distribution unless verified AND (exact trial flag or manifest humanTrialPassed)', async () => {
  const makeRegistry = (endpoint: string, humanTrialPassed?: boolean): CalibrationRegistry => {
    const entry: TrustedCalibrationEntry = {
      format: MEASURED_CALIBRATION_RECORD_FORMAT,
      schemaVersion: 1,
      qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
      verdict: 'pass',
      gateFailures: [],
      datasetDigest: '1'.repeat(64),
      protocolDigest: '2'.repeat(64),
      reportDigest: '3'.repeat(64),
      endpoint,
      expectedServingModel: 'synthetic-screener',
      task: CALIBRATION_TASK,
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
      approvedBy: 'owner-review',
      approvedAt: '2026-12-08T12:00:00Z',
      ...(humanTrialPassed !== undefined ? { humanTrialPassed } : {}),
    };
    const rawBytes = Buffer.from(JSON.stringify({
      format: CALIBRATION_MANIFEST_FORMAT,
      schemaVersion: 1,
      attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
      entries: [entry],
    }), 'utf8');
    const expectedSha256 = createHash('sha256').update(rawBytes).digest('hex');
    return createCalibrationRegistry({ kind: 'verified_bytes', rawBytes, expectedSha256 });
  };

  const runCase = async (cfg: Parameters<typeof createFixture>[0]) => {
    const app = await createFixture({
      separateScreener: true,
      candidateText: 'ERP records the synthetic order.',
      screenPairIds: ['pair-001'],
      ...cfg,
    });
    try {
      const { view } = await app.runAndReview(
        [['orders.csv', Buffer.from('Item,Status\nOrder100,ERP records the synthetic order.\n')]],
        a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0, 1)] }],
      );
      expect(view).toMatchObject({ status: 'ready' });
      return view;
    } finally {
      await app.close();
    }
  };

  // 1. Verified manifest WITHOUT humanTrialPassed and flag off (or non-exact 'ON') -> inactive & stripped!
  for (const env of [{}, { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'ON' }, { [DISCOVERY_TRIAGE_TRIAL_ENV]: ' on ' }]) {
    const view = await runCase({
      environment: env,
      makeCalibrationRegistry: origin => makeRegistry(origin),
    });
    expect(view.calibrationStatus).toBe('verified');
    expect(view.calibratedTriageActive).toBe(false);
    expect(view.triageMode).toBe('inactive');
    expect(view.screenBindings?.[0]).not.toHaveProperty('label');
    expect(view.screenBindings?.[0]).not.toHaveProperty('distribution');
    expect(view.bundle?.screens[0]).not.toHaveProperty('label');
    expect(view.bundle?.screens[0]).not.toHaveProperty('distribution');
  }

  // 2. Verified manifest + exact BLUEPRINT_DISCOVERY_TRIAGE_TRIAL=on -> trial active with calibrated label & distribution
  const trialView = await runCase({
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin),
  });
  expect(trialView.calibrationStatus).toBe('verified');
  expect(trialView.calibratedTriageActive).toBe(true);
  expect(trialView.triageMode).toBe('trial');
  expect(trialView.screenBindings?.[0]).toMatchObject({
    label: 'supports_text',
    distribution: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.1, insufficient_context: 0.1 },
  });

  // 3. Verified manifest WITH humanTrialPassed: true and flag OFF -> released active with calibrated label & distribution
  const releasedView = await runCase({
    environment: {},
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
  });
  expect(releasedView.calibrationStatus).toBe('verified');
  expect(releasedView.calibratedTriageActive).toBe(true);
  expect(releasedView.triageMode).toBe('released');
  expect(releasedView.screenBindings?.[0]).toMatchObject({
    label: 'supports_text',
    distribution: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.1, insufficient_context: 0.1 },
  });

  // 4. Drifted model even WITH trial flag on + humanTrialPassed: true -> unverified, inactive, stripped!
  const driftedView = await runCase({
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    screenerReplyModel: 'drifted-uncalibrated-model',
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
  });
  expect(driftedView.calibrationStatus).toBe('unverified');
  expect(driftedView.calibrationReason).toBe('model_drift');
  expect(driftedView.calibratedTriageActive).toBe(false);
  expect(driftedView.triageMode).toBe('inactive');
  expect(driftedView.screenBindings?.[0]).not.toHaveProperty('label');
  expect(driftedView.screenBindings?.[0]).not.toHaveProperty('distribution');

  // 5. Beyond-64-passage source: an uncited contradicting passage at row 66 (65th eligible passage) stays
  //    inspectable (quote and location) as read-only triageConflictPassages evidence, while the citable passages
  //    stay exactly the 64 source-order rows (r2..r65) so MAX_REVIEW_PASSAGES_PER_SOURCE holds.
  const seventyRowsCsv = [
    'Item,Note',
    ...Array.from({ length: 70 }, (_, idx) => `Row${idx + 1},Detail for row ${idx + 1}${idx === 64 ? ' — DIRECT CONTRADICTION' : ''}`),
  ].join('\n') + '\n';
  const bigApp = await createFixture({
    separateScreener: true,
    candidateText: 'ERP records the synthetic order.',
    screenPairIds: ['pair-001', 'pair-065'],
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: pairId => pairId === 'pair-065'
      ? { choice: 'contradicts_text', probabilities: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 } }
      : { choice: 'supports_text', probabilities: { supports_text: 0.90, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 } },
  });
  try {
    const { view: bigView } = await bigApp.runAndReview(
      [['many-rows.csv', Buffer.from(seventyRowsCsv)]],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0, 1)] }],
    );
    expect(bigView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    const passages = bigView.sourcePassages?.[0]?.passages ?? [];
    expect(passages.map(p => p.passageId)).toEqual(Array.from({ length: 64 }, (_, idx) => 'r' + (idx + 2)));
    expect(bigView.citationOptions?.some(c => c.quote.includes('DIRECT CONTRADICTION'))).toBe(false);
    const conflictEvidence = bigView.triageConflictPassages ?? [];
    expect(conflictEvidence).toHaveLength(1);
    expect(conflictEvidence[0].citation.quote).toContain('DIRECT CONTRADICTION');
    expect(conflictEvidence[0].anchor).toEqual(bigView.screenBindings?.find(b => b.pairId === 'pair-065')?.anchor);
    expect(bigView.screenBindings?.find(b => b.pairId === 'pair-065')).toMatchObject({
      passageId: 'r66',
      label: 'contradicts_text',
    });
  } finally {
    await bigApp.close();
  }

  // 6. P2-1 + P2-4 (revised in rebase round 4): 5 sources x 70 rows with 65 contradicting screens in source 0.
  //    The citable passages are exactly the source-order selection within MAX_REVIEW_PASSAGES_PER_SOURCE (64)
  //    and MAX_REVIEW_PASSAGES_TOTAL (256) — triage never displaces one. The contradicting rows source order left
  //    out (r54..r66 = 13 rows) arrive only as read-only triageConflictPassages (bounded at 24), strongest
  //    (TOP-CONTRADICTION r66) first. Once the draft mutates (stale: true), force calibratedTriageActive: false & strip!
  const makeCsv70 = (prefix: string) => [
    'Item,Note',
    ...Array.from({ length: 70 }, (_, idx) => `${prefix}${idx + 1},Detail ${idx + 1}${prefix === 'S1-' && idx === 64 ? ' TOP-CONTRADICTION' : ''}`),
  ].join('\n') + '\n';
  const multiApp = await createFixture({
    separateScreener: true,
    candidateText: 'ERP records the synthetic order.',
    screenPairIds: Array.from({ length: 65 }, (_, idx) => `pair-${String(idx + 1).padStart(3, '0')}`),
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: pairId => pairId === 'pair-065'
      ? { choice: 'contradicts_text', probabilities: { supports_text: 0.01, contradicts_text: 0.97, does_not_address: 0.01, insufficient_context: 0.01 } }
      : { choice: 'contradicts_text', probabilities: { supports_text: 0.05, contradicts_text: 0.80, does_not_address: 0.08, insufficient_context: 0.07 } },
  });
  try {
    const { runId, view: multiView } = await multiApp.runAndReview(
      [
        ['s1.csv', Buffer.from(makeCsv70('S1-'))],
        ['s2.csv', Buffer.from(makeCsv70('S2-'))],
        ['s3.csv', Buffer.from(makeCsv70('S3-'))],
        ['s4.csv', Buffer.from(makeCsv70('S4-'))],
        ['s5.csv', Buffer.from(makeCsv70('S5-'))],
      ],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0, 1)] }],
    );
    expect(multiView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    // Source order offers 52 + 4 x 51 = 256 citable passages, identical to a triage-off review.
    expect(multiView.citationOptions).toHaveLength(256);
    expect(multiView.sourcePassages!.map(source => source.passages.length)).toEqual([52, 51, 51, 51, 51]);
    expect(multiView.sourcePassages![0].passages.map(p => p.passageId)).toEqual(Array.from({ length: 52 }, (_, idx) => 'r' + (idx + 2)));
    expect(multiView.sourcePassages![0].passagesOmitted).toBe(70 - 52);
    const conflictQuotes = (multiView.triageConflictPassages ?? []).map(entry => entry.citation.quote);
    expect(conflictQuotes).toHaveLength(13);
    expect(conflictQuotes[0]).toContain('TOP-CONTRADICTION');
    expect(conflictQuotes.slice(1).every(quote => !quote.includes('TOP-CONTRADICTION'))).toBe(true);

    // Mutate session.document (simulating ordinary draft edit) -> stale review MUST disable calibrated triage & strip labels/distributions!
    multiApp.session.document = { ...multiApp.session.document };
    const staleResp = await multiApp.call<DiscoveryReviewDto>('run/review', { runId });
    expect(staleResp.status).toBe(200);
    expect(staleResp.body).toMatchObject({
      status: 'ready',
      stale: true,
      calibratedTriageActive: false,
      triageMode: 'inactive',
    });
    for (const binding of staleResp.body.screenBindings ?? []) {
      expect(binding).not.toHaveProperty('label');
      expect(binding).not.toHaveProperty('distribution');
      expect(binding).not.toHaveProperty('excerptScreen');
    }
    expect(staleResp.body.triageConflictPassages).toEqual([]);
  } finally {
    await multiApp.close();
  }

  // 7. P2-1 multi-claim (revised in rebase round 4): Claim A has 64 stronger contradictions on r3..r66 (0.95),
  //    Claim B has 1 weaker contradiction on r2 (0.75). Source order already delivers r2..r65, so Claim B's sole
  //    driving quote stays citable and only Claim A's r66 (data row 65) arrives as read-only conflict evidence.
  const sixtySixRowsCsv = [
    'Item,Note',
    ...Array.from({ length: 66 }, (_, idx) => `Row${idx + 1},Detail ${idx + 1}${idx === 0 ? ' CLAIM-B-SOLE-CONFLICT' : ''}`),
  ].join('\n') + '\n';
  // 2 candidates x 66 eligible passages = 132 pairs, capped at 120 screenable:
  // c01 (Claim A) gets pair-001 (r2) .. pair-066 (r67); c02 (Claim B) gets pair-067 (r2) .. pair-120 (r55).
  // Screen Claim A on r3..r66 (pair-002..pair-065, 64 strong contradictions) + Claim B on r2 (pair-067, 1 weaker contradiction).
  const twoClaimPairs = [
    ...Array.from({ length: 64 }, (_, idx) => `pair-${String(idx + 2).padStart(3, '0')}`),
    'pair-067',
  ];
  const twoClaimApp = await createFixture({
    separateScreener: true,
    candidates: [
      { candidateId: 'c01', text: 'Claim A with 64 strong conflicts.', sourceRefs: [] },
      { candidateId: 'c02', text: 'Claim B with 1 weaker conflict.', sourceRefs: [] },
    ],
    screenPairIds: twoClaimPairs,
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: pairId => pairId === 'pair-067'
      ? { choice: 'contradicts_text', probabilities: { supports_text: 0.05, contradicts_text: 0.75, does_not_address: 0.10, insufficient_context: 0.10 } }
      : { choice: 'contradicts_text', probabilities: { supports_text: 0.01, contradicts_text: 0.95, does_not_address: 0.02, insufficient_context: 0.02 } },
  });
  try {
    const { view: twoClaimView } = await twoClaimApp.runAndReview(
      [['two-claims.csv', Buffer.from(sixtySixRowsCsv)]],
      a => [
        { kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'Claim A with 64 strong conflicts.', sourceRefs: [a.ref(0, 66)] },
        { kind: 'response', proposalId: 'p02', questionProposalId: null, text: 'Claim B with 1 weaker conflict.', sourceRefs: [a.ref(0, 66)] },
      ],
    );
    expect(twoClaimView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    // Source order offers r2..r65 (64, unchanged); Claim A's contradicting r66 arrives as read-only conflict evidence.
    expect(twoClaimView.sourcePassages![0].passages.map(p => p.passageId)).toEqual(Array.from({ length: 64 }, (_, idx) => 'r' + (idx + 2)));
    expect((twoClaimView.triageConflictPassages ?? []).map(entry => entry.citation.quote)).toEqual([expect.stringContaining('Row65')]);
    expect(twoClaimView.sourcePassages![0].passages.some(p => p.passageId === 'r2' && p.citation.quote.includes('CLAIM-B-SOLE-CONFLICT'))).toBe(true);
  } finally {
    await twoClaimApp.close();
  }

  // 8. P2-2 + P2-5 (revised in rebase round 4): Two sources — partial split-DOCX contradiction (available,
  //    fullQuoteScreened === false) at paragraph 65 (beyond the 64-passage cap) alongside a 70-row second CSV ->
  //    the binding carries NO citation-level label/distribution, but reports an excerpt-scoped conflict signal
  //    (excerptScreen) with the whole screened tail; paragraph 65 arrives only as read-only conflict evidence,
  //    while the citable passages stay paragraphs 1..64 and second.csv's 64 source-order rows.
  const ct = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const rd = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const docNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  // The screened tail (everything after the first 8,000 characters) is 1,619 characters: longer than any
  // preview-sized excerpt cap, and within the 4 KiB screen-input limit.
  const longPara = 'P'.repeat(9600) + ' tail-contradiction';
  const docxParagraphs = [
    ...Array.from({ length: 64 }, (_, idx) => `<w:p><w:r><w:t>Docx paragraph ${idx + 1}</w:t></w:r></w:p>`),
    `<w:p><w:r><w:t>${longPara}</w:t></w:r></w:p>`,
  ].join('');
  const partialDocx = fixtureZip({
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="' + docNs + '"><w:body>' + docxParagraphs + '</w:body></w:document>',
  });
  // Paragraph 1..64 -> pair-001..pair-064; paragraph 65 splits into pair-065 (first 8000 chars) + pair-066 (short tail chunk!).
  const docxApp = await createFixture({
    separateScreener: true,
    candidateText: 'ERP records the synthetic order.',
    screenPairIds: ['pair-066'],
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: () => ({
      choice: 'contradicts_text',
      probabilities: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
    }),
  });
  try {
    const { view: docxView } = await docxApp.runAndReview(
      [
        ['partial.docx', partialDocx],
        ['second.csv', Buffer.from(makeCsv70('S2-'))],
      ],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0)] }],
    );
    expect(docxView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    expect(docxView.screenBindings).toHaveLength(1);
    expect(docxView.screenBindings![0]).toMatchObject({
      pairId: 'pair-066',
      availability: 'available',
      fullQuoteScreened: false,
      anchor: { kind: 'docx', block: 65, row: null, cell: null },
    });
    expect(docxView.screenBindings![0]).not.toHaveProperty('label');
    expect(docxView.screenBindings![0]).not.toHaveProperty('distribution');
    const excerptScreen = (docxView.screenBindings![0] as unknown as { excerptScreen?: { label: string; distribution: Record<string, number>; excerpt: string; excerptTruncated: boolean } }).excerptScreen;
    expect(excerptScreen).toMatchObject({
      label: 'contradicts_text',
      distribution: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
      excerptTruncated: false,
    });
    // The excerpt is exactly the screened text, not a clipped preview of it.
    expect(excerptScreen!.excerpt).toBe(longPara.slice(8000));
    expect(excerptScreen!.excerpt.length).toBeGreaterThan(1_024);
    expect((docxView.triageConflictPassages ?? []).map(entry => entry.anchor)).toEqual([{ kind: 'docx', block: 65, row: null, cell: null }]);
    const docxSource = docxView.sourcePassages!.find(s => s.name === 'partial.docx');
    const secondSource = docxView.sourcePassages!.find(s => s.name === 'second.csv');
    expect(docxSource).toBeDefined();
    const docxBlocks = docxSource!.passages.map(p => (p.anchor.kind === 'docx' ? p.anchor.block : -1));
    expect(docxBlocks).toEqual(Array.from({ length: 64 }, (_, idx) => idx + 1));
    expect(secondSource).toBeDefined();
    expect(secondSource!.passages).toHaveLength(64);
  } finally {
    await docxApp.close();
  }

  // 9. Evidence caps: 36 contradicting rows beyond source order and 30 partial-quote excerpt contradictions.
  //    Each list stops at 24 entries and keeps the strongest (primary first, then by score).
  // Contradicts is the argmax; values are exact to three decimals and sum to 1.
  const contradictionFor = (score: number) => {
    const contradicts = Number(score.toFixed(3));
    return {
      choice: 'contradicts_text' as const,
      probabilities: { supports_text: Number((0.9 - contradicts).toFixed(3)), contradicts_text: contradicts, does_not_address: 0.05, insufficient_context: 0.05 },
    };
  };
  const pairNumber = (pairId: string) => Number(pairId.slice('pair-'.length));
  const pairIdOf = (n: number) => 'pair-' + String(n).padStart(3, '0');
  const hundredRowsCsv = ['Item,Note', ...Array.from({ length: 100 }, (_, idx) => 'Row' + (idx + 1) + ',Detail ' + (idx + 1))].join('\n') + '\n';
  // pair-N screens data row N (passage r(N+1)); source order delivers pair-001..pair-064.
  const capApp = await createFixture({
    separateScreener: true,
    candidateText: 'ERP records the synthetic order.',
    screenPairIds: Array.from({ length: 36 }, (_, idx) => pairIdOf(idx + 65)),
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: pairId => contradictionFor(0.50 + (pairNumber(pairId) - 64) * 0.01),
  });
  try {
    const { view: capView } = await capApp.runAndReview(
      [['hundred.csv', Buffer.from(hundredRowsCsv)]],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0, 1)] }],
    );
    expect(capView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    expect(capView.sourcePassages![0].passages).toHaveLength(64);
    // Strongest (data row 100) first, then by score down to data row 77; rows 65..76 do not fit.
    expect((capView.triageConflictPassages ?? []).map(entry => entry.citation.quote.split('\t')[0]))
      .toEqual(Array.from({ length: 24 }, (_, idx) => 'Row' + (100 - idx)));
  } finally {
    await capApp.close();
  }

  // 30 long DOCX paragraphs each split into a head (too large to screen) and a screened tail: pair-(2k) is the
  // tail of paragraph k. Only the 24 strongest tail contradictions carry an excerpt.
  const excerptParagraphs = Array.from({ length: 30 }, (_, idx) => '<w:p><w:r><w:t>' + 'P'.repeat(9000) + ' tail-' + (idx + 1) + '</w:t></w:r></w:p>').join('');
  const manyExcerptsDocx = fixtureZip({
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="' + docNs + '"><w:body>' + excerptParagraphs + '</w:body></w:document>',
  });
  const tailPairIds = Array.from({ length: 30 }, (_, idx) => pairIdOf(2 * (idx + 1)));
  const excerptCapApp = await createFixture({
    separateScreener: true,
    candidateText: 'ERP records the synthetic order.',
    screenPairIds: tailPairIds,
    environment: { [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' },
    makeCalibrationRegistry: origin => makeRegistry(origin, true),
    screenerChoiceForPair: pairId => contradictionFor(0.50 + pairNumber(pairId) * 0.005),
  });
  try {
    const { view: excerptCapView } = await excerptCapApp.runAndReview(
      [['many-excerpts.docx', manyExcerptsDocx]],
      a => [{ kind: 'response', proposalId: 'p01', questionProposalId: null, text: 'ERP records the synthetic order.', sourceRefs: [a.ref(0)] }],
    );
    expect(excerptCapView).toMatchObject({ status: 'ready', calibrationStatus: 'verified', calibratedTriageActive: true });
    const tailBindings = (excerptCapView.screenBindings ?? []).filter(binding => tailPairIds.includes(binding.pairId));
    expect(tailBindings).toHaveLength(30);
    expect(tailBindings.every(binding => binding.fullQuoteScreened === false && binding.availability === 'available')).toBe(true);
    const withExcerpt = tailBindings.filter(binding => binding.excerptScreen !== undefined).map(binding => binding.pairId).sort();
    // The 24 strongest tails are paragraphs 7..30 (pair-014..pair-060).
    expect(withExcerpt).toEqual(tailPairIds.slice(6).sort());
  } finally {
    await excerptCapApp.close();
  }
});
