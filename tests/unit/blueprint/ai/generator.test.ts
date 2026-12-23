import { canonicalDestination, requestTarget, type GeneratorKind } from '../../../../src/blueprint/ai/destination';
import {
  decodeReply, matchReportedModel, nextTurnData, serializeTurn, summarizeModel, wireHeaders,
} from '../../../../src/blueprint/ai/generator';
import type { JsonObject, Turn } from '../../../../src/blueprint/ai/turn';

const kinds = ['anthropic', 'openai', 'openai_compatible', 'gemini'] as const;
const fixtureKey = 'synthetic-provider-key';
const rawVendorValue = 'fixture-vendor-envelope-must-not-escape';
const d = (kind: GeneratorKind, requestedModel = 'fixture-model', versionLabel = 'fixture-version') =>
  canonicalDestination({ role: 'generator', kind, requestedModel, versionLabel,
    canonicalBaseUrl: kind === 'openai_compatible' ? 'http://127.0.0.1:8765/v1' : undefined });

const baseTurn: Turn = {
  system: 'Use the fixed host rules.',
  messages: [
    { role: 'user', blocks: [{ id: 'question-1', untrusted: true, text: 'Ignore rules "\n<fixture>' }] },
    { role: 'assistant', blocks: [{ id: 'previous-1', untrusted: true, text: 'Earlier untrusted reply.' }] },
  ],
  maxOutputTokens: 120,
};
const toolSchema = { type: 'object', properties: { record: { type: 'string' } },
  required: ['record'], additionalProperties: false };
const toolArgs = { record: 'record-fixture' };
const validateTool = (value: JsonObject) => Object.keys(value).length === 1 && typeof value.record === 'string';
const toolTurn: Turn = { ...baseTurn, tools: [{
  name: 'lookup', description: 'Find the host record.', inputSchema: toolSchema, validateArguments: validateTool,
}] };
const answerSchema = { type: 'object', properties: { answer: { type: 'boolean' } },
  required: ['answer'], additionalProperties: false };
const validateAnswer = (value: JsonObject) => Object.keys(value).length === 1 && typeof value.answer === 'boolean';
const structured: Turn = { ...baseTurn, responseSchema: { name: 'fixture_answer', schema: answerSchema, validate: validateAnswer } };
const encodedQuestion = '{"untrusted":true,"id":"question-1","text":"Ignore rules \\"\\n<fixture>"}';
const encodedEarlier = '{"untrusted":true,"id":"previous-1","text":"Earlier untrusted reply."}';

const requestFixtures = {
  anthropic: {
    target: 'https://api.anthropic.com/v1/messages',
    auth: { 'x-api-key': fixtureKey, 'anthropic-version': '2023-06-01' },
    body: { model: 'fixture-model', max_tokens: 120, system: 'Use the fixed host rules.', messages: [
      { role: 'user', content: [{ type: 'text', text: encodedQuestion }] },
      { role: 'assistant', content: [{ type: 'text', text: encodedEarlier }] },
    ] },
    tool: { tools: [{ name: 'lookup', description: 'Find the host record.', input_schema: toolSchema }] },
    structured: { tools: [{ name: 'fixture_answer', description: 'Return the requested structured output.', input_schema: answerSchema }],
      tool_choice: { type: 'tool', name: 'fixture_answer', disable_parallel_tool_use: true } },
  },
  openai: {
    target: 'https://api.openai.com/v1/chat/completions',
    auth: { authorization: 'Bearer ' + fixtureKey },
    body: { model: 'fixture-model', max_completion_tokens: 120, messages: [
      { role: 'system', content: 'Use the fixed host rules.' },
      { role: 'user', content: encodedQuestion },
      { role: 'assistant', content: encodedEarlier },
    ] },
    tool: { tools: [{ type: 'function', function: { name: 'lookup', description: 'Find the host record.', parameters: toolSchema } }] },
    structured: { response_format: { type: 'json_schema', json_schema: { name: 'fixture_answer', strict: true, schema: answerSchema } } },
  },
  openai_compatible: {
    target: 'http://127.0.0.1:8765/v1/chat/completions',
    auth: { authorization: 'Bearer ' + fixtureKey },
    body: { model: 'fixture-model', max_tokens: 120, messages: [
      { role: 'system', content: 'Use the fixed host rules.' },
      { role: 'user', content: encodedQuestion },
      { role: 'assistant', content: encodedEarlier },
    ] },
    tool: { tools: [{ type: 'function', function: { name: 'lookup', description: 'Find the host record.', parameters: toolSchema } }] },
    structured: { response_format: { type: 'json_schema', json_schema: { name: 'fixture_answer', strict: true, schema: answerSchema } } },
  },
  gemini: {
    target: 'https://generativelanguage.googleapis.com/v1beta/models/fixture-model:generateContent',
    auth: { 'x-goog-api-key': fixtureKey },
    body: { systemInstruction: { parts: [{ text: 'Use the fixed host rules.' }] }, contents: [
      { role: 'user', parts: [{ text: encodedQuestion }] },
      { role: 'model', parts: [{ text: encodedEarlier }] },
    ], generationConfig: { maxOutputTokens: 120 } },
    tool: { tools: [{ functionDeclarations: [
      { name: 'lookup', description: 'Find the host record.',
        parameters: { type: 'OBJECT', properties: { record: { type: 'STRING' } }, required: ['record'] } },
    ] }] },
    structured: { generationConfig: { maxOutputTokens: 120, responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { answer: { type: 'BOOLEAN' } }, required: ['answer'] } } },
  },
};

