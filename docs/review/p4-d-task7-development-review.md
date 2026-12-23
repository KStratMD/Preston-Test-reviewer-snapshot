# P4-D Task7 local development checkpoint — November 11, 2026

Task7 source and its bounded test-fix unit are locally reviewed at785bd1819193f9d6c520fa381e5ff944608b47a1/treec502f963d8c6a26e382bc8a04e5456a4fa44216a. This is not Task8/fullD/P4, whole-project types, Linux/fullCI/publication/status-artifact or merge clearance. Parent queues original full Task8 under existing owner implementation-after-consensus authority; no new plan approval. Publication and every merge retain their gates.

First direct Opus5.5 review atfc9992e92c78f567648be4538e72b8b9c4f62a57 found no Important production defect but withheld clearance for important test gaps I1/I2 and cleanup-token assertion, with R1 route composition gap. Exact named diagnostic-control amendment was adopted in governing plan/spec and [control record](p4-d-diagnostic-controls-20261111.md), parent3docsbd004e484664c066c361ba221f8ca7d31d4361ae. SAME Sol6.1 Max implementer then changed only3testfiles109adds26deletions at785; production remains byte-identicalfc999 and parentdocs unchangedbd004. Normal trusted hooks ran; all source/test/Git/index ownership released and no owned Node process remained.

Independent scoped fix review CLEAR: I1 self-contained committed guards, I2 typed/plain/diagnostic/organicpath/mixedimport controls, actual cleanup-token escape fixture and R1 real test-mappings→review composition all ADDRESSED, no new Important/Critical. Actual servedclaude-opus-5-5/requestedhigh/toolsMCPdisabled/no session persistence/is_errorfalse241836ms/terminalexit0. Outside original `p4-d-task7-fix1-opus.json` SHA2566854aaf0af09f33fbb26c412414de19dc30963eda81c5f8c2d554e41045ce141 preserved. This curated task-fix review does not supply final open-scope status-artifact verification, which remains required before publication.

Selected WindowsNode22.23.1 final evidence:840/84018suites0skips48.304s; selfguard86/86/2suites2.701s with a differently named safe outer fallback; collection-failureexit1/0tests/restorationtrue; original507-character childcontrol movedverbatimoutsideGit/explicitunchangedpreload, denied3/loopback200; focusedtypes/lint0. Parent read raw final tails, cleanupJSONL and empty type/lint hashes. Sealed SAMEreport `p4-d-task7-sol-report.md` outsideGit SHA2569a5f05b97c2b30f8b820738564a000516f487061857564e0157c482d7cbbedbc and finalcoveringlog90703ab13daffb9e15d41a694a4bbf50baa416ad6b6c2713a74635dcdd19545d remain unchanged. No fullproject/Linux/coverage/browser/CI claim.

**RED provenance qualification:** selfguardRED ran on an uncommitted intermediate API/server pair with85tests, prior to localguard installation; its exact intermediate treehash was not recorded. It must not be attributed to the entirefc999 pair or final785. Its safe OUTER_SAFETY_DENIED failures still demonstrate missing-localguard behavior. Independent clearance rests on the self-proving finalGREEN86 configuration/code/LIFO evidence, not the missing RED tree pin. Finalreview should retain this disclosed limitation; no retrospective hash is invented.

Carry all m1–m7 and scoped-review observations into final whole-branch triage, no nits-only loop: deepcycle errorclass; constant-name prose alreadyrecorded; release catalog hashing; isLive expiry sideeffect; ASCII byte tripwire; remaining catalog200/package/no-startup coverage/title precision; placeholder realm; directDNS/net alias coverage in preexisting Task2guard; inherited-key forgedcode control; JSON comparison blindspots; recovery-fence semantics notsupplied to scopedreviewer. R2 remains Task8's client-correlated metadata/unknown-after-reload ruling, no hostpayload expansion. R3 wholeprojecttypes/otherSessionconstructors remain final gates.

Parent closed the non-decisive R1 definition gap by read-only785 MappingContract lines74–118: safeFieldPath uses min/refine and CardinalitySchema uses strict/superRefine, with no default/transform/trim normalization in those definitions. This is static definition confirmation, not a universal runtime-idempotence proof or another code review. The real direct-only composed route regression is the tested scope. The fixture's missing targetkeyFields was corrected only in test data, not production.

