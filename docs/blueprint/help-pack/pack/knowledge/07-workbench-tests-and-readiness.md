# Workbench Tests, Readiness, Evidence, and Traceability
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains how to run synthetic mapping and contract checks under Tests, read the five Readiness milestones and clear blocking findings, manage AI evidence notes, evidence records, capability intentions, change requests, and import findings, follow requirements end to end through explicit typed links, and use See blockers and owners and Check again.

## Workbench — Tests

Section 5 (**Tests**) runs your worked synthetic examples against your field mappings and validates the technical contract locally.

### Workbench — Tests — Run all checks and Run mapping and contract checks

- *What they are for*:
  - **Run all checks**: Runs synthetic examples for every active mapping in the engagement (up to 2,000 active mappings) along with technical contract validation in one batch.
  - **Run mapping and contract checks**: Runs synthetic examples for the single mapping chosen in **Mapping to check**, plus technical contract validation.
- *When shown or enabled*:
  - **Run all checks** is disabled if the engagement has zero active mappings or more than 2,000 active mappings (when over 2,000, run each mapping individually).
  - **Mapping to check** lists active mappings; **Run mapping and contract checks** runs for the selected mapping.
- *What they need first*: Apply or cancel all pending form edits and any open inline row edit first. Finish your mapping edits and test examples before running checks.
- *Steps*:
  1. Ensure no edits are pending.
  2. Select **Run all checks**, or choose a mapping in **Mapping to check** and select **Run mapping and contract checks**.
  3. If mapping or contract check results already exist in this session, Workbench opens **Review state that blocks session release** and tells you: "Review the existing mapping and contract evidence below, then run checks again to confirm replacement." Review the existing results, click the check button a second time, and confirm "Replace the reviewed mapping and contract evidence with the new check results?".
- *What you see after*: Status reports "Mapping and contract checks completed; review readiness below." Plain-language diagnostics list each mapping's pass/fail summary (for example, "Checked 3 synthetic examples (3 passed, 0 failed) against 4 mapped fields.") and contract validation result. For any failing example, Workbench shows the example name, the mismatched field, expected vs observed values (or unexpected error), and quick buttons to jump straight to that field or example in **Design**.
- *What results mean (and do not mean)*:
  - Passing checks prove that your local mapping rules produce the expected outputs on your fictional test examples and that the technical contract validates cleanly.
  - Passing checks *never* connect to a live vendor system, *never* prove real API credentials or live sandbox behavior, and *never* grant permission to run or deploy an integration.
- *Temporary session behavior and limits*:
  - Mapping and contract check results live only in memory for this session. They are *not* saved in your private engagement file and must be rerun whenever you reopen a saved file.
  - Any edit to a field mapping or test example makes earlier test results stale until you rerun checks.
  - Some edits, draft replacements, or session release require clearing existing test results first: open **Review state that blocks session release** (file 04) and select **Clear reviewed mapping and contract evidence**. Clearing evidence removes only the temporary test results; your mappings and examples stay intact.
  - Contract validation has a 1 MiB compute input limit. If exceeded, Workbench reports "Contract validation unavailable: too large for the 1 MiB compute input limit. No new validation evidence was recorded; review current readiness."

## Workbench — Readiness (What Is Blocking the Next Milestone?)

Section 6 (**Readiness**) shows **Milestones** at the top and **What is blocking the next milestone?** below. All readiness checks run locally with deterministic rules. AI never computes readiness, and no green readiness check approves scope, connects to a system, or grants execution permission.

### Workbench — Readiness — The Five Milestones

Under **Milestones**, each stage shows its current status (met, blocked, or unavailable), a short statement of its boundary, a button to review any blocking findings (for example, **Review 1 finding**), and an expandable **Technical details** section:

