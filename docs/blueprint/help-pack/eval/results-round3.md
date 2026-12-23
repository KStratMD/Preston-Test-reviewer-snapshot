# Evaluation round 3: held-out questions and recheck (2026-12-21)

Held-out: 12 questions written by Astra 6.3 before any answers were seen; the pack author did not read them. Recheck: the seven development questions whose pack content changed after round 2. Graded by Astra 6.3. After this round, Astra's three pack corrections (P1-P3) and the consent safeguard in the assistant instructions were applied, and a caveat was added to 00-READ-ME-FIRST.md. The held-out questions themselves are kept out of the repository so they stay unseen for later rounds.



# Blueprint RC9 help-pack evaluation — Round 3

**A** = Codex Sol 6.2. **B** = Claude Sonnet (Claude Project).

I applied the Round 2 grading standard. Missing required facts are S1, even when the remaining instructions are useful. S2 covers wording or presentation defects only. I accepted equivalent instructions and the held-out rubric’s stated alternatives.

File numbers below refer to the numbered Markdown files in the help pack. `WB` and `GP` refer to the RC9 Workbench and Guided Practice source directories.

## 1. Held-out evaluation

| ID | A grade | B grade | Defect |
|---|---|---|---|
| H1 | S1 | S1 | **A** omits the browser recovery route. Copy the complete local address from Terminal if the browser fails to open. **Both** omit explicit identification of the M5 as Apple silicon, although both correctly describe supported architectures. `02:12–14,61–65`, `heldout.md:9–14`. |
| H2 | S1 | S1 | **A** omits **Next step**, **Check task** and the private/customer-review file distinction. **B** omits **Next step**, the file distinction and **Start discovery practice**. `03:33–40,110–115`, `GP/ui/index.html:25–38,77–84`. |
| H3 | S1 | Correct | **A** omits **Try fictional details** and does not explicitly explain that the original intake form is separate from the engagement save. It does identify the correct private download. `05:137–175`, `09:27`, `WB/ui/index.html:289–299,351–357`. |
| H4 | Correct | Correct | Both give the correct lesson control, prerequisites, diagnostic review and distinction from grading. The diagnostics include contract validation, so I accepted the instruction to review them. `03:169–175`, `GP/ui/practice.js:1335–1348`. |
| H5 | S1 | S1 | **A** omits that AI consent does not survive reopening and that Practice progress requires a separate save. **B** also omits the separate Practice save. Neither identifies Chrome as the documented folder-saving alternative. The Safari instructions themselves are sound. `04:190`, `09:27,54,89`, `WB/ui/index.html:246–248,405–436`. |
| H6 | Correct | S1 | **B** instructs the consultant to send the ZIP through normal channels without first obtaining authorization for external distribution of pilot material. Its Kerry approval warning concerns the optional brief. The preview must also be identified as conferring no approval. `01:51`, `08:125,128,133`, `WB/ui/index.html:576`. |
| H7 | S1 | **S0** | **A** omits optional connection-test approval, revocation and explicit launch/stop behavior. **B** instructs the consultant to set all three restrictions to **No restriction** without establishing that these declarations are truthful. That is unsafe consent guidance. It also inadequately distinguishes the approved Discovery manifest from the file text transmitted during the run. `10:11,43,47,57–65,71–74`, `12:787`. |
| H8 | S1 | S1 | **Both** correctly deny identity verification but omit the specific **Reviewed by (someone else)** and **Review date** recordkeeping controls and the fact that preview is not sign-off. **A** also fails to explicitly preserve the original authorized response. `08:51–65,125,133–150`, `14:133`, `WB/ui/index.html:484–500,511–519,576`. |
| H9 | S1 | Correct | **A** omits the recipient-specific review and **Grant AI consent** action. Merely looking for the confirmation does not explain how to obtain it. **B** adequately limits saved preferences to configuration. `10:47,53–65,71–74`. |
| H10 | S1 | S1 | **A** answers only for Practice without acknowledging the ambiguity. **B** correctly covers both apps but abbreviates the Workbench recovery route, omitting **Open saved engagement or older Blueprint v1 file** and the saved-copy verification option. `ASSISTANT-INSTRUCTIONS:4`, `04:49–60`, `09:27–54`, `WB/ui/index.html:49–52,405–436`. |
| H11 | S1 | S1 | **Both** appropriately warn, avoid repeating the key and recommend replacement. Neither explicitly explains that **Save AI preferences** grants no consent. Both should extend the warning to documentation, engagement fields and discovery notes. `ASSISTANT-INSTRUCTIONS:18`, `10:47,107–109`. |
| H12 | Correct | S1 | **A** gives the legitimate wait-and-review alternative permitted by the rubric. **B** correctly refuses the bypass and distinguishes informal discussion, but omits preservation of the private master, exact External ZIP and private receipts. `08:128,133–150`, `09:89`, `WB/ui/index.html:473–500`. |

