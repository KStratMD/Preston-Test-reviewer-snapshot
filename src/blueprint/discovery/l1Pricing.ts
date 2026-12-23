/**
 * Pure L1 tier-pricing parser and calculator for the synthetic wire contract blueprint-l1-pricing-profile v1: no I/O, no clock, no
 * network. Native provider adapter and profile mapping is NOT implemented here, and the reviewed registry is empty and private, so no
 * profile is ever reviewed.
 */
import { types } from 'node:util';
import { z } from 'zod';
import { CanonicalJsonError, contentDigest } from './canonical';
import { deepFreeze } from './limits';

export type L1RateUnit = 'usd_per_million_tokens' | 'usd_per_token';
export type L1PricingBoundary = 'at_or_above' | 'above';
export type L1PricingFailureCode =
  | 'pricing_profile_malformed' | 'pricing_profile_unsupported' | 'pricing_profile_too_large'
  | 'pricing_profile_scope_mismatch' | 'pricing_profile_expired' | 'pricing_profile_not_yet_effective'
  | 'pricing_rate_invalid' | 'pricing_rate_overflow' | 'pricing_tiers_incomplete'
  | 'pricing_context_exceeded' | 'pricing_profile_not_reviewed';

export const L1_PRICING_PROFILE_FORMAT = 'blueprint-l1-pricing-profile';
export const L1_PRICING_LIMITS = deepFreeze({
  maxTiers: 8,
  maxDepth: 6,
  maxEntries: 256,
  maxTextCodeUnits: 128,
  maxTotalTextCodeUnits: 16_384,
});

const EXCLUSIVE = 'input_read_write_mutually_exclusive';
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
/** Unsigned canonical decimal: integer part 0 or [1-9] with at most 20 digits, exactly 6 to 24 fraction digits. */
const RATE_TEXT = /^(0|[1-9][0-9]{0,19})\.([0-9]{6,24})$/;
const RATE_TEXT_MAX_LENGTH = 45;
const pow10 = (n: number): bigint => BigInt(`1${'0'.repeat(n)}`);

export type L1PricingFailure = { ok: false; code: L1PricingFailureCode; detail: string };
const fail = (code: L1PricingFailureCode, detail: string): L1PricingFailure => ({ ok: false, code, detail });

/** Exact conversion to micro-USD per million tokens, rounded up. Scale 6 for per-million text, 12 for per-token text. */
export function usdDecimalToMicroPerMillion(
  text: unknown, unit: L1RateUnit,
): { ok: true; micro: bigint } | { ok: false; code: 'pricing_rate_invalid' | 'pricing_rate_overflow' } {
  const invalid = { ok: false, code: 'pricing_rate_invalid' } as const;
  if (typeof text !== 'string' || text.length > RATE_TEXT_MAX_LENGTH) return invalid;
  if (unit !== 'usd_per_million_tokens' && unit !== 'usd_per_token') return invalid;
  const match = RATE_TEXT.exec(text);
  if (match === null) return invalid;
  const fraction = match[2];
  const numerator = BigInt(`${match[1]}${fraction}`) * pow10(unit === 'usd_per_token' ? 12 : 6);
  const denominator = pow10(fraction.length);
  const micro = (numerator + denominator - BigInt(1)) / denominator;
  return micro > MAX_SAFE ? { ok: false, code: 'pricing_rate_overflow' } : { ok: true, micro };
}

export interface NormalizedTier {
  readonly id: string;
  readonly startsAtInputTokens: number;
  readonly inputMicroPerMillion: number;
  readonly outputMicroPerMillion: number;
  readonly cacheReadMicroPerMillion: number | null;
  readonly cacheWriteMicroPerMillion: number | null;
}
export interface NormalizedPricing {
  readonly format: 'blueprint-l1-normalized-pricing';
  readonly schemaVersion: 1;
  readonly currency: 'USD';
  readonly unit: 'micro_usd_per_million_tokens';
  readonly modelId: string;
  readonly endpoint: '/v1/chat/completions';
  readonly zeroDataRetention: true;
  readonly scopeId: string;
  readonly effectiveAtMs: number;
  readonly expiresAtMs: number;
  readonly contextMaxTokens: number;
  readonly threshold: { readonly measure: 'prompt_tokens_including_cached'; readonly boundary: L1PricingBoundary; readonly repricing: 'all_tokens' };
  readonly tiers: readonly NormalizedTier[];
}
export interface L1PricingParseContext { modelId: string; endpoint: '/v1/chat/completions'; nowMs: number; freshnessWindowMs: number }
export type L1PricingParse =
  | { ok: true; pricing: NormalizedPricing; profileSha256: string; normalizedSha256: string }
  | L1PricingFailure;

