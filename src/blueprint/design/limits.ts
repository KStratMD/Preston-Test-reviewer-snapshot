import { deepFreeze } from '../discovery/limits';

/** Injected by the host; defining the clock performs no scheduling. */
export interface DesignClock {
  now(): number;
  schedule(ms: number, run: () => void): () => void;
}

const KiB = 1024;
const MiB = 1024 * KiB;

/** P4 specification sections 5 and 10; byte bounds count UTF-8. */
export const DESIGN_LIMITS = deepFreeze({
  catalog: {
    maxTextBytes: 2 * MiB,
    maxJsonDepth: 16,
    maxImportBodyBytes: 4 * Math.ceil(2 * MiB / 3) + 64 * KiB,
    maxSystems: 20,
    maxObjects: 200,
    maxFieldsPerObject: 1000,
    maxFields: 20000,
    maxPathChars: 256,
    maxEnumValues: 500,
    maxEnumValueChars: 256,
    maxDescriptionChars: 1000,
    maxLabelChars: 200,
  },
  diagnostics: { maxDiagnostics: 2000, maxTraversalPathBytes: 2 * MiB, maxTraversalValues: 100000 },
  drafts: { maxGoldenCases: 10, maxArrayIndex: 1023, maxArraySlots: 4096, maxPathSegments: 16 },
  deterministic: { maxResponseBytes: 2 * MiB, maxDepth: 32, maxValues: 100000 },
  suggestions: {
    maxRequestBytes: 256 * KiB,
    maxFieldsPerSide: 1000,
    maxKeys: 2000,
    maxResponseBytes: 256 * KiB,
    maxSuggestions: 20,
    maxLookupEntries: 200,
    maxFieldMappings: 20,
    maxAttempts: 10,
    maxInFlight: 1,
    deadlineMs: 30000,
    maxRequestPreviews: 1,
    maxSelectionReceipts: 1,
    previewLifetimeMs: 5 * 60 * 1000,
    maxHttpRequestBytes: MiB,
    maxHttpResponseBytes: 2 * MiB,
    maxTerminalIssues: 100,
    maxRetainedAttempts: 10,
  },
});
