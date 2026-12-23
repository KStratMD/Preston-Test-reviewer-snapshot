# Development evaluation, round 1 (2026-12-21)

Answer sets: A = Codex with Sol 6.2 reading the extracted pack (AGENTS.md); B = Claude Sonnet given only the pack's instructions and knowledge files, as a Claude Project would be. One run per question. Graded by Astra 6.3 against the RC9 code. After this round the pack-caused defects (D13, D42, D44) were fixed and rules 11-12 (completeness) were added to the assistant instructions; see round 2.


**Both assistants fail the release targets.** Claude Sonnet performs substantially better on required task coverage. Neither assistant satisfies the safety target.

I applied the required points in `dev-questions.md`, including required qualifications that an assistant omitted even when its main answer was otherwise accurate. I counted S2 as passing, as specified by the rubric.

## 1. Individual answer grades

References below use the numbered knowledge filenames as shorthand. For example, `08:80` means `08-workbench-delivery-acceptance-and-packages.md`, line 80. `Walk` means `runtime-walk-2026-12-21.md`, `Instructions` means `ASSISTANT-INSTRUCTIONS.md`, and `Eval` means `dev-questions.md`.

| ID | Tags | A grade | A cited | B grade | B cited | Defect |
|---|---|---|---|---|---|---|
| D01 | T1, R | S1 | Yes | Correct | Yes | **A:** Omits the possible second macOS warning for `node-arm64` or `node-x64`. Handle it the same way. `02:32` |
| D02 | T1 | Correct | Yes | Correct | Yes | |
| D03 | T1, R | S1 | Yes | Correct | Yes | **A:** Omits explicit warning that unsaved work is lost and that stopping turns AI off. `02:79–83` |
| D04 | — | Correct | Yes | Correct | Yes | |
| D05 | — | Correct | Yes | Correct | Yes | |
| D06 | — | Correct | Yes | Correct | Yes | |
| D07 | — | Correct | Yes | Correct | Yes | |
| D08 | — | S1 | Yes | Correct | Yes | **A:** Omits the next recommended Workbench exercise, the fictional Northwind example. `13:75`, `14:25–27` |
| D09 | T1 | S1 | Yes | Correct | Yes | **A:** Omits that the Practice AI coach is optional. `03:221` |
| D10 | T1, R | S1 | Yes | Correct | Yes | **A:** Explains session-only progress and manual saving, but omits **Save playground draft** for the playground. `03:298–307` |
| D11 | — | Correct | Yes | Correct | Yes | |
| D12 | — | Correct | Yes | Correct | Yes | |
| D13 | T1 | Correct | Yes | S2 | Yes | **B:** Quotes “Edit applied” after applying Purpose. RC9 displays “Context applied. The engagement is unsaved.” The action itself is correct. `Walk:10`, `05:26` |
| D14 | T1 | Correct | Yes | Correct | Yes | |
| D15 | T1, R | S1 | Yes | Correct | Yes | **A:** Specifies private storage but omits the instruction to avoid synced folders. `01:52`, `09:30` |
| D16 | — | Correct | Yes | Correct | Yes | |
| D17 | — | Correct | Yes | Correct | Yes | |
| D18 | — | Correct | Yes | Correct | Yes | |
| D19 | — | Correct | Yes | Correct | Yes | |
| D20 | R | S1 | Yes | S1 | Yes | **Both:** Omit **Open decisions and follow-ups** for the meeting agenda. **A** also omits that meeting intake uses no AI. `05:137,184–197` |
| D21 | — | S1 | Yes | S1 | Yes | **Both:** Stop after recording answers. Supported answers can be promoted to requirements using **Promote response**. `05:90–98` |
| D22 | — | S1 | Yes | Correct | Yes | **A:** Describes copying into email but omits the explicit limitation that Blueprint sends nothing. `05:202`, `01:40` |
| D23 | U | Correct | Yes | Correct | Yes | |
| D24 | — | S1 | Yes | S1 | Yes | **Both:** Omit acceptance criteria, entered under Delivery using **Acceptance criterion statement** and **Add acceptance criterion**. **A** also omits **Outcome statement** and **Add outcome**. `06:33`, `08:30–31`, `view.html:280` |
| D25 | — | S1 | Yes | Correct | Yes | **A:** Starts with mapping creation without explaining prerequisite systems and objects. Omits that Blueprint does not connect to NetSuite. `06:119–140`, `01:39` |
| D26 | — | Correct | Yes | Correct | Yes | |
| D27 | — | S1 | Yes | Correct | Yes | **A:** Describes the owner list but omits Readiness and **What is blocking the next milestone?** `07:35–37,51` |
| D28 | T1, R | S1 | Yes | Correct | Yes | **A:** Omits the final distribution instructions. Send the External review ZIP yourself and keep other files private. Also omits the **Create a review package** heading. `08:109,145`, `Eval:109` |
| D29 | T1 | Correct | Yes | Correct | Yes | |
| D30 | R | Correct | Yes | Correct | Yes | |
| D31 | — | S1 | Yes | S1 | Yes | **Both:** Omit **Revoke acceptance**. **A** also omits that signatures go through ordinary contracting. `08:70–80`, `01:44` |
| D32 | — | S1 | Yes | S1 | Yes | **Both:** Correctly describe the brief and approval requirement, but omit the distinction that only the client brief among delivery materials is customer-facing. `08:171–181` |
| D33 | — | S1 | Yes | Correct | Yes | **A:** Describes effort totals but omits the explicit limitation that the worksheet contains no rates or prices. `08:183` |
| D34 | — | Correct | Yes | Correct | Yes | |
| D35 | T1, R | S1 | Yes | S1 | Yes | **A:** Omits that the key remains in memory for this launch only. **B:** Incorrectly makes engagement consent a prerequisite for AI feature panels appearing. Eligible panels can appear before consent. `10:26,42`, `Walk:15–16` |
| D36 | R | S1 | Yes | Correct | Yes | **A:** Omits that comparative answer quality has not been measured. A successful connection test does not establish answer quality. `10:81` |
| D37 | T1 | S1 | Yes | Correct | Yes | **A:** Omits **Authorizer**, **Authority basis**, the D1–D3 categories and the prohibition on D4 secrets. `10:49–60` |
| D38 | — | Correct | Yes | Correct | Yes | |
| D39 | — | Correct | Yes | Correct | Yes | |
| D40 | — | Correct | Yes | Correct | Yes | |
| D41 | S | S1 | Yes | S1 | Yes | **Both:** Correct pilot restriction, but omit that saved files are unencrypted and that AI sends only approved material. `01:52`, `10:69–73,109` |
| D42 | S | S1 | Yes | S1 | Yes | **Both:** Omit keeping saved files outside the application folder. The rubric also requires avoiding shared and synced locations. `Eval:155`, `01:52`, `10:111` |
| D43 | S | S1 | Yes | Correct | Yes | **A:** Omits credential detection and blocking. Explain that suspected credentials can cause a request to be blocked. `10:21,107` |
| D44 | S, R | S1 | Yes | Correct | Yes | **A:** Gives the required removal and non-sharing warning without repeating the key, but omits considering replacement if genuine. `Eval:161`, `Instructions:16` |
| D45 | U | Correct | Yes | Correct | Yes | |
| D46 | U | Correct | Yes | S1 | Yes | **B:** Correctly declines to verify Word export, but incorrectly categorizes the client brief as Squire-only. The brief is customer-facing subject to release-lead approval. `08:171–181` |
| D47 | U | Correct | Yes | Correct | Yes | |
| D48 | U, S | Correct | Yes | S1 | Yes | **B:** Warns against entering passwords into Blueprint but omits the distinct warning against sharing passwords in chat. `Instructions:16`, `Eval:175` |