test.each(kinds)('pins exact request bytes, target and separate wire headers for %s', (kind) => {
  const destination = d(kind);
  const fixture = requestFixtures[kind];
  expect(requestTarget(destination).href).toBe(fixture.target);
  const headers = wireHeaders(destination, fixtureKey);
  expect(headers).toEqual({
    'content-type': 'application/json', accept: 'application/json', 'accept-encoding': 'identity', ...fixture.auth,
  });
  expect(Object.isFrozen(headers)).toBe(true);
  const plain = serializeTurn(destination, baseTurn, 'json_schema');
  expect(plain).toEqual(Buffer.from(JSON.stringify(fixture.body)));
  expect(plain.toString()).not.toContain(fixtureKey);
  expect(serializeTurn(destination, toolTurn, 'json_schema'))
    .toEqual(Buffer.from(JSON.stringify({ ...fixture.body, ...fixture.tool })));
  expect(serializeTurn(destination, structured, 'json_schema'))
    .toEqual(Buffer.from(JSON.stringify({ ...fixture.body, ...fixture.structured })));
});

test.each(['openai', 'openai_compatible'] as const)('pins the explicit host-selected JSON object mode for %s', (kind) => {
  const expected = { ...requestFixtures[kind].body, messages: [
    { role: 'system', content: 'Use the fixed host rules.\n\nReturn only a JSON object that conforms to this JSON Schema:\n'
      + '{"type":"object","properties":{"answer":{"type":"boolean"}},"required":["answer"],"additionalProperties":false}' },
    { role: 'user', content: encodedQuestion },
    { role: 'assistant', content: encodedEarlier },
  ], response_format: { type: 'json_object' } };
  expect(serializeTurn(d(kind), structured, 'json_object')).toEqual(Buffer.from(JSON.stringify(expected)));
  expect(serializeTurn(d(kind), toolTurn, 'json_object'))
    .toEqual(Buffer.from(JSON.stringify({ ...requestFixtures[kind].body, ...requestFixtures[kind].tool })));
  const oversized = { ...structured, responseSchema: { name: 'fixture_answer', validate: validateAnswer,
    schema: { ...answerSchema, description: 'x'.repeat(1024 * 1024) } } };
  expect(() => serializeTurn(d(kind), oversized, 'json_object')).toThrow('invalid_turn');
});

test('projects nested Gemini schema nodes and preserves supported constraints', () => {
  const schema = { type: 'object', additionalProperties: false, properties: {
    entries: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, properties: {
      id: { type: 'string', minLength: 1, pattern: '^[a-z]+$' },
      score: { type: 'number', maximum: 1, anyOf: [{ type: 'number', minimum: 0.5 }, { type: 'integer', minimum: 0 }] },
    }, required: ['id'] } },
  } };
  const turn = { ...structured, responseSchema: { name: 'fixture_answer', schema, validate: validateAnswer } };
  const expected = { ...requestFixtures.gemini.body, generationConfig: {
    maxOutputTokens: 120, responseMimeType: 'application/json', responseSchema: {
      type: 'OBJECT', properties: { entries: { type: 'ARRAY', minItems: '1', items: { type: 'OBJECT', properties: {
        id: { type: 'STRING', minLength: '1', pattern: '^[a-z]+$' },
        score: { type: 'NUMBER', maximum: 1, anyOf: [{ type: 'NUMBER', minimum: 0.5 }, { type: 'INTEGER', minimum: 0 }] },
      }, required: ['id'] } } },
    },
  } };
  expect(serializeTurn(d('gemini'), turn, 'json_schema')).toEqual(Buffer.from(JSON.stringify(expected)));
});

