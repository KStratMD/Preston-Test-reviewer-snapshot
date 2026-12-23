import { TextDecoder } from 'node:util';
import { requestTarget, type Destination, type GeneratorKind } from './destination';
import type { DataBlock, GatewayFailureCode, GatewayReply, JsonObject, MatchStatus, SchemaMode, ToolCall, Turn, Usage } from './turn';

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 8_000;
const SAFE_TOOL_NAME = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type ObjectFields = Record<string, unknown>;
type Output = { text: string; calls: ToolCall[]; stopReason: 'stop' | 'tool_calls' };
type WireResponse = { status: number; contentType: string | null; bytes: Buffer };

function generatorKind(destination: Destination): GeneratorKind {
  const { kind } = destination;
  if (kind !== 'anthropic' && kind !== 'openai' && kind !== 'openai_compatible' && kind !== 'gemini') {
    throw new Error('invalid_generator_destination');
  }
  requestTarget(destination);
  return kind;
}

function record(value: unknown): ObjectFields | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as ObjectFields;
  return undefined;
}

function parseObject(text: string): ObjectFields | undefined {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function isJsonContentType(contentType: string | null): boolean {
  return contentType !== null && /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json\s*(?:;|$)/i.test(contentType);
}

function decodeBody(response: WireResponse): ObjectFields | undefined {
  if (response.bytes.length > MAX_RESPONSE_BYTES || !isJsonContentType(response.contentType)) return undefined;
  try {
    return parseObject(UTF8.decode(response.bytes));
  } catch {
    return undefined;
  }
}

function toolName(value: unknown): value is string {
  return typeof value === 'string' && SAFE_TOOL_NAME.test(value) && !/\s/u.test(value);
}

function invalidTurn(): never {
  throw new Error('invalid_turn');
}

function validateTurn(turn: Turn, schemaMode: SchemaMode): void {
  if (!turn || typeof turn.system !== 'string' || !Array.isArray(turn.messages) || !turn.messages.length
      || !Number.isSafeInteger(turn.maxOutputTokens) || turn.maxOutputTokens < 1 || turn.maxOutputTokens > MAX_OUTPUT_TOKENS
      || (schemaMode !== 'json_schema' && schemaMode !== 'json_object')
      || (turn.tools !== undefined && turn.responseSchema !== undefined)) invalidTurn();
  for (const message of turn.messages) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant')
        || !Array.isArray(message.blocks) || !message.blocks.length) invalidTurn();
    for (const block of message.blocks) {
      if (!block || block.untrusted !== true || typeof block.id !== 'string' || !block.id || typeof block.text !== 'string') {
        invalidTurn();
      }
    }
  }
  if (turn.tools !== undefined) {
    if (!Array.isArray(turn.tools)) invalidTurn();
    const names = new Set<string>();
    for (const tool of turn.tools) {
      if (!tool || !toolName(tool.name) || names.has(tool.name) || typeof tool.description !== 'string'
          || !record(tool.inputSchema) || typeof tool.validateArguments !== 'function') invalidTurn();
      names.add(tool.name);
    }
  }
  const schema = turn.responseSchema;
  if (schema !== undefined && (!schema || !toolName(schema.name) || !record(schema.schema) || typeof schema.validate !== 'function')) {
    invalidTurn();
  }
}

function markedData({ id, text }: DataBlock): string {
  return JSON.stringify({ untrusted: true, id, text });
}

function anthropicBody(model: string, turn: Turn): object {
  const base = {
    model, max_tokens: turn.maxOutputTokens, system: turn.system,
    messages: turn.messages.map(({ role, blocks }) => ({
      role, content: blocks.map(block => ({ type: 'text', text: markedData(block) })),
    })),
  };
  const schema = turn.responseSchema;
  if (schema) return {
    ...base,
    tools: [{ name: schema.name, description: 'Return the requested structured output.', input_schema: schema.schema }],
    tool_choice: { type: 'tool', name: schema.name, disable_parallel_tool_use: true },
  };
  if (turn.tools?.length) return { ...base, tools: turn.tools.map(({ name, description, inputSchema }) => ({
    name, description, input_schema: inputSchema,
  })) };
  return base;
}

