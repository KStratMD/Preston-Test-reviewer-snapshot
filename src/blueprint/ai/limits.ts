import { z } from 'zod';
import data from './a7-limits.json';

const count = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const schema = z.strictObject({
  launch: z.strictObject({ requests: count, bodyBytes: count, estimatedTokens: count }),
  request: z.strictObject({ maxOutputTokens: count, bodyBytes: count, responseBytes: count, wallTimeMs: count }),
  discovery: z.strictObject({ wallTimeMs: count, modelTurnMs: count, modelTurns: count, toolCalls: count, screeningCalls: count }),
  sources: z.strictObject({ count, bytesPerSource: count, totalBytes: count }),
});
const checked = schema.parse(data);

export const A7_LIMITS = Object.freeze({
  launch: Object.freeze(checked.launch),
  request: Object.freeze(checked.request),
  discovery: Object.freeze(checked.discovery),
  sources: Object.freeze(checked.sources),
});