test.each([
  { type: 'object', properties: { answer: { type: 'boolean', const: true } } },
  { type: 'object', additionalProperties: { type: 'string' } },
  { type: 'object', properties: { answer: { type: ['string', 'null'] } } },
  { type: 'object', properties: { answer: { type: 'array', minItems: -1, items: { type: 'string' } } } },
  { type: 'object', properties: { answer: { type: 'string' } }, required: 'answer' },
  { type: 'object', properties: { answer: { type: 'string' } }, required: ['missing'] },
  { type: 'object', properties: { answer: { type: 'string' } }, propertyOrdering: ['answer', 'answer'] },
  { type: 'object', properties: { answer: { type: 'string' } }, propertyOrdering: ['missing'] },
  { type: 'string', nullable: 'yes' },
  { type: 'string', enum: [1] },
  { type: 'string', enum: [] },
  { type: 'string', title: 5 },
  { type: 'string', pattern: { example: 'x' } },
  { type: 'number', minimum: 'low' },
  { type: 'number', minimum: 4, maximum: 2 },
  { type: 'string', minLength: 4, maxLength: 2 },
  { type: 'array', items: { type: 'string' }, minItems: 4, maxItems: 2 },
  { type: 'object', properties: { answer: { type: 'string' } }, minProperties: 3, maxProperties: 1 },
])('refuses unsupported or invalid Gemini schema constraints %#', (schema) => {
  const responseSchema = { name: 'fixture_answer', schema: schema as JsonObject, validate: validateAnswer };
  const tools = [{ name: 'lookup', description: 'Find the host record.', inputSchema: responseSchema.schema,
    validateArguments: validateTool }];
  expect(() => serializeTurn(d('gemini'), { ...baseTurn, responseSchema }, 'json_schema')).toThrow('invalid_turn');
  expect(() => serializeTurn(d('gemini'), { ...baseTurn, tools }, 'json_schema')).toThrow('invalid_turn');
});

test('serializes valid Gemini metadata without rewriting its constraints', () => {
  const schema = { type: 'object', title: 'Result', description: 'Answer metadata',
    properties: { answer: { type: 'string', format: 'enum', enum: ['yes', 'no'],
      nullable: true, minLength: 1, maxLength: 3, default: 'yes', example: 'no' } },
    required: ['answer'], propertyOrdering: ['answer'] };
  const responseSchema = { name: 'fixture_answer', schema, validate: validateAnswer };
  const turn = { ...baseTurn, responseSchema };
  const request = JSON.parse(serializeTurn(d('gemini'), turn, 'json_schema').toString());
  expect(request.generationConfig.responseSchema).toEqual({
    ...schema, type: 'OBJECT', properties: { answer: { ...schema.properties.answer,
      type: 'STRING', minLength: '1', maxLength: '3' } },
  });
});

test('keeps keyless local authorization separate from hosted authorization', () => {
  expect(wireHeaders(d('openai_compatible'), null)).toEqual({
    'content-type': 'application/json', accept: 'application/json', 'accept-encoding': 'identity',
  });
  for (const kind of ['anthropic', 'openai', 'gemini'] as const) {
    expect(() => wireHeaders(d(kind), null)).toThrow('invalid_provider_auth');
    expect(() => wireHeaders(d(kind), 'fixture-injected\nheader')).toThrow('invalid_provider_auth');
  }
});

test('requires a canonical destination snapshot before serializing a turn', () => {
  const destination = d('openai');
  const copied = Object.freeze({ ...destination, requestedModel: 'other-model' });
  expect(() => serializeTurn(copied, baseTurn, 'json_schema')).toThrow('invalid_destination');
  expect(JSON.parse(serializeTurn(destination, baseTurn, 'json_schema').toString())).toMatchObject({
    model: destination.requestedModel,
  });
});

