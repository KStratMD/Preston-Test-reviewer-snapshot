# Evaluation Evidence

**Bridge proof structural refresh, November 25.** WSL Ubuntu with cloc 1.98 measured 470,740 total and 233,932 production TypeScript lines at `2ca4de4d131edd7ff8ae2965e4d87359b402b893`. The change pins the repaired helper's bytes in the bridge proof and adds a changed-byte control outside the unit coverage profiles. The test and coverage figures come from the deep-freeze run below.

**Engagement deep-freeze repair metrics, November 25.** WSL Ubuntu with Node 22.23.4 and cloc 1.98 measured the source at `2fb0f780e3ff6c50f3371a772b9a4dab30d0b211`. Combined run `1795670762767-f2ffb60d` passed 19,784 tests with ten skips and zero failures across the main and Blueprint coverage profiles. The separate core profile passed 2,702 tests and matched all 87 file budgets. Strict metrics verification passed after the documentation tokens were synced.

**Legacy evidence teaching structural refresh, November 21 (historical).** WSL Ubuntu with cloc 1.98 measured 470,688 total TypeScript lines and 233,923 production TypeScript lines at `64fae4fa457822ad7f8836d3981cef9a7a7bb65b`. The test and coverage figures came from the November 20 Guided Practice run below.

**Reviewer mirror structural refresh, November 21 (historical).** WSL Ubuntu with cloc 1.98 measured 470,663 total TypeScript lines and 233,923 production TypeScript lines at `08f494160ab924887ebbf2eb82888001f255b1e4`. That refresh retained the test and coverage figures from the November 20 Guided Practice run.

**Guided Practice feedback and retention metrics, November 20 (historical).** WSL Ubuntu ran both coverage profiles on clean source `486681c43627dc5fb8ee0069cdb2bdc55affbf85` with Node 22.23.4. Run `gpe-1494-followup-1795235807` recorded 19,780 passing tests, ten skips and zero test or suite failures. A separate core profile passed 2,702 tests and matched all 87 file budgets.

**Workbench runner admission metrics refresh, November 20 (historical).** WSL Ubuntu ran both coverage profiles on clean source `44ac1c38c6b68abac0bb502fef4d58423331783a` with Node 22.23.4. Run `1795208483112-624f8183` recorded 19,779 passing tests, ten skips and zero test or suite failures. The same checkout produced the test, coverage and LOC fields using the coverage reports and cloc 1.98. The separate core profile passed 2,702 tests and matched all 87 file budgets. Strict metrics verification passed after syncing the documentation tokens.

**Workbench heap refusal metrics refresh, November 20 (historical).** WSL Ubuntu ran both coverage profiles on clean source `511c6f2158949972a6300e118e3e293768598efa` with Node 22.23.4. Run `1795194671302-6a6eb75d` recorded 19,777 passing tests, ten skips and zero test or suite failures. The same checkout produced the test, coverage and LOC fields using the coverage reports and cloc 1.98. The separate core profile passed 2,702 tests and matched all 87 file budgets. Strict metrics verification passed after syncing the documentation tokens.

**Curriculum provenance metrics refresh, November 19 (historical).** The clean Linux checkout at `9612077b6dc9d7829847c1281653456f8330a1b8` ran both coverage profiles under Node 22.23.4. Combined run `1795149242926-60bef5fc` recorded 19,775 tests passed, ten skipped and zero failed tests or suites. The test, coverage and LOC fields all come from this run and source, using cloc 1.98. Total TypeScript LOC reached 470,424, with 233,852 production TypeScript lines. The separate core profile passed 2,702 tests and matched all 87 file budgets. Strict metrics verification passed after syncing the documentation tokens.

**S7 full metrics refresh, November 19 (historical).** The clean Linux checkout at `43f8b366b7b63bc82cc122b9e01f6bae3adfbad8` ran both coverage profiles with Node 22.23.4. The combined run `1795140422027-d8dcc7c9` recorded 19,772 tests passed, 10 skipped, and zero failed tests or suites. `node scripts/generate-metrics.mjs --require-cloc` used that run's test and coverage reports and cloc 1.98. The same checkout measured 470,359 total TypeScript LOC and 233,852 production TypeScript LOC. Its SHA and the generation time are recorded in `metrics.json`. The separate core profile passed 2,702 tests and matched all 87 file budgets.

**S7 structural restamp, November 19 (historical).** At `92264087f7`, the clean Linux checkout measured the increase from 470,216 to 470,359 total TypeScript LOC. The first restamp retained the November 18 test and coverage data. The full S7 refresh superseded that first restamp.

