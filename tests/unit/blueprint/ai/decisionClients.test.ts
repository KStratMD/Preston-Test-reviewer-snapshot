import { decisionContract, createDecisionAdapter, serializeDecision } from '../../../../src/blueprint/ai/decisionClients';
import { normalizeDecision, type DecisionContract } from '../../../../src/blueprint/ai/decisionDistribution';
import { canonicalDestination, requestTarget, type DecisionKind } from '../../../../src/blueprint/ai/destination';
import { wireHeaders } from '../../../../src/blueprint/ai/generator';
import { canonicalJsonByteLength } from '../../../../src/blueprint/discovery/canonical';
import { SCREEN_RUBRIC, type ScreenInput } from '../../../../src/blueprint/discovery/screening';
import fixtures from './decisionFixtures.testdata.json';

const kinds = ['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions'] as const;
const input: ScreenInput = { ...fixtures.projection,
  excerpt: { ...fixtures.projection.excerpt, anchor: { kind: 'text', start: 0, end: 26 } },
  gaps: [], rubric: SCREEN_RUBRIC,
};
const context = { signal: new AbortController().signal, attempt: 1 };
const local = canonicalDestination({
  role: 'screener', kind: 'local_decisions', canonicalBaseUrl: 'http://127.0.0.1:8765',
  requestedModel: fixtures.synthetic.model,
});
const synthetic: DecisionContract = {
  kind: 'local_decisions', framing: 'system_one', modelField: 'required', precision: null,
  confidenceField: 'optional',
  usage: { input: 'fixture_prompt', output: 'fixture_reply' },
};
const syntheticResponse = Buffer.from(fixtures.synthetic.responseBytes);
const fixedAuth = 'synthetic-decision-key';

test.each(kinds)('pins the independently transcribed and versioned %s contract', async kind => {
  const fixture = fixtures.vendor[kind];
  const contract = decisionContract(kind);
  expect(contract).toEqual(fixture.contract);
  if (!contract) throw new Error('missing registered contract');
  const { shape, sources } = fixture.publishedReference;
  for (const source of sources) {
    expect(source).toMatchObject({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/), retrievedUtc: '2026-12-04' });
    expect(source.selector.length).toBeGreaterThan(0);
  }
  const wireRequest = JSON.parse(fixture.requestBytes);
  const wireResponse = JSON.parse(fixture.responseBytes);
  const fieldNames = (value: object) => Object.keys(value);
  const openAi = shape.questionsContainer === 'array';
  const question = openAi ? wireRequest.questions[0] : wireRequest.questions[input.pairId];
  const answer = openAi ? wireResponse.answers[0] : wireResponse.answers[input.pairId];
  expect(Array.isArray(wireRequest.questions)).toBe(openAi);
  expect(Array.isArray(answer.probabilities)).toBe(shape.probabilitiesContainer === 'array');
  expect(fieldNames(wireRequest)).toEqual(expect.arrayContaining(shape.requestRequired));
  expect(shape.requestFields).toEqual(expect.arrayContaining(fieldNames(wireRequest)));
  expect(shape.questionFields).toEqual(expect.arrayContaining(fieldNames(question)));
  expect(fieldNames(wireResponse)).toEqual(expect.arrayContaining(shape.responseRequired));
  expect(fieldNames(answer)).toEqual(expect.arrayContaining(shape.answerRequired));
  expect(shape.usageFields).toEqual(expect.arrayContaining(fieldNames(wireResponse.usage)));
  if ('optionFields' in shape) expect(fieldNames(question.choices[0])).toEqual(expect.arrayContaining(shape.optionFields));
  if ('probabilityEntryFields' in shape) {
    expect(fieldNames(answer.probabilities[0])).toEqual(expect.arrayContaining(shape.probabilityEntryFields));
  }
  if ('providerFields' in shape) expect(fieldNames(wireRequest.provider)).toEqual(shape.providerFields);
  if ('publishedModelExample' in shape) {
    expect([fixture.destination.requestedModel, fixture.destination.versionLabel]).toContain(shape.publishedModelExample);
  }

  const destination = canonicalDestination(fixture.destination);
  expect(requestTarget(destination).href).toBe(fixture.destination.canonicalBaseUrl + fixture.contract.path);
  expect(serializeDecision(destination, input, contract)).toEqual(Buffer.from(fixture.requestBytes));
  const send = jest.fn(async (bytes: Buffer, expected: Parameters<typeof normalizeDecision>[2]) => {
    expect(bytes).toEqual(Buffer.from(fixture.requestBytes));
    const decoded = normalizeDecision(Buffer.from(fixture.responseBytes), contract, expected);
    expect(decoded).toMatchObject(fixture.expectedAnswer);
    return decoded;
  });
  const result = await createDecisionAdapter(destination, contract, send).screen(input, context);
  expect(send).toHaveBeenCalledTimes(1);
  expect(result).toEqual({ kind: 'ok', usage: { inputTokens: 20, outputTokens: 12 }, value: [{
    ...fixture.expectedAnswer.answer, modelId: destination.requestedModel, availability: 'available',
  }] });
  if (kind !== 'local_decisions') expect(() => wireHeaders(destination, null)).toThrow('invalid_provider_auth');
  expect(wireHeaders(destination, fixedAuth)).toEqual({
    authorization: 'Bearer ' + fixedAuth,
    'content-type': 'application/json', accept: 'application/json', 'accept-encoding': 'identity',
  });
});