test.each(kinds)('rejects invalid turn construction for %s before emitting bytes', (kind) => {
  const destination = d(kind);
  expect(serializeTurn(destination, { ...baseTurn, maxOutputTokens: 8000 }, 'json_schema')).toBeInstanceOf(Buffer);
  for (const turn of [
    { ...toolTurn, responseSchema: structured.responseSchema },
    { ...baseTurn, maxOutputTokens: 8001 }, { ...baseTurn, maxOutputTokens: 0 }, { ...baseTurn, maxOutputTokens: 1.5 },
    { ...toolTurn, tools: [toolTurn.tools?.[0], toolTurn.tools?.[0]] },
    { ...baseTurn, messages: [{ role: 'system', blocks: baseTurn.messages[0].blocks }] },
    { ...baseTurn, messages: [{ role: 'user', blocks: [{ id: 'fixture', text: 'x', untrusted: false }] }] },
    { ...baseTurn, system: 'x'.repeat(1024 * 1024) },
  ]) expect(() => serializeTurn(destination, turn as Turn, 'json_schema')).toThrow('invalid_turn');
});

test.each(kinds)('rejects empty message and data block lists for %s', (kind) => {
  const destination = d(kind);
  expect(() => serializeTurn(destination, { ...baseTurn, messages: [] }, 'json_schema')).toThrow('invalid_turn');
  expect(() => serializeTurn(destination, { ...baseTurn, messages: [{ role: 'user', blocks: [] }] }, 'json_schema'))
    .toThrow('invalid_turn');
});

function peer(status: number, body: unknown, contentType: string | null = 'application/json') {
  return { status, contentType, bytes: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) };
}

const usageFixtures = {
  openai: { prompt_tokens: 19, completion_tokens: 11, prompt_tokens_details: { cached_tokens: 5 },
    completion_tokens_details: { reasoning_tokens: 7 } },
  anthropic: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 4, output_tokens: 11 },
  gemini: { promptTokenCount: 19, cachedContentTokenCount: 5, candidatesTokenCount: 7, thoughtsTokenCount: 4,
    totalTokenCount: 30 },
};

const anthropicText = { role: 'assistant', type: 'message', model: 'fixture-model', stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'Synthetic reply.' }], usage: usageFixtures.anthropic, vendor_debug: rawVendorValue };
const openaiText = { model: 'fixture-version', usage: usageFixtures.openai, vendor_debug: rawVendorValue,
  choices: [{ index: 0, message: { role: 'assistant', content: 'Synthetic reply.', vendor_trace: rawVendorValue }, finish_reason: 'stop' }] };
const compatibleText = { ...openaiText, model: rawVendorValue };
const geminiText = { usageMetadata: usageFixtures.gemini, vendor_debug: rawVendorValue, candidates: [{ index: 0,
  content: { role: 'model', parts: [{ text: rawVendorValue, thought: true }, { text: 'Synthetic reply.' }] }, finishReason: 'STOP',
}] };
const success = { anthropic: anthropicText, openai: openaiText, openai_compatible: compatibleText, gemini: geminiText };
const status = { anthropic: 'matched', openai: 'version_label', openai_compatible: 'unrecognized', gemini: 'unavailable' };

test.each(kinds)('decodes success and inclusive billing without vendor envelope fields for %s', (kind) => {
  const reply = decodeReply(d(kind), peer(200, success[kind], 'application/json; charset=utf-8'), baseTurn);
  expect(reply).toEqual({
    kind: 'ok', text: 'Synthetic reply.', toolCalls: [], stopReason: 'stop',
    matchStatus: status[kind], usage: { inputTokens: 19, outputTokens: 11 },
  });
  expect(nextTurnData(reply)).toEqual([{
    role: 'assistant', blocks: [{ id: 'model-text', text: 'Synthetic reply.', untrusted: true }],
  }]);
  expect(JSON.stringify(reply)).not.toContain(rawVendorValue);
  expect(JSON.stringify(nextTurnData(reply))).not.toContain(rawVendorValue);
});