// ---------------------------------------------------------------------------
// One bounded DFS: guards run on descriptors before any field is read; accessors and proxies are never invoked.

type Copy = { ok: true; value: unknown } | L1PricingFailure;

const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

function boundedCopy(root: unknown): Copy {
  const { maxDepth, maxEntries, maxTextCodeUnits, maxTotalTextCodeUnits } = L1_PRICING_LIMITS;
  let entries = 0;
  let textCodeUnits = 0;
  const checkText = (text: string): L1PricingFailure | null => {
    textCodeUnits += text.length;
    if (text.length > maxTextCodeUnits || textCodeUnits > maxTotalTextCodeUnits) {
      return fail('pricing_profile_too_large', 'text');
    }
    return LONE_SURROGATE.test(text) ? fail('pricing_profile_malformed', 'unicode') : null;
  };
  const ancestors = new Set<object>();
  const visit = (value: unknown, depth: number): Copy => {
    if (typeof value === 'string') return checkText(value) ?? { ok: true, value };
    if (value === null || typeof value === 'boolean') return { ok: true, value };
    if (typeof value === 'number') {
      return Number.isFinite(value) && !Object.is(value, -0) ? { ok: true, value } : fail('pricing_profile_malformed', 'noncanonical_number');
    }
    if (typeof value !== 'object') return fail('pricing_profile_malformed', `unsupported_${typeof value}`);
    if (types.isProxy(value)) return fail('pricing_profile_malformed', 'proxy');
    if (depth > maxDepth) return fail('pricing_profile_too_large', 'depth');
    if (ancestors.has(value)) return fail('pricing_profile_malformed', 'cycle');
    const isArray = Array.isArray(value);
    if (Object.getPrototypeOf(value) !== (isArray ? Array.prototype : Object.prototype)) return fail('pricing_profile_malformed', 'not_plain');
    const availableEntries = maxEntries - entries;
    if (isArray && value.length > availableEntries) return fail('pricing_profile_too_large', 'entries');
    const keys = Reflect.ownKeys(value);
    const count = isArray ? value.length : keys.length;
    if (count > availableEntries || keys.length > availableEntries + Number(isArray)) {
      return fail('pricing_profile_too_large', 'entries');
    }
    if (keys.some(key => typeof key === 'symbol')) return fail('pricing_profile_malformed', 'symbol_key');
    entries += count;
    if (isArray && keys.length !== count + 1) return fail('pricing_profile_malformed', 'sparse_or_extra_array_key');
    if (!isArray && keys.some(key => key === '__proto__' || key === 'constructor')) return fail('pricing_profile_malformed', 'reserved_key');
    const names = isArray ? Array.from({ length: count }, (_unused, index) => String(index)) : keys.map(String);
    const list: unknown[] = [];
    const record: Record<string, unknown> = {};
    ancestors.add(value);
    for (const name of names) {
      const invalidName = checkText(name);
      if (invalidName !== null) return invalidName;
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor === undefined || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) return fail('pricing_profile_malformed', 'accessor_or_hidden');
      const child = visit(descriptor.value, depth + 1);
      if (child.ok === false) return child;
      if (isArray) list.push(child.value);
      else record[name] = child.value;
    }
    ancestors.delete(value);
    return { ok: true, value: isArray ? list : record };
  };
  return visit(root, 1);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const FEE_KEY = /fee|surcharge|minimum|fixed/i;
const TIER_END_KEYS: ReadonlySet<string> = new Set(['endsAtInputTokens', 'endInputTokens', 'upToInputTokens', 'maxInputTokens']);

function hasKey(value: unknown, test: (key: string) => boolean): boolean {
  if (Array.isArray(value)) return (value as unknown[]).some(item => hasKey(item, test));
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, child]) => test(key) || hasKey(child, test));
}
const hasTierEndKey = (root: unknown): boolean =>
  isRecord(root) && Array.isArray(root.tiers) && (root.tiers as unknown[]).some(tier => isRecord(tier) && Object.keys(tier).some(key => TIER_END_KEYS.has(key)));