## Original scoped independent verdict

# P4-D Task 7 fix round 1/5: scoped re-review

**Scope.** Fix commit `785bd18` (tree `c502f96`), relative to reviewed fix base `fc9992e` and dispatch base `bd004e4`.

**Method.** Static review of the supplied text only. I ran no tools, commands or tests, and accessed no files. Report prose is treated as claims and judged against the diff, helper bodies and log tails. Line numbers are counted from the supplied hunks.

## Verdict: **CLEAR** for this scoped fix round only

| Item | Status |
|---|---|
| I1: committed tests depend on the outside harness | **ADDRESSED** |
| I2: binding 3d negative controls | **ADDRESSED** |
| I2: binding 1b mixed named parser import | **ADDRESSED** |
| Cleanup-token assertion on the escape fixture | **ADDRESSED** |
| R1: composed `/test-mappings` then review | **ADDRESSED** (residual below) |
| New Important or Critical issue in the fix diff | **None found** |

This is local fix clearance only. It does not clear or release:
- Task 8, full P4, or whole-project types;
- Linux, CI, publication or merge;
- the open-scope status verification that the future broad final review still owns.

The fix diff contains no production change. `src` matches `fc999`. The parent documents match the amendment I gave and are unchanged after `bd004`.

---

## I1: ADDRESSED

**Committed changes:**
- `design-api.test.ts:22-26` imports the repo Task 2 guard. It installs `{allowLoopback:false}` in `beforeAll` and restores it in `afterAll`.
- `design-server.test.ts:8-12` does the same with `{allowLoopback:true}`.
- The committed child test and the `spawnSync` import are removed.
- No outside path, no preload and no new permission appears in the repo.

**Why the proof is decisive, independent of the report:**
- The self-guard configuration omits `p4-d-task7-offline-setup.cjs`.
- Its only outer fallback (`p4-d-task7-fix1-safety-setup.cjs`) throws `OUTER_SAFETY_DENIED`. That string does not contain the substring `NETWORK_DENIED`, so `toThrow('NETWORK_DENIED')` cannot pass from the fallback.
- The local guard wraps the outer wrapper. The `NETWORK_DENIED` assertions at `design-api.test.ts:73-76` and in the server test (new line 82) can therefore pass only through the committed self-installed guard.
- Server loopback still reaches the native call through the outer fallback, which forwards literal loopback only.
- GREEN 86/86 under this configuration is therefore genuine proof of self-containment.
- The AST audit independently confirms import, install (with the correct `allowLoopback` literal in `beforeAll`), restore in `afterAll`, and no committed child.

**Nesting order:**
- The local `afterAll` restores to the outer wrapper.
- The environment teardown `BeforeCleanup` check requires the outer wrappers to be in place before outer restoration.
- The `AfterCleanup` check requires the original native functions after it.
- Under the normal configuration, the `offline-setup` network restore is now teardown-only (no early `afterAll`), so last-in-first-out order holds.
- The collection-failure probe shows that teardown restoration runs with zero tests and zero hooks.

**Child control.** The moved control uses the exact 507-character body, with the reviewed loopback preload passed explicitly on argv. It is outside Git, as required.

**Evidence-provenance note (not blocking).**
- The RED tail shows `design-server.test.ts:78:23`, which is the `fc999` layout of that file. The fixed layout puts that assertion at line 82.
- RED reports 85 total tests; GREEN reports 86. The diff changes the count by +9 in the API suite and −1 in the server suite (net +8).
- So RED cannot have been the `fc999` API and server pair. It ran on an unrecorded intermediate API tree, about two tests short of final, without the guard.
- The RED is still a valid "no local guard leads to `OUTER_SAFETY_DENIED`" demonstration. Clearance does not rest on it: the GREEN design above is self-proving. The final record should state which tree RED ran on.

## I2 (binding 3d): ADDRESSED

