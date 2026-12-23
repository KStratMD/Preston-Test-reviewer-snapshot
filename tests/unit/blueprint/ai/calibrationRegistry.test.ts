import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CALIBRATION_MANIFEST_FORMAT,
  createCalibrationRegistry,
  createDefaultCalibrationRegistry,
  createShippedCalibrationRegistry,
  DISCOVERY_TRIAGE_TRIAL_ENV,
  isDiscoveryTriageTrialEnabled,
  resolveDiscoveryTriageGate,
  SERVING_IDENTITY_ATTESTATION_NOTICE,
  SHIPPED_CALIBRATION_MANIFEST_JSON,
  SHIPPED_CALIBRATION_MANIFEST_SHA256,
  type ScreenerReplyIdentity,
  type TrustedCalibrationEntry,
  type TrustedCalibrationManifest,
} from '../../../../src/blueprint/ai/calibrationRegistry';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { canonicalJson } from '../../../../src/blueprint/discovery/canonical';
import {
  CALIBRATION_TASK,
  MEASURED_CALIBRATION_QUALITY_EVIDENCE,
  MEASURED_CALIBRATION_RECORD_FORMAT,
} from '../../../../src/blueprint/discovery/calibration';
import { SCREEN_RUBRIC, SCREEN_RUBRIC_DIGEST } from '../../../../src/blueprint/discovery/screening';

const SHA = (ch: string): string => ch.repeat(64);

function makeEntry(overrides: Partial<TrustedCalibrationEntry> = {}): TrustedCalibrationEntry {
  return {
    format: MEASURED_CALIBRATION_RECORD_FORMAT,
    schemaVersion: 1,
    qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
    verdict: 'pass',
    gateFailures: [],
    datasetDigest: SHA('a'),
    protocolDigest: SHA('b'),
    reportDigest: SHA('c'),
    endpoint: 'http://127.0.0.1:8787',
    expectedServingModel: 'kev-4b-2026-11-01',
    task: CALIBRATION_TASK,
    rubricVersion: SCREEN_RUBRIC.rubricVersion,
    rubricDigest: SCREEN_RUBRIC_DIGEST,
    approvedBy: 'owner-review-2026-12-08',
    approvedAt: '2026-12-08T12:00:00Z',
    ...overrides,
  };
}

function makeVerifiedManifest(entries: TrustedCalibrationEntry[]) {
  const manifest: TrustedCalibrationManifest = {
    format: CALIBRATION_MANIFEST_FORMAT,
    schemaVersion: 1,
    attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
    entries,
  };
  const rawBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const expectedSha256 = createHash('sha256').update(rawBytes).digest('hex');
  return { manifest, rawBytes, expectedSha256 };
}

const exactReply: ScreenerReplyIdentity = {
  receivedReply: true,
  ok: true,
  matchStatus: 'matched',
  servingIdentityMatch: 'exact_manifest_match',
};

