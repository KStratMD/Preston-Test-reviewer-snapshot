import { matchServingIdentity, normalizeDecision, type DecisionBinding, type DecisionContract } from '../../../../src/blueprint/ai/decisionDistribution';
import { validDistribution } from '../../../../src/blueprint/discovery/screening';

const fourPlaces: DecisionContract = {
  kind: 'local_decisions', framing: 'system_one', precision: 4, modelField: 'required',
  confidenceField: 'optional',
  usage: { input: 'input_tokens', output: 'output_tokens' },
};
const expected: DecisionBinding = { pairId: 'pair-001', requestedModel: 'synthetic-decision', versionLabel: 'synthetic-decision-20261203' };
const billed = { inputTokens: 40, outputTokens: 9 };

function rawDecision({
  first = '0.25', chosen = 'supports_text', pairId = expected.pairId, model = '"synthetic-decision"',
  distribution = `"supports_text":${first},"contradicts_text":0.25,"does_not_address":0.25,"insufficient_context":0.25`,
  extraAnswers = '', usage = '{"input_tokens":40,"output_tokens":9}',
}: { first?: string; chosen?: string; pairId?: string; model?: string | null; distribution?: string;
  extraAnswers?: string; usage?: string | null } = {}): Buffer {
  const identity = model === null ? '' : `"model":${model},`;
  const billing = usage === null ? '' : `,"usage":${usage}`;
  return Buffer.from(`{${identity}"answers":{${JSON.stringify(pairId)}:{"type":"choice","choice":${JSON.stringify(chosen)},"probabilities":{${distribution}}}${extraAnswers}}${billing}}`);
}

test.each([
  ['0.9997', '0.2497', false], ['0.9998', '0.2498', true], ['1.0001', '0.2501', true],
  ['1.0002', '0.2502', true], ['1.0003', '0.2503', false], ['1.0008', '0.2508', false],
])('four-place sum %s', (_sum, first, ok) => {
  const chosen = Number(first) < 0.25 ? 'contradicts_text' : 'supports_text';
  const result = normalizeDecision(rawDecision({ first, chosen }), fourPlaces, expected);
  expect(result.ok).toBe(ok);
  if (result.ok) expect(validDistribution(result.answer.distribution)).toBe(true);
  expect(result).toMatchObject({ usage: billed, matchStatus: 'matched' });
});

test('accepts ties, exact exponent precision and the configured returned version', () => {
  const result = normalizeDecision(rawDecision({ first: '25e-2', chosen: 'does_not_address',
    model: '"synthetic-decision-20261203"' }), fourPlaces, expected);
  expect(result).toEqual({ ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only', usage: billed, answer: {
    pairId: 'pair-001', label: 'does_not_address', distribution: {
      supports_text: 0.25, contradicts_text: 0.25, does_not_address: 0.25, insufficient_context: 0.25,
    },
  } });
});

test.each([
  ['excess fractional places in exponent notation', '25001e-5'],
  ['overflowing exponent', '1e65'], ['underflowing exponent', '1e-65'],
  ['an overlong numeric string', '0.' + '0'.repeat(63) + '1'], ['nonnumber', '"0.25"'],
  ['negative probability', '-0.25'], ['above one', '1.0001'],
])('rejects %s while preserving valid billing', (_label, first) => {
  expect(normalizeDecision(rawDecision({ first }), fourPlaces, expected)).toEqual({
    ok: false, reason: 'invalid_answer', matchStatus: 'matched', servingIdentityMatch: 'alias_only', usage: billed,
  });
});

test('uses the exact undocumented tolerance and rejects a selected nonmaximum', () => {
  const contract = { ...fourPlaces, precision: null };
  expect(normalizeDecision(rawDecision({ first: '0.250000001' }), contract, expected).ok).toBe(true);
  expect(normalizeDecision(rawDecision({ first: '0.250000001000001' }), contract, expected).ok).toBe(false);
  expect(normalizeDecision(rawDecision({ first: '0.250000000000001', chosen: 'contradicts_text' }), contract, expected).ok).toBe(false);
});

