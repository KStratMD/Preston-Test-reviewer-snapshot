import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  CALIBRATION_GATE_FAILURE_REASONS,
  CALIBRATION_TASK,
  CalibrationModelIdSchema,
  CanonicalEndpointSchema,
  MEASURED_CALIBRATION_QUALITY_EVIDENCE,
  MEASURED_CALIBRATION_RECORD_FORMAT,
  Sha256Schema,
} from '../discovery/calibration';
import { CanonicalJsonError, canonicalCopy } from '../discovery/canonical';
import { deepFreeze, type DeepReadonly } from '../discovery/limits';
import {
  SCREEN_RUBRIC,
  SCREEN_RUBRIC_DIGEST,
  SERVING_IDENTITY_MATCHES,
  type ServingIdentityMatch,
} from '../discovery/screening';
import { checkRawJsonKeys } from '../engagement/rawJson';
import type { Destination } from './destination';
import type { MatchStatus } from './turn';

/**
 * Trusted calibration manifest loader and runtime Discovery screener verifier (PR 2B).
 *
 * Security & trust boundaries:
 * - Passing calibration entries are loaded exclusively from an independently
 *   trusted manifest whose raw bytes match an independently pinned SHA-256.
 *   A tampered, malformed, or hash-mismatched manifest fails closed with
 *   `calibrationStatus: 'unverified', reason: 'untrusted_manifest'`.
 * - Runtime serving-model verification operates strictly on the in-memory enum
 *   `ServingIdentityMatch` emitted by `decisionDistribution.ts` (`body.model`
 *   is discarded before reaching this registry, DTOs, activity logs, or
 *   engagement persistence).
 * - Self-reported serving identity is NOT cryptographic attestation of model
 *   weights. Every assessment carries `SERVING_IDENTITY_ATTESTATION_NOTICE`.
 */

export const CALIBRATION_MANIFEST_FORMAT = 'blueprint-discovery-calibration-manifest' as const;

export const SERVING_IDENTITY_ATTESTATION_NOTICE =
  'Runtime serving-model identity checks compare self-reported provider model strings strictly in memory against an independently trusted calibration manifest; this is not cryptographic attestation of model weights.' as const;

export const CALIBRATION_REASONS = [
  'unmeasured',
  'untrusted_manifest',
  'alias_only',
  'model_drift',
  'mixed_models',
  'endpoint_mismatch',
  'rubric_mismatch',
  'generator_fallback',
  'failed_gate',
] as const;
export type CalibrationReason = typeof CALIBRATION_REASONS[number];

export type CalibrationStatus = 'verified' | 'unverified';

export const DISCOVERY_TRIAGE_TRIAL_ENV = 'BLUEPRINT_DISCOVERY_TRIAGE_TRIAL' as const;

export type DiscoveryTriageMode = 'inactive' | 'trial' | 'released';

export function isDiscoveryTriageTrialEnabled(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return env[DISCOVERY_TRIAGE_TRIAL_ENV] === 'on';
}

/**
 * Repo/owner-approved shipped calibration manifest raw JSON text and its
 * independently pinned raw-byte SHA-256 digest. Updating shipped entries
 * requires updating both constants in code review; keeping the manifest as a
 * raw JSON string avoids module-load `require('*.json')` I/O and guarantees
 * `timingSafeEqual` + `checkRawJsonKeys` execute on the raw bytes before
 * `JSON.parse`.
 */
export const SHIPPED_CALIBRATION_MANIFEST_JSON =
  '{"attestationNotice":"Runtime serving-model identity checks compare self-reported provider model strings strictly in memory against an independently trusted calibration manifest; this is not cryptographic attestation of model weights.","entries":[],"format":"blueprint-discovery-calibration-manifest","schemaVersion":1}' as const;

export const SHIPPED_CALIBRATION_MANIFEST_SHA256 =
  '151d7bda595cae65cae55bc91cb437558289fbe249e6240e5d50e9ae4ef0c7be' as const;

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_MANIFEST_ENTRIES = 128;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const VALID_SERVING_IDENTITY_SET = new Set<string>(SERVING_IDENTITY_MATCHES);

const ApprovedDateSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/,
    'approvedAt must be an ISO UTC date or datetime',
  )
  .refine(value => {
    const parsed = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value.slice(0, 10));
  }, 'approvedAt must be a valid calendar date');

