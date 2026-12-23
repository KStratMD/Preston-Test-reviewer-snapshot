import {
  SCREEN_LABELS, SERVING_IDENTITY_MATCHES, validDistribution, type ScreenLabel, type ServingIdentityMatch,
} from '../discovery/screening';
import { PairIdSchema } from '../discovery/trace';
import { checkRawJsonKeys } from '../engagement/rawJson';
import type { DecisionKind } from './destination';
import { matchReportedModel } from './generator';
import { A7_LIMITS } from './limits';
import type { MatchStatus, Usage } from './turn';

export { SERVING_IDENTITY_MATCHES, type ServingIdentityMatch };

export type DecisionContract = Readonly<{
  kind: DecisionKind;
  framing: 'system_one' | 'openrouter_decisions' | 'openai_decisions';
  precision: number | null;
  modelField: 'required' | 'may_be_absent';
  confidenceField: 'required' | 'optional';
  billing?: 'tokens' | 'request_or_option' | 'variable';
  usage: Readonly<{ input: string; output: string | null }> | null;
}>;

export type DecisionBinding = Readonly<{
  pairId: string;
  requestedModel: string;
  versionLabel?: string | null;
  /** Immutable serving model ID from an independently trusted calibration manifest (never user-supplied alias). */
  expectedServingModel?: string | null;
}>;
export type LabeledDecisionAnswer<L extends string> = Readonly<{ pairId: string; label: L; distribution: Record<L, number> }>;
export type DecisionAnswer = LabeledDecisionAnswer<ScreenLabel>;

export type LabeledDecisionResult<L extends string> =
  | { ok: true; answer: LabeledDecisionAnswer<L>; matchStatus: MatchStatus; servingIdentityMatch: ServingIdentityMatch; usage: Usage | null }
  | { ok: false; reason: 'invalid_answer' | 'wrong_model'; matchStatus: MatchStatus; servingIdentityMatch: ServingIdentityMatch; usage: Usage | null };
export type DecisionResult = LabeledDecisionResult<ScreenLabel>;
/**
 * Compare raw `body.model` strictly in memory against the trusted manifest's
 * immutable `expectedServingModel`. Raw `body.model` is discarded immediately;
 * only the closed enum result is emitted. Alias-only `version_label` or
 * mutable requested-model matches never satisfy `exact_manifest_match`.
 */
export function matchServingIdentity(
  reported: unknown,
  binding: Pick<DecisionBinding, 'requestedModel' | 'versionLabel' | 'expectedServingModel'>,
): ServingIdentityMatch {
  if (typeof reported !== 'string' || reported.length === 0) return 'missing';
  const expected = binding.expectedServingModel;
  if (typeof expected === 'string' && expected.length > 0 && reported === expected) {
    return 'exact_manifest_match';
  }
  if ((binding.versionLabel != null && reported === binding.versionLabel) || reported === binding.requestedModel) {
    return 'alias_only';
  }
  return 'mismatch';
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const maxTokenLength = 64;
const maxExponent = 64;
const defaultTolerancePlaces = 9;
const decimalPattern = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

type Decimal = { coefficient: bigint; places: number };
type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function decimal(token: string | undefined): Decimal | undefined {
  if (!token || token.length > maxTokenLength) return;
  const match = decimalPattern.exec(token);
  if (!match) return;
  const [, sign, whole, fraction = '', exponentPart = '0'] = match;
  const exponent = Number(exponentPart);
  if (Math.abs(exponent) > maxExponent) return;
  return { coefficient: BigInt(sign + whole + fraction), places: fraction.length - exponent };
}

function readUsage(body: JsonRecord, fields: DecisionContract['usage']): Usage | null {
  const usage = record(body.usage);
  if (!fields || !usage) return null;
  const input = usage[fields.input];
  const output = fields.output === null ? 0 : usage[fields.output];
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= 0
    && typeof output === 'number' && Number.isSafeInteger(output) && output >= 0
    ? { inputTokens: input, outputTokens: output } : null;
}

function validClosedDistribution<L extends string>(value: Record<string, number>, labels: readonly L[]): value is Record<L, number> {
  if (labels === (SCREEN_LABELS as readonly string[])) return validDistribution(value);
  let sum = 0;
  for (const label of labels) {
    if (!Object.hasOwn(value, label)) return false;
    const score = value[label];
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) return false;
    sum += score;
  }
  return Object.keys(value).length === labels.length && Math.abs(sum - 1) <= 1e-4;
}

