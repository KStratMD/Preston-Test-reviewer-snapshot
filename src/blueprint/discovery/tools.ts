import { z } from 'zod';
import { createCellExclusionIndex, formatA1, formatR1C1, parseA1 } from './anchors';
import { CanonicalJsonError, canonicalCopy, canonicalJsonByteLength, contentDigest } from './canonical';
import {
  AnchorSchema,
  DeclaredSchema,
  GapCodeSchema,
  SourceFormatSchema,
  isValidatedDiscoveryPacket,
  resolveSourceRef,
  type Anchor,
  type ContractIssue,
  type ValidatedDiscoveryPacket,
} from './contracts';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';
import { validateProposalBatch, type Proposal } from './proposals';
import {
  anchorsIntersect,
  enumeratePairs,
  lexicalTopicCoverage,
  passageKey,
  validateCandidates,
  type Candidate,
  type OverflowRecord,
  type PairInventory,
  type PairRecord,
} from './retrieval';
import {
  dispatchPrepared,
  dispatchWithPrepared,
  type AttemptContext,
  type AttemptOperation,
  type AttemptResult,
  type DiscoveryRunOwner,
  type DispatchOutcome,
  type DispatchRequest,
  type PreparedDispatch,
  type RunBinding,
  type ToolCallGrant,
} from './runState';
import {
  ScreenResultSchema,
  applyScreenPolicy,
  buildScreenInput,
  screenPolicy,
  unavailableScreens,
  validateScreenResponse,
  withinL1ProjectionLimit,
  type ScreenInput,
  type ScreenReason,
  type ScreenResult,
} from './screening';
import { DISCOVERY_TOOL_NAMES, PairIdSchema, type DiscoveryToolName } from './trace';

/**
 * Read-only discovery tools behind a host-owned capability (specification
 * section 7).
 *
 * - The capability is an unforgeable in-process object bound to one run
 *   owner, its generation and packet digest, and an optional engagement
 *   revision. A model never sees it; it sees tool names, bounded argument
 *   schemas and filtered result projections.
 * - A request names one of the nine F3 tools with strict arguments. Unknown
 *   tools, unknown or extra arguments (a URL, a path, a quote, a label),
 *   forged source IDs and stale digests are rejected before dispatch. Live
 *   runs charge those requests at admission. Nothing here reads a filesystem
 *   path, fetches a URL, runs code or edits an engagement.
 * - Every admitted request reserves one tool-call slot through the run owner
 *   before any work, is fenced by the run generation, and has its output
 *   validated against a strict page schema and the 64 KiB page bound before
 *   the model can see it.
 * - Read results are whole-item pages. An item is never truncated; one that
 *   cannot fit a page on its own is withheld as `item_exceeds_tool_budget`
 *   and that content stays unavailable for the run. A continuation cursor is opaque,
 *   single-use, bound to this run and tool, and serves a frozen snapshot.
 * - Everything shown to the model is recorded as a host observation (digest
 *   plus the immutable value), independently of what the model later cites.
 *   Screener inputs are not separate observations: each is derived by host
 *   code from the packet (observed once by digest) and a validated candidate
 *   (inside an observed model input), and its result is an observed page.
 */