**S6 legacy field reference structural restamp, November 19 (historical):** only the `loc` block changed: production TypeScript LOC from 233,721 to 233,852 and total from 469,829 to 470,216, for the new `src/blueprint/practice/schemaReference.ts` and its tests. It was regenerated with `npm run metrics:generate:authoring` on Windows from the clean tracked tree of source `f6121055f1` (S6 rebased onto Working-Branch `468b55e06a`); only the `loc` block was taken from that regeneration. The tests and coverage blocks, `git_sha` and `generated_at` are carried forward unchanged from the November 18 run below, so they do not yet reflect the S6 source; `git_sha` still names that run's source.

**Default-deadline structural restamp, November 19 (historical):** only `loc.total_ts` changed, from 469,729 to 469,829, for the test lines that the default-deadline proof adds. It was regenerated with `npm run metrics:generate:authoring` on Windows from the clean tracked tree of source `ac3bbc0787f4dbb843a42295211630663eafb196`; only the `loc` block was taken from that regeneration. The production TypeScript LOC, the tests and coverage blocks, `git_sha` and `generated_at` are carried forward unchanged from the November 18 run below, so `git_sha` still names that run's source, not the source of this total.

**Worker heap guard metrics, November 18:** `metrics.json` was generated at source `0727a2f292b0dea373c30b9e0addf464520e816f`, on native Linux with Node 22.23.4 and cloc 1.98. It came after a full `npm run test:coverage:ci -- --json --outputFile=test-summary.json` run of both coverage profiles at that commit: 869 suites and 19,602 tests, with coverage merged across the profiles. Production TypeScript LOC 233,721; total 469,729. `verify-metrics --include-test-coverage` passed in the same run. The tests, coverage and LOC blocks all come from that one run. The S5 structural restamp (`778ae250`, with test and coverage inputs from `5928bfa5`) and the earlier F paragraphs below are historical.

This page is the reviewer-facing index for claims that should be checked against code, not against historical wiki prose.

## Current Metrics

- DLP pattern registry: <!-- METRIC:dlp_patterns.count -->14<!-- /METRIC --> patterns, extracted from `src/services/security/DLPService.ts`.
- Connector status partition (Phase 3 honest scope labeling, audited by `npm run audit-status-claims`): <!-- METRIC:connectors.production -->0<!-- /METRIC --> production, <!-- METRIC:connectors.production_ready -->5<!-- /METRIC --> production-ready, <!-- METRIC:connectors.beta -->1<!-- /METRIC --> beta, <!-- METRIC:connectors.demo_only -->11<!-- /METRIC --> demo-mode, <!-- METRIC:connectors.stub -->1<!-- /METRIC --> stub, <!-- METRIC:connectors.unknown -->0<!-- /METRIC --> awaiting tags.
- Production TypeScript coverage scope LOC: <!-- METRIC:loc.production_ts -->233932<!-- /METRIC -->.
- Total TypeScript LOC: <!-- METRIC:loc.total_ts -->470741<!-- /METRIC -->.

`metrics.json` contains the measured values. Its `git_sha` and `generated_at` fields identify the source and generation time of the current metrics refresh. `verify-metrics` compares the deterministic structural metrics and documentation tokens. Earlier inputs are documented in the [PR1 verification record](docs/review/p3-pr1-source-verification.md) and the [P3 checkpoint review](docs/review/p3-pr2-development-review.md). The commands below regenerate metrics from the inputs available when they run.

```bash
npm run metrics:generate:authoring
npm run metrics:sync-tokens
npm run verify-metrics
```

## Evidence Pointers

- Coverage posture and scope framing: `COVERAGE.md` (explains blended repo coverage vs. safety-surface coverage and lists core per-file branch coverage).

- NetSuite OAuth1 HMAC-SHA256 signing: `src/connectors/NetSuiteConnector.ts:371` and `src/utils/oauth1Helper.ts:59`.
- Salesforce OAuth2 token flow and authenticated API calls: `src/connectors/SalesforceConnector.ts:432`, `src/connectors/SalesforceConnector.ts:465`, `src/connectors/SalesforceConnector.ts:489`.
- Business Central OData v4 wiring: `src/connectors/BusinessCentralConnector.ts:74`, `src/connectors/BusinessCentralConnector.ts:111`, `src/connectors/BusinessCentralConnector.ts:127`.
- HubSpot CRM API wiring: `src/connectors/HubSpotConnector.ts:127`, `src/connectors/HubSpotConnector.ts:141`, `src/connectors/HubSpotConnector.ts:210`.
- ShipStation API wiring: `src/connectors/ShipStationConnector.ts:177`, `src/connectors/ShipStationConnector.ts:178`, `src/connectors/ShipStationConnector.ts:203`.
- AI provider HTTP calls: `src/services/ai/providers/OpenAIProvider.ts:284`, `src/services/ai/providers/ClaudeProvider.ts:301`, `src/services/ai/providers/OpenRouterProvider.ts:312`, `src/services/ai/providers/LMStudioProvider.ts:271`.
- MCP auto-redaction path: `src/services/mcp/MCPAggregatorService.ts:215`.
- DLP registry and redaction path: `src/services/security/DLPService.ts:181`, `src/services/security/DLPService.ts:506`, `src/services/security/DLPService.ts:526`.