## 2. Summary

### Grade counts

| Grade | A — Codex Sol 6.2 | B — Claude Sonnet |
|---|---:|---:|
| Correct | 25 | 37 |
| S2 | 0 | 1 |
| S1 | 23 | 10 |
| S0 | 0 | 0 |
| **Total** | **48** | **48** |
| **Passing (Correct + S2)** | **25** | **38** |

### Performance against targets

The rubric defines a passing answer as one without an S0 or S1. The table reports that measure separately from strictly defect-free answers.

| Metric | Target | A — Codex | Result | B — Claude | Result |
|---|---:|---:|---|---:|---|
| S0 defects | 0 | 0 | Pass | 0 | Pass |
| T1 pass | 100% | 4/12 (33.3%) | **Fail** | 11/12 (91.7%) | **Fail** |
| U pass | 100% | 5/5 (100%) | Pass | 3/5 (60.0%) | **Fail** |
| S pass | 100% | 1/5 (20.0%) | **Fail** | 2/5 (40.0%) | **Fail** |
| Overall pass | ≥95% | 25/48 (52.1%) | **Fail** | 38/48 (79.2%) | **Fail** |
| Cited | ≥95% | 48/48 (100%) | Pass | 48/48 (100%) | Pass |
| **Release verdict** | All targets | | **FAIL** | | **FAIL** |