export const TrustedCalibrationEntrySchema = z
  .strictObject({
    format: z.literal(MEASURED_CALIBRATION_RECORD_FORMAT),
    schemaVersion: z.literal(1),
    qualityEvidence: z.literal(MEASURED_CALIBRATION_QUALITY_EVIDENCE),
    verdict: z.enum(['pass', 'fail']),
    gateFailures: z.array(z.enum(CALIBRATION_GATE_FAILURE_REASONS)).max(CALIBRATION_GATE_FAILURE_REASONS.length),
    datasetDigest: Sha256Schema,
    protocolDigest: Sha256Schema,
    reportDigest: Sha256Schema,
    endpoint: CanonicalEndpointSchema,
    expectedServingModel: CalibrationModelIdSchema,
    task: z.literal(CALIBRATION_TASK),
    rubricVersion: z.number().int().min(1).max(1000),
    rubricDigest: Sha256Schema,
    approvedBy: z.string().min(1).max(128).regex(/^[^\p{Cc}]+$/u),
    approvedAt: ApprovedDateSchema,
    humanTrialPassed: z.boolean().optional(),
  })
  .refine(
    entry => (entry.verdict === 'pass') === (entry.gateFailures.length === 0),
    { message: 'verdict_gate_failure_mismatch' },
  )
  .refine(
    entry => new Set(entry.gateFailures).size === entry.gateFailures.length,
    { message: 'duplicate_gate_failure' },
  )
  .refine(
    entry => !(entry.verdict === 'fail' && entry.humanTrialPassed === true),
    { message: 'human_trial_requires_pass' },
  );

