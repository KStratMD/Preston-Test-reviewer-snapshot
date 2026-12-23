# P4-C reviewed tests and golden drafts: local development checkpoint

Tasks5/6 add host-owned, operator-recorded mapping-test review evidence and pure
golden-input proposals. Generic edits protect the reserved evidence and its
attribution; reviews remain advisory and change no readiness rule. Drafts supply
inputs only, never expected results. Work was local dependent preparation in
the local review worktree `p4-calculation-review-20261110`; nothing
in this record is remote publication, final CI, Linux proof or merge clearance.

Original implementation `e386c873a98a9b3ba97f4977fbdc429f0de693ab` passed850
guarded Windows tests across21 suites, plus focused compiler/lint checks.
Direct actual Opus5.5/high/tools-disabled reviewed it, finding one Important
draft-input amplification issue. The first index-only fix1039 passed33 focused
and452 covering tests, but scoped review found aggregate expansion remained.

The same Sol6.1Max implementer added aggregate and nesting budgets at exact
`599d1787e2d75ae3b5d0f4121ff7d94d83a576bc`. Draft-only bounds are index1023,
4,096 total charged array slots per full draft and16 path segments. Primary and
concatenation paths are checked before construction; shared container prefixes
are charged once by their largest numeric child. Manual paths are unchanged.
The fixed GoldenDraftLimitError has three closed codes and no path/value/cause.

Round2 genuine bounded RED had11 failures/38 passes, without serializing huge
generated values. Focused GREEN passed49; stable design/readiness covering
passed468 tests across10 suites, with focused types/lint exit0. The same tested
tree was committed unchanged; worktree was clean and no owned processes remained.
Commands, raw-log hashes, tree identity and limitations are in the outside-Git
`p4-c-test-reviews-sol-report.md`, final SHA256
`40c70bcb4182b4660922fe04e94448ae4b2e1da7e7b7a5966f10f0407c55a1ae`.
The broader850 run was not repeated for the narrow fixes; no final-head whole
repository or Linux run is claimed.

One scoped direct actual Opus5.5/high/tools-disabled re-review cleared residual
I-1 and accepted the depth ruling on its merits, finding no new Critical/Important
breakage. Response `p4-c-fix2-opus.json`, SHA256
`16bd536c652e6a3cc0c33e3d151e4162e8fe47501ed0a118aac89a4f51cb1502`.
It ran no tests. It also confirmed the specification's typed three-code HTTP422
mapping and passive invariants for later D integration. Parent source check
closed the remaining slot-helper question: catalog.ts:12–14 returns exactly
JSON.stringify(toPath(path)), matching the already-validated segments used here.

Deferred M1–M7 remain for D/final review: reserved add_link attribution gap;
some original guard RED cases were vacuous before mapping links were allowed;
candidate/native-size boundary coverage; malformed/conflicting paths and array
nonindex semantics; general host check/error mapping; spy/prefix/extra-source
hygiene. Compiler target/lib matches ES2020/ES2022. The original record-count
test started above MAX_RECORDS, not at a candidate boundary. The report explicitly
corrects the strengthened fix1 matcher timing. Its initial bounded memory-index
lookup used no implementation facts; no private contents were used in review.

D must use an exhaustive runtime allowlist tied to GoldenDraftLimitCode, preserve
strict request/snapshot precedence and no-touch behavior, and settle its separate
response byte bound and parser-import policy before implementation. Existing
P4-A/B source and unchanged evaluator/readiness/packages/schema behavior remain
qualified by their own records. Linux/full/build/coverage/audit checks, open-scope
status review, fresh-base/predecessor publication, independent final review,
Copilot/final CI and separate owner merge approval remain pending.