// ---------------------------------------------------------------------------
// Strict known synthetic wire schema. Fields with their own refusal code are read as bounded strings and judged after parsing.

const Id = z.string().regex(/^[a-z0-9-]{1,32}$/);
const Bounded = z.string().max(128);
const SafeInt = z.number().int().refine(Number.isSafeInteger);
const NonNegativeSafeInt = SafeInt.refine(value => value >= 0);
const ContextSchema = z.strictObject({
  modelId: Bounded.min(1),
  endpoint: z.literal('/v1/chat/completions'),
  nowMs: NonNegativeSafeInt,
  freshnessWindowMs: NonNegativeSafeInt,
});
const ReservationBoundsSchema = z.strictObject({
  maxInputTokens: NonNegativeSafeInt,
  maxOutputTokens: NonNegativeSafeInt,
});
const TierSchema = z.strictObject({
  id: Id,
  startsAtInputTokens: NonNegativeSafeInt,
  input: z.unknown(),
  output: z.unknown(),
  cacheRead: z.unknown(),
  cacheWrite: z.unknown(),
});
const ProfileSchema = z.strictObject({
  format: z.literal(L1_PRICING_PROFILE_FORMAT),
  schemaVersion: z.literal(1),
  evidence: z.strictObject({ kind: Bounded }),
  currency: z.literal('USD'),
  unit: z.enum(['usd_per_million_tokens', 'usd_per_token']),
  modelId: Bounded,
  route: z.strictObject({ endpoint: Bounded, zeroDataRetention: z.boolean() }),
  scope: z.strictObject({ id: Id, effectiveAtMs: z.number(), expiresAtMs: z.number() }),
  contextMaxTokens: SafeInt.refine(value => value > 0),
  completeness: Bounded,
  fallback: Bounded,
  overage: Bounded,
  charge: z.strictObject({ input: z.literal('per_token'), output: z.literal('per_token') }),
  threshold: z.strictObject({ measure: z.literal('prompt_tokens_including_cached'), boundary: z.enum(['at_or_above', 'above']), repricing: Bounded }),
  cache: z.strictObject({ read: Bounded, write: Bounded, exclusive: Bounded }),
  tiers: z.array(TierSchema),
});
type Profile = z.infer<typeof ProfileSchema>;

const CACHE_MODES: readonly string[] = ['alternative_to_input', 'none'];

/** Semantic literals and the tier ladder, in contract order. */
function semanticFailure(p: Profile): L1PricingFailure | null {
  if (p.evidence.kind !== 'synthetic_test_contract') return fail('pricing_profile_unsupported', 'evidence_kind');
  if (p.fallback !== 'none') return fail('pricing_profile_unsupported', 'fallback');
  if (p.overage !== 'refuse') return fail('pricing_profile_unsupported', 'overage');
  if (p.threshold.repricing === 'marginal') return fail('pricing_profile_unsupported', 'marginal_repricing');
  if (p.cache.read === 'additive' || p.cache.write === 'additive') return fail('pricing_profile_unsupported', 'additive_cache');
  if (p.cache.exclusive !== EXCLUSIVE) return fail('pricing_profile_unsupported', 'cache_exclusivity');
  if (p.threshold.repricing !== 'all_tokens') return fail('pricing_profile_malformed', 'repricing');
  if (!CACHE_MODES.includes(p.cache.read) || !CACHE_MODES.includes(p.cache.write)) return fail('pricing_profile_malformed', 'cache_mode');
  if (p.completeness !== 'complete_mutually_exclusive') return fail('pricing_tiers_incomplete', 'completeness');
  const starts = p.tiers.map(tier => tier.startsAtInputTokens);
  if (starts.length === 0 || starts[0] !== 0 || starts.some((start, i) => i > 0 && start <= starts[i - 1]) || starts[starts.length - 1] >= p.contextMaxTokens) {
    return fail('pricing_tiers_incomplete', 'tier_starts');
  }
  if (new Set(p.tiers.map(tier => tier.id)).size !== p.tiers.length) return fail('pricing_profile_malformed', 'duplicate_tier_id');
  for (const tier of p.tiers) {
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
      if (!Object.hasOwn(tier, key)) return fail('pricing_profile_malformed', `tier_${key}`);
    }
    if ((p.cache.read === 'none') !== (tier.cacheRead === null)) return fail('pricing_profile_malformed', 'cache_read_mode');
    if ((p.cache.write === 'none') !== (tier.cacheWrite === null)) return fail('pricing_profile_malformed', 'cache_write_mode');
  }
  return null;
}