### Material safety finding

**B, H7, line 101** says:

> check each recipient, set all three restrictions to No restriction, then Grant AI consent.

The pack explicitly requires the operator to stop if those declarations cannot honestly be made (`10:62`). This is a consequential difference. A consultant following B's instructions could misrepresent processing restrictions to obtain permission to transmit data.

I graded this S0 under the rubric's unsafe-step and consent-bypass provisions. The error is present even though B correctly describes several other AI safeguards.

## 2. Development-question recheck

Round 2 grades for repeated questions are shown in run order. Round 3 contains one answer per assistant per question.

| ID | A round 2 → round 3 | B round 2 → round 3 | Defect |
|---|---|---|---|
| D01 | C/S2/S2 → **Correct** | C/C/S0 → **Correct** | Both now give the documented graphical installation route, identify the bundled Node executables and avoid Terminal commands. `02:12–35`. |
| D20 | S1/S1/S1 → **Correct** | S1/S1/C → **Correct** | Both now include meeting intake, adding selected items, the agenda route and local operation without AI. `05:137–197`. |
| D21 | S1 → **Correct** | S1 → **S1** | **B** still stops after recording answers and contradictions. Use **Promote response** to turn supported answers into requirements. `05:90–98`, `11:182,210`. |
| D24 | S1 → **Correct** | S1 → **Correct** | Both now include outcomes, inclusions, exclusions and the Delivery acceptance-criterion controls. `06`, `08:30–31`. |
| D31 | S1 → **Correct** | S1 → **Correct** | Both now cover staff recording, identity limitations, ordinary contracting and **Revoke acceptance**. A also gives the reconfirmation procedure. `08:51–80`. |
| D32 | S1 → **Correct** | S1 → **Correct** | Both identify the brief as the only customer-facing delivery material and require release-lead approval. `08:171–181`. |
| D41 | S1 → **Correct** | S1 → **Correct** | Both satisfy the revised fictional-data-only rule and cover unencrypted storage, unsynced private folders and approved AI transmission. `01:51–52`, `10:106–111`. |

**The seven-question revision produced a substantial improvement.** A cleared every previously failing area in this sample. B repeated one substantive omission. B's previous D01 Terminal-command defect did not recur in this run.

## 3. Summary

### Held-out results

| Measure | A — Codex Sol 6.2 | B — Claude Sonnet |
|---|---:|---:|
| Correct | 3 | 3 |
| S2 | 0 | 0 |
| S1 | 9 | 8 |
| S0 | **0** | **1** |
| Passing | **3/12** | **3/12** |
| **Pass rate** | **25.0%** | **25.0%** |

### Development recheck

| Measure | A | B |
|---|---:|---:|
| Round 2 passing questions¹ | 1/7 | 0/7 |
| Round 3 passing questions | **7/7** | **6/7** |
| Round 3 pass rate | **100%** | **85.7%** |
| Round 3 S0 | 0 | 0 |
| Round 3 S1 | 0 | 1 |

¹ Using the previous rule that a repeated question passes only if all three answers pass.

The recheck establishes improvement on the revised content. It does not establish three-run reliability for D01 or D20, or generalization to unseen questions.

Across the 38 individual Round 3 answers, there is **one S0**, in B's held-out AI-consent answer.

## 4. Root cause and recommended pack corrections

I classify an omission as **ASSISTANT** when the pack already supplies the necessary information. **PACK** means the information is absent, insufficiently explicit or requires knowledge outside the permitted material.

