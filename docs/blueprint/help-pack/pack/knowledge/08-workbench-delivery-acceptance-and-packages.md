# Workbench Delivery, Acceptance, Packages, and Imports
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains the differences between a private working file, a review package, a review, recorded acceptance, and delivery, and documents every control in Delivery and acceptance, Sharing and record changes, Create a review package, Formal issue and delivery check, Prepare delivery materials, and Compare an import.

## Workbench — Core Distinctions: Private File vs Review Package vs Review vs Acceptance vs Delivery

Before sharing or recording anything, keep five separate concepts strictly distinct:

1. *Private working file* (`.squire-engagement.private.json` or `blueprint-...private.json`): The editable plaintext master document for your team. It holds private interview notes, all stakeholder answers, commercial inputs, internal findings, and full history. *Never send a private working file to a client.*
2. *Review package* (a `.zip` containing five read-only files generated from one frozen baseline): Either **Internal** (for Squire only; includes private notes and technical details) or **External review** (for the client; includes only shareable records with neutral `x-` references and leaves out interview notes, responses, commercial inputs, and internal technical details). The customer does not need Blueprint installed; they unzip the External review ZIP and read `index.html` offline in any browser.
3. *Review* (including **Business review ready** and **What the recipient sees**): Preparing and inspecting a draft or package. Being **Business review ready** means the draft meets completeness checks for human review; it never means the client agreed.
4. *Recorded acceptance* (under **Record acceptance**): A staff-entered record noting what response was received (accepted, accepted with conditions, or rejected) for one specific baseline and audience, along with who answered and the source email or ticket. Typing a name or recording acceptance *never* authenticates the speaker, *never* substitutes for a signed contract or SOW, and *never* grants permission to connect to or change a live system.
5. *Delivery* (preparing delivery materials and handing off work): Generating a client brief, private estimate worksheet, internal delivery pack, or baseline change report, and verifying receipts. Blueprint never sends emails, never creates tickets in external tools, never connects to customer systems, and never deploys code.

## Workbench — Delivery and Acceptance

Section 7 (**Delivery and acceptance**) manages deliverables, milestones, acceptance criteria, commercial inputs, support and handoff roles, freezing baselines, recording and following up on acceptance, and sharing/retiring records.

### Workbench — Delivery — Deliverables, Milestones, and Acceptance Criteria

- *Deliverables* (under **Deliverables**):
  - Add: Enter **Deliverable title** and **Deliverable responsible role**, then select **Add deliverable**. New deliverables start private until marked shareable.
  - Edit: Select **Edit** inline on an active deliverable row to update title and responsible role together, or use **Deliverable to edit** + **Edited deliverable title** + **Update deliverable title**, and **Deliverable responsibility to edit** + **Responsible role** + **Update deliverable responsibility**.
- *Milestones* (under **Milestones**):
  - Add: Enter **Milestone title** and optional **Milestone target (optional)**, then select **Add milestone**.
  - Edit: Use **Milestone to edit** + **Edited milestone title** + **Update milestone title**, and **Milestone target to edit** + **Target** + **Update milestone target**.
- *Acceptance criteria* (under **Acceptance criteria**):
  - Add: Enter **Acceptance criterion statement**, optionally pick **Criterion deliverable (optional)**, set **Tolerance required** (**No** or **Yes**), optionally enter **Tolerance value (optional)**, and select **Add acceptance criterion**.
  - Edit: Update wording via **Acceptance criterion to edit**, **Edited acceptance criterion statement**, and **Update acceptance criterion statement**; update linked deliverable via **Criterion deliverable to edit**, **Deliverable ID**, and **Update criterion deliverable**; update tolerance via **Criterion tolerance to edit**, **Updated tolerance required**, **Updated tolerance value**, and **Update criterion tolerance**.

### Workbench — Delivery — Delivery Details, Commercial Inputs, and Support Role

- **Apply delivery details**: Records **Estimate basis** and **Handoff role**.
- **Apply commercial basis**: Records **Commercial basis**.
- **Apply support role**: Records **Support role**.
- **Commercial inputs**: Choose **Unknown**, **Provided**, or **Deferred** under **Commercial inputs disposition** and select **Update commercial disposition**. Leaving commercial inputs **Unknown** blocks **Business review ready**; choose **Deferred** if pricing is not settled yet so reviewers see it explicitly without inventing numbers.

### Workbench — Delivery — Freeze baseline

