import { contentDigest } from '../../../../src/blueprint/discovery/canonical';
import {
  isReviewedPricingProfile,
  parseL1PricingProfile,
  reserveFromNormalizedPricing,
  reviewedPricingProfileCount,
  tierAtInputTokens,
  usdDecimalToMicroPerMillion,
  type L1PricingParseContext,
  type NormalizedPricing,
} from '../../../../src/blueprint/discovery/l1Pricing';

const context: L1PricingParseContext = {
  modelId: 'synthetic-model',
  endpoint: '/v1/chat/completions',
  nowMs: 100,
  freshnessWindowMs: 20,
};

function profile() {
  return {
    format: 'blueprint-l1-pricing-profile',
    schemaVersion: 1,
    evidence: { kind: 'synthetic_test_contract' },
    currency: 'USD',
    unit: 'usd_per_million_tokens',
    modelId: context.modelId,
    route: { endpoint: context.endpoint, zeroDataRetention: true },
    scope: { id: 'fixture', effectiveAtMs: 100, expiresAtMs: 121 },
    contextMaxTokens: 1000,
    completeness: 'complete_mutually_exclusive',
    fallback: 'none',
    overage: 'refuse',
    charge: { input: 'per_token', output: 'per_token' },
    threshold: { measure: 'prompt_tokens_including_cached', boundary: 'at_or_above', repricing: 'all_tokens' },
    cache: { read: 'alternative_to_input', write: 'alternative_to_input', exclusive: 'input_read_write_mutually_exclusive' },
    tiers: [
      { id: 'base', startsAtInputTokens: 0, input: '0.100000', output: '0.600000', cacheRead: '0.200000', cacheWrite: '0.300000' },
      { id: 'high', startsAtInputTokens: 10, input: '0.500000', output: '0.400000', cacheRead: '0.100000', cacheWrite: '0.200000' },
    ],
  };
}

function normalized(input: unknown = profile()): NormalizedPricing {
  const result = parseL1PricingProfile(input, context);
  if (!result.ok) throw new Error(result.code);
  return result.pricing;
}

