# P5-O1 development review

On 2026-11-10, Claude Opus 5.5 statically reviewed the synthetic bridge source and identified an inconsistent-input risk: preparation repeatedly read a caller-owned document while assessing and sealing it. The correction rejects enumerable accessors during bounded preflight, clones the input, and repeats bounds checks on the detached snapshot before assessment. The reviewer subsequently cleared that correction in a static follow-up; neither review executed tests. Regression tests cover top-level and nested accessors and proxy-backed documents. The existing preparation tests exercise successful preparation and independently check its digests.

The reviewer also noted that repeated refused commands can grow a run's in-memory chain, and that several refusal codes are imprecise. These are development-review observations, not claims of production readiness. O1 remains synthetic and offline; later slices must assess resource limits and live integration before extending this checkpoint. The preflight examines enumerable string-keyed descriptors; the reviewer incorrectly described that as including symbol keys, which JavaScript's `Object.values` does not enumerate. No conclusion here depends on that claim.

Copilot's PR review identified sparse-array length bypasses, malformed acceptance dispositions and cross-resource lifecycle verification. The correction bounds array lengths, requires the selected acceptance to be explicitly accepted, and binds activation/deactivation to the staged resource across direct and reconciled stage outcomes. Regressions failed before correction and passed afterward, including reconciled-stage continuation; bridge and engagement suites passed 585 tests on the corrected working tree. Further independent review is tracked in the PR description.

A second Copilot pass found that duplicate acceptance IDs could cause the final lookup to inspect a different record from the one used to determine current acceptance. Preparation now requires a unique matching acceptance; the conflicting-disposition regression failed before the correction and passed afterward.

A later Copilot pass identified non-JSON containers escaping preflight, operation-key reuse after no-effect recovery and canonicalization errors escaping verification. The correction refuses non-plain containers before cloning, rejects reused attempt keys and returns an invalid verification result for canonicalization errors. Focused regressions failed before the fixes and passed afterward. Further independent review is required.

Copilot subsequently identified a possible ownership coverage gap. On the prior PR head, two synthetic rehashed-chain regressions showed that activated records with uncovered operations were accepted. The correction binds admitted operations to the activation attempt and requires exactly one matching coverage entry with a policy reference per operation; an activated record must carry the same operations in the same order. This verifies recorded coverage, not whether an external policy actually applies. It also lets verification assess confirmed and reconciled activation outcomes that have no separate activated record. The focused chain suite passed 49 tests on Windows Node v22.23.1; the two original regressions failed before the correction. O1's activation command is still a refusal-only stub. A future activation writer must enforce ownership at admission and record the operations before dispatch; chain verification is not admission.

Compatibility: existing schema-version-1 synthetic activation attempts without admitted operations now fail semantic verification. Whether any such records were persisted is unknown. Preserve existing records and anchors; do not silently infer operations or rewrite evidence. Any legacy verification or migration requires a separately reviewed design that states its weaker ownership guarantees; evaluate a versioned schema or recorded cutover before the O3 writer lands.

Follow-up Windows verification on code commit `14fb64b460662cc1dc7723825df100cbdda721ef`: 151 tests passed across the synthetic chain, records, prepare, projection and readiness-unchanged suites. This is a focused local result, not a Linux gate or final PR CI.

A later guarded Windows run at `f21775b4ec` added the synthetic projection-equivalence suite: 158 tests passed across six suites. The run used the environment-file denial guard and throwing dotenv test mock preserved in an owner-controlled local verification store; no guard message or dotenv output appeared. The guard covers named Node filesystem APIs, not every possible access mechanism. This remains focused local evidence.

Guarded synthetic interoperability check: the same six suites passed 159 tests with P5 code at `a55c3e3f80b68f9680a3094c5ee16df83868cb7a` plus the added calculation-refusal regression, and P4's `MappingContract.ts` and `safeExprEval.ts` overlaid from `e15f75d553d2cad4b7647aad31cb64ba87a3c926`. Setup assertions checked resolution to those exact P4 files. The same 159 tests also passed without the overlay. The test-only overlay config and resolver assertion are retained in the owner-controlled local verification store (SHA-256 `27d034cfc8107f37898b32d2e29d9efa7572f72a08329f1af76796ad10fbf8f0` and `802c09da007d92bb82f849a0b38f4317225431af4c28eceff30bf33208aff4e6`, respectively). This is a selected-source compatibility check, not a merged tree, Linux gate or CI proof.

Claude Opus 5.5 independently reviewed the correction and the supplied O1 coordinator and inert adapter source, and statically cleared the offline development checkpoint subject to these recorded limitations. This review did not execute tests or search the rest of the repository. The future O3 activation writer must validate the candidate chain and ownership before dispatch, persist the sealed attempt before the adapter call, and use its sealed operation list for the effect. Readers of reconciled effects must obtain the operations from the attempt; the O1 stub does not implement that writer.

## O2 design pickup (November 11; no implementation claim)

Source-only preflight at `f7f0849dfc3de53699612fbec8959e50e9278dbd` confirmed
all lifecycle commands remain O1 stubs. Sol6.1Max prepared a concrete contract;
direct actual Opus5.5/high/tools-disabled returned AGREE WITH CHANGES, C1–C7.
Codex accepted the [binding O2 contract](../superpowers/plans/2026-11-01-blueprint-p5-connected-pilot.md#o2-contract-bindings--november-11-consensus)
and the narrow spec4.1/4.3 infrastructure-abort clarification. Exact response
`p5-o2-contract-design-opus.json`, SHA256
`96698eb221fd116e9b725d517684b4c632f8c8a1ffadcb26840c5011f60d405e`.
The canonical recovery fields remain attemptDigest/outcomeDigest, without a
priorAttemptDigest alias. Real bind-on-active and activation cutover remain O3
dependencies. This is plan consensus only: no O2/O3 source, test, gate, runtime,
publication or acceptance is completed by this pickup.