const L = DISCOVERY_LIMITS;
const T = DISCOVERY_LIMITS.tools;
const MAX_OBSERVATIONS = 80;
const MAX_BUNDLE_BYTES = 256 * 1_024;
// Leave ample room for items and suffix IDs even at the packet's array caps.
const MAX_HEADER_LIST_BYTES = 8 * 1_024;

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const SourceIdSchema = z.string().regex(/^s(0[1-9]|1[0-2])$/);
const PassageIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const ProposalIdSchema = z.string().regex(/^p(0[1-9]|1[0-9]|2[0-4])$/);
const CursorSchema = z.string().regex(/^cur-[0-9]{3}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Text = (max: number) => z.string().max(max);

// ---------------------------------------------------------------------------
// Capability

interface CapabilityState {
  owner: DiscoveryRunOwner;
  generation: number;
  packet: ValidatedDiscoveryPacket;
  packetSha256: string;
  engagement: Readonly<{ engagementId: string; revision: number }> | null;
}

declare const capabilityBrand: unique symbol;
/** Opaque. Holding one grants nothing outside this module; it cannot be serialized into a model projection. */
export interface ToolCapability {
  readonly runId: string;
  readonly [capabilityBrand]: true;
}
const capabilityStates = new WeakMap<object, CapabilityState>();

export interface CapabilityOptions {
  owner: DiscoveryRunOwner;
  packet: ValidatedDiscoveryPacket;
  engagement?: { engagementId: string; revision: number } | null;
}

export function createToolCapability(options: CapabilityOptions): ToolCapability {
  const { owner, packet } = options;
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('a tool capability requires a packet returned by parseDiscoveryPacket');
  if (contentDigest(packet) !== owner.packetSha256) throw new TypeError('the packet does not match the run owner digest');
  const engagement = options.engagement ?? null;
  if (engagement !== null && (typeof engagement.engagementId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(engagement.engagementId)
    || !Number.isSafeInteger(engagement.revision) || engagement.revision < 0)) {
    throw new TypeError('invalid engagement binding');
  }
  const capability = Object.freeze({ runId: owner.runId }) as ToolCapability;
  capabilityStates.set(capability, {
    owner,
    generation: owner.generation,
    packet,
    packetSha256: owner.packetSha256,
    engagement: engagement === null ? null : Object.freeze({ ...engagement }),
  });
  return capability;
}

// ---------------------------------------------------------------------------
// Screening adapter boundary

export interface ScreenAdapter {
  /** The model the host requests; a response naming another model is invalid. */
  readonly modelId: string;
  /**
   * `l1`: a live L1 screener. The host then applies the 4 KiB screen-projection
   * bound before dispatch, and an oversized pair is unavailable in either arm.
   * F3 replay adapters leave this unset and are unchanged.
   */
  readonly projectionPolicy?: 'l1';
  screen(input: DeepReadonly<ScreenInput>, context: AttemptContext): Promise<AttemptResult<unknown>>;
  /**
   * Optional: prepare one pair's logical request (for example, reserve its
   * spend) after the host's projection gate and before the owner dispatches
   * it. When present, the owner runs the prepared attempt instead of
   * `screen`, and close runs once afterwards. Replay and Kev leave it unset;
   * the public `runOnPacket` refuses an adapter that sets it.
   */
  prepare?(input: DeepReadonly<ScreenInput>, run: RunBinding): Promise<PreparedDispatch<unknown>>;
  /**
   * Optional hosted batching (batched-screening design section 4.1); only the
   * Cheaper session's screener implements it. No ledger access, no transport,
   * no diagnostic: rebuilds and checks every item, packs the inputs in the
   * given order into batches of at most `hostedBatchMaxPairs`, freezes each
   * batch's exact request body and stores the plan in the session, so
   * `prepareBatch` can name a batch by ID. Reads the session's run binding
   * without binding it. At most one plan per session; a second call is
   * `policy`.
   */
  planBatches?(inputs: readonly DeepReadonly<ScreenInput>[], run: RunBinding): ScreenBatchPlanResult;
  /** Read-only affordability for the stored plan's batches plus `reservationsAfter` later generator reservations. */
  affordBatches?(reservationsAfter: number): Promise<ScreenBatchAffordability>;
  /** One monetary reservation for one planned batch, posting its frozen body on each attempt. */
  prepareBatch?(batchId: string, run: RunBinding): Promise<PreparedDispatch<unknown>>;
}

/** One planned hosted batch: host-assigned `batch-NNN`, its pairs in order, and its frozen body's size and digest. */
export interface ScreenBatchPlanEntry {
  batchId: string;
  pairIds: string[];
  requestBytes: number;
  byteEstimateTokens: number;
  requestSha256: string;
}

/**
 * A pair that alone would make a batch exceed the request gate joins no batch
 * and is listed in `oversizePairIds` (design section 4.2 step 5); the host
 * reports it `unavailable` / `projection_limit`.
 */
export type ScreenBatchPlanResult =
  | { ok: true; batches: ScreenBatchPlanEntry[]; oversizePairIds: string[]; perBatchReservationMicroUsd: number }
  | { ok: false; code: 'policy' | 'unsupported_input' };

export type ScreenBatchAffordability =
  | { ok: true }
  | { ok: false; code: 'session_stopped' | 'session_cap' | 'ledger_balance' | 'ledger_unavailable' };

// ---------------------------------------------------------------------------
// Tool argument schemas (strict: an unknown key, such as a URL or path, is rejected)

const Continue = z.strictObject({ cursor: CursorSchema });
const ReadPassageArgs = z.strictObject({
  sourceId: SourceIdSchema,
  passageId: PassageIdSchema,
  adjacentContext: z.number().int().min(0).max(T.maxAdjacentContext),
});
const CellAnchorSchema = AnchorSchema.refine(anchor => anchor.kind === 'xlsx' || anchor.kind === 'csv', { message: 'cell_anchor_required' });
const ReadCellsArgs = z.strictObject({ sourceId: SourceIdSchema, anchor: CellAnchorSchema });
const ProfileColumnsArgs = z.strictObject({
  sourceId: SourceIdSchema,
  sheet: z.number().int().min(1).max(L.spreadsheet.maxSheets),
  columns: z.array(z.number().int().min(1).max(L.spreadsheet.maxColumns)).min(1).max(L.spreadsheet.maxFragmentColumns)
    .refine(columns => new Set(columns).size === columns.length, { message: 'duplicate_column' }),
});
const RetrievePairsArgs = z.strictObject({ candidates: z.unknown() });
const ScreenPairsArgs = z.strictObject({
  pairIds: z.array(PairIdSchema).min(1).max(L.screening.maxPairsPerRun)
    .refine(ids => new Set(ids).size === ids.length, { message: 'duplicate_pair' }),
});
const ProposeArgs = z.strictObject({ proposals: z.unknown() });
const ValidateScratchArgs = z.strictObject({
  proposalIds: z.array(ProposalIdSchema).min(1).max(L.proposals.maxProposals)
    .refine(ids => new Set(ids).size === ids.length, { message: 'duplicate_proposal_id' }),
});
const EmptyArgs = z.strictObject({});

const ARGUMENTS: Readonly<Record<DiscoveryToolName, z.ZodType>> = Object.freeze({
  inventory: z.union([EmptyArgs, Continue]),
  read_passage: z.union([ReadPassageArgs, Continue]),
  read_cells: z.union([ReadCellsArgs, Continue]),
  profile_columns: ProfileColumnsArgs,
  retrieve_pairs: z.union([RetrievePairsArgs, Continue]),
  screen_pairs: z.union([ScreenPairsArgs, Continue]),
  propose: ProposeArgs,
  validate_scratch: z.union([ValidateScratchArgs, Continue]),
  review_bundle: z.union([EmptyArgs, Continue]),
});

/** What the model is told about the tools: names and argument shapes, nothing else. */
export const TOOL_PROJECTION = deepFreeze([
  { name: 'inventory', arguments: '{} | { cursor }' },
  { name: 'read_passage', arguments: '{ sourceId, passageId, adjacentContext: 0..2 } | { cursor }' },
  { name: 'read_cells', arguments: '{ sourceId, anchor: xlsx or csv range, at most 100 cells } | { cursor }' },
  { name: 'profile_columns', arguments: '{ sourceId, sheet, columns: up to 16 positions }' },
  { name: 'retrieve_pairs', arguments: '{ candidates: up to 24 { candidateId, text, sourceRefs } } | { cursor }' },
  { name: 'screen_pairs', arguments: '{ pairIds: up to 120 } | { cursor }' },
  { name: 'propose', arguments: '{ proposals: up to 24 strict drafts }' },
  { name: 'validate_scratch', arguments: '{ proposalIds } | { cursor }' },
  { name: 'review_bundle', arguments: '{} | { cursor }' },
] satisfies { name: DiscoveryToolName; arguments: string }[]);

export function discoveryToolDefinitions() {
  return Object.freeze(TOOL_PROJECTION.map(({ name, arguments: description }) => {
    const { $schema, ...schema } = z.toJSONSchema(ARGUMENTS[name], { io: 'input' });
    deepFreeze(schema);
    return Object.freeze({
      name, description, inputSchema: schema,
      validateArguments: (value: unknown) => ARGUMENTS[name].safeParse(value).success,
    });
  }));
}

// ---------------------------------------------------------------------------
// Tool output schemas (strict pages)

const GapRefSchema = z.strictObject({ code: GapCodeSchema, anchor: AnchorSchema.nullable() });
const PageSchema = (tool: DiscoveryToolName, header: z.ZodType, item: z.ZodType) => z.strictObject({
  tool: z.literal(tool),
  header,
  items: z.array(item),
  withheld: z.array(z.strictObject({ id: Text(160), reason: z.literal('item_exceeds_tool_budget') })),
  remainingIds: z.array(Text(160)),
  nextCursor: CursorSchema.nullable(),
});

const CellViewSchema = z.strictObject({
  rawType: Text(32),
  rawValue: Text(L.text.maxCellChars).nullable(),
  text: Text(L.text.maxCellChars).nullable(),
  displayText: Text(L.text.maxCellChars).nullable(),
  numberFormat: Text(L.text.maxFormatNameChars).nullable(),
  formula: Text(L.text.maxCellChars).nullable(),
  formulaKind: z.enum(['none', 'plain', 'shared', 'array', 'unsupported']),
  formulaMaster: Text(16).nullable(),
  cachedValue: Text(L.text.maxCellChars).nullable(),
  /** Always `unknown` when a formula exists: the cache was not verified. */
  cacheFreshness: z.literal('unknown').nullable(),
  dateSystem: z.enum(['1900', '1904']).nullable(),
  mergedMaster: Text(16).nullable(),
});

const PAGE_SCHEMAS: Readonly<Record<DiscoveryToolName, z.ZodType>> = Object.freeze({
  inventory: PageSchema('inventory',
    z.strictObject({ requiredTopics: z.array(Text(L.structural.maxRequiredTopicChars)), requiredTopicsOmitted: count.optional(), sourcesTotal: count, sourcesUnavailable: count }),
    z.strictObject({
      sourceId: SourceIdSchema,
      displayName: Text(L.structural.maxLabelChars),
      format: SourceFormatSchema,
      declared: DeclaredSchema,
      originalSha256: Sha256Schema,
      extractionSha256: Sha256Schema,
      unavailable: z.boolean(),
      passages: z.array(z.strictObject({ passageId: PassageIdSchema, eligibleForScreening: z.boolean(), chars: count })),
      gaps: z.array(GapRefSchema),
      sheets: z.array(Text(L.structural.maxLabelChars)),
      hiddenSheets: z.array(count),
      pages: count.nullable(),
    })),
  read_passage: PageSchema('read_passage',
    z.strictObject({ sourceId: SourceIdSchema, originalSha256: Sha256Schema, extractionSha256: Sha256Schema }),
    z.strictObject({
      role: z.enum(['primary', 'context', 'adjacent']),
      passageId: PassageIdSchema,
      anchor: AnchorSchema,
      text: Text(L.text.maxPassageChars),
      eligibleForScreening: z.boolean(),
      contextPassageIds: z.array(PassageIdSchema),
      gaps: z.array(GapRefSchema),
    })),
  read_cells: PageSchema('read_cells',
    z.strictObject({ sourceId: SourceIdSchema, anchor: AnchorSchema, extractionSha256: Sha256Schema, gaps: z.array(GapRefSchema), gapsOmitted: count.optional() }),
    z.strictObject({
      address: Text(16),
      row: count,
      column: count,
      status: z.enum(['present', 'missing', 'withheld_hidden']),
      header: Text(L.text.maxCellChars).nullable(),
      cell: CellViewSchema.nullable(),
    })),
  profile_columns: PageSchema('profile_columns',
    z.strictObject({ sourceId: SourceIdSchema, sheet: count, dataRows: count }),
    z.strictObject({
      column: count,
      header: Text(L.text.maxCellChars).nullable(),
      nonempty: count,
      empty: count,
      missing: count,
      withheld: count,
      distinct: count,
      formulaCells: count,
      patterns: z.strictObject({ digits: count, leadingZeroDigits: count, decimal: count, slashDate: count, alphabetic: count, other: count }),
      ambiguity: z.array(z.enum(['leading_zero_identifiers', 'day_month_order_unknown', 'mixed_lexical_types', 'formula_cache_unverified', 'duplicate_header'])),
    })),
  retrieve_pairs: PageSchema('retrieve_pairs',
    z.strictObject({
      eligiblePairs: count,
      screenablePairs: count,
      overflow: z.array(z.strictObject({ candidateId: Text(8), pairs: count, firstPassage: z.strictObject({ sourceId: SourceIdSchema, passageId: PassageIdSchema }) })),
    }),
    z.strictObject({ pairId: PairIdSchema, candidateId: Text(8), sourceId: SourceIdSchema, passageId: PassageIdSchema, cited: z.boolean() })),
  screen_pairs: PageSchema('screen_pairs',
    z.strictObject({ requested: count, available: count, unavailable: count }),
    ScreenResultSchema),
  propose: PageSchema('propose',
    z.strictObject({
      accepted: z.boolean(),
      proposalIds: z.array(ProposalIdSchema),
      issues: z.array(z.strictObject({ path: Text(256), code: Text(128) })),
      issuesOmitted: count.optional(),
      replacementsRemaining: count,
    }),
    z.never()),
  validate_scratch: PageSchema('validate_scratch',
    z.strictObject({ scratchPresent: z.boolean() }),
    z.strictObject({
      proposalId: ProposalIdSchema,
      present: z.boolean(),
      kind: Text(32).nullable(),
      references: z.array(z.strictObject({
        index: count,
        status: z.enum(['located', 'quote_not_located']),
        // References may span many passages; whole-item pagination enforces the byte budget.
        quote: Text(T.maxResultBytes).nullable(),
        reason: Text(64).nullable(),
      })),
    })),
  review_bundle: PageSchema('review_bundle',
    z.strictObject({ runId: Text(64), packetSha256: Sha256Schema }),
    z.strictObject({ section: z.enum(['coverage', 'candidate', 'pair', 'proposal', 'screen']), id: Text(64), value: z.unknown() })),
});

// ---------------------------------------------------------------------------
// Results

export type ToolRejectionCode =
  | 'malformed_request'
  | 'unknown_tool'
  | 'invalid_arguments'
  | 'unknown_source'
  | 'unknown_passage'
  | 'not_spreadsheet'
  | 'anchor_kind_mismatch'
  | 'sheet_out_of_range'
  | 'hidden_content_excluded'
  | 'range_too_large'
  | 'invalid_candidates'
  | 'already_retrieved'
  | 'not_retrieved'
  | 'unknown_pair'
  | 'pair_already_requested'
  | 'invalid_cursor'
  | 'replacement_exhausted'
  | 'run_not_active'
  /** Batching mode: the session refused the batch plan, or returned one the host cannot accept. */
  | 'screen_plan_refused'
  /** Batching mode: too few screen slots, or the batches plus two generator turns do not fit the session cap or ledger. */
  | 'screen_schedule_unaffordable'
  /** Batching mode: the nominal schedule does not fit the run's remaining time. */
  | 'screen_schedule_over_deadline';

interface Page {
  tool: DiscoveryToolName;
  header: Record<string, unknown>;
  items: unknown[];
  withheld: { id: string; reason: 'item_exceeds_tool_budget' }[];
  remainingIds: string[];
  nextCursor: string | null;
}
export type ToolPage = DeepReadonly<Page>;

export type ToolOutcome =
  | { status: 'ok'; tool: DiscoveryToolName; page: ToolPage; outputSha256: string }
  | { status: 'rejected'; tool: string | null; code: ToolRejectionCode; issues: ContractIssue[]; issuesOmitted?: number }
  | { status: 'denied'; tool: DiscoveryToolName; reason: 'not_running' | 'budget_exhausted' }
  | { status: 'failed'; tool: DiscoveryToolName; code: string }
  | { status: 'fenced'; tool: DiscoveryToolName | null };

/** The model-visible form of any outcome. Errors carry codes only. */
export function toolResponse(outcome: ToolOutcome): Record<string, unknown> {
  switch (outcome.status) {
    case 'ok': return { status: 'ok', result: outcome.page };
    case 'rejected': return { status: 'rejected', tool: outcome.tool, error: outcome.code, issues: outcome.issues, ...(outcome.issuesOmitted ? { issuesOmitted: outcome.issuesOmitted } : {}) };
    case 'denied': return { status: 'denied', tool: outcome.tool, error: outcome.reason };
    case 'failed': return { status: 'failed', tool: outcome.tool, error: outcome.code };
    case 'fenced': return { status: 'fenced', tool: outcome.tool };
  }
}

export type ObservationKind = 'packet' | 'tool_result' | 'model_input';
export interface Observation {
  observationId: string;
  kind: ObservationKind;
  sha256: string;
}

export interface ReviewBundle {
  format: 'blueprint-discovery-review';
  schemaVersion: 1;
  runId: string;
  packetSha256: string;
  mode: 'tool_loop' | 'fixed_pipeline';
  candidates: DeepReadonly<Candidate[]>;
  retrieval: { eligiblePairs: number; overflow: OverflowRecord[] };
  pairs: PairRecord[];
  proposals: DeepReadonly<Proposal[]>;
  screens: ScreenResult[];
  coverage: {
    sourcesTotal: number;
    sourcesUnavailable: number;
    eligiblePairs: number;
    screenedPairs: number;
    unscreenedPairs: number;
    lexicallyLocatedTopics: string[];
    unlocatedTopics: string[];
  };
  observedInputs: Observation[];
  billingMode: 'replay' | 'live';
}

/**
 * What one planned batch's own dispatch decided (batched-screening design
 * section 7). It is not the pairs' final results: after an accepted answer
 * the per-pair formula-cache policy can still make some pairs unavailable,
 * and a failed B1 grant can split a batch, so `reason` is null in both of
 * those rows. A non-null `reason` is the one reason every pair of the batch
 * carries. No field is derived from a screener label.
 */
export interface ScreenBatchRecord {
  batchId: string;
  pairIds: string[];
  requestBytes: number;
  byteEstimateTokens: number;
  requestSha256: string;
  attempts: number;
  outcome: 'answer_accepted' | 'answer_rejected' | 'failed' | 'not_dispatched';
  reason: ScreenResult['reason'];
  /** The sum of the batch's settle-event durations in the owner trace; null when it has none. */
  durationMs: number | null;
}

/** The batching path's records and preflight inputs; every preflight field is null when the path did not run. */
export interface ScreenBatchEvidence {
  screenBatches: ScreenBatchRecord[];
  batchesPlanned: number | null;
  pairsUnbatched: number | null;
  reservationsAfter: number | null;
  perCallReservationMicroUsd: number | null;
  nominalScheduleMs: number | null;
  scheduleAssumption: 'nominal_timeout_no_retry_c2' | null;
}

type Listing = { header: Record<string, unknown>; items: { id: string; value: unknown }[] };
type Prepared = { ok: true; run: (context: AttemptContext) => Promise<Listing>; release?: () => void } | { ok: false; code: ToolRejectionCode; issues?: ContractIssue[]; issuesOmitted?: number };

const reject = (code: ToolRejectionCode, issues: ContractIssue[] = [], issuesOmitted = 0): Prepared => ({ ok: false, code, issues, ...(issuesOmitted > 0 ? { issuesOmitted } : {}) });
const issuesOf = (error: z.ZodError): ContractIssue[] => error.issues.slice(0, L.structural.maxReportedIssues).map(issue => ({
  path: issue.path.map(String).join('.'),
  code: issue.code === 'custom' ? issue.message : issue.code,
}));

const RequestSchema = z.strictObject({ tool: z.string().max(64), arguments: z.unknown() });
const TOOL_NAMES: ReadonlySet<string> = new Set(DISCOVERY_TOOL_NAMES);

type Source = ValidatedDiscoveryPacket['sources'][number];
type Cell = Source['extraction']['cells'][number];

export class DiscoveryToolHost {
  readonly runId: string;
  private readonly state: CapabilityState;
  private readonly maxObservations: number;
  private readonly cursors = new Map<string, { tool: DiscoveryToolName; header: Record<string, unknown>; items: { id: string; value: unknown }[] }>();
  private cursorSeq = 0;
  private readonly withheldItems = new Set<string>();
  private readonly observationLog: Observation[] = [];
  private readonly observedValues = new Map<string, unknown>();
  private readonly exposed = new Set<string>();
  private candidates: DeepReadonly<Candidate[]> | null = null;
  private inventory: PairInventory | null = null;
  private retrievalReserved = false;
  private readonly requestedPairs = new Set<string>();
  private readonly screens = new Map<string, ScreenResult>();
  private proposals: DeepReadonly<Proposal[]> | null = null;
  private rejectedProposals = 0;
  private proposalAdmission: Promise<void> = Promise.resolve();
  private batchPreflight: Omit<ScreenBatchEvidence, 'screenBatches'> | null = null;
  private readonly batchRecords: Omit<ScreenBatchRecord, 'durationMs'>[] = [];
  /** The batching path's Phase B once started; it never rejects. */
  private batchScreening: Promise<unknown> = Promise.resolve();

  /**
   * `billingMode` is the owner's statement of how this run's model and screen
   * calls are billed, copied into the bundle. Only the runner's live synthetic
   * entry passes `'live'`; every other caller keeps the `'replay'` default.
   * `screenBatching` is host-owned too (design section 4.1): with
   * `'fixed_pipeline'`, and a screener that implements all three batch
   * members, `screen_pairs` runs the batching preflight and reservation
   * order; otherwise it runs the per-pair path. No model argument sets it.
   */
  constructor(
    capability: ToolCapability,
    private readonly screener: ScreenAdapter,
    private readonly billingMode: ReviewBundle['billingMode'] = 'replay',
    private readonly screenBatching: 'off' | 'fixed_pipeline' = 'off',
  ) {
    if (billingMode !== 'replay' && billingMode !== 'live') throw new TypeError('invalid billing mode');
    if (screenBatching !== 'off' && screenBatching !== 'fixed_pipeline') throw new TypeError('invalid screen batching');
    const state = capabilityStates.get(capability as object);
    if (!state) throw new TypeError('invalid tool capability');
    this.state = state;
    this.runId = state.owner.runId;
    const liveLimits = state.owner.liveLimits;
    this.maxObservations = liveLimits === undefined ? MAX_OBSERVATIONS : 1 + liveLimits.toolCalls + liveLimits.modelTurns;
    this.observe('packet', null, state.packetSha256);
  }

  /** Invalid proposal batches so far. The first may be replaced once; a second is terminal for the run. */
  get proposalRejections(): number {
    return this.rejectedProposals;
  }

  /** Source IDs with their eligible passage IDs, in packet order: what the fixed pipeline reads. */
  packetSources(): { sourceId: string; eligiblePassageIds: string[] }[] {
    return this.state.packet.sources.map(source => ({
      sourceId: source.sourceId,
      eligiblePassageIds: source.extraction.passages.filter(passage => passage.eligibleForScreening).map(passage => passage.passageId),
    }));
  }

  /** Retrieved pair IDs within the screening cap, in stable order; empty before retrieval. */
  screenablePairIds(): string[] {
    return this.inventory?.screenable.map(pair => pair.pairId) ?? [];
  }

  /** True when a valid, nonempty proposal batch is in scratch. */
  hasProposals(): boolean {
    return this.proposals !== null && this.proposals.length > 0;
  }

  /**
   * Digest of the observed host state, for the no-progress rule: tool results
   * shown so far and the scratch, retrieval and screen state. Model inputs are
   * excluded because each carries its turn number and would always differ.
   */
  stateDigest(): string {
    return contentDigest({
      observations: this.observationLog.filter(item => item.kind !== 'model_input').map(item => item.sha256),
      proposals: this.proposals === null ? null : contentDigest(this.proposals),
      screens: this.screens.size,
      retrieved: this.inventory !== null,
    });
  }

  /**
   * The batching path's evidence: one record per planned batch, in batch
   * order, once Phase B has decided them all, and the preflight inputs once
   * Phase A has passed. `durationMs` is read from the owner trace now.
   */
  screenBatchEvidence(): ScreenBatchEvidence {
    const settles = this.state.owner.trace().events.filter(event => event.event === 'settle' && event.batchId !== undefined);
    const screenBatches = this.batchRecords.map(record => {
      const durations = settles.filter(event => event.batchId === record.batchId).map(event => event.durationMs ?? 0);
      return { ...record, pairIds: [...record.pairIds], durationMs: durations.length === 0 ? null : durations.reduce((sum, value) => sum + value, 0) };
    });
    const preflight = this.batchPreflight ?? {
      batchesPlanned: null, pairsUnbatched: null, reservationsAfter: null, perCallReservationMicroUsd: null, nominalScheduleMs: null, scheduleAssumption: null,
    };
    return { screenBatches, ...preflight };
  }

  /**
   * Resolves once a started Phase B has decided every batch, and at once when
   * none started; never rejects. A run that ends mid-schedule returns from the
   * agent before Phase B does (the deadline race does not wait for it), while
   * the owner's fence aborts every attempt; awaiting this before
   * `screenBatchEvidence()` lets the evidence list every batch's outcome.
   */
  screenBatchesSettled(): Promise<void> {
    return this.batchScreening.then((): void => undefined);
  }

  observations(): readonly Observation[] {
    return Object.freeze(this.observationLog.map(item => Object.freeze({ ...item })));
  }

  /** The immutable value behind an observation, kept for later revalidation. The packet observation resolves to the packet. */
  observedValue(sha256: string): unknown {
    return this.observedValues.get(sha256);
  }

  /**
   * Record something shown to the model or tools. Deduplicated by kind and
   * digest; false when the run's observation cap is full. Stop the owner here
   * as well, so even a caller ignoring refusal cannot keep the run active.
   * The caller must not show the refused value.
   */
  observe(kind: ObservationKind, value: unknown, digest?: string): boolean {
    if (!this.state.owner.isActive(this.state.generation)) return false;
    let snapshot: unknown;
    let sha256: string;
    try {
      snapshot = kind === 'packet' ? this.state.packet : deepFreeze(canonicalCopy(value));
      sha256 = kind === 'packet' ? this.state.packetSha256 : contentDigest(snapshot);
    } catch (error) {
      if (!(error instanceof CanonicalJsonError)) throw error;
      this.state.owner.fail('invalid_output');
      return false;
    }
    if (digest !== undefined && digest !== sha256) {
      this.state.owner.fail('invalid_output');
      return false;
    }
    if (this.observationLog.some(item => item.kind === kind && item.sha256 === sha256)) return true;
    if (this.observationLog.length >= this.maxObservations) {
      this.state.owner.fail('budget_exhausted');
      return false;
    }
    this.observationLog.push({ observationId: `o${String(this.observationLog.length + 1).padStart(2, '0')}`, kind, sha256 });
    this.observedValues.set(sha256, snapshot);
    return true;
  }

  /** Validate, reserve and run one model-requested tool call. */
  async dispatch(request: unknown): Promise<ToolOutcome> {
    const { owner, generation } = this.state;
    const grant = owner.liveLimits === undefined ? undefined : owner.reserveLiveToolCall();
    if (grant === null) return { status: 'fenced', tool: null };
    const parsedRequest = RequestSchema.safeParse(request);
    if (!parsedRequest.success) return this.rejected(null, 'malformed_request', issuesOf(parsedRequest.error), parsedRequest.error.issues.length - L.structural.maxReportedIssues);
    const { tool: name, arguments: args } = parsedRequest.data;
    if (!TOOL_NAMES.has(name)) return this.rejected(null, 'unknown_tool');
    const tool = name as DiscoveryToolName;
    const parsed = ARGUMENTS[tool].safeParse(args);
    if (!parsed.success) return this.rejected(tool, 'invalid_arguments', issuesOf(parsed.error), parsed.error.issues.length - L.structural.maxReportedIssues);
    let argsSnapshot: Record<string, unknown>;
    try {
      // The candidates/proposals fields use z.unknown(); Zod preserves their
      // aliases. In particular, proposals can wait on the admission queue.
      argsSnapshot = canonicalCopy(parsed.data) as Record<string, unknown>;
    } catch (error) {
      if (!(error instanceof CanonicalJsonError)) throw error;
      return this.rejected(tool, 'invalid_arguments');
    }
    const dispatch = () => this.dispatchValidated(tool, argsSnapshot, grant);
    if (tool !== 'propose') return dispatch();
    if (!owner.isActive(generation) || owner.snapshot().status !== 'running') return this.rejected(tool, 'run_not_active');
    // The next proposal must see the previous admitted batch's validation result
    // before checking the replacement allowance or reserving a tool-call slot.
    const result = this.proposalAdmission.then((): Promise<ToolOutcome> | ToolOutcome =>
      owner.isActive(generation) ? dispatch() : { status: 'fenced', tool });
    this.proposalAdmission = result.then((): void => undefined, (): void => undefined);
    return result;
  }

  private async dispatchValidated(tool: DiscoveryToolName, toolArgs: Record<string, unknown>, grant: ToolCallGrant | undefined): Promise<ToolOutcome> {
    const { owner, generation } = this.state;
    if (!owner.isActive(generation) || owner.snapshot().status !== 'running') return this.rejected(tool, 'run_not_active');

    // Batching mode alone prepares screen_pairs asynchronously (design section 4.3, Phase A); every other case is unchanged.
    const prepared = tool === 'screen_pairs' && typeof toolArgs.cursor !== 'string' && this.batchingActive()
      ? await this.prepareScreenBatch(toolArgs as z.infer<typeof ScreenPairsArgs>)
      : this.prepare(tool, toolArgs);
    if (!owner.isActive(generation)) {
      if (prepared.ok) prepared.release?.();
      return { status: 'fenced', tool };
    }
    if (prepared.ok === false) return this.rejected(tool, prepared.code, prepared.issues ?? [], prepared.issuesOmitted);

    let started = false;
    let outcome: DispatchOutcome<Page>;
    const request: DispatchRequest = { resource: 'tool_call', toolName: tool, input: toolArgs };
    const run: AttemptOperation<Page> = async context => {
      started = true;
      const listing = await prepared.run(context);
      if (!owner.isActive(generation)) return { kind: 'failure', code: 'cancelled' };
      return { kind: 'ok', value: this.paginate(tool, listing) };
    };
    try {
      outcome = grant === undefined ? await owner.dispatch(request, run) : await owner.dispatchAdmittedTool(grant, request, run);
    } finally {
      // Admission claims serialize concurrent preparation, but a refused dispatch owns no host state.
      if (!started) prepared.release?.();
    }
    if (outcome.status === 'denied') return this.observedOutcome({ status: 'denied', tool, reason: outcome.reason });
    if (outcome.status === 'fenced') return { status: 'fenced', tool };
    if (outcome.status === 'failed') return this.observedOutcome({ status: 'failed', tool, code: outcome.code });
    if (!owner.isActive(generation)) return { status: 'fenced', tool };
    const valid = PAGE_SCHEMAS[tool].safeParse(outcome.value);
    if (!valid.success || !fitsPage(outcome.value)) return this.observedOutcome({ status: 'failed', tool, code: 'invalid_tool_output' });
    const page = deepFreeze(outcome.value);
    if (tool === 'read_passage') this.expose(page);
    const result: ToolOutcome = { status: 'ok', tool, page, outputSha256: outcome.outputSha256 };
    if (!this.observe('tool_result', toolResponse(result))) {
      owner.fail('budget_exhausted');
      return { status: 'fenced', tool };
    }
    return result;
  }

  /** The complete host-built review bundle. Nothing in it is model-supplied except validated candidates and proposals. */
  assembleBundle(mode: ReviewBundle['mode']): ReviewBundle {
    const pairs = this.inventory?.screenable ?? [];
    const screens = pairs.flatMap(pair => this.screens.has(pair.pairId) ? [this.screens.get(pair.pairId)!] : []);
    const screened = screens.filter(screen => screen.availability === 'available').length;
    const eligible = this.inventory?.eligiblePairs ?? 0;
    const unavailable = this.state.packet.sources.filter(source => source.extraction.passages.length === 0).length;
    return {
      format: 'blueprint-discovery-review',
      schemaVersion: 1,
      runId: this.runId,
      packetSha256: this.state.packetSha256,
      mode,
      candidates: this.candidates ?? [],
      retrieval: { eligiblePairs: eligible, overflow: this.inventory?.overflow.map(item => ({ ...item, firstPassage: { ...item.firstPassage } })) ?? [] },
      pairs: pairs.map(pair => ({ ...pair })),
      proposals: this.proposals ?? [],
      screens: screens.map(screen => ({ ...screen, distribution: screen.distribution === null ? null : { ...screen.distribution } })),
      coverage: {
        sourcesTotal: this.state.packet.sources.length,
        sourcesUnavailable: unavailable,
        eligiblePairs: eligible,
        screenedPairs: screened,
        unscreenedPairs: eligible - screened,
        ...lexicalTopicCoverage(this.state.packet, this.exposed),
      },
      observedInputs: this.observationLog.map(item => ({ ...item })),
      billingMode: this.billingMode,
    };
  }

  /** True when `bundle` is exactly the host's own assembly for `mode` and fits the 256 KiB bundle bound. */
  matchesHostBundle(bundle: unknown, mode: ReviewBundle['mode']): boolean {
    try {
      return canonicalJsonByteLength(bundle, MAX_BUNDLE_BYTES) > 0 && contentDigest(bundle) === contentDigest(this.assembleBundle(mode));
    } catch (error) {
      if (error instanceof CanonicalJsonError) return false;
      throw error;
    }
  }

  private rejected(tool: DiscoveryToolName | null, code: ToolRejectionCode, issues: ContractIssue[] = [], issuesOmitted = 0): ToolOutcome {
    return this.observedOutcome({ status: 'rejected', tool, code, issues, ...(issuesOmitted > 0 ? { issuesOmitted } : {}) });
  }

  private observedOutcome(outcome: ToolOutcome & { tool: DiscoveryToolName | null }): ToolOutcome {
    // Terminal responses do not resume discovery publication. Every active
    // error response, including a pre-dispatch rejection, needs the same gate.
    if (!this.state.owner.isActive(this.state.generation)) return outcome;
    return this.observe('tool_result', toolResponse(outcome)) ? outcome : { status: 'fenced', tool: outcome.tool };
  }

  private expose(page: ToolPage): void {
    const sourceId = (page.header as { sourceId: string }).sourceId;
    for (const item of page.items as { passageId: string }[]) this.exposed.add(passageKey(sourceId, item.passageId));
  }

  // -------------------------------------------------------------------------
  // Preparation: every rejection happens here, before a slot is reserved.

  private prepare(tool: DiscoveryToolName, args: Record<string, unknown>): Prepared {
    if (typeof args.cursor === 'string') {
      const cursor = args.cursor;
      const snapshot = this.cursors.get(cursor);
      if (!snapshot || snapshot.tool !== tool) return reject('invalid_cursor');
      this.cursors.delete(cursor);
      return {
        ok: true,
        release: () => { this.cursors.set(cursor, snapshot); },
        run: async () => ({ header: snapshot.header, items: snapshot.items }),
      };
    }
    switch (tool) {
      case 'inventory': return { ok: true, run: async () => this.listInventory() };
      case 'read_passage': return this.prepareReadPassage(args as z.infer<typeof ReadPassageArgs>);
      case 'read_cells': return this.prepareReadCells(args as z.infer<typeof ReadCellsArgs>);
      case 'profile_columns': return this.prepareProfile(args as z.infer<typeof ProfileColumnsArgs>);
      case 'retrieve_pairs': return this.prepareRetrieve(args as z.infer<typeof RetrievePairsArgs>);
      case 'screen_pairs': return this.prepareScreen(args as z.infer<typeof ScreenPairsArgs>);
      case 'propose': return this.preparePropose(args as z.infer<typeof ProposeArgs>);
      case 'validate_scratch': return { ok: true, run: async () => this.listScratch((args as z.infer<typeof ValidateScratchArgs>).proposalIds) };
      case 'review_bundle': return { ok: true, run: async () => this.listBundle() };
    }
  }

  private source(sourceId: string): Source | undefined {
    return this.state.packet.sources.find(item => item.sourceId === sourceId);
  }

  private listInventory(): Listing {
    const { packet } = this.state;
    const items = packet.sources.map(source => ({
      id: source.sourceId,
      value: {
        sourceId: source.sourceId,
        displayName: source.displayName,
        format: source.format,
        declared: source.declared,
        originalSha256: source.originalSha256,
        extractionSha256: source.extractionSha256,
        unavailable: source.extraction.passages.length === 0,
        passages: source.extraction.passages.map(passage => ({ passageId: passage.passageId, eligibleForScreening: passage.eligibleForScreening, chars: passage.text.length })),
        gaps: source.extraction.gaps.map(gap => ({ code: gap.code, anchor: gap.anchor })),
        sheets: source.extraction.inventory.sheets,
        hiddenSheets: source.extraction.inventory.hiddenSheets,
        pages: source.extraction.inventory.pages,
      },
    }));
    return {
      header: {
        ...boundedHeaderList('requiredTopics', packet.requiredTopics),
        sourcesTotal: packet.sources.length,
        sourcesUnavailable: packet.sources.filter(source => source.extraction.passages.length === 0).length,
      },
      items,
    };
  }

  private prepareReadPassage(args: z.infer<typeof ReadPassageArgs>): Prepared {
    const source = this.source(args.sourceId);
    if (!source) return reject('unknown_source');
    const passages = source.extraction.passages;
    const index = passages.findIndex(passage => passage.passageId === args.passageId);
    if (index === -1) return reject('unknown_passage');
    return {
      ok: true,
      run: async () => {
        const primary = passages[index];
        const ordered: { role: 'primary' | 'context' | 'adjacent'; passage: typeof primary }[] = [{ role: 'primary', passage: primary }];
        const seen = new Set([primary.passageId]);
        const add = (role: 'context' | 'adjacent', passage: typeof primary | undefined) => {
          if (passage && !seen.has(passage.passageId)) {
            seen.add(passage.passageId);
            ordered.push({ role, passage });
          }
        };
        for (const id of primary.contextPassageIds) add('context', passages.find(passage => passage.passageId === id));
        for (let step = 1; step <= args.adjacentContext; step += 1) {
          add('adjacent', passages[index - step]);
          add('adjacent', passages[index + step]);
        }
        return {
          header: { sourceId: source.sourceId, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256 },
          items: ordered.map(({ role, passage }) => ({
            id: passageKey(source.sourceId, passage.passageId),
            value: {
              role,
              passageId: passage.passageId,
              anchor: passage.anchor,
              text: passage.text,
              eligibleForScreening: passage.eligibleForScreening,
              contextPassageIds: passage.contextPassageIds,
              gaps: gapsFor(source, passage.anchor),
            },
          })),
        };
      },
    };
  }

  private prepareReadCells(args: z.infer<typeof ReadCellsArgs>): Prepared {
    const source = this.source(args.sourceId);
    if (!source) return reject('unknown_source');
    if (source.format !== 'xlsx' && source.format !== 'csv') return reject('not_spreadsheet');
    const anchor = args.anchor as Anchor;
    const range = cellRange(source, anchor);
    if ('code' in range) return reject(range.code);
    const index = new Map(source.extraction.cells.filter(cell => cell.sheet === range.sheet).map(cell => [`${cell.row}:${cell.column}`, cell]));
    const withheld = withheldCells(source);
    const header = (column: number) => {
      const cell = index.get(`1:${column}`);
      return cell === undefined || withheld(cell) ? null : cell.text;
    };
    return {
      ok: true,
      run: async () => {
        const items: { id: string; value: unknown }[] = [];
        for (let row = range.firstRow; row <= range.lastRow; row += 1) {
          for (let column = range.firstColumn; column <= range.lastColumn; column += 1) {
            const address = source.format === 'csv' ? formatR1C1(row, column) : formatA1(row, column);
            const cell = index.get(`${row}:${column}`);
            const status = cell === undefined ? 'missing' : withheld(cell) ? 'withheld_hidden' : 'present';
            items.push({
              id: address,
              value: { address, row, column, status, header: header(column), cell: status === 'present' ? cellView(cell!) : null },
            });
          }
        }
        return { header: { sourceId: source.sourceId, anchor, extractionSha256: source.extractionSha256, ...boundedHeaderList('gaps', gapsFor(source, anchor)) }, items };
      },
    };
  }

  private prepareProfile(args: z.infer<typeof ProfileColumnsArgs>): Prepared {
    const source = this.source(args.sourceId);
    if (!source) return reject('unknown_source');
    if (source.format !== 'xlsx' && source.format !== 'csv') return reject('not_spreadsheet');
    const sheets = source.format === 'csv' ? 1 : source.extraction.inventory.sheets.length;
    if (args.sheet > sheets) return reject('sheet_out_of_range');
    if (source.extraction.inventory.hiddenSheets.includes(args.sheet)) return reject('hidden_content_excluded');
    return { ok: true, run: async () => profile(source, args.sheet, args.columns) };
  }

  private prepareRetrieve(args: z.infer<typeof RetrievePairsArgs>): Prepared {
    if (this.retrievalReserved) return reject('already_retrieved');
    const validated = validateCandidates(this.state.packet, args.candidates);
    if (validated.ok === false) return reject('invalid_candidates', validated.issues, validated.issuesOmitted);
    const { candidates } = validated;
    // Reserve before owner.dispatch's first await, so pair IDs cannot be rebound by a concurrent call.
    this.retrievalReserved = true;
    return {
      ok: true,
      release: () => { this.retrievalReserved = false; },
      run: async () => {
        const inventory = enumeratePairs(this.state.packet, candidates);
        this.candidates = candidates;
        this.inventory = inventory;
        return {
          header: { eligiblePairs: inventory.eligiblePairs, screenablePairs: inventory.screenable.length, overflow: inventory.overflow },
          items: inventory.screenable.map(pair => ({ id: pair.pairId, value: pair })),
        };
      },
    };
  }

  /** Check the whole set before optionally claiming it, synchronously, for either screening path. */
  private screenChecks(args: z.infer<typeof ScreenPairsArgs>, reserve = false): Extract<Prepared, { ok: false }> | { ok: true; byId: Map<string, PairRecord>; claims: Map<string, string> } {
    const inventory = this.inventory;
    if (inventory === null || this.candidates === null) return { ok: false, code: 'not_retrieved', issues: [] };
    const byId = new Map(inventory.screenable.map(pair => [pair.pairId, pair]));
    const unknown = args.pairIds.findIndex(id => !byId.has(id));
    if (unknown !== -1) return { ok: false, code: 'unknown_pair', issues: [{ path: `pairIds.${unknown}`, code: 'unknown_pair' }] };
    const repeated = args.pairIds.findIndex(id => this.requestedPairs.has(id));
    if (repeated !== -1) return { ok: false, code: 'pair_already_requested', issues: [{ path: `pairIds.${repeated}`, code: 'pair_already_requested' }] };
    if (reserve) for (const id of args.pairIds) this.requestedPairs.add(id);
    return { ok: true, byId, claims: new Map(this.candidates.map(candidate => [candidate.candidateId, candidate.text])) };
  }

  private releasePairs(pairIds: readonly string[]): void {
    for (const id of pairIds) this.requestedPairs.delete(id);
  }

  private reserveScreens(pairIds: readonly string[]) {
    try {
      return this.state.owner.reserveScreens(pairIds);
    } catch (error) {
      // The owner refuses the whole set before charging it; release the host's matching claims too.
      this.releasePairs(pairIds);
      throw error;
    }
  }

  private prepareScreen(args: z.infer<typeof ScreenPairsArgs>): Prepared {
    const checked = this.screenChecks(args, true);
    if (checked.ok === false) return checked;
    const { byId, claims } = checked;
    return {
      ok: true,
      release: () => this.releasePairs(args.pairIds),
      run: async () => {
        const { owner } = this.state;
        const modelId = this.screener.modelId;
        const binding: RunBinding = { runId: owner.runId, packetSha256: owner.packetSha256 };
        const reservation = this.reserveScreens(args.pairIds);
        const settled = await Promise.all(reservation.granted.map(async grant => {
          const pair = byId.get(grant.pairId)!;
          const claim = claims.get(pair.candidateId)!;
          const input = buildScreenInput(this.state.packet, pair, claim);
          const request = { pairIds: [pair.pairId], modelId };
          if (this.screener.projectionPolicy === 'l1' && !withinL1ProjectionLimit(input)) return unavailableScreens(request, 'projection_limit')[0];
          const screener = this.screener;
          const outcome = await dispatchPrepared(
            screener.prepare ? () => screener.prepare!(input, binding) : undefined,
            context => screener.screen(input, context),
            operation => owner.dispatchScreen(grant, input, operation),
          );
          if (!owner.isActive(this.state.generation)) return unavailableScreens(request, 'run_ended')[0];
          if (outcome.status === 'unprepared') return unavailableScreens(request, outcome.reason === 'spend_denied' ? 'spend_denied' : 'dispatch_failed')[0];
          if (outcome.status === 'close_failed') return unavailableScreens(request, 'dispatch_failed')[0];
          if (outcome.status === 'ok') return applyScreenPolicy(validateScreenResponse(request, outcome.value)[0], screenPolicy(this.state.packet, pair));
          const reason = outcome.status === 'failed' ? 'dispatch_failed' : outcome.status === 'denied' ? 'screen_budget_exhausted' : 'run_ended';
          return unavailableScreens(request, reason)[0];
        }));
        const skipped = reservation.unscreened.map(item => unavailableScreens({ pairIds: [item.pairId], modelId }, 'screen_budget_exhausted')[0]);
        const results = [...settled, ...skipped].sort((left, right) => left.pairId.localeCompare(right.pairId));
        if (owner.isActive(this.state.generation)) {
          for (const result of results) this.screens.set(result.pairId, result);
        }
        const available = results.filter(result => result.availability === 'available').length;
        return {
          header: { requested: args.pairIds.length, available, unavailable: results.length - available },
          items: results.map(result => ({ id: result.pairId, value: result })),
        };
      },
    };
  }

  /** True when the host option asks for batching and the screener implements all three batch members. */
  private batchingActive(): boolean {
    const { screener } = this;
    return this.screenBatching === 'fixed_pipeline' && typeof screener.planBatches === 'function'
      && typeof screener.affordBatches === 'function' && typeof screener.prepareBatch === 'function';
  }

  /**
   * Phase A of batched screening (design section 4.3): every check that can
   * refuse the call, in this order, before anything is reserved. A rejection
   * here takes no tool-call slot, no screen slot and no money. The returned
   * run is Phase B, which the owner starts after it reserves the tool-call
   * slot.
   */
  private async prepareScreenBatch(args: z.infer<typeof ScreenPairsArgs>): Promise<Prepared> {
    const { owner, generation, packet } = this.state;
    const { pairIds } = args;
    const issue = (code: string): ContractIssue[] => [{ path: 'pairIds', code }];
    // A1: the per-pair path's checks.
    const checked = this.screenChecks(args);
    if (checked.ok === false) return checked;
    const { byId, claims } = checked;
    // A2: exactly the screenable set, in host order.
    const screenable = this.screenablePairIds();
    if (pairIds.length !== screenable.length || pairIds.some((id, index) => id !== screenable[index])) {
      return reject('invalid_arguments', issue('batch_requires_screenable_set'));
    }
    // A3: a first-attempt slot for every requested pair.
    if (owner.snapshot().budget.remaining.screens < pairIds.length) return reject('screen_schedule_unaffordable', issue('screen_slots_insufficient'));
    // A4: each pair's canonical projection; one over the 4 KiB gate joins no batch.
    const inputs = new Map(pairIds.map(pairId => {
      const pair = byId.get(pairId)!;
      return [pairId, buildScreenInput(packet, pair, claims.get(pair.candidateId)!)] as const;
    }));
    const inBound = pairIds.filter(pairId => withinL1ProjectionLimit(inputs.get(pairId)!));
    // A5: always plan, even with no in-bound pair, and accept only a plan that partitions the in-bound pairs in order.
    const binding: RunBinding = { runId: owner.runId, packetSha256: owner.packetSha256 };
    // An adapter throw here, or on reading its answer, is refused like a malformed answer: nothing is reserved yet.
    let plan: CheckedPlan;
    try {
      plan = checkedPlan(this.screener.planBatches!(inBound.map(pairId => inputs.get(pairId)!), binding), inBound);
    } catch {
      plan = { ok: false, code: 'policy' };
    }
    if (plan.ok === false) return reject('screen_plan_refused', issue(plan.code));
    // A6: always, including zero batches: the batches plus turn 2 and one replacement turn must fit the cap and the ledger.
    const reservationsAfter = 1 + L.proposals.maxReplacementRequests;
    let unaffordable: string | null;
    try {
      const afford: unknown = await this.screener.affordBatches!(reservationsAfter);
      unaffordable = (afford as { ok?: unknown } | null)?.ok === true ? null : affordabilityCode(afford);
    } catch {
      unaffordable = 'ledger_unavailable';
    }
    if (!owner.isActive(generation)) return reject('run_not_active');
    if (unaffordable !== null) return reject('screen_schedule_unaffordable', issue(unaffordable));
    // A7: the nominal schedule (timeouts as durations, no retries, concurrency 2), against the time left after A6's await.
    const nominalScheduleMs = Math.ceil(plan.batches.length / L.screening.concurrency) * L.run.screenCallMs + reservationsAfter * L.run.llmCallMs;
    if (nominalScheduleMs > owner.remainingMs()) return reject('screen_schedule_over_deadline', issue('nominal_schedule'));
    // A8: A6 awaited, so the run may have paused/ended or another request may have claimed pairs.
    if (!owner.isActive(generation) || owner.snapshot().status !== 'running') return reject('run_not_active');
    if (owner.snapshot().budget.remaining.screens < pairIds.length) return reject('screen_schedule_unaffordable', issue('screen_slots_insufficient'));
    const claimed = this.screenChecks(args, true);
    if (claimed.ok === false) return claimed;
    const unbatched = new Set([...pairIds.filter(pairId => !inBound.includes(pairId)), ...plan.oversizePairIds]);
    const preflight: Omit<ScreenBatchEvidence, 'screenBatches'> = {
      batchesPlanned: plan.batches.length,
      pairsUnbatched: unbatched.size,
      reservationsAfter,
      perCallReservationMicroUsd: plan.perBatchReservationMicroUsd,
      nominalScheduleMs,
      scheduleAssumption: 'nominal_timeout_no_retry_c2',
    };
    return {
      ok: true,
      release: () => this.releasePairs(pairIds),
      run: async () => {
        this.batchPreflight = preflight;
        const running = this.runScreenBatches(pairIds, byId, inputs, unbatched, plan.batches, binding);
        this.batchScreening = running.catch((): void => undefined);
        return running;
      },
    };
  }

  /**
   * Phase B (design sections 4.3 and 4.4). B1 reserves a first-attempt slot
   * for every requested pair; B2 prepares every batch, in order, before any
   * send; B3 dispatches each batch on its grants and maps its outcome onto
   * all of its pairs, then applies the per-pair formula-cache policy to an
   * accepted answer. A B1 or B2 failure sends nothing.
   */
  private async runScreenBatches(
    pairIds: readonly string[],
    byId: ReadonlyMap<string, PairRecord>,
    inputs: ReadonlyMap<string, DeepReadonly<ScreenInput>>,
    unbatched: ReadonlySet<string>,
    batches: readonly ScreenBatchPlanEntry[],
    binding: RunBinding,
  ): Promise<Listing> {
    const { owner, packet } = this.state;
    const modelId = this.screener.modelId;
    const results = new Map<string, ScreenResult>();
    const setAll = (ids: readonly string[], reason: ScreenReason) => {
      if (ids.length === 0) return;
      for (const result of unavailableScreens({ pairIds: [...ids], modelId }, reason)) results.set(result.pairId, result);
    };
    const record = (batch: ScreenBatchPlanEntry, attempts: number, outcome: ScreenBatchRecord['outcome'], reason: ScreenReason | null) => ({
      batchId: batch.batchId, pairIds: [...batch.pairIds], requestBytes: batch.requestBytes, byteEstimateTokens: batch.byteEstimateTokens,
      requestSha256: batch.requestSha256, attempts, outcome, reason,
    });
    const finish = (records: Omit<ScreenBatchRecord, 'durationMs'>[]): Listing => {
      // Settlement evidence survives the fence; screen labels must not.
      this.batchRecords.push(...records);
      const ordered = pairIds.map(id => results.get(id)!).sort((left, right) => left.pairId.localeCompare(right.pairId));
      if (owner.isActive(this.state.generation)) {
        for (const result of ordered) this.screens.set(result.pairId, result);
      }
      const available = ordered.filter(result => result.availability === 'available').length;
      return {
        header: { requested: pairIds.length, available, unavailable: ordered.length - available },
        items: ordered.map(result => ({ id: result.pairId, value: result })),
      };
    };
    setAll([...unbatched], 'projection_limit');

    // B1: every requested pair's slot; pair claims already exclude concurrent host requests.
    const reservation = this.reserveScreens(pairIds);
    if (reservation.granted.length !== pairIds.length) {
      const granted = new Set(reservation.granted.map(grant => grant.pairId));
      setAll(pairIds.filter(id => granted.has(id)), 'dispatch_failed');
      setAll(pairIds.filter(id => !granted.has(id)), 'screen_budget_exhausted');
      return finish(batches.map(batch => record(batch, 0, 'not_dispatched', null)));
    }
    const grants = new Map(reservation.granted.map(grant => [grant.pairId, grant]));

    // B2: one reservation per batch, all before the first send. On a refusal or throw, close the earlier ones unsent.
    const prepared: Extract<PreparedDispatch<unknown>, { ok: true }>[] = [];
    let refusal: 'spend_denied' | 'dispatch_failed' | 'run_ended' | null = null;
    for (const batch of batches) {
      let result: PreparedDispatch<unknown>;
      try {
        result = await this.screener.prepareBatch!(batch.batchId, binding);
      } catch {
        refusal = owner.isActive(this.state.generation) ? 'dispatch_failed' : 'run_ended';
        break;
      }
      if (!owner.isActive(this.state.generation)) {
        // Retain only a successful reservation so it can be closed, then stop preparing.
        if (typeof result === 'object' && result !== null && result.ok === true) prepared.push(result);
        refusal = 'run_ended';
        break;
      }
      if (typeof result !== 'object' || result === null || result.ok !== true) {
        refusal = (result as { code?: unknown } | null)?.code === 'spend_denied' ? 'spend_denied' : 'dispatch_failed';
        break;
      }
      prepared.push(result);
    }
    if (refusal !== null) {
      const closeFailed = new Set<number>();
      for (const [index, item] of prepared.entries()) {
        try {
          await item.close();
        } catch {
          closeFailed.add(index);
        }
      }
      return finish(batches.map((batch, index) => {
        const reason = !owner.isActive(this.state.generation) ? 'run_ended' : closeFailed.has(index) ? 'dispatch_failed' : refusal!;
        setAll(batch.pairIds, reason);
        return record(batch, 0, 'not_dispatched', reason);
      }));
    }

    // B3: dispatch every batch on its prepaid grants; the owner bounds concurrency and retries.
    const records = await Promise.all(batches.map(async (batch, index) => {
      let observed: DispatchOutcome<unknown> | null = null;
      const outcome = await dispatchWithPrepared(prepared[index], operation => owner.dispatchScreenBatch(
        batch.pairIds.map(id => grants.get(id)!),
        { batchId: batch.batchId, pairIds: batch.pairIds, input: { pairs: batch.pairIds.map(id => inputs.get(id)!) }, bodySha256: batch.requestSha256 },
        operation,
      ).then(settled => (observed = settled)));
      const attempts = (observed as DispatchOutcome<unknown> | null)?.attempts ?? 0;
      const unsent = (reason: ScreenReason) => {
        setAll(batch.pairIds, reason);
        return record(batch, attempts, attempts === 0 ? 'not_dispatched' : 'failed', reason);
      };
      if (!owner.isActive(this.state.generation)) return unsent('run_ended');
      switch (outcome.status) {
        case 'close_failed': return unsent('dispatch_failed');
        case 'failed': return unsent('dispatch_failed');
        case 'denied': return unsent('screen_budget_exhausted');
        case 'fenced': return unsent('run_ended');
        case 'ok': break;
      }
      const request = { pairIds: [...batch.pairIds], modelId };
      const validated = validateScreenResponse(request, outcome.value);
      if (validated.every(result => result.availability === 'available')) {
        for (const result of validated) results.set(result.pairId, applyScreenPolicy(result, screenPolicy(packet, byId.get(result.pairId)!)));
        return record(batch, attempts, 'answer_accepted', null);
      }
      // The wire returns one uniform shape per batch; anything else is invalidated whole, never split.
      const uniform = validated.every(result => result.availability === 'invalid' && result.reason === validated[0].reason);
      const rejected = uniform ? validated : validateScreenResponse(request, null);
      for (const result of rejected) results.set(result.pairId, result);
      return record(batch, attempts, 'answer_rejected', rejected[0].reason);
    }));
    return finish(records);
  }

  private preparePropose(args: z.infer<typeof ProposeArgs>): Prepared {
    if (this.rejectedProposals > L.proposals.maxReplacementRequests) return reject('replacement_exhausted');
    return {
      ok: true,
      run: async () => {
        const validation = validateProposalBatch(this.state.packet, args.proposals);
        if (validation.ok === true) {
          this.proposals = validation.proposals;
          return { header: { accepted: true, proposalIds: validation.proposals.map(item => item.proposalId), issues: [], replacementsRemaining: this.replacementsRemaining() }, items: [] };
        }
        this.rejectedProposals += 1;
        return { header: { accepted: false, proposalIds: [], issues: validation.issues, ...(validation.issuesOmitted ? { issuesOmitted: validation.issuesOmitted } : {}), replacementsRemaining: this.replacementsRemaining() }, items: [] };
      },
    };
  }

  /** Replacement batches still allowed: one after the first rejection, none after the second. */
  private replacementsRemaining(): number {
    const max = L.proposals.maxReplacementRequests;
    return Math.min(max, Math.max(0, max + 1 - this.rejectedProposals));
  }

  private listScratch(proposalIds: readonly string[]): Listing {
    const scratch = this.proposals ?? [];
    return {
      header: { scratchPresent: this.proposals !== null },
      items: proposalIds.map(proposalId => {
        const proposal = scratch.find(item => item.proposalId === proposalId);
        const references = (proposal?.sourceRefs ?? []).map((ref, index) => {
          const resolved = resolveSourceRef(this.state.packet, ref);
          return resolved.status === 'located'
            ? { index, status: 'located' as const, quote: resolved.quote, reason: null as string | null }
            : { index, status: 'quote_not_located' as const, quote: null as string | null, reason: resolved.reason };
        });
        return { id: proposalId, value: { proposalId, present: proposal !== undefined, kind: proposal?.kind ?? null, references } };
      }),
    };
  }

  private listBundle(): Listing {
    const bundle = this.assembleBundle('tool_loop');
    const items: { id: string; value: unknown }[] = [
      { id: 'coverage', value: { section: 'coverage', id: 'coverage', value: bundle.coverage } },
      ...bundle.candidates.map(item => ({ id: item.candidateId, value: { section: 'candidate', id: item.candidateId, value: item } })),
      ...bundle.pairs.map(item => ({ id: item.pairId, value: { section: 'pair', id: item.pairId, value: item } })),
      ...bundle.proposals.map(item => ({ id: item.proposalId, value: { section: 'proposal', id: item.proposalId, value: item } })),
      ...bundle.screens.map(item => ({ id: `screen-${item.pairId}`, value: { section: 'screen', id: item.pairId, value: item } })),
    ];
    return { header: { runId: bundle.runId, packetSha256: bundle.packetSha256 }, items };
  }

  // -------------------------------------------------------------------------
  // Whole-item pagination within the 64 KiB tool-result bound.

  private paginate(tool: DiscoveryToolName, listing: Listing): Page {
    const page: Page = { tool, header: listing.header, items: [], withheld: [], remainingIds: [], nextCursor: null };
    const { items } = listing;
    const cellScope = tool === 'read_cells'
      ? `${listing.header.sourceId}:${(listing.header.anchor as { sheet?: number }).sheet ?? 1}:`
      : '';
    let index = 0;
    const probe = (extra: unknown[], from: number): Page => ({
      ...page,
      items: [...page.items, ...extra],
      remainingIds: items.slice(from).map(item => item.id),
      nextCursor: from < items.length ? 'cur-000' : null,
    });
    for (; index < items.length; index += 1) {
      const item = items[index];
      // IDs can name replaced proposals or changed bundle/read projections.
      const key = `${tool}:${cellScope}${item.id}:${contentDigest({ header: listing.header, value: item.value })}`;
      if (!this.withheldItems.has(key)) {
        if (fitsPage(probe([item.value], index + 1))) {
          page.items.push(item.value);
          continue;
        }
        // Match the page that a continuation would actually emit for this item.
        const alone: Page = { tool, header: listing.header, items: [item.value], withheld: [], remainingIds: items.slice(index + 1).map(next => next.id), nextCursor: index + 1 < items.length ? 'cur-000' : null };
        if (fitsPage(alone)) break;
        // Continuation metadata can be the only reason for refusal. Cache only
        // content that cannot fit even in a terminal request with this header.
        if (!fitsPage({ ...alone, remainingIds: [], nextCursor: null })) this.withheldItems.add(key);
      }
      const withheld = { id: item.id, reason: 'item_exceeds_tool_budget' as const };
      // A withholding record is larger than a remaining ID; it can require a
      // continuation too, including when the record came from the cache.
      if (!fitsPage({ ...probe([], index + 1), withheld: [...page.withheld, withheld] })) break;
      page.withheld.push(withheld);
    }
    const remaining = items.slice(index);
    if (remaining.length > 0) {
      this.cursorSeq += 1;
      const cursor = `cur-${String(this.cursorSeq).padStart(3, '0')}`;
      this.cursors.set(cursor, { tool, header: listing.header, items: remaining });
      page.remainingIds = remaining.map(item => item.id);
      page.nextCursor = cursor;
    }
    return page;
  }
}

type CheckedPlan =
  | { ok: true; batches: ScreenBatchPlanEntry[]; oversizePairIds: string[]; perBatchReservationMicroUsd: number }
  | { ok: false; code: 'policy' | 'unsupported_input' };

const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const sameList = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * The host's check of a session plan (plan interface decision 4), rebuilt
 * into host-owned copies: batch IDs exactly `batch-001`, `batch-002`, … in
 * order; 1 to `hostedBatchMaxPairs` pairs each; a digest and positive sizes;
 * and the batches plus `oversizePairIds` partition the in-bound pairs in
 * input order. A plan refusal keeps its closed code; anything else that is
 * not such a plan is `policy`.
 */
function checkedPlan(plan: unknown, inBound: readonly string[]): CheckedPlan {
  const policy = { ok: false as const, code: 'policy' as const };
  if (typeof plan !== 'object' || plan === null) return policy;
  const { ok, code, batches, oversizePairIds, perBatchReservationMicroUsd } = plan as Record<string, unknown>;
  if (ok === false) return { ok: false, code: code === 'unsupported_input' ? 'unsupported_input' : 'policy' };
  if (ok !== true || !Array.isArray(batches) || !Array.isArray(oversizePairIds)
    || batches.length > inBound.length || oversizePairIds.length > inBound.length
    || !positiveInteger(perBatchReservationMicroUsd)) return policy;
  const copied: ScreenBatchPlanEntry[] = [];
  for (const [index, entry] of batches.entries()) {
    if (typeof entry !== 'object' || entry === null) return policy;
    const { batchId, pairIds, requestBytes, byteEstimateTokens, requestSha256 } = entry as Record<string, unknown>;
    if (batchId !== `batch-${String(index + 1).padStart(3, '0')}` || !Array.isArray(pairIds)
      || pairIds.length < 1 || pairIds.length > L.screening.hostedBatchMaxPairs || !pairIds.every(id => typeof id === 'string')
      || !positiveInteger(requestBytes) || !positiveInteger(byteEstimateTokens) || !Sha256Schema.safeParse(requestSha256).success) {
      return policy;
    }
    copied.push({ batchId, pairIds: [...pairIds as string[]], requestBytes, byteEstimateTokens, requestSha256: requestSha256 as string });
  }
  const oversize = [...oversizePairIds];
  if (!oversize.every(id => typeof id === 'string')) return policy;
  const oversizeSet = new Set(oversize as string[]);
  if (oversizeSet.size !== oversize.length
    || !sameList(oversize as string[], inBound.filter(id => oversizeSet.has(id)))
    || !sameList(copied.flatMap(entry => entry.pairIds), inBound.filter(id => !oversizeSet.has(id)))) {
    return policy;
  }
  return { ok: true, batches: copied, oversizePairIds: oversize as string[], perBatchReservationMicroUsd };
}

const AFFORDABILITY_CODES: ReadonlySet<unknown> = new Set(['session_stopped', 'session_cap', 'ledger_balance', 'ledger_unavailable']);

/** The refusal's closed code; an answer outside the adapter contract fails closed as an unreadable ledger. */
function affordabilityCode(answer: unknown): string {
  const code = (answer as { code?: unknown } | null)?.code;
  return typeof code === 'string' && AFFORDABILITY_CODES.has(code) ? code : 'ledger_unavailable';
}

function fitsPage(page: unknown): boolean {
  try {
    canonicalJsonByteLength(page, T.maxResultBytes);
    return true;
  } catch (error) {
    if (error instanceof CanonicalJsonError) return false;
    throw error;
  }
}

/** Exact JSON byte budget for a header list; retained entries are whole and ordered. */
function boundedHeaderList<Item>(key: string, values: readonly Item[]): Record<string, unknown> {
  const shown: Item[] = [];
  let bytes = 2; // array brackets
  for (const value of values) {
    const extra = canonicalJsonByteLength(value) + (shown.length === 0 ? 0 : 1);
    if (bytes + extra > MAX_HEADER_LIST_BYTES) break;
    shown.push(value);
    bytes += extra;
  }
  return { [key]: shown, ...(shown.length === values.length ? {} : { [`${key}Omitted`]: values.length - shown.length }) };
}

function gapsFor(source: Source, anchor: DeepReadonly<Anchor>) {
  return source.extraction.gaps.flatMap(gap => gap.anchor !== null && anchorsIntersect(gap.anchor, anchor) ? [{ code: gap.code, anchor: gap.anchor }] : []);
}

type CellRange = { sheet: number; firstRow: number; lastRow: number; firstColumn: number; lastColumn: number };

function cellRange(source: Source, anchor: Anchor): CellRange | { code: ToolRejectionCode } {
  let range: CellRange;
  if (anchor.kind === 'xlsx' && source.format === 'xlsx') {
    if (anchor.sheet > source.extraction.inventory.sheets.length) return { code: 'sheet_out_of_range' };
    if (source.extraction.inventory.hiddenSheets.includes(anchor.sheet)) return { code: 'hidden_content_excluded' };
    const first = parseA1(anchor.firstCell)!;
    const last = parseA1(anchor.lastCell)!;
    range = { sheet: anchor.sheet, firstRow: first.row, lastRow: last.row, firstColumn: first.column, lastColumn: last.column };
  } else if (anchor.kind === 'csv' && source.format === 'csv') {
    range = { sheet: 1, firstRow: anchor.row, lastRow: anchor.row, firstColumn: anchor.firstColumn, lastColumn: anchor.lastColumn };
  } else {
    return { code: 'anchor_kind_mismatch' };
  }
  const cells = (range.lastRow - range.firstRow + 1) * (range.lastColumn - range.firstColumn + 1);
  return cells > T.maxReadCells ? { code: 'range_too_large' } : range;
}

/**
 * Cells whose content is excluded from every model-facing projection:
 * hidden cells, merged followers holding a stored value (excluded, not
 * shown; section 5), and any cell inside an anchored
 * `hidden_content_excluded` gap. Such a cell's text never appears as a
 * value, a header or a duplicate-header match.
 */
function withheldCells(source: Source): (cell: DeepReadonly<Cell>) => boolean {
  const excluded = createCellExclusionIndex(source.extraction);
  return cell => excluded(cell)
    || (cell.mergedMaster !== null && (cell.rawValue !== null || cell.formula !== null || cell.cachedValue !== null));
}

function cellView(cell: DeepReadonly<Cell>) {
  return {
    rawType: cell.rawType,
    rawValue: cell.rawValue,
    text: cell.text,
    displayText: cell.displayText,
    numberFormat: cell.numberFormat,
    formula: cell.formula,
    formulaKind: cell.formulaKind,
    formulaMaster: cell.formulaMaster,
    cachedValue: cell.cachedValue,
    cacheFreshness: cell.formulaKind === 'none' ? null : 'unknown' as const,
    dateSystem: cell.dateSystem,
    mergedMaster: cell.mergedMaster,
  };
}

const LEXICAL = [
  ['leadingZeroDigits', /^0[0-9]+$/],
  ['digits', /^[0-9]+$/],
  ['decimal', /^-?[0-9]+\.[0-9]+$/],
  ['slashDate', /^[0-9]{1,2}\/[0-9]{1,2}\/[0-9]{2,4}$/],
  ['alphabetic', /^[\p{L} ]+$/u],
] as const;

/**
 * Exact lexical counts over visible data rows; no inferred accuracy or type
 * guess. Withheld cells are counted apart from missing ones and contribute
 * nothing else; only visible header cells name a column or match a
 * duplicate. The sheet is indexed by position once (first cell wins, as a
 * scan would find it): an unindexed lookup per row and column costs seconds
 * of synchronous work at the 50,000-cell workbook bound.
 */
function profile(source: Source, sheet: number, columns: readonly number[]): Listing {
  const withheldCell = withheldCells(source);
  const positionKey = (row: number, column: number) => row * (L.spreadsheet.maxColumns + 1) + column;
  const byPosition = new Map<number, { cell: DeepReadonly<Cell>; withheld: boolean }>();
  const rows = new Set<number>();
  const headerCells: DeepReadonly<Cell>[] = [];
  for (const cell of source.extraction.cells) {
    if (cell.sheet !== sheet) continue;
    const withheld = withheldCell(cell);
    const key = positionKey(cell.row, cell.column);
    if (!byPosition.has(key)) byPosition.set(key, { cell, withheld });
    if (withheld) continue;
    if (cell.row > 1) rows.add(cell.row);
    else if (cell.row === 1) headerCells.push(cell);
  }
  const items = columns.map(column => {
    const header = headerCells.find(cell => cell.column === column)?.text ?? null;
    const patterns = { digits: 0, leadingZeroDigits: 0, decimal: 0, slashDate: 0, alphabetic: 0, other: 0 };
    let nonempty = 0;
    let empty = 0;
    let withheld = 0;
    let formulaCells = 0;
    let ambiguousDate = false;
    const distinct = new Set<string>();
    for (const row of rows) {
      const entry = byPosition.get(positionKey(row, column));
      if (entry === undefined) continue;
      const { cell } = entry;
      if (entry.withheld) {
        withheld += 1;
        continue;
      }
      if (cell.mergedMaster !== null) continue;
      if (cell.formulaKind !== 'none') formulaCells += 1;
      const text = cell.text ?? '';
      if (text === '') {
        empty += 1;
        continue;
      }
      nonempty += 1;
      distinct.add(text);
      const match = LEXICAL.find(([, pattern]) => pattern.test(text));
      patterns[match ? match[0] : 'other'] += 1;
      if (match?.[0] === 'slashDate') {
        const [first, second] = text.split('/').map(Number);
        if (first <= 12 && second <= 12 && first !== second) ambiguousDate = true;
      }
    }
    const present = nonempty + empty + withheld;
    const kinds = Object.values(patterns).filter(value => value > 0).length;
    const ambiguity = [
      ...(patterns.leadingZeroDigits > 0 ? ['leading_zero_identifiers' as const] : []),
      ...(ambiguousDate ? ['day_month_order_unknown' as const] : []),
      ...(kinds > 1 ? ['mixed_lexical_types' as const] : []),
      ...(formulaCells > 0 ? ['formula_cache_unverified' as const] : []),
      ...(header !== null && header !== '' && headerCells.filter(cell => cell.text === header).length > 1 ? ['duplicate_header' as const] : []),
    ];
    return {
      id: String(column),
      value: { column, header, nonempty, empty, missing: rows.size - present, withheld, distinct: distinct.size, formulaCells, patterns, ambiguity },
    };
  });
  return { header: { sourceId: source.sourceId, sheet, dataRows: rows.size }, items };
}