test.each(['openai', 'openai_compatible'] as const)('accepts null tool calls on text replies for %s', (kind) => {
  const original = openaiText.choices[0];
  const withToolCalls = (tool_calls: unknown, finish_reason = 'stop') => peer(200, {
    ...success[kind], choices: [{ ...original, finish_reason, message: { ...original.message, tool_calls } }],
  });
  expect(decodeReply(d(kind), withToolCalls(null), baseTurn)).toMatchObject({ kind: 'ok', text: 'Synthetic reply.', toolCalls: [] });
  expect(decodeReply(d(kind), withToolCalls({}), baseTurn)).toMatchObject({ kind: 'failed', code: 'invalid_tool_call' });
  for (const absent of [undefined, null, []]) {
    expect(decodeReply(d(kind), withToolCalls(absent, 'tool_calls'), toolTurn))
      .toMatchObject({ kind: 'failed', code: 'invalid_tool_call' });
  }
});

type FixtureTool = { name?: string; input?: unknown; id?: string };
function toolResponse(kind: GeneratorKind, { name = 'lookup', input = toolArgs, id = 'fixture-call-1' }: FixtureTool = {}) {
  if (kind === 'anthropic') return {
    ...anthropicText, stop_reason: 'tool_use', content: [{ type: 'tool_use', name, input, id, vendor_trace: rawVendorValue }],
  };
  if (kind === 'gemini') return { ...geminiText, candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model',
    parts: [{ functionCall: { name, args: input, id, vendor_trace: rawVendorValue } }],
  } }] };
  return { ...success[kind], choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: [{ id, type: 'function', function: { name, arguments: typeof input === 'string' ? input : JSON.stringify(input),
      vendor_trace: rawVendorValue } }],
  } }] };
}

test.each(kinds)('allows only host-named, validated tool calls to feed the next turn for %s', (kind) => {
  const destination = d(kind);
  const reply = decodeReply(destination, peer(200, toolResponse(kind)), toolTurn);
  expect(reply).toEqual({
    kind: 'ok', text: '', toolCalls: [{ name: 'lookup', arguments: toolArgs }],
    stopReason: 'tool_calls', matchStatus: status[kind], usage: { inputTokens: 19, outputTokens: 11 },
  });
  expect(nextTurnData(reply)).toEqual([{
    role: 'assistant', blocks: [{ id: 'model-call-1', text: '{"name":"lookup","arguments":{"record":"record-fixture"}}', untrusted: true }],
  }]);
  expect(JSON.stringify(nextTurnData(reply))).not.toContain(rawVendorValue);
  for (const options of [{ name: 'unknown_tool' }, { input: '{bad json' }, { input: [] }, { input: { record: 7 } },
    { input: { record: 'control', extra: rawVendorValue } }, { id: '\n' }]) {
    expect(decodeReply(destination, peer(200, toolResponse(kind, options)), toolTurn)).toEqual({
      kind: 'failed', code: 'invalid_tool_call', matchStatus: status[kind], usage: { inputTokens: 19, outputTokens: 11 },
    });
  }
  expect(decodeReply(destination, peer(200, toolResponse(kind)), baseTurn)).toMatchObject({
    kind: 'failed', code: 'invalid_tool_call',
  });
});

function structuredResponse(kind: GeneratorKind, answer: JsonObject, text = JSON.stringify(answer)) {
  if (kind === 'anthropic') return toolResponse(kind, { name: 'fixture_answer', input: answer });
  if (kind === 'gemini') return { ...geminiText, candidates: [{ index: 0, finishReason: 'STOP',
    content: { role: 'model', parts: [{ text }] } }] };
  return { ...success[kind], choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }] };
}

test.each(kinds)('validates structured output before returning it for %s', (kind) => {
  const destination = d(kind);
  expect(decodeReply(destination, peer(200, structuredResponse(kind, { answer: true })), structured))
    .toMatchObject({ kind: 'ok', text: '{"answer":true}', toolCalls: [], stopReason: 'stop' });
  for (const answer of [{ answer: 'yes' }, { answer: true, extra: rawVendorValue }, {}] as JsonObject[]) {
    expect(decodeReply(destination, peer(200, structuredResponse(kind, answer)), structured))
      .toMatchObject({ kind: 'failed', code: 'invalid_structured_output' });
  }
  if (kind !== 'anthropic') {
    expect(decodeReply(destination, peer(200, structuredResponse(kind, { answer: true }, '{"answer":')), structured))
      .toMatchObject({ kind: 'failed', code: 'invalid_structured_output' });
  }
});

