/**
 * Discovery policy bounds: every limit in section 3 of the implementation
 * specification (the 2026-09-23 discovery assistance contracts spec, kept on the backup comparison line 0e38993da9),
 * plus the section 4 field caps, in one deeply frozen object. These are policy
 * constants, never model arguments. Text lengths are UTF-16 code units unless
 * the name says bytes.
 *
 * `structural` holds bounds the specification requires to exist ("bounded
 * arrays/strings") without naming a value. They are Task 4 choices, open to
 * review, and are not section 3 policy.
 */
export type DeepReadonly<T> = T extends (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> } : T;

export function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

/** Accept a tightening option without number coercion. */
export function tightenParserLimit(value: number | undefined, policyLimit: number): number {
  if (value === undefined) return policyLimit;
  if (!Number.isFinite(value) || value < 0) throw new TypeError('parser limit must be a finite nonnegative number');
  return Math.min(value, policyLimit);
}

const KiB = 1_024;
const MiB = 1_048_576;

export const DISCOVERY_POLICY_VERSION = 1 as const;

export const DISCOVERY_LIMITS = deepFreeze({
  policyVersion: DISCOVERY_POLICY_VERSION,
  packet: {
    maxSources: 12,
    maxOriginalBytesPerSource: 8 * MiB,
    maxOriginalBytesPerPacket: 24 * MiB,
    maxSerializedBytes: 32 * MiB,
    maxJsonDepth: 32,
  },
  zip: { maxEntries: 256, maxEntryExpandedBytes: 16 * MiB, maxArchiveExpandedBytes: 64 * MiB, maxInflationRatio: 100 },
  xml: {
    maxDepth: 64, maxPartBytes: 16 * MiB, maxNodes: 200_000, maxAttributes: 64,
    maxNameChars: 256, maxCommentPiBytes: 64 * KiB, maxDisplayPathChars: 512,
  },
  pdf: { maxPages: 50 },
  spreadsheet: {
    maxSheets: 12,
    maxRowsPerSheet: 5_000,
    maxColumns: 128,
    maxNonemptyCellsPerWorkbook: 50_000,
    maxFragmentColumns: 16,
    maxFragmentChars: 8_000,
  },
  text: {
    maxCharsPerFile: 500_000,
    maxCharsPerPacket: 1_500_000,
    maxPassageChars: 8_000,
    maxCellChars: 4_000,
    maxFormatNameChars: 512,
  },
  parser: {
    wallTimeMs: 10_000, maxConcurrentWorkers: 2, maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32,
    // Measured combined V8 ceiling for old 256 / young 32 MiB on the verified Node 22 and 24 versions.
    maxCombinedHeapBytes: 304 * MiB,
  },
  run: { wallTimeMs: 120_000, liveWallTimeMs: 180_000, maxModelTurns: 12, maxToolCalls: 40, llmCallMs: 20_000, screenCallMs: 10_000 },
  screening: { maxPairsPerRun: 120, requestsPerPair: 1, concurrency: 2, liveChunkMaxPairs: 6, hostedBatchMaxPairs: 6, l1ProjectionMaxBytes: 4 * KiB },
  retry: { maxAdditionalAttempts: 1 },
  proposals: { maxProposals: 24, maxSourceRefsPerProposal: 4, maxTextChars: 2_000, maxReplacementRequests: 1 },
  tools: { maxResultBytes: 64 * KiB, maxReadCells: 100, maxAdjacentContext: 2 },
  trace: { maxEvents: 512, maxBytes: 512 * KiB },
  noProgress: { maxIdenticalDigests: 2 },
  anchor: { maxJsonBytes: 256 },
  structural: {
    maxPassagesPerExtraction: 50_000,
    maxPdfRunsPerExtraction: 100_000,
    maxGapsPerExtraction: 1_000,
    maxContextPassages: 8,
    maxRequiredTopics: 64,
    maxRequiredTopicChars: 200,
    maxGapDetailChars: 512,
    maxLabelChars: 256,
    maxVersionChars: 128,
    maxReportedIssues: 64,
  },
});