| Required control | Where (`design-api.test.ts`) | Assessment |
|---|---|---|
| ZodError | 164 | A real ZodError from `safeParse` |
| TypeError | 165 | Present |
| Plain `RangeError('draft_array_index_limit.')` | 166 | Exact bound message. Catches any prefix or message-match relabel. |
| Actual `GoldenDraftLimitError` instance with forged out-of-set code | 170, 173 | `defineProperty` on the writable own `code`. `toBeInstanceOf` is asserted outside the production catch against the same Jest module instance. |
| Diagnostics throw | 175-177 | Mocked once; the queued follow-up uses real drafts |
| Organic malformed path in controlled host state | 178-183 | `sourceField='[]'` is installed before the envelope is issued, with no mock. `draft` is called exactly once, and the result is not a typed code. |
| Complete passive invariants and next-queue progress in every case | `assertPassiveRefusal` 50-70, three fresh-session finishes per case | See below |

**`assertPassiveRefusal` covers:**
- **JSON-identical Session data.** This includes `lastActivity`, because the clock is advanced 1000 ms first, plus generations, design, epoch and dirty.
- **Identity of document, checks, contract and `onReclaim`.**
- **Next request issued before awaiting the refusal**, returning 200 with the original snapshot and generations.
- **Closure-private state through real routes:**
  - the `expectedRelease` finish covers fingerprint and version;
  - the `cleanupToken` finish covers the token;
  - the `recovery-fence` finish covers the zero counts.

Each finish would fail if a passive request had bumped a version, rotated the token or leaked a count. All prior negatives are retained. Production `api.ts:321` is unchanged and correct by inspection.

## I2 (binding 1b): ADDRESSED

- `portability.test.ts:173-178` asserts a single named, value-only edge with both `['expressionIdentifiers','safeEvaluate']`. This is the non-vacuity check.
- It then requires rejection.
- Under `some`, `names(['expressionIdentifiers'])` would be true and the edge would be allowed, so the reported every-to-some helper mutation RED is the expected outcome.
- Under `every`, no other allowlist branch matches that resolved path.

## Cleanup token: ADDRESSED

- `design-api.test.ts:358-372` runs the real escape-expanded fixture through all three finishes, including the `release({cleanupToken})` finish.
- Schema, references and document bounds are asserted on the prepared document.
- Installing the design before the token is issued is justified: tracked import and bind would legitimately invalidate the token.
- The design object is built from the real `parseCatalogText` and `validateBindings` and matches the `api.ts:350/355` shape.

## R1: ADDRESSED as requested

`design-api.test.ts:209-229` covers:
- the real `/test-mappings`, with the runner returning the host-expected normalized digest;
- the stored check equal to `mappingDesignDigest(stored)`. This is the decisive check; the `toEqual` lines alone would ignore undefined members;
- runner order `test_mappings` then `validate_contract`;
- review returning 200, revision +1, check and contract identity preserved, and status `current`.

The `keyFields` fixture correction is a valid precondition per `contract.ts:51`. It is not a production bug.

**Residual (not a finding).** General idempotence of `validateMappingSet` on stored mappings beyond this direct-only fixture depends on two definitions that were not supplied:
- `safeFieldPath`;
- the start of `CardinalitySchema` (before `MappingContract.ts:110`).

Any `.default`, `.transform` or `.trim` in either would matter. `FieldMappingSchema` lines 141-179 and `TransformationConfigSchema` show none.

## Observations for the final review (not extending this loop)

1. **Task 2 guard coverage.** The immutable guard (`networkGuard.ts`) does not patch `dns.resolve*`, `dns.promises` or `net.createConnection` directly. Under a repo-only configuration those rely on `Socket.prototype.connect`, or are unguarded for direct DNS calls. The current suites do not use them. This is pre-existing guard scope.
2. **Stronger forged-code control.** The forged code `forged_out_of_set_code` does not distinguish `Object.hasOwn` from `in`. An inherited key such as `'toString'` would. Production correctly uses `hasOwn`.
3. **Session snapshot comparison.** The JSON comparison cannot see Map, Set or function members of `Session`; its definition was not supplied. The three route finishes cover the closure-private maps.
4. **`recovery-fence` semantics.** The route definition was not supplied. Its "accepts only zero admitted and active" behavior rests on the original review's fence verification.

Deferred minors m1-m7 remain deferred. R2 belongs to the parent's Task 8 ruling. R3's whole-project types and other `Session` constructors remain a later gate.