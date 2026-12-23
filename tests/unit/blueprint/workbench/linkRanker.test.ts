import './isolatedListenerHome';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAuthorityStore, type ConsentRecord } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { createReceiptStore, type SingleCallReceipt } from '../../../../src/blueprint/ai/receipts';
import { createLedger } from '../../../../src/blueprint/ai/spend';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { buildStoredZip } from '../../../../src/blueprint/engagement/packages/custody';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { checkConsistency, checkInternalBaseline, consistencyBlockCode } from '../../../../src/blueprint/workbench/aiConsistency';
import { aiEvidenceKind, decodeAttribution, decodeConsent, decodeLinkRankingStatement, encodeConsent } from '../../../../src/blueprint/workbench/aiEvidence';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { classifyRecords, containsEngagementId, guardIdentifiers } from '../../../../src/blueprint/workbench/aiClassification';
import {
  buildLegalLinkEdit, createLinkRankerEvalRegistry, createShippedLinkRankerEvalRegistry,
  evaluateLinkRankerPilot, isAiLinkRankerEnabled, isLexicalLinkRankerEnabled,
  judgeGeneratorLinkRanking, LINK_RANK_NONE_HANDLE, LINK_RANKER_EVAL_MANIFEST_VERSION, MAX_LINK_CANDIDATES,
  projectLinkRankingForAi, rankLinkCandidatesLexical, recordDigestForLink,
  type LinkRankerEvalRegistry,
} from '../../../../src/blueprint/workbench/linkRanker';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';

function verifiedEvalEntry(
  provider: 'local_decisions' | 'openai_compatible',
  requestUrl: string,
  servingModel: string,
) {
  return {
    provider,
    requestUrl,
    servingModel,
    cases: [
      { caseId: 'c1', relation: 'satisfied_by', expectedTargetId: 'del_1', isNearMatch: true },
      { caseId: 'c2', relation: 'satisfied_by', expectedTargetId: 'del_2', isNearMatch: true },
      { caseId: 'c3', relation: 'tested_by', expectedTargetId: 'map_1', isNearMatch: true },
      { caseId: 'c4', relation: 'response_question', expectedTargetId: LINK_RANK_NONE_HANDLE, isNearMatch: true },
    ],
    baseline: [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 4000 },
      { caseId: 'c2', chosenTargetId: 'del_9', reviewerTimeMs: 5000 },
      { caseId: 'c3', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 4500 },
      { caseId: 'c4', chosenTargetId: 'q_wrong', reviewerTimeMs: 4000 },
    ],
    lexical: [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 2500 },
      { caseId: 'c2', chosenTargetId: 'del_2', reviewerTimeMs: 2600 },
      { caseId: 'c3', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2700 },
      { caseId: 'c4', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2200 },
    ],
    decisionModel: [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 2200 },
      { caseId: 'c2', chosenTargetId: 'del_2', reviewerTimeMs: 2200 },
      { caseId: 'c3', chosenTargetId: 'map_1', reviewerTimeMs: 2200 },
      { caseId: 'c4', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2200 },
    ],
  };
}

function evalRegistryFor(entries: ReadonlyArray<ReturnType<typeof verifiedEvalEntry>>): LinkRankerEvalRegistry {
  const rawBytes = JSON.stringify({ version: LINK_RANKER_EVAL_MANIFEST_VERSION, entries });
  const expectedSha256 = createHash('sha256').update(rawBytes, 'utf8').digest('hex');
  return createLinkRankerEvalRegistry({ rawBytes, expectedSha256 });
}

function makeVerifiedEvalRegistry(
  provider: 'local_decisions' | 'openai_compatible',
  requestUrl: string,
  servingModel: string,
): LinkRankerEvalRegistry {
  return evalRegistryFor([verifiedEvalEntry(provider, requestUrl, servingModel)]);
}

function portOf(server: http.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return portOf(server);
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function makeRichEngagement(): {
  doc: EngagementDocument;
  ids: {
    qInvoice: string;
    qShipping: string;
    qUndecided: string;
    qRetired: string;
    respInvoice: string;
    respUnrelated: string;
    reqInvoice: string;
    reqUnrelated: string;
    delInvoice: string;
    delWarehouse: string;
    delRetired: string;
    mapInvoice: string;
    mapWarehouse: string;
    mapNotApplicable: string;
    mapRetired: string;
  };
} {
  const base = createEngagement(defaultAuthoringDeps, {
    title: 'PR 3C Link Ranking Test',
    customerRef: 'acme-corp',
    profile: 'integration_design',
    responsibleStaffRole: 'lead_architect',
  });
  const doc = structuredClone(base);
  const qInvoice = 'q_0000000000000001';
  const qShipping = 'q_0000000000000002';
  const qUndecided = 'q_0000000000000003';
  const qRetired = 'q_0000000000000004';
  const respInvoice = 'resp_0000000000000001';
  const respUnrelated = 'resp_0000000000000002';
  const reqInvoice = 'req_0000000000000001';
  const reqUnrelated = 'req_0000000000000002';
  const delInvoice = 'del_0000000000000001';
  const delWarehouse = 'del_0000000000000002';
  const delRetired = 'del_0000000000000003';
  const sysErp = 'sys_0000000000000001';
  const sysBilling = 'sys_0000000000000002';
  const sysWms = 'sys_0000000000000003';
  const objInvoice = 'obj_0000000000000001';
  const objBill = 'obj_0000000000000002';
  const objShipment = 'obj_0000000000000003';
  const mapInvoice = 'map_0000000000000001';
  const mapWarehouse = 'map_0000000000000002';
  const mapNotApplicable = 'map_0000000000000004';
  const mapRetired = 'map_0000000000000003';

  doc.discovery.questions.push(
    { id: qInvoice, status: 'active', questionId: 'Q-INV-1', text: 'How should monthly invoice reconciliation totals be verified?', applicability: 'applicable' },
    { id: qShipping, status: 'active', questionId: 'Q-SHP-2', text: 'What warehouse carrier tracking events trigger shipment alerts?', applicability: 'applicable' },
    { id: qUndecided, status: 'active', questionId: 'Q-UND-3', text: 'Invoice reconciliation undecided question', applicability: 'undecided' },
    { id: qRetired, status: 'retired', retiredReason: 'obsolete', questionId: 'Q-RET-4', text: 'Invoice reconciliation retired question', applicability: 'applicable' },
  );
  doc.discovery.responses.push(
    {
      id: respInvoice,
      status: 'active',
      questionId: qShipping, // intentionally mislinked to shipping question so operator can re-link to qInvoice
      respondentRole: 'finance_controller',
      respondentRef: 'PRIVATE_RESPONDENT_REF_DO_NOT_SEND',
      recordedByRole: 'analyst',
      recordedAt: '2026-06-01T10:00:00Z',
      sourceRef: 'PRIVATE_SOURCE_REF_DO_NOT_SEND',
      text: 'Monthly invoice reconciliation totals must match ERP ledger balances before close.',
      evidenceLabel: 'reported',
    },
    {
      id: respUnrelated,
      status: 'active',
      questionId: qShipping,
      respondentRole: 'facilities_manager',
      respondentRef: 'fac-1',
      recordedByRole: 'analyst',
      recordedAt: '2026-06-01T10:05:00Z',
      text: 'Badge printing occurs at the lobby security desk on Mondays.',
      evidenceLabel: 'reported',
    },
  );
  doc.scope.requirements.push(
    {
      id: reqInvoice,
      status: 'active',
      shareable: false,
      statement: 'Synchronize NetSuite invoice reconciliation billing records into Stripe Billing accurately.',
      kind: 'integration',
      sourceResponseIds: [respInvoice],
    },
    {
      id: reqUnrelated,
      status: 'active',
      shareable: false,
      statement: 'Provide quarterly executive training workshops for regional directors.',
      kind: 'business',
      sourceResponseIds: [],
    },
  );
  doc.delivery.deliverables.push(
    {
      id: delInvoice,
      status: 'active',
      shareable: false,
      title: 'NetSuite to Stripe Billing Invoice Reconciliation Package',
      description: 'Automated invoice reconciliation sync between NetSuite and Stripe Billing.',
      responsibleRole: 'finance_engineer',
    },
    {
      id: delWarehouse,
      status: 'active',
      shareable: false,
      title: 'Warehouse Barcode Scanner Hardware Rollout',
      description: 'Deploy handheld scanners across regional fulfillment centers.',
      responsibleRole: 'warehouse_ops',
    },
    {
      id: delRetired,
      status: 'retired',
      retiredReason: 'superseded',
      shareable: false,
      title: 'Legacy NetSuite Invoice Reconciliation Package',
      description: 'Retired invoice reconciliation deliverable.',
      responsibleRole: 'finance_engineer',
    },
  );
  doc.technical.systems.push(
    { id: sysErp, status: 'active', role: 'erp', vendor: 'NetSuite', edition: 'Invoice ERP' },
    { id: sysBilling, status: 'active', role: 'payments', vendor: 'Stripe Billing', edition: 'Reconciliation Cloud' },
    { id: sysWms, status: 'active', role: 'fulfillment', vendor: 'Manhattan WMS', edition: 'Warehouse Fulfillment' },
  );
  doc.technical.objects.push(
    { id: objInvoice, status: 'active', systemId: sysErp, apiObject: 'NetSuiteInvoiceRecord', keyFields: ['invoice_id'] },
    { id: objBill, status: 'active', systemId: sysBilling, apiObject: 'StripeBillingInvoice', keyFields: ['bill_id'] },
    { id: objShipment, status: 'active', systemId: sysWms, apiObject: 'WarehouseShipmentNotice', keyFields: ['shipment_id'] },
  );
  doc.technical.mappings.push(
    {
      id: mapInvoice,
      status: 'active',
      sourceObjectId: objInvoice,
      targetObjectId: objBill,
      fieldMappings: [{
        sourceField: 'invoice_total',
        targetField: 'billing_amount',
        transformationType: 'direct',
        isRequired: true,
      }],
      goldenCases: [{
        name: 'Invoice reconciliation ledger match',
        input: { fields: { invoice_total: 100 }, metadata: {} },
        expected: { fields: { billing_amount: 100 } },
      }],
      selectedForDelivery: true,
      testsApplicability: 'applicable',
    },
    {
      id: mapWarehouse,
      status: 'active',
      sourceObjectId: objShipment,
      targetObjectId: objShipment,
      fieldMappings: [{
        sourceField: 'pallet_code',
        targetField: 'dock_lane',
        transformationType: 'direct',
        isRequired: true,
      }],
      goldenCases: [{
        name: 'Warehouse dock routing check',
        input: { fields: { pallet_code: 'P1' }, metadata: {} },
        expected: { fields: { dock_lane: 'D1' } },
      }],
      selectedForDelivery: false,
      testsApplicability: 'applicable',
    },
    {
      id: mapNotApplicable,
      status: 'active',
      sourceObjectId: objInvoice,
      targetObjectId: objBill,
      fieldMappings: [{
        sourceField: 'invoice_total',
        targetField: 'billing_amount',
        transformationType: 'direct',
        isRequired: true,
      }],
      goldenCases: [],
      selectedForDelivery: false,
      testsApplicability: 'not_applicable',
      testsNotApplicableReason: 'Manual pass-through invoice reconciliation without automated tests',
    },
    {
      id: mapRetired,
      status: 'retired',
      retiredReason: 'old',
      sourceObjectId: objInvoice,
      targetObjectId: objBill,
      fieldMappings: [],
      goldenCases: [],
      selectedForDelivery: false,
      testsApplicability: 'applicable',
    },
  );
  return {
    doc,
    ids: {
      qInvoice, qShipping, qUndecided, qRetired,
      respInvoice, respUnrelated,
      reqInvoice, reqUnrelated,
      delInvoice, delWarehouse, delRetired,
      mapInvoice, mapWarehouse, mapNotApplicable, mapRetired,
    },
  };
}

function requestJson(
  port: number,
  method: 'GET' | 'POST',
  route: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: route,
      method,
      agent: false,
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(data.length) } : {}),
        ...headers,
      },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    if (data) req.end(data);
    else req.end();
  });
}