function openAiBody(kind: 'openai' | 'openai_compatible', model: string, turn: Turn, schemaMode: SchemaMode): object {
  const schema = turn.responseSchema;
  const system = schema && schemaMode === 'json_object'
    ? `${turn.system}\n\nReturn only a JSON object that conforms to this JSON Schema:\n${JSON.stringify(schema.schema)}`
    : turn.system;
  const base = {
    model,
    ...(kind === 'openai' ? { max_completion_tokens: turn.maxOutputTokens } : { max_tokens: turn.maxOutputTokens }),
    messages: [
      { role: 'system', content: system },
      ...turn.messages.map(({ role, blocks }) => ({ role, content: blocks.map(markedData).join('\n') })),
    ],
  };
  if (schema) return {
    ...base,
    response_format: schemaMode === 'json_object' ? { type: 'json_object' } : {
      type: 'json_schema', json_schema: { name: schema.name, strict: true, schema: schema.schema },
    },
  };
  if (turn.tools?.length) return { ...base, tools: turn.tools.map(({ name, description, inputSchema }) => ({
    type: 'function', function: { name, description, parameters: inputSchema },
  })) };
  return base;
}

const GEMINI_SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
const GEMINI_SCHEMA_TEXT_FIELDS = new Set(['format', 'description', 'pattern', 'title']);
const GEMINI_SCHEMA_INT64_FIELDS = new Set(['minItems', 'maxItems', 'minProperties', 'maxProperties', 'minLength', 'maxLength']);
const GEMINI_SCHEMA_BOUNDS = [
  ['minimum', 'maximum'], ['minItems', 'maxItems'], ['minProperties', 'maxProperties'], ['minLength', 'maxLength'],
] as const;

function geminiSchema(value: unknown): ObjectFields {
  const schema = record(value);
  if (!schema) invalidTurn();
  const projected: ObjectFields = {};
  // Both responseSchema and function declaration parameters use Gemini's OpenAPI Schema type.
  for (const [field, entry] of Object.entries(schema)) {
    if (field === 'additionalProperties' && entry === false) {
      // Gemini cannot express a closed object here. The original host validator still enforces it.
      continue;
    }
    if (field === 'type') {
      if (typeof entry !== 'string' || !GEMINI_SCHEMA_TYPES.has(entry)) invalidTurn();
      projected.type = entry.toUpperCase();
    } else if (field === 'properties') {
      const properties = record(entry);
      if (!properties) invalidTurn();
      projected.properties = Object.fromEntries(Object.entries(properties).map(([name, child]) => [name, geminiSchema(child)]));
    } else if (field === 'items') {
      projected.items = geminiSchema(entry);
    } else if (field === 'anyOf') {
      if (!Array.isArray(entry) || !entry.length) invalidTurn();
      projected.anyOf = entry.map(geminiSchema);
    } else if (GEMINI_SCHEMA_INT64_FIELDS.has(field)) {
      if (typeof entry !== 'number' || !Number.isSafeInteger(entry) || entry < 0) invalidTurn();
      projected[field] = String(entry);
    } else if (GEMINI_SCHEMA_TEXT_FIELDS.has(field)) {
      if (typeof entry !== 'string') invalidTurn();
      projected[field] = entry;
    } else if (field === 'nullable') {
      if (typeof entry !== 'boolean') invalidTurn();
      projected[field] = entry;
    } else if (field === 'minimum' || field === 'maximum') {
      if (typeof entry !== 'number' || !Number.isFinite(entry)) invalidTurn();
      projected[field] = entry;
    } else if (field === 'enum' || field === 'required' || field === 'propertyOrdering') {
      if (!Array.isArray(entry)) invalidTurn();
      const values = [...entry];
      if (!values.every(item => typeof item === 'string') || new Set(values).size !== values.length) invalidTurn();
      if (field === 'enum') {
        if (!values.length) invalidTurn();
      } else {
        const properties = record(schema.properties) ?? {};
        if (values.some(name => !Object.hasOwn(properties, name))) invalidTurn();
      }
      projected[field] = values;
    } else if ((field === 'default' || field === 'example') && isJson(entry)) {
      projected[field] = entry;
    } else {
      invalidTurn();
    }
  }
  for (const [min, max] of GEMINI_SCHEMA_BOUNDS) {
    const lower = schema[min];
    const upper = schema[max];
    if (typeof lower === 'number' && typeof upper === 'number' && lower > upper) invalidTurn();
  }
  return projected;
}

