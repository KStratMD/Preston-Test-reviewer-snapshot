import { z } from 'zod';
import { DISCOVERY_LIMITS, deepFreeze } from './limits';
import type { BudgetResource } from './trace';

/**
 * Reserve-before-dispatch run counters (specification section 3). A slot is
 * consumed when it is reserved, before the adapter is called: a failed,
 * timed-out or cancelled attempt is still an attempt, a retry takes another
 * slot, and nothing is refunded. Reservation is synchronous, so concurrent
 * callers are serialized by the run owner and exactly one can take a last slot.
 */
export interface BudgetCounts {
  modelTurns: number;
  toolCalls: number;
  screens: number;
}

const LIMITS: Readonly<Record<BudgetResource, number>> = Object.freeze({
  model_turn: DISCOVERY_LIMITS.run.maxModelTurns,
  tool_call: DISCOVERY_LIMITS.run.maxToolCalls,
  screen: DISCOVERY_LIMITS.screening.maxPairsPerRun * DISCOVERY_LIMITS.screening.requestsPerPair,
});

function requireCount(count: number): void {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('reservation count must be a positive integer');
}

export class RunBudget {
  private readonly spent: Record<BudgetResource, number> = { model_turn: 0, tool_call: 0, screen: 0 };
  private replacements = 0;

  /** All or nothing: reserve `count` slots only if every one of them is available. */
  reserve(resource: BudgetResource, count = 1): boolean {
    requireCount(count);
    if (this.left(resource) < count) return false;
    this.spent[resource] += count;
    return true;
  }

  /** Reserve as many of `requested` slots as remain; returns the number granted. */
  reserveUpTo(resource: BudgetResource, requested: number): number {
    requireCount(requested);
    const granted = Math.min(requested, this.left(resource));
    this.spent[resource] += granted;
    return granted;
  }

  /** The single bounded proposal replacement request a run may make (section 3). */
  reserveReplacement(): boolean {
    if (this.replacements >= DISCOVERY_LIMITS.proposals.maxReplacementRequests) return false;
    this.replacements += 1;
    return true;
  }

  used(): BudgetCounts {
    return { modelTurns: this.spent.model_turn, toolCalls: this.spent.tool_call, screens: this.spent.screen };
  }

  remaining(): BudgetCounts {
    return { modelTurns: this.left('model_turn'), toolCalls: this.left('tool_call'), screens: this.left('screen') };
  }

  private left(resource: BudgetResource): number {
    return LIMITS[resource] - this.spent[resource];
  }
}

const UsageSchema = z.strictObject({
  inputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  outputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export interface UsageSummary {
  attempts: number;
  reportedAttempts: number;
  unknownAttempts: number;
  /** Null unless every dispatched attempt reported usage: a partial sum would understate it. */
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Provider-reported usage, one record per dispatched attempt. Absent or unrecognized usage is unknown, never zero. */
export class UsageLedger {
  private attempts = 0;
  private reported = 0;
  private inputTokens = 0;
  private outputTokens = 0;

  record(usage: unknown): void {
    this.attempts += 1;
    const parsed = UsageSchema.safeParse(usage);
    if (!parsed.success) return;
    // An overflowing aggregate is unknown usage, never a rounded token count.
    if (!Number.isSafeInteger(this.inputTokens + parsed.data.inputTokens)
      || !Number.isSafeInteger(this.outputTokens + parsed.data.outputTokens)) return;
    this.reported += 1;
    this.inputTokens += parsed.data.inputTokens;
    this.outputTokens += parsed.data.outputTokens;
  }

  summary(): UsageSummary {
    const complete = this.attempts > 0 && this.reported === this.attempts;
    return {
      attempts: this.attempts,
      reportedAttempts: this.reported,
      unknownAttempts: this.attempts - this.reported,
      inputTokens: complete ? this.inputTokens : null,
      outputTokens: complete ? this.outputTokens : null,
    };
  }
}

/**
 * F3 billing: replay only. Replay never invents a provider price, so actual
 * cost is null rather than a zero-dollar live call. Live billing (a dated
 * price table, worst-case reservation and a run spend cap) is L1 work and is
 * deliberately absent here.
 */
export const REPLAY_BILLING = deepFreeze({ billingMode: 'replay' as const, actualCost: null });
export type RunBilling = typeof REPLAY_BILLING;