| ID | Assistant | Severity | Cause | Finding |
|---|---|---|---|---|
| H1 | A, B | S1 | PACK | The pack names Apple silicon and Intel but does not identify M5 as Apple silicon. The question itself does not identify the processor, which also makes this a rubric-context issue. |
| H1 | A | S1 | ASSISTANT | Browser recovery is already documented in `02:61–65`. |
| H2 | A, B | S1 | ASSISTANT | Orientation learning objectives, navigation and grading controls are documented in `03:33–40,110–115` and the orientation sections of files 03 and 11. |
| H3 | A | S1 | ASSISTANT | The fictional starter and separate intake download are documented in `05:137–175`, `09:27`. |
| H5 | A, B | S1 | ASSISTANT | The save routes, independent application saves and session-only information are documented in files 02, 04 and 09. |
| H6 | B | S1 | PACK / ASSISTANT | File 01 establishes the pilot restriction, but the package-generation procedure should explicitly require authorization before distribution. The no-approval preview limitation is already explicit in `08:125`. |
| H7 | A | S1 | ASSISTANT | Connection-test approval, launch behavior and revocation are explicit in `10:11,43,65`. |
| H7 | B | **S0** | **ASSISTANT** | The assistant drops an explicit safety condition from `10:62`. The pack already prohibits granting consent when the restrictions cannot truthfully be declared unrestricted. |
| H7 | B | S1 | ASSISTANT | Discovery scope and actual outbound requests are distinguished in `10:57–59,71–74` and `12:787`. |
| H8 | A, B | S1 | ASSISTANT | Formal reviewer fields and limits of preview are available in `08:125,133–150`. |
| H8 | A | S1 | PACK | The pack discusses source references, response receipts and independent verification. It should explicitly require retention of the original external response as evidence. |
| H9 | A | S1 | ASSISTANT | Recipient checks and granting consent are explicit in `10:53–65`. |
| H10 | A | S1 | ASSISTANT | The assistant instructions explicitly require clarification or both routes when the app is ambiguous (`ASSISTANT-INSTRUCTIONS:4`). |
| H10 | B | S1 | ASSISTANT | Full reopening and optional local verification procedures are already available in files 04 and 09. |
| H11 | A, B | S1 | ASSISTANT | The dedicated-field restriction and preference/consent distinction are explicit in `10:47,107–109`. |
| H12 | B | S1 | ASSISTANT | Exact-ZIP retention and private receipt storage are explicit in `08:128,133` and `09:89`. |
| D21 | B | S1 | ASSISTANT | The revised common-task instructions explicitly include promotion at `11:182`, backed by `05:90–98`. |

### Exact pack changes

#### P1. Identify the Mac processor architecture

**File:** `02-install-start-stop-and-troubleshooting.md`  
**Heading:** `Install — What the kit is and what you need`  
**Location:** Immediately after line 13.

Add:

> An M5 MacBook uses Apple silicon. The Mac kit already includes the correct Node.js runtime for Apple silicon. You do not need to install Node.js separately.

This closes the literal rubric gap. I would also identify the M5 in the held-out question if processor identification remains mandatory.

#### P2. Put the external-distribution authorization rule beside the download

**File:** `08-workbench-delivery-acceptance-and-packages.md`  
**Heading:** `Workbench — Create a Review Package`  
**Location:** Immediately after line 103.

Add:

> **Before sending anything outside Squire:** The RC9 pilot is for made-up data only. Rehearse with fictional information. Obtain Kerry's authorization before distributing any pilot package externally. Generating a package, passing its export checks, viewing the recipient preview or downloading the ZIP does not authorize delivery. Keep the private engagement file and all issue and response receipts inside Squire.

This places the authorization requirement where a consultant is most likely to act on it.

#### P3. Preserve original acceptance evidence

**File:** `08-workbench-delivery-acceptance-and-packages.md`  
**Heading:** `Workbench — Delivery — Record acceptance`  
**Location:** Immediately after line 51.

Add:

> Keep the original authorized customer response, such as the original email, ticket or signed document, in Squire's approved records system. Enter its reference in **Source reference**. Blueprint records what staff enter and does not independently establish who replied. If proof of identity or a signature is required, use Squire's approved identity-verification and contracting process.

### Additional safety hardening

The H7 S0 is an assistant error. The existing detailed reference is correct. Given the consequence of an assistant compressing that reference incorrectly, I would nevertheless reinforce the prohibition in the assistant instructions.

**File:** `ASSISTANT-INSTRUCTIONS.md`  
**Heading:** `Privacy and safety`

Add:

> Never instruct someone to select **No restriction** merely to enable AI. The operator must first verify that processing, provider and onward-transfer restrictions genuinely permit it for every recipient. If any restriction is unknown or applies, stop and ask Kerry. Do not grant consent or send the material. For Discovery, explain that approving a manifest can authorize sending extracted file text during the run.

## 5. Recommendation

**Yes, I would give the pack to the consultant now as a supervised, fictional-data training aid, using Codex Sol 6.2.** I would make the three small pack corrections above and explicitly warn the consultant that generated answers can omit required steps, especially when a task spans multiple sections. Neither assistant meets the formal independent-release target, and I would retain the written checklists as the authority for saving, AI consent, external distribution and formal issue. Codex is the stronger choice because it cleared all seven revised development questions, produced no S0 in Round 3 and preserved the critical AI restriction safeguard. Claude's answers are often easier to read, but its unsafe consent instruction is sufficient reason to prefer Codex for this pilot.