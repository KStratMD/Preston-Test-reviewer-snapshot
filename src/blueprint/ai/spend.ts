import type { RoleBinding } from './destination';
import { A7_LIMITS } from './limits';
import type { Usage } from './turn';

export type SpendCaps = Readonly<{ requests: number; bodyBytes: number; estimatedTokens: number }>;

declare const ledgerBrand: unique symbol;
export type SpendLedger = Readonly<{ [ledgerBrand]: true }>;
declare const reservationBrand: unique symbol;
export type SpendReservation = Readonly<{ [reservationBrand]: true }>;

type LedgerState = {
  caps: SpendCaps;
  requests: number;
  bodyBytes: number;
  estimatedTokens: bigint;
};
type ReservationState = {
  ledgers: readonly LedgerState[];
  provider: LedgerState | undefined;
  bytes: number;
  estimate: bigint;
};
const ledgers = new WeakMap<SpendLedger, LedgerState>();
const reservations = new WeakMap<SpendReservation, ReservationState>();
const capKeys = ['requests', 'bodyBytes', 'estimatedTokens'] as const;
const A11_PROVIDER_LIMITS = Object.freeze({ requests: 20, estimatedTokens: 200_000 });

const FRAMING_TOKENS = 256;
// Usage can include reasoning outside the visible result. The extra allowances
// are conservative estimates for the codecs that don't disable such usage.
const REASONING_MINIMUM = 2_048;
const GEMINI_REASONING_ALLOWANCE = 32_768;
const DECISION_ALLOWANCE = 1_024;

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function fits(caps: SpendCaps, remaining: SpendCaps): boolean {
  return !!caps && capKeys.every(key => count(caps[key]) && caps[key] <= remaining[key]);
}

function captureCaps(caps: SpendCaps): SpendCaps {
  if (!fits(caps, A7_LIMITS.launch)) throw new Error('invalid_spend_caps');
  return Object.freeze({
    requests: caps.requests, bodyBytes: caps.bodyBytes, estimatedTokens: caps.estimatedTokens,
  });
}

export function createLedger(caps: SpendCaps): SpendLedger {
  const captured = captureCaps(caps);
  const ledger = Object.freeze({}) as SpendLedger;
  ledgers.set(ledger, { caps: captured, requests: 0, bodyBytes: 0, estimatedTokens: 0n });
  return ledger;
}

export function setSpendCaps(ledger: SpendLedger, caps: SpendCaps): void {
  const state = ledgers.get(ledger);
  if (!state) throw new Error('invalid_spend_ledger');
  state.caps = captureCaps(caps);
}

function remaining(state: LedgerState): SpendCaps {
  const tokens = BigInt(state.caps.estimatedTokens) - state.estimatedTokens;
  return {
    requests: Math.max(0, state.caps.requests - state.requests),
    bodyBytes: Math.max(0, state.caps.bodyBytes - state.bodyBytes),
    estimatedTokens: Number(tokens > 0n ? tokens : 0n),
  };
}

export function remainingSpend(ledger: SpendLedger): SpendCaps {
  const state = ledgers.get(ledger);
  if (!state) throw new Error('invalid_spend_ledger');
  return remaining(state);
}

export function estimateAttempt(bytes: number, maxOutputTokens: number, role: RoleBinding): number {
  if (!validateRequestLimits(bytes, maxOutputTokens, 0, 0)) throw new Error('invalid_attempt_limits');
  if (role.role === 'screener') return bytes + DECISION_ALLOWANCE;
  let reasoning = 0;
  switch (role.destination.kind) {
    case 'openai':
    case 'openai_compatible':
      reasoning = Math.max(REASONING_MINIMUM, maxOutputTokens);
      break;
    case 'gemini':
      reasoning = GEMINI_REASONING_ALLOWANCE;
      break;
  }
  return bytes + FRAMING_TOKENS + maxOutputTokens + reasoning;
}

export function validateRequestLimits(bytes: number, output: number, responseBytes: number, elapsedMs: number): boolean {
  const limit = A7_LIMITS.request;
  return count(bytes) && bytes <= limit.bodyBytes
    && count(output) && output <= limit.maxOutputTokens
    && count(responseBytes) && responseBytes <= limit.responseBytes
    && count(elapsedMs) && elapsedMs <= limit.wallTimeMs;
}

export function reserveManifest(launch: SpendLedger, caps: SpendCaps): SpendLedger | null {
  const state = ledgers.get(launch);
  return state && fits(caps, remaining(state)) ? createLedger(caps) : null;
}

export function reserveAttempt(
  budgets: readonly SpendLedger[], bytes: number, estimate: number, provider?: SpendLedger,
): SpendReservation | null {
  if (!budgets.length || !count(bytes) || !count(estimate) || estimate === 0) return null;
  const providerState = provider === undefined ? undefined : ledgers.get(provider);
  if (provider !== undefined && (!providerState || providerState.caps.requests > A11_PROVIDER_LIMITS.requests
    || providerState.caps.estimatedTokens > A11_PROVIDER_LIMITS.estimatedTokens)) return null;
  const participants = new Set(budgets);
  if (provider !== undefined) participants.add(provider);
  const states: LedgerState[] = [];
  for (const ledger of participants) {
    const state = ledgers.get(ledger);
    if (!state || !fits({ requests: 1, bodyBytes: bytes, estimatedTokens: estimate }, remaining(state))) return null;
    states.push(state);
  }

  const tokens = BigInt(estimate);
  for (const state of states) {
    state.requests++;
    state.bodyBytes += bytes;
    state.estimatedTokens += tokens;
  }
  const reservation = Object.freeze({}) as SpendReservation;
  reservations.set(reservation, { ledgers: states, provider: providerState, bytes, estimate: tokens });
  return reservation;
}

function actualTokens(usage: Usage | null): bigint | null {
  if (!usage || !count(usage.inputTokens) || !count(usage.outputTokens)) return null;
  const total = usage.inputTokens + usage.outputTokens;
  return count(total) ? BigInt(total) : null;
}

export function settleAttempt(reservation: SpendReservation, usage: Usage | null, couldHaveSent: boolean): void {
  const charge = reservations.get(reservation);
  if (!charge) return;
  reservations.delete(reservation);
  const actual = actualTokens(usage);
  for (const state of charge.ledgers) {
    if (!couldHaveSent) {
      state.requests--;
      state.bodyBytes -= charge.bytes;
      state.estimatedTokens -= charge.estimate;
    } else if (actual !== null && state !== charge.provider) {
      state.estimatedTokens += actual - charge.estimate;
    }
  }
}
