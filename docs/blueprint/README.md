# Blueprint Factory

Blueprint Factory helps a team describe an integration before building it. Record what
people need, agree on scope, describe how data should move, and test the design with
made-up examples. An **engagement** is the editable draft that holds this work. A
**baseline** is a frozen copy of the draft's review content. A **package** is a set of
readable files generated from a baseline for a specific audience.

In Guided Practice, use synthetic information only. Workbench uses synthetic data
by default. Use real engagement data only when you are authorized. AI features
need AI consent for each engagement. Readiness, passing tests and recorded acceptance
are evidence for review. Permission to connect to a real system or run an integration
is decided outside Blueprint Factory.

## Start here

Use **Workbench** to author an engagement. Use **Guided Practice**
to learn with prepared lessons, hints and checks. In a trusted checkout with
dependencies installed, use Node 22.13 or later in the 22.x series, or Node 24 or later.

| To open | Run |
| --- | --- |
| Workbench | `npm run blueprint:workbench` |
| Guided Practice | `npm run blueprint:practice` |

Open the exact local address printed by the launcher in a browser on the same machine.
Both apps also ship in the offline package. Use the [package README](../../scripts/blueprint-standalone/template/README.md)
to verify the archive and run the launchers from an installed or extracted copy.
Start Workbench without Node diagnostic options. Its restart page locks file and
AI actions until you relaunch safely. Start Guided Practice without Node heap-size
options so its checks can run.
Stop the launcher with Ctrl+C after saving your work.

## Engagement workbench

The browser uses the loopback connection. Workbench starts with AI off. Its
ordinary authoring and review tools operate offline. When you enable AI and
approve a request, the Workbench host can resolve and send to the configured
destination. Review the actual recipient, data scopes and provider terms in
**AI settings** and **AI consent**. Saving preferences writes only the destinations,
models and limits to the private settings file.

1. In **Start an engagement**, enter a title, customer reference and responsible staff
   role for a made-up project, choose a profile and select **Start**. Then set the
   purpose under **Engagement** and choose **Apply context edits**.
2. Use the section links to move between forms, or select **Go to authoring** on a blocked
   readiness tile to jump straight to that blocker (for example, **Engagement purpose is empty**).
   After applying edits, **Back to readiness summary** returns focus to the originating stage
   and displays the computed stage delta alongside the unsaved-draft notice. In **Discovery**,
   capture an answer and use **Promote response** to turn it into a requirement. Find the new
   row under **Scope → Requirements**.
3. When you need a review snapshot, clear any blocking AI-evidence repair under
   **Readiness and traceability → AI evidence** (**Update AI evidence notes** for stale notes,
   or **Restore AI attribution visibility** for visibility-only warnings; compare **Current value**
   and **Proposed value**, then choose **Apply this repair**). Then use **Delivery and
   acceptance → Freeze baseline**. You can freeze an incomplete draft with ordinary findings
   open; readiness still shows its gaps. Under **Packages and files**, select the baseline and
   audience, then generate and download the package files.
4. To keep an editable copy, apply any pending edits. Check the revision and storage
   status in the record header. Select **Go to save options**, then **Prepare download**.
   After verifying that the file is in your chosen location, select
   **I stored the downloaded revision**. Save and release each session before closing.

Downloads are plaintext. Keep your originals and downloads in an approved location.
See the [Workbench README](../../src/blueprint/workbench/README.md) for session
retention, repair and technical limits.

## Guided practice course

In **Course and reference**, choose a path, select a lesson and choose
**Start this practice**. Begin with Orientation to learn what the files mean and how
to save them. Save work you want to keep before confirming any replacement prompt.
Follow the task instructions, apply edits or save answers, and choose **Check task**.
Choose the next task yourself. Use **Check all** to assess the finished lesson.
After restoring a practice file, run the checks again for current results.

