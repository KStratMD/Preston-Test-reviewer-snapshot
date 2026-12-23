# Workbench Engagement Details, Discovery, Meeting Intake, and Open Decisions
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains how to edit engagement details and profiles, record discovery notes, questions, attributed answers, promotions, follow-ups, and contradictions, prepare for customer meetings with Meeting intake, and track open decisions, meeting agendas, follow-up drafts, and tracking dates. Everything described here runs locally with AI off.

## Workbench — Engagement Details

In section 1 (**Engagement**), **Engagement details** defines the core identity, purpose, process context, and profile of the engagement.

### Workbench — Engagement Details — Context Fields and Apply context edits

- *What it is for*: Records the plain-language summary of who the engagement is for, what it must accomplish, how the work happens today, and how it will be delivered.
- *Fields* (each up to 20,000 characters):
  - **Title**: Engagement title.
  - **Customer reference**: Client identifier or fictional reference.
  - **Responsible staff role**: Staff role accountable for this engagement.
  - **Purpose**: Clear statement of what the integration or project must achieve. Leaving **Purpose** blank blocks **Business review ready**.
  - **Delivery process**: How the team will build, test, and hand over the work.
  - **Current process**: How the client handles the process today.
- *Steps*:
  1. Edit any of the six fields. Typing marks the fields as pending (unapplied).
  2. Optionally select **Preview readiness impact** to see which readiness findings would clear or appear before committing.
  3. Select **Apply context edits**.
- *What you see after*: Status reports "Context applied. The engagement is unsaved." and readiness updates immediately.
- *What it changes (and does not)*: Updates the in-memory engagement at the next revision. It does not save a file to disk (go to **Save private work** to keep your changes).

### Workbench — Engagement Details — Engagement profile and Change profile

- *What it is for*: Sets whether this engagement includes technical integration design or is business-only.
- *Choices* in **Engagement profile**:
  - **Business only**: For engagements that do not build or modify an integration (for example, a process or checklist engagement). Technical handoff readiness behaves differently and requires an explicit not-applicable reason when technical design does not apply.
  - **Integration design**: For integration projects with systems, objects, ownership, field mappings, and synthetic tests.
- *Steps*:
  1. Choose a profile in **Engagement profile**.
  2. Optionally select **Preview readiness impact**.
  3. Select **Change profile** and confirm "Change the profile? Readiness checks will change, while existing records remain."
- *What it changes*: Switches the profile and recalculates readiness checks. None of your existing records are deleted.

## Workbench — Discovery

Section 2 (**Discovery**) captures private interview notes, questions, attributed stakeholder answers, promotions to scope or decisions, follow-up actions, and conflicting answers.

### Workbench — Discovery — Interview notes

- *What it is for*: Stores private internal notes from kickoff calls and interviews.
- *Steps*:
  1. Type or edit notes in **Interview notes** (up to 20,000 characters).
  2. Select **Apply discovery notes**.
- *Privacy rule*: **Interview notes** are strictly private. External review packages always leave them out; Internal packages include them.

### Workbench — Discovery — Questions and answers and Add a question

The **Questions and answers** list displays each question card with its answer count, expandable **Question reference and applicability**, recorded answer cards (each with expandable **Attribution**), and quick buttons:

- **Write an answer**: Opens **Record an answer** pre-selected to that question.
- **Draft a statement** (beside each active answer): Copies that answer's text into **Turn an answer into a requirement or decision** so you can refine it before promoting.
- **Compare answers** (shown when a question has two or more active answers): Opens **Contradictions** pre-selected to that question.

To add a question, use either the built-in question bank or a custom question under **Add a question**:

- *From the question bank*:
  1. Select **Load question bank** (status reports "Question bank loaded.").
  2. Choose a question from **Bank question**.
  3. Select **Add selected question**.
  - *Limit*: Duplicate questions (including retired history) are refused with "That question already exists, including retained history."
- *Custom question*:
  1. Enter an identifier in **Question reference** and the wording in **Question text**.
  2. Select **Add question**.

### Workbench — Discovery — Record an answer and Update response text

Staff record answers directly from calls, emails, or meetings. Customers never need a Blueprint login to record discovery answers.