describe('PR 2B: CalibrationRegistry & in-memory serving-model identity verification', () => {
  test('default empty registry starts trusted but reports unverified / unmeasured', () => {
    const registry = createDefaultCalibrationRegistry();
    const dest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });
    expect(registry.trusted).toBe(true);
    expect(registry.entryCount).toBe(0);
    expect(registry.expectedServingModelFor(dest)).toBeNull();
    const assessment = registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 2,
      screenerReplies: [exactReply, exactReply],
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(assessment).toEqual({
      calibrationStatus: 'unverified',
      reason: 'unmeasured',
      attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });

    // Empty default registry also returns unmeasured (never alias_only) when a reply had version_label
    const aliasDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-latest',
      versionLabel: 'kev-4b-alias',
    });
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: aliasDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });
  });

  test('unlocks verified only on exact endpoint + immutable expectedServingModel + exact_manifest_match + rubric digest', () => {
    const entry = makeEntry();
    const { rawBytes, expectedSha256 } = makeVerifiedManifest([entry]);
    const registry = createCalibrationRegistry({ kind: 'verified_bytes', rawBytes, expectedSha256 });
    const dest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });

    expect(registry.trusted).toBe(true);
    expect(registry.manifestSha256).toBe(expectedSha256);
    expect(registry.expectedServingModelFor(dest)).toBe('kev-4b-2026-11-01');

    const assessment = registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 2,
      screenerReplies: [exactReply, exactReply],
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(assessment).toEqual({
      calibrationStatus: 'verified',
      reason: null,
      attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
      matchedEntry: {
        datasetDigest: entry.datasetDigest,
        protocolDigest: entry.protocolDigest,
        reportDigest: entry.reportDigest,
        endpoint: entry.endpoint,
        expectedServingModel: entry.expectedServingModel,
        task: CALIBRATION_TASK,
        rubricVersion: 1,
        rubricDigest: SCREEN_RUBRIC_DIGEST,
        humanTrialPassed: false,
      },
    });
    expect(assessment.attestationNotice).toMatch(/not cryptographic attestation/i);
  });

  test('two different endpoints returning the same alias or model ID never cross-certify (endpoint_mismatch)', () => {
    const entry = makeEntry({ endpoint: 'http://127.0.0.1:8787', expectedServingModel: 'kev-4b-2026-11-01' });
    const { rawBytes, expectedSha256 } = makeVerifiedManifest([entry]);
    const registry = createCalibrationRegistry({ kind: 'verified_bytes', rawBytes, expectedSha256 });

    const otherEndpoint = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:9999',
      requestedModel: 'kev-4b-2026-11-01',
    });
    expect(registry.expectedServingModelFor(otherEndpoint)).toBeNull();
    const assessment = registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: otherEndpoint,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(assessment.calibrationStatus).toBe('unverified');
    expect(assessment.reason).toBe('endpoint_mismatch');
    expect(assessment.matchedEntry).toBeUndefined();
  });

  test('rejects alias_only, mixed_models, model_drift, missing IDs, rubric_mismatch, generator_fallback, failed_gate, and zero-ok replies', () => {
    const passEntry = makeEntry();
    const failEntry = makeEntry({
      endpoint: 'http://127.0.0.1:8788',
      expectedServingModel: 'kev-4b-failed',
      verdict: 'fail',
      gateFailures: ['brier_not_below_baseline'],
    });
    const staleRubricEntry = makeEntry({
      endpoint: 'http://127.0.0.1:8789',
      expectedServingModel: 'kev-4b-stale-rubric',
      rubricDigest: SHA('f'),
    });
    const { rawBytes, expectedSha256 } = makeVerifiedManifest([passEntry, failEntry, staleRubricEntry]);
    const registry = createCalibrationRegistry({ kind: 'verified_bytes', rawBytes, expectedSha256 });

    const passDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-alias',
      versionLabel: 'kev-4b-2026-11-01',
    });

    // 1. version_label / alias_only match
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 2,
      screenerReplies: [
        { receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only' },
        { receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'alias_only' });

    // 2. mixed screenerReplies (one exact, one alias_only or drifted or timed out)
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 2,
      screenerReplies: [
        exactReply,
        { receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'alias_only' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'mixed_models' });

    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 2,
      screenerReplies: [
        exactReply,
        { receivedReply: false, ok: false, matchStatus: null, servingIdentityMatch: null },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'mixed_models' });

    // 3. drifted or missing serving model
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: false, matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'model_drift' });

    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: false, matchStatus: 'unavailable', servingIdentityMatch: 'missing' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'model_drift' });

    // 4. generator self-screening fallback
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: true,
      screenerDestination: null,
      screenerSent: 0,
      screenerReplies: [],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'generator_fallback' });

    // 5. failed gate entry
    const failDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8788',
      requestedModel: 'kev-4b-failed',
    });
    expect(registry.expectedServingModelFor(failDest)).toBeNull();
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: failDest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'failed_gate' });

    // 6. rubric digest mismatch (manifest stale rubric OR runtime wrong rubric)
    const staleDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8789',
      requestedModel: 'kev-4b-stale-rubric',
    });
    expect(registry.expectedServingModelFor(staleDest)).toBeNull();
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: staleDest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'rubric_mismatch' });

    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SHA('0'),
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'rubric_mismatch' });

    // 7. All replies failed HTTP (ok: false) or mixed ok: true + ok: false (partial HTTP/answer failure) never unlock verified
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: false, matchStatus: 'matched', servingIdentityMatch: 'exact_manifest_match' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });

    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: passDest,
      screenerSent: 2,
      screenerReplies: [
        exactReply,
        { receivedReply: true, ok: false, matchStatus: 'matched', servingIdentityMatch: 'exact_manifest_match' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });
  });

  test('tampered, hash-mismatched, duplicate-key, or untrusted manifests fail closed with untrusted_manifest', () => {
    const entry = makeEntry();
    const { rawBytes, expectedSha256 } = makeVerifiedManifest([entry]);
    const dest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });

    // Tampered single byte against original pinned hash
    const tampered = Buffer.from(rawBytes.toString('utf8').replace('owner-review', 'owner-tamper'), 'utf8');
    const tamperedRegistry = createCalibrationRegistry({
      kind: 'verified_bytes',
      rawBytes: tampered,
      expectedSha256,
    });
    expect(tamperedRegistry.trusted).toBe(false);
    expect(tamperedRegistry.expectedServingModelFor(dest)).toBeNull();
    expect(tamperedRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'untrusted_manifest' });

    // Duplicate JSON key even with matching SHA-256
    const dupJson = Buffer.from(
      `{"format":"${CALIBRATION_MANIFEST_FORMAT}","format":"${CALIBRATION_MANIFEST_FORMAT}","schemaVersion":1,"attestationNotice":${JSON.stringify(SERVING_IDENTITY_ATTESTATION_NOTICE)},"entries":[]}`,
      'utf8',
    );
    const dupHash = createHash('sha256').update(dupJson).digest('hex');
    const dupRegistry = createCalibrationRegistry({ kind: 'verified_bytes', rawBytes: dupJson, expectedSha256: dupHash });
    expect(dupRegistry.trusted).toBe(false);
    expect(dupRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'untrusted_manifest' });

    // Explicit untrusted source
    const untrustedRegistry = createCalibrationRegistry({ kind: 'untrusted' });
    expect(untrustedRegistry.trusted).toBe(false);
    expect(untrustedRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'untrusted_manifest' });

    // Invalid calendar date in approvedAt fails closed
    const badDate = makeVerifiedManifest([makeEntry({ approvedAt: '2026-02-31' })]);
    expect(createCalibrationRegistry({ kind: 'verified_bytes', ...badDate }).trusted).toBe(false);

    // Duplicate gateFailures fail closed
    const dupGate = makeVerifiedManifest([
      makeEntry({
        verdict: 'fail',
        gateFailures: ['brier_not_below_baseline', 'brier_not_below_baseline'],
      }),
    ]);
    expect(createCalibrationRegistry({ kind: 'verified_bytes', ...dupGate }).trusted).toBe(false);
  });

  test('distinguishes unmeasured models on a calibrated endpoint and handles routed aliases pinned to immutable expectedServingModel', () => {
    const manifest = makeVerifiedManifest([makeEntry()]);
    const registry = createCalibrationRegistry({ kind: 'verified_bytes', ...manifest });

    // Different unmeasured model on the same calibrated endpoint -> unmeasured (not alias_only)
    const unmeasuredDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'other-unmeasured-model-9b',
    });
    expect(registry.expectedServingModelFor(unmeasuredDest)).toBeNull();
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: unmeasuredDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: true, matchStatus: 'matched', servingIdentityMatch: 'alias_only' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });

    // Routed alias requestedModel + immutable versionLabel matching manifest expectedServingModel
    const routedDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-latest',
      versionLabel: 'kev-4b-2026-11-01',
    });
    expect(registry.expectedServingModelFor(routedDest)).toBe('kev-4b-2026-11-01');
    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'exact_manifest_match' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'verified', reason: null });

    expect(registry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [
        { receivedReply: true, ok: true, matchStatus: 'matched', servingIdentityMatch: 'alias_only' },
      ],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'alias_only' });

    // Manifest retaining a historical stale-rubric entry ahead of the current passing entry selects the current entry
    const historicalPlusCurrent = makeVerifiedManifest([
      makeEntry({ rubricDigest: SHA('0'), reportDigest: SHA('9') }),
      makeEntry({ rubricDigest: SCREEN_RUBRIC_DIGEST, reportDigest: SHA('c') }),
    ]);
    const multiRubricRegistry = createCalibrationRegistry({ kind: 'verified_bytes', ...historicalPlusCurrent });
    expect(multiRubricRegistry.trusted).toBe(true);
    const currentDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });
    expect(multiRubricRegistry.expectedServingModelFor(currentDest)).toBe('kev-4b-2026-11-01');
    expect(multiRubricRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: currentDest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({
      calibrationStatus: 'verified',
      reason: null,
      matchedEntry: { reportDigest: SHA('c'), rubricDigest: SCREEN_RUBRIC_DIGEST },
    });
  });

  test('dual-entry manifests prefer pinned immutable versionLabel over requestedModel alias and positively validate exact_manifest_match + ok === true', () => {
    // 1. Failing requestedModel entry cannot shadow a passing pinned versionLabel entry
    const failAliasPassPinned = makeVerifiedManifest([
      makeEntry({
        expectedServingModel: 'kev-4b-latest',
        verdict: 'fail',
        gateFailures: ['brier_not_below_baseline'],
      }),
      makeEntry({
        expectedServingModel: 'kev-4b-2026-11-01',
        verdict: 'pass',
        gateFailures: [],
      }),
    ]);
    const reg1 = createCalibrationRegistry({ kind: 'verified_bytes', ...failAliasPassPinned });
    const routedDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-latest',
      versionLabel: 'kev-4b-2026-11-01',
    });
    expect(reg1.expectedServingModelFor(routedDest)).toBe('kev-4b-2026-11-01');
    expect(reg1.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'exact_manifest_match' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({
      calibrationStatus: 'verified',
      reason: null,
      matchedEntry: { expectedServingModel: 'kev-4b-2026-11-01' },
    });

    // 2. Two passing entries (requestedModel alias + pinned versionLabel) select pinned versionLabel
    const bothPass = makeVerifiedManifest([
      makeEntry({ expectedServingModel: 'kev-4b-latest', reportDigest: SHA('d') }),
      makeEntry({ expectedServingModel: 'kev-4b-2026-11-01', reportDigest: SHA('e') }),
    ]);
    const reg2 = createCalibrationRegistry({ kind: 'verified_bytes', ...bothPass });
    expect(reg2.expectedServingModelFor(routedDest)).toBe('kev-4b-2026-11-01');
    expect(reg2.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: true, matchStatus: 'version_label', servingIdentityMatch: 'exact_manifest_match' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({
      calibrationStatus: 'verified',
      reason: null,
      matchedEntry: { expectedServingModel: 'kev-4b-2026-11-01', reportDigest: SHA('e') },
    });

    // 3. Passing requestedModel alias can NEVER verify a failed or stale pinned versionLabel revision
    const passAliasFailPinned = makeVerifiedManifest([
      makeEntry({
        expectedServingModel: 'kev-4b-latest',
        verdict: 'pass',
        gateFailures: [],
      }),
      makeEntry({
        expectedServingModel: 'kev-4b-2026-11-01',
        verdict: 'fail',
        gateFailures: ['brier_not_below_baseline'],
      }),
    ]);
    const regFailPinned = createCalibrationRegistry({ kind: 'verified_bytes', ...passAliasFailPinned });
    expect(regFailPinned.expectedServingModelFor(routedDest)).toBeNull();
    expect(regFailPinned.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: true, matchStatus: 'matched', servingIdentityMatch: 'alias_only' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'failed_gate' });

    const passAliasStalePinned = makeVerifiedManifest([
      makeEntry({
        expectedServingModel: 'kev-4b-latest',
        verdict: 'pass',
        gateFailures: [],
        rubricDigest: SCREEN_RUBRIC_DIGEST,
      }),
      makeEntry({
        expectedServingModel: 'kev-4b-2026-11-01',
        verdict: 'pass',
        gateFailures: [],
        rubricDigest: SHA('0'),
      }),
    ]);
    const regStalePinned = createCalibrationRegistry({ kind: 'verified_bytes', ...passAliasStalePinned });
    expect(regStalePinned.expectedServingModelFor(routedDest)).toBeNull();
    expect(regStalePinned.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: true, matchStatus: 'matched', servingIdentityMatch: 'alias_only' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'rubric_mismatch' });

    // 3b. Unmeasured/absent versionLabel pin NEVER falls back to a passing requestedModel entry
    const unmeasuredPinDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-latest',
      versionLabel: 'kev-4b-unmeasured-pin',
    });
    expect(reg2.expectedServingModelFor(unmeasuredPinDest)).toBeNull();
    expect(reg2.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: unmeasuredPinDest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: true, matchStatus: 'matched', servingIdentityMatch: 'alias_only' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });

    // 3c. Unpinned mutable alias destination (versionLabel: null, requestedModel: 'kev-4b-latest')
    // NEVER unlocks verified even if a manifest contains a passing entry for that alias
    const unpinnedAliasDest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-latest',
    });
    expect(reg2.expectedServingModelFor(unpinnedAliasDest)).toBeNull();
    expect(reg2.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: unpinnedAliasDest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'alias_only' });

    // 4. Out-of-contract servingIdentityMatch string and non-boolean/omitted ok fail closed
    const badIdentityReply = {
      receivedReply: true,
      ok: true,
      matchStatus: 'matched',
      servingIdentityMatch: 'unexpected_enum_value',
    } as unknown as ScreenerReplyIdentity;
    expect(reg2.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [badIdentityReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'model_drift' });

    const missingOkReply = {
      receivedReply: true,
      ok: undefined,
      matchStatus: 'matched',
      servingIdentityMatch: 'exact_manifest_match',
    } as unknown as ScreenerReplyIdentity;
    expect(reg2.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: routedDest,
      screenerSent: 1,
      screenerReplies: [missingOkReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });
  });

  test('shipped raw-JSON calibration manifest matches pinned SHA-256, uses zero node:fs or .json imports, and fails closed on tampering or duplicate keys', () => {
    const dest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });

    // Shipped raw JSON manifest is trusted, pinned, and starts empty (unmeasured)
    const shipped = createShippedCalibrationRegistry();
    expect(shipped.trusted).toBe(true);
    expect(shipped.manifestSha256).toBe(SHIPPED_CALIBRATION_MANIFEST_SHA256);
    expect(shipped.entryCount).toBe(0);
    expect(shipped.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'unmeasured' });

    // Shipped loader ignores any injected runtime overrides and stays pinned to shipped constants
    const runtimeFn = createShippedCalibrationRegistry as unknown as (...args: unknown[]) => ReturnType<typeof createShippedCalibrationRegistry>;
    const ignoreOverride = runtimeFn(
      canonicalJson({
        format: CALIBRATION_MANIFEST_FORMAT,
        schemaVersion: 1,
        attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
        entries: [makeEntry()],
      }),
      createHash('sha256').update('tampered').digest('hex'),
    );
    expect(ignoreOverride.trusted).toBe(true);
    expect(ignoreOverride.manifestSha256).toBe(SHIPPED_CALIBRATION_MANIFEST_SHA256);
    expect(ignoreOverride.entryCount).toBe(0);

    // Valid raw JSON manifest with a passing entry + exact raw-byte SHA-256 unlocks verified via verified_bytes source
    const populatedManifest: TrustedCalibrationManifest = {
      format: CALIBRATION_MANIFEST_FORMAT,
      schemaVersion: 1,
      attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
      entries: [makeEntry()],
    };
    const populatedRawJson = canonicalJson(populatedManifest);
    const populatedSha = createHash('sha256').update(Buffer.from(populatedRawJson, 'utf8')).digest('hex');
    const populatedRegistry = createCalibrationRegistry({
      kind: 'verified_bytes',
      rawBytes: Buffer.from(populatedRawJson, 'utf8'),
      expectedSha256: populatedSha,
    });
    expect(populatedRegistry.trusted).toBe(true);
    expect(populatedRegistry.manifestSha256).toBe(populatedSha);
    expect(populatedRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'verified', reason: null });

    // Tampered raw JSON against shipped pinned SHA-256 fails closed
    const tampered = createCalibrationRegistry({
      kind: 'verified_bytes',
      rawBytes: Buffer.from(populatedRawJson, 'utf8'),
      expectedSha256: SHIPPED_CALIBRATION_MANIFEST_SHA256,
    });
    expect(tampered.trusted).toBe(false);
    expect(tampered.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'untrusted_manifest' });

    // Duplicate JSON keys fail closed even when the SHA-256 matches the duplicate-key raw bytes
    const rawDupJson = SHIPPED_CALIBRATION_MANIFEST_JSON.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
    const dupSha = createHash('sha256').update(Buffer.from(rawDupJson, 'utf8')).digest('hex');
    const dupRegistry = createCalibrationRegistry({
      kind: 'verified_bytes',
      rawBytes: Buffer.from(rawDupJson, 'utf8'),
      expectedSha256: dupSha,
    });
    expect(dupRegistry.trusted).toBe(false);
    expect(dupRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    })).toMatchObject({ calibrationStatus: 'unverified', reason: 'untrusted_manifest' });

    // calibrationRegistry.ts has zero filesystem, network, or .json imports
    const source = readFileSync(
      resolve(__dirname, '../../../../src/blueprint/ai/calibrationRegistry.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]node:(?:fs|http|https|net|tls|dns|dgram)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]+\.json['"]/);
  });

  test('PR 2C: two-stage calibrated triage unlock requires verified + (exact trial flag or manifest humanTrialPassed)', () => {
    // 1. Strict exact 'on' kill switch for BLUEPRINT_DISCOVERY_TRIAGE_TRIAL
    expect(isDiscoveryTriageTrialEnabled({})).toBe(false);
    expect(isDiscoveryTriageTrialEnabled({ [DISCOVERY_TRIAGE_TRIAL_ENV]: 'off' })).toBe(false);
    expect(isDiscoveryTriageTrialEnabled({ [DISCOVERY_TRIAGE_TRIAL_ENV]: 'ON' })).toBe(false);
    expect(isDiscoveryTriageTrialEnabled({ [DISCOVERY_TRIAGE_TRIAL_ENV]: ' on ' })).toBe(false);
    expect(isDiscoveryTriageTrialEnabled({ [DISCOVERY_TRIAGE_TRIAL_ENV]: 'true' })).toBe(false);
    expect(isDiscoveryTriageTrialEnabled({ [DISCOVERY_TRIAGE_TRIAL_ENV]: 'on' })).toBe(true);

    // 2. Failing calibration entry can never claim humanTrialPassed: true
    const invalidFailTrial = makeVerifiedManifest([
      makeEntry({ verdict: 'fail', gateFailures: ['brier_not_below_baseline'], humanTrialPassed: true }),
    ]);
    expect(createCalibrationRegistry({ kind: 'verified_bytes', ...invalidFailTrial }).trusted).toBe(false);

    const dest = canonicalDestination({
      kind: 'local_decisions',
      role: 'screener',
      canonicalBaseUrl: 'http://127.0.0.1:8787',
      requestedModel: 'kev-4b-2026-11-01',
    });

    // 3. Verified entry WITHOUT humanTrialPassed -> inactive when trial off, 'trial' when trial on
    const trialOnlyManifest = makeVerifiedManifest([makeEntry()]);
    const trialOnlyReg = createCalibrationRegistry({ kind: 'verified_bytes', ...trialOnlyManifest });
    const verifiedTrialOnly = trialOnlyReg.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(verifiedTrialOnly.matchedEntry?.humanTrialPassed).toBe(false);
    expect(resolveDiscoveryTriageGate(verifiedTrialOnly, false)).toEqual({ calibratedTriageActive: false, triageMode: 'inactive' });
    expect(resolveDiscoveryTriageGate(verifiedTrialOnly, true)).toEqual({ calibratedTriageActive: true, triageMode: 'trial' });

    // 4. Verified entry WITH humanTrialPassed: true -> 'released' even with trial flag off
    const releasedManifest = makeVerifiedManifest([makeEntry({ humanTrialPassed: true })]);
    const releasedReg = createCalibrationRegistry({ kind: 'verified_bytes', ...releasedManifest });
    const verifiedReleased = releasedReg.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [exactReply],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(verifiedReleased.matchedEntry?.humanTrialPassed).toBe(true);
    expect(resolveDiscoveryTriageGate(verifiedReleased, false)).toEqual({ calibratedTriageActive: true, triageMode: 'released' });
    expect(resolveDiscoveryTriageGate(verifiedReleased, true)).toEqual({ calibratedTriageActive: true, triageMode: 'released' });

    // 5. Unverified assessment ALWAYS resolves to inactive even when trial flag is on
    const unverifiedAssessment = releasedReg.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: dest,
      screenerSent: 1,
      screenerReplies: [{ receivedReply: true, ok: false, matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch' }],
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    expect(unverifiedAssessment.calibrationStatus).toBe('unverified');
    expect(resolveDiscoveryTriageGate(unverifiedAssessment, true)).toEqual({ calibratedTriageActive: false, triageMode: 'inactive' });
  });
});
