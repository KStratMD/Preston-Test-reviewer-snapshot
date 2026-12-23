import { createHash } from 'node:crypto';
import {
  contradictionDecisionContract,
  createContradictionDecisionAdapter,
  serializeContradictionDecision,
} from '../../../../src/blueprint/ai/contradictionDecisionClient';
import { decisionContract } from '../../../../src/blueprint/ai/decisionClients';
import { normalizeLabeledDecision } from '../../../../src/blueprint/ai/decisionDistribution';
import { canonicalDestination, type DecisionKind } from '../../../../src/blueprint/ai/destination';
import {
  buildContradictionGeneratorTurn,
  buildContradictionProposals,
  canonicalRecordedDate,
  CONTRADICTION_CALIBRATION_PRECISION_FLOOR,
  CONTRADICTION_LABELS,
  CONTRADICTION_RUBRIC,
  CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
  CONTRADICTION_RUBRIC_DIGEST,
  CONTRADICTION_RUBRIC_VERSION,
  CONTRADICTION_SCREEN_FLAG,
  createShippedContradictionCalibrationRegistry,
  evaluateContradictionCalibration,
  expectedContradictionServingModel,
  generateContradictionCandidatePairs,
  isContradictionScreenEnabled,
  matchesCalibratedServingModel,
  MAX_CONTRADICTION_OFFSET,
  MAX_CONTRADICTION_PAIR_BYTES,
  parseContradictionGeneratorOutput,
  SHIPPED_CONTRADICTION_CALIBRATION_MANIFEST_JSON,
  SHIPPED_CONTRADICTION_CALIBRATION_MANIFEST_SHA256,
  validContradictionDistribution,
  verifyContradictionCalibrationManifestBytes,
  type ContradictionCalibrationBaseline,
  type ContradictionCalibrationExample,
  type ContradictionLabel,
} from '../../../../src/blueprint/discovery/contradictions';
import { canonicalJsonByteLength } from '../../../../src/blueprint/discovery/canonical';
import { createEngagement } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';

const timestamp = '2026-12-08T12:00:00.000Z';

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeDoc(): EngagementDocument {
  let seq = 1;
  const newId = (prefix: string) => `${prefix}_${String(seq++).padStart(16, '0')}`;
  return createEngagement({ newId, now: () => timestamp }, {
    title: 'Synthetic Contradiction Study',
    customerRef: 'Northwind Synthetic',
    profile: 'business_only',
    responsibleStaffRole: 'Lead Architect',
  });
}

function addQuestion(
  doc: EngagementDocument,
  id: string,
  questionId: string,
  text: string,
  opts: { status?: 'active' | 'retired'; applicability?: 'applicable' | 'not_applicable' | 'undecided' } = {},
) {
  doc.discovery.questions.push({
    id,
    status: opts.status ?? 'active',
    questionId,
    text,
    applicability: opts.applicability ?? 'applicable',
    ...(opts.status === 'retired' ? { retiredReason: 'Superseded' } : {}),
    ...(opts.applicability === 'not_applicable' ? { notApplicableReason: 'Out of scope' } : {}),
  });
}

function addResponse(
  doc: EngagementDocument,
  id: string,
  questionId: string,
  text: string,
  opts: {
    status?: 'active' | 'retired';
    respondentRole?: string;
    respondentRef?: string;
    recordedAt?: string;
    sourceRef?: string;
  } = {},
) {
  doc.discovery.responses.push({
    id,
    status: opts.status ?? 'active',
    questionId,
    text,
    respondentRole: opts.respondentRole ?? 'Finance Lead',
    respondentRef: opts.respondentRef ?? 'PRIVATE-REF-SHOULD-NOT-LEAK',
    recordedByRole: 'Analyst',
    recordedAt: opts.recordedAt ?? '2026-11-01',
    evidenceLabel: 'reported',
    ...(opts.sourceRef ? { sourceRef: opts.sourceRef } : {}),
    ...(opts.status === 'retired' ? { retiredReason: 'Withdrawn' } : {}),
  });
}