- *Steps to record a new answer* (under **Record an answer**):
  1. Choose the question in **Question for response** (or select **Write an answer** on a question card).
  2. Enter what was said in **Response text**.
  3. Fill in attribution:
     - **Respondent role**: Role of the person who answered (for example, Finance lead).
     - **Respondent reference**: Name, initials, or handle for who answered.
     - **Recorded by role**: Your staff role recording the answer.
     - **Recorded at**: Date the answer was recorded, plus optional **Response time (UTC, optional)** (becomes enabled once a date is entered). To fill in the current date and UTC time automatically, select **Recorded now (UTC)** (confirms before overwriting an existing date/time).
     - **Evidence label**: Choose **Reported**, **Assumed**, **Inferred**, **Synthetic test**, or **Recorded external observation**.
     - **Response source reference (optional)**: Call date, email subject, or ticket reference.
  4. Select **Add response**.
- *What it changes (and does not)*: Adds the attributed answer to the question and to **All recorded answers, including earlier versions**. Typing a respondent role or reference is staff-recorded attribution only; Blueprint does not verify or authenticate who spoke.
- *Editing an answer*: To correct wording on an existing response, choose it in **Response to edit**, type the updated text in **Edited response text**, and select **Update response text**. Never overwrite one stakeholder's answer with a conflicting stakeholder's answer; keep both answers and record a contradiction instead.

### Workbench — Discovery — Turn an answer into a requirement or decision (Promote response)

- *What it is for*: Turns an attributed discovery answer into a formal requirement (in **Scope**) or decision (in **Scope**), automatically creating a link back to the original answer.
- *Steps*:
  1. Select **Draft a statement** next to an active answer (or choose the answer in **Response to promote**).
  2. Choose **Requirement** or **Decision** in **Promote as**.
  3. Edit the wording in **Promoted statement**.
  4. If promoting as a **Decision**, also fill in **Promoted decision rationale** and **Promoted decision responsible role**.
  5. Select **Promote response**.
- *What it changes*: Creates a new *private* requirement or decision linked to the source answer. New requirements start private (`Keep private`) until you explicitly allow external sharing under **Sharing and record changes** (file 08).

### Workbench — Discovery — Question applicability

- *What it is for*: Marks whether a discovery question applies to this engagement.
- *Steps*:
  1. Choose the question in **Question applicability**.
  2. Choose **Undecided**, **Applicable**, or **Not applicable** in **Applicability choice**.
  3. If choosing **Not applicable**, enter why in **Not applicable reason**.
  4. Select **Update applicability**.

### Workbench — Discovery — Follow-ups

- *What it is for*: Tracks open actions or information requests that someone must complete.
- *Adding a follow-up*:
  1. Enter the action in **Follow-up**, who owns it in **Follow-up owner role**, and what settles it in **Follow-up condition**.
  2. Select **Add follow-up**.
- *Completing a follow-up*:
  1. Choose the open item in **Open follow-up to complete**.
  2. Select **Complete follow-up**. (If an inline row edit is open on that follow-up, apply or cancel it first.)
- *Editing a follow-up*: Select **Edit** directly on the follow-up row to edit owner role and condition inline, or use **Follow-up to edit**, **Owner role for selected follow-up**, **Condition for selected follow-up**, and **Update follow-up**.

### Workbench — Discovery — Contradictions

- *What it is for*: Records when two answers to the same question disagree, keeping both original answers intact, and resolves the conflict with an explicit decision.
- *Recording a contradiction*:
  1. Select **Compare answers** on a question card (or pick the question in **Contradiction question**).
  2. Choose two different active answers in **First conflicting response** and **Second conflicting response**. Both answers appear side by side for comparison.
  3. Select **Record contradiction**.
  - *When disabled*: **Record contradiction** stays disabled if fewer than two active answers exist for the question, if both dropdowns are not filled with different answers, or if an open contradiction already exists for that exact pair.
- *Resolving a contradiction*:
  1. Choose the open conflict in **Contradiction to resolve**.
  2. Enter **Resolution statement**, **Resolution rationale**, **Resolution responsible role**, and optionally **Resolution selected value (optional)**.
  3. Select **Resolve contradiction** and confirm "Resolve this contradiction by recording a new decision?".
- *What it changes*: Creates a new decision and marks the contradiction resolved while keeping both original conflicting answers preserved in Discovery history.

## Workbench — Meeting Intake

In section 1 (**Engagement**), expand **Prepare a meeting from an intake file or form** to turn structured meeting preparation details into proposed **Current process** text and discovery questions. Everything stays on your computer and no AI is used.

### Workbench — Meeting Intake — Interactive Form

- *What it is for*: Collects key project facts before or after an initial call and suggests tailored questions for order-to-cash or purchase-to-pay workflows.
- *Controls*:
  - **Meeting pattern**: Choose **Order to cash (orders and payments)** or **Purchase to pay (purchase orders, receipts and vendor bills)**. Switching patterns updates the hints and two labels below: **Orders per month** changes to **Vendor invoices per month**, and **Daily close time** changes to **AP payment cutoff time**.
  - **Try fictional details**: Fills the form with fictional Northwind (order-to-cash) or Alder Supply (purchase-to-pay) details so you can test the workflow. Confirms before overwriting non-empty inputs.
  - **1. Which systems are involved?**: **Source system**, **Target system** (up to 500 characters each), and **ERP for the questions** (**Unknown · use general questions**, **NetSuite**, **Business Central**, or **Other ERP**).
  - **2. What would make this work?**: **Goals**, **Outside scope**, and **Samples to request** (one item per line, up to 50 entries per box, up to 500 characters each, no duplicate entries).
  - **3. Volumes and cutoff**: **Legal entities** (whole number 0 to 1,000,000,000), **Orders per month** (or **Vendor invoices per month**), **Currency codes** (three-letter codes separated by commas or spaces, such as USD, CAD), **Daily close time** (or **AP payment cutoff time**), and **Time zone** (valid time zone name such as America/Denver or UTC; close time and time zone must either both be filled or both be blank).
- *Steps*:
  1. Fill in the known details (leave unknown details blank; enter at least one detail).
  2. Select **Review meeting intake** to validate and generate proposals (nothing is added to the engagement yet).
  3. Select **Clear form** to wipe the form (prompts before discarding unsaved form entries).
- *Important*: This form is separate from the engagement draft. Until you download the private intake or clear the form, **Intake unsaved** appears in the workbar.

### Workbench — Meeting Intake — Already have an intake file?

- *What it is for*: Checks a previously saved JSON intake file or a two-column CSV intake file (maximum 64 KiB) against the open engagement.
- *Templates*:
  - **Download blank intake form**: Downloads a blank JSON template pre-filled with the open engagement's **Customer reference** and chosen **Meeting pattern**.
  - **Blank CSV template**: Downloads a two-column CSV template (`field,value`). Keep `customerRef` matching the open engagement, put each goal, exclusion, and missing sample on its own row, and use `netsuite`, `business_central`, or `other` for the ERP code.
- *Steps*:
  1. Select **Intake file · JSON or CSV** and choose your file.
  2. Select **Check intake file**.
- *Recovery*: If the customer reference in the file differs from the open engagement, Workbench refuses with "The customer reference in the file differs from this engagement. Open the matching engagement, or correct the file." If the file exceeds 64 KiB or appears to contain a password or key, it is refused without changing the engagement.

### Workbench — Meeting Intake — Review meeting intake, Add chosen items, and Downloads

After selecting **Review meeting intake** or **Check intake file**, the **Review meeting intake** area opens. Nothing is added to the engagement automatically.

- **Download private intake**: Downloads `meeting-intake.private.json` containing your original intake inputs (clears **Intake unsaved** for form entries).
- **Download preparation list (internal)**: Downloads a plain-text internal meeting prep checklist (`meeting-preparation.internal.txt`). It includes files to request, blank intake items, uncaptured intake facts, and *only questions that have already been added to the engagement* (so add chosen questions first if you want them on the list).
- **Proposed engagement text**: Offers proposed wording for **Current process**. If **Current process** already contains text, Workbench flags **Replaces existing text** and shows current and proposed wording side by side. Tick its box and edit the wording if desired.
- **Proposed questions**: Lists suggested questions not yet in the engagement. Use **Select all questions** or **Clear question selection**, tick individual questions, and edit any question text directly before adding.
- **Add chosen items**: Adds only the ticked items (with your edited wording) to the engagement. You must apply or discard any pending edits in the rest of the Workbench first. After adding, the review list refreshes automatically so already-added questions move under *Already in this engagement*.
- **Draft an answer** (under *Stated on the form, not yet recorded as a response*): Once a matching question has been added to the engagement, a **Draft an answer** button appears beside facts stated on the intake form. Selecting it pre-fills the wording in **Record an answer** so a person can confirm who said it, when, and the evidence label before selecting **Add response**.

## Workbench — Open Decisions and Follow-Ups

In section 1 (**Engagement**), expand **Open decisions and follow-ups** to see every open item that still needs a human decision or action, worked out live from the engagement records.

### Workbench — Open Decisions — List open decisions

- *What it is for*: Computes the current queue of open questions, contradictions, unknowns, follow-ups, undispositioned risks, and blocking readiness findings directly from your engagement records.
- *Steps*:
  1. Expand **Open decisions and follow-ups** (opening the panel refreshes the list automatically if not yet loaded) or select **List open decisions**.
  2. Review each item's stage impact, owner, next action, and linked evidence.
  3. To change an item's wording, owner, or status, select **Open the record** (or **Record an answer** on a question item) and update the underlying record.
  4. Optionally enter **Due date** and **Last contact** dates on eligible items. Items that exist only in this session (such as session-only mapping check findings) cannot hold dates and show a note explaining why.

### Workbench — Open Decisions — Meeting agenda and Copy plain-text summary

- *What it is for*: Displays a clean internal meeting view (**Decisions for the meeting**) grouped by owner and sorted by due date, ready to review in a team meeting or copy into an internal email or message.
- *When enabled*: **Meeting agenda** is enabled once open decisions are listed and no pending edits exist.
- *Steps*:
  1. Select **List open decisions**.
  2. Select **Meeting agenda** (the button label changes to **Close meeting agenda** while open).
  3. Review the grouped list under **Decisions for the meeting** (marked "Internal only · Keep this view private"). Select **Review details** on any row to jump to its full card below, then select **Back to agenda** to return.
  4. Select **Copy plain-text summary** to copy a clean plain-text summary (free of internal record IDs and Markdown symbols) to your clipboard. Keep it internal; do not send it directly to a client.
- *What you see after*: Status reports "Plain-text meeting summary copied to clipboard. Keep it internal."

### Workbench — Open Decisions — Prepare drafts

- *What it is for*: Builds an internal open-decisions text file and separate follow-up draft messages grouped by recipient so you can copy or download them into your own email tool. Workbench sends nothing.
- *Steps*:
  1. On each open item you want to follow up on, expand **Add to a follow-up draft**.
  2. Enter **Recipient** (for multiple recipients getting the same wording in separate drafts, separate names with a semicolon).
  3. Either type your own message in **Wording for the recipient** or pick a shared record in **Or use the text of a shared record** (picking a shared record locks the custom text box so it uses the shared wording directly).
  4. Read the text carefully and tick **I have reviewed this wording**. (Changing the recipient, wording, or shared record unticks the box automatically so you review again.)
  5. Select **Prepare drafts**.
  6. Review the generated internal list and each recipient draft, then copy or download them.
- *Privacy check and limits*: Workbench screens follow-up wording for copied private text (such as private answers, notes, sources, rates, or record IDs) and refuses with "The wording repeats private text, such as an answer, a note, a source, a rate or a record ID. Write the question in your own words." This check catches copied phrases only, not private facts reworded in other words, so read every draft carefully before sending outside Blueprint. Draft recipients and wording stay on this page only and are lost when you close the tab.

### Workbench — Open Decisions — Tracking Dates, Download dates file, Load dates file, and Remove these dates

- *How tracking dates are saved*:
  - Open decision dates can be saved inside your main private engagement file using **Include tracking dates** in **Save private work** (file 09), or downloaded separately with **Download dates file** (`agenda.private.json`, up to 512 KiB and 5,000 dates).
  - Closed decision dates (dates on items that have since been resolved or closed) cannot be saved in the main private working file, but **Download dates file** keeps both open and closed dates.
  - Session-only dates cannot be saved in either file.
- *Loading a dates file*: Select **Load dates file** and pick a previously downloaded `agenda.private.json` file for the same engagement. If the engagement changed since the dates file was saved, Workbench warns you to check each date.
- *Cleaning up ineligible dates*: If closed or session-only dates exist when you list open decisions, a warning banner lists them and offers **Remove these dates**. Selecting **Remove these dates** removes session-only dates and asks for confirmation before removing closed dates (because you may still want to keep closed dates in the separate dates file).