function distributionOf<L extends string>(tokens: ReadonlyMap<string, string>, label: L,
  precision: number | null, labels: readonly L[]): Record<L, number> | undefined {
  if (tokens.size !== labels.length) return;
  if (precision !== null && (!Number.isInteger(precision) || precision < 0 || precision > maxTokenLength)) return;

  const parsed = new Map<L, Decimal>();
  let places = precision ?? defaultTolerancePlaces;
  for (const name of labels) {
    const value = decimal(tokens.get(name));
    if (!value || (precision !== null && value.places > precision)) return;
    places = Math.max(places, value.places);
    parsed.set(name, value);
  }

  const unit = 10n ** BigInt(places);
  const weights = new Map<L, bigint>();
  let sum = 0n;
  for (const [name, value] of parsed) {
    const weight = value.coefficient * 10n ** BigInt(places - value.places);
    if (weight < 0n || weight > unit) return;
    weights.set(name, weight);
    sum += weight;
  }
  const tolerance = precision === null ? 10n ** BigInt(places - defaultTolerancePlaces) : 2n;
  const chosen = weights.get(label);
  if (sum <= 0n || sum < unit - tolerance || sum > unit + tolerance || chosen === undefined
    || [...weights.values()].some(weight => weight > chosen)) return;

  const normalized = Object.fromEntries([...weights].map(([name, weight]) => [name, Number(weight) / Number(sum)]));
  if (validClosedDistribution(normalized, labels)) return normalized;
}

function readChoice(answers: unknown, framing: DecisionContract['framing'], pairId: string,
  tokens: WeakMap<object, Map<string, string>>, labelCount: number): { answer: JsonRecord; lexemes: ReadonlyMap<string, string> } | undefined {
  if (framing === 'openai_decisions') {
    if (!Array.isArray(answers) || answers.length !== 1) return;
    const answer = record(answers[0]);
    if (answer?.name !== pairId || !Array.isArray(answer.probabilities)
      || answer.probabilities.length !== labelCount) return;
    const lexemes = new Map<string, string>();
    for (const entry of answer.probabilities) {
      const field = record(entry);
      if (!field || typeof field.value !== 'string' || lexemes.has(field.value)) return;
      const lexeme = tokens.get(field)?.get('probability');
      if (!lexeme) return;
      lexemes.set(field.value, lexeme);
    }
    return { answer, lexemes };
  }

  const keyed = record(answers);
  if (!keyed || Object.keys(keyed).length !== 1 || !Object.hasOwn(keyed, pairId)) return;
  const answer = record(keyed[pairId]);
  const probabilities = record(answer?.probabilities);
  if (!answer || !probabilities || Object.keys(probabilities).length !== labelCount) return;
  const lexemes = tokens.get(probabilities);
  if (lexemes) return { answer, lexemes };
}

export function normalizeLabeledDecision<L extends string>(
  raw: Buffer,
  contract: DecisionContract,
  expected: DecisionBinding,
  labels: readonly L[],
): LabeledDecisionResult<L> {
  let matchStatus: MatchStatus = 'unavailable';
  let servingIdentityMatch: ServingIdentityMatch = 'missing';
  let usage: Usage | null = null;
  const invalid = (): LabeledDecisionResult<L> => ({ ok: false, reason: 'invalid_answer', matchStatus, servingIdentityMatch, usage });
  if (!Buffer.isBuffer(raw) || raw.byteLength > A7_LIMITS.request.responseBytes
    || !PairIdSchema.safeParse(expected.pairId).success
    || labels.length < 2 || new Set(labels).size !== labels.length) return invalid();

  const probabilityNames = new Set<string>([...labels, 'probability']);
  const tokens = new WeakMap<object, Map<string, string>>();
  let body: JsonRecord | undefined;
  try {
    const json = utf8.decode(raw);
    checkRawJsonKeys(json);
    // Node's reviver provides the exact primitive token. Probability arithmetic
    // below consumes only that token, since the decoded number can already round.
    body = record(JSON.parse(json, function (this: object, key: string, value: unknown, context?: { source?: string }) {
      if (typeof value === 'number' && context?.source && probabilityNames.has(key)) {
        let fields = tokens.get(this);
        if (!fields) {
          fields = new Map();
          tokens.set(this, fields);
        }
        fields.set(key, context.source);
      }
      return value;
    }));
  } catch { return invalid(); }
  if (!body) return invalid();

  usage = readUsage(body, contract.usage);
  matchStatus = matchReportedModel({ requestedModel: expected.requestedModel, versionLabel: expected.versionLabel ?? null }, body.model);
  servingIdentityMatch = matchServingIdentity(body.model, expected);
  if (matchStatus === 'unrecognized' || (matchStatus === 'unavailable'
    && (contract.modelField === 'required' || body.model !== undefined))) {
    return { ok: false, reason: 'wrong_model', matchStatus, servingIdentityMatch, usage };
  }

  const choice = readChoice(body.answers, contract.framing, expected.pairId, tokens, labels.length);
  if (!choice || choice.answer.type !== 'choice' || body.truncated === true) return invalid();
  const confidence = choice.answer.confidence;
  if (confidence === undefined ? contract.confidenceField === 'required'
    : typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return invalid();
  }
  const label = labels.find(name => name === choice.answer.choice);
  if (!label) return invalid();
  const distribution = distributionOf(choice.lexemes, label, contract.precision, labels);
  if (!distribution) return invalid();
  return { ok: true, answer: { pairId: expected.pairId, label, distribution }, matchStatus, servingIdentityMatch, usage };
}

export function normalizeDecision(raw: Buffer, contract: DecisionContract, expected: DecisionBinding): DecisionResult {
  return normalizeLabeledDecision(raw, contract, expected, SCREEN_LABELS);
}
