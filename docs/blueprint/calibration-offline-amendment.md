# Calibration-Only Offline Spec Amendment — Blueprint Discovery Screening

**Scope:** Standalone offline calibration harness (`scripts/blueprint-discovery-calibrate.mjs` and `src/blueprint/discovery/calibration.ts`) only.  
**Parent specification:** [Blueprint AI integration design](../superpowers/specs/2026-11-29-blueprint-ai-integration-design.md) (sections 6.2, 6.5, and 7).  
**Benchmark protocol:** [Frozen benchmark protocol](../../tests/fixtures/blueprint-benchmark/protocol.json).

## 1. Narrow Amendment

Section 6.2 of the Blueprint AI integration design requires the **Workbench runtime host** to discard the raw provider-reported `body.model` string and record only the requested model plus a match status. Section 6.5 reserves comparative quality evaluation and its request budget for separate owner approval.

This calibration-only amendment grants a strictly bounded exception **only** to the standalone offline calibration collector (`scripts/blueprint-discovery-calibrate.mjs collect`):

1. **Serving model capture in offline calibration datasets only.** The standalone offline collector may record each evaluated response's exact self-reported `body.model` string (`observedServingModel`) alongside the normalized four-class probability distribution and predicted label inside an isolated calibration dataset JSON file. Calibration reports and candidate records emitted by `score` never persist raw drifted model strings — they report only aggregate audit counts (`expectedServingModel`, `allEvaluatedMatchExpected`, `mismatchCount`, and `distinctObservedCount`).
2. **Workbench runtime boundary unchanged.** The Workbench and Guided Practice runtime hosts continue to discard raw `body.model` before any DTO, engagement file (`.squire-engagement*.json`), or AI activity log (`blueprint-session-activity.json`, `blueprint-launch-activity.json`) is written. The standalone CLI resolves realpaths to refuse output paths targeting Workbench files or activity logs and refuses loopback connections targeting live Workbench/Practice listener ports.
3. **Explicit owner authorization, spend budget, and credential confinement required.** Running `scripts/blueprint-discovery-calibrate.mjs collect` fails closed unless:
   - the process runs in a diagnostics-safe launch posture (Spec Section 7);
   - the operator supplies `--corpus-authorization <corpusName>` matching the adjudicated corpus name;
   - the operator supplies `--max-requests <int>` and `--max-spend-usd <number>` (plus `--estimated-cost-per-request-usd <number>` for hosted endpoints; both must be strictly positive for hosted endpoints). Spend gating enforces the caller-supplied per-request estimate against `--max-spend-usd` in exact integer micro-dollars before any dispatch;
   - the operator passes `--acknowledge-calibration-amendment` confirming this calibration-only scope; and
   - hosted credentials are supplied only via `--api-key-file <path>` (never `--api-key` on the command line and never `BLUEPRINT_*_API_KEY` environment variables), registered in `SecretRegistry`, and screened via `scanSink` on every outbound request, inbound response, and output file.
4. **Network-free offline scoring and separate schema boundary.** `scripts/blueprint-discovery-calibrate.mjs score` and [calibration.ts](../../src/blueprint/discovery/calibration.ts) execute with zero network module imports or calls over local-filesystem JSON inputs only (UNC network paths are rejected). They use separate strict schemas (`CalibrationDatasetSchema` for the offline dataset and `MeasuredCalibrationRecordSchema` carrying `qualityEvidence: 'measured_calibration'`) and leave the `contract_only` and `provisional_development_keys` literals in [evaluate.ts](../../src/blueprint/discovery/evaluate.ts) and all `l1*` protocol modules completely unchanged.
5. **No cryptographic attestation and no automatic activation.** Self-reported `observedServingModel` is not cryptographic attestation of model weights. A passing `MeasuredCalibrationRecord` emitted by `score` is atomically bound to `(datasetDigest, protocolDigest, reportDigest, endpoint, expectedServingModel, task, rubricVersion, rubricDigest)` using `SCREEN_RUBRIC_DIGEST` from [screening.ts](../../src/blueprint/discovery/screening.ts), and remains a candidate record until independently owner-approved in a trusted calibration manifest.