test('traverses the synthetic adapter with a separate contract and matching byte fixture', async () => {
  const send = jest.fn(async (bytes: Buffer, expected: Parameters<typeof normalizeDecision>[2]) => {
    expect(bytes).toEqual(Buffer.from(fixtures.synthetic.requestBytes));
    return normalizeDecision(syntheticResponse, synthetic, expected);
  });
  const adapter = createDecisionAdapter(local, synthetic, send);
  expect(adapter.projectionPolicy).toBe('l1');
  expect(await adapter.screen(input, context)).toEqual({
    kind: 'ok', value: [{
      pairId: 'pair-1', modelId: local.requestedModel, label: 'supports_text',
      distribution: fixtures.synthetic.distribution, availability: 'available',
    }], usage: { inputTokens: 20, outputTokens: 12 },
  });
  expect(send).toHaveBeenCalledWith(Buffer.from(fixtures.synthetic.requestBytes),
    { pairId: 'pair-1', requestedModel: local.requestedModel, versionLabel: null }, context);
  expect(decisionContract(local.kind as DecisionKind)).not.toEqual(synthetic);
  expect(wireHeaders(local, null)).not.toHaveProperty('authorization');
});

test('enforces the exact canonical UTF-8 4 KiB bound before calling the peer', async () => {
  const send = jest.fn(async (_: Buffer, expected: Parameters<typeof normalizeDecision>[2]) =>
    normalizeDecision(syntheticResponse, synthetic, expected));
  const adapter = createDecisionAdapter(local, synthetic, send);
  const remaining = 4096 - canonicalJsonByteLength({ ...input, claim: '' });
  const exactly = { ...input, claim: 'é' + 'a'.repeat(remaining - 2) };
  expect(canonicalJsonByteLength(exactly)).toBe(4096);
  expect(await adapter.screen(exactly, context)).toMatchObject({ kind: 'ok' });
  const oversized = { ...exactly, claim: exactly.claim + 'a' };
  expect(await adapter.screen(oversized, context)).toEqual({ kind: 'failure', code: 'unsupported_input' });
  expect(() => serializeDecision(local, oversized, synthetic)).toThrow('projection_limit');
  expect(send).toHaveBeenCalledTimes(1);
});

test('only serializes the approved projection fields and host rubric', () => {
  const decorated = { ...input, candidateId: 'excluded-candidate', rationale: 'excluded-rationale', wholePacket: 'excluded-packet',
    context: input.context.map(item => ({ ...item, metadata: 'excluded-context' })),
    excerpt: { ...input.excerpt, metadata: 'excluded-excerpt' },
  };
  expect(serializeDecision(local, decorated, synthetic)).toEqual(Buffer.from(fixtures.synthetic.requestBytes));
});

test('a defined operator with its registry entry withheld has no dispatch target', () => {
  const registry = '../../../../src/blueprint/ai/decision-contracts.json';
  jest.doMock(registry, () => ({ local_decisions: fixtures.vendor.local_decisions.contract }));
  try {
    jest.isolateModules(() => {
      const current = jest.requireActual<typeof import('../../../../src/blueprint/ai/destination')>(
        '../../../../src/blueprint/ai/destination');
      const destination = current.canonicalDestination(fixtures.vendor.openai_decisions.destination);
      expect(current.registeredDecisionContract('openai_decisions')).toBeNull();
      expect(() => current.requestTarget(destination)).toThrow('decision_contract_unavailable');
    });
  } finally {
    jest.dontMock(registry);
  }
});

test('unrecognized kinds have no registry contract and a mismatched adapter sends nothing', async () => {
  const kind = 'fixture_unpublished' as DecisionKind;
  expect(decisionContract(kind)).toBeNull();
  expect(decisionContract('toString' as DecisionKind)).toBeNull();
  const send = jest.fn(async () => normalizeDecision(syntheticResponse, synthetic,
    { pairId: input.pairId, requestedModel: local.requestedModel }));
  const adapter = createDecisionAdapter(local, { ...synthetic, kind }, send);
  expect(await adapter.screen(input, context)).toMatchObject({ kind: 'failure' });
  expect(send).not.toHaveBeenCalled();
});

