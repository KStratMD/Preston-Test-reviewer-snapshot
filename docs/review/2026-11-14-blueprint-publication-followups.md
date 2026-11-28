# Blueprint publication follow-ups and final local package

Historical pre-merge review/package record. The owner later authorized both
clean squash merges; see the [merge closeout](2026-11-14-blueprint-merge-closeout.md)
for their actual SHAs and separate push-event CI evidence. Earlier approval
boundaries below describe their time of writing, not the later owner instruction.

Date: 2026-11-14, America/Denver. Owner authorized publishing separate PRs, not
merging: [dependency #1474](https://github.com/KStratMD/Preston-Test/pull/1474)
targets main; [Blueprint #1475](https://github.com/KStratMD/Preston-Test/pull/1475)
targets Working-Branch. The earlier [local checkpoint](2026-11-14-blueprint-remediation-verification.md)
is retained as historical evidence.

## Review dispositions

Claude Opus 5.5, requested high effort, reviewed the published candidate and found
one medium contract mismatch: a traversal-work refusal was described as an oversized
response. The correction introduces `design_diagnostic_work_limit`, documents the
separate conservative 2 MiB cumulative escaped-path / 100000-visit work budget,
and preserves the original complete-response limits and `design_response_limit`.
The user sees the appropriate reason, and no partial diagnostics are returned.
See the [specification](../superpowers/specs/2026-11-01-blueprint-p4-design-assistance-design.md).

The regression counts serialized slot bytes for ASCII, control and multibyte
ancestor keys. Moving the charge after serialization made all three fail before
the correct implementation was restored. Tests also cover just below/above the
byte bound and exactly 100000 / 100001 visits under that byte bound.

The review also prompted correction of the archive permission handling. An actual
Windows npm 10.9.8 matrix packed root-level bins as 0755 but nested bins as 0644,
on both ASCII and Unicode paths. Verification now requires 0755 on every OS.
A build-only normalizer changes exactly the two regular launcher USTAR mode
fields and their header checksums before hashing the archive. All payloads and
unrelated tar bytes remain unchanged; correct archives are not rewritten.
Eighteen tests use actual npm output and npm's independent tar Header decoder,
with malformed/duplicate/missing/link/extension-header refusal controls. The
main standalone profile imports these tests so existing invocations execute them.
The helper is deliberately limited to trusted npm-generated USTAR, not a general
tar extractor or a remote-input parser.

Direct `node:util/types` imports retain the narrow original builtin allowlist.
The existing behavior of other client actions outside catalog/review updates,
and the fail-closed `unresolved` result for coverage outside the binding contract,
remain explicitly outside these fixes. Package-mode browser fixtures and
expected-value helpers are repository-owned; product modules, workers and assets
come from the installed package. No repository-free consumer proof is claimed.

Installed validation then exposed a practice-server upload-reset race. A real
HTTP repro failed before the fix for oversized uploads, and stalled/pipelined
controls failed framing or complete-response assertions. The practice server now
uses the same bounded drain as the previously reviewed workbench server: send a
length-delimited rejection, drain without dispatch, and finish on request end or
after 250 ms. Four regression cases and both server suites pass (44 tests).
Installed-probe errors now identify server/case and retain the cause; no retry or
weakened assertion was added. The builder-isolation fixture also copies its new
helper dependency, closing the earlier module-not-found failure.

Opus found no actionable issue in the separate Hono patch. On 2026-11-14 the owner
explicitly accepted it as substantive reviewer for #1474 because Copilot excluded
the lockfile, and authorized final CI, while withholding merge authorization.
The identical-tree CI head is `a89960d4a460b3fd2aaa13952a44db9df54469e1`.

Opus follow-up on the Blueprint corrections returned a weekly usage limit, with
reported reset November 17 at 17:00 America/Denver; no final Opus clearance is
claimed. Explicit substitute reviewer: Codex/OpenAI, effective model unknown,
host MSI, read-only review through product SHA below; no actionable source
findings after the visit-boundary correction. The practice executor and root
also completed separate plan/diff review. Copilot reviewed the earlier head with
zero inline findings, but excluded lifecycle.js and could not inspect local
archive/logs; the corrected head needs its own review. Latest review/hosted CI
state belongs to the PR, not this dated local record.

Copilot's subsequent review of `7f36acee04f87f2ba0f0046348f0e5aa2096b33f`
identified two documentation inconsistencies. The P4 plan now records the dated,
diagnostics-only `jsonStringByteLength` import exception already enforced by the
portability guard. The handoff now labels the repairs as implemented candidates
pending merge, separates the historical pause from the resumed lane, and directs
the next session to review/CI and owner approval instead of restarting those
fixes. These are documentation-only corrections; they do not change the package.

## Final local artifact and verification

Product/source SHA: `6c8c891897be3e74434a8e9908f8f7032f0331f7`.
Archive: `squire-blueprint-workbench-0.1.0.tgz`, built from clean source on WSL
Ubuntu, Node 22.22.2. SHA-256:
`df5fd211540839b4cc075a8fcfb792eaccd41cbb8616b6dd13deb21480676150`.

Owner-local artifact/log directory:
`C:\tmp\blueprint-final-package-20261114-r3`. Earlier archives are preserved.
Windows executor worktree:
`%USERPROFILE%\.codex\worktrees\blueprint-final-validation\Preston-Test`.
Linux parity checkout:
`/home/kstratmd/repos/codex-gates/blueprint-r3-20261114`.

- Windows Node 22.23.1: 54 standalone tests passed, zero failed, three existing
  POSIX-only exclusions; Linux: 61 passed, zero failed/skipped.
- Final-source focused unit profile: 419 passed across eight suites. Final-source
  core coverage: 2702 passed across 114 suites; budget passed for 87 files.
- The complete local unit/coverage run at the preceding refusal-contract revision
  `cf9e9119ade69510f56272797b9efa4d510b2cb5` passed 18819, skipped 10, with
  842 passing and one skipped suite, in 956.823 seconds. Its real Jest JSON output
  and coverage summary supply the retained metrics test/coverage blocks. This run
  predates the practice fix and added visit-boundary test; it is not represented
  as a full-suite run at the final product SHA. Final exact-head hosted CI is
  required separately. No counts are synthesized by adding targeted reruns.
- cloc-derived metrics and tokens were regenerated at final product source;
  strict metrics verification passed against the documented full-run inputs.
- Fresh offline installs into separate empty prefixes/caches passed on both OSes.
  The complete installed-package P4 manual/assisted browser journeys passed on
  both, including hostile content, external-request denial, keyboard/narrow
  viewport, check preservation, response refusal and cleanup.
- Both actual installed launchers completed browser steps without page errors or
  external requests on both platforms. Separate real-console Ctrl+C tests stopped
  both tools. The repeated check retained raw console transcripts and HTTP/process
  receipts: Windows practice/workbench ports 63057/63082 and Linux ports
  38983/34875 were HTTP 200 before Ctrl+C and refused connections afterward.
  The Windows console wrapper returned exit 1; Linux returned exit 0. Exact-path
  process inventories found no remaining installed launcher process.
- Typecheck, lint and any budget passed. Documentation/metrics-only commits following
  the product SHA do not certify new product changes with these receipts.

The archive and raw local logs are not attached to the PR or externally designated.
This remains an offline development checkpoint: no P4 E/F, P5 O3, P6, live adapter,
ERP effect, automatic proof-program completion, deployment or merge authorization.