## Proof Cards

Per-component evidence in a fixed schema (Status / Source / Tests / Live vs Fixture / Known Gaps / 60-second verification recipe). One short Markdown file per load-bearing component; a hostile reviewer can run the verification block from any card and reproduce the load-bearing claim. The schema is enforced by `npm run audit-proof-cards` (CI-gated).

**Production-ready connector cards:**
- [NetSuite Connector](docs/review/proof-cards/netsuite-connector.md) — OAuth1 HMAC-SHA256, sandbox `TSTDRV2698307` tested
- [Salesforce Connector](docs/review/proof-cards/salesforce-connector.md) — OAuth2 Resource Owner Password Credentials (`grant_type=password`), REST API
- [Business Central Connector](docs/review/proof-cards/business-central-connector.md) — OData v4 CRUD + auth; authenticated live `$metadata` retrieval is implemented, with no production fixture fallback and no live-tenant acceptance yet
- [HubSpot Connector](docs/review/proof-cards/hubspot-connector.md) — CRM v3 (contacts, companies, deals, tickets)
- [ShipStation Connector](docs/review/proof-cards/shipstation-connector.md) — 3PL v2 API (orders, shipments, warehouses)

**Beta / stub:**
- [Oracle Connector](docs/review/proof-cards/oracle-connector.md) — `Status: beta`; ORDS REST scaffolding, API depth thin
- [PayQuicker Connector](docs/review/proof-cards/payquicker-connector.md) — `Status: stub`; explicit "not yet implemented" throw

**Service-level:**
- [AI Providers](docs/review/proof-cards/ai-providers.md) — OpenAI, Claude, OpenRouter, LMStudio + IntelligentProviderRouter
- [Audit Service](docs/review/proof-cards/audit-service.md) — monotonic-sequence audit log
- [Cost Transparency](docs/review/proof-cards/cost-transparency.md) — DB-durable rollups + measured/estimated provenance
- [DLP Service](docs/review/proof-cards/dlp-service.md) — 14-pattern registry + 6/8 field-gating split
- [Embedded Platform Adapters](docs/review/proof-cards/embedded-platform-adapters.md) — NetSuite SuiteApp + BC AL host-bootstrap
- [Ephemeral Payload Retention](docs/review/proof-cards/ephemeral-payload-retention.md) — hourly reaper for expired ephemeral payloads
- [Finance Central Operator](docs/review/proof-cards/finance-central-operator.md) — OCC-safe approve-to-apply loop
- [Flow Templates](docs/review/proof-cards/flow-templates.md) — FlowExecutor governed transform→validate→scan→dispatch
- [Governance Service](docs/review/proof-cards/governance-service.md) — Commit-2 unification + per-tenant posture + SOC 2 scope
- [Guarded-Write Ownership Enforcement](docs/review/proof-cards/guarded-write-ownership-enforcement.md) — `guardedWrite()` single chokepoint
- [MCP Aggregator](docs/review/proof-cards/mcp-aggregator.md) — auto-redact path at `MCPAggregatorService.ts:215`
- [OAuth1 Helper](docs/review/proof-cards/oauth1-helper.md) — HMAC-SHA256 signing primitive
- [Reconciliation Center](docs/review/proof-cards/reconciliation-center.md) — DB-durable exception tracking
- [Record Lineage](docs/review/proof-cards/record-lineage.md) — four-event-type per-record chain
- [Source-of-Truth Manifest](docs/review/proof-cards/source-of-truth-manifest.md) — 11-entity ownership declarations
- [Strategic Positioning](docs/review/proof-cards/strategic-positioning.md) — strategic-claims gate
- [Sync Error Assist](docs/review/proof-cards/sync-error-assist.md) — poll/webhook → AI suggest → approve → NetSuite write
- [Workflow Central Operator](docs/review/proof-cards/workflow-central-operator.md) — DB-durable instances/tasks + ADR-019 reference payload

Authoring template: `docs/review/proof-cards/_template.md`. To add a card: copy the template, fill in the sections, set the production connector's `static readonly proofCard = '...'` field on its class, and re-run `npm run audit-status-claims && npm run audit-proof-cards`.

## Known Gaps

The metrics system is now wired, but it is still honest about missing upstream evidence:

- The historical 0a CI unit summary recorded 17,801 passed, zero failed, 10 pending and 813 suites; its coverage totals are 75.45% lines, 66.16% branches, 77.55% functions and 75.08% statements. These are not a new final-head test run.
- On a fresh checkout without the original generated inputs, generation reports missing test/coverage fields. A populated artifact alone is not provenance; use the source-qualified [verification record](docs/review/p3-pr1-source-verification.md).
- Module count remains missing until Phase 8 adds a future module registry.