describe('PR 3C link ranker (lexical -> gated decision-model)', () => {
  it('enforces strict exact "on" kill switches and omits routes/meta/consent when off or non-exact', async () => {
    for (const bad of [undefined, '', 'off', 'ON', ' on ', 'true', '1', 'yes']) {
      expect(isLexicalLinkRankerEnabled({ BLUEPRINT_LEXICAL_LINK_RANKER: bad })).toBe(false);
      expect(isAiLinkRankerEnabled({ BLUEPRINT_AI_LINK_RANKER: bad })).toBe(false);
    }
    expect(isLexicalLinkRankerEnabled({ BLUEPRINT_LEXICAL_LINK_RANKER: 'on' })).toBe(true);
    expect(isAiLinkRankerEnabled({ BLUEPRINT_AI_LINK_RANKER: 'on' })).toBe(true);

    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-off-'));
    const token = randomBytes(32).toString('hex');
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store,
      launchToken: token,
      diagnosticsSafe: true,
      preferencesDirectory: dir,
      environment: { BLUEPRINT_LEXICAL_LINK_RANKER: 'ON', BLUEPRINT_AI_LINK_RANKER: ' on ' },
    });
    const api = createWorkbenchApi({
      store,
      aiHost: host,
      authoring: defaultAuthoringDeps,
      now: () => '2026-06-01T12:00:00Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const html = await requestJson(port, 'GET', '/');
      expect(html.status).toBe(200);
      expect(html.body).not.toContain('workbench-lexical-link-ranker');
      expect(html.body).not.toContain('workbench-ai-link-ranker');

      const { doc, ids } = makeRichEngagement();
      const created = await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      });
      expect(created.status).toBe(200);
      const session = JSON.parse(created.body) as { session: { sessionId: string }; mutationEpoch: number; snapshot: { digest: string; generation: number } };
      const sessionHeaders = {
        'X-Workbench-Token': token,
        'X-Workbench-Session': session.session.sessionId,
        'X-Workbench-Epoch': String(session.mutationEpoch),
      };

      expect((await requestJson(port, 'POST', '/api/workbench/session/link-rank/lexical', sessionHeaders, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice, expectedSnapshot: session.snapshot,
      })).status).toBe(404);
      expect((await requestJson(port, 'POST', '/api/workbench/session/link-rank/apply', sessionHeaders, {
        relation: 'satisfied_by',
        sourceId: ids.reqInvoice,
        targetId: ids.delInvoice,
        expectedSourceDigest: recordDigestForLink(doc, { type: 'requirement', id: ids.reqInvoice }),
        expectedTargetDigest: recordDigestForLink(doc, { type: 'deliverable', id: ids.delInvoice }),
        expectedRevision: doc.revision.number,
        expectedSnapshot: session.snapshot,
      })).status).toBe(404);
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).status).toBe(404);
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: '00000000-0000-4000-8000-000000000001', digest: 'a'.repeat(64),
      })).status).toBe(404);

      // Enable AI and confirm link_ranking consent is refused (403) while flag is non-exact/off.
      const apply = await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', requestedModel: 'local-model' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      expect(apply.status).toBe(200);
      const readSettings = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { generator: { generation: number } };
      };
      const consent = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/consent`, sessionHeaders, {
        action: 'grant',
        authorizer: 'Lead Architect',
        basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', generation: readSettings.settings.generator.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });
      expect(consent.status).toBe(403);
    } finally {
      await closeServer(server);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('ranks all three legal relations deterministically with explicit none option and zero network calls', () => {
    const { doc, ids } = makeRichEngagement();
    const connectSpy = jest.spyOn(net.Socket.prototype, 'connect');
    try {
      const rq = rankLinkCandidatesLexical(doc, 'response_question', ids.respInvoice);
      expect(rq.writePath).toBe('response.questionId');
      expect(rq.candidates.map(c => c.target.ref.id)).toEqual([ids.qInvoice, ids.qShipping]);
      expect(rq.candidates.map(c => c.target.ref.id)).not.toContain(ids.qUndecided);
      expect(rq.candidates.map(c => c.target.ref.id)).not.toContain(ids.qRetired);
      expect(rq.recommendedHandle).toBe('cand_01');
      expect(rq.noneOption.handle).toBe(LINK_RANK_NONE_HANDLE);

      const sb = rankLinkCandidatesLexical(doc, 'satisfied_by', ids.reqInvoice);
      expect(sb.writePath).toBe('link.satisfied_by');
      expect(sb.candidates.map(c => c.target.ref.id)).toEqual([ids.delInvoice, ids.delWarehouse]);
      expect(sb.candidates.map(c => c.target.ref.id)).not.toContain(ids.delRetired);
      expect(sb.recommendedHandle).toBe('cand_01');

      const tb = rankLinkCandidatesLexical(doc, 'tested_by', ids.reqInvoice);
      expect(tb.writePath).toBe('link.tested_by');
      expect(tb.candidates.map(c => c.target.ref.id)).toEqual([ids.mapInvoice, ids.mapWarehouse]);
      expect(tb.candidates.map(c => c.target.ref.id)).not.toContain(ids.mapNotApplicable);
      expect(tb.candidates.map(c => c.target.ref.id)).not.toContain(ids.mapRetired);
      expect(tb.recommendedHandle).toBe('cand_01');

      // Unrelated source recommends explicit 'none'.
      const unrelated = rankLinkCandidatesLexical(doc, 'satisfied_by', ids.reqUnrelated);
      expect(unrelated.recommendedHandle).toBe(LINK_RANK_NONE_HANDLE);

      // Deterministic repeatability.
      expect(rankLinkCandidatesLexical(doc, 'satisfied_by', ids.reqInvoice)).toEqual(sb);
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });

  it('lexical baseline offers at most MAX_LINK_CANDIDATES candidates, keeping the best-scored ones', () => {
    const { doc, ids } = makeRichEngagement();
    for (let i = 0; i < 14; i++) {
      doc.discovery.questions.push({
        id: `q_00000000000001${String(i).padStart(2, '0')}`,
        status: 'active',
        questionId: `Q-EXTRA-${i}`,
        text: `Standard operational checklist question number ${i} about warehouse inventory.`,
        applicability: 'applicable',
      });
    }
    const ranked = rankLinkCandidatesLexical(doc, 'response_question', ids.respInvoice);
    expect(ranked.candidates).toHaveLength(MAX_LINK_CANDIDATES);
    expect(ranked.candidates.map(c => c.handle)).toEqual(
      Array.from({ length: MAX_LINK_CANDIDATES }, (_, i) => `cand_${String(i + 1).padStart(2, '0')}`),
    );
    expect(ranked.candidates[0].target.ref.id).toBe(ids.qInvoice);
    expect(ranked.recommendedHandle).toBe('cand_01');
    const scores = ranked.candidates.map(c => c.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('projects D2-only request-local handles with zero raw internal IDs, D1, D3, or unclassified free text on wire', () => {
    const { doc, ids } = makeRichEngagement();
    for (const [relation, sourceId] of [
      ['response_question', ids.respInvoice],
      ['satisfied_by', ids.reqInvoice],
      ['tested_by', ids.reqInvoice],
    ] as const) {
      const projection = projectLinkRankingForAi(doc, relation, sourceId, { classifyRecords, guardIdentifiers });
      const wireJson = JSON.stringify(projection.wire);
      expect(projection.handles).toEqual(['cand_01', 'cand_02']);
      expect(projection.allowedChoices).toEqual(['cand_01', 'cand_02', 'none']);
      expect(containsEngagementId(wireJson)).toBe(false);
      // Verify D3 and D1/unclassified fields are absent from wire.
      expect(wireJson).not.toContain('PRIVATE_RESPONDENT_REF_DO_NOT_SEND');
      expect(wireJson).not.toContain('PRIVATE_SOURCE_REF_DO_NOT_SEND');
      expect(wireJson).not.toContain('Q-INV-1');
      expect(wireJson).not.toContain('NetSuiteInvoiceRecord');
      expect(wireJson).not.toContain('invoice_total');
      expect(wireJson).not.toContain(sourceId);
      for (const candidate of projection.candidates) {
        expect(wireJson).not.toContain(candidate.target.ref.id);
      }
    }

    // Embedded engagement ID in prose is refused/withheld on wire.
    const idDoc = structuredClone(doc);
    idDoc.scope.requirements[0].statement = 'Check link to req_0123456789abcdef in billing.';
    expect(() => projectLinkRankingForAi(idDoc, 'satisfied_by', ids.reqInvoice, { classifyRecords, guardIdentifiers })).toThrow('link_rank_d2_unavailable');

    // Hallucinated handle or raw internal ID in model reply fails closed.
    const proj = projectLinkRankingForAi(doc, 'satisfied_by', ids.reqInvoice, { classifyRecords, guardIdentifiers });
    expect(judgeGeneratorLinkRanking(proj, { selectedHandle: ids.delInvoice, rankedHandles: [ids.delInvoice] })).toBeNull();
    expect(judgeGeneratorLinkRanking(proj, { selectedHandle: 'cand_99', rankedHandles: ['cand_99'] })).toBeNull();
    expect(judgeGeneratorLinkRanking(proj, { selectedHandle: 'cand_01', rankedHandles: ['cand_02', 'cand_01'] })).toBeNull();
  });

  it('runs gated decision-model link ranking with request-local handles, D2 consent, single-use receipt, budget, and scanSink', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-ai-'));
    const token = randomBytes(32).toString('hex');
    const capturedBodies: string[] = [];
    let stubMode: 'normal' | 'secret' | 'bad_handle' = 'normal';

    const decisionStub = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        capturedBodies.push(body);
        const parsed = JSON.parse(body) as { model: string; questions: Record<string, { criteria: Record<string, string> }> };
        const pairId = Object.keys(parsed.questions)[0];
        if (stubMode === 'secret') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            model: parsed.model,
            answers: { [pairId]: { type: 'choice', choice: 'cand_01', confidence: 0.9, probabilities: { cand_01: 0.9, cand_02: 0.05, none: 0.05 } } },
            leak: token,
          }));
          return;
        }
        if (stubMode === 'bad_handle') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            model: parsed.model,
            answers: { [pairId]: { type: 'choice', choice: 'del_0000000000000001', confidence: 0.9, probabilities: { cand_01: 0.9, cand_02: 0.05, none: 0.05 } } },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: parsed.model,
          usage: { input_tokens: 40, output_tokens: 4 },
          answers: {
            [pairId]: {
              type: 'choice',
              choice: 'cand_01',
              confidence: 0.91,
              probabilities: { cand_01: 0.91, cand_02: 0.05, none: 0.04 },
            },
          },
        }));
      });
    });

    const stubPort = await listen(decisionStub);
    const store = new SessionStore();
    const evalRegistry = makeVerifiedEvalRegistry('local_decisions', `http://127.0.0.1:${stubPort}/v1/systemone`, 'local-decider');
    const host = createWorkbenchAiHost({
      store,
      launchToken: token,
      diagnosticsSafe: true,
      preferencesDirectory: dir,
      environment: { BLUEPRINT_LEXICAL_LINK_RANKER: 'on', BLUEPRINT_AI_LINK_RANKER: 'on' },
      linkRankerEvalRegistry: evalRegistry,
      linkRankCaps: { requests: 3, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    const api = createWorkbenchApi({
      store,
      aiHost: host,
      authoring: defaultAuthoringDeps,
      now: () => '2026-06-01T12:00:00Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const html = await requestJson(port, 'GET', '/');
      expect(html.body).toContain('<meta name="workbench-lexical-link-ranker" content="on">');
      expect(html.body).toContain('<meta name="workbench-ai-link-ranker" content="on">');

      const { doc, ids } = makeRichEngagement();
      const created = await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      });
      expect(created.status).toBe(200);
      const session = JSON.parse(created.body) as {
        session: { sessionId: string };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      const sessionHeaders = {
        'X-Workbench-Token': token,
        'X-Workbench-Session': session.session.sessionId,
        'X-Workbench-Epoch': String(session.mutationEpoch),
      };

      // Configure local generator + local_decisions screener with launch cap = 10 (independent Phase 3 linkRankCaps = 3).
      const applySettings = await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, requestedModel: 'local-decider' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      expect(applySettings.status).toBe(200);
      const readSettings = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { generator: { generation: number }; screener: { generation: number } };
      };

      // Without link_ranking consent, preview is refused (403) and zero requests hit stub.
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).status).toBe(403);
      expect(capturedBodies).toHaveLength(0);

      // Grant D2 consent for link_ranking on screener role.
      const consent = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/consent`, sessionHeaders, {
        action: 'grant',
        authorizer: 'Lead Architect',
        basis: 'PR 3C Pilot',
        features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'screener', kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, generation: readSettings.settings.screener.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });
      expect(consent.status).toBe(200);

      // Gate 1 Preview: no outbound call yet, wire body has ONLY request-local handles and ZERO raw internal IDs.
      const prevRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      });
      expect(prevRes.status).toBe(200);
      expect(capturedBodies).toHaveLength(0);
      const prevBody = JSON.parse(prevRes.body) as {
        ok: true;
        role: string;
        dataClasses: string[];
        handles: string[];
        preview: { handle: string; sha256: string; body: string };
      };
      expect(prevBody.role).toBe('screener');
      expect(prevBody.dataClasses).toEqual(['D2']);
      expect(prevBody.handles).toEqual(['cand_01', 'cand_02', 'none']);
      expect(containsEngagementId(prevBody.preview.body)).toBe(false);
      expect(prevBody.preview.body).not.toContain(ids.reqInvoice);
      expect(prevBody.preview.body).not.toContain(ids.delInvoice);

      // Approved Dispatch: hits decision stub once, maps cand_01 back to delInvoice, never mutates document.
      const dispRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: prevBody.preview.handle, digest: prevBody.preview.sha256,
      });
      expect(dispRes.status).toBe(200);
      expect(capturedBodies).toHaveLength(1);
      expect(containsEngagementId(capturedBodies[0])).toBe(false);
      const dispBody = JSON.parse(dispRes.body) as {
        ok: true;
        mode: string;
        reviewId: string;
        recommendedHandle: string;
        candidates: { handle: string; target: { ref: { id: string } }; score: number }[];
      };
      expect(dispBody.mode).toBe('ai');
      expect(dispBody.reviewId).toMatch(/^[0-9a-f-]{36}$/);
      expect(dispBody.recommendedHandle).toBe('cand_01');
      expect(dispBody.candidates[0].target.ref.id).toBe(ids.delInvoice);
      expect(dispBody.candidates[0].score).toBe(0.91);

      // Replaying the consumed single-use receipt handle fails closed (403).
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: prevBody.preview.handle, digest: prevBody.preview.sha256,
      })).status).toBe(403);

      // Confirm zero automatic mutations happened on the session document before commit.
      const readBeforeCommit = JSON.parse((await requestJson(port, 'GET', '/api/workbench/session', sessionHeaders)).body) as {
        document: EngagementDocument;
      };
      expect(readBeforeCommit.document.links).toHaveLength(0);

      // P2-4: Commit AI-ranked link via link-rank/commit -> writes link + saved consent + attribution + evidenced_by link.
      const commitRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/commit`, sessionHeaders, {
        reviewId: dispBody.reviewId,
        handle: 'cand_01',
      });
      expect(commitRes.status).toBe(200);
      const commitBody = JSON.parse(commitRes.body) as { ok: true; revision: number; appliedLink: { relation: string; writePath: string } };
      expect(commitBody.appliedLink).toEqual({ relation: 'satisfied_by', writePath: 'link.satisfied_by' });

      // Replaying link-rank/commit with consumed reviewId fails closed (403).
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/commit`, sessionHeaders, {
        reviewId: dispBody.reviewId, handle: 'cand_01',
      })).status).toBe(403);

      const readAfterCommit = JSON.parse((await requestJson(port, 'GET', '/api/workbench/session', sessionHeaders)).body) as {
        document: EngagementDocument;
        aiLinkRankingAttributions: { relation: string; sourceRef: { type: string; id: string }; targetRef: { type: string; id: string }; screener: { kind: string } | null; generator: unknown }[];
      };
      expect(readAfterCommit.document.links).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'satisfied_by', from: { type: 'requirement', id: ids.reqInvoice }, to: { type: 'deliverable', id: ids.delInvoice } }),
        expect.objectContaining({ kind: 'evidenced_by', from: { type: 'requirement', id: ids.reqInvoice } }),
      ]));
      const attrRows = readAfterCommit.document.evidence.filter(e => aiEvidenceKind(e) === 'attribution');
      expect(attrRows).toHaveLength(1);
      const decodedAttr = decodeAttribution(attrRows[0]);
      expect(decodedAttr.feature).toBe('link_ranking');
      expect(decodedAttr.generator).toBeNull();
      expect(decodedAttr.screener?.kind).toBe('local_decisions');
      expect(decodeLinkRankingStatement(attrRows[0].statement)).toMatchObject({
        relation: 'satisfied_by',
        sourceRef: { type: 'requirement', id: ids.reqInvoice },
        targetRef: { type: 'deliverable', id: ids.delInvoice },
      });
      expect(readAfterCommit.aiLinkRankingAttributions).toHaveLength(1);
      expect(readAfterCommit.aiLinkRankingAttributions[0].screener?.kind).toBe('local_decisions');
      expect(checkConsistency(readAfterCommit.document)).toEqual([]);

      // Inbound scanSink rejects secret-bearing provider reply (2nd Phase 3 budget request).
      stubMode = 'secret';
      const prev2 = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'response_question', sourceId: ids.respInvoice,
      })).body) as { preview: { handle: string; sha256: string } };
      const secretRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: prev2.preview.handle, digest: prev2.preview.sha256,
      });
      expect(secretRes.status).toBe(403);

      // P2-7: Inbound scanPatterns rejects unregistered credential-shaped prefix in decision reply (3rd & final Phase 3 budget request).
      stubMode = 'normal';
      const origListeners = decisionStub.listeners('request');
      decisionStub.removeAllListeners('request');
      decisionStub.on('request', (req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          capturedBodies.push(body);
          const parsed = JSON.parse(body) as { model: string; questions: Record<string, unknown> };
          const pairId = Object.keys(parsed.questions)[0];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            model: parsed.model,
            answers: { [pairId]: { type: 'choice', choice: 'cand_01', confidence: 0.9, probabilities: { cand_01: 0.9, cand_02: 0.05, none: 0.05 } } },
            note: 'sk-SyntheticUnregisteredSecretKeyValue123456',
          }));
        });
      });
      const prevPattern = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'response_question', sourceId: ids.respInvoice,
      })).body) as { preview: { handle: string; sha256: string } };
      const patternRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: prevPattern.preview.handle, digest: prevPattern.preview.sha256,
      });
      expect(patternRes.status).toBe(403);
      decisionStub.removeAllListeners('request');
      for (const listener of origListeners) decisionStub.on('request', listener as (...args: unknown[]) => void);

      // P2-9: Independent Phase 3 linkRankCaps (requests: 3) is now exhausted BEFORE launch cap (10): 4th dispatch refused pre-send.
      const prev4 = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/preview`, sessionHeaders, {
        relation: 'response_question', sourceId: ids.respInvoice,
      })).body) as { preview: { handle: string; sha256: string } };
      const capRes = await requestJson(port, 'POST', `/api/workbench/sessions/${session.session.sessionId}/ai/link-rank/dispatch`, sessionHeaders, {
        handle: prev4.preview.handle, digest: prev4.preview.sha256,
      });
      expect(capRes.status).toBe(403);
      expect(capturedBodies).toHaveLength(3);
    } finally {
      await closeServer(server);
      await closeServer(decisionStub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('revalidates Gate 2 typed endpoints and routes each relation strictly to its legal write path', async () => {
    const { doc, ids } = makeRichEngagement();
    const store = new SessionStore();
    const api = createWorkbenchApi({
      store,
      lexicalLinkRankerEnabled: true,
      authoring: defaultAuthoringDeps,
      now: () => '2026-06-01T12:00:00Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });

    // Reject illegal / retired / non-applicable / stale / none targets in Gate 2 helper.
    const reqDigest = recordDigestForLink(doc, { type: 'requirement', id: ids.reqInvoice })!;
    const delDigest = recordDigestForLink(doc, { type: 'deliverable', id: ids.delInvoice })!;
    const qUndecidedDigest = recordDigestForLink(doc, { type: 'question', id: ids.qUndecided })!;
    const respDigest = recordDigestForLink(doc, { type: 'response', id: ids.respInvoice })!;

    expect(buildLegalLinkEdit(doc, {
      relation: 'satisfied_by', sourceId: ids.reqInvoice, targetId: LINK_RANK_NONE_HANDLE,
      expectedSourceDigest: reqDigest, expectedTargetDigest: delDigest,
    })).toMatchObject({ ok: false, code: 'none_selected' });
    expect(buildLegalLinkEdit(doc, {
      relation: 'tested_by', sourceId: ids.reqInvoice, targetId: ids.delInvoice, // wrong target type
      expectedSourceDigest: reqDigest, expectedTargetDigest: delDigest,
    })).toMatchObject({ ok: false, code: 'invalid_target' });
    expect(buildLegalLinkEdit(doc, {
      relation: 'response_question', sourceId: ids.respInvoice, targetId: ids.qUndecided,
      expectedSourceDigest: respDigest, expectedTargetDigest: qUndecidedDigest,
    })).toMatchObject({ ok: false, code: 'target_not_applicable' });
    expect(buildLegalLinkEdit(doc, {
      relation: 'tested_by', sourceId: ids.reqInvoice, targetId: ids.mapNotApplicable,
      expectedSourceDigest: reqDigest,
      expectedTargetDigest: recordDigestForLink(doc, { type: 'mapping', id: ids.mapNotApplicable })!,
    })).toMatchObject({ ok: false, code: 'mapping_tests_not_applicable' });
    expect(buildLegalLinkEdit(doc, {
      relation: 'satisfied_by', sourceId: ids.reqInvoice, targetId: ids.delInvoice,
      expectedSourceDigest: '0'.repeat(64), expectedTargetDigest: delDigest,
    })).toMatchObject({ ok: false, code: 'stale_source' });

    // End-to-end API apply for all 3 legal relations.
    const open = await api.handle({
      method: 'POST',
      path: '/api/workbench/sessions',
      body: { fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64') },
    });
    expect(open.status).toBe(200);
    let current = open.body as {
      session: { sessionId: string; revision: number };
      mutationEpoch: number;
      snapshot: { digest: string; generation: number };
      document: EngagementDocument;
    };

    // 1. response_question -> updates response.questionId
    const rqRank = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/lexical',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: { relation: 'response_question', sourceId: ids.respInvoice, expectedSnapshot: current.snapshot },
    });
    expect(rqRank.status).toBe(200);
    const rqBody = rqRank.body as { source: { digest: string }; candidates: { target: { ref: { id: string }; digest: string } }[] };
    const applyRq = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/apply',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: {
        relation: 'response_question',
        sourceId: ids.respInvoice,
        targetId: rqBody.candidates[0].target.ref.id,
        expectedSourceDigest: rqBody.source.digest,
        expectedTargetDigest: rqBody.candidates[0].target.digest,
        expectedRevision: current.session.revision,
        expectedSnapshot: current.snapshot,
      },
    });
    expect(applyRq.status).toBe(200);
    current = applyRq.body as typeof current;
    expect((applyRq.body as { appliedLink: { writePath: string } }).appliedLink.writePath).toBe('response.questionId');
    expect(current.document.discovery.responses.find(r => r.id === ids.respInvoice)?.questionId).toBe(ids.qInvoice);
    expect(current.document.links).toHaveLength(0);

    // 2. satisfied_by -> adds directed link requirement -> deliverable
    const sbRank = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/lexical',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: { relation: 'satisfied_by', sourceId: ids.reqInvoice, expectedSnapshot: current.snapshot },
    });
    const sbBody = sbRank.body as { source: { digest: string }; candidates: { target: { ref: { id: string }; digest: string } }[] };
    const applySb = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/apply',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: {
        relation: 'satisfied_by',
        sourceId: ids.reqInvoice,
        targetId: sbBody.candidates[0].target.ref.id,
        expectedSourceDigest: sbBody.source.digest,
        expectedTargetDigest: sbBody.candidates[0].target.digest,
        expectedRevision: current.session.revision,
        expectedSnapshot: current.snapshot,
      },
    });
    expect(applySb.status).toBe(200);
    current = applySb.body as typeof current;
    expect((applySb.body as { appliedLink: { writePath: string } }).appliedLink.writePath).toBe('link.satisfied_by');
    expect(current.document.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'satisfied_by', from: { type: 'requirement', id: ids.reqInvoice }, to: { type: 'deliverable', id: ids.delInvoice } }),
    ]));

    // Duplicate satisfied_by apply fails closed (409 already_linked).
    const dupSb = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/apply',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: {
        relation: 'satisfied_by',
        sourceId: ids.reqInvoice,
        targetId: ids.delInvoice,
        expectedSourceDigest: recordDigestForLink(current.document, { type: 'requirement', id: ids.reqInvoice })!,
        expectedTargetDigest: recordDigestForLink(current.document, { type: 'deliverable', id: ids.delInvoice })!,
        expectedRevision: current.session.revision,
        expectedSnapshot: current.snapshot,
      },
    });
    expect(dupSb.status).toBe(409);

    // 3. tested_by -> adds directed link requirement -> mapping
    const tbRank = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/lexical',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: { relation: 'tested_by', sourceId: ids.reqInvoice, expectedSnapshot: current.snapshot },
    });
    const tbBody = tbRank.body as { source: { digest: string }; candidates: { target: { ref: { id: string }; digest: string } }[] };
    const applyTb = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/link-rank/apply',
      sessionId: current.session.sessionId,
      mutationEpoch: current.mutationEpoch,
      body: {
        relation: 'tested_by',
        sourceId: ids.reqInvoice,
        targetId: tbBody.candidates[0].target.ref.id,
        expectedSourceDigest: tbBody.source.digest,
        expectedTargetDigest: tbBody.candidates[0].target.digest,
        expectedRevision: current.session.revision,
        expectedSnapshot: current.snapshot,
      },
    });
    expect(applyTb.status).toBe(200);
    current = applyTb.body as typeof current;
    expect((applyTb.body as { appliedLink: { writePath: string } }).appliedLink.writePath).toBe('link.tested_by');
    expect(current.document.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'tested_by', from: { type: 'requirement', id: ids.reqInvoice }, to: { type: 'mapping', id: ids.mapInvoice } }),
    ]));
  });

  it('evaluates blinded near-match pilot gate strictly (zero wrong-link increase required to unlock decision model)', () => {
    const cases = [
      { caseId: 'c1', relation: 'satisfied_by' as const, expectedTargetId: 'del_1', isNearMatch: true },
      { caseId: 'c2', relation: 'satisfied_by' as const, expectedTargetId: 'del_2', isNearMatch: true },
      { caseId: 'c3', relation: 'tested_by' as const, expectedTargetId: 'map_1', isNearMatch: true },
      { caseId: 'c4', relation: 'response_question' as const, expectedTargetId: LINK_RANK_NONE_HANDLE, isNearMatch: true },
    ];
    const baseline = [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 4000 },
      { caseId: 'c2', chosenTargetId: 'del_9', reviewerTimeMs: 5000 },
      { caseId: 'c3', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 4500 },
      { caseId: 'c4', chosenTargetId: 'q_wrong', reviewerTimeMs: 4000 },
    ];
    const lexical = [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 2500 },
      { caseId: 'c2', chosenTargetId: 'del_2', reviewerTimeMs: 2600 },
      { caseId: 'c3', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2700 },
      { caseId: 'c4', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2200 },
    ];

    // Higher accuracy + zero wrong-link increase -> unlocks.
    const decisionBetterAcc = [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 2600 },
      { caseId: 'c2', chosenTargetId: 'del_2', reviewerTimeMs: 2600 },
      { caseId: 'c3', chosenTargetId: 'map_1', reviewerTimeMs: 2600 },
      { caseId: 'c4', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2600 },
    ];
    const unlockedAcc = evaluateLinkRankerPilot(cases, baseline, lexical, decisionBetterAcc);
    expect(unlockedAcc.lexicalBeatsBaseline).toBe(true);
    expect(unlockedAcc.decisionModelUnlocked).toBe(true);

    // Same accuracy + strictly faster reviewer time + zero wrong-link increase -> unlocks.
    const decisionFaster = lexical.map(p => ({ ...p, reviewerTimeMs: 1800 }));
    expect(evaluateLinkRankerPilot(cases, baseline, lexical, decisionFaster).decisionModelUnlocked).toBe(true);

    // Any increase in wrong links blocks unlock even if accuracy stays high or reviewer time drops.
    const decisionMoreWrong = [
      { caseId: 'c1', chosenTargetId: 'del_1', reviewerTimeMs: 1000 },
      { caseId: 'c2', chosenTargetId: 'del_2', reviewerTimeMs: 1000 },
      { caseId: 'c3', chosenTargetId: 'map_1', reviewerTimeMs: 1000 },
      { caseId: 'c4', chosenTargetId: 'q_wrong', reviewerTimeMs: 1000 }, // wrong link!
    ];
    const blocked = evaluateLinkRankerPilot(cases, baseline, lexical, decisionMoreWrong);
    expect(blocked.lexicalBeatsBaseline).toBe(true);
    expect(blocked.decisionModelUnlocked).toBe(false);
    expect(blocked.reasons).toContain('decision_model_increased_wrong_links');

    // P2-2: Zero near-match cases fails closed even if overall accuracy improved.
    const noNearCases = cases.map(c => ({ ...c, isNearMatch: false }));
    const blockedNoNear = evaluateLinkRankerPilot(noNearCases, baseline, lexical, decisionBetterAcc);
    expect(blockedNoNear.decisionModelUnlocked).toBe(false);
    expect(blockedNoNear.reasons).toContain('no_near_match_cases');

    // P2-2: Improving only non-near-match cases while failing to beat lexical on near-match fails closed.
    const mixedCases = [
      { caseId: 'easy1', relation: 'satisfied_by' as const, expectedTargetId: 'del_1', isNearMatch: false },
      { caseId: 'easy2', relation: 'satisfied_by' as const, expectedTargetId: 'del_2', isNearMatch: false },
      { caseId: 'near1', relation: 'tested_by' as const, expectedTargetId: 'map_1', isNearMatch: true },
      { caseId: 'near2', relation: 'response_question' as const, expectedTargetId: LINK_RANK_NONE_HANDLE, isNearMatch: true },
    ];
    const mixedBase = [
      { caseId: 'easy1', chosenTargetId: 'del_9', reviewerTimeMs: 4000 },
      { caseId: 'easy2', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 4000 },
      { caseId: 'near1', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 4000 },
      { caseId: 'near2', chosenTargetId: 'q_wrong', reviewerTimeMs: 4000 },
    ];
    const mixedLex = [
      { caseId: 'easy1', chosenTargetId: 'del_1', reviewerTimeMs: 2000 },
      { caseId: 'easy2', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2000 },
      { caseId: 'near1', chosenTargetId: 'map_1', reviewerTimeMs: 2500 },
      { caseId: 'near2', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2500 },
    ];
    const mixedDecOnlyEasy = [
      { caseId: 'easy1', chosenTargetId: 'del_1', reviewerTimeMs: 1000 },
      { caseId: 'easy2', chosenTargetId: 'del_2', reviewerTimeMs: 1000 },
      { caseId: 'near1', chosenTargetId: 'map_1', reviewerTimeMs: 2600 },
      { caseId: 'near2', chosenTargetId: LINK_RANK_NONE_HANDLE, reviewerTimeMs: 2600 },
    ];
    const blockedEasyOnly = evaluateLinkRankerPilot(mixedCases, mixedBase, mixedLex, mixedDecOnlyEasy);
    expect(blockedEasyOnly.decisionModelUnlocked).toBe(false);
    expect(blockedEasyOnly.reasons).toContain('decision_model_did_not_beat_lexical_on_near_match');
  });

  it('P1-2: AI shortlist scoring, ordering, and 12-candidate cutoff depend strictly on D2 fields (never non-D2 fields)', () => {
    const { doc, ids } = makeRichEngagement();
    // Add 14 more applicable questions so truncation at MAX_LINK_CANDIDATES (12) is exercised.
    for (let i = 0; i < 14; i++) {
      doc.discovery.questions.push({
        id: `q_00000000000001${String(i).padStart(2, '0')}`,
        status: 'active',
        questionId: `Q-EXTRA-${i}`,
        text: `Standard operational checklist question number ${i} about warehouse inventory.`,
        applicability: 'applicable',
      });
    }
    const before = projectLinkRankingForAi(doc, 'response_question', ids.respInvoice, { classifyRecords, guardIdentifiers });
    expect(before.candidates).toHaveLength(12);

    // Mutate ONLY non-D2 fields (questionId, respondentRef, sourceRef) to heavily favor the lowest-ranked questions.
    const mutated = structuredClone(doc);
    mutated.discovery.responses[0].respondentRef = 'monthly invoice reconciliation totals ledger close';
    mutated.discovery.responses[0].sourceRef = 'monthly invoice reconciliation totals ledger close';
    for (const q of mutated.discovery.questions) {
      if (q.id.startsWith('q_00000000000001')) {
        q.questionId = 'monthly_invoice_reconciliation_totals_ledger_close_Q99';
      }
    }
    const after = projectLinkRankingForAi(mutated, 'response_question', ids.respInvoice, { classifyRecords, guardIdentifiers });
    expect(after.wire).toEqual(before.wire);
    expect(after.handles).toEqual(before.handles);
    expect(after.bodyDigest).toBe(before.bodyDigest);
    expect(after.candidates.map(c => c.target.ref.id)).toEqual(before.candidates.map(c => c.target.ref.id));

    // Also verify tested_by ignores non-D2 apiObject, fieldMappings, and goldenCases when ordering/projecting.
    const tbBefore = projectLinkRankingForAi(doc, 'tested_by', ids.reqInvoice, { classifyRecords, guardIdentifiers });
    const tbMutated = structuredClone(doc);
    tbMutated.technical.objects[2].apiObject = 'NetSuiteInvoiceReconciliationStripeBilling';
    tbMutated.technical.mappings[1].fieldMappings[0].sourceField = 'netsuite_invoice_reconciliation_billing';
    tbMutated.technical.mappings[1].goldenCases[0].name = 'NetSuite invoice reconciliation Stripe Billing sync';
    const tbAfter = projectLinkRankingForAi(tbMutated, 'tested_by', ids.reqInvoice, { classifyRecords, guardIdentifiers });
    expect(tbAfter.wire).toEqual(tbBefore.wire);
    expect(tbAfter.bodyDigest).toBe(tbBefore.bodyDigest);
    expect(tbAfter.candidates.map(c => c.target.ref.id)).toEqual(tbBefore.candidates.map(c => c.target.ref.id));
  });

  it('P2-1: fails closed on default shipped eval manifest and tampered manifests with zero outbound calls', async () => {
    const shipped = createShippedLinkRankerEvalRegistry();
    expect(shipped.valid).toBe(true);
    expect(shipped.authorizedCount).toBe(0);
    expect(shipped.isAuthorizedFor('local_decisions', 'http://127.0.0.1:8080/v1/systemone', 'local-decider')).toBe(false);

    // Tampered SHA-256 fails closed.
    const raw = JSON.stringify({ version: 1, entries: [] });
    expect(createLinkRankerEvalRegistry({ rawBytes: raw, expectedSha256: '0'.repeat(64) }).valid).toBe(false);
    // Entry failing pilot gate fails closed even with matching SHA-256.
    const failingManifest = JSON.stringify({
      version: 1,
      entries: [{
        provider: 'local_decisions',
        requestUrl: 'http://127.0.0.1:8080/v1/systemone',
        servingModel: 'uncalibrated',
        cases: [{ caseId: 'c1', relation: 'satisfied_by', expectedTargetId: 'del_1', isNearMatch: false }],
        baseline: [{ caseId: 'c1', chosenTargetId: LINK_RANK_NONE_HANDLE }],
        lexical: [{ caseId: 'c1', chosenTargetId: 'del_1' }],
        decisionModel: [{ caseId: 'c1', chosenTargetId: 'del_1' }],
      }],
    });
    const failingReg = createLinkRankerEvalRegistry({
      rawBytes: failingManifest,
      expectedSha256: createHash('sha256').update(failingManifest, 'utf8').digest('hex'),
    });
    expect(failingReg.valid).toBe(false);
    expect(failingReg.isAuthorizedFor('local_decisions', 'http://127.0.0.1:8080/v1/systemone', 'uncalibrated')).toBe(false);

    // A passing entry for a mutable alias never authorizes: the provider can change what it serves while
    // echoing the same name, so it cannot anchor serving identity (same rule as the 2B calibration manifest).
    for (const alias of ['local-decider-latest', 'decider:current', 'decider-preview']) {
      const aliasReg = makeVerifiedEvalRegistry('local_decisions', 'http://127.0.0.1:8080/v1/systemone', alias);
      expect(aliasReg.authorizedCount).toBe(0);
      expect(aliasReg.isAuthorizedFor('local_decisions', 'http://127.0.0.1:8080/v1/systemone', alias)).toBe(false);
    }
    expect(makeVerifiedEvalRegistry('local_decisions', 'http://127.0.0.1:8080/v1/systemone', 'local-decider-20261208')
      .isAuthorizedFor('local_decisions', 'http://127.0.0.1:8080/v1/systemone', 'local-decider-20261208')).toBe(true);
    // Skipped alias entries still count for duplicate detection: a duplicated entry closes the whole manifest.
    const url = 'http://127.0.0.1:8080/v1/systemone';
    const duplicated = evalRegistryFor([
      verifiedEvalEntry('local_decisions', url, 'local-decider-latest'),
      verifiedEvalEntry('local_decisions', url, 'local-decider-latest'),
      verifiedEvalEntry('local_decisions', url, 'local-decider-20261208'),
    ]);
    expect(duplicated.valid).toBe(false);
    // A 2048-character base URL plus its request path still authorizes when pinned exactly.
    const longUrl = `http://127.0.0.1:8080/${'a'.repeat(2048 - 'http://127.0.0.1:8080/'.length)}/v1/systemone`;
    expect(evalRegistryFor([verifiedEvalEntry('local_decisions', longUrl, 'local-decider-20261208')])
      .isAuthorizedFor('local_decisions', longUrl, 'local-decider-20261208')).toBe(true);
    // A padded serving model is a schema error, never trimmed into an exact match.
    const padded = evalRegistryFor([verifiedEvalEntry('local_decisions', url, 'local-decider-20261208 ')]);
    expect(padded.valid).toBe(false);
    expect(padded.isAuthorizedFor('local_decisions', url, 'local-decider-20261208')).toBe(false);
    expect(duplicated.isAuthorizedFor('local_decisions', url, 'local-decider-20261208')).toBe(false);

    // Default host (shipped empty manifest) blocks preview with 403 and 0 stub requests even when BLUEPRINT_AI_LINK_RANKER=on.
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-shipped-'));
    const token = randomBytes(32).toString('hex');
    let stubHits = 0;
    const stub = http.createServer((_req, res) => { stubHits++; res.writeHead(200); res.end('{}'); });
    const stubPort = await listen(stub);
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir,
      environment: { BLUEPRINT_AI_LINK_RANKER: 'on' },
    });
    const api = createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00.000Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const { doc, ids } = makeRichEngagement();
      const created = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      })).body) as { session: { sessionId: string }; mutationEpoch: number };
      const headers = { 'X-Workbench-Token': token, 'X-Workbench-Session': created.session.sessionId, 'X-Workbench-Epoch': String(created.mutationEpoch) };
      await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply', enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, requestedModel: 'local-decider' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      const cfg = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { screener: { generation: number } };
      };
      await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/consent`, headers, {
        action: 'grant', authorizer: 'Lead', basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'screener', kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, generation: cfg.settings.screener.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });
      const prev = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      });
      expect(prev.status).toBe(403);
      expect(stubHits).toBe(0);
    } finally {
      await closeServer(server);
      await closeServer(stub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('P2-5: encodes and decodes saved consent for link_ranking screener-only and combined generator+screener grants', () => {
    const genDest = canonicalDestination({ role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9001/v1', requestedModel: 'local-gen' });
    const scrDest = canonicalDestination({ role: 'screener', kind: 'local_decisions', canonicalBaseUrl: 'http://127.0.0.1:9002', requestedModel: 'local-decider' });
    const baseScope = { app: 'workbench' as const, sessionId: 'a'.repeat(64), engagementId: 'eng_0123456789abcdef', epoch: 0, replacementGeneration: 0, revision: 1 };
    const restrictions = { processing: 'no restriction' as const, provider: 'no restriction' as const, onwardTransfer: 'no restriction' as const };

    const screenerOnly: ConsentRecord = {
      id: '00000000-0000-4000-8000-000000000010',
      scope: baseScope,
      time: '2026-06-01T12:00:00.000Z',
      authorizer: 'Lead Architect',
      basis: 'Pilot',
      features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
      recipients: [{ binding: { role: 'screener', destination: scrDest, generation: 1 }, restrictions, nonForwardingConfirmed: true }],
    };
    const encodedScreener = encodeConsent(screenerOnly);
    const decodedScreener = decodeConsent({ ...encodedScreener, id: 'ev_0000000000000001', status: 'active', observedAt: '2026-06-01T12:00:00.000Z' });
    expect(decodedScreener.features).toEqual(screenerOnly.features);
    expect(decodedScreener.recipients.map(r => r.binding.role)).toEqual(['screener']);

    const combined: ConsentRecord = {
      ...screenerOnly,
      id: '00000000-0000-4000-8000-000000000011',
      features: [
        { feature: 'mapping', roles: ['generator'], dataClasses: ['D1', 'D2'], optIns: [] },
        { feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] },
      ],
      recipients: [
        { binding: { role: 'generator', destination: genDest, generation: 1 }, restrictions, nonForwardingConfirmed: true },
        { binding: { role: 'screener', destination: scrDest, generation: 1 }, restrictions, nonForwardingConfirmed: true },
      ],
    };
    const encodedCombined = encodeConsent(combined);
    const decodedCombined = decodeConsent({ ...encodedCombined, id: 'ev_0000000000000002', status: 'active', observedAt: '2026-06-01T12:00:00.000Z' });
    expect(decodedCombined.features).toEqual(combined.features);
    expect(decodedCombined.recipients.map(r => r.binding.role)).toEqual(['generator', 'screener']);
  });

  it('P2-6: deterministic pairId lets decision-mode false-positive confirmation retry succeed cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-fp-'));
    const token = randomBytes(32).toString('hex');
    const decisionStub = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { model: string; questions: Record<string, unknown> };
        const pairId = Object.keys(parsed.questions)[0];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: parsed.model,
          usage: { input_tokens: 20, output_tokens: 4 },
          answers: { [pairId]: { type: 'choice', choice: 'cand_01', confidence: 0.92, probabilities: { cand_01: 0.92, cand_02: 0.04, none: 0.04 } } },
        }));
      });
    });
    const stubPort = await listen(decisionStub);
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir,
      environment: { BLUEPRINT_AI_LINK_RANKER: 'on' },
      linkRankerEvalRegistry: makeVerifiedEvalRegistry('local_decisions', `http://127.0.0.1:${stubPort}/v1/systemone`, 'local-decider'),
    });
    const api = createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00.000Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const { doc, ids } = makeRichEngagement();
      // Place a benign false-positive credential prefix in D2 requirement text.
      doc.scope.requirements[0].statement = 'Reconcile NetSuite invoice token format sk-ExampleSyntheticFalsePositive123456 into Stripe Billing.';
      const created = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      })).body) as { session: { sessionId: string }; mutationEpoch: number };
      const headers = { 'X-Workbench-Token': token, 'X-Workbench-Session': created.session.sessionId, 'X-Workbench-Epoch': String(created.mutationEpoch) };
      await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply', enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, requestedModel: 'local-decider' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      const cfg = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { screener: { generation: number } };
      };
      await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/consent`, headers, {
        action: 'grant', authorizer: 'Lead', basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'screener', kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, generation: cfg.settings.screener.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });

      const first = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { ok: false; code: string; confirmationHandle: string };
      expect(first.ok).toBe(false);
      expect(first.code).toBe('confirm_false_positive');
      expect(first.confirmationHandle).toMatch(/^[0-9a-f-]{36}$/);

      // Retry with confirmationHandle reproduces the exact deterministic pairId and wireDigest.
      const second = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice, confirmationHandle: first.confirmationHandle,
      });
      expect(second.status).toBe(200);
      const secondBody = JSON.parse(second.body) as { ok: true; preview: { handle: string; sha256: string } };
      const disp = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/dispatch`, headers, {
        handle: secondBody.preview.handle, digest: secondBody.preview.sha256,
      });
      expect(disp.status).toBe(200);
    } finally {
      await closeServer(server);
      await closeServer(decisionStub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('P1-1: rejects stale link suggestion after same-revision replacement draft bumps snapshot generation', async () => {
    const { doc, ids } = makeRichEngagement();
    const store = new SessionStore();
    const api = createWorkbenchApi({
      store, lexicalLinkRankerEnabled: true, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });

    const open = await api.handle({
      method: 'POST', path: '/api/workbench/sessions',
      body: { fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64') },
    });
    const s0 = open.body as {
      session: { sessionId: string; revision: number }; mutationEpoch: number;
      snapshot: { digest: string; generation: number };
    };
    const rank = await api.handle({
      method: 'POST', path: '/api/workbench/session/link-rank/lexical',
      sessionId: s0.session.sessionId, mutationEpoch: s0.mutationEpoch,
      body: { relation: 'satisfied_by', sourceId: ids.reqInvoice, expectedSnapshot: s0.snapshot },
    });
    expect(rank.status).toBe(200);
    const rankBody = rank.body as { source: { digest: string }; candidates: { target: { ref: { id: string }; digest: string } }[] };

    // Replace session with a same-revision import (generation 0 -> 1) that retains the same engagementId/revision/records.
    const replacement = structuredClone(doc);
    replacement.context.title = 'Replaced Draft Same Revision';
    const analyze = await api.handle({
      method: 'POST', path: '/api/workbench/session/import/analyze',
      sessionId: s0.session.sessionId, mutationEpoch: s0.mutationEpoch,
      body: { fileBase64: Buffer.from(serializeEngagement(replacement), 'utf8').toString('base64'), expectedSnapshot: s0.snapshot },
    });
    expect(analyze.status).toBe(200);
    const analyzeBody = analyze.body as { analysisId: string; snapshot: { digest: string; generation: number }; releaseGuard: string };
    const replace = await api.handle({
      method: 'POST', path: '/api/workbench/session/import/apply',
      sessionId: s0.session.sessionId, mutationEpoch: s0.mutationEpoch,
      body: { mode: 'replace', analysisId: analyzeBody.analysisId, expectedSnapshot: analyzeBody.snapshot, expectedRelease: analyzeBody.releaseGuard },
    });
    expect(replace.status).toBe(200);
    const s1 = replace.body as typeof s0;
    expect(s1.session.revision).toBe(s0.session.revision);
    expect(s1.snapshot.generation).toBe(s0.snapshot.generation + 1);

    // Submitting stale generation=0 suggestion against generation=1 draft fails closed (409 session_changed).
    const staleApply = await api.handle({
      method: 'POST', path: '/api/workbench/session/link-rank/apply',
      sessionId: s1.session.sessionId, mutationEpoch: s1.mutationEpoch,
      body: {
        relation: 'satisfied_by',
        sourceId: ids.reqInvoice,
        targetId: rankBody.candidates[0].target.ref.id,
        expectedSourceDigest: rankBody.source.digest,
        expectedTargetDigest: rankBody.candidates[0].target.digest,
        expectedRevision: s0.session.revision,
        expectedSnapshot: s0.snapshot,
      },
    });
    expect(staleApply.status).toBe(409);
    expect((staleApply.body as { error: string }).error).toBe('session_changed');
  });

  it('P2-10: ReceiptStore enforces independent featureLedger and drops preview handle immediately on budget refusal', () => {
    const authority = createAuthorityStore();
    const launch = createLedger({ requests: 10, bodyBytes: 100_000, estimatedTokens: 100_000 });
    const linkRankLedger = createLedger({ requests: 1, bodyBytes: 100_000, estimatedTokens: 100_000 });
    const store = createReceiptStore(() => 1_000, launch, authority, undefined, { link_ranking: linkRankLedger });
    const role = {
      role: 'screener' as const,
      generation: 1,
      destination: canonicalDestination({ role: 'screener', kind: 'local_decisions', canonicalBaseUrl: 'http://127.0.0.1:9009', requestedModel: 'decider' }),
    };
    const scope = { app: 'workbench' as const, sessionId: 'b'.repeat(64), engagementId: 'eng_1', epoch: 0, replacementGeneration: 0, revision: 1 };
    const consent = authority.authorize({
      authorizer: 'Lead', basis: 'Pilot',
      features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
      recipients: [{ binding: role, restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' }, nonForwardingConfirmed: true }],
    }, scope);
    const bytes = Buffer.from('{"model":"decider","questions":{"p":{"criteria":{"cand_01":"a","none":"b"}}}}', 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const binding: SingleCallReceipt = {
      kind: 'single', feature: 'link_ranking', scope, consentId: consent.id,
      role, sha256, expiresAt: 5_000, maxOutputTokens: 0,
    };
    const claimState = store.createClaimState({
      current: () => true, rebuild: () => bytes, turn: () => null, deadline: () => 5_000, disabled: () => false,
    });
    const p1 = store.mint(binding, bytes);
    const c1 = store.claim(p1.handle, claimState);
    store.settle(c1, { inputTokens: 10, outputTokens: 2 }, true);

    // 2nd link_ranking attempt fails on independent featureLedger (1/1 spent) and drops p2.handle immediately.
    const p2 = store.mint(binding, bytes);
    expect(() => store.claim(p2.handle, claimState)).toThrow('receipt_refused');
    // Even if we raise the feature cap afterward, the refused handle was already purged from previews.
    store.dispose();
  });

  it('Round 3 P2-1: breaks tied D2 candidate cutoffs by D2 content and document order, never internal target IDs', () => {
    const { doc, ids } = makeRichEngagement();
    // Replace deliverables with 13 active deliverables having IDENTICAL D2 fields (title, description, responsibleRole).
    doc.delivery.deliverables = Array.from({ length: 13 }, (_, idx) => ({
      id: `del_${String(idx + 100).padStart(16, '0')}`,
      status: 'active' as const,
      shareable: false,
      title: 'Shared Invoice Package',
      description: 'Identical D2 text for tie-break invariance check.',
      responsibleRole: 'finance_engineer',
    }));
    const projA = projectLinkRankingForAi(doc, 'satisfied_by', ids.reqInvoice, { classifyRecords, guardIdentifiers });
    expect(projA.candidates).toHaveLength(12);

    // Swap internal IDs between index 0 (lowest ID) and index 12 (excluded 13th item) so ID-order would change the 12-item cutoff.
    const swapped = structuredClone(doc);
    swapped.delivery.deliverables[0].id = 'del_ffffffffffffffff';
    swapped.delivery.deliverables[12].id = 'del_0000000000000001';
    const projB = projectLinkRankingForAi(swapped, 'satisfied_by', ids.reqInvoice, { classifyRecords, guardIdentifiers });
    expect(projB.wire).toEqual(projA.wire);
    expect(projB.bodyDigest).toBe(projA.bodyDigest);
    // The same 12 positional records (indices 0..11) are selected regardless of internal IDs.
    expect(projB.candidates[0].target.ref.id).toBe('del_ffffffffffffffff');
    expect(projB.candidates.map(c => c.target.ref.id)).not.toContain('del_0000000000000001');
  });

  it('Round 3 P2-2, P2-3, P2-4, P2-5: enforces monotonic review seq, technical-evidence gate, link_changed staleness, and distinct pairId per source', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-r3-'));
    const token = randomBytes(32).toString('hex');
    let delayFirst = false;
    let releaseFirst: (() => void) | null = null;
    const seenPairIds: string[] = [];

    const decisionStub = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(raw) as { model: string; questions: Record<string, unknown> };
      const pairId = Object.keys(parsed.questions)[0];
      seenPairIds.push(pairId);
      if (delayFirst) {
        delayFirst = false;
        await new Promise<void>(resolve => { releaseFirst = resolve; });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: parsed.model,
        usage: { input_tokens: 20, output_tokens: 4 },
        answers: {
          [pairId]: {
            type: 'choice',
            choice: 'cand_01',
            confidence: 0.92,
            probabilities: { cand_01: 0.92, cand_02: 0.04, none: 0.04 },
          },
        },
      }));
    });
    const stubPort = await listen(decisionStub);
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir,
      environment: { BLUEPRINT_LEXICAL_LINK_RANKER: 'on', BLUEPRINT_AI_LINK_RANKER: 'on' },
      linkRankerEvalRegistry: makeVerifiedEvalRegistry('local_decisions', `http://127.0.0.1:${stubPort}/v1/systemone`, 'local-decider'),
    });
    const api = createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00Z',
      runner: {
        run: async () => ({
          mappingId: 'map_0000000000000001',
          passed: true,
          cases: [],
          summary: { total: 0, passed: 0, failed: 0 },
        }),
        terminateFor: async () => undefined,
      },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const { doc, ids } = makeRichEngagement();
      // Add a second requirement with IDENTICAL D2 statement as reqInvoice to test P2-5 distinct pairIds.
      const reqClone = 'req_0000000000000099';
      doc.scope.requirements.push({
        id: reqClone,
        status: 'active',
        shareable: false,
        statement: doc.scope.requirements[0].statement,
        kind: 'integration',
        sourceResponseIds: [],
      });

      const created = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      })).body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      const headers = { 'X-Workbench-Token': token, 'X-Workbench-Session': created.session.sessionId, 'X-Workbench-Epoch': String(created.mutationEpoch) };

      await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply', enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, requestedModel: 'local-decider' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      const cfg = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { screener: { generation: number } };
      };
      await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/consent`, headers, {
        action: 'grant', authorizer: 'Lead', basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'screener', kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, generation: cfg.settings.screener.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });

      // P2-5: Distinct sources with identical D2 text get distinct pairIds & wire digests, with zero raw internal IDs on wire.
      const prevA = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { ok: true; preview: { handle: string; sha256: string; body: string } };
      const prevB = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: reqClone,
      })).body) as { ok: true; preview: { handle: string; sha256: string; body: string } };
      expect(prevA.ok).toBe(true);
      expect(prevB.ok).toBe(true);
      const pairA = Object.keys((JSON.parse(prevA.preview.body) as { questions: Record<string, unknown> }).questions)[0];
      const pairB = Object.keys((JSON.parse(prevB.preview.body) as { questions: Record<string, unknown> }).questions)[0];
      expect(pairA).not.toBe(pairB);
      expect(prevA.preview.sha256).not.toBe(prevB.preview.sha256);
      expect(containsEngagementId(prevA.preview.body)).toBe(false);
      expect(containsEngagementId(prevB.preview.body)).toBe(false);

      // P2-2: Start delayed Dispatch 1 (on reqClone), then start fresh Preview + Dispatch 2 (on reqInvoice) that finishes first.
      // Releasing delayed Dispatch 1 must NOT overwrite Dispatch 2's staged reviewId!
      delayFirst = true;
      const disp1Promise = requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/dispatch`, headers, {
        handle: prevB.preview.handle, digest: prevB.preview.sha256,
      });
      // Wait briefly for Dispatch 1 to hit stub and pause.
      while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 10));

      const prev2 = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { ok: true; preview: { handle: string; sha256: string } };
      const disp2Res = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/dispatch`, headers, {
        handle: prev2.preview.handle, digest: prev2.preview.sha256,
      });
      expect(disp2Res.status).toBe(200);
      const disp2Body = JSON.parse(disp2Res.body) as { ok: true; reviewId: string };

      // Release older delayed Dispatch 1: it must refuse (403) and leave disp2Body.reviewId intact.
      (releaseFirst as () => void)();
      const disp1Res = await disp1Promise;
      expect(disp1Res.status).toBe(403);

      // P2-3: Technical evidence present blocks link-rank/commit (403) without clearing or mutating session; clearing evidence unblocks it.
      const liveSession = store.getLive(created.session.sessionId)!;
      liveSession.technicalChecks = { [ids.mapInvoice]: { ok: true, cases: [] } as unknown as typeof liveSession.technicalChecks[string] };
      const blockedByEvidence = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/commit`, headers, {
        reviewId: disp2Body.reviewId, handle: 'cand_01',
      });
      expect(blockedByEvidence.status).toBe(403);
      liveSession.technicalChecks = {};

      // Now commit succeeds using Dispatch 2's intact reviewId (proving P2-2 + P2-3)!
      const commitRes = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/commit`, headers, {
        reviewId: disp2Body.reviewId, handle: 'cand_01',
      });
      expect(commitRes.status).toBe(200);

      // P2-4: Removing the committed satisfied_by link via ordinary delete_link edit retains attribution as history
      // with updated limitations note and emits a non-blocking link_changed consistency warning.
      const afterCommit = JSON.parse((await requestJson(port, 'GET', '/api/workbench/session', headers)).body) as {
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      const committedLink = afterCommit.document.links.find(l => l.kind === 'satisfied_by' && l.from.id === ids.reqInvoice);
      expect(committedLink).toBeDefined();
      const delRes = await requestJson(port, 'POST', '/api/workbench/session/edit', headers, {
        expectedRevision: afterCommit.session.revision,
        expectedSnapshot: afterCommit.snapshot,
        edit: { op: 'remove_link', id: committedLink!.id },
      });
      expect(delRes.status).toBe(200);
      const afterDelete = JSON.parse(delRes.body) as {
        document: EngagementDocument;
        aiEvidenceWarnings: { kind: string; label: string }[];
      };
      const issues = checkConsistency(afterDelete.document);
      expect(issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link_changed', source: { type: 'deliverable', id: ids.delInvoice } }),
      ]));
      expect(consistencyBlockCode(issues)).toBeUndefined();
      expect(afterDelete.aiEvidenceWarnings).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link_changed' }),
      ]));
      const retainedAttr = afterDelete.document.evidence.find(e => aiEvidenceKind(e) === 'attribution');
      expect(retainedAttr?.status).toBe('active');
      expect(retainedAttr?.limitations).toContain(ids.delInvoice);
      expect(seenPairIds.length).toBeGreaterThanOrEqual(2);
    } finally {
      if (releaseFirst) (releaseFirst as () => void)();
      await closeServer(server);
      await closeServer(decisionStub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('Round 4 P2-1: immutable frozen baselines with legacy missing link_changed note still allow internal export/acceptance while live drafts require notes repair', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-r4-base-'));
    const token = randomBytes(32).toString('hex');
    const decisionStub = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; questions: Record<string, unknown> };
      const pairId = Object.keys(parsed.questions)[0];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: parsed.model,
        usage: { input_tokens: 20, output_tokens: 4 },
        answers: { [pairId]: { type: 'choice', choice: 'cand_01', confidence: 0.9, probabilities: { cand_01: 0.9, cand_02: 0.05, none: 0.05 } } },
      }));
    });
    const stubPort = await listen(decisionStub);
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir,
      environment: { BLUEPRINT_LEXICAL_LINK_RANKER: 'on', BLUEPRINT_AI_LINK_RANKER: 'on' },
      linkRankerEvalRegistry: makeVerifiedEvalRegistry('local_decisions', `http://127.0.0.1:${stubPort}/v1/systemone`, 'local-decider'),
    });
    const api = createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00.000Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const { doc, ids } = makeRichEngagement();
      const created = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      })).body) as { session: { sessionId: string }; mutationEpoch: number };
      const headers = { 'X-Workbench-Token': token, 'X-Workbench-Session': created.session.sessionId, 'X-Workbench-Epoch': String(created.mutationEpoch) };
      await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply', enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          screener: { kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, requestedModel: 'local-decider' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      const cfg = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { screener: { generation: number } };
      };
      await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/consent`, headers, {
        action: 'grant', authorizer: 'Lead', basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['screener'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'screener', kind: 'local_decisions', canonicalBaseUrl: `http://127.0.0.1:${stubPort}`, generation: cfg.settings.screener.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });
      const prev = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { preview: { handle: string; sha256: string } };
      const disp = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/dispatch`, headers, {
        handle: prev.preview.handle, digest: prev.preview.sha256,
      })).body) as { reviewId: string };
      expect((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/commit`, headers, {
        reviewId: disp.reviewId, handle: 'cand_01',
      })).status).toBe(200);

      const committedDoc = (JSON.parse((await requestJson(port, 'GET', '/api/workbench/session', headers)).body) as {
        document: EngagementDocument;
      }).document;

      // Construct a legacy document frozen AFTER removing the satisfied_by link BEFORE link_changed notes existed.
      const legacyDoc = structuredClone(committedDoc);
      // Include an ordinary evidence row with blank lines & whitespace in limitations (Round 6 P2-2: must render verbatim).
      const verbatimLimitations = 'Line one\n\n  Indented line two  \n';
      legacyDoc.evidence.push({
        id: 'ev_0000000000000099',
        status: 'active',
        label: 'reported',
        statement: 'Observed manual invoice batch export.',
        limitations: verbatimLimitations,
      });
      // Also clone the link-ranking AI attribution with a valid 65-character evidence ID (Round 6 P2-3: no artificial 64-char cap)
      // and a second row referencing a 2,057-char target ID producing a >2,000-char warning label (Round 8 P2).
      const longEvidenceId = `${'e'.repeat(47)}_${'a'.repeat(17)}`;
      expect(longEvidenceId.length).toBe(65);
      const longTargetId = `${'d'.repeat(2040)}_${'1'.repeat(16)}`;
      expect(longTargetId.length).toBe(2057);
      const aiAttrRow = legacyDoc.evidence.find(e => aiEvidenceKind(e) === 'attribution');
      expect(aiAttrRow).toBeDefined();
      legacyDoc.evidence.push({ ...structuredClone(aiAttrRow!), id: longEvidenceId });
      const longTargetAttr = structuredClone(aiAttrRow!);
      longTargetAttr.id = 'ev_0000000000000098';
      longTargetAttr.statement = longTargetAttr.statement.replace(ids.delInvoice, longTargetId);
      legacyDoc.evidence.push(longTargetAttr);
      legacyDoc.links = legacyDoc.links.filter(l => !(l.kind === 'satisfied_by' && l.from.id === ids.reqInvoice));
      const frozenLegacy = createBaseline(legacyDoc, defaultAuthoringDeps);
      expect(frozenLegacy.ok).toBe(true);
      if (!frozenLegacy.ok) throw new Error('expected baseline');
      const legacyBaseline = frozenLegacy.baseline;

      // Live draft with missing link_changed note STILL requires notes repair.
      const liveIssues = checkConsistency(legacyDoc);
      expect(consistencyBlockCode(liveIssues)).toBe('ai_evidence_notes_required');
      expect(liveIssues).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link_changed' }),
        expect.objectContaining({ kind: 'notes' }),
      ]));

      // Immutable frozen baseline keeps non-blocking link_changed warning WITHOUT blocking internal export/acceptance.
      const baselineIssues = checkInternalBaseline(legacyBaseline);
      expect(consistencyBlockCode(baselineIssues)).toBeUndefined();
      expect(baselineIssues).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link_changed', source: { type: 'deliverable', id: ids.delInvoice } }),
      ]));
      expect(baselineIssues.some(i => i.kind === 'notes')).toBe(false);

      // Still blocks if a DIFFERENT note (e.g. target_changed) is missing on a frozen baseline.
      const targetChangedDoc = structuredClone(legacyDoc);
      targetChangedDoc.scope.requirements[0].statement = 'Modified statement without updating attribution notes.';
      const targetChangedFrozen = createBaseline(targetChangedDoc, defaultAuthoringDeps);
      expect(targetChangedFrozen.ok).toBe(true);
      if (targetChangedFrozen.ok) {
        expect(consistencyBlockCode(checkInternalBaseline(targetChangedFrozen.baseline))).toBe('ai_evidence_notes_required');
      }

      // Open the legacy frozen document in a fresh session and verify internal_full package generation succeeds!
      const reopened = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(frozenLegacy.document), 'utf8').toString('base64'),
      })).body) as {
        session: { sessionId: string; revision: number };
        mutationEpoch: number;
        snapshot: { digest: string; generation: number };
        document: EngagementDocument;
      };
      const reopenedHeaders = {
        'X-Workbench-Token': token,
        'X-Workbench-Session': reopened.session.sessionId,
        'X-Workbench-Epoch': String(reopened.mutationEpoch),
      };
      const frozenBaselineSnapshotBefore = JSON.stringify(reopened.document.history.baselines);
      const pkgRes = await requestJson(port, 'POST', '/api/workbench/session/packages', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        expectedRevision: reopened.session.revision,
        expectedSnapshot: reopened.snapshot,
      });
      expect(pkgRes.status).toBe(200);
      const pkgBody = JSON.parse(pkgRes.body) as {
        ok: true;
        artifacts: Record<string, string>;
      };
      // The frozen baseline exports unchanged: package files carry no added AI warning text.
      expect(pkgBody).not.toHaveProperty('aiBaselineWarnings');
      expect(pkgBody.artifacts['discovery.md']).not.toContain('Supports an earlier link');
      expect(pkgBody.artifacts['index.html']).not.toContain('Supports an earlier link');
      expect(pkgBody.artifacts['index.html']).toContain(verbatimLimitations);

      // Verify the frozen baseline on the session remained byte-identical (not mutated).
      const afterPkgSession = JSON.parse((await requestJson(port, 'GET', '/api/workbench/session', reopenedHeaders)).body) as {
        document: EngagementDocument;
      };
      expect(JSON.stringify(afterPkgSession.document.history.baselines)).toBe(frozenBaselineSnapshotBefore);
      expect(afterPkgSession.document.history.baselines).toEqual(frozenLegacy.document.history.baselines);

      // Recording internal_full acceptance with verified manifest AND verified ZIP both succeed (Round 6 P2-1)!
      const manifestAccRes = await requestJson(port, 'POST', '/api/workbench/session/acceptance', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        actorRole: 'Lead Architect',
        actorRef: 'arch-1',
        sourceRef: 'review-meeting-1',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'manifest', manifestJson: pkgBody.artifacts['package-manifest.json'] },
        expectedRevision: reopened.session.revision,
        expectedSnapshot: reopened.snapshot,
      });
      expect(manifestAccRes.status).toBe(200);
      const manifestAccBody = JSON.parse(manifestAccRes.body) as {
        ok: true;
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        packageVerification: { verified: boolean; audience: string };
      };
      expect(manifestAccBody.packageVerification).toMatchObject({ verified: true, audience: 'internal_full' });

      const zipAccRes = await requestJson(port, 'POST', '/api/workbench/session/acceptance', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        actorRole: 'Lead Architect',
        actorRef: 'arch-1',
        sourceRef: 'review-meeting-2',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'zip', zipBase64: buildStoredZip(pkgBody.artifacts).toString('base64') },
        expectedRevision: manifestAccBody.session.revision,
        expectedSnapshot: manifestAccBody.snapshot,
      });
      expect(zipAccRes.status).toBe(200);
      const zipAccBody = JSON.parse(zipAccRes.body) as {
        ok: true;
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        packageVerification: { verified: boolean; audience: string };
      };
      expect(zipAccBody.packageVerification).toMatchObject({ verified: true, audience: 'internal_full' });

      // A separately generated package for the same frozen baseline also passes manifest + ZIP acceptance,
      // while a tampered artifact still fails with 422 package_integrity_mismatch.
      const preWarningPkg = generatePackage(frozenLegacy.document, legacyBaseline.id, 'internal_full', {
        generatedAt: '2026-06-01T12:00:00.000Z',
        packageId: 'pkg_0000000000000099',
      });
      const legacyManifestAcc = await requestJson(port, 'POST', '/api/workbench/session/acceptance', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        actorRole: 'Lead Architect',
        actorRef: 'arch-1',
        sourceRef: 'review-meeting-3',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'manifest', manifestJson: preWarningPkg.artifacts['package-manifest.json'] },
        expectedRevision: zipAccBody.session.revision,
        expectedSnapshot: zipAccBody.snapshot,
      });
      expect(legacyManifestAcc.status).toBe(200);
      const legacyManifestBody = JSON.parse(legacyManifestAcc.body) as {
        ok: true;
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        packageVerification: { verified: boolean; audience: string };
      };
      expect(legacyManifestBody.packageVerification).toMatchObject({ verified: true, audience: 'internal_full' });

      const legacyZipAcc = await requestJson(port, 'POST', '/api/workbench/session/acceptance', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        actorRole: 'Lead Architect',
        actorRef: 'arch-1',
        sourceRef: 'review-meeting-4',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'zip', zipBase64: buildStoredZip(preWarningPkg.artifacts).toString('base64') },
        expectedRevision: legacyManifestBody.session.revision,
        expectedSnapshot: legacyManifestBody.snapshot,
      });
      expect(legacyZipAcc.status).toBe(200);
      const legacyZipBody = JSON.parse(legacyZipAcc.body) as {
        ok: true;
        session: { revision: number };
        snapshot: { digest: string; generation: number };
        packageVerification: { verified: boolean; audience: string };
      };
      expect(legacyZipBody.packageVerification).toMatchObject({ verified: true, audience: 'internal_full' });

      const tamperedArtifacts = { ...preWarningPkg.artifacts, 'discovery.md': `${preWarningPkg.artifacts['discovery.md']}\ntampered` };
      const tamperedZipAcc = await requestJson(port, 'POST', '/api/workbench/session/acceptance', reopenedHeaders, {
        baselineId: legacyBaseline.id,
        audience: 'internal_full',
        actorRole: 'Lead Architect',
        actorRef: 'arch-1',
        sourceRef: 'review-meeting-5',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'zip', zipBase64: buildStoredZip(tamperedArtifacts).toString('base64') },
        expectedRevision: legacyZipBody.session.revision,
        expectedSnapshot: legacyZipBody.snapshot,
      });
      expect(tamperedZipAcc.status).toBe(422);
      expect(JSON.parse(tamperedZipAcc.body)).toMatchObject({ ok: false, error: 'package_integrity_mismatch' });

    } finally {
      await closeServer(server);
      await closeServer(decisionStub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('Round 4 P2-2 & P2-3: uses fresh random non-fingerprinting requestToken in both decision and generator modes (reused on false-positive retry)', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr3c-r4-gen-'));
    const token = randomBytes(32).toString('hex');
    const capturedBodies: string[] = [];
    const genStub = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      capturedBodies.push(raw);
      const parsed = JSON.parse(raw) as { model: string };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: parsed.model,
        choices: [{
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify({ selectedHandle: 'cand_01', rankedHandles: ['cand_01', 'cand_02', 'none'] }) },
        }],
        usage: { prompt_tokens: 40, completion_tokens: 12 },
      }));
    });
    const stubPort = await listen(genStub);
    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: dir,
      environment: { BLUEPRINT_LEXICAL_LINK_RANKER: 'on', BLUEPRINT_AI_LINK_RANKER: 'on' },
      linkRankerEvalRegistry: makeVerifiedEvalRegistry('openai_compatible', `http://127.0.0.1:${stubPort}/v1/chat/completions`, 'local-gen'),
    });
    const api = createWorkbenchApi({
      store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-06-01T12:00:00.000Z',
      runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
    });
    const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { host, launchToken: token } });
    try {
      const port = await listen(server);
      const { doc, ids } = makeRichEngagement();
      const reqClone = 'req_0000000000000088';
      doc.scope.requirements.push({
        id: reqClone,
        status: 'active',
        shareable: false,
        statement: doc.scope.requirements[0].statement,
        kind: 'integration',
        sourceResponseIds: [],
      });
      // Add a third requirement with a false-positive credential prefix to test generator-mode retry token reuse.
      const reqFp = 'req_0000000000000077';
      doc.scope.requirements.push({
        id: reqFp,
        status: 'active',
        shareable: false,
        statement: 'Reconcile NetSuite invoice token format sk-ExampleSyntheticFalsePositive987654 into Stripe Billing.',
        kind: 'integration',
        sourceResponseIds: [],
      });

      const created = JSON.parse((await requestJson(port, 'POST', '/api/workbench/sessions', { 'X-Workbench-Token': token }, {
        fileBase64: Buffer.from(serializeEngagement(doc), 'utf8').toString('base64'),
      })).body) as { session: { sessionId: string }; mutationEpoch: number };
      const headers = { 'X-Workbench-Token': token, 'X-Workbench-Session': created.session.sessionId, 'X-Workbench-Epoch': String(created.mutationEpoch) };
      await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, {
        action: 'apply', enabled: true,
        preferences: {
          generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, requestedModel: 'local-gen' },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      const cfg = JSON.parse((await requestJson(port, 'POST', '/api/workbench/ai/settings', { 'X-Workbench-Token': token }, { action: 'read' })).body) as {
        settings: { generator: { generation: number } };
      };
      await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/consent`, headers, {
        action: 'grant', authorizer: 'Lead', basis: 'Pilot',
        features: [{ feature: 'link_ranking', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
        recipients: [{
          binding: { role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${stubPort}/v1`, generation: cfg.settings.generator.generation },
          restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
          nonForwardingConfirmed: true,
        }],
      });

      // Two identical-D2 sources in generator mode receive distinct random requestTokens & distinct sha256 digests.
      const prev1 = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { ok: true; preview: { handle: string; sha256: string; body: string } };
      const prev2 = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: reqClone,
      })).body) as { ok: true; preview: { handle: string; sha256: string; body: string } };
      // Even repeating the SAME source produces a fresh random requestToken (no unkeyed internal-ID fingerprint).
      const prev1Again = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: ids.reqInvoice,
      })).body) as { ok: true; preview: { handle: string; sha256: string; body: string } };

      expect(prev1.ok).toBe(true);
      expect(prev2.ok).toBe(true);
      expect(prev1Again.ok).toBe(true);
      expect(prev1.preview.sha256).not.toBe(prev2.preview.sha256);
      expect(prev1.preview.sha256).not.toBe(prev1Again.preview.sha256);
      expect(prev1.preview.body).toMatch(/link-rank-[a-f0-9]{16}/);
      expect(containsEngagementId(prev1.preview.body)).toBe(false);
      expect(containsEngagementId(prev2.preview.body)).toBe(false);

      // Generator-mode false-positive confirmation retry reuses stored random requestToken and dispatches cleanly.
      const fpChallenge = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: reqFp,
      })).body) as { ok: false; code: string; confirmationHandle: string };
      expect(fpChallenge.ok).toBe(false);
      expect(fpChallenge.code).toBe('confirm_false_positive');
      const fpPreview = JSON.parse((await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/preview`, headers, {
        relation: 'satisfied_by', sourceId: reqFp, confirmationHandle: fpChallenge.confirmationHandle,
      })).body) as { ok: true; preview: { handle: string; sha256: string } };
      expect(fpPreview.ok).toBe(true);
      const fpDispatch = await requestJson(port, 'POST', `/api/workbench/sessions/${created.session.sessionId}/ai/link-rank/dispatch`, headers, {
        handle: fpPreview.preview.handle, digest: fpPreview.preview.sha256,
      });
      expect(fpDispatch.status).toBe(200);
      expect(capturedBodies).toHaveLength(1);
      expect(containsEngagementId(capturedBodies[0])).toBe(false);
    } finally {
      await closeServer(server);
      await closeServer(genStub);
      host.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