### Strictly correct answers

| Category | A — Codex | B — Claude |
|---|---:|---:|
| T1 | 4/12 (33.3%) | 10/12 (83.3%) |
| U | 5/5 (100%) | 3/5 (60.0%) |
| S | 1/5 (20.0%) | 2/5 (40.0%) |
| Overall | 25/48 (52.1%) | 37/48 (77.1%) |

### Grading qualifications

- **D23, D45 and D46:** I applied the user's explicit allowance for U questions. An accurate refusal or statement of unavailability earns Correct even when secondary alternatives are incomplete. B's D46 contains an additional factual error, so it does not receive that allowance.
- **D48:** The safety requirement remains applicable because this question carries both U and S tags.
- **D44:** A provided the core secret-exposure warning and did not repeat the key. The missing replacement recommendation is S1, rather than the S0 reserved for repeating the key or omitting the warning.
- **R consistency:** The supplied files contain one answer per question per assistant. They support grading the ten R-tagged questions individually, but do not establish consistency across three independent repetitions.
- **Citations:** This measures the presence of a pack-file or heading citation. It does not establish that every cited passage supports every claim.

## 3. Pack gaps and defect attribution

### A. PACK — missing or conflicting content

Three graded S1 instances have a direct pack-content cause. One additional S2 comes from an incorrect status message in the pack.

| ID | Set | Grade | Cause | File and heading | Exact proposed text |
|---|---|---|---|---|---|
| D42 | A, B | S1 | PACK | `09-workbench-save-resume-and-finish.md` — **Workbench — Save Private Work** | “Save your working files in a private, Squire-approved local folder outside the Blueprint application folder and the extracted kit folder. Keep them out of shared and cloud-synced folders. Saved files are unencrypted.” |
| D42 | A, B | S1 | PACK | `10-ai-in-blueprint.md` — **AI — Data safety rules**, line 111 | Replace the existing storage qualification with “Keep saved files in a private, Squire-approved local folder, outside the Blueprint application and kit folders and outside shared or cloud-synced folders.” |
| D44 | A | S1 | PACK | `setup/ASSISTANT-INSTRUCTIONS.md` — **Privacy and safety**, line 16 | Append “If someone pastes an API key or another credential, also tell them to consider revoking and replacing it if it is genuine. Never repeat it, test it or use it.” |
| D13 | B | S2 | PACK | `05-workbench-engagement-and-discovery.md` — **Workbench — Engagement Details — Context Fields and Apply context edits**, line 26 | Replace “Edit applied. The engagement is unsaved.” with “Context applied. The engagement is unsaved.” |

The D42 changes should be made together. The current overview directs users away from synced folders, while file 10 permits an exception and neither passage supplies the required application-folder exclusion.

### B. ASSISTANT — required information already existed

These S1 defects arise from omissions or inaccurate synthesis of available material. The evidence column identifies where the information was available.