- *What it is for*: Captures an immutable snapshot (a baseline) of the engagement's reviewable content with a cryptographic fingerprint so packages and responses refer to an exact version.
- *What it needs first*: Apply or cancel all pending form edits and any open inline row edit first. You *can* freeze a baseline even when readiness findings are still open, but any blocking AI evidence issues (under **Readiness**) must be repaired first.
- *Steps*: Under **Freeze a version**, select **Freeze baseline**.
- *What you see after*: Status reports "Baseline frozen. The engagement is unsaved."
- *What it changes (and does not)*: Adds a new baseline to engagement history and leaves earlier baselines intact. Later edits never alter an already-frozen baseline, though covered edits make that baseline older than the live draft. Freezing does *not* save the engagement file to disk; go to **Save private work** afterward.

### Workbench — Delivery — Record acceptance

- *What it is for*: Records a review response received outside Blueprint (for example, an email or ticket from the client or an internal reviewer) against a specific frozen baseline and audience.
- *What it is not*: It does not verify who sent the email, does not execute a contract, and does not grant runtime or deployment authority.
- *Keep the original*: Keep the customer's original response (the email, ticket or signed document) in Squire's approved records system and enter its reference in **Source reference**. If proof of identity or a signature is needed, use Squire's normal identity-check and contracting process.
- *What it needs first*: A frozen baseline, no open inline row edits, and no pending unapplied edits in other sections.
- *Fields*:
  - **Baseline**: Choose the frozen baseline that was reviewed.
  - **Superseded acceptance (optional reconfirmation)**: Leave as **New acceptance** for a first reply, or select an earlier conditional reply on the same unchanged baseline when recording a new unconditional reconfirmation.
  - **Audience**: Starts blank (**Choose intended recipient...**). Choose **Internal** or **External review**. (Changing **Baseline** or **Audience** clears the response fields and chosen files automatically so a reply never attaches to the wrong target.)
  - **Actor role**, **Actor reference**, **Source reference** (all required): Who responded, their identifier/name, and where the response lives (such as email date or ticket number).
  - **Disposition**: Choose **Accepted**, **Accepted with conditions**, or **Rejected**.
  - **Conditions, one per line; blank lines ignored**: Required when choosing **Accepted with conditions**; must stay blank for **Accepted** or **Rejected**.
  - **Verify reviewed package (.zip or package-manifest.json, optional)**: Optionally attach the reviewed ZIP or its `package-manifest.json` (maximum 5 MiB). Blueprint checks that the package matches the selected baseline and audience and refuses any mismatch with no override.
  - **Tie the response to a formal issue (optional, private)**: Available in Workbench to link a formal **External review** response to the exact sent ZIP. Attach the exact sent ZIP above (not just the manifest), attach the private **Issue receipt** (maximum 64 KiB), and enter **Date of the response**.
- *Steps*:
  1. Fill in the fields and attach any optional verification ZIP and formal issue receipt.
  2. Select **Record acceptance**.
  3. Review the confirmation summary (disposition, audience, baseline, actor, source, conditions, and issue receipt) and confirm.
- *What you see after*: Status reports "Acceptance recorded. The engagement is unsaved." (or "Acceptance recorded and its response receipt downloaded. Keep the receipt with the private master. The engagement is unsaved." when tied to a formal issue). Save your private engagement file afterward so the recorded reply is kept.
- *Recovery*: If Blueprint reports a package audience mismatch or integrity mismatch, check that you picked the right ZIP and baseline, or regenerate and review the correct package. If acceptance was recorded but the response receipt did not download, rebuild it under **Rebuild a response receipt**.

### Workbench — Delivery — Acceptance Follow-Up and Revoke acceptance

- *Settling conditions* (when a response was **Accepted with conditions**):
  1. Under **Acceptance follow-up**, choose a condition in **Acceptance condition**.
  2. Describe how the condition was satisfied in **Condition disposition**.
  3. Select **Record condition disposition**.
  4. Once all conditions are dispositioned and the client reconfirms on the unchanged baseline, record a new unconditional **Accepted** entry under **Record acceptance** with the earlier conditional reply selected in **Superseded acceptance (optional reconfirmation)**. If scope changed, freeze a new baseline and send a new review package instead.
- *Withdrawing an acceptance*:
  1. Choose the active acceptance in **Acceptance to revoke**.
  2. Enter why in **Revocation reason**.
  3. Select **Revoke acceptance**.
  - *What it changes*: Removes current acceptance status immediately (and updates **Scope acceptance recorded** readiness) while keeping the revoked entry and reason in acceptance history.