The [beginner tutorial](../../explainers/blueprint-factory/tutorial-plan.md) (in the full
repository checkout; the reviewer mirror and standalone tarball omit `explainers/`) covers
discovery, scope, technical design, review and the three capstones, and links to the
First 30 Minutes printable card (`explainers/blueprint-factory/first-30-minutes-card.html`),
starter engagement (`explainers/blueprint-factory/starter-engagement.squire-engagement.json`),
and the [seven-step learning path](../../explainers/blueprint-factory/index.html).
The players in `videos/` have chapters, captions and a transcript. Light uses audio.
Full and Tutorial include video. Keep the whiteboard beside the players when extracting a kit.

Watch **How Blueprint works** and **One interview, two ways**. Follow **Try Workbench on Northwind** to fix and reopen the practice file.
Follow Acme on the [whiteboard](../../explainers/blueprint-factory/blueprint-factory-whiteboard.html).
Each stage opens its own player. Part 1 and Part 2 play continuously. **More examples**
offers five optional lessons with a different practice customer.

From the paired training workspace root, run `node hub/recordings/course.mjs --build`
to import the rendered lessons and regenerate the course, Hub and offline packages.
Run `node hub/recordings/course.mjs --check-media` before release. This requires all
22 recordings with captions, timing data and render receipts. Use `--preview` to reuse
published media and prepare pending lesson pages. For the final build, put the new
lessons in `out/stage-samples/overview/` and `out/stage-samples/package/` and replace
the revised `start` and `ways` folders. Each folder needs its own ID followed by
`.mp4`, `.srt` and `.vtt`, plus `timing.json` and `receipt.json`. Rebuild the
synthetic file pictures with `node app/scripts/build-blueprint-package-previews.mjs`.

From the workspace root, build separate candidate files with
`node app/scripts/build-blueprint-training-kits.mjs --hub-dir hub --out out/hub-candidate`.
The three ZIPs sit beside the candidate's `dist/` folder. The checkout stays unchanged.

The playground
is an ungraded draft with its own save and restore. Optional activities include
fixture-only simulations and package exercises.

The import lesson produces and inspects the five legacy v1 exports listed below.
For credit, inspect all five current files and answer the question about execution
authority. If you edit the engagement, regenerate and inspect them again.

## Audience packages and raw v1 interchange

Each audience package includes `discovery.md`, `scope-proposal.md`,
`technical-handoff.md`, a script-free `index.html`, and `package-manifest.json`.
**Internal** includes private material from the selected baseline.
**External review** includes only allowed record types that meet the sharing rules.
It substitutes neutral labels for private context and aliases for internal identifiers.
Private notes, original imports and private diagnostics stay out of External review.
In Guided Practice, the **Package** controls and individual downloads are in the lesson panel.

Package verification validates the manifest against its schema and checks the exact
file names. It compares the UTF-8 byte counts and SHA-256 hashes of the four content
files with the manifest. These checks confirm that the files agree with the
manifest. Approval and publisher identity need separate evidence. The projection
digest covers the selected content, audience and versions independently of the
generation time, file checksums, manifest and readiness display.

Workbench accepts source files up to 5 MiB and checks normalized engagement content
against a 10 MiB admission limit. Formatted saves are capped at 5 MiB. Document bounds
also limit JSON depth to 32, strings to 20,000 characters, identified records and
links to 2,000, and embedded baselines and import originals to 20. Normalization
sorts object keys and preserves array order.

Import accepts raw v1 JSON, preserves the parsed and normalized original, and
reports migration findings. Imported evidence labels are assertions from the source.
The v1 projection uses fields that have explicit v1 equivalents and reports
unsupported fields. It leaves missing metadata and policy values absent.
Record import disposition separately from running current technical checks.

For API details, see [engagement persistence](../../src/blueprint/engagement/persistence.ts)
and [package generation](../../src/blueprint/engagement/packages/generate.ts).
Use the bounded parser for saved files. Comparison takes whole-file digests of
canonical JSON from its caller, reports differences, and leaves both inputs intact.