describe('D5 synthetic offline pricing', () => {
  it('rounds rates up exactly and refuses overflow or noncanonical syntax', () => {
    expect(usdDecimalToMicroPerMillion('0.000000000000000000000001', 'usd_per_million_tokens')).toEqual({ ok: true, micro: 1n });
    expect(usdDecimalToMicroPerMillion('0.0000001', 'usd_per_token')).toEqual({ ok: true, micro: 100000n });
    expect(usdDecimalToMicroPerMillion('9007199254.740991', 'usd_per_million_tokens')).toEqual({ ok: true, micro: BigInt(Number.MAX_SAFE_INTEGER) });
    expect(usdDecimalToMicroPerMillion('9007199254.7409911', 'usd_per_million_tokens')).toMatchObject({ ok: false, code: 'pricing_rate_overflow' });
    expect(usdDecimalToMicroPerMillion('1e-6', 'usd_per_million_tokens')).toMatchObject({ ok: false, code: 'pricing_rate_invalid' });
  });

  it('binds canonical digests, freezes the result, and grants no review status', () => {
    const input = profile();
    const result = parseL1PricingProfile(input, context);
    if (!result.ok) throw new Error(result.code);
    expect(result.profileSha256).toBe(contentDigest(input));
    expect(result.normalizedSha256).toBe(contentDigest(result.pricing));
    expect(parseL1PricingProfile(Object.fromEntries(Object.entries(input).reverse()), context)).toEqual(result);
    input.tiers[0].input = '1.000000';
    expect(result.pricing.tiers[0].inputMicroPerMillion).toBe(100000);
    expect(Object.isFrozen(result.pricing.tiers[0])).toBe(true);
    expect(reviewedPricingProfileCount()).toBe(0);
    expect(isReviewedPricingProfile(result.profileSha256)).toBe(false);
  });

  it('refuses provider evidence, fees and incomplete tiers', () => {
    const input = profile();
    expect(parseL1PricingProfile({ ...input, evidence: { kind: 'provider' } }, context)).toMatchObject({ ok: false, code: 'pricing_profile_unsupported' });
    expect(parseL1PricingProfile({ ...input, fixedFee: '0.000000' }, context)).toMatchObject({ ok: false, code: 'pricing_profile_unsupported' });
    expect(parseL1PricingProfile({ ...input, tiers: input.tiers.slice(1) }, context)).toMatchObject({ ok: false, code: 'pricing_tiers_incomplete' });
  });

  it('uses the explicitly supplied effective time and exclusive freshness boundary', () => {
    expect(parseL1PricingProfile(profile(), context)).toMatchObject({ ok: true });
    expect(parseL1PricingProfile(profile(), { ...context, nowMs: 99 })).toMatchObject({ ok: false, code: 'pricing_profile_not_yet_effective' });
    expect(parseL1PricingProfile(profile(), { ...context, nowMs: 101 })).toMatchObject({ ok: false, code: 'pricing_profile_expired' });
    expect(parseL1PricingProfile(profile(), { ...context, nowMs: Number.MAX_SAFE_INTEGER })).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
  });

  it.each([
    ['at_or_above', 9, 'base'], ['at_or_above', 10, 'high'], ['above', 10, 'base'], ['above', 11, 'high'],
  ])('uses the %s tier rule at %d tokens', (boundary, tokens, id) => {
    const input = profile();
    input.threshold.boundary = boundary;
    expect(tierAtInputTokens(normalized(input), tokens)).toMatchObject({ ok: true, tier: { id } });
  });

  it('chooses independent rate maxima and treats caches as alternatives', () => {
    const pricing = normalized();
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: 9, maxOutputTokens: 1 })).toMatchObject({
      ok: true, reservation: { inputMicroUsdPerMillionTokens: 300000, outputMicroUsdPerMillionTokens: 600000 },
    });
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: 10, maxOutputTokens: 990 })).toEqual({
      ok: true, reservation: {
        inputMicroUsdPerMillionTokens: 500000, outputMicroUsdPerMillionTokens: 600000,
        inputFromTierId: 'high', outputFromTierId: 'base', reachableTierIds: ['base', 'high'],
      },
    });
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: 10, maxOutputTokens: 991 })).toMatchObject({ ok: false, code: 'pricing_context_exceeded' });
  });

  it('refuses a combined token count beyond the safe context boundary', () => {
    const input = { ...profile(), contextMaxTokens: Number.MAX_SAFE_INTEGER };
    const pricing = normalized(input);
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: Number.MAX_SAFE_INTEGER - 1, maxOutputTokens: 1 }).ok).toBe(true);
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: Number.MAX_SAFE_INTEGER, maxOutputTokens: 1 })).toMatchObject({ ok: false, code: 'pricing_context_exceeded' });
  });

  it('refuses attempts to supply normalized pricing outside the parser', () => {
    const pricing = normalized();
    const get = jest.fn(() => { throw new Error('property read'); });
    const bounds = { maxInputTokens: 1, maxOutputTokens: 1 };
    for (const candidate of [
      { ...pricing }, { ...pricing, contextMaxTokens: Number.NaN }, new Proxy(pricing, { get }),
    ]) {
      expect(tierAtInputTokens(candidate, 1)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
      expect(reserveFromNormalizedPricing(candidate, bounds)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses invalid context and bounds without invoking caller accessors', () => {
    const getter = jest.fn(() => { throw new Error('accessor read'); });
    const malformedContext = Object.defineProperty({ ...context }, 'nowMs', { enumerable: true, get: getter });
    const malformedBounds = Object.defineProperty({ maxOutputTokens: 0 }, 'maxInputTokens', { enumerable: true, get: getter }) as {
      maxInputTokens: number; maxOutputTokens: number;
    };
    const input = profile();
    expect(parseL1PricingProfile(input, malformedContext)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    expect(parseL1PricingProfile({ ...input, modelId: '' }, { ...context, modelId: '' })).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    const wrongRoute = {
      ...context, endpoint: '/v1/other' as L1PricingParseContext['endpoint'],
    };
    expect(parseL1PricingProfile({ ...input, route: { ...input.route, endpoint: wrongRoute.endpoint } }, wrongRoute)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    expect(reserveFromNormalizedPricing(normalized(), malformedBounds)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    expect(getter).not.toHaveBeenCalled();
  });

  it('bounds long text, keys, aggregate text and arrays before schema validation', () => {
    const tooLarge = { ok: false, code: 'pricing_profile_too_large' };
    const extra = Array.from({ length: 180 }, (_value, id) => [`extra${id}`, 'x'.repeat(128)]);
    expect(parseL1PricingProfile({ ...profile(), modelId: 'x'.repeat(129) }, context)).toMatchObject(tooLarge);
    expect(parseL1PricingProfile({ ...profile(), ['x'.repeat(129)]: true }, context)).toMatchObject(tooLarge);
    expect(parseL1PricingProfile({ ...profile(), additional: Object.fromEntries(extra) }, context)).toMatchObject(tooLarge);
    expect(parseL1PricingProfile({ ...profile(), tiers: new Array<undefined>(257) }, context)).toMatchObject(tooLarge);
  });

  it('refuses noncanonical numeric and Unicode input', () => {
    expect(parseL1PricingProfile(profile(), { ...context, nowMs: -0 })).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    expect(parseL1PricingProfile({ ...profile(), modelId: '\uD800' }, { ...context, modelId: '\uD800' })).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
  });

  it.each([
    { ...profile(), modelId: 'other-model' },
    { ...profile(), route: { ...profile().route, endpoint: '/v1/other' } },
    { ...profile(), route: { ...profile().route, zeroDataRetention: false } },
  ])('refuses valid context with a mismatched profile scope', input => {
    expect(parseL1PricingProfile(input, context)).toMatchObject({ ok: false, code: 'pricing_profile_scope_mismatch' });
  });

  it('reserves the higher tier only above the boundary, including with caches disabled', () => {
    const input = profile();
    const noCache = {
      ...input,
      threshold: { ...input.threshold, boundary: 'above' },
      cache: { ...input.cache, read: 'none', write: 'none' },
      tiers: input.tiers.map(tier => ({ ...tier, cacheRead: null, cacheWrite: null })),
    };
    const pricing = normalized(noCache);
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: 10, maxOutputTokens: 0 })).toMatchObject({
      ok: true, reservation: { inputMicroUsdPerMillionTokens: 100000, reachableTierIds: ['base'] },
    });
    expect(reserveFromNormalizedPricing(pricing, { maxInputTokens: 11, maxOutputTokens: 0 })).toMatchObject({
      ok: true, reservation: { inputMicroUsdPerMillionTokens: 500000, reachableTierIds: ['base', 'high'] },
    });
    expect(parseL1PricingProfile({ ...noCache, tiers: input.tiers }, context)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
  });

  it('refuses profile tiers and nesting above their independent caps', () => {
    const input = profile();
    const tier = input.tiers[0];
    const tiers = Array.from({ length: 9 }, (_unused, i) => ({ ...tier, id: `tier-${i}`, startsAtInputTokens: i }));
    const deep = { a: { b: { c: { d: { e: { f: {} } } } } } };
    expect(parseL1PricingProfile({ ...input, tiers }, context)).toMatchObject({ ok: false, code: 'pricing_profile_too_large', detail: 'tiers' });
    expect(parseL1PricingProfile({ ...input, deep }, context)).toMatchObject({ ok: false, code: 'pricing_profile_too_large', detail: 'depth' });
  });

  it('refuses a profile proxy, accessor, cycle or own prototype key', () => {
    const accessor = jest.fn(() => { throw new Error('unexpected access'); });
    const cycle: { nested?: object } = {};
    cycle.nested = cycle;
    for (const input of [
      new Proxy(profile(), { get: accessor, ownKeys: accessor }),
      Object.defineProperty(profile(), 'modelId', { enumerable: true, get: accessor }),
      { ...profile(), cycle },
      { ...profile(), ['__proto__']: {} },
    ]) {
      expect(parseL1PricingProfile(input, context)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    }
    expect(accessor).not.toHaveBeenCalled();
  });

  it('refuses invalid lookup counts and requests above the context', () => {
    const pricing = normalized();
    for (const count of [-1, 1.5, -0, Number.POSITIVE_INFINITY]) {
      expect(tierAtInputTokens(pricing, count)).toMatchObject({ ok: false, code: 'pricing_profile_malformed' });
    }
    expect(tierAtInputTokens(pricing, pricing.contextMaxTokens)).toMatchObject({ ok: true });
    expect(tierAtInputTokens(pricing, pricing.contextMaxTokens + 1)).toMatchObject({ ok: false, code: 'pricing_context_exceeded' });
  });

  it('refuses marginal repricing, additive cache and conflicting ladder edges', () => {
    const input = profile();
    const [base, high] = input.tiers;
    for (const candidate of [
      { ...input, threshold: { ...input.threshold, repricing: 'marginal' } },
      { ...input, cache: { ...input.cache, read: 'additive' } },
    ]) {
      expect(parseL1PricingProfile(candidate, context)).toMatchObject({ ok: false, code: 'pricing_profile_unsupported' });
    }
    for (const candidate of [{ ...high, endsAtInputTokens: 20 }, { ...high, startsAtInputTokens: input.contextMaxTokens }]) {
      expect(parseL1PricingProfile({ ...input, tiers: [base, candidate] }, context)).toMatchObject({ ok: false, code: 'pricing_tiers_incomplete' });
    }
  });
});
