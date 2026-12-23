# Blueprint remediation: local verification

Historical local checkpoint before PR #1475 review. The later product corrections
and final delivery evidence are in the [publication follow-up record](2026-11-14-blueprint-publication-followups.md).
The source and archive receipts below remain evidence for this original checkpoint,
not a claim that the later revisions were already tested here.

Date: 2026-11-14 (America/Denver).

Owner authorization: fix the reviewed issues locally, keep the main dependency
candidate separate, rebuild and thoroughly test the package, and ask before
publication or merging. This record grants no additional authority.

Executor: Codex, OpenAI, host MSI. Windows worktree:
`%USERPROFILE%\.codex\worktrees\blueprint-final-validation\Preston-Test`.
Branch: `codex/blueprint-final-validation-20261114`, base
`60de9065e0ebe925014b9f7df661d3eb0d6783da`.

## Changes

- Diagnostic traversal charges cumulative escaped ancestor-path bytes before
  constructing diagnostic paths. Work exceeding 2 MiB or 100,000 visits refuses
  with `design_response_limit`. Existing admitted-document bounds still protect
  the earlier mapping digest; this is not a claim of pre-digest preflight.
- Design review and catalog mutations project the server's current
  `releaseReview` mapping and contract checks back into the display fields.
- P5 binding deduplicates exact resolved entities and refuses aggregate coverage
  outside the existing binding schema, rather than returning an invalid result.
- The concurrency regression uses controlled gates instead of wall-clock margins.
- `npm run test:blueprint-design-aids` executes the existing browser journeys;
  `--package-root <directory>` exercises installed product modules and assets.
- The standalone closure includes the 71 compiler-discovered sources. Its loader
  scanner retains blanket rejection of alternate `.require` loaders; the private
  byte-budget method was renamed to avoid needing a scanner exemption.
- Windows archive permission checks account for NTFS. Linux-produced delivery
  archives still require executable launcher bits. Existing POSIX-only tests
  retain their existing exclusions; no new blanket test skips were added.

## Evidence

Product source tested and packaged:
`9c183c3a739ab453f3c169a9a97b4f2e86d1a32c`.
Later evidence/metrics-only commits do not change those product files.

Windows: Node 22.23.1. Linux parity: WSL Ubuntu, Node 22.22.2, exact-SHA checkout
`/home/kstratmd/repos/codex-gates/blueprint-final-20261114`.

- Windows standalone tests: 35 passed, 0 failed, 3 existing POSIX-only exclusions.
- WSL standalone tests: 42 passed, 0 failed, 0 skipped.
- Focused Windows diagnostic/API/UI tests: 273 passed; bridge tests: 309 passed.
  Portability and controlled concurrency: 49 passed. Reconciliation-core and
  corrected display-state tests: 63 passed.
- Fresh offline global installs succeeded with separate empty npm caches on both
  operating systems, using `--offline --ignore-scripts --no-audit --no-fund`.
- The installed archive passed the complete manual/assisted P4 browser
  journey, including hostile content, external-request denial, narrow viewport,
  keyboard operation, oversized response refusal, preserved checks and cleanup,
  on Windows and WSL/Linux. The Linux checkout had metrics-only changes during
  that browser run; the installed package retained its clean source identity.
- Both actual installed launchers completed a browser step on both operating systems without
  page errors or external requests. Separate real-console Ctrl+C tests stopped
  both launchers; ports 62510 and 51962 closed, and an exact installed-path process
  inventory found no remaining Node launcher process. The console wrapper
  returned exit 1 on interruption; that is not represented as graceful exit 0.
- Full WSL unit/coverage run: `npm run test:coverage:ci`, exit 0, 18,815 passed,
  10 skipped, 842 passing suites of 843 total, two snapshots passed, 1025.849 s.
  Core coverage: 2,702 passed in 114 suites; budget passed (87 files matched).
- Typecheck, lint, any budget, audit allowlist, status claims, proof cards,
  documented skips, shared handoff and inbound links passed locally.
  No hosted CI is claimed.

The complete full-run terminal totals were transcribed into `test-summary.json`
for metrics generation; the run was not requested with Jest's JSON output flag.
The raw exit-0 log is preserved beside that summary. These totals are from one
complete run, not a sum of failed runs and targeted reruns. Coverage is from that
same full run. Metrics and synchronized documentation tokens were regenerated
using cloc in WSL; `node scripts/verify-metrics.mjs --include-test-coverage`
exited 0 against those artifacts.

Local artifact/evidence directory:
`C:\tmp\blueprint-final-package-20261114`.
Tarball SHA-256:
`eb45ee5ccb2169bebce0fba44a7aeb3a75ddda80a25e2c34a965a9565076b295`.
The original package under `C:\tmp\blueprint-package-20261113` is preserved.

## Separate main dependency candidate

Worktree `%USERPROFILE%\.codex\worktrees\main-hono-remediation\Preston-Test`,
branch `codex/main-hono-remediation-20261114`, commit
`ae57376d09df35bdcde2b0d3e51b30c1ebe91e9c`, base
`f9eff3f235d648e22cc1f8a5689daeaff691571a`.
Only the two Hono lock entries change; the lockfile matches the already-integrated
refresh. Windows clean install, 130 dependency tests, 37 MCP consumer tests,
typecheck, lint, installed versions and registry integrity passed. The seven
targeted audit findings cleared; two previously allowlisted Azure findings remain.
Neither main nor Working-Branch has been changed remotely by this task.

## Review and remaining boundaries

Claude Opus 5.5 reviewed the plan with requested effort high. Its assumption that
the integration branch still had old Hono versions was rejected using the actual
lockfile; main alone needed the separate candidate. Final Opus diff review hit
`usage_limit_reached` (reported reset 16:10 America/Denver), so no Opus final
clearance is claimed. Explicit substitute local review: Codex/OpenAI, model
unknown (effective backend not exposed), host MSI, read-only range
`60de9065e0ebe925014b9f7df661d3eb0d6783da` through
`9c183c3a739ab453f3c169a9a97b4f2e86d1a32c`; verdict: no actionable product
findings. The reviewer independently surveyed the plans/specifications and
challenged this record and the P3 amendment. Earlier independent runtime probes
also passed. The missing substitute-review provenance was corrected in these
records. Cross-provider final review remains pending. Copilot and hosted CI await
authorized publication.

This work does not implement P4 E/F, P5 O3, P6, live adapters, ERP effects or the
shelved automated release-proof program. The owner's manual-install decision is
preserved. See the [P3 delivery split](../superpowers/plans/2026-11-06-blueprint-p3-delivery-split.md),
[P4 plan](../superpowers/plans/2026-11-01-blueprint-p4-design-assistance.md),
[P5 plan](../superpowers/plans/2026-11-01-blueprint-p5-connected-pilot.md) and
[owner decisions](../superpowers/plans/2026-11-06-blueprint-owner-decisions-and-execution.md).