1. **Draft can be saved**: Indicates the engagement draft is structurally valid to save. It says nothing about completeness.
2. **Business review ready**: Indicates business context, scope boundaries, risk handling, responsibilities, acceptance criteria, and commercial disposition are complete enough for a person to review. It does *not* mean the client agreed or approved anything.
3. **Scope acceptance recorded**: Indicates a current, unconditional acceptance is recorded for the latest matching baseline with no open conditions. Note that an Internal acceptance can satisfy this readiness check, whereas formal client delivery requires a current External review acceptance.
4. **Technical handoff ready**: Indicates technical systems, objects, ownership, selected mappings, synthetic tests, and contract validation meet handoff checks (or, on a **Business only** profile, integration design is explicitly marked not applicable with a reason). Synthetic tests still never prove live vendor compatibility.
5. **Platform preparation**: Always *unavailable* in Workbench, because live platform access and runtime permission are always decided outside Blueprint.

### Workbench — Readiness — Working Through Findings

Under **What is blocking the next milestone?**, open findings are grouped by the stage they block (such as **Before saving a draft**, **Before business review**, **Before recording acceptance**, and **Before technical handoff**). When zero findings remain, Workbench displays "No open findings. Review the milestone limits before sharing."

Each finding offers four local or optional tools:

- **Fix this**: Jumps straight to the exact field, form, or section needed to resolve that finding, and displays a **Back to readiness summary** bar so you can return immediately after applying your fix.
- **Explain this finding**: Expands a built-in local offline explanation covering *Why it matters*, *What to do*, and any affected record identifiers.
- **Draft a follow-up question**: Expands a local offline suggested question for that finding, with **Apply to follow-up form** to copy the question into **Follow-ups** under **Discovery** (you still review it and supply owner role and condition before adding).
- **Ask AI to explain**: Optional AI feature (if AI is off, it directs you to AI settings without sending anything). For AI explanations and consent requirements, see file 10.
- **Preview readiness impact** (shown beside form submit buttons throughout Workbench): Runs a local dry-run before you apply an edit, telling you which findings would clear or appear if you applied the typed values. It never changes the engagement until you click the form's Apply/Add/Update button.

### Workbench — Readiness — AI Evidence

- *When shown*: Hidden unless the engagement contains AI-attributed records or AI evidence warnings.
- *What it is for*: Displays recorded AI attributions (marked "Recorded attribution is unprotected.") and any stale or hidden AI evidence warnings that can block freezing a baseline.
- *Repairing stale notes or hidden attribution (works locally)*:
  1. Ordinary edits refresh affected AI evidence notes automatically. If a stale saved note or a hidden attribution still blocks freezing, open **AI evidence**.
  2. Select **Update AI evidence notes** or **Restore AI attribution visibility**.
  3. Compare the before and after preview carefully.
  4. Only if accurate, select **Apply this repair** and confirm "Apply this AI evidence repair to the current engagement draft?".
  5. Confirm the blocker cleared, then save your engagement.

### Workbench — Readiness — Evidence Records

- *What they are for*: Document observations, test results, or external facts that support requirements or transports.
- *Adding evidence* (under **Evidence records**):
  1. Enter **Evidence statement**.
  2. Choose **Evidence assertion label** (**Reported**, **Assumed**, **Inferred**, **Synthetic test**, or **Recorded external observation**).
  3. Optionally fill in **Evidence source reference (optional)**, **Observed at**, **Environment**, and **Limitations**.
  4. Select **Add evidence**.
- *Editing evidence*: Choose the record in **Evidence to edit**, update **Statement**, **Assertion label**, **Source**, **Observed at**, **Environment**, and **Limitations**, and select **Update evidence**.
- *Linking evidence to a requirement*: Choose **Requirement for evidence** and **Supporting evidence**, then select **Link requirement to evidence**.

### Workbench — Readiness — Capability Intentions

