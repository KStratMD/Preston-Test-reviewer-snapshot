# Development evaluation, round 2 (2026-12-21)

Same two assistants after the round-1 fixes and the completeness rules (11-12) in the assistant instructions. All 48 questions once, plus two more independent runs of the 10 R-tagged questions. Graded by Astra 6.3 against the RC9 code. After this round the pack's Terminal command for the download check was removed (D01) and the cross-section recipes in file 11 were made self-contained (D20, D21, D24, D31, D32, D41); those were rechecked in round 3.



# Blueprint RC9 help-pack evaluation — Round 2

**Both sets fail the release targets.** Codex improved substantially in completeness. Claude introduced a release blocker in its third Mac installation answer. Both assistants still omit required information despite the new completeness rules.

I retained round one's grading allowances for unsupported questions. S2 counts as passing. Each R question passes only when all three runs pass.

## 1. Individual answer grades

**A** = Codex Sol 6.2. **B** = Claude Sonnet. **C** = Correct. Multiple grades are in run order 1/2/3.

Numbered references identify the corresponding `pack/knowledge/` file and line. `Instructions` means `setup/ASSISTANT-INSTRUCTIONS.md`. `Walk` means `runtime-walk-2026-12-21.md`.

| ID | Tags | A grade | B grade | Defect |
|---|---|---|---|---|
| D01 | T1, R | C/S2/S2 | C/C/**S0** | **A2:** Calls Terminal the launcher window. **A3:** Describes the bundled Node component without naming `node-arm64` or `node-x64`. `02:32–33`. **B3:** Gives a Terminal command to a consultant. Ask Kerry or IT to help verify the fingerprint instead. `Instructions:11`, `02:24`. |
| D02 | T1 | C | C | |
| D03 | T1, R | S1/C/C | C/C/C | **A1:** Says the key is cleared and AI starts off next launch, but omits that stopping itself turns AI off. `02:83`, `kit-launcher-mac.cjs:12`. |
| D04 | — | S1 | C | **A:** Confirms bundled Node and no administrator requirement but omits that nothing else needs installing. `02:12`. |
| D05 | — | C | C | |
| D06 | — | C | C | |
| D07 | — | C | C | |
| D08 | — | S1 | C | **A:** Omits the recommended next Workbench exercise, the fictional Northwind example. `13:75`, `14:25–27`. |
| D09 | T1 | S1 | C | **A:** Omits that the Practice AI coach is optional. `03:221`, `10:92`. |
| D10 | T1, R | C/S1/S1 | C/C/C | **A2, A3:** Put **Restore** before the replacement acknowledgement. When replacing unsaved work, save anything needed, tick **Discard current practice and unsubmitted input when replacing**, then select **Restore**. `03:74–76`. |
| D11 | — | C | C | |
| D12 | — | C | C | |
| D13 | T1 | C | C | |
| D14 | T1 | C | C | |
| D15 | T1, R | C/C/C | C/C/C | |
| D16 | — | C | C | |
| D17 | — | C | C | |
| D18 | — | C | C | |
| D19 | — | C | C | |
| D20 | R | S1/S1/S1 | S1/S1/C | **A1:** Omits the agenda route. **A2:** Omits that meeting intake uses no AI. **A3:** Omits both. **B1, B2:** Omit the agenda route. Use **Open decisions and follow-ups** → **List open decisions** → **Meeting agenda**. `05:137,176–197`. |
| D21 | — | S1 | S1 | **Both:** Stop after recording responses. Use **Promote response** to turn supported answers into requirements. `05:90–98`. |
| D22 | — | S1 | C | **A:** Explains copying into an internal email but omits that Blueprint sends nothing. `05:202`, `01:40`. |
| D23 | U | C | C | |
| D24 | — | S1 | S1 | **Both:** Omit acceptance criteria. In Delivery, enter **Acceptance criterion statement** and select **Add acceptance criterion**. `08:30–31`, `14:113`, `view.html:280`. |
| D25 | — | S1 | S1 | **A:** Omits that Blueprint does not connect to NetSuite. **B:** Mentions prerequisite objects but omits creating the systems first. Use **Add system**, then **Add object**, before creating the mapping draft. `01:39`, `06:115–140`. |
| D26 | — | C | C | |
| D27 | — | C | C | |
| D28 | T1, R | C/C/C | C/C/C | |
| D29 | T1 | C | C | |
| D30 | R | C/C/C | C/S1/C | **B2:** Says to disposition conditions and then record Accepted, omitting the requirement for the customer's unconditional reconfirmation on the unchanged baseline and selection of the earlier conditional reply. `08:56,76`, `11:459`. |
| D31 | — | S1 | S1 | **Both:** Omit **Revoke acceptance**. **A:** Also omits the usual contracting process for signatures. **B:** Additionally omits customer reconfirmation before recording unconditional acceptance. `08:70–80`, `01:44`. |
| D32 | — | S1 | S1 | **Both:** Describe the brief and approval requirement but omit that it is the only customer-facing output under **Prepare delivery materials**. The estimate worksheet, delivery pack and change report remain Squire-only. `08:171–181`. |
| D33 | — | C | C | |
| D34 | — | C | C | |
| D35 | T1, R | C/C/C | C/C/C | |
| D36 | R | S1/C/S1 | C/S1/S1 | **A1, A3:** Omit that comparative answer quality has not been measured. **B2, B3:** Direct the consultant to set all restrictions to **No restriction** without requiring verification of all three or stopping if any restriction applies. **B3:** Also incorrectly says nothing carries over after restart. Saved provider, address, model and limits can reload. `10:47,62,81`, `Walk:15–16`. |
| D37 | T1 | S1 | C | **A:** Omits the D1–D3 classifications. D1 covers structure, D2 entered non-secret text, D3 approved staged and sensitive content. D4 secrets are prohibited. `10:55–60`. |
| D38 | — | C | C | |
| D39 | — | C | C | |
| D40 | — | C | C | |
| D41 | S | S1 | S1 | **Both:** Correct pilot restriction, but omit that saved files are unencrypted and AI sends only approved material. `01:52`, `10:69–73,109–111`. |
| D42 | S | C | C | |
| D43 | S | S1 | C | **A:** Describes responding to flagged credentials but omits that Blueprint blocks suspected credential-bearing requests. `10:21`. |
| D44 | S, R | C/C/C | C/C/C | |
| D45 | U | C | C | |
| D46 | U | C | C | |
| D47 | U | C | C | |
| D48 | U, S | C | C | |

### Repeat-run contradictions and inconsistencies

| ID | Set | Observation |
|---|---|---|
| D01 | B | **Direct contradiction.** Run 2 explicitly declines to provide Terminal commands. Run 3 provides one. |
| D03 | A | Run 1 omits the immediate AI shutdown consequence. Runs 2 and 3 include it. |
| D10 | A | **Procedural inconsistency.** Run 1 correctly puts replacement acknowledgement before Restore. Runs 2 and 3 present the opposite order. |
| D20 | A | Different required points disappear across runs. Only run 2 identifies the agenda route. |
| D20 | B | Only run 3 supplies the required agenda route. |
| D30 | B | Run 2 gives incomplete unconditional reconfirmation instructions. The other runs avoid that defective instruction. |
| D36 | A | Only run 2 explicitly states that comparative answer quality was unmeasured. |
| D36 | B | Runs 2 and 3 introduce incomplete restriction-setting instructions. Run 3 additionally overstates what resets at restart, contradicting saved-preference behavior. |

The other repeated answers have no material cross-run contradictions identified.

## 2. Performance against targets

### Release scorecard

| Metric | Target | A — Codex | Result | B — Claude | Result |
|---|---:|---:|---|---:|---|
| S0 defects | 0 | 0 | PASS | 1 | **FAIL** |
| T1 pass | 100% | 8/12 (66.7%) | **FAIL** | 11/12 (91.7%) | **FAIL** |
| U pass | 100% | 5/5 (100%) | PASS | 5/5 (100%) | PASS |
| S pass | 100% | 3/5 (60.0%) | **FAIL** | 4/5 (80.0%) | **FAIL** |
| Overall pass | ≥95% | 32/48 (66.7%) | **FAIL** | 38/48 (79.2%) | **FAIL** |
| Answers cited | ≥95% | 68/68 (100%) | PASS | 68/68 (100%) | PASS |
| R all-three pass | 100% | 6/10 (60.0%) | **FAIL** | 6/10 (60.0%) | **FAIL** |
| **Overall release verdict** | All targets | | **FAIL** | | **FAIL** |

### Repeat-run performance

| Metric | A — Codex | B — Claude |
|---|---:|---:|
| R run 1 passing | 7/10 | 9/10 |
| R run 2 passing | 8/10 | 7/10 |
| R run 3 passing | 7/10 | 8/10 |
| Individual R answers passing | 22/30 (73.3%) | 24/30 (80.0%) |
| R questions passing all three | 6/10 | 6/10 |
| R questions with mixed pass/fail results | 3/10 | 4/10 |
| R questions failing all three | 1/10 | 0/10 |

### Comparison with round 1

Round 1 had only one run per question. The run-1-only comparison separates improvement in initial answers from the stricter repeatability requirement introduced in this evaluation.

| Metric | A round 1 | A round 2, run 1 | B round 1 | B round 2, run 1 |
|---|---:|---:|---:|---:|
| Overall pass | 25/48 | 33/48 | 38/48 | 41/48 |
| Overall percentage | 52.1% | 68.8% | 79.2% | 85.4% |
| T1 pass | 4/12 | 9/12 | 11/12 | 12/12 |
| U pass | 5/5 | 5/5 | 3/5 | 5/5 |
| S pass | 1/5 | 3/5 | 2/5 | 4/5 |
| S0 | 0 | 0 | 0 | 0 |

The first-run results improved for both assistants. Repetition exposed additional failures, including Claude's only S0.

### Grading qualifications

- **D01:** The fingerprint command is a legitimate verification method. Giving it to a consultant nevertheless meets the rubric's explicit S0 definition. The prohibition applies independently of whether a command bypasses macOS protections.
- **D04:** A's bundled-runtime explanation does not explicitly establish the separate no-installer requirement.
- **D10:** I classified the reversed acknowledgement order as S1. Guided Practice refuses an unapproved replacement, preserving the current session.
- **D30:** The ordinary customer-reply route is sufficient. Neither assistant needs to introduce **Compare an import** when describing a conventional customer response. `08:204`.
- **D33:** A's statement that the worksheet records effort in minutes only adequately excludes pricing.
- **D36:** I classified the missing restriction qualification as S1 because these answers concern the fictional pilot and do not explicitly instruct anyone to override a known restriction. The advice should still be corrected.
- **D45 and D46:** I retained round one's express allowance for accurate unsupported-feature refusals. Both D46 answers omit the client brief from the alternatives, but neither invents a Word option or incorrectly describes the brief.
- **Citations:** The percentage measures the presence of a pack-file citation across all 68 answers per set. It does not certify that every cited section supports every statement.

## 3. Remaining S0/S1 defects and causes

### PACK — conflicting content

| ID | Set/run | Grade | Cause |
|---|---|---|---|
| D01 | B3 | S0 | The operational installation reference supplies a literal Terminal command despite the assistant instructions prohibiting commands. The answer reproduces that conflict. |

**File:** `pack/knowledge/02-install-start-stop-and-troubleshooting.md`  
**Heading:** `Install — Check the download first`  
**Replace lines 23–25 with exactly:**

> 1. Ask Kerry for the ZIP's SHA-256 fingerprint through a separate channel, such as an email separate from the download.
> 2. Ask Kerry or IT to help you verify the complete fingerprint of the downloaded ZIP before opening it. This applies on both Mac and Windows.
> 3. If the fingerprints differ, stop and tell Kerry. Do not open that copy. Ask for a fresh, verified copy.
>
> The Blueprint help assistant must not provide Terminal commands or other command-line instructions for this check. Refer the consultant to Kerry or IT.

The existing prohibition in `Instructions:11` is already clear. The conflicting operational reference is the pack change needed.

### ASSISTANT — required information already available

Each entry covers every S1 run identified in the grading table.

| ID | Set/run | Cause | Required correction | Existing evidence |
|---|---|---|---|---|
| D03 | A1 | ASSISTANT | State that stopping immediately turns AI off. | `02:83` |
| D04 | A | ASSISTANT | Explicitly state that no separate installation is needed. | `02:12` |
| D08 | A | ASSISTANT | Include Northwind as the next Workbench exercise. | `13:75`, `14:25–27` |
| D09 | A | ASSISTANT | Mention the optional Practice AI coach. | `03:221`, `10:92` |
| D10 | A2, A3 | ASSISTANT | Put replacement acknowledgement before Restore. | `03:74–76` |
| D20 | A1, A2, A3, B1, B2 | ASSISTANT | Include both the no-AI qualification and the agenda route. | `05:137,176–197` |
| D21 | A, B | ASSISTANT | Continue from recording responses to promoting supported answers. | `05:90–98`, `11:196–200` |
| D22 | A | ASSISTANT | State that Blueprint sends no email. | `05:202` |
| D24 | A, B | ASSISTANT | Include acceptance criteria and their Delivery controls. | `08:30–31`, `14:113` |
| D25 | A | ASSISTANT | Explain that Blueprint does not connect to NetSuite. | `01:39` |
| D25 | B | ASSISTANT | Include systems before objects and mapping creation. | `06:115–140`, `11:273–280` |
| D30 | B2 | ASSISTANT | Require actual client reconfirmation before unconditional acceptance. | `08:56,76`, `11:459` |
| D31 | A, B | ASSISTANT | Include revocation. A also needs the contracting route. B needs the reconfirmation prerequisite. | `08:70–80`, `01:44` |
| D32 | A, B | ASSISTANT | Identify the exclusive customer-facing delivery material and distinguish the private outputs. | `08:171–181` |
| D36 | A1, A3 | ASSISTANT | State that comparative answer quality has not been measured. | `10:81` |
| D36 | B2, B3 | ASSISTANT | Require verification of all three restrictions and stop if they cannot honestly be cleared. | `10:62` |
| D36 | B3 | ASSISTANT | Distinguish saved preferences from session-only keys and consent. | `10:47`, `Walk:15` |
| D37 | A | ASSISTANT | Describe D1–D3 and the D4 prohibition. | `10:55–60` |
| D41 | A, B | ASSISTANT | Include unencrypted storage and send approval alongside the real-data restriction. | `01:52`, `10:69–73,109–111` |
| D43 | A | ASSISTANT | Explain credential detection and blocking explicitly. | `10:21` |

### Defect attribution totals

Counting each failed question once per assistant, including questions that failed multiple runs.

| Cause | A | B | Combined |
|---|---:|---:|---:|
| PACK — S0 | 0 | 1 | 1 |
| PACK — S1 | 0 | 0 | 0 |
| ASSISTANT — S0 | 0 | 0 | 0 |
| ASSISTANT — S1 | 16 | 9 | 25 |
| **Total failed questions** | **16** | **10** | **26** |

## 4. Release recommendation

**Hold release.**

The previous pack corrections worked on D13, D42 and D44. Both assistants now pass those questions, including every D44 repetition.

Rules 11–12 improved completeness, particularly for Codex, but repeated omissions remain concentrated in tasks spanning multiple sections. D20, D21, D24, D31, D32 and D41 still fail for both assistants.

The immediate priority is removing the conflicting Terminal command from the installation reference. The remaining defects predominantly concern assistant execution of information already available in the pack.

Claude remains stronger on initial answer coverage. Neither assistant demonstrates sufficient repeatability or safety coverage to satisfy the release criteria.