describe('PR 3B kill switch, dedicated decision contract, and pinned rubric', () => {
  test.each([
    [undefined, false],
    ['', false],
    ['off', false],
    ['ON', false],
    [' on ', false],
    ['true', false],
    ['1', false],
    ['on', true],
  ])('isContradictionScreenEnabled enforces strict exact "on" for %p', (value, expected) => {
    const env: NodeJS.ProcessEnv = value === undefined ? {} : { [CONTRADICTION_SCREEN_FLAG]: value };
    expect(isContradictionScreenEnabled(env)).toBe(expected);
  });

  test('pins rubric version, labels, digest, date/environment note, and decision-contracts.json task entry', () => {
    expect(CONTRADICTION_RUBRIC_VERSION).toBe(1);
    expect(CONTRADICTION_LABELS).toEqual(['consistent', 'conflicting', 'different_scope', 'insufficient']);
    expect(CONTRADICTION_RUBRIC.note).toBe(CONTRADICTION_RUBRIC_DATE_ENV_NOTE);
    expect(CONTRADICTION_RUBRIC.note.toLowerCase()).toContain('different dates or environments');
    expect(CONTRADICTION_RUBRIC_DIGEST).toMatch(/^[a-f0-9]{64}$/);
    expect(validContradictionDistribution({
      consistent: 0.1, conflicting: 0.7, different_scope: 0.1, insufficient: 0.1,
    })).toBe(true);
    expect(validContradictionDistribution({
      supports_text: 0.25, contradicts_text: 0.25, does_not_address: 0.25, insufficient_context: 0.25,
    })).toBe(false);

    const taskContract = contradictionDecisionContract();
    expect(taskContract).toEqual({
      task: 'contradiction_screening',
      capability: 'contradiction_screening',
      rubricVersion: 1,
      labels: ['consistent', 'conflicting', 'different_scope', 'insufficient'],
      dateEnvironmentNote: CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
      maxProjectionBytes: 4096,
      supportedProviders: ['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions'],
    });
  });

  test('canonicalRecordedDate accepts strict ISO-8601 calendar dates/timestamps and rejects free text', () => {
    expect(canonicalRecordedDate('2026-11-10')).toBe('2026-11-10');
    expect(canonicalRecordedDate('2026-11-10T14:30:00Z')).toBe('2026-11-10T14:30:00Z');
    expect(canonicalRecordedDate('2026-11-10T14:30:00.123-07:00')).toBe('2026-11-10T14:30:00.123-07:00');
    expect(canonicalRecordedDate('2026-02-31')).toBeNull();
    expect(canonicalRecordedDate('Mentioned privately by CFO after board call')).toBeNull();
    expect(canonicalRecordedDate('2026-11-10 (confidential follow-up)')).toBeNull();
    expect(canonicalRecordedDate('')).toBeNull();
  });
});

describe('PR 3B deterministic candidate-pair generator', () => {
  test('restricts pairs strictly to two distinct active responses on the same active applicable question', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000002', 'Q2', 'What is the settlement currency?');
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'What is the invoice sync cadence?');
    addQuestion(doc, 'q_0000000000000003', 'Q3', 'Retired question', { status: 'retired' });
    addQuestion(doc, 'q_0000000000000004', 'Q4', 'Not applicable question', { applicability: 'not_applicable' });
    addQuestion(doc, 'q_0000000000000005', 'Q5', 'Undecided question', { applicability: 'undecided' });
    addQuestion(doc, 'q_0000000000000006', 'Q6', 'Single response question');

    // Insert responses out of order; include free-text recordedAt to confirm it is omitted from wire!
    addResponse(doc, 'resp_0000000000000003', 'q_0000000000000001', 'Invoices sync nightly in batch.', {
      recordedAt: 'Private executive note should never leave',
    });
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'Invoices sync in real time via webhook.', {
      recordedAt: '2026-11-01',
    });
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'Retired draft answer', { status: 'retired' });

    addResponse(doc, 'resp_0000000000000005', 'q_0000000000000002', 'Settlement is always USD.');
    addResponse(doc, 'resp_0000000000000004', 'q_0000000000000002', 'Settlement uses local currency per region.');

    addResponse(doc, 'resp_0000000000000006', 'q_0000000000000003', 'A');
    addResponse(doc, 'resp_0000000000000007', 'q_0000000000000003', 'B');
    addResponse(doc, 'resp_0000000000000008', 'q_0000000000000004', 'A');
    addResponse(doc, 'resp_0000000000000009', 'q_0000000000000004', 'B');
    addResponse(doc, 'resp_000000000000000a', 'q_0000000000000005', 'A');
    addResponse(doc, 'resp_000000000000000b', 'q_0000000000000005', 'B');
    addResponse(doc, 'resp_000000000000000c', 'q_0000000000000006', 'Only one response');

    const result = generateContradictionCandidatePairs(doc);
    expect(result.pairs).toHaveLength(2);
    expect(result.pairs.map(p => [p.questionId, p.responseIds])).toEqual([
      ['q_0000000000000001', ['resp_0000000000000001', 'resp_0000000000000003']],
      ['q_0000000000000002', ['resp_0000000000000004', 'resp_0000000000000005']],
    ]);
    expect(result.pairs[0].recordedDates).toEqual(['2026-11-01', null]);

    // Never leaks D3 respondentRef/sourceRef, D1 evidenceLabel, free-text recordedAt, or raw engagement IDs
    const serialized = JSON.stringify(result.pairs[0].input);
    expect(serialized).not.toContain('PRIVATE-REF-SHOULD-NOT-LEAK');
    expect(serialized).not.toContain('Private executive note should never leave');
    expect(serialized).not.toContain('evidenceLabel');
    expect(serialized).not.toContain('q_0000000000000001');
    expect(serialized).not.toContain('resp_0000000000000001');
    expect(serialized.toLowerCase()).toContain('different dates or environments');
    expect(canonicalJsonByteLength(result.pairs[0].input)).toBeLessThanOrEqual(MAX_CONTRADICTION_PAIR_BYTES);
  });

  test('paginates and selects eligible pairs beyond the first 12 without truncating reachability', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'What is the SLA target?');
    // 7 active responses -> C(7, 2) = 21 eligible pairs
    for (let i = 1; i <= 7; i++) {
      addResponse(doc, `resp_${String(i).padStart(16, '0')}`, 'q_0000000000000001', `SLA option ${i} hours.`);
    }

    const page1 = generateContradictionCandidatePairs(doc, { offset: 0, limit: 12 });
    expect(page1.pairs).toHaveLength(12);
    expect(page1.totalEligibleCount).toBeNull();
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(12);

    const page2 = generateContradictionCandidatePairs(doc, { offset: 12, limit: 12 });
    expect(page2.pairs).toHaveLength(9);
    expect(page2.totalEligibleCount).toBe(21);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextOffset).toBeNull();

    const targetBeyond12 = page2.pairs[6]; // pair #19
    const direct = generateContradictionCandidatePairs(doc, { pairIds: [targetBeyond12.pairId] });
    expect(direct.pairs).toHaveLength(1);
    expect(direct.pairs[0].pairId).toBe(targetBeyond12.pairId);
    expect(direct.pairs[0].responseIds).toEqual(targetBeyond12.responseIds);
  });

  test('pages pairs near the 4 KiB boundary consistently without repeating pairs or shifting counts (P2-3)', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'Boundary sizing question for invoice reconciliation?');
    // Mix medium (~1.5 KiB) and large (~2.2 KiB) responses so some pairs sit right around MAX_CONTRADICTION_PAIR_BYTES.
    const sizes = [1500, 1500, 1500, 2200, 2200, 1500];
    sizes.forEach((len, idx) => {
      addResponse(
        doc,
        `resp_${String(idx + 1).padStart(16, '0')}`,
        'q_0000000000000001',
        `R${idx + 1} ` + 'x'.repeat(len),
      );
    });

    const collected: string[] = [];
    let offset = 0;
    let finalTotal: number | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const page = generateContradictionCandidatePairs(doc, { offset, limit: 2 });
      for (const pair of page.pairs) collected.push(pair.pairId);
      if (!page.hasMore) {
        finalTotal = page.totalEligibleCount;
        break;
      }
      offset = page.nextOffset!;
    }
    const unique = new Set(collected);
    expect(unique.size).toBe(collected.length);
    expect(finalTotal).toBe(collected.length);

    // Full-window call must match the exact same ordered pair list!
    const allInOne = generateContradictionCandidatePairs(doc, { offset: 0, limit: 12 });
    expect(allInOne.pairs.map(p => p.pairId)).toEqual(collected);
    expect(allInOne.totalEligibleCount).toBe(finalTotal);
  });

  test('bounds work on 1,500 responses and wide contradictions for both paged listing and direct pairIds (P2-4)', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'High-volume discovery question?');
    const responseIds: string[] = [];
    for (let i = 1; i <= 1500; i++) {
      const id = `resp_${i.toString(16).padStart(16, '0')}`;
      responseIds.push(id);
      addResponse(doc, id, 'q_0000000000000001', `Response statement #${i} describing sync cadence.`);
    }
    // Wide active contradiction covering 500 responses (would explode O(k^2) if eagerly expanded)
    doc.discovery.contradictions.push({
      id: 'contra_0000000000000001',
      status: 'active',
      state: 'open',
      questionId: 'q_0000000000000001',
      responseIds: responseIds.slice(0, 500),
    });

    const startPage = Date.now();
    const page1 = generateContradictionCandidatePairs(doc, { offset: 0, limit: 12 });
    const pageMs = Date.now() - startPage;
    expect(page1.pairs).toHaveLength(12);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(12);
    expect(page1.totalEligibleCount).toBeNull();
    expect(pageMs).toBeLessThan(1500);

    const knownId = page1.pairs[7].pairId;
    const startDirect = Date.now();
    const direct = generateContradictionCandidatePairs(doc, { pairIds: [knownId] });
    const directMs = Date.now() - startDirect;
    expect(direct.pairs).toHaveLength(1);
    expect(direct.pairs[0].pairId).toBe(knownId);
    expect(directMs).toBeLessThan(1500);

    // Out-of-bounds offset above MAX_CONTRADICTION_OFFSET returns empty without advertising invalid cursor (P2-3)
    const beyondCap = generateContradictionCandidatePairs(doc, { offset: MAX_CONTRADICTION_OFFSET + 1, limit: 12 });
    expect(beyondCap.pairs).toEqual([]);
    expect(beyondCap.hasMore).toBe(false);
    expect(beyondCap.nextOffset).toBeNull();
  });

  test('pages past 1,000,000 pairs on a 1,416-response draft without silent truncation (P2-2)', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'Large engagement question?');
    for (let i = 1; i <= 1416; i++) {
      addResponse(doc, `resp_${i.toString(16).padStart(16, '0')}`, 'q_0000000000000001', `Response #${i}.`);
    }
    // 1,416 responses -> C(1416, 2) = 1,001,820 eligible pairs
    const at999996 = generateContradictionCandidatePairs(doc, { offset: 999_996, limit: 12 });
    expect(at999996.pairs).toHaveLength(12);
    expect(at999996.hasMore).toBe(true);
    expect(at999996.nextOffset).toBe(1_000_008);
    expect(at999996.nextOffset!).toBeLessThanOrEqual(MAX_CONTRADICTION_OFFSET);

    const at1000008 = generateContradictionCandidatePairs(doc, { offset: 1_000_008, limit: 12 });
    expect(at1000008.pairs).toHaveLength(12);
    expect(at1000008.hasMore).toBe(true);
    expect(at1000008.nextOffset).toBe(1_000_020);
    expect(new Set([...at999996.pairs, ...at1000008.pairs].map(p => p.pairId)).size).toBe(24);
  });

  test('checks D3 eligibility before tracked lookup and indexes contradictions by response ID on 1,320 responses + 660 contradictions (P2-4)', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'High-density contradiction question?');
    const responseIds: string[] = [];
    for (let i = 1; i <= 1320; i++) {
      const id = `resp_${i.toString(16).padStart(16, '0')}`;
      responseIds.push(id);
      // Mark text with an internal ID so every response requires D3 when allowD3 is false
      addResponse(doc, id, 'q_0000000000000001', `See req_${i.toString(16).padStart(16, '0')} for cadence.`);
    }
    for (let c = 0; c < 660; c++) {
      doc.discovery.contradictions.push({
        id: `contra_${(c + 1).toString(16).padStart(16, '0')}`,
        status: 'active',
        state: 'open',
        questionId: 'q_0000000000000001',
        responseIds: [responseIds[c * 2], responseIds[c * 2 + 1]],
      });
    }

    // Empty first page (all D3 withheld) completes quickly without scanning 660 contradictions per pair
    const startEmpty = Date.now();
    const emptyPage = generateContradictionCandidatePairs(doc, { allowD3: false, offset: 0, limit: 12 });
    const emptyMs = Date.now() - startEmpty;
    expect(emptyPage.pairs).toEqual([]);
    expect(emptyPage.withheldD3Count).toBe((1320 * 1319) / 2);
    expect(emptyMs).toBeLessThan(1000);

    // With D3 allowed, response-ID contradiction index skips tracked pairs in O(1)
    const startAllowed = Date.now();
    const allowedPage = generateContradictionCandidatePairs(doc, { allowD3: true, offset: 0, limit: 12 });
    const allowedMs = Date.now() - startAllowed;
    expect(allowedPage.pairs).toHaveLength(12);
    expect(allowedPage.hasMore).toBe(true);
    expect(allowedPage.pairs.every(p => !(p.responseIds[0] === responseIds[0] && p.responseIds[1] === responseIds[1]))).toBe(true);
    expect(allowedMs).toBeLessThan(1000);
  });

  test('redacts raw internal engagement IDs from projected wire text even when allowD3 is true', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'Does req_1234567890abcdef sync nightly?');
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'Yes, see resp_abcdef1234567890 and sys_0000000000000001.');
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'No, it runs hourly.');

    const withD3 = generateContradictionCandidatePairs(doc, { allowD3: true });
    expect(withD3.pairs).toHaveLength(1);
    expect(withD3.pairs[0].requiresD3).toBe(true);
    const wire = JSON.stringify(withD3.pairs[0].input);
    expect(wire).not.toMatch(/[a-z]+_[a-f0-9]{8,32}/);
    expect(wire).toContain('[redacted-internal-id]');
    expect(wire).not.toContain('evidenceLabel');
  });

  test('skips pairs already covered by an active open or resolved contradiction', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'What is the retry policy?');
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'Retry 3 times.');
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'Never retry automatically.');
    addResponse(doc, 'resp_0000000000000003', 'q_0000000000000001', 'Retry up to 5 times with backoff.');
    doc.discovery.contradictions.push({
      id: 'contra_0000000000000001',
      status: 'active',
      state: 'open',
      questionId: 'q_0000000000000001',
      responseIds: ['resp_0000000000000001', 'resp_0000000000000002'],
    });
    doc.discovery.contradictions.push({
      id: 'contra_0000000000000002',
      status: 'active',
      state: 'resolved',
      questionId: 'q_0000000000000001',
      responseIds: ['resp_0000000000000002', 'resp_0000000000000003'],
    });

    const result = generateContradictionCandidatePairs(doc);
    expect(result.alreadyTrackedCount).toBe(2);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].responseIds).toEqual(['resp_0000000000000001', 'resp_0000000000000003']);
  });

  test('withholds D3-classified pairs unless allowD3 is true and skips oversized pairs', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'What is the batch window?');
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'See record req_1234567890abcdef for details.');
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'Batch runs at midnight UTC.');
    addResponse(doc, 'resp_0000000000000003', 'q_0000000000000001', 'X'.repeat(4200));

    const d2Only = generateContradictionCandidatePairs(doc, { allowD3: false });
    expect(d2Only.withheldD3Count).toBe(2);
    expect(d2Only.oversizedCount).toBe(1);
    expect(d2Only.pairs).toHaveLength(0);

    const withD3 = generateContradictionCandidatePairs(doc, { allowD3: true });
    expect(withD3.withheldD3Count).toBe(0);
    expect(withD3.oversizedCount).toBe(2);
    expect(withD3.pairs).toHaveLength(1);
    expect(withD3.pairs[0].requiresD3).toBe(true);
  });
});

