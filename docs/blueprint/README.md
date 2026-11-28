# Blueprint Factory

These are internal implementation artifacts in this tranche; nothing here is customer-facing.
Blueprints are versioned JSON discovery and integration specifications. They describe systems,
mapping and ownership rules, approval policy, evidence, golden test cases and proposal inputs.
The [design contract](../superpowers/specs/2026-09-02-governed-assurance-control-plane-design.md)
and [Workstream B plan](../superpowers/plans/2026-09-02-tranche-2-mapping-contract-blueprint-retry-fixtures.md)
define this tranche. Platform names in fixtures illustrate the schema; they do not select a first platform.

IDs must be unique within each of `systems`, `objects`, `mappings`, `integrationPaths`, `goals`,
`backlog`, `risks`, `blockers`, `outcomes` and `exceptions`; the same ID may be used in different
collections. Ownership entries must reference a declared object. Golden cases execute the
canonical field mappings. The top-level `transformations` list records proposed business-rule
requirements; those declarations are not executed in v1.

Proposal architecture and pricing text is exported as prose even when it begins with a Markdown
block marker or indentation. Intentional tables and the Mermaid diagram remain structured output.

## Local commands

Run from a trusted checkout with Node 22 and installed dependencies:

```bash
npm run blueprint:questionnaire
npm run blueprint:questionnaire -- --out /tmp/questionnaire.md
npm run blueprint:validate -- /path/to/blueprint.json
npm run blueprint:export -- /path/to/blueprint.json --out /tmp/blueprint-package
```

Local validation and export never return `executable: true`. They have no GitHub-derived attestations.
Validation exits 0 for a structurally valid draft, 1 for invalid content, and 2 for usage errors.
Export produces five artifacts: `blueprint.export.json`, `proposal.md`, `backlog.md`,
`control-matrix.md`, and `test-plan.md`. Local exports carry `source: null` and
`reviewStateHash: null`. Do not commit export envelopes or approval records.

## Guided practice course (GP-D)

Start the local course from a trusted checkout with installed dependencies:

```bash
npm run blueprint:practice
```

Open the exact loopback URL printed by the server. Browse the course and reference,
then start a lesson through the replacement-consent control. Lessons cover file custody,
profile choice, attributed discovery, scope/delivery, landscape/ownership, all four mapping
transforms, technical declarations/handoff, import repair and acceptance history. Three
independent capstones cover discovery, technical and combined work. Saved learning evidence
must be recomputed after reopening; course completion grants no execution authority.

The playground is a separate, ungraded draft with explicit save/restore and no completion
credit. Optional AI, connectors, reconciliation and workflow simulations and customer-package
practice are separate activities, not core capstone prerequisites or live connections. The
maintainer appendix retains the 17-event legacy verification/freshness simulation and the
producer-status distinction; CLI material is reference only. Fixtures grant no live authority.

The import lesson includes a five-export task: produce and inspect `blueprint.export.json`,
`proposal.md`, `backlog.md`, `control-matrix.md` and `test-plan.md` from the repaired current
document, then download their inert text bytes. All five current inspections and the
no-execution answer are required. An edit stales that credit and the old downloads;
regeneration requires fresh inspection. Missing v1 declarations are refused or remain absent;
the course does not invent them or automatically convert every business record. This legacy
five-file route is separate from revised audience packages.