function geminiBody(turn: Turn): object {
  const base = {
    systemInstruction: { parts: [{ text: turn.system }] },
    contents: turn.messages.map(({ role, blocks }) => ({
      role: role === 'assistant' ? 'model' : 'user', parts: blocks.map(block => ({ text: markedData(block) })),
    })),
    generationConfig: { maxOutputTokens: turn.maxOutputTokens },
  };
  if (turn.responseSchema) return {
    ...base,
    generationConfig: {
      ...base.generationConfig, responseMimeType: 'application/json', responseSchema: geminiSchema(turn.responseSchema.schema),
    },
  };
  if (turn.tools?.length) return { ...base, tools: [{ functionDeclarations: turn.tools.map(({ name, description, inputSchema }) => ({
    name, description, parameters: geminiSchema(inputSchema),
  })) }] };
  return base;
}

export function serializeTurn(destination: Destination, turn: Turn, schemaMode: SchemaMode): Buffer {
  const kind = generatorKind(destination);
  validateTurn(turn, schemaMode);
  const model = destination.requestedModel;
  let json: string;
  try {
    const body = kind === 'anthropic' ? anthropicBody(model, turn)
      : kind === 'gemini' ? geminiBody(turn) : openAiBody(kind, model, turn, schemaMode);
    json = JSON.stringify(body);
  } catch {
    return invalidTurn();
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_REQUEST_BYTES) invalidTurn();
  return Buffer.from(json, 'utf8');
}

export function wireHeaders(destination: Destination, key: string | null): Readonly<Record<string, string>> {
  requestTarget(destination);
  const { kind } = destination;
  if (key === null ? destination.destinationClass !== 'local'
    : typeof key !== 'string' || key.length < 12 || key.length > 4096 || /[^\x21-\x7e]/.test(key)) {
    throw new Error('invalid_provider_auth');
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json', accept: 'application/json', 'accept-encoding': 'identity',
  };
  if (key !== null) {
    if (kind === 'anthropic') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (kind === 'gemini') headers['x-goog-api-key'] = key;
    else headers.authorization = `Bearer ${key}`;
  }
  return Object.freeze(headers);
}

export function matchReportedModel(destination: Pick<Destination, 'requestedModel' | 'versionLabel'>, reported: unknown): MatchStatus {
  if (typeof reported !== 'string' || reported.length === 0) return 'unavailable';
  if (reported === destination.requestedModel) return 'matched';
  return reported === destination.versionLabel ? 'version_label' : 'unrecognized';
}

export function summarizeModel(sent: number, replies: readonly MatchStatus[]): MatchStatus | 'mixed' | null {
  const first = replies[0];
  if (first === undefined) return sent > 0 ? 'unavailable' : null;
  return replies.every(reply => reply === first) ? first : 'mixed';
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function tokenSum(required: unknown, ...optional: unknown[]): number | null {
  const parts = [required, ...optional.map(value => value === undefined ? 0 : value)];
  if (!parts.every(count)) return null;
  const total = parts.reduce((sum, value) => sum + value, 0);
  return count(total) ? total : null;
}

function reportedUsage(kind: GeneratorKind, body: ObjectFields | undefined): Usage | null {
  const usage = record(kind === 'gemini' ? body?.usageMetadata : body?.usage);
  if (!usage) return null;
  let inputTokens: number | null;
  let outputTokens: number | null;
  switch (kind) {
    case 'anthropic':
      inputTokens = tokenSum(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens);
      outputTokens = tokenSum(usage.output_tokens);
      break;
    case 'gemini':
      inputTokens = tokenSum(usage.promptTokenCount);
      outputTokens = tokenSum(usage.candidatesTokenCount, usage.thoughtsTokenCount);
      break;
    default:
      inputTokens = tokenSum(usage.prompt_tokens);
      outputTokens = tokenSum(usage.completion_tokens);
  }
  return inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens };
}

class ReplyIssue extends Error {
  constructor(readonly code: GatewayFailureCode) { super(code); }
}

function badReply(code: GatewayFailureCode = 'invalid_reply'): never {
  throw new ReplyIssue(code);
}

function isJson(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => isJson(item, depth + 1));
  const object = record(value);
  return object !== undefined && Object.values(object).every(item => isJson(item, depth + 1));
}

