export type MatchStatus = 'matched' | 'version_label' | 'unrecognized' | 'unavailable';
export type Usage = { inputTokens: number; outputTokens: number };
export type SchemaMode = 'json_schema' | 'json_object';

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { readonly [key: string]: JsonValue };

export type DataBlock = Readonly<{ id: string; untrusted: true; text: string }>;
export type TurnMessage = Readonly<{ role: 'user' | 'assistant'; blocks: readonly DataBlock[] }>;
export type TurnTool = Readonly<{
  name: string;
  description: string;
  inputSchema: JsonObject;
  validateArguments: (value: JsonObject) => boolean;
}>;
export type ResponseSchema = Readonly<{
  name: string;
  schema: JsonObject;
  validate: (value: JsonObject) => boolean;
}>;

export type Turn = Readonly<{
  system: string;
  messages: readonly TurnMessage[];
  tools?: readonly TurnTool[];
  responseSchema?: ResponseSchema;
  maxOutputTokens: number;
}>;

export type ToolCall = Readonly<{ name: string; arguments: JsonObject }>;
export type GatewayFailureCode = 'unsupported_schema' | 'provider_refused' | 'transient_http' | 'provider_error'
  | 'invalid_reply' | 'truncated_reply' | 'invalid_tool_call' | 'invalid_structured_output'
  | 'receipt_refused' | 'binding_revoked' | 'transport_failed';
export type GatewayReply =
  | { kind: 'ok'; text: string; toolCalls: readonly ToolCall[]; stopReason: 'stop' | 'tool_calls'; matchStatus: MatchStatus; usage: Usage | null }
  | { kind: 'refused' | 'transient' | 'failed'; code: GatewayFailureCode; matchStatus: MatchStatus | null; usage: Usage | null };