The historical graded tutorial UI is excluded; practice is the only graded Blueprint learning
path. The pure tutorial limits checker remains shared by the workbench worker, practice grader
and practice operations. Kerry accepted the [legacy-equivalence matrix and its 43 partial-row
follow-ups](../superpowers/plans/2026-10-31-blueprint-gp-d-legacy-equivalence.md#owner-disposition)
on 2026-10-31. The [D3 verification record](../superpowers/plans/2026-10-31-blueprint-gp-d3-verification.md)
separates supplied candidate evidence from pending final-patch and Linux verification.

## Internal portable foundation (P1)

The local questionnaire, validation, export and mapping kernel can run in a trusted Node 22
checkout without starting Preston's service container. `TransformationKernel` uses a small logger
interface; `TransformationEngine` remains the DI-facing compatibility wrapper for existing Preston
consumers. The v1 artifact bytes, mapping behavior, and approval/freshness checks remain governed
by the same contracts.

This is an internal module boundary, not a distributed package or a complete standalone app.
The checkout and its dependencies are still required. Local output has no PR source or trusted
registry authority; a producer on Preston and the configured registry are required for verified
approval and execution. Do not treat a locally valid draft or exported artifact as executable.

Blueprint documents intended for PR approval belong under `docs/blueprints/**/*.json` (plural).
This documentation and the trusted registry live under `docs/blueprint/` (singular).
The terminology gate scans Markdown under the singular `docs/blueprint/` directory, the named
tranche specifications and plans, and documents that opt in. JSON Blueprint documents remain
covered by schema and verifier validation. Do not put credentials or customer payloads in examples.

## Internal engagement documents (P2A)

`src/blueprint/engagement/` is a pure TypeScript library for internal engagement drafts. It
defines bounded, strict records and typed references; revision-checked edits; immutable
content baselines with operator-recorded acceptance; readiness derived from current evidence;
and explicit serialization, parsing and comparison. Acceptance entries record a human's
statement and are not authenticated by this library. The library does not add a UI, file-write
workflow, runtime service, external provider, or customer-data flow. It does not change the
v1 Blueprint export bytes, approval verifier or freshness rules above.

Use `parseEngagementFile` for bounded untrusted file input. The exported `canonicalize`,
`digestCanonical` and `wholeFileDigest` helpers do not themselves impose document byte/depth
limits; callers must check inputs before calling them. `compareEngagements` trusts the two
whole-file digests supplied by its caller, so callers must compute them from the actual files.
Comparison returns a verdict and does not write either input. Filesystem save and overwrite
protection belong to the later workbench slice. The [P2A execution checkpoint](../superpowers/plans/2026-10-24-blueprint-p2a-execution.md)
records the selected source and tests; it does not authorize a pilot or deployment.

## Engagement workbench

The [workbench README](../../src/blueprint/workbench/README.md) describes its bounded document and request sizes, repair flow, and session behavior. Saves are plaintext files whose custody and approved storage location are the user's responsibility; unsaved work can be lost and browser downloads can leave older copies.

## Guided practice A controls

The workbench provides evidence fields for observed date, environment and limitations,
with editing and confirmed per-item removal; a question bank picker; and capability
intention add/remove controls. It displays lifecycle history, including decision
supersession, acceptance revocation and import dispositions, and offers finding
navigation to authoring controls. A fixed training notice is available only through
an internal package-generation option. Import repair and import disposition remain
separate actions. See the [GP-A verification record](../superpowers/plans/2026-10-30-blueprint-gp-a-verification.md).

## Guided practice B authoring view

The workbench authoring view is separately mountable over a narrow adapter contract:
named commands forward to the guarded lifecycle, and a read-only snapshot exposes no
credentials or session handles. Recovery, large review, create, import, save and session
operations remain in the ordinary shell. A transport-free test adapter proves the contract.
See the [GP-B verification record](../superpowers/plans/2026-10-30-blueprint-gp-b-verification.md).

## Guided practice C runtime

GP-C1 adds practice contracts, a synthetic discovery scenario, a grader, a session
store, a practice file and a learning report. GP-C2 adds the practice runtime and
shell; run `npm run blueprint:practice` for the loopback-only host and its synthetic
discovery scenario. See the
[GP-C1 verification record](../superpowers/plans/2026-10-30-blueprint-gp-c1-verification.md)
and [GP-C2 verification record](../superpowers/plans/2026-10-31-blueprint-gp-c2-verification.md).

Supported launch: the workbench and practice servers must start without Node heap-size options
(`max-old-space-size`, `max-semi-space-size`, `max-heap-size` or `max-old-space-size-percentage`, in any
accepted spelling) in `NODE_OPTIONS` or the `node` arguments. Such an option overrides each check worker's
`resourceLimits`. `src/blueprint/runtime/workerHeapPolicy.ts` refuses those launches before creating a worker:
workbench checks return 422, and practice checks return `compute_failed`. Each worker entry also refuses
before readiness if its effective V8 heap ceiling exceeds 176 MiB. Nothing strips or rewrites the options.

## Guided practice D1 scenarios

GP-D1 adds twelve core scenarios with typed grading. They are not yet exposed to
learners; the course arrives in GP-D2. See the
[GP-D1 verification record](../superpowers/plans/2026-10-31-blueprint-gp-d1-verification.md).

## Audience packages and raw v1 interchange (P2B local checkpoint)

The engagement entry point also exports pure package and interchange APIs. The
[local verification record](../superpowers/plans/2026-10-25-blueprint-p2b-verification.md)
records their tested source SHA and pending review/integration gates. This is library work;
the staff workbench, browser export flow and deployment remain separate work.

- `importRawV1(rawUtf8Text, deps)` admits raw v1 JSON text, strict-parses it, preserves an
  immutable parsed-normalized original and returns migration findings and warnings. It
  rejects BOMs, duplicate/prototype keys, other formats and representational loss. Executable
  validation is explicitly not run; imported evidence labels are assertions, not observations.
- `projectToV1(document)` follows the explicit projection table and returns a v1 spec/hash or
  unsupported paths. It never invents metadata, approval/DLP policy, evidence rungs or tolerance.
  `roundTripCheck(document, attachmentId)` first verifies the stored original and frozen findings.
- `generatePackage(document, baselineId, audience, options)` returns `discovery.md`,
  `scope-proposal.md`, `technical-handoff.md`, script-free `index.html` and
  `package-manifest.json`. It verifies every retained baseline and current original before
  writing bytes, and derives readiness/v1 availability from the selected frozen snapshot.
  Generation options require a canonical UTC timestamp with milliseconds and an opaque
  `pkg_<8–32 lowercase hex characters>` identifier.

The explicit audiences are `internal_full` and `external_review`. External packages use typed
allowlists, active shareable records and persisted aliases. Stored context title/purpose remain
internal and are replaced by neutral external labels. Internal notes, evidence references,
original imports, history, master identifiers/digest and private diagnostics stay internal.
Shared decisions must also be unsuperseded and unrevoked. Internal scope tables retain the
complete decision history and label current, superseded, revoked and retired rows explicitly.
Markdown URLs are shown as inert text; HTML uses a fixed stylesheet and its CSP hash, without
scripts or external resources. These functions return values and do not save files or serve pages.

`verifyPackage(artifacts, expectedAudience)` parses the manifest and checks the exact artifact
names, UTF-8 byte lengths and SHA-256 checksums. This proves self-consistency, not authenticity
or approval. The audience-projection digest has separate coverage: it excludes generation time,
artifact checksums, manifest and readiness display. Artifact checksums cover exact generated bytes.

Raw and expanded saved documents are limited to 5 MiB; JSON depth is bounded at 32, strings at
20,000 characters, identified records/links at 2,000, and embedded baselines/import originals
at 20. Normalization uses the core `sortKeys` rule and retains array order. The persisted findings
array uses the frozen `importV1FindingsV1` rule set and is recomputed on reopen; returned warnings
and `executableValidation: 'not_run'` are import metadata, not additional attachment fields.
Saved originals with invalid normalization, hashes, findings or baseline associations are refused
without repair or restamping. An import disposition does not replace current technical checks.

The five legacy export comparisons are against the parsed-normalized original after save/reopen.
Its v1 content hash is preserved, but raw unsorted record keys can change direct legacy JSON export
bytes. A separate control preserves direct export bytes when only outer keys are unsorted and
record keys are already normalized. These checks do not establish the later GP-D browser flow
or full revised-package equivalence. The existing CLI, verifier/freshness semantics and exporter
remain governed by their existing contracts.

## Approval and validation

The JSON document carries approval policy only. Attestations are never stored in the repository;
they are derived from GitHub reviews in memory. The trusted registry is
[approvers.json](approvers.json), protected through branch protection and code review.
Fixture principals live only under `tests/fixtures/blueprints/`.

Only active registered reviewers holding a requested role count. Each review must approve the
current PR head, and a reviewer counts once. The PR author cannot attest, regardless of
`metadata.author`. A later decisive review can withdraw an approval. The existing registry has
one approver, so a PR authored by that account needs a separately registered eligible reviewer
before it can be executable. Local flags and edited JSON cannot supply an attestation.

Executability requires structurally valid canonical mappings, unique IDs within the collections
listed above, ownership entries referring to declared objects, an ownership rule for each target,
resolved system references, golden cases matching the engine's exact output or literal error
substring, every system at evidence rung 2 or higher, non-discovery document evidence,
no unresolved blockers, and enough distinct verified approvers of the current content hash.
Fixture-level executability establishes neither live-system readiness nor permission to perform a write.
A governed write requested by a host-asserted principal is blocked at runtime until a Squire-verified requester re-submits it; executability of this document does not admit such a request.

## Trusted verifier

The workflow resolves the PR once in a read-only job, checks out trusted code at the recorded
`base.sha`, installs its dependencies, and checks out the PR head under `pr/` as data only.
Separating resolution into its own job gives that step only `pull-requests: read`; GitHub Actions
does not offer per-step permission scopes. The verifier command is:

```bash
npm run blueprint:verify-and-validate -- --pull 123 --head <full-commit-sha>
```

It requires `GITHUB_TOKEN` and `GITHUB_REPOSITORY`. It verifies the `pr/` checkout's head,
reads only Blueprint blobs changed by that PR, derives reviews at the same head, and checks
the live head again before publishing the `blueprint-verify` status on that SHA.
The command prints envelopes to stdout and informational `executable: true/false` summaries
to stderr and the Actions summary. A green check means **structurally valid draft**, including
drafts without enough approvals. Fork PRs touching Blueprints receive a failure status;
PRs touching no Blueprints receive success. Deleted Blueprints produce no executable envelope.

## Freshness at consumption

Consumers call `assertFresh(envelope, { owner, repo, pullNumber, specPath, api })` before using
an envelope as proposal/SOW input or acting on executability. Coordinates come from trusted
consumer configuration; production binds `githubApi` with those same coordinates. There is
no stored-envelope consumer CLI in this tranche and no stale-result override.

The function fetches the live PR, confirms the envelope's source and head, checks changed-file
membership, fetches Blueprint bytes from GitHub, verifies hashes, fetches the trusted registry,
re-derives approvals, and recomputes validation. It never reads `envelope.spec`,
`envelope.attestations` or `envelope.validation.executable`. A consumer acts only on the
returned `spec` when the returned result is executable.

- `verification_stale`: source, head, content or review state changed; an open-PR registry hash differs; or the PR closed without merge.
- `verification_unavailable`: GitHub or registry verification could not be completed. There is no cached fallback.
- `blueprint_not_in_pull`: the configured path is absent from the PR's changed files or was removed. A rename uses its new filename.
- `not_executable`: fresh verification completed, but approval, evidence, blockers or other validation requirements are unmet; the result includes reasons.

For **open PRs**, the prescribed authority is the PR's **recorded `base.sha`**, on both producer
and consumer. This SHA can lag the live base-branch tip. A registry revocation committed only
at the newer base tip is therefore not detected by this mode. The pre-merge guarantee is
relative to the recorded base registry, not automatic detection of every base-tip registry change.
This limitation was independently reviewed and retained to implement the owner's specified
working answer without changing the registry-authority policy.

For **merged PRs**, the Blueprint at the current `base.ref` branch head must hash-match the
approved PR content. The registry at that canonical head is applied directly: a revoked approver
stops counting, while the old envelope's registry hash is informational. Changed canonical content
requires consumer reconfiguration to the PR that approved it. Content hashes use sorted-key JSON;
registry hashes use raw bytes, and the repository pins JSON files to LF.

A failed review-event dispatcher can leave an old status and summary visible. Neither is authority:
the consumer's independent verification detects changed reviews, a changed head or unavailable
GitHub. No remote verify-and-act is atomic; the returned payload is the exact content approved
at the result's head, which was live at both bounds of the reviews read.

Both the producer and `assertFresh` reject blueprint verification for a PR whose head repository
differs from the configured repository, or is unavailable. The consumer reports `verification_stale`.

The workflow skips the PR-data checkout for forks. The CLI classifies fork and no-Blueprint
diffs from GitHub metadata, with no local checkout required for those outcomes. Only
same-repository Blueprint validation requires `pr/` at the requested head. Every published
status still requires API head equality before classification and immediately before posting.

## Current limits and follow-up work

GitHub review and file pagination is capped at 100 pages per collection. Repeated URLs are
detected after sorting query parameters and removing fragments. Exceeding the cap fails
verification without returning a partial collection; `assertFresh` reports `verification_unavailable`.

Golden cases exercise canonical field mappings. The v1 `transformations` array is retained from
the plan but is not interpreted or validated as executable business rules. Any future executor
must define and test that contract before consuming those entries. Blueprint executability is
not evidence that such rules were exercised.

For a PR with multiple blueprints, verifier stdout contains successive pretty-printed JSON
documents. It is an operator log, not a single JSON transport document; a machine consumer needs
a framing contract before consuming multiple results. The trusted consumer API remains `assertFresh`.

The Blueprint modules have dedicated tests but are outside the existing core type-safety and
per-file coverage ratchets. Adding this scope is follow-up work requiring its own baseline review.

## Rollout and verification

The workflows were promoted and the required context was activated after the live event matrix
passed. The [activation record](../review/2026-09-09-blueprint-required-activation.md) records
the protected branches and contexts. A required green `blueprint-verify` result means the draft
is structurally valid; it still does not grant execution approval. Consumers must call
`assertFresh` and act only on the fresh returned result.

```bash
npx jest --config jest.fast.config.cjs tests/unit/blueprint tests/unit/cli/blueprint.test.ts
bash tests/scripts/blueprint-cli.test.sh
npm run audit-terminology
```

The shell harness uses a loopback-only fixture API and a temporary Git repository. It tests
local non-executability, the five exports, live derivation with a synthetic approval, withdrawn
and old-head approvals, a failed dispatcher, fork handling, non-Blueprint PRs and API failure.