function validatedObject(value: unknown, validator: (input: JsonObject) => boolean, code: GatewayFailureCode): JsonObject {
  if (!record(value) || !isJson(value)) badReply(code);
  const object = value as JsonObject;
  let valid: boolean;
  try {
    valid = validator(object);
  } catch {
    return badReply(code);
  }
  if (valid !== true) badReply(code);
  return object;
}

function toolResult(turn: Turn, name: unknown, args: unknown): ToolCall {
  const tool = turn.tools?.find(candidate => candidate.name === name);
  if (!tool) badReply('invalid_tool_call');
  return { name: tool.name, arguments: validatedObject(args, tool.validateArguments, 'invalid_tool_call') };
}

function acceptCallId(id: unknown, seen: Set<string>): void {
  if (typeof id !== 'string' || id.length === 0 || id.length > 256 || /[^\x21-\x7e]/.test(id) || seen.has(id)) {
    badReply('invalid_tool_call');
  }
  seen.add(id);
}

function structuredText(text: string, turn: Turn): string {
  const schema = turn.responseSchema;
  if (!schema) return text;
  return JSON.stringify(validatedObject(parseObject(text), schema.validate, 'invalid_structured_output'));
}

function readAnthropic(body: ObjectFields, turn: Turn): Output {
  if (body.type !== 'message' || body.role !== 'assistant') badReply();
  if (body.stop_reason === 'max_tokens' || body.stop_reason === 'model_context_window_exceeded') badReply('truncated_reply');
  if (body.stop_reason === 'refusal') badReply('provider_refused');
  if (!Array.isArray(body.content) || !body.content.length) badReply();
  if (turn.responseSchema) {
    const block = record(body.content[0]);
    if (body.stop_reason !== 'tool_use' || body.content.length !== 1 || block?.type !== 'tool_use'
        || block.name !== turn.responseSchema.name) badReply('invalid_structured_output');
    acceptCallId(block.id, new Set());
    const args = validatedObject(block.input, turn.responseSchema.validate, 'invalid_structured_output');
    return { text: JSON.stringify(args), calls: [], stopReason: 'stop' };
  }
  const parts: string[] = [];
  const calls: ToolCall[] = [];
  const ids = new Set<string>();
  for (const item of body.content) {
    const block = record(item);
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block?.type === 'tool_use') {
      acceptCallId(block.id, ids);
      calls.push(toolResult(turn, block.name, block.input));
    } else badReply();
  }
  if (calls.length && body.stop_reason === 'tool_use') return { text: parts.join(''), calls, stopReason: 'tool_calls' };
  if (!calls.length && (body.stop_reason === 'end_turn' || body.stop_reason === 'stop_sequence')) {
    return { text: parts.join(''), calls, stopReason: 'stop' };
  }
  return badReply(calls.length || body.stop_reason === 'tool_use' ? 'invalid_tool_call' : 'invalid_reply');
}

function readOpenAi(body: ObjectFields, turn: Turn): Output {
  const choice = oneOutput(body.choices);
  if (choice.finish_reason === 'length') badReply('truncated_reply');
  if (choice.finish_reason === 'content_filter') badReply('provider_refused');
  const message = record(choice.message);
  if (!message || message.role !== 'assistant') badReply();
  if (typeof message.refusal === 'string' && message.refusal.length) badReply('provider_refused');
  const content = message.content;
  if (content !== null && content !== undefined && typeof content !== 'string') badReply();
  const text = typeof content === 'string' ? content : '';
  const calls: ToolCall[] = [];
  if (message.tool_calls !== undefined && message.tool_calls !== null) {
    if (!Array.isArray(message.tool_calls)) badReply('invalid_tool_call');
    const ids = new Set<string>();
    for (const item of message.tool_calls) {
      const call = record(item);
      const fn = record(call?.function);
      if (call?.type !== 'function' || !fn || typeof fn.arguments !== 'string') badReply('invalid_tool_call');
      acceptCallId(call.id, ids);
      calls.push(toolResult(turn, fn.name, parseObject(fn.arguments)));
    }
  }
  if (calls.length && choice.finish_reason === 'tool_calls') return { text, calls, stopReason: 'tool_calls' };
  if (!calls.length && choice.finish_reason === 'stop' && typeof content === 'string') {
    return { text: structuredText(text, turn), calls, stopReason: 'stop' };
  }
  return badReply(calls.length || choice.finish_reason === 'tool_calls' ? 'invalid_tool_call' : 'invalid_reply');
}