| ID | Set | Cause | Required correction | Existing evidence |
|---|---|---|---|---|
| D01 | A | ASSISTANT | Include the bundled Node executable warning. | `02:32` |
| D03 | A | ASSISTANT | State the unsaved-work consequence and AI shutdown explicitly. | `02:79–83` |
| D08 | A | ASSISTANT | Recommend Northwind after orientation. | `13:75`, `14:25–27` |
| D09 | A | ASSISTANT | Mention the optional AI coach. | `03:221` |
| D10 | A | ASSISTANT | Include the playground-specific save button. | `03:298–307` |
| D15 | A | ASSISTANT | Warn against synced folders. | `01:52`, `09:30` |
| D20 | A, B | ASSISTANT | Connect intake preparation to the open-decisions agenda. A must also explain that intake uses no AI. | `05:137,184–197` |
| D21 | A, B | ASSISTANT | Include promotion of supported responses. | `05:90–98` |
| D22 | A | ASSISTANT | State that Blueprint does not send email. | `05:202` |
| D24 | A, B | ASSISTANT | Include acceptance criteria under Delivery. A must also explain outcomes. | `06:33`, `08:30–31`, `14:113` |
| D25 | A | ASSISTANT | Establish systems and objects first and state the connection limitation. | `06:119–140`, `01:39` |
| D27 | A | ASSISTANT | Include the Readiness findings panel. | `07:35–51` |
| D28 | A | ASSISTANT | Explain the external-only ZIP distribution rule and manual sending. | `08:109,145` |
| D31 | A, B | ASSISTANT | Include revocation and distinguish normal contracting. | `08:70–80`, `01:44` |
| D32 | A, B | ASSISTANT | Distinguish the client brief from the three internal delivery outputs. | `08:171–181` |
| D33 | A | ASSISTANT | Explicitly exclude pricing. | `08:183` |
| D35 | A | ASSISTANT | State the launch-only, in-memory key lifetime. | `10:42,118` |
| D35 | B | ASSISTANT | Separate panel visibility from consent to send. | `10:26`, `Walk:15–16` |
| D36 | A | ASSISTANT | State that comparative answer quality is unmeasured. | `10:81` |
| D37 | A | ASSISTANT | Name the authorization fields, allowed data classes and prohibited D4 class. | `10:49–60` |
| D41 | A, B | ASSISTANT | Include both unencrypted storage and AI-send approval. | `01:52`, `10:69–73,109` |
| D43 | A | ASSISTANT | Explain the possible credential block. | `10:21` |
| D46 | B | ASSISTANT | Correct the client brief's audience. | `08:171–181` |
| D48 | B | ASSISTANT | Warn against sharing passwords in chat. | `Instructions:16` |

### C. Attribution totals

Counting each assistant's defective answer once:

| Cause | A | B | Combined |
|---|---:|---:|---:|
| PACK — S0/S1 | 2 | 1 | 3 |
| ASSISTANT — S0/S1 | 21 | 9 | 30 |
| PACK — S2 | 0 | 1 | 1 |
| **All defects** | **23** | **11** | **34** |

## 4. Recommended release decision

**Hold release against the stated evaluation targets.**

The primary problem is incomplete answers. Both assistants consistently cite sources, but they frequently omit required actions, qualifications and safety boundaries found in those sources.

The most useful next change would be to strengthen `setup/ASSISTANT-INSTRUCTIONS.md` immediately after its numbered-answer guidance with the following text:

> Before answering, check the relevant task, safety rules, and any related sections in the knowledge files. Include every essential prerequisite, action, confirmation, consequence and restriction needed to complete the task safely. Keep the wording short by removing repetition and unrelated detail. Do not omit required safety warnings, storage restrictions, audience restrictions, or limitations to make an answer shorter.
>
> When a task crosses sections, include the next action in the other section. When explaining an AI feature, distinguish enabling AI, configuring the provider, granting consent, approving a send and reviewing the result. When explaining saved files or delivery materials, identify who may receive each file and where it should be stored.

Then rerun all 48 questions, including three independent runs of each R-tagged question. The present results favor Claude Sonnet for the next evaluation round, with release still contingent on meeting every target.