# Business Central connectivity corrections

## Scope and ownership

Codex/OpenAI implements; independent Claude/Anthropic reviews the plan and final
diff. Windows host MSI, branch `codex/bc-connectivity-fixes-20261112`, base
`46bf57a5d4deef3b6633e85158233fea69fa046d` (verified live handoff authority).
Review effort requested: high; effective effort is not exposed.

The owner authorized the Business Central API URL and MCP health-check fixes,
regression tests and independent Claude review. No live ERP calls, credential
changes, deployment, push or merge are part of this local task. Rollback is a
revert of the resulting feature-branch commit.

## Plan for independent review

1. Correct the standard REST API root to
   `https://api.businesscentral.dynamics.com/v2.0/{tenant}/{environment}/api/v2.0`.
   Use one private URL helper for initial transport and metadata-client rebuild
   after company discovery. Preserve existing environment defaults and auth.
2. Replace MCP health's local tool-catalog check with an authenticated, bounded,
   read-only protocol probe. Prefer the already-installed MCP SDK's Streamable
   HTTP transport and Client initialization/ping, which handle JSON/SSE, protocol
   negotiation and session IDs, over a hand-written protocol implementation.
   Close the probe transport after every attempt. Reject missing credentials,
   unreachable/unauthorized/malformed responses and timeouts; invalidate rejected
   credentials. Disabled clients make no requests. Local listTools must not set
   connection status. connect must use the same real probe; existing business
   tool dispatch remains unchanged and is not claimed live-compatible.
3. Add failing regressions before production edits: complete URLs through real
   Axios with a controlled adapter (explicit/default environment and company
   discovery); MCP success with actual protocol responses, failure after earlier
   success, HTTP/auth/protocol errors, disabled/missing-token and timeout behavior.
   Mock only the external transport, not the MCP SDK or connector methods.
4. Run the focused connector/authentication/MCP profiles, typecheck, lint, core
   coverage and budget gate. Update only required coverage improvements, never
   loosen ratchets. Run pertinent source/proof-card gates; record exact results.
5. Obtain Claude's final adversarial review, resolve actionable findings, close
   the temporary handoff assignment and commit only task-owned changes locally.

Acceptance: the regressions fail on the base and pass after the fix; the scoped
checks pass and Claude reports no unresolved actionable findings. This does not
establish live tenant acceptance or full Business Central MCP tool support.

## Sources

- [Microsoft API endpoints](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/endpoints-apis-for-dynamics)
- [MCP ping contract](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/ping)
- [Microsoft MCP overview](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/ai/mcp-overview)

## Original local review and verification

Implementation and independent Claude plan/diff reviews were complete at the
original local checkpoint. PR-level review and CI are tracked in [PR #1471](https://github.com/KStratMD/Preston-Test/pull/1471).

- Windows Node v22.23.1; clean focused baseline: 80 tests passed across the
  connector, authentication-cache and existing MCP client suites.
- Regression-first run: 20 failed and 35 passed across the authentication-cache
  and new MCP health suites. Failures reproduce the missing API prefix (including
  the metadata rebuild) and false connection status. No production files changed.
- Both runs used Jest's fast configuration, explicit `--runTestsByPath` and
  `--testMatch '**/tests/unit/**/*.test.ts'`. The override is necessary because
  Jest's Windows expansion of `<rootDir>` in this `.codex` worktree produces a
  malformed glob; the initial unmodified command discovered zero tests. The
  override retains the explicit selected test paths and all other configuration.
- Claude Code 2.1.318 initially returned `usage_limit_reached`. The Antigravity
  CLI's Claude Opus 5.5 route then completed a read-only plan review (conversation
  `19343e40-74c1-4eee-997c-2f5a0d0bb720`) and two read-only diff reviews.
  The first diff review found an unused-state race and weak failure assertions;
  these were corrected. Its conditional URL-version concern was inapplicable
  because `apiVersion` is a readonly `v2.0` field. The final review
  (`9646dc30-3dab-4af5-9d55-f6b1f5894a08`) reported CLEAR with no unresolved
  actionable defects. Review was source/diff inspection; Claude did not run tools.
- Focused verification: 102 passed across four suites. Typecheck and lint passed.
  Core coverage: 2,700 passed across 114 suites; the connector's line and
  statement gains were recorded in `.core-coverage-budget.json`, then its gate
  passed. The any and strict-null budgets, shared-handoff, inbound-links,
  status-claims and proof-card gates passed.
- MCP health now probes authenticated initialize/ping with the installed SDK,
  aborts within five seconds, attempts session termination and closes the
  transport. This establishes endpoint reachability and protocol response,
  not live Business Central tool-call compatibility or tenant, environment and
  company binding. Microsoft's MCP service may require those connection headers
  from hosts without headerless negotiation; this preview adapter does not
  supply them. No tenant credentials or external ERP endpoint were exercised.
- Raw local logs are in the ignored worktree directory
  `output/bc-connectivity/`: `baseline.log`, `red.log`, and
  `plan-review.json.log`. They are not publication or live ERP evidence.

## PR #1471 rebased checkpoint (verified 2026-11-13 UTC)

- Executor: Codex/OpenAI on host MSI in the Windows worktree
  `%USERPROFILE%\.codex\worktrees\bc-connectivity-fixes\Preston-Test`, branch
  `codex/bc-connectivity-fixes-20261112`. The rebased base was
  `7c5966ccce0da8c4f7ef6472d039e39b1c116e8b`; the pinned review head was
  `cd90ed752af16313e21f513bbde06ea8dc90dfc9`. Current PR identity must be
  read from [PR #1471](https://github.com/KStratMD/Preston-Test/pull/1471).
- Linux gate: `/home/kstratmd/repos/bc-pr-parity-20261113` at tested source
  `d8e6a574d71b8cccf3cf86441a1472bcbd05983a`, Node 22.22.2. The full
  coverage profile passed 18,804 tests, skipped 10, and passed 841 suites with
  one skipped. Its local log is `/tmp/bc-pr-rebased-coverage-ci.log`; the
  `test-summary.json` and coverage files supplied the metrics re-stamp.
  Strict metrics verification passed again at `cd90ed752af16313e21f513bbde06ea8dc90dfc9`.
- `git range-diff` found all 11 source/test patches equivalent to the earlier
  Copilot-reviewed branch; two superseded metrics commits were replaced by the
  new re-stamp. Claude Opus 5.5 independently cleared the code fixes before the
  rebase. A substitute independent Codex reviewer of the rebased head found the
  stale status claims corrected in this follow-up. Copilot cleared the earlier
  reviewed tree; rebased-head Copilot review and final CI remain PR gates.
- No live Business Central, Entra, NetSuite, or MCP tenant call was made.