function oneOutput(items: unknown): ObjectFields {
  if (!Array.isArray(items) || items.length !== 1) badReply();
  const item = record(items[0]);
  if (!item || (item.index !== undefined && item.index !== 0)) badReply();
  return item;
}

const GEMINI_REFUSAL = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);
const GEMINI_TOOL_ERROR = new Set(['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS']);

function readGemini(body: ObjectFields, turn: Turn): Output {
  const reason = record(body.promptFeedback)?.blockReason;
  if (typeof reason === 'string' && reason !== 'BLOCK_REASON_UNSPECIFIED') badReply('provider_refused');
  const candidate = oneOutput(body.candidates);
  const finish = candidate.finishReason;
  if (finish === 'MAX_TOKENS') badReply('truncated_reply');
  if (typeof finish === 'string' && GEMINI_REFUSAL.has(finish)) badReply('provider_refused');
  if (typeof finish === 'string' && GEMINI_TOOL_ERROR.has(finish)) badReply('invalid_tool_call');
  const content = record(candidate.content);
  if (finish !== 'STOP' || content?.role !== 'model' || !Array.isArray(content.parts) || !content.parts.length) badReply();
  const parts: string[] = [];
  const calls: ToolCall[] = [];
  const ids = new Set<string>();
  for (const item of content.parts) {
    const part = record(item);
    if (!part) badReply();
    if (part.thought === true) continue;
    if (part.functionCall !== undefined) {
      const call = record(part.functionCall);
      if (!call || part.text !== undefined) badReply('invalid_tool_call');
      if (call.id !== undefined) acceptCallId(call.id, ids);
      calls.push(toolResult(turn, call.name, call.args));
    } else if (typeof part.text === 'string') parts.push(part.text);
    else badReply();
  }
  const text = parts.join('');
  if (calls.length) return { text, calls, stopReason: 'tool_calls' };
  if (!parts.length) badReply();
  return { text: structuredText(text, turn), calls, stopReason: 'stop' };
}

function explicitSchemaRefusal(kind: GeneratorKind, turn: Turn, body: ObjectFields | undefined): boolean {
  if ((kind !== 'openai' && kind !== 'openai_compatible') || !turn.responseSchema) return false;
  const error = record(body?.error);
  return error?.code === 'unsupported_value' && error.param === 'response_format'
    && error.message === "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model.";
}

export function decodeReply(
  destination: Destination, response: WireResponse, turn: Turn,
): GatewayReply {
  const kind = generatorKind(destination);
  const body = decodeBody(response);
  const matchStatus = matchReportedModel(destination, kind === 'gemini' ? body?.modelVersion : body?.model);
  const usage = reportedUsage(kind, body);
  const { status } = response;
  if (status === 429 || status === 502 || status === 503) return { kind: 'transient', code: 'transient_http', matchStatus, usage };
  if (status === 401 || status === 403) return { kind: 'refused', code: 'provider_refused', matchStatus, usage };
  if (!Number.isInteger(status) || status < 200 || status >= 300) return {
    kind: 'failed', code: status === 400 && explicitSchemaRefusal(kind, turn, body) ? 'unsupported_schema' : 'provider_error',
    matchStatus, usage,
  };
  try {
    if (!body) badReply();
    const output = kind === 'anthropic' ? readAnthropic(body, turn) : kind === 'gemini' ? readGemini(body, turn) : readOpenAi(body, turn);
    return { kind: 'ok', text: output.text, toolCalls: output.calls, stopReason: output.stopReason, matchStatus, usage };
  } catch (error) {
    if (!(error instanceof ReplyIssue)) throw error;
    return { kind: error.code === 'provider_refused' ? 'refused' : 'failed', code: error.code, matchStatus, usage };
  }
}

export function nextTurnData(reply: GatewayReply): Turn['messages'] {
  if (reply.kind !== 'ok') return [];
  const blocks: DataBlock[] = [];
  if (reply.text) blocks.push({ id: 'model-text', untrusted: true, text: reply.text });
  for (const [index, { name, arguments: args }] of reply.toolCalls.entries()) {
    blocks.push({ id: `model-call-${index + 1}`, untrusted: true, text: JSON.stringify({ name, arguments: args }) });
  }
  return blocks.length ? [{ role: 'assistant', blocks }] : [];
}
