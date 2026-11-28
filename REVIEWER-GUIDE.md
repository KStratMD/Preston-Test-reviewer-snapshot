# Reviewer Guide

**Historical S5 local integration metrics, November16:** exact provisional structural source `778ae250366029c2a7932675744b4d6652375daa`, native Linux Node22.23.4/cloc1.98, production233655/total469486 TypeScript LOC. Raw test and coverage blocks are byte-identical to metadata9c8339e4d9775037e7a69c85897acaae81d4d2cb recording full source5928bfa5debea33631a47988fd9a1829858b5c4c. Raw three generated artifacts were copied byte-exact before provenance-only prose. Whole metrics JSON and numeric tokens remain actual generated output. This is not a new full-unit/core/package execution or evidence of actual F merge. Earlier F paragraphs below are historical component measurements, superseded for this S5 structural restamp.

**Historical November16 conditional F preparation metrics:** the structural source for that preparation was exact provisional normal merge `d8db0f23e34a8b4b25699212b8a4e701da76977b`, native Linux Node22.23.4/cloc1.98, production233655/total468948 TypeScript LOC. Raw test and coverage blocks remain those of metadata38e5696bcc68a7bef8caacb962d6f3d75d18fdf2 recording actual full source5bdd037c6ceedeb0847fa303bd29950031178825. This is not a new full local unit/core/package execution, nor proof that provisional P5 has merged. Raw generated artifacts were copied byte-exact before these provenance-only annotations; numeric values and whole metrics JSON remain actual generated output.

> PR1 result checkpoint, 2026-11-09: Tasks 1/1A and the supporting warning-compatibility correction have recorded native evidence at `0a0b2db8`, with covering checks at `25f55035`. These are source-qualified local results, not final-head CI, deployment or completed P3 acceptance. See [the PR1 source verification record](docs/review/p3-pr1-source-verification.md) for the application-gate composition, original CI unit profile and required F2/read-only B boundary.

Use this guide to verify the project from source. Start with quick checks, then inspect the evidence files.

## Quick Check

```bash
npm ci
bash scripts/bootstrap-review-tools.sh   # installs cloc + gitleaks + trufflehog (required by verify-metrics)
npm run typecheck
npm run check:any-budget
npm run check:strict-null-budget
npm run verify-metrics
```

`verify-metrics` regenerates `metrics.json` into a tmpdir and compares it
against the committed file. Regeneration shells out to `cloc`, so the
bootstrap step above is required on a fresh machine. Skip the bootstrap
only if the three tools are already present on `PATH`.
The comparison excludes `git_sha` and `generated_at`; a pass does not prove
ancestry or exact source identity. The test and coverage blocks are excluded
from the comparison too, so check them against the run the pull request cites.

## Metrics

Run `1795670762767-f2ffb60d` supplied the test and coverage reports from clean source `2fb0f780e3ff6c50f3371a772b9a4dab30d0b211` on WSL Ubuntu with Node 22.23.4. The metrics file records that source and generation time in `git_sha` and `generated_at`. The later bridge proof refresh measured TypeScript LOC with cloc 1.98 at `2ca4de4d131edd7ff8ae2965e4d87359b402b893`. [Evaluation evidence](EVALUATION.md), [PR1 verification record](docs/review/p3-pr1-source-verification.md), [P3 checkpoint review](docs/review/p3-pr2-development-review.md).

- DLP patterns: <!-- METRIC:dlp_patterns.count -->14<!-- /METRIC -->
- Connector partition: <!-- METRIC:connectors.production -->0<!-- /METRIC --> production, <!-- METRIC:connectors.production_ready -->5<!-- /METRIC --> production-ready, <!-- METRIC:connectors.beta -->1<!-- /METRIC --> beta, <!-- METRIC:connectors.demo_only -->11<!-- /METRIC --> demo-mode, <!-- METRIC:connectors.stub -->1<!-- /METRIC --> stub (verify with `npm run audit-status-claims`)
- Production TypeScript coverage scope LOC: <!-- METRIC:loc.production_ts -->233932<!-- /METRIC -->

Regenerate and validate:

```bash
npm run metrics:generate:authoring
npm run metrics:sync-tokens
npm run verify-metrics
```

Coverage interpretation note:

- `COVERAGE.md` explains how to read blended repo coverage versus safety-surface coverage, with a named per-file branch table for governance chokepoints.

## Source Evidence

High-signal files to inspect first:

- `src/connectors/NetSuiteConnector.ts`
- `src/connectors/SalesforceConnector.ts`
- `src/connectors/BusinessCentralConnector.ts`
- `src/connectors/HubSpotConnector.ts`
- `src/connectors/ShipStationConnector.ts`
- `src/services/ai/providers/OpenAIProvider.ts`
- `src/services/ai/providers/ClaudeProvider.ts`
- `src/services/ai/providers/OpenRouterProvider.ts`
- `src/services/ai/providers/LMStudioProvider.ts`
- `src/services/mcp/MCPAggregatorService.ts`
- `src/services/security/DLPService.ts`
- `src/utils/oauth1Helper.ts`

## Proof Cards