describe('PR 3B decision client framing, generator schema, and proposal builder', () => {
  const kinds: readonly DecisionKind[] = ['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions'];

  test.each(kinds)('serializes and normalizes contradiction decisions for %s', async kind => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'Does ERP own customer master data?');
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'ERP is the sole system of record.');
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'CRM owns customer master data.');
    const [pair] = generateContradictionCandidatePairs(doc).pairs;
    const contract = decisionContract(kind);
    if (!contract) throw new Error('missing decision contract');
    const destination = canonicalDestination({
      role: 'screener',
      kind,
      ...(kind === 'local_decisions' ? { canonicalBaseUrl: 'http://127.0.0.1:8765' } : {}),
      requestedModel: 'synthetic-contradiction-screener',
    });

    const wire = serializeContradictionDecision(destination, pair.input, contract);
    const parsedWire = JSON.parse(wire.toString('utf8'));
    expect(parsedWire.model).toBe('synthetic-contradiction-screener');
    expect(wire.toString('utf8')).toContain('different_scope');
    expect(wire.toString('utf8').toLowerCase()).toContain('different dates or environments');

    const rawResponse = kind === 'openai_decisions'
      ? Buffer.from(JSON.stringify({
        model: 'synthetic-contradiction-screener',
        answers: [{
          name: pair.pairId,
          type: 'choice',
          choice: 'conflicting',
          confidence: 0.82,
          probabilities: [
            { value: 'consistent', probability: 0.06 },
            { value: 'conflicting', probability: 0.82 },
            { value: 'different_scope', probability: 0.08 },
            { value: 'insufficient', probability: 0.04 },
          ],
        }],
        usage: { input_tokens: 50, output_tokens: 4 },
      }))
      : Buffer.from(JSON.stringify({
        model: 'synthetic-contradiction-screener',
        answers: {
          [pair.pairId]: {
            type: 'choice',
            choice: 'conflicting',
            confidence: 0.82,
            probabilities: {
              consistent: 0.06,
              conflicting: 0.82,
              different_scope: 0.08,
              insufficient: 0.04,
            },
          },
        },
        usage: { input_tokens: 50, output_tokens: 4 },
      }));

    const decoded = normalizeLabeledDecision(rawResponse, contract, {
      pairId: pair.pairId,
      requestedModel: destination.requestedModel,
      versionLabel: null,
    }, CONTRADICTION_LABELS);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.answer.label).toBe('conflicting');
      expect(decoded.answer.distribution.conflicting).toBeCloseTo(0.82, 4);
    }

    const adapter = createContradictionDecisionAdapter(destination, contract, async (body, expected) => {
      expect(body.equals(wire)).toBe(true);
      return normalizeLabeledDecision(rawResponse, contract, expected, CONTRADICTION_LABELS);
    });
    const outcome = await adapter.screenPair(pair.input, { signal: new AbortController().signal, attempt: 1 });
    expect(outcome.kind).toBe('ok');
    if (outcome.kind === 'ok') {
      expect(outcome.value.label).toBe('conflicting');
      expect(outcome.value.servingIdentityMatch).toBe('alias_only');
    }

    // The trusted manifest's serving model travels in the binding, and the reply's identity enum is kept (2B parity).
    const pinnedServingModel = 'synthetic-contradiction-screener-20261208';
    const pinnedAdapter = createContradictionDecisionAdapter(destination, contract, async (_body, expected) => {
      expect(expected.expectedServingModel).toBe(pinnedServingModel);
      return normalizeLabeledDecision(rawResponse, contract, expected, CONTRADICTION_LABELS);
    }, { expectedServingModel: pinnedServingModel });
    const pinned = await pinnedAdapter.screenPair(pair.input, { signal: new AbortController().signal, attempt: 1 });
    expect(pinned.kind).toBe('ok');
    if (pinned.kind === 'ok') expect(pinned.value.servingIdentityMatch).toBe('alias_only');
  });

  test('generator turn carries date/environment note and proposals emit open_contradiction ONLY unchecked', () => {
    const doc = makeDoc();
    addQuestion(doc, 'q_0000000000000001', 'Q1', 'Does tax calculation run in ERP?');
    addResponse(doc, 'resp_0000000000000001', 'q_0000000000000001', 'ERP calculates tax at invoice posting.');
    addResponse(doc, 'resp_0000000000000002', 'q_0000000000000001', 'Storefront calculates tax; ERP never calculates tax.');
    const [pair] = generateContradictionCandidatePairs(doc).pairs;
    const turn = buildContradictionGeneratorTurn(pair.input);
    expect(turn.system).toContain(CONTRADICTION_RUBRIC_DATE_ENV_NOTE);

    const validOut = parseContradictionGeneratorOutput(JSON.stringify({
      pairId: pair.pairId,
      label: 'conflicting',
      confidence: 0.9,
      explanation: 'Responses disagree on whether ERP calculates tax.',
    }), pair.pairId);
    expect(validOut?.label).toBe('conflicting');
    expect(parseContradictionGeneratorOutput(JSON.stringify({
      pairId: 'cp-0000000000000000',
      label: 'conflicting',
      confidence: 0.9,
      explanation: 'Wrong pair ID.',
    }), pair.pairId)).toBeNull();

    const proposals = buildContradictionProposals([
      {
        pairId: pair.pairId,
        questionId: pair.questionId,
        questionRef: pair.questionRef,
        questionDigest: pair.questionDigest,
        responseIds: pair.responseIds,
        responseDigests: pair.responseDigests,
        recordedDates: pair.recordedDates,
        status: 'screened',
        label: 'conflicting',
        confidence: 0.9,
        explanation: 'Responses disagree on tax owner.',
      },
      {
        pairId: 'cp-1111111111111111',
        questionId: pair.questionId,
        questionRef: pair.questionRef,
        questionDigest: pair.questionDigest,
        responseIds: pair.responseIds,
        responseDigests: pair.responseDigests,
        recordedDates: pair.recordedDates,
        status: 'screened',
        label: 'different_scope',
        confidence: 0.85,
        explanation: 'Sandbox vs production environment.',
      },
      {
        pairId: 'cp-2222222222222222',
        questionId: pair.questionId,
        questionRef: pair.questionRef,
        questionDigest: pair.questionDigest,
        responseIds: pair.responseIds,
        responseDigests: pair.responseDigests,
        recordedDates: pair.recordedDates,
        status: 'screened',
        label: 'consistent',
        confidence: 0.95,
      },
      {
        pairId: 'cp-3333333333333333',
        questionId: pair.questionId,
        questionRef: pair.questionRef,
        questionDigest: pair.questionDigest,
        responseIds: pair.responseIds,
        responseDigests: pair.responseDigests,
        recordedDates: pair.recordedDates,
        status: 'unavailable',
      },
    ]);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      kind: 'open_contradiction',
      label: 'conflicting',
      selectedByDefault: false,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
    });
  });
});