test('requires exact destination and answer identities without retries', async () => {
  const raw = Buffer.from(fixtures.synthetic.responseBytes.replace(fixtures.synthetic.model, 'different-model'));
  const send = jest.fn(async (_: Buffer, expected: Parameters<typeof normalizeDecision>[2]) => normalizeDecision(raw, synthetic, expected));
  expect(await createDecisionAdapter(local, synthetic, send).screen(input, context))
    .toEqual({ kind: 'failure', code: 'schema', usage: { inputTokens: 20, outputTokens: 12 } });
  expect(send).toHaveBeenCalledTimes(1);
  const cancelled = { signal: AbortSignal.abort(), attempt: 1 };
  expect(await createDecisionAdapter(local, synthetic, send).screen(input, cancelled))
    .toEqual({ kind: 'failure', code: 'cancelled' });
  expect(send).toHaveBeenCalledTimes(1);
});

test('passes expectedServingModel to send and preserves diagnostic identity via observeIdentity without persisting raw body.model', async () => {
  const observations: unknown[] = [];
  const rawModel = fixtures.synthetic.model;
  const send = jest.fn(async (_: Buffer, expected: Parameters<typeof normalizeDecision>[2]) =>
    normalizeDecision(syntheticResponse, synthetic, expected));
  const adapter = createDecisionAdapter(local, synthetic, send, {
    expectedServingModel: rawModel,
    observeIdentity: obs => observations.push(obs),
  });
  const res = await adapter.screen(input, context);
  expect(res.kind).toBe('ok');
  expect(observations).toEqual([{
    pairId: 'pair-1',
    ok: true,
    matchStatus: 'matched',
    servingIdentityMatch: 'exact_manifest_match',
  }]);
  expect(JSON.stringify(observations)).not.toContain(rawModel);
});

test.each(kinds)('checks the published confidence presence and shape for %s', kind => {
  const contract = decisionContract(kind);
  if (!contract) throw new Error('missing registered contract');
  const fixture = fixtures.vendor[kind];
  const binding = { pairId: input.pairId, requestedModel: fixture.destination.requestedModel, versionLabel: fixture.destination.versionLabel };
  const raw = JSON.parse(fixture.responseBytes);
  const answer = kind === 'openai_decisions' ? raw.answers[0] : raw.answers[input.pairId];
  for (const confidence of [null, '0.9', -0.01, 1.01]) {
    answer.confidence = confidence;
    expect(normalizeDecision(Buffer.from(JSON.stringify(raw)), contract, binding)).toMatchObject({
      ok: false, reason: 'invalid_answer', usage: { inputTokens: 20, outputTokens: 12 },
    });
  }
  delete answer.confidence;
  expect(normalizeDecision(Buffer.from(JSON.stringify(raw)), contract, binding).ok)
    .toBe(kind === 'openrouter_decisions' || kind === 'local_decisions');
});

test('validates the OpenAI named answer and exact four different probability values', () => {
  const contract = decisionContract('openai_decisions');
  if (!contract) throw new Error('missing registered contract');
  const fixture = fixtures.vendor.openai_decisions;
  const binding = { pairId: input.pairId, requestedModel: fixture.destination.requestedModel };
  const wrongPair = fixture.responseBytes.replace('"name":"pair-1"', '"name":"a-different-pair"');
  const duplicate = fixture.responseBytes.replace('"value":"insufficient_context"', '"value":"supports_text"');
  const stringProbability = fixture.responseBytes.replace('"probability":0.15', '"probability":"0.15"');
  for (const raw of [wrongPair, duplicate, stringProbability]) {
    expect(normalizeDecision(Buffer.from(raw), contract, binding)).toMatchObject({
      ok: false, reason: 'invalid_answer', matchStatus: 'matched', usage: { inputTokens: 20, outputTokens: 12 },
    });
  }
});

test.each([
  ['openai_decisions', 'http://127.0.0.1:8765'],
  ['typesafe_jev', 'https://api.typesafe.ai:444'],
  ['openrouter_decisions', 'https://decision.example'],
  ['openrouter_decisions', 'https://openrouter.ai/another-api'],
  ['local_decisions', 'https://other.example'],
])('refuses off-contract destinations for %s at %s', (kind, canonicalBaseUrl) => {
  expect(() => canonicalDestination({ role: 'screener', kind, canonicalBaseUrl, requestedModel: 'sample' }))
    .toThrow('invalid_destination');
});