Each load-bearing component has a one-page proof card under `docs/review/proof-cards/` with a fixed schema (Status / Source / Tests / Live vs Fixture / Known Gaps / 60-second verification recipe). The audit script `npm run audit-proof-cards` (CI-gated) verifies every connector's `static readonly proofCard` path resolves to a Markdown file with the required sections, and that the card's `Status:` value matches the source-level `productionStatus`.

**Production-ready connector cards:** [NetSuite](docs/review/proof-cards/netsuite-connector.md) · [Salesforce](docs/review/proof-cards/salesforce-connector.md) · [Business Central](docs/review/proof-cards/business-central-connector.md) · [HubSpot](docs/review/proof-cards/hubspot-connector.md) · [ShipStation](docs/review/proof-cards/shipstation-connector.md)

**Beta / stub:** [Oracle (beta)](docs/review/proof-cards/oracle-connector.md) · [PayQuicker (stub)](docs/review/proof-cards/payquicker-connector.md)

**Service-level (18):** [AI Providers](docs/review/proof-cards/ai-providers.md) · [Audit Service](docs/review/proof-cards/audit-service.md) · [Cost Transparency](docs/review/proof-cards/cost-transparency.md) · [DLP Service](docs/review/proof-cards/dlp-service.md) · [Embedded Platform Adapters](docs/review/proof-cards/embedded-platform-adapters.md) · [Ephemeral Payload Retention](docs/review/proof-cards/ephemeral-payload-retention.md) · [Finance Central Operator](docs/review/proof-cards/finance-central-operator.md) · [Flow Templates](docs/review/proof-cards/flow-templates.md) · [Governance Service](docs/review/proof-cards/governance-service.md) · [Guarded-Write Ownership](docs/review/proof-cards/guarded-write-ownership-enforcement.md) · [MCP Aggregator](docs/review/proof-cards/mcp-aggregator.md) · [OAuth1 Helper](docs/review/proof-cards/oauth1-helper.md) · [Reconciliation Center](docs/review/proof-cards/reconciliation-center.md) · [Record Lineage](docs/review/proof-cards/record-lineage.md) · [Source-of-Truth Manifest](docs/review/proof-cards/source-of-truth-manifest.md) · [Strategic Positioning](docs/review/proof-cards/strategic-positioning.md) · [Sync Error Assist](docs/review/proof-cards/sync-error-assist.md) · [Workflow Central Operator](docs/review/proof-cards/workflow-central-operator.md)

Run the per-card verification block to reproduce its load-bearing claim from a fresh clone in under a minute. Run all cards with:

```bash
npm run audit-status-claims
npm run audit-proof-cards
```

## Full Verification

```bash
npm test
npm run test:integration
npm run test:coverage:ci -- --json --outputFile=test-summary.json
npm run metrics:generate:authoring
npm run metrics:sync-tokens
npm run verify-metrics
```

The coverage command may take materially longer than the quick check. It is the path that populates both Jest summary counts and `coverage/coverage-summary.json`. These commands are reproduction recipes, not a claim that every command ran on the final head. The retained November 9 CI unit run at `0a0b2db88f811373f795023860aac39c9c6a9c82` passed 17,801 tests with 10 pending across 813 suites; the separate core run passed 2,696 across 114 suites. The 25f covering results and qualified application/Jest-input composition are recorded in [the source verification checkpoint](docs/review/p3-pr1-source-verification.md). Final B must use the unchanged native verifier with `--include-test-coverage` and independently exact test/coverage comparisons; the generic quick-check command does not establish that receipt.

## Reviewer Command Card

A single block that reproduces every load-bearing claim from a fresh clone. Static checks (~60 seconds, no server needed) plus a live-endpoint probe (~30 seconds, boots a demo server in the background).

```bash
# Static verification — no server required (~60 seconds)
npm ci                              # lockfile-faithful install
npm test                            # unit suite
npm run typecheck                   # zero errors
npm run check:any-budget            # current ≤ cap
npm run check:strict-null-budget    # current == cap (monotonic)
npm run test:coverage:core          # load-bearing files; restamp on improvement
npm run audit-status-claims
npm run audit-proof-cards

# Live verification — boots demo server in the background (~30 seconds)
npm run demo:start-detached
npm run demo:wait
curl -s http://localhost:3000/api/metrics/review | jq '{schema_version, build_sha, metrics_git_sha, proof_cards: (.proof_cards | length)}'
curl -sI http://localhost:3000/api/metrics | head -n 3   # Prometheus exposition
npm run demo:stop-detached
```

The `/api/metrics/review` JSON response uses `BUILD_SHA` for `build_sha` and returns `unknown` when the environment variable is unset or blank. It separately exposes the retained `metrics.json` SHA as `metrics_git_sha`. The response also includes the metrics, proof-card statuses, and pointers to `EVALUATION.md` and `/api/compliance/dlp-patterns`. Metrics and proof-card reads are cached in-process for 60 seconds.


Historical first-publication refresh provenance (superseded structurally by this checkpoint): deterministic structural metrics were generated and verified on exact provisional source 0e93205a9897223de82417836104ab0f62154441; retained tests/coverage are the historical full-profile results at5bdd037c6ceedeb0847fa303bd29950031178825. No new full-unit/core or branch-head package execution is claimed. Final exact-head hosted CI remains required.