describe('PR 3B offline calibration evaluator and fail-closed pinned manifest gate', () => {
  const baseline: ContradictionCalibrationBaseline = {
    baselineConflictRecall: 0.75,
    baselineReopenedRate: 0.10,
  };

  function seededCorpus(overrideHoldoutTrap?: ContradictionLabel): ContradictionCalibrationExample[] {
    const trapLabel = overrideHoldoutTrap ?? 'different_scope';
    return [
      {
        exampleId: 'dev-01', split: 'dev', familyId: 'dev-1', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'conflicting', candidateGenerated: true, reopened: false,
      },
      {
        exampleId: 'dev-02', split: 'dev', familyId: 'dev-2', trapKind: 'different_date',
        expectedLabel: 'different_scope', predictedLabel: 'different_scope', candidateGenerated: true,
      },
      {
        exampleId: 'ho-01', split: 'holdout', familyId: 'holdout-1', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'conflicting', candidateGenerated: true, reopened: false,
      },
      {
        exampleId: 'ho-02', split: 'holdout', familyId: 'holdout-2', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'conflicting', candidateGenerated: true, reopened: false,
      },
      {
        exampleId: 'ho-03', split: 'holdout', familyId: 'holdout-3', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'conflicting', candidateGenerated: true, reopened: false,
      },
      {
        exampleId: 'ho-04', split: 'holdout', familyId: 'holdout-4', trapKind: 'none',
        expectedLabel: 'consistent', predictedLabel: 'consistent', candidateGenerated: true,
      },
      {
        exampleId: 'ho-05', split: 'holdout', familyId: 'holdout-5', trapKind: 'different_date',
        expectedLabel: 'different_scope', predictedLabel: trapLabel, candidateGenerated: true,
        ...(trapLabel === 'conflicting' ? { reopened: false } : {}),
      },
      {
        exampleId: 'ho-06', split: 'holdout', familyId: 'holdout-6', trapKind: 'different_environment',
        expectedLabel: 'different_scope', predictedLabel: trapLabel, candidateGenerated: true,
        ...(trapLabel === 'conflicting' ? { reopened: false } : {}),
      },
    ];
  }

  test('passes when precision >= 0.70, no recall/reopen regression, and seeded traps are rejected', () => {
    const report = evaluateContradictionCalibration(seededCorpus(), baseline);
    expect(report.passed).toBe(true);
    expect(report.reasons).toEqual([]);
    expect(report.datasetDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(report.reportDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(report.holdout.precision).toBeGreaterThanOrEqual(CONTRADICTION_CALIBRATION_PRECISION_FLOOR);
    expect(report.holdout.conflictRecall).toBe(1);
    expect(report.holdout.reopenedRate).toBe(0);
    expect(report.holdout.trapCount).toBe(2);
    expect(report.holdout.trapFalsePositives).toBe(0);
    expect(report.holdout.trapMissed).toBe(0);
    expect(report.holdout.trapRejectionRate).toBe(1);
  });

  test('fails on recall regression, reopened-contradiction increase, and never credits missed traps as rejected', () => {
    // 1. Seeded traps predicted conflicting -> fails precision and trap rejection
    const trapFp = evaluateContradictionCalibration(seededCorpus('conflicting'), baseline);
    expect(trapFp.passed).toBe(false);
    expect(trapFp.reasons.some(r => r.startsWith('holdout_precision_below_floor:'))).toBe(true);
    expect(trapFp.reasons.some(r => r.startsWith('holdout_trap_rejection_below_floor:'))).toBe(true);

    // 2. Missed/unscreened trap is NOT credited as rejected!
    const missedTrapCorpus = seededCorpus();
    missedTrapCorpus[missedTrapCorpus.length - 1] = {
      ...missedTrapCorpus[missedTrapCorpus.length - 1],
      candidateGenerated: false,
      predictedLabel: 'missed',
    };
    const missedTrapReport = evaluateContradictionCalibration(missedTrapCorpus, baseline);
    expect(missedTrapReport.passed).toBe(false);
    expect(missedTrapReport.holdout.trapMissed).toBe(1);
    expect(missedTrapReport.holdout.trapRejectionRate).toBe(0.5);
    expect(missedTrapReport.reasons.some(r => r.startsWith('holdout_trap_rejection_below_floor:'))).toBe(true);

    // 3. Conflict recall regression below baseline fails gate
    const recallDrop: ContradictionCalibrationExample[] = [
      ...seededCorpus(),
      {
        exampleId: 'ho-07', split: 'holdout', familyId: 'holdout-7', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'missed', candidateGenerated: false,
      },
      {
        exampleId: 'ho-08', split: 'holdout', familyId: 'holdout-8', trapKind: 'none',
        expectedLabel: 'conflicting', predictedLabel: 'consistent', candidateGenerated: true,
      },
    ];
    const recallReport = evaluateContradictionCalibration(recallDrop, baseline);
    expect(recallReport.passed).toBe(false);
    expect(recallReport.holdout.conflictRecall).toBeCloseTo(3 / 5, 5);
    expect(recallReport.reasons.some(r => r.startsWith('holdout_conflict_recall_regression:'))).toBe(true);

    // 4. Reopened contradiction increase above baseline fails gate, and unrelated non-conflicting pairs cannot dilute denominator (P2-1)
    const reopenedCorpus: ContradictionCalibrationExample[] = [...seededCorpus()];
    reopenedCorpus[2] = { ...reopenedCorpus[2], reopened: true };
    for (let k = 0; k < 50; k++) {
      reopenedCorpus.push({
        exampleId: `ho-consistent-${k}`,
        split: 'holdout',
        familyId: `holdout-extra-${k}`,
        trapKind: 'none',
        expectedLabel: 'consistent',
        predictedLabel: 'consistent',
        candidateGenerated: true,
      });
    }
    const reopenedReport = evaluateContradictionCalibration(reopenedCorpus, baseline);
    expect(reopenedReport.passed).toBe(false);
    expect(reopenedReport.holdout.observedReopenCount).toBe(3);
    expect(reopenedReport.holdout.reopenedRate).toBeCloseTo(1 / 3, 5);
    expect(reopenedReport.reasons.some(r => r.startsWith('holdout_reopened_rate_regression:'))).toBe(true);

    // 5. Predicted-conflicting examples missing observed reopen outcomes fail closed (P2-1)
    const missingReopenCorpus = seededCorpus().map(item => ({
      exampleId: item.exampleId,
      split: item.split,
      familyId: item.familyId,
      trapKind: item.trapKind,
      expectedLabel: item.expectedLabel,
      predictedLabel: item.predictedLabel,
      candidateGenerated: item.candidateGenerated,
    }));
    const missingReopenReport = evaluateContradictionCalibration(missingReopenCorpus, baseline);
    expect(missingReopenReport.passed).toBe(false);
    expect(missingReopenReport.holdout.missingReopenOutcomeCount).toBe(3);
    expect(missingReopenReport.reasons.some(r => r.startsWith('holdout_missing_reopen_outcomes:'))).toBe(true);
  });

  test('rejects leakage, duplicate IDs, tampered raw bytes, duplicate JSON keys, and unpinned serving models', () => {
    expect(() => evaluateContradictionCalibration([...seededCorpus(), seededCorpus()[0]], baseline))
      .toThrow('duplicate_example_id');
    const leaked = seededCorpus();
    leaked[leaked.length - 1] = { ...leaked[leaked.length - 1], familyId: 'dev-1' };
    expect(() => evaluateContradictionCalibration(leaked, baseline)).toThrow('family_leakage:dev-1');

    // Shipped default manifest is fail-closed (empty entries) with independent literal SHA-256 pin (P1-1)
    const shippedRegistry = createShippedContradictionCalibrationRegistry();
    expect(SHIPPED_CONTRADICTION_CALIBRATION_MANIFEST_SHA256)
      .toBe('eaf741c591ae9eb798b55a703ddadfeec7c803b91b3199272a7ccd39e56160c1');
    expect(sha256(Buffer.from(SHIPPED_CONTRADICTION_CALIBRATION_MANIFEST_JSON, 'utf8')))
      .toBe(SHIPPED_CONTRADICTION_CALIBRATION_MANIFEST_SHA256);
    expect(shippedRegistry.verifyTarget({
      provider: 'local_decisions',
      endpoint: 'http://127.0.0.1:8765',
      servingModel: 'm1',
    })).toEqual({ ok: false, reason: 'calibration_entry_missing' });

    const report = evaluateContradictionCalibration(seededCorpus(), baseline);
    const target = {
      provider: 'local_decisions',
      endpoint: 'http://127.0.0.1:8765',
      servingModel: 'm1-20261208',
    };
    const goodEntry = {
      provider: target.provider,
      endpoint: target.endpoint,
      expectedServingModel: target.servingModel,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      datasetDigest: report.datasetDigest,
      reportDigest: report.reportDigest,
      precision: report.holdout.precision,
      conflictRecall: report.holdout.conflictRecall,
      baselineConflictRecall: baseline.baselineConflictRecall,
      reopenedRate: report.holdout.reopenedRate,
      baselineReopenedRate: baseline.baselineReopenedRate,
      truePositives: report.holdout.truePositives,
      trapCount: report.holdout.trapCount,
      trapRejectionRate: report.holdout.trapRejectionRate,
      passed: true,
    };
    const goodBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, entries: [goodEntry] }), 'utf8');
    const goodSha = sha256(goodBytes);
    expect(verifyContradictionCalibrationManifestBytes(goodBytes, goodSha, target).ok).toBe(true);

    // Tampering a single metric byte against the pinned SHA-256 fails closed!
    const tamperedBytes = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      entries: [{ ...goodEntry, precision: 0.99 }],
    }), 'utf8');
    expect(verifyContradictionCalibrationManifestBytes(tamperedBytes, goodSha, target))
      .toEqual({ ok: false, reason: 'manifest_digest_mismatch' });

    // Wrong endpoint fails closed even with valid SHA-256!
    expect(verifyContradictionCalibrationManifestBytes(goodBytes, goodSha, {
      ...target,
      endpoint: 'http://127.0.0.1:9999',
    })).toEqual({ ok: false, reason: 'calibration_entry_missing' });

    // A padded serving model is a schema error, never trimmed into an exact match (2B parity).
    // The longest destination base URL (4096 characters) plus its request path still verifies when pinned exactly.
    const longTarget = { ...target, endpoint: `http://127.0.0.1:8765/${'a'.repeat(4096 - 'http://127.0.0.1:8765/'.length)}/chat/completions` };
    expect(longTarget.endpoint.length).toBeGreaterThan(4096);
    const longBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, entries: [{ ...goodEntry, endpoint: longTarget.endpoint }] }), 'utf8');
    expect(verifyContradictionCalibrationManifestBytes(longBytes, sha256(longBytes), longTarget).ok).toBe(true);

    const paddedEntries = [
      ...[`${target.servingModel} `, ` ${target.servingModel}`].map(expectedServingModel => ({ ...goodEntry, expectedServingModel })),
      ...[`${target.endpoint} `, ` ${target.endpoint}`].map(endpoint => ({ ...goodEntry, endpoint })),
      ...[`${target.provider} `, ` ${target.provider}`].map(provider => ({ ...goodEntry, provider })),
      { ...goodEntry, endpoint: 'ftp://127.0.0.1/x' },
    ];
    for (const padded of paddedEntries) {
      const paddedBytes = Buffer.from(JSON.stringify({
        schemaVersion: 1,
        entries: [padded],
      }), 'utf8');
      expect(verifyContradictionCalibrationManifestBytes(paddedBytes, sha256(paddedBytes), target))
        .toEqual({ ok: false, reason: 'invalid_manifest_schema' });
    }

    // A manifest that pins a mutable alias never verifies, even with a matching tuple and SHA-256 (2B parity).
    for (const alias of ['fixture-current', 'screener-latest', 'model:preview']) {
      const aliasBytes = Buffer.from(JSON.stringify({
        schemaVersion: 1,
        entries: [{ ...goodEntry, expectedServingModel: alias }],
      }), 'utf8');
      expect(verifyContradictionCalibrationManifestBytes(aliasBytes, sha256(aliasBytes), { ...target, servingModel: alias }))
        .toEqual({ ok: false, reason: 'mutable_model_alias' });
    }

    // Forged passed=true below precision floor fails closed even if re-hashed
    const forgedBytes = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      entries: [{ ...goodEntry, precision: 0.65, passed: true }],
    }), 'utf8');
    expect(verifyContradictionCalibrationManifestBytes(forgedBytes, sha256(forgedBytes), target))
      .toEqual({ ok: false, reason: 'calibration_gate_not_met' });

    // Duplicate JSON keys fail closed before JSON.parse
    const dupJson = Buffer.from('{"schemaVersion":1,"schemaVersion":1,"entries":[]}', 'utf8');
    expect(verifyContradictionCalibrationManifestBytes(dupJson, sha256(dupJson), target))
      .toEqual({ ok: false, reason: 'invalid_manifest_json' });

    // Serving model confirmation rules
    expect(expectedContradictionServingModel({ requestedModel: 'alias', versionLabel: null })).toBe('alias');
    expect(expectedContradictionServingModel({ requestedModel: 'alias', versionLabel: 'pinned-v2' })).toBe('pinned-v2');
    expect(matchesCalibratedServingModel({ requestedModel: 'm1', versionLabel: null }, 'matched')).toBe(true);
    expect(matchesCalibratedServingModel({ requestedModel: 'm1', versionLabel: null }, 'version_label')).toBe(false);
    expect(matchesCalibratedServingModel({ requestedModel: 'alias', versionLabel: 'pinned-v2' }, 'version_label')).toBe(true);
    expect(matchesCalibratedServingModel({ requestedModel: 'alias', versionLabel: 'pinned-v2' }, 'matched')).toBe(false);
  });
});