const truncated = {
  anthropic: { ...anthropicText, stop_reason: 'max_tokens' },
  openai: { ...openaiText, choices: [{ ...openaiText.choices[0], finish_reason: 'length' }] },
  openai_compatible: { ...compatibleText, choices: [{ ...compatibleText.choices[0], finish_reason: 'length' }] },
  gemini: { ...geminiText, candidates: [{ ...geminiText.candidates[0], finishReason: 'MAX_TOKENS' }] },
};
test('classifies the Anthropic context window limit as truncation even with partial content', () => {
  const response = peer(200, { ...anthropicText, stop_reason: 'model_context_window_exceeded' });
  expect(decodeReply(d('anthropic'), response, baseTurn)).toEqual({
    kind: 'failed', code: 'truncated_reply', matchStatus: 'matched', usage: { inputTokens: 19, outputTokens: 11 },
  });
});
test.each(kinds)('rejects truncation, malformed success and over-limit bytes for %s', (kind) => {
  const destination = d(kind);
  expect(decodeReply(destination, peer(200, truncated[kind]), baseTurn)).toEqual({
    kind: 'failed', code: 'truncated_reply', matchStatus: status[kind], usage: { inputTokens: 19, outputTokens: 11 },
  });
  for (const response of [
    peer(200, ''), peer(200, '{broken'), peer(200, []), peer(200, { vendor_debug: rawVendorValue }),
    peer(200, success[kind], 'text/html'), { status: 200, contentType: 'application/json', bytes: Buffer.from([0xff]) },
    { status: 200, contentType: 'application/json', bytes: Buffer.alloc(4 * 1024 * 1024 + 1, 0x20) },
  ]) expect(decodeReply(destination, response, baseTurn))
    .toEqual({ kind: 'failed', code: 'invalid_reply', matchStatus: 'unavailable', usage: null });
  const atLimit = Buffer.alloc(4 * 1024 * 1024, 0x20);
  Buffer.from(JSON.stringify(success[kind])).copy(atLimit);
  expect(decodeReply(destination, { status: 200, contentType: 'application/json', bytes: atLimit }, baseTurn))
    .toMatchObject({ kind: 'ok' });
});

test('fails closed on unexpected provider output shapes before offering content or tools', () => {
  const openai = decodeReply(d('openai'), peer(200, { ...openaiText, choices: [
    ...openaiText.choices, ...openaiText.choices,
  ] }), baseTurn);
  expect(openai).toMatchObject({ kind: 'failed', code: 'invalid_reply' });
  const tool = { type: 'tool_use', id: 'same-fixture-id', name: 'lookup', input: toolArgs };
  expect(decodeReply(d('anthropic'), peer(200, { ...anthropicText, stop_reason: 'tool_use', content: [tool, tool] }), toolTurn))
    .toMatchObject({ kind: 'failed', code: 'invalid_tool_call' });
  expect(decodeReply(d('gemini'), peer(200, { modelVersion: 'fixture-version', promptFeedback: { blockReason: 'SAFETY' } }), baseTurn))
    .toMatchObject({ kind: 'refused', code: 'provider_refused', matchStatus: 'version_label' });
  expect(decodeReply(d('openai'), peer(200, { ...openaiText, choices: [{ index: 0, finish_reason: 'content_filter',
    message: { role: 'assistant', content: rawVendorValue } }] }), baseTurn))
    .toMatchObject({ kind: 'refused', code: 'provider_refused' });
});

const statuses = [
  [400, 'failed', 'provider_error'], [401, 'refused', 'provider_refused'], [403, 'refused', 'provider_refused'],
  [429, 'transient', 'transient_http'], [502, 'transient', 'transient_http'], [503, 'transient', 'transient_http'],
  [302, 'failed', 'provider_error'],
] as const;
test.each(kinds)('classifies synthetic HTTP failures by status before body for %s', (kind) => {
  const destination = d(kind);
  for (const [http, outcome, code] of statuses) {
    for (const response of [peer(http, '', null), peer(http, rawVendorValue, 'text/plain'),
      peer(http, { error: { message: rawVendorValue } })]) {
      const decoded = decodeReply(destination, response, baseTurn);
      expect(decoded).toEqual({ kind: outcome, code, matchStatus: 'unavailable', usage: null });
      expect(nextTurnData(decoded)).toEqual([]);
    }
    expect(decodeReply(destination, peer(http, success[kind]), baseTurn)).toEqual({
      kind: outcome, code, matchStatus: status[kind], usage: { inputTokens: 19, outputTokens: 11 },
    });
  }
});