test('rejects unknown pairs, duplicate decoded keys, absent labels and zero distributions', () => {
  const missing = '"supports_text":0.5,"contradicts_text":0.25,"does_not_address":0.25';
  const zero = '"supports_text":0,"contradicts_text":0,"does_not_address":0,"insufficient_context":0';
  const duplicate = '"supports_text":0.25,"supports_\\u0074ext":0.25,"contradicts_text":0.25,"does_not_address":0.25,"insufficient_context":0.25';
  for (const reply of [rawDecision({ pairId: 'pair-002' }), rawDecision({ extraAnswers: ',"pair-001":{}' }),
    rawDecision({ distribution: missing }), rawDecision({ distribution: zero }), rawDecision({ distribution: duplicate })]) {
    expect(normalizeDecision(reply, fourPlaces, expected)).toMatchObject({ ok: false, reason: 'invalid_answer' });
  }
});

test('rejects wrong or missing required model independently of usage', () => {
  expect(normalizeDecision(rawDecision({ model: '"other"' }), fourPlaces, expected)).toEqual({
    ok: false, reason: 'wrong_model', matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch', usage: billed,
  });
  expect(normalizeDecision(rawDecision({ model: null }), fourPlaces, expected)).toEqual({
    ok: false, reason: 'wrong_model', matchStatus: 'unavailable', servingIdentityMatch: 'missing', usage: billed,
  });
});

test('attributes a documented omitted model separately from undocumented usage', () => {
  const contract: DecisionContract = { ...fourPlaces, modelField: 'may_be_absent', usage: null };
  expect(normalizeDecision(rawDecision({ model: null }), contract, expected)).toMatchObject({
    ok: true, matchStatus: 'unavailable', usage: null,
  });
  expect(normalizeDecision(rawDecision({ model: '"other"' }), contract, expected)).toEqual({
    ok: false, reason: 'wrong_model', matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch', usage: null,
  });
  expect(normalizeDecision(rawDecision({ usage: '{"input_tokens":40.5,"output_tokens":-2}' }), fourPlaces, expected))
    .toMatchObject({ ok: true, usage: null, servingIdentityMatch: 'alias_only' });
});

test('in-memory servingIdentityMatch enforces exact manifest equality and discards raw body.model', () => {
  const pinned: DecisionBinding = {
    pairId: 'pair-001',
    requestedModel: 'kev-4b-2026-11-01',
    versionLabel: 'kev-alias',
    expectedServingModel: 'kev-4b-2026-11-01',
  };
  const exact = normalizeDecision(rawDecision({ model: '"kev-4b-2026-11-01"' }), fourPlaces, pinned);
  expect(exact).toMatchObject({ ok: true, matchStatus: 'matched', servingIdentityMatch: 'exact_manifest_match' });
  expect(JSON.stringify(exact)).not.toContain('kev-4b-2026-11-01');

  const aliasOnly = normalizeDecision(rawDecision({ model: '"kev-alias"' }), fourPlaces, pinned);
  expect(aliasOnly).toMatchObject({ ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only' });
  expect(JSON.stringify(aliasOnly)).not.toContain('kev-alias');

  const drifted = normalizeDecision(rawDecision({ model: '"kev-4b-drifted-999"' }), fourPlaces, pinned);
  expect(drifted).toMatchObject({ ok: false, reason: 'wrong_model', matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch' });
  expect(JSON.stringify(drifted)).not.toContain('kev-4b-drifted-999');

  const missing = normalizeDecision(rawDecision({ model: null }), fourPlaces, pinned);
  expect(missing).toMatchObject({ ok: false, reason: 'wrong_model', matchStatus: 'unavailable', servingIdentityMatch: 'missing' });

  expect(matchServingIdentity('kev-4b-2026-11-01', pinned)).toBe('exact_manifest_match');
  expect(matchServingIdentity('kev-alias', pinned)).toBe('alias_only');
  expect(matchServingIdentity('kev-other', pinned)).toBe('mismatch');
  expect(matchServingIdentity(undefined, pinned)).toBe('missing');
  expect(matchServingIdentity('', pinned)).toBe('missing');
});