- *What they are for*: Record proposed future capability intentions for planning discussion only.
- *Steps*: Choose **Capability** (**Customer collaboration**, **AI design assistance**, **SuiteCentral connected pilot**, or **Schema tools**), enter **Rationale**, and select **Add intention**.
- *Important limit*: Capability intentions are proposals only. Adding an intention *never* turns on a feature, grants access, or activates any capability.

### Workbench — Readiness — Change Requests

- *What they are for*: Track scope or design change requests (including change requests created automatically when you retire a requirement) and record how each one was settled.
- *Adding a change request*: Type **New change request** and select **Add change request**.
- *Dispositioning a change request*: Choose it in **Change request to disposition**, enter how it was resolved in **Change disposition statement**, and select **Record change disposition** (confirms before applying).

### Workbench — Readiness — Import Findings

- *What they are for*: Show findings left over from importing an older Blueprint v1 file so a person explicitly reviews and dispositions them before handoff.
- *Steps*: Choose the import in **Import with findings**, enter how the findings were handled in **Import disposition statement**, and select **Record import disposition** (confirms before applying).

### Workbench — Readiness — Follow Each Requirement End to End (Private)

Under **Follow each requirement end to end (private)**, a four-column traceability table shows every requirement across four explicit links:

1. **Source answer** (from Discovery)
2. **Requirement** (statement, kind, status, sharing, and any open requirement findings)
3. **Deliverable** (from Delivery)
4. **Test / mapping** (linked mapping with its current session pass/fail count, plus any linked evidence)

Blueprint never guesses links from similar titles. Whenever an active requirement is missing a link, the table displays a direct repair button:

- **Link source answer** (jumps to **Link requirement to source response** pre-selected to that requirement)
- **Link deliverable** (jumps to **Link requirement to deliverable** pre-selected to that requirement)
- **Link test mapping** (jumps to **Link requirement to mapping** pre-selected to that requirement)

Below the table, expand **All recorded typed links** to inspect every raw link, or use the six explicit link forms:

- **Link inclusion to deliverable**: Choose **Inclusion to link** and **Deliverable for inclusion**.
- **Remove selected link**: Choose **Typed link to remove** and remove it.
- **Link requirement to decision**: Choose **Requirement for decision** and **Decision for requirement**.
- **Link requirement to deliverable**: Choose **Requirement** and **Satisfying deliverable**.
- **Link requirement to mapping**: Choose **Requirement to test** and **Testing mapping**.
- **Link requirement to source response**: Choose **Derived requirement** and **Source response**.

*Note on pilot link-suggestion features*: Optional word-matching and AI link ranking helpers are pilot features turned off by default and locked behind launch options (and model approval for AI link ranking). In standard RC9 use they are hidden; ask your training lead (Kerry) if you need them for a pilot.

## Workbench — See Blockers and Owners, and Check Again

Two summary shortcuts help you orient quickly without hunting across sections:

### Workbench — Readiness — See blockers and owners

- *Where it is*: Inside the **Next step** card in section 1 (**Engagement**).
- *What it does*: Opens and scrolls directly to **Open decisions and follow-ups**, where every open blocker (readiness findings, open questions, contradictions, unknowns, follow-ups, and undispositioned risks) is listed with its owner role, stage impact, and next action. From there you can select **Meeting agenda** to view blockers grouped by owner.

### Workbench — Readiness — Check again

- *Where it is*: Inside **Where this engagement stands** in section 1 (**Engagement**), which opens automatically after **Open file** and refreshes when you select **Show the current state**.
- *What it shows*: Lists every session-only item or stale artifact that must be re-verified after reopening a saved file, such as:
  - Rerunning mapping and contract checks (with a jump button to **Mapping to check**)
  - Freezing an updated baseline if the draft changed since the latest baseline (with a jump button to **Freeze baseline**)
  - Re-checking delivered package receipts (with a jump button to **Formal issue and delivery check (private)**)
  - Loading a separate tracking dates file if needed (with a jump button to **Open decisions and follow-ups**)
- *When empty*: Displays "Nothing to check again."