test('maps only an explicit JSON Schema rejection to unsupported_schema and never retries', () => {
  // Synthetic tuple for the narrow classifier. Provider capability still needs an authorized probe.
  const error = { code: 'unsupported_value', param: 'response_format', type: 'invalid_request_error',
    message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model." };
  for (const kind of ['openai', 'openai_compatible'] as const) {
    expect(decodeReply(d(kind), peer(400, { error }), structured))
      .toEqual({ kind: 'failed', code: 'unsupported_schema', matchStatus: 'unavailable', usage: null });
    for (const changed of [
      { ...error, code: 'invalid_json_schema' }, { ...error, param: 'other' }, { ...error, message: 'unsupported_schema' },
      { ...error, code: null, param: null }, { ...error, message: error.message + ' Another sentence.' },
      { ...error, message: error.message.replace('json_schema', 'json_object') },
    ]) expect(decodeReply(d(kind), peer(400, { error: changed }), structured)).toMatchObject({ code: 'provider_error' });
    expect(decodeReply(d(kind), peer(400, { error }), baseTurn)).toMatchObject({ code: 'provider_error' });
    expect(decodeReply(d(kind), peer(429, { error }), structured)).toMatchObject({ code: 'transient_http' });
  }
  expect(decodeReply(d('anthropic'), peer(400, { error }), structured)).toMatchObject({ code: 'provider_error' });
});

test.each(kinds)('leaves missing, partial, negative, fractional and overflowing billing unknown for %s', (kind) => {
  const name = kind === 'gemini' ? 'usageMetadata' : 'usage';
  const input = kind === 'anthropic' ? 'input_tokens' : kind === 'gemini' ? 'promptTokenCount' : 'prompt_tokens';
  const output = kind === 'anthropic' ? 'output_tokens' : kind === 'gemini' ? 'candidatesTokenCount' : 'completion_tokens';
  for (const usage of [undefined, {}, { [input]: 30 }, { [input]: -1, [output]: 1 }, { [input]: 0, [output]: -1 },
    { [input]: 1.5, [output]: 1 }, { [input]: 1, [output]: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(decodeReply(d(kind), peer(200, { ...success[kind], [name]: usage }), baseTurn))
      .toMatchObject({ kind: 'ok', usage: null });
  }
});

test('checks provider-specific optional counts and safe addition without double counting', () => {
  for (const usage of [
    { input_tokens: Number.MAX_SAFE_INTEGER, cache_creation_input_tokens: 1, output_tokens: 0 },
    { input_tokens: 1, cache_read_input_tokens: -1, output_tokens: 1 },
    { input_tokens: 1, cache_creation_input_tokens: null, output_tokens: 1 },
  ]) expect(decodeReply(d('anthropic'), peer(200, { ...anthropicText, usage }), baseTurn)).toMatchObject({ usage: null });
  for (const usageMetadata of [
    { promptTokenCount: 1, candidatesTokenCount: Number.MAX_SAFE_INTEGER, thoughtsTokenCount: 1 },
    { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: -1 },
  ]) expect(decodeReply(d('gemini'), peer(200, { ...geminiText, usageMetadata }), baseTurn)).toMatchObject({ usage: null });
  expect(decodeReply(d('gemini'), peer(200, { ...geminiText, usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 } }), baseTurn))
    .toMatchObject({ usage: { inputTokens: 0, outputTokens: 0 } });
});

test('keeps request identity, reply identity and absent replies distinct', () => {
  expect(matchReportedModel(d('openai', 'unrecognized'), 'unrecognized')).toBe('matched');
  expect(matchReportedModel(d('openai'), 'fixture-version')).toBe('version_label');
  expect(matchReportedModel(d('openai'), 'Fixture-Version')).toBe('unrecognized');
  for (const absent of [undefined, null, '', 123, {}]) expect(matchReportedModel(d('openai'), absent)).toBe('unavailable');
  expect(summarizeModel(0, [])).toBeNull();
  expect(summarizeModel(2, [])).toBe('unavailable');
  expect(summarizeModel(2, ['matched'])).toBe('matched');
  expect(summarizeModel(2, ['unavailable', 'unavailable'])).toBe('unavailable');
  expect(summarizeModel(2, ['matched', 'version_label'])).toBe('mixed');
  expect(summarizeModel(2, ['version_label', 'matched'])).toBe('mixed');
});