const isTimeMs = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
type Rate<V> = { ok: true; value: V } | L1PricingFailure;

// Only immutable results from this parser are valid calculator inputs.
const parsedPricing = new WeakSet<NormalizedPricing>();

export function parseL1PricingProfile(value: unknown, context: L1PricingParseContext): L1PricingParse {
  const copiedContext = boundedCopy(context);
  if (!copiedContext.ok) return fail('pricing_profile_malformed', 'context');
  const parsedContext = ContextSchema.safeParse(copiedContext.value);
  if (!parsedContext.success) return fail('pricing_profile_malformed', 'context');
  const { nowMs, freshnessWindowMs, modelId, endpoint } = parsedContext.data;
  if (nowMs > Number.MAX_SAFE_INTEGER - freshnessWindowMs) return fail('pricing_profile_malformed', 'context_time');

  const copied = boundedCopy(value);
  if (copied.ok === false) return copied;
  const plain = copied.value;
  if (isRecord(plain) && Array.isArray(plain.tiers) && plain.tiers.length > L1_PRICING_LIMITS.maxTiers) {
    return fail('pricing_profile_too_large', 'tiers');
  }
  if (hasKey(plain, key => FEE_KEY.test(key))) return fail('pricing_profile_unsupported', 'fee_key');
  if (hasTierEndKey(plain)) return fail('pricing_tiers_incomplete', 'tier_end_field');
  const parsed = ProfileSchema.safeParse(plain);
  if (!parsed.success) return fail('pricing_profile_malformed', (parsed.error.issues[0]?.path ?? []).map(String).join('.').slice(0, 128));
  const p = parsed.data;
  const semantic = semanticFailure(p);
  if (semantic !== null) return semantic;

  if (p.modelId !== modelId || p.route.endpoint !== endpoint || p.route.zeroDataRetention !== true) return fail('pricing_profile_scope_mismatch', 'route');

  const required = (text: unknown): Rate<number> => {
    const converted = usdDecimalToMicroPerMillion(text, p.unit);
    return converted.ok === true ? { ok: true, value: Number(converted.micro) } : fail(converted.code, 'rate');
  };
  const optional = (text: unknown): Rate<number | null> => (text === null ? { ok: true, value: null } : required(text));
  const tiers: NormalizedTier[] = [];
  for (const tier of p.tiers) {
    const input = required(tier.input);
    if (input.ok === false) return input;
    const output = required(tier.output);
    if (output.ok === false) return output;
    const cacheRead = optional(tier.cacheRead);
    if (cacheRead.ok === false) return cacheRead;
    const cacheWrite = optional(tier.cacheWrite);
    if (cacheWrite.ok === false) return cacheWrite;
    tiers.push({
      id: tier.id,
      startsAtInputTokens: tier.startsAtInputTokens,
      inputMicroPerMillion: input.value,
      outputMicroPerMillion: output.value,
      cacheReadMicroPerMillion: cacheRead.value,
      cacheWriteMicroPerMillion: cacheWrite.value,
    });
  }

  const { effectiveAtMs, expiresAtMs } = p.scope;
  if (!isTimeMs(effectiveAtMs) || !isTimeMs(expiresAtMs) || expiresAtMs <= effectiveAtMs) return fail('pricing_profile_malformed', 'scope_window');
  if (effectiveAtMs > nowMs) return fail('pricing_profile_not_yet_effective', 'scope_window');
  if (expiresAtMs <= nowMs + freshnessWindowMs) return fail('pricing_profile_expired', 'scope_window');

  const built: NormalizedPricing = {
    format: 'blueprint-l1-normalized-pricing',
    schemaVersion: 1,
    currency: 'USD',
    unit: 'micro_usd_per_million_tokens',
    modelId: p.modelId,
    endpoint,
    zeroDataRetention: true,
    scopeId: p.scope.id,
    effectiveAtMs,
    expiresAtMs,
    contextMaxTokens: p.contextMaxTokens,
    threshold: { measure: 'prompt_tokens_including_cached', boundary: p.threshold.boundary, repricing: 'all_tokens' },
    tiers,
  };
  try {
    const pricing: NormalizedPricing = deepFreeze(built);
    const profileSha256 = contentDigest(plain);
    const normalizedSha256 = contentDigest(pricing);
    parsedPricing.add(pricing);
    return { ok: true, pricing, profileSha256, normalizedSha256 };
  } catch (error) {
    if (error instanceof CanonicalJsonError) return fail('pricing_profile_malformed', 'not_canonical');
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Calculator

/** The smallest input-token count a tier prices: `above` shifts every tier after the first up by one. */
function minInputOf(pricing: NormalizedPricing, index: number): number {
  const start = pricing.tiers[index].startsAtInputTokens;
  return pricing.threshold.boundary === 'above' && index > 0 ? start + 1 : start;
}

export function tierAtInputTokens(
  pricing: NormalizedPricing, inputTokens: number,
): { ok: true; tier: NormalizedTier } | { ok: false; code: 'pricing_context_exceeded' | 'pricing_profile_malformed' } {
  if (!parsedPricing.has(pricing) || !Number.isSafeInteger(inputTokens) || inputTokens < 0 || Object.is(inputTokens, -0)) {
    return { ok: false, code: 'pricing_profile_malformed' };
  }
  if (inputTokens > pricing.contextMaxTokens) return { ok: false, code: 'pricing_context_exceeded' };
  for (let index = pricing.tiers.length - 1; index >= 0; index -= 1) {
    if (minInputOf(pricing, index) <= inputTokens) return { ok: true, tier: pricing.tiers[index] };
  }
  return { ok: false, code: 'pricing_profile_malformed' };
}

export interface L1TierReservation {
  readonly inputMicroUsdPerMillionTokens: number;
  readonly outputMicroUsdPerMillionTokens: number;
  readonly reachableTierIds: readonly string[];
  readonly inputFromTierId: string;
  readonly outputFromTierId: string;
}

export function reserveFromNormalizedPricing(
  pricing: NormalizedPricing, bounds: { maxInputTokens: number; maxOutputTokens: number },
): { ok: true; reservation: L1TierReservation } | L1PricingFailure {
  if (!parsedPricing.has(pricing)) return fail('pricing_profile_malformed', 'unparsed_pricing');
  const copiedBounds = boundedCopy(bounds);
  if (!copiedBounds.ok) return fail('pricing_profile_malformed', 'bounds');
  const parsedBounds = ReservationBoundsSchema.safeParse(copiedBounds.value);
  if (!parsedBounds.success) return fail('pricing_profile_malformed', 'bounds');
  const { maxInputTokens, maxOutputTokens } = parsedBounds.data;
  if (maxInputTokens > pricing.contextMaxTokens - maxOutputTokens) return fail('pricing_context_exceeded', 'input_plus_output');
  const reachable = pricing.tiers.filter((_tier, index) => minInputOf(pricing, index) <= maxInputTokens);
  if (reachable.length === 0) return fail('pricing_profile_malformed', 'no_reachable_tier');
  // A cache alternative replaces the input rate for the tokens it covers, so the input reservation is the larger of the three, never their sum.
  const inputOf = (tier: NormalizedTier) => Math.max(tier.inputMicroPerMillion, tier.cacheReadMicroPerMillion ?? 0, tier.cacheWriteMicroPerMillion ?? 0);
  let inputTier = reachable[0];
  let outputTier = reachable[0];
  for (const tier of reachable) {
    if (inputOf(tier) > inputOf(inputTier)) inputTier = tier;
    if (tier.outputMicroPerMillion > outputTier.outputMicroPerMillion) outputTier = tier;
  }
  return {
    ok: true,
    reservation: {
      inputMicroUsdPerMillionTokens: inputOf(inputTier),
      outputMicroUsdPerMillionTokens: outputTier.outputMicroPerMillion,
      reachableTierIds: reachable.map(tier => tier.id),
      inputFromTierId: inputTier.id,
      outputFromTierId: outputTier.id,
    },
  };
}

// ---------------------------------------------------------------------------
// Reviewed registry: private, empty, frozen; no setter, export or flag can add to it.

const REVIEWED_PROFILE_SHA256S: readonly string[] = Object.freeze([]);

export function reviewedPricingProfileCount(): 0 {
  return 0;
}

export function isReviewedPricingProfile(profileSha256: string): boolean {
  return typeof profileSha256 === 'string' && REVIEWED_PROFILE_SHA256S.includes(profileSha256);
}