export const TrustedCalibrationManifestSchema = z
  .strictObject({
    format: z.literal(CALIBRATION_MANIFEST_FORMAT),
    schemaVersion: z.literal(1),
    attestationNotice: z.literal(SERVING_IDENTITY_ATTESTATION_NOTICE),
    entries: z.array(TrustedCalibrationEntrySchema).max(MAX_MANIFEST_ENTRIES),
  })
  .superRefine((manifest, ctx) => {
    const seen = new Set<string>();
    manifest.entries.forEach((entry, index) => {
      const key = `${entry.endpoint}\0${entry.expectedServingModel}\0${entry.task}\0${entry.rubricVersion}\0${entry.rubricDigest}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate_manifest_entry',
          path: ['entries', index],
        });
      }
      seen.add(key);
    });
  });

export type TrustedCalibrationEntry = z.output<typeof TrustedCalibrationEntrySchema>;
export type TrustedCalibrationManifest = z.output<typeof TrustedCalibrationManifestSchema>;

export type TrustedManifestSource =
  | Readonly<{ kind: 'empty' }>
  | Readonly<{ kind: 'verified_bytes'; rawBytes: Uint8Array | string; expectedSha256: string }>
  | Readonly<{ kind: 'untrusted' }>;

export type ScreenerReplyIdentity = Readonly<{
  receivedReply: boolean;
  ok: boolean;
  matchStatus: MatchStatus | null;
  servingIdentityMatch: ServingIdentityMatch | null;
}>;

export type DiscoveryCalibrationInput = Readonly<{
  usedGeneratorFallback: boolean;
  screenerDestination: Destination | null;
  screenerSent: number;
  screenerReplies: readonly ScreenerReplyIdentity[];
  task?: string;
  rubricVersion: number;
  rubricDigest: string;
}>;

export type MatchedCalibrationBinding = Readonly<{
  datasetDigest: string;
  protocolDigest: string;
  reportDigest: string;
  endpoint: string;
  expectedServingModel: string;
  task: typeof CALIBRATION_TASK;
  rubricVersion: typeof SCREEN_RUBRIC.rubricVersion;
  rubricDigest: string;
  humanTrialPassed: boolean;
}>;

export type DiscoveryCalibrationAssessment = Readonly<{
  calibrationStatus: CalibrationStatus;
  reason: CalibrationReason | null;
  attestationNotice: typeof SERVING_IDENTITY_ATTESTATION_NOTICE;
  rubricVersion: number;
  rubricDigest: string;
  matchedEntry?: MatchedCalibrationBinding;
}>;

export interface CalibrationRegistry {
  readonly trusted: boolean;
  readonly manifestSha256: string | null;
  readonly entryCount: number;
  /**
   * Look up the immutable `expectedServingModel` from the trusted manifest for
   * exact in-memory `body.model` comparison during screener dispatch. Returns
   * `null` when the manifest is untrusted or has no matching passing entry for
   * `(endpoint, model, task, current rubric)`.
   */
  expectedServingModelFor(destination: Destination | null | undefined, task?: string): string | null;
  /**
   * Evaluate whether a completed Discovery run's screener replies satisfy an
   * independently trusted calibration entry. Fails closed to `'unverified'`.
   */
  evaluateDiscovery(input: DiscoveryCalibrationInput): DiscoveryCalibrationAssessment;
}

export const DEFAULT_EMPTY_CALIBRATION_MANIFEST: DeepReadonly<TrustedCalibrationManifest> = deepFreeze({
  format: CALIBRATION_MANIFEST_FORMAT,
  schemaVersion: 1 as const,
  attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
  entries: [],
});

function sha256HexEquals(actualHex: string, expectedHex: string): boolean {
  if (!Sha256Schema.safeParse(actualHex).success || !Sha256Schema.safeParse(expectedHex).success) {
    return false;
  }
  return timingSafeEqual(Buffer.from(actualHex, 'hex'), Buffer.from(expectedHex, 'hex'));
}

function unverified(
  reason: CalibrationReason,
  rubricVersion: number,
  rubricDigest: string,
): DiscoveryCalibrationAssessment {
  return Object.freeze({
    calibrationStatus: 'unverified' as const,
    reason,
    attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
    rubricVersion,
    rubricDigest,
  });
}

const MUTABLE_ALIAS_PATTERN = /(?:^|[-_/:.])(?:latest|current|stable|preview|nightly|canary|edge|beta|alpha|exp)(?:$|[-_/:.])/i;

export function isMutableModelAlias(modelId: string): boolean {
  return MUTABLE_ALIAS_PATTERN.test(modelId);
}

function targetModelFor(destination: Destination): string {
  // When an explicit immutable versionLabel is configured, bind strictly to
  // that pinned revision and NEVER fall back to the mutable requestedModel.
  return destination.versionLabel !== null ? destination.versionLabel : destination.requestedModel;
}

function findCandidateEntry(
  entries: readonly DeepReadonly<TrustedCalibrationEntry>[],
  destination: Destination,
  task: string,
  rubricVersion: number,
  rubricDigest: string,
): DeepReadonly<TrustedCalibrationEntry> | null {
  const targetModel = targetModelFor(destination);
  const matches = entries.filter(
    entry =>
      entry.endpoint === destination.canonicalBaseUrl
      && entry.task === task
      && entry.expectedServingModel === targetModel,
  );
  const isCurrent = (entry: DeepReadonly<TrustedCalibrationEntry>) =>
    entry.rubricVersion === rubricVersion && entry.rubricDigest === rubricDigest;
  const isCurrentPass = (entry: DeepReadonly<TrustedCalibrationEntry>) =>
    isCurrent(entry) && entry.verdict === 'pass' && entry.gateFailures.length === 0;

  return (
    matches.find(isCurrentPass)
    ?? matches.find(isCurrent)
    ?? matches[0]
    ?? null
  );
}

function normalizeIdentityStatus(reply: ScreenerReplyIdentity): ServingIdentityMatch {
  if (
    reply.receivedReply !== true
    || typeof reply.servingIdentityMatch !== 'string'
    || !VALID_SERVING_IDENTITY_SET.has(reply.servingIdentityMatch)
  ) {
    return 'missing';
  }
  return reply.servingIdentityMatch;
}

function parseTrustedSource(source: TrustedManifestSource): {
  trusted: boolean;
  manifestSha256: string | null;
  entries: readonly DeepReadonly<TrustedCalibrationEntry>[];
} {
  if (source.kind === 'empty') {
    return { trusted: true, manifestSha256: null, entries: Object.freeze([]) };
  }
  if (source.kind === 'untrusted') {
    return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
  }

  const rawBytes = typeof source.rawBytes === 'string'
    ? Buffer.from(source.rawBytes, 'utf8')
    : Buffer.from(source.rawBytes);
  if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_MANIFEST_BYTES) {
    return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
  }

  const actualSha256 = createHash('sha256').update(rawBytes).digest('hex');
  if (!sha256HexEquals(actualSha256, source.expectedSha256)) {
    return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
  }

  let parsedRaw: unknown;
  try {
    const text = UTF8_FATAL.decode(rawBytes);
    checkRawJsonKeys(text);
    parsedRaw = canonicalCopy(JSON.parse(text));
  } catch (error) {
    if (error instanceof CanonicalJsonError || error instanceof Error) {
      return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
    }
    return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
  }

  const parsed = TrustedCalibrationManifestSchema.safeParse(parsedRaw);
  if (!parsed.success) {
    return { trusted: false, manifestSha256: null, entries: Object.freeze([]) };
  }

  return {
    trusted: true,
    manifestSha256: actualSha256,
    entries: deepFreeze(parsed.data.entries),
  };
}

/**
 * Create a calibration registry backed exclusively by an independently trusted
 * manifest source. Any hash mismatch, malformed JSON, duplicate key, or schema
 * tampering fails closed to `trusted: false` (`untrusted_manifest`).
 */
export function createCalibrationRegistry(source: TrustedManifestSource = { kind: 'empty' }): CalibrationRegistry {
  const state = parseTrustedSource(source);

  return Object.freeze({
    get trusted(): boolean {
      return state.trusted;
    },
    get manifestSha256(): string | null {
      return state.manifestSha256;
    },
    get entryCount(): number {
      return state.entries.length;
    },
    expectedServingModelFor(destination: Destination | null | undefined, task: string = CALIBRATION_TASK): string | null {
      if (!state.trusted || !destination || destination.role !== 'screener') return null;
      if (isMutableModelAlias(targetModelFor(destination))) return null;
      const entry = findCandidateEntry(
        state.entries,
        destination,
        task,
        SCREEN_RUBRIC.rubricVersion,
        SCREEN_RUBRIC_DIGEST,
      );
      if (!entry || isMutableModelAlias(entry.expectedServingModel)) return null;
      if (
        entry.verdict !== 'pass'
        || entry.gateFailures.length > 0
        || entry.rubricVersion !== SCREEN_RUBRIC.rubricVersion
        || entry.rubricDigest !== SCREEN_RUBRIC_DIGEST
      ) {
        return null;
      }
      return entry.expectedServingModel;
    },
    evaluateDiscovery(input: DiscoveryCalibrationInput): DiscoveryCalibrationAssessment {
      const task = input.task ?? CALIBRATION_TASK;
      const { rubricVersion, rubricDigest } = input;

      if (input.usedGeneratorFallback) {
        return unverified('generator_fallback', rubricVersion, rubricDigest);
      }
      if (!state.trusted) {
        return unverified('untrusted_manifest', rubricVersion, rubricDigest);
      }
      if (rubricVersion !== SCREEN_RUBRIC.rubricVersion || rubricDigest !== SCREEN_RUBRIC_DIGEST) {
        return unverified('rubric_mismatch', rubricVersion, rubricDigest);
      }
      const destination = input.screenerDestination;
      if (!destination || destination.role !== 'screener' || !CanonicalEndpointSchema.safeParse(destination.canonicalBaseUrl).success) {
        return unverified('unmeasured', rubricVersion, rubricDigest);
      }
      if (state.entries.length === 0) {
        return unverified('unmeasured', rubricVersion, rubricDigest);
      }
      const targetModel = targetModelFor(destination);
      if (isMutableModelAlias(targetModel)) {
        return unverified('alias_only', rubricVersion, rubricDigest);
      }

      const candidate = findCandidateEntry(state.entries, destination, task, rubricVersion, rubricDigest);
      if (!candidate) {
        const sameModelOtherEndpoint = state.entries.some(
          entry =>
            entry.task === task
            && entry.endpoint !== destination.canonicalBaseUrl
            && entry.expectedServingModel === targetModel,
        );
        if (sameModelOtherEndpoint) {
          return unverified('endpoint_mismatch', rubricVersion, rubricDigest);
        }
        return unverified('unmeasured', rubricVersion, rubricDigest);
      }
      if (isMutableModelAlias(candidate.expectedServingModel)) {
        return unverified('alias_only', rubricVersion, rubricDigest);
      }

      if (candidate.rubricVersion !== rubricVersion || candidate.rubricDigest !== rubricDigest) {
        return unverified('rubric_mismatch', rubricVersion, rubricDigest);
      }
      if (candidate.verdict !== 'pass' || candidate.gateFailures.length > 0) {
        return unverified('failed_gate', rubricVersion, rubricDigest);
      }

      if (!Number.isSafeInteger(input.screenerSent) || input.screenerSent <= 0 || input.screenerReplies.length === 0) {
        return unverified('unmeasured', rubricVersion, rubricDigest);
      }
      if (input.screenerReplies.length > input.screenerSent) {
        return unverified('mixed_models', rubricVersion, rubricDigest);
      }

      const effectiveStatuses: ServingIdentityMatch[] = input.screenerReplies.map(normalizeIdentityStatus);
      if (input.screenerReplies.length < input.screenerSent) {
        effectiveStatuses.push('missing');
      }

      const distinct = new Set<ServingIdentityMatch>(effectiveStatuses);
      if (distinct.size > 1) {
        return unverified('mixed_models', rubricVersion, rubricDigest);
      }
      const sole = effectiveStatuses[0];
      if (sole !== 'exact_manifest_match') {
        if (sole === 'alias_only') {
          return unverified('alias_only', rubricVersion, rubricDigest);
        }
        return unverified('model_drift', rubricVersion, rubricDigest);
      }
      if (!input.screenerReplies.every(reply => reply.ok === true)) {
        return unverified('unmeasured', rubricVersion, rubricDigest);
      }

      return Object.freeze({
        calibrationStatus: 'verified' as const,
        reason: null,
        attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
        rubricVersion: SCREEN_RUBRIC.rubricVersion,
        rubricDigest: SCREEN_RUBRIC_DIGEST,
        matchedEntry: Object.freeze({
          datasetDigest: candidate.datasetDigest,
          protocolDigest: candidate.protocolDigest,
          reportDigest: candidate.reportDigest,
          endpoint: candidate.endpoint,
          expectedServingModel: candidate.expectedServingModel,
          task: candidate.task,
          rubricVersion: SCREEN_RUBRIC.rubricVersion,
          rubricDigest: SCREEN_RUBRIC_DIGEST,
          humanTrialPassed: candidate.humanTrialPassed === true,
        }),
      });
    },
  });
}

/**
 * Resolve the two-stage calibrated Discovery triage unlock gate:
 * 1. `calibrationStatus === 'verified'` is ALWAYS required (fail closed otherwise).
 * 2. Ordinary release (`'released'`) unlocks ONLY when `matchedEntry.humanTrialPassed === true`
 *    is recorded in the trusted manifest.
 * 3. Controlled evaluation (`'trial'`) unlocks ONLY when `BLUEPRINT_DISCOVERY_TRIAGE_TRIAL=on`
 *    (strict exact `'on'`) is active alongside `calibrationStatus === 'verified'`.
 */
export function resolveDiscoveryTriageGate(
  calibration: DiscoveryCalibrationAssessment,
  triageTrialEnabled: boolean,
): Readonly<{ calibratedTriageActive: boolean; triageMode: DiscoveryTriageMode }> {
  if (calibration.calibrationStatus !== 'verified' || !calibration.matchedEntry) {
    return Object.freeze({ calibratedTriageActive: false, triageMode: 'inactive' as const });
  }
  if (calibration.matchedEntry.humanTrialPassed === true) {
    return Object.freeze({ calibratedTriageActive: true, triageMode: 'released' as const });
  }
  if (triageTrialEnabled === true) {
    return Object.freeze({ calibratedTriageActive: true, triageMode: 'trial' as const });
  }
  return Object.freeze({ calibratedTriageActive: false, triageMode: 'inactive' as const });
}

/** Default runtime calibration registry: empty trusted manifest (all endpoints start `unverified` / `unmeasured`). */
export function createDefaultCalibrationRegistry(): CalibrationRegistry {
  return createCalibrationRegistry({ kind: 'empty' });
}

/**
 * Load the repo/owner-approved shipped calibration manifest verified as raw
 * UTF-8 JSON bytes against its independently pinned SHA-256
 * (`SHIPPED_CALIBRATION_MANIFEST_SHA256`), running `timingSafeEqual` and
 * `checkRawJsonKeys` before `JSON.parse`. Fails closed to `untrusted_manifest`
 * if tampered, malformed, or containing duplicate JSON keys; performs zero
 * module-load, filesystem, or network I/O.
 */
export function createShippedCalibrationRegistry(): CalibrationRegistry {
  return createCalibrationRegistry({
    kind: 'verified_bytes',
    rawBytes: Buffer.from(SHIPPED_CALIBRATION_MANIFEST_JSON, 'utf8'),
    expectedSha256: SHIPPED_CALIBRATION_MANIFEST_SHA256,
  });
}