## Workbench — Sharing and Record Changes

At the bottom of section 7 (**Delivery**), **Sharing and record changes** controls record retirement and External package visibility.

### Workbench — Sharing — Retire selected record

- *What it is for*: Retires an active option, constraint, dependency, risk, outcome, inclusion, exclusion, or acceptance criterion while preserving its history and references. (Retire requirements in **Scope** via **Retire requirement**, and ownership records in **Technical design** via **Retire ownership record**.)
- *Steps*: Choose the record in **Scope or criterion to retire**, enter **Retirement reason**, select **Retire selected record**, and confirm "Retire the selected record? Its references and history will remain."

### Workbench — Sharing — Record sharing setting

- *What it is for*: Controls whether a shareable record appears in **External review** packages. New requirements, deliverables, outcomes, inclusions, exclusions, acceptance criteria, and milestones all start private (**Keep private**). Decisions start private and cannot be changed through this dropdown.
- *Steps*:
  1. Choose the record in **Record sharing setting**.
  2. Choose **Keep private** or **Allow external sharing** in **Sharing choice**.
  3. Select **Apply sharing choice** (allowing external sharing asks you to confirm "Allow this record to appear in external packages?").
- *Reminder*: After changing sharing settings, freeze a new baseline before generating a new External review package.

## Workbench — Create a Review Package

Section 9 (**Packages**) generates the five-file review package from any frozen baseline.

*Before sending anything outside Squire*: the RC9 pilot is for made-up data only, so rehearse with fictional information, and a package leaves Squire only after approval from Preston or the person he delegates it to. Generating a package, passing its checks, viewing the recipient preview or downloading the ZIP does not authorize delivery. Keep the private engagement file and all issue and response receipts inside Squire.

### Workbench — Packages — Baseline, Audience, Review changes, and Earlier Versions

- **Baseline for package**: Defaults to the newest frozen baseline (unless an open estimate worksheet is holding an earlier baseline).
- **Package audience**: Starts blank (**Select an audience**) in every new session, and can stay selected when you switch baselines, so check it every time:
  - **Internal**: Changes the card heading to **Internal · For Squire only**. Includes private notes, answers, commercial inputs, and technical details. Never send to a client.
  - **External review**: Changes the card heading to **External review · Check before sharing**. Includes only shareable records and neutral references.
- **Review changes**, **Freeze updated version**, and **Use this earlier version**:
  - If your draft changed after the selected baseline (or a newer baseline exists), a warning banner appears and **Generate package** stays disabled until you decide.
  - Expand **Review changes** to see which sections changed in your draft.
  - Choose **Freeze updated version** (jumps to **Freeze baseline**) to include your latest edits in a fresh baseline, OR choose **Use this earlier version** (enabled once an audience is selected) to generate a package explicitly from the older frozen snapshot (later changes remain excluded).
- *External sensitivity refreeze notice*: If a sensitive external-review finding was kept private after freezing, Workbench blocks External ZIP generation for that baseline and tells you to freeze a new baseline, select it, and re-select the audience before generating a new External ZIP.

### Workbench — Packages — Generate package, Inspecting Files, and Downloads

- *Steps*:
  1. Choose **Baseline for package** and **Package audience**.
  2. Select **Generate package**.
  3. Verify the audience banner (for example, "Generated for: External review · Check before sharing (Baseline 1)") and the pre-export check card, which inspects the actual generated files and reports the audience, baseline version, internal note count, and private quote count. *If an External package ever reports unexpected internal notes or private quotes, do not share it.*
  4. Read all five files (`index.html`, `discovery.md`, `scope-proposal.md`, `technical-handoff.md`, `package-manifest.json`) using **Artifact**, **← Previous**, and **Next →**. Expand **Show the raw file** to inspect raw Markdown/HTML/JSON.
  5. Use the action buttons below the reader:
     - **What the recipient sees** (shown for **External review** only): Opens a full-screen read-only sponsor rehearsal dialog (**What the recipient sees**) built strictly from the verified External files. Review **What you are being asked to review** and step through all five review stops (Purpose & outcomes, Included scope, Exclusions & omissions, Decisions, Acceptance & version) to inspect the exact passages a client will read. Select **Exit recipient view** (or press Esc) to return. Rehearsing never approves work.
     - **Copy plain-text summary**: Copies a clean plain-text summary (no internal IDs or Markdown symbols) to your clipboard.
     - **Download displayed artifact** (shows `· Internal` or `· External review` once an audience is chosen): Downloads only the currently displayed file.
     - **Download package (.zip)** (shows `· Internal` or `· External review`): Downloads the complete five-file ZIP archive. Keep the exact ZIP you send if you plan to tie a formal customer response to it.
- *Safety limits*: Package generation requires the engagement to fit the 1 MiB package input limit and the response to fit 5 MiB. Workbench verifies every SHA-256 checksum in `package-manifest.json` against the four content files before showing or downloading the package.

## Workbench — Formal Issue and Delivery Check (Private)

Expand **Formal issue and delivery check (private)** under **Create a review package** when you send an External review ZIP (only after approval from Preston or his delegate) and expect a formal tracked client response. For informal discussion packages, simply download the ZIP above. *Receipts are strictly private records*: keep them with your private master engagement file and never send them to the client. Names typed into receipts are operator-entered text and do not cryptographically authenticate who prepared, reviewed, or answered.

### Workbench — Formal Issue — 1. Prepare for issue

- *What it needs first*: **Business review ready** must be met, blocking AI evidence issues must be cleared, and you must select the latest baseline matching your unchanged draft.
- *Steps*:
  1. Generate and inspect the **External review** package above.
  2. Under **1. Prepare for issue**, either tick **Use the generated external ZIP** (uses the exact bytes of the verified External ZIP you just generated; you still need to download and store that ZIP) or choose the downloaded ZIP in **External review ZIP to send**.
  3. Enter **Prepared by** and **Reviewed by (someone else)** (the reviewer must be a different name from the preparer).
  4. Enter **Review date** (must not be before the package was made or later than tomorrow) and **Delivery reference (the message or ticket that will carry the ZIP)**.
  5. Confirm **The reviewer read the package preview**.
  6. Select **Download issue receipt**.
- *What to send*: Send *only* the External review ZIP to the client through your normal email or ticket system, only after approval from Preston or his delegate (preparing, previewing or downloading a package does not authorize sending it). Store the private issue receipt beside your private engagement file. Keep the exact ZIP you sent; regenerating a package creates a different fingerprint even if scope is unchanged.

### Workbench — Formal Issue — 2. Check a delivered ZIP

- *What it is for*: Verifies that a delivered ZIP (or its `package-manifest.json`), issue receipt, optional response receipt, and delivery reference all match the current baseline and one another.
- *Steps*:
  1. Choose **Delivered ZIP (or its package-manifest.json)** (maximum 5 MiB).
  2. Choose **Issue receipt** (maximum 64 KiB).
  3. If a response was recorded, choose **Response receipt (if there is a response)** (maximum 64 KiB).
  4. Type **Delivery reference, copied from the sent message or ticket** directly from the sent message or ticket (not copied from the receipt).
  5. Select **Check delivery**.
- *What results mean*: Reports whether the ZIP matches the issue receipt, whether it has a current External response, whether it is out of date, or whether only the manifest was checked. Note that checking a manifest alone cannot check the other four files and cannot establish a current formal response.

### Workbench — Formal Issue — Rebuild a response receipt

- *What it is for*: Rebuilds a lost private response receipt for an External response that is already saved in the engagement history. It records *no new response*.
- *Steps*:
  1. Expand **Rebuild a response receipt**.
  2. Choose **Saved External response**, attach **The ZIP it answered** and **Issue receipt for that ZIP**, enter **Date of the response**, and tick **A reviewer compared the reply, its date and this exact ZIP**.
  3. Select **Download response receipt**.
- *Limit*: If two packages were generated before the response, Workbench cannot tell which one was answered, so a human reviewer must confirm the reply against that exact ZIP.

## Workbench — Prepare Delivery Materials

Expand **Prepare delivery materials** under **Create a review package** to generate client-facing or Squire-only handoff materials from the baseline chosen in **Baseline for package**. This panel also reads whatever ZIP, receipts, and delivery reference are currently loaded under **2. Check a delivered ZIP**. Nothing is sent and no external tasks are created.

### Workbench — Delivery Materials — For the client (Preview client brief)

- *What it is for*: Creates a one-page printable summary HTML file accompanying the **External review** package (it never replaces the five-file package). Squire has not approved this layout yet, so the page explicitly states that; get approval from Preston or his delegate before sending one to a client.
- *Steps*:
  1. Choose **Baseline for package** above. To show an issued status rather than a discussion draft, also load the sent ZIP and issue receipt under **2. Check a delivered ZIP**.
  2. Select **Preview client brief**.
  3. Inspect the preview, check its status ("Summary of the issued package" vs "Discussion draft") and SHA-256 fingerprint, and select **Download client brief (.html)** if needed.

### Workbench — Delivery Materials — For Squire only (Estimate worksheet, Delivery pack, Compare baselines)

All three Squire-only outputs are strictly internal. Never send them to a client.

- **Open estimate worksheet** (effort in minutes only; no rates or prices):
  1. Optionally choose a prior `.private.json` worksheet in **Continue from a saved worksheet** (maximum 2 MiB) to carry numbers forward.
  2. Select **Open estimate worksheet**.
  3. Enter **Reviewer reference**, then for each row enter **Quantity**, **Low, minutes each**, **High, minutes each**, and **Reason**, and tick **I reviewed this row** (editing any number clears its review tick automatically so changed rows are reviewed again).
  4. Select **Add up** to compute totals.
  5. Select **Download private worksheet (.json)** (and optionally "Download private worksheet to print (.html)") *before* switching baselines or closing the session, because estimate worksheets are never stored inside the engagement file.
- **Preview delivery pack**:
  1. Select **Preview delivery pack** (load the sent ZIP, both receipts, and delivery reference under **2. Check a delivered ZIP** first if preparing a formal handoff pack).
  2. Inspect the walkthrough and select **Download private delivery pack (.zip)** containing work items, settings, and acceptance tests as CSV files plus the walkthrough.
  3. *Draft vs formal*: The delivery pack stays an *Internal draft* until you load the sent ZIP, both receipts, and matching delivery reference, hold a current unconditional External review acceptance for that exact package and latest baseline, and meet **Business review ready**, **Scope acceptance recorded**, and **Technical handoff ready**.
- **Compare baselines**:
  1. Choose the newer baseline in **Baseline for package** above.
  2. Choose an older baseline in **Earlier baseline**.
  3. Select **Compare baselines**.
  4. Review the private **Actionable change review** (Changes visible to the client, Tests to repeat, Removed tests, Estimates to revisit, Unresolved uncertainty, and Private record changes; click any row for a Before/After comparison; **Open record in Workbench** appears only for supported records that are still active in the draft).
  5. Download **Download private change report (.html)** and, when available (unless spreadsheet-unsafe cells block CSV export), "Download revised work list (.csv)".

## Workbench — Compare an Import

In section 8 (**Save**), **Compare an import** lets you inspect another private engagement file (for example, a copy edited by a colleague) or an older Blueprint v1 file against your open draft *without overwriting your work*.

*Clarification on customer replies vs imports*: A *customer reply* is an email, message, or ticket answering your External review ZIP; it never comes back as an engagement JSON file, and you record it under **Record acceptance** in **Delivery**. **Compare an import** is for comparing and bringing in another engagement JSON file or older Blueprint v1 file (for example, a colleague's handoff copy).

- *Steps*:
  1. Choose the file (maximum 5 MiB) in **Engagement or older Blueprint v1 file**.
  2. Select **Analyze file**. (If a staged import analysis already exists, Workbench asks whether to replace it.)
  3. Read the plain-language comparison summary above the analysis JSON:
     - *Identical*: Same as your open draft.
     - *Different engagement*: Belongs to another engagement; nothing was changed.
     - *Newer / Older*: Compares revision numbers and lists which sections differ, reminding you that a higher revision number alone does not prove it includes the other copy's edits.
     - *Conflict*: Both copies share the same revision number with different content; ask who edited each copy before deciding.
  4. Choose one of three actions:
     - **Cancel analysis**: Discards the staged analysis and keeps your current draft untouched.
     - **Replace current draft**: Replaces your open draft with the analyzed file (apply or cancel any open inline row edit first; clear existing mapping/contract evidence and resolve any pending save first; if you have unsaved changes or pending text, confirm *Discard current unsaved changes and pending text to replace this draft?*). Save the new revision afterward.
     - **Open as another session**: Opens the analyzed file as a second session in this tab while your current draft stays on screen (*Another session opened. Use Switch to view it.*). Use **Switch to the other open session** (file 04) to view the other copy, and switch back to compare; only one is shown at a time. Disabled if a second session is already parked.
- *Stale local analysis*: If your open draft changed after running **Analyze file**, the comparison warns that it no longer holds; select **Cancel analysis** (or **Discard stale local analysis** if the local receipt no longer matches the server) and analyze the file again before choosing.