## Local commands

Use the legacy v1 commands from a trusted repository checkout with dependencies
installed. A v1 Blueprint is a versioned JSON specification for systems, mappings,
ownership, approval policy, evidence, golden cases and proposal inputs.

```bash
npm run blueprint:questionnaire
npm run blueprint:questionnaire -- --out /tmp/questionnaire.md
npm run blueprint:validate -- /path/to/blueprint.json
npm run blueprint:export -- /path/to/blueprint.json --out /tmp/blueprint-package
```

Local validation exits 0 for a structurally valid draft, 1 for invalid content and
2 for usage errors. Local validation and export have no GitHub-derived attestations
and never report `executable: true`. Export writes `blueprint.export.json`,
`proposal.md`, `backlog.md`, `control-matrix.md` and `test-plan.md`. Local export
envelopes carry `source: null` and `reviewStateHash: null`. Keep those envelopes and
approval records out of Git. Proposal architecture and pricing fields export as
prose. Intentional tables and the Mermaid diagram remain structured.

For PR approval, place v1 documents under `docs/blueprints/**/*.json` (plural).
This guide and the trusted registry live under `docs/blueprint/` (singular).
Keep credentials and customer payloads out of examples.

IDs must be unique within each of `systems`, `objects`, `mappings`,
`integrationPaths`, `goals`, `backlog`, `risks`, `blockers`, `outcomes` and
`exceptions`. IDs can repeat across collections. Ownership entries must refer
to declared objects.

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
consumer configuration. Production binds `githubApi` with those same coordinates.
Freshness checks use the API and provide no stale-result override.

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

For offline Discovery screener calibration rules, see the
[calibration-only offline spec amendment](calibration-offline-amendment.md).

## Verification commands

```bash
npx jest --config jest.fast.config.cjs tests/unit/blueprint tests/unit/cli/blueprint.test.ts
bash tests/scripts/blueprint-cli.test.sh
npm run audit-terminology
```

The shell harness uses a loopback-only fixture API and a temporary Git repository. It tests
local non-executability, the five exports, live derivation with a synthetic approval, withdrawn
and old-head approvals, a failed dispatcher, fork handling, non-Blueprint PRs and API failure.

## History

- Early v1 work and required-check rollout are recorded in the
  [design contract](../superpowers/specs/2026-09-02-governed-assurance-control-plane-design.md),
  [Workstream B plan](../superpowers/plans/2026-09-02-tranche-2-mapping-contract-blueprint-retry-fixtures.md)
  and [activation record](../review/2026-09-09-blueprint-required-activation.md).
- The engagement foundation and package checkpoints are in the
  [reconciliation plan](../superpowers/plans/2026-10-24-blueprint-reconciliation.md),
  [P2A record](../superpowers/plans/2026-10-24-blueprint-p2a-execution.md) and
  [P2B record](../superpowers/plans/2026-10-25-blueprint-p2b-verification.md).
- Guided Practice milestones are in the
  [GP-A](../superpowers/plans/2026-10-30-blueprint-gp-a-verification.md),
  [GP-B](../superpowers/plans/2026-10-30-blueprint-gp-b-verification.md),
  [GP-C1](../superpowers/plans/2026-10-30-blueprint-gp-c1-verification.md),
  [GP-C2](../superpowers/plans/2026-10-31-blueprint-gp-c2-verification.md),
  [GP-D1](../superpowers/plans/2026-10-31-blueprint-gp-d1-verification.md) and
  [D3](../superpowers/plans/2026-10-31-blueprint-gp-d3-verification.md) records.
  The [legacy-equivalence matrix](../superpowers/plans/2026-10-31-blueprint-gp-d-legacy-equivalence.md#owner-disposition)
  records the earlier tutorial comparison and the owner's disposition.
