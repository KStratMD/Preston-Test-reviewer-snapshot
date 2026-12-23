# Common Tasks Quick-Reference Guide
Version: Blueprint RC9 · Help pack v1.0
App: Both
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file answers everyday "How do I ...?" questions in a consultant's words, with short step-by-step instructions, exact RC9 labels, how to verify each action worked, common snags, and links to the full operational reference sections.

## Which App Should I Use?

| What you want to do | Use this app | Where to start |
|---|---|---|
| Learn Blueprint step by step with fictional data, hints, and graded checks | **Guided Practice** | Select "Learn with fictional data" on the "Start Blueprint" chooser page |
| Experiment with fictional records without grading | **Guided Practice** | Select **Open ungraded playground** inside Guided Practice |
| Practice on a realistic order-to-cash or purchase-to-pay example in the full tool | **Workbench** | Select "Work on an engagement", then **Open synthetic example (Northwind)** or **Open purchase-to-pay example (Alder Supply)** |
| Author, review, freeze, package, or hand off an engagement (made-up data only in the RC9 pilot kit) | **Workbench** | Select "Work on an engagement", then **Or create a blank engagement** or **Open file** |
| Read offline tutorials and walkthroughs | Learning Hub (separate tutorials pack) | Open the separate tutorials ZIP from your training lead (Kerry) |

Remember: Guided Practice and Workbench never share open sessions, files, AI settings, keys, or permissions. Northwind and Alder Supply are fictional Workbench examples, and Acme is the fictional Learning Hub case; never treat example choices as project rules.

## Can I use real client data in Blueprint?

*App*: Both

- No. The RC9 pilot kit is for made-up data only; its chooser page says *Use made-up data only.* Ask Kerry before any real use.
- Saved files are plain, unencrypted files. Keep them in a private, Squire-approved local folder, outside the Blueprint application and kit folders and out of shared or cloud-synced folders.
- AI is off unless you turn it on, and it sends only what you approve, after consent, to the recipient shown.

*See*: File 01 (`Overview — Data rules for RC9`) and file 10 (`AI — Data safety rules`).

## How do I open the Northwind example / try a sample engagement / practice in Workbench?

*App*: Workbench
*Before you start*: Open "Start Blueprint" and select "Work on an engagement". If another unsaved engagement is already open in this tab, save it first or prepare to discard it.

1. On the start page (or after selecting **Open another engagement**), find the Northwind fictional order-to-cash card.
2. Select **Open synthetic example (Northwind)**.
3. If prompted to discard an unsaved open engagement, confirm only if you already saved it.

*How to tell it worked*: Status reports "Northwind synthetic example opened.", the **Engagement** view opens, and the header shows `Built-in example` and `unsaved`.
*Common snag*: An open inline row edit blocks replacing the session; apply or cancel that row edit first.
*See*: File 04 (`Workbench — Start — Open synthetic example (Northwind)`).

## How do I open the purchase-to-pay example / try Alder Supply?

*App*: Workbench
*Before you start*: Open Workbench and save any unsaved open engagement first.

1. On the start page under **Continue your work**, find the Alder Supply fictional purchase-to-pay card.
2. Select **Open purchase-to-pay example (Alder Supply)**.
3. Confirm discarding the prior unsaved session if prompted.

*How to tell it worked*: Status reports "Alder Supply purchase-to-pay synthetic example opened."
*Common snag*: Remember Alder Supply is fictional; never present its choices as rules for a real client.
*See*: File 04 (`Workbench — Start — Open purchase-to-pay example (Alder Supply)`).

## How do I start a blank engagement / create a new project / begin a new client plan?

*App*: Workbench
*Before you start*: Open Workbench. Have your title, customer reference, responsible staff role, and profile choice ready.

1. Under **Continue your work**, expand **Or create a blank engagement**.
2. Fill in **Title**, **Customer reference**, and **Responsible staff role**.
3. Choose **Business only** or **Integration design** in **Profile**.
4. Select **Start**.

*How to tell it worked*: Status reports "Engagement started." and the **Engagement** view opens at Revision 1 (`unsaved`).
*Common snag*: If all eight session slots are full, release an unused session in another tab or click **Retry unused-session cleanup** if shown.
*See*: File 04 (`Workbench — Start — Or create a blank engagement`).

## How do I save my work / save progress / keep my changes?

*App*: Workbench
*Before you start*: Apply or discard every typed edit (check "Apply these fields before saving") and close any open inline row edit.

1. Go to section 8 (**Save**) or select **Go to save options**.
2. If you entered open decision dates, confirm **Include tracking dates** is checked (select **Refresh open decisions** if prompted).
3. In Chrome or Edge, select **Save to a folder** and pick a private, approved folder. In Safari (or any browser), select **Prepare download** and move the downloaded file into a private, approved folder.
4. Optionally expand **Check my saved copy (optional, local only)**, select your stored file in **Saved file to check**, and click **Check my saved copy** to confirm a byte-for-byte match.
5. Select **I stored this revision** (after **Save to a folder**) or **I stored the downloaded revision** (after **Prepare download**).

*How to tell it worked*: Status reports "Storage confirmed for this revision." and the header displays `All changes stored`.
*Common snag*: If storage confirmation fails on a large engagement with no pending edits, run **Check server session**, open **Review a large session state**, click **Prepare complete review**, read every page with **Next page**, click **Use reviewed server state**, and confirm storage again.
*See*: File 09 (`Workbench — Save — Route 1: Save to a folder (Chrome and Edge)` and `Workbench — Save — Route 2: Prepare download (Safari and All Browsers)`).

## How do I reopen my engagement tomorrow / resume saved work / open a private file?

*App*: Workbench
*Before you start*: Start Blueprint from "Start Blueprint" and select "Work on an engagement". Know where you stored your `.squire-engagement.private.json` (or `blueprint-...private.json`) file.

1. Under **Continue your work**, choose your saved JSON file in **Open saved engagement or older Blueprint v1 file**.
2. Select **Open file**.
3. Read **Where this engagement stands** (it opens automatically) and check **Check again**.
4. Rerun mapping checks under **Tests** and re-import any session catalog under **Design aids** if needed.

*How to tell it worked*: Status reports your filename opened (plus whether tracking dates were restored) and **Where this engagement stands** displays your revision and latest baseline.
*Common snag*: Mapping check results, catalogs, AI consent, and estimate worksheets never carry over in a saved engagement file; reload or rerun them after reopening.
*See*: File 04 (`Workbench — Start — Open file`) and File 09 (`Workbench — Reopening Your Work Tomorrow`).

## How do I undo my last edit / revert a mistake / step back one change?

*App*: Workbench
*Before you start*: Make sure you have no pending unapplied edits and no open inline row edit.

1. In the engagement workbar, select **Undo last edit** (or press Alt + Z).
2. Wait for the status line to confirm the new revision.
3. Save your engagement again in **Save private work** if you want to keep the undone state.

*How to tell it worked*: Status reports what was undone and displays the new incremented revision number.
*Common snag*: Undo sends a new forward edit at the next revision; it never rewrites history, frozen baselines, or files already saved on disk, and it is hidden if no supported recent edit exists.
*See*: File 04 (`Workbench — Header — Undo last edit`).

## How do I find a task / jump to a section quickly / use keyboard shortcuts?

*App*: Workbench
*Before you start*: Have an engagement open in Workbench.

1. Select **Find a task Alt J** (or press Alt + J).
2. Type a keyword such as `purpose`, `freeze`, `mapping`, or `receipt`.
3. Press Enter to jump to the first match (or use Up/Down arrows and Enter).
4. To view all keyboard shortcuts (including Alt + 1 through Alt + 9), select **Shortcuts ?** or press `?` outside a text box.

*How to tell it worked*: Focus jumps directly to the selected section or field without altering any data.
*Common snag*: **Find a task** searches only Workbench's built-in task list, not your typed engagement text.
*See*: File 04 (`Workbench — Header — Find a task Alt J` and `Workbench — Header — Shortcuts ?`).

## How do I edit engagement details or change profile / fill in Purpose?

*App*: Workbench
*Before you start*: Open your engagement and go to section 1 (**Engagement**).

1. Under **Engagement details**, edit **Title**, **Customer reference**, **Responsible staff role**, **Purpose**, **Delivery process**, or **Current process**.
2. Optionally select **Preview readiness impact** to see which findings will clear.
3. Select **Apply context edits**.
4. To switch between **Business only** and **Integration design**, choose a value in **Engagement profile**, select **Change profile**, and confirm.

*How to tell it worked*: Status reports "Context applied. The engagement is unsaved." and readiness counts update immediately.
*Common snag*: Switching to **Business only** does not delete existing records, and you must still mark technical applicability as **Not applicable** with a reason if integration design does not apply.
*See*: File 05 (`Workbench — Engagement Details — Context Fields and Apply context edits` and `Workbench — Engagement Details — Engagement profile and Change profile`).

## How do I prepare for a first meeting / run Meeting intake / import a CSV intake?

*App*: Workbench
*Before you start*: Open your engagement in section 1 (**Engagement**). Apply or discard any pending edits first.

1. Expand **Prepare a meeting from an intake file or form**.
2. Choose **Order to cash (orders and payments)** or **Purchase to pay (purchase orders, receipts and vendor bills)** in **Meeting pattern**.
3. Either fill in sections 1 through 3 of **Meeting intake** and select **Review meeting intake** (or choose a JSON/CSV file in **Intake file · JSON or CSV** and select **Check intake file**; use **Download blank intake form** or **Blank CSV template** if you need a starter file).
4. Under **Review meeting intake**, tick the proposed wording and questions you want (use **Select all questions** if helpful) and edit any wording.
5. Select **Add chosen items**.
6. Optionally select **Download private intake** to keep the form and **Download preparation list (internal)** for your meeting notes.
7. Build the meeting agenda: under **Open decisions and follow-ups**, select **List open decisions**, then **Meeting agenda** (see "How do I list open decisions and copy them into an email / build a meeting agenda?" below).

*No AI*: meeting intake and the agenda run on your computer and use no AI.

*How to tell it worked*: Status reports how many items were added and moves added questions under *Already in this engagement*.
*Common snag*: **Download preparation list (internal)** includes *only* questions already added to the engagement, so click **Add chosen items** before downloading the preparation list.
*See*: File 05 (`Workbench — Meeting Intake`).

## How do I add a discovery question / load the question bank?

*App*: Workbench
*Before you start*: Go to section 2 (**Discovery**).

1. Under **Add a question**, select **Load question bank**.
2. Pick a question in **Bank question** and select **Add selected question**.
3. For a custom question, fill in **Question reference** and **Question text**, then select **Add question**.

*How to tell it worked*: Status reports "Question added; responses remain unchanged. The engagement is unsaved." and the question card appears under **Questions and answers**.
*Common snag*: You cannot add the same bank question twice (even if retired).
*See*: File 05 (`Workbench — Discovery — Questions and answers and Add a question`).

## How do I record an answer / log what a customer said in a meeting or email?

*App*: Workbench
*Before you start*: Make sure the question exists in section 2 (**Discovery**). No customer login is needed.

1. On the question card, select **Write an answer** (or choose the question in **Question for response** under **Record an answer**).
2. Type what was said in **Response text**.
3. Fill in **Respondent role**, **Respondent reference**, **Recorded by role**, and **Recorded at** (or click **Recorded now (UTC)** for the current date and UTC time).
4. Choose **Evidence label** (such as **Reported** or **Recorded external observation**) and optionally enter **Response source reference (optional)**.
5. Select **Add response**.
6. If the answer supports a requirement or decision, promote it with **Promote response** (see "How do I turn an answer into a requirement or decision / promote a response?" below).

*How to tell it worked*: Status reports "Edit applied. The engagement is unsaved." and the answer card appears beneath the question.
*Common snag*: Never overwrite one stakeholder's answer with a disagreeing stakeholder's answer; add the second answer separately and record a contradiction instead.
*See*: File 05 (`Workbench — Discovery — Record an answer and Update response text`).

## How do I record and resolve conflicting answers / log a contradiction?

*App*: Workbench
*Before you start*: Record at least two active answers to the same question in section 2 (**Discovery**).

1. Select **Compare answers** on the question card (or select the question in **Contradiction question**).
2. Choose the two differing answers in **First conflicting response** and **Second conflicting response** and review them side by side.
3. Select **Record contradiction**.
4. Once a decision settles the conflict, choose it in **Contradiction to resolve**, enter **Resolution statement**, **Resolution rationale**, and **Resolution responsible role** (plus optional **Resolution selected value (optional)**), select **Resolve contradiction**, and confirm.

*How to tell it worked*: The contradiction is recorded and then marked resolved while both original answers stay visible in Discovery history.
*Common snag*: **Record contradiction** stays disabled if you choose the same answer twice or if an open contradiction already exists for that exact pair.
*See*: File 05 (`Workbench — Discovery — Contradictions`).

## How do I turn an answer into a requirement or decision / promote a response?

*App*: Workbench
*Before you start*: Record an active answer in section 2 (**Discovery**).

1. Select **Draft a statement** next to the answer (or pick it in **Response to promote**).
2. Choose **Requirement** or **Decision** in **Promote as**.
3. Refine the wording in **Promoted statement** (and fill in **Promoted decision rationale** and **Promoted decision responsible role** if promoting a decision).
4. Select **Promote response**.

*How to tell it worked*: A new private requirement or decision is created and automatically linked back to the source answer.
*Common snag*: Promoted requirements start private (`Keep private`); allow external sharing under **Sharing and record changes** only after approval.
*See*: File 05 (`Workbench — Discovery — Turn an answer into a requirement or decision (Promote response)`).

## How do I list open decisions and copy them into an email / build a meeting agenda?

*App*: Workbench
*Before you start*: Go to section 1 (**Engagement**) and apply or discard any pending edits.

1. Expand **Open decisions and follow-ups** (or select **See blockers and owners** in **Next step**).
2. Select **List open decisions** to refresh the live list.
3. Optionally enter **Due date** and **Last contact** dates on eligible open items.
4. Select **Meeting agenda** to open **Decisions for the meeting** grouped by owner and sorted by due date.
5. Select **Copy plain-text summary** and paste into an *internal* email or chat.

*How to tell it worked*: Status reports "Plain-text meeting summary copied to clipboard. Keep it internal."
*Common snag*: **Meeting agenda** is for internal Squire use only (never send it straight to a client). To keep dates, save with **Include tracking dates** or use **Download dates file**.
*See*: File 05 (`Workbench — Open Decisions — Meeting agenda and Copy plain-text summary`).

## How do I prepare follow-up drafts for stakeholders / draft outreach emails?

*App*: Workbench
*Before you start*: Open **Open decisions and follow-ups** in section 1 (**Engagement**) and select **List open decisions**.

1. On each open item you want to ask about, expand **Add to a follow-up draft**.
2. Enter **Recipient** (separate multiple recipients with a semicolon).
3. Enter **Wording for the recipient** (or pick a shared record in **Or use the text of a shared record**).
4. Review the wording for private details and tick **I have reviewed this wording**.
5. Select **Prepare drafts**, check each generated draft carefully, and copy or download it into your email client.

*How to tell it worked*: Status reports "Drafts prepared. Nothing was sent." and displays an internal list plus one draft per recipient.
*Common snag*: Blueprint refuses wording that repeats private notes, answers, rates, or record IDs; reword in plain language and tick **I have reviewed this wording** again.
*See*: File 05 (`Workbench — Open Decisions — Prepare drafts`).

## How do I record scope in and out / add outcomes, inclusions, exclusions, and requirements?

*App*: Workbench
*Before you start*: Go to section 3 (**Scope**).

1. Under **Requirements**, enter **New requirement**, choose **Business** or **Integration** in **Requirement kind**, and select **Add requirement**.
2. Under **Outcomes, inclusions and exclusions**, add goals with **Outcome statement** and **Add outcome**.
3. Add in-scope items with **Inclusion statement**, choose **Link to deliverable** or **Unresolved with owner** in **Inclusion disposition** (supplying owner and condition if unresolved), and select **Add inclusion**.
4. Add out-of-scope items with **Exclusion statement** and **Add exclusion**.
5. Record how the customer will judge the work: in section 7 (**Delivery**), enter **Acceptance criterion statement** and select **Add acceptance criterion**.

*How to tell it worked*: Status reports "Edit applied. The engagement is unsaved." and each new record appears in its list.
*Common snag*: Every new requirement, outcome, inclusion, and exclusion starts private (`Keep private`); mark approved items shareable later under **Sharing and record changes**.
*See*: File 06 (`Workbench — Scope — Requirements` and `Workbench — Scope — Outcomes, inclusions and exclusions`).

## How do I decide how to handle a risk / apply a risk decision?

*App*: Workbench
*Before you start*: Add at least one risk under **Options, constraints, dependencies and risks** in section 3 (**Scope**).

1. At the top of **Scope**, select the risk in **Choose a risk**.
2. Optionally fill in **Decision** (**Accept**, **Mitigate**, **Transfer**, or **Defer**), **Owner role**, and **Reason**, then select **Insert standard decision**.
3. Review or edit the wording in **Decide how to handle this risk and explain why**.
4. Select **Apply risk decision**.

*How to tell it worked*: Status reports "Edit applied. The engagement is unsaved." and the risk-without-disposition finding clears in Readiness.
*Common snag*: Selecting **Insert standard decision** only fills the text box; you must still click **Apply risk decision**.
*See*: File 06 (`Workbench — Scope — Decide how to handle a risk (Standard decision helper)`).

## How do I record or supersede a decision / resolve an unknown?

*App*: Workbench
*Before you start*: Go to section 3 (**Scope**).

1. To add a decision, fill in **Decision statement**, **Decision rationale**, **Decision responsible role**, and **Decision date** (plus optional time and **Selected value (optional)**), then select **Add decision**.
2. To change an earlier decision without erasing history, choose it in **Decision to supersede**, fill in the replacement fields, select **Supersede decision**, and confirm.
3. To resolve an unknown, pick it in **Unknown to resolve** and pick an active decision in **Resolving decision**, then select **Resolve unknown with decision** (or use **Resolve unknown with assumption** for non-critical unknowns).

*How to tell it worked*: The decision is recorded (or replaces the superseded one while preserving history) and the unknown clears from open blockers.
*Common snag*: A critical technical unknown requires a *decision* (not an assumption) for technical handoff readiness.
*See*: File 06 (`Workbench — Scope — Decisions and Supersede decision` and `Workbench — Scope — Unknowns and how to resolve them`).

## How do I add systems, objects, transports, and ownership?

*App*: Workbench
*Before you start*: Go to section 4 (**Technical design**). Never enter real passwords or API keys.

1. Under **Systems**, fill in **System vendor**, **System role**, and **System authentication model** (description only), then select **Add system**.
2. Under **Objects**, choose **Object system**, enter **API object name** and **Object key fields, one per line**, and select **Add object**.
3. Under **Existing transports**, choose source, destination, **Transport owner**, optional product, and **Squire transport role**, then select **Add transport**.
4. Under **Ownership**, choose **Owned object**, **Owner system**, optional **Consumer system (optional)**, and **Conflict policy**, then select **Add ownership**.

*How to tell it worked*: Each new record appears in its list under **Technical design** and clears its corresponding technical readiness finding.
*Common snag*: Leaving **Object key fields, one per line** blank leaves a missing-object-key readiness blocker; update it with **Update object keys**.
*See*: File 06 (`Workbench — Design — Systems`, `Workbench — Design — Objects`, `Workbench — Design — Existing transports`, and `Workbench — Design — Ownership, Consumers, and Field Overrides`).

## How do I create a mapping and add a field mapping?

*App*: Workbench
*Before you start*: Add at least one source object and one target object under **Objects** in section 4 (**Technical design**).

1. Under **Mapping design**, set **Include new mapping in delivery**, choose **Source object** and **Target object**, and select **Create mapping draft**.
2. Choose your mapping in **Mapping for new field**.
3. Enter **Source field path** and **Target field path** (or expand **Pick paths from the catalog** if a catalog is bound).
4. Choose **Transformation** (**Direct**, **Lookup**, **Calculation**, or **Concatenation**), set **Required field**, fill in any lookup entries, calculation expression, or concatenation paths/separator, and select **Add field mapping**.

*How to tell it worked*: The new field row appears under the mapping in **Mapping design**.
*Common snag*: Adding or editing a field mapping invalidates any earlier passing test run; rerun checks under **Tests** afterward.
*See*: File 06 (`Workbench — Design — Create mapping draft and delivery selection` and `Workbench — Design — Add field mapping and Update field paths`).

## How do I import a catalog and get local field suggestions (without AI)?

*App*: Workbench
*Before you start*: Have a synthetic or approved catalog JSON file (maximum 2 MiB) and an active mapping in section 4 (**Technical design**).

1. Under **Design aids**, select your file in **Synthetic or approved catalog JSON** and click **Import catalog**.
2. Review the object bindings shown below and select **Apply reviewed catalog bindings**.
3. Pick your mapping in **Mapping for drafts and review** and select **Suggest fields and tests locally**.
4. Review the unique same-type matches and select **Apply field pair** to copy a pair into **Add field mapping**, then review and apply it.

*How to tell it worked*: Both paths fill into **Add field mapping** (nothing is saved until you click **Add field mapping**).
*Common snag*: Catalogs are session-only and never saved in the engagement file; re-import and re-bind them after reopening a saved file.
*See*: File 06 (`Workbench — Design Aids — Import catalog, Bindings, and Advisory Diagnostics` and `Workbench — Design Aids — Suggest fields and tests locally (No AI)`).

## How do I add a worked example / add a golden case / write a test example?

*App*: Workbench
*Before you start*: Create a mapping and add its field mappings in section 4 (**Technical design**). Use fictional values only.

1. For simple examples (up to two inputs and two outputs), go to **Mapping design**, choose **Mapping for example**, enter **Example name**, fill in input fields and types, choose **Output fields** or **Error** in **Expected result**, fill in the expected output or error text, and select **Add example**.
2. For larger or nested examples, go to **Design aids**, choose your mapping in **Mapping for drafts and review**, select **Write a test example**, fill in **Draft example name**, **What goes in?**, and **What should happen?** (or click **Edit as JSON** for nested structures), and select **Add reviewed draft example**.

*How to tell it worked*: Status reports the example was added to the working draft and prompts you to run checks.
*Common snag*: Each mapping allows up to 10 worked examples; remember to rerun checks in **Tests** after adding or editing an example.
*See*: File 06 (`Workbench — Design — Worked test examples (Quick form, Rename, Field edit)` and `Workbench — Design Aids — Preview draft inputs and Write a test example`).

## How do I run mapping and contract checks / test my mappings?

*App*: Workbench
*Before you start*: Apply or cancel all pending edits and open inline row edits first.

1. Go to section 5 (**Tests**).
2. Select **Run all checks** to test all active mappings at once, or choose one mapping in **Mapping to check** and select **Run mapping and contract checks**.
3. If prior check results already exist in this session, review **Review state that blocks session release**, click the check button again, and confirm replacement.

*How to tell it worked*: Status reports "Mapping and contract checks completed; review readiness below." and shows pass/fail counts for each mapping and the contract.
*Common snag*: Synthetic tests run locally on fictional examples only; they never prove live system connectivity and never save inside the engagement file (rerun after reopening).
*See*: File 07 (`Workbench — Tests — Run all checks and Run mapping and contract checks`).

## How do I see what is blocking the next milestone / fix readiness findings?

*App*: Workbench
*Before you start*: Open your engagement.

1. Go to section 6 (**Readiness**) or select **Review findings** in **Next step**.
2. Inspect **Milestones** at the top to see which stages are met, blocked, or unavailable.
3. Under **What is blocking the next milestone?**, expand **Explain this finding** to read why a gap matters and what to do.
4. Select **Fix this** beside a finding to jump straight to the field or record that clears it, apply your fix, and use **Back to readiness summary** to return.

*How to tell it worked*: The finding disappears from **What is blocking the next milestone?** and the milestone count drops.
*Common snag*: **Platform preparation** is always unavailable in Workbench because live system access is granted outside Blueprint.
*See*: File 07 (`Workbench — Readiness — The Five Milestones` and `Workbench — Readiness — Working Through Findings`).

## How do I link requirements end to end / clear uncovered requirement findings?

*App*: Workbench
*Before you start*: Add requirements (in **Scope**) plus the relevant discovery answers, deliverables, or mappings.

1. Go to section 6 (**Readiness**) and scroll to **Follow each requirement end to end (private)**.
2. Find any missing link cell in the table and click **Link source answer**, **Link deliverable**, or **Link test mapping**.
3. Choose the matching target record in the pre-selected link form below (such as **Link requirement to deliverable** or **Link requirement to mapping**) and submit it.

*How to tell it worked*: The linked record appears in the traceability table and the requirement-coverage finding clears.
*Common snag*: Blueprint never guesses links from similar titles; every traceability link must be added explicitly.
*See*: File 07 (`Workbench — Readiness — Follow Each Requirement End to End (Private)`).

## How do I allow a record in External review / change sharing / retire a record?

*App*: Workbench
*Before you start*: Go to section 7 (**Delivery**) and scroll to **Sharing and record changes**.

1. To change External visibility, choose the item in **Record sharing setting**, choose **Keep private** or **Allow external sharing** in **Sharing choice**, select **Apply sharing choice**, and confirm if allowing external sharing.
2. To retire an option, constraint, dependency, risk, outcome, inclusion, exclusion, or acceptance criterion, choose it in **Scope or criterion to retire**, enter **Retirement reason**, select **Retire selected record**, and confirm. (Retire requirements in **Scope** using **Retire requirement**.)
3. Freeze a new baseline if you changed sharing settings so a new External review package reflects them.

*How to tell it worked*: The record updates to `Shareable` (or `Private` / `Retired`) while keeping history intact.
*Common snag*: Decisions cannot be changed through **Record sharing setting**.
*See*: File 08 (`Workbench — Sharing and Record Changes`).

## How do I freeze a baseline / lock a version for review?

*App*: Workbench
*Before you start*: Apply or cancel all pending form edits and any open inline row edit. Clear any blocking AI evidence warnings under **Readiness** first.

1. Go to section 7 (**Delivery**) under **Freeze a version**.
2. Select **Freeze baseline**.
3. Go to **Save private work** afterward to save the engagement file with the new baseline.

*How to tell it worked*: Status reports "Baseline frozen. The engagement is unsaved." and the new baseline appears in **Packages** and **Record acceptance**.
*Common snag*: Freezing a baseline does *not* save your file to disk; save in **Save private work** immediately afterward.
*See*: File 08 (`Workbench — Delivery — Freeze baseline`).

## How do I create a review package / build an External review ZIP for a client?

*App*: Workbench
*Before you start*: Freeze a current baseline under **Delivery** and verify which records are marked **Allow external sharing**.

1. Go to section 9 (**Packages**) under **Create a review package**.
2. Confirm the right baseline is chosen in **Baseline for package**.
3. Choose **External review** (for clients) or **Internal** (for Squire only) in **Package audience**.
4. If the draft changed after the baseline, either select **Freeze updated version** to freeze a current baseline or select **Use this earlier version**.
5. Select **Generate package**, check the audience banner and pre-export check card (confirm 0 internal notes and 0 private quotes for External review), and read all five files using **← Previous** and **Next →**.
6. Select **Download package (.zip)** (and keep that exact ZIP if sending for formal client review, only after approval from Preston or his delegate).

*How to tell it worked*: Status reports "Package generated. Review all five files before sharing." and the ZIP downloads to your computer.
*Common snag*: **Package audience** starts blank in every session and can persist when you switch baselines; double-check the banner says `External review` before sending anything to a client (and get approval from Preston or his delegate first).
*See*: File 08 (`Workbench — Create a Review Package`).

## How do I preview what the client sees / rehearse an External review package?

*App*: Workbench
*Before you start*: Generate an **External review** package in section 9 (**Packages**).

1. Select **What the recipient sees** below the package reader.
2. Review **What you are being asked to review** on the left and step through all five numbered review stops.
3. Click any passage button to inspect the exact verified External document section on the right.
4. Select **Exit recipient view** (or press Esc) to return to Packages.

*How to tell it worked*: The read-only **What the recipient sees** dialog opens showing only verified External files and your chosen frozen version.
*Common snag*: **What the recipient sees** is hidden for **Internal** packages; switch **Package audience** to **External review** and regenerate first.
*See*: File 08 (`Workbench — Packages — Generate package, Inspecting Files, and Downloads`).

## How do I formally issue a package and check a delivered ZIP / create an issue receipt?

*App*: Workbench
*Before you start*: Meet **Business review ready**, clear blocking AI evidence issues, select the latest baseline matching your unchanged draft, and generate and inspect the **External review** ZIP.

1. In section 9 (**Packages**), expand **Formal issue and delivery check (private)**.
2. Under **1. Prepare for issue**, tick **Use the generated external ZIP** (or attach the downloaded ZIP in **External review ZIP to send**).
3. Enter **Prepared by**, **Reviewed by (someone else)** (different person), **Review date**, and **Delivery reference (the message or ticket that will carry the ZIP)**, tick **The reviewer read the package preview**, and select **Download issue receipt**.
4. Store the private issue receipt beside your private engagement file and send *only* the ZIP to the client, only after approval from Preston or his delegate (preparing, previewing or downloading a package does not authorize sending it).
5. Later, verify everything under **2. Check a delivered ZIP** by attaching the sent ZIP, issue receipt, optional response receipt, and delivery reference, then selecting **Check delivery**.

*How to tell it worked*: Status reports "Issue receipt downloaded. Nothing was sent." and **Check delivery** confirms the ZIP matches the issue receipt.
*Common snag*: Keep the exact ZIP you sent; regenerating the package later changes its fingerprint and fails custody checks.
*See*: File 08 (`Workbench — Formal Issue and Delivery Check (Private)`).

## How do I bring back a customer reply / record acceptance?

*App*: Workbench
*Before you start*: Receive the client's reply outside Blueprint (email or ticket). Have the exact sent External ZIP and issue receipt ready if tying to a formal issue.
*What acceptance is*: You (Squire staff) record the customer's decision. It is not a signature and does not prove who the customer is; signatures go through Squire's normal contracting. An acceptance can be withdrawn later with **Revoke acceptance** (see the next task). An unconditional acceptance after conditions needs the client's actual reconfirmation.

1. Go to section 7 (**Delivery**) under **Record acceptance**.
2. Choose the matching **Baseline** and **Audience** (**External review** or **Internal**).
3. Fill in **Actor role**, **Actor reference**, **Source reference**, and **Disposition** (**Accepted**, **Accepted with conditions**, or **Rejected**; add conditions one per line only if **Accepted with conditions**).
4. Optionally attach the sent ZIP in **Verify reviewed package (.zip or package-manifest.json, optional)**. For a formal External response, also attach **Issue receipt** and enter **Date of the response** under **Tie the response to a formal issue (optional, private)**.
5. Select **Record acceptance**, confirm the summary, store any downloaded response receipt privately, and save your engagement in **Save private work**.

*How to tell it worked*: Status reports "Acceptance recorded..." and the response appears under **Acceptance follow-up**.
*Common snag*: Recording acceptance does not save your engagement file to disk; save in **Save private work** immediately afterward.
*See*: File 08 (`Workbench — Delivery — Record acceptance`).

## How do I handle conditional acceptance or revoke acceptance?

*App*: Workbench
*Before you start*: Have a recorded acceptance in section 7 (**Delivery**).

1. To settle a condition from **Accepted with conditions**, under **Acceptance follow-up** choose it in **Acceptance condition**, enter how it was satisfied in **Condition disposition**, and select **Record condition disposition**.
2. Once the client gives an unconditional confirmation on the unchanged baseline, record a new **Accepted** entry in **Record acceptance** with the prior conditional reply chosen in **Superseded acceptance (optional reconfirmation)**.
3. To withdraw an acceptance completely, choose it in **Acceptance to revoke**, enter **Revocation reason**, and select **Revoke acceptance**.
4. Save your engagement in **Save private work**.

*How to tell it worked*: Conditions show as dispositioned or the acceptance shows as revoked in history, and **Scope acceptance recorded** updates immediately.
*Common snag*: If scope changed to satisfy a condition, freeze a *new* baseline and send a new External package (with approval from Preston or his delegate) rather than reconfirming the old baseline.
*See*: File 08 (`Workbench — Delivery — Acceptance Follow-Up and Revoke acceptance`).

## How do I preview and download the client brief?

*App*: Workbench
*Before you start*: Freeze a baseline and select it in **Baseline for package** in section 9 (**Packages**).

1. Expand **Prepare delivery materials**.
2. If you already issued the package formally and want the brief to show issued status, first load the sent ZIP and issue receipt under **2. Check a delivered ZIP**.
3. Under **For the client**, select **Preview client brief**.
4. Inspect the preview and status ("Summary of the issued package" or "Discussion draft"), then select **Download client brief (.html)** if approved for sharing.

*How to tell it worked*: The preview displays the one-page summary and its SHA-256 fingerprint.
*Who gets it*: The client brief is the only delivery material meant for the customer. The estimate worksheet and the internal delivery pack are for Squire only.
*Common snag*: Squire has not approved the client brief layout yet (the page states this); get approval from Preston or his delegate before sending one, and remember it accompanies rather than replaces the External ZIP.
*See*: File 08 (`Workbench — Delivery Materials — For the client (Preview client brief)`).

## How do I create or update an estimate worksheet?

*App*: Workbench
*Before you start*: Choose your target baseline in **Baseline for package** in section 9 (**Packages**).

1. Expand **Prepare delivery materials**.
2. Under **For Squire only**, optionally pick a prior `.private.json` worksheet in **Continue from a saved worksheet**, then select **Open estimate worksheet**.
3. Enter **Reviewer reference**, then fill in **Quantity**, **Low, minutes each**, **High, minutes each**, and **Reason** on each row, and tick **I reviewed this row**.
4. Select **Add up**.
5. Select **Download private worksheet (.json)** (and optionally "Download private worksheet to print (.html)") before switching baselines or closing the tab.

*How to tell it worked*: Status confirms whether all rows are estimated and reviewed, and **Estimate unsaved** clears once you download the `.json` worksheet.
*Common snag*: Estimate worksheets are *never* stored in the engagement file and contain effort in minutes only (no rates or prices); switching baselines without downloading discards unsaved numbers.
*See*: File 08 (`Workbench — Delivery Materials — For Squire only (Estimate worksheet, Delivery pack, Compare baselines)`).

## How do I preview and download the internal delivery pack?

*App*: Workbench
*Before you start*: Select the target baseline in **Baseline for package** in section 9 (**Packages**). For a formal handoff pack, also load the sent ZIP, both receipts, and delivery reference under **2. Check a delivered ZIP**.

1. Expand **Prepare delivery materials**.
2. Under **For Squire only**, select **Preview delivery pack**.
3. Read the walkthrough and status ("Delivery pack" vs "Internal draft") and select **Download private delivery pack (.zip)**.

*How to tell it worked*: The walkthrough preview and SHA-256 digest appear, and the private ZIP downloads.
*Common snag*: The delivery pack stays an *Internal draft* until all three readiness checks are met and a current unconditional External acceptance is verified with the exact sent ZIP, both receipts, and matching delivery reference.
*See*: File 08 (`Workbench — Delivery Materials — For Squire only (Estimate worksheet, Delivery pack, Compare baselines)`).

## How do I compare two versions / compare baselines / see what changed?

*App*: Workbench
*Before you start*: Have at least two frozen baselines in your engagement.

1. In section 9 (**Packages**), choose the *newer* baseline in **Baseline for package**.
2. Expand **Prepare delivery materials** and choose the *older* baseline in **Earlier baseline**.
3. Select **Compare baselines**.
4. Inspect the private **Actionable change review** (click any row to inspect Before/After; **Open record in Workbench** appears only for supported records still active in the draft) and download the private change report (`.html`) and revised work list (`.csv`) if available.

*How to tell it worked*: The private manager change review appears showing client-visible changes, tests to repeat, estimates to revisit, and unresolved uncertainty.
*Common snag*: Choosing the same baseline or putting the newer baseline in **Earlier baseline** is refused; swap them so **Earlier baseline** is older.
*See*: File 08 (`Workbench — Delivery Materials — For Squire only (Estimate worksheet, Delivery pack, Compare baselines)`).

## How do I compare a colleague's saved engagement file / bring in another copy?

*App*: Workbench
*Before you start*: Have your current engagement open and your colleague's `.squire-engagement.private.json` (or older Blueprint v1 JSON) file on your computer (maximum 5 MiB).

1. Go to section 8 (**Save**) under **Compare an import**.
2. Choose the file in **Engagement or older Blueprint v1 file** and select **Analyze file**.
3. Read the comparison summary (`identical`, `newer`, `older`, `conflict`, or `different engagement`) and which sections differ.
4. Choose **Cancel analysis** (keep yours), **Open as another session** (your draft stays on screen; use **Switch to the other open session** to view the other copy, one at a time), or **Replace current draft** (apply or cancel any open inline row edit first, confirm discarding unsaved changes if asked, then save the new revision).

*How to tell it worked*: Status reports "Analysis ready..." and then confirms whichever choice you made without silently overwriting your open draft.
*Common snag*: **Replace current draft** is refused if mapping/contract evidence or a pending save exists; clear reviewed evidence or resolve the pending save first.
*See*: File 08 (`Workbench — Compare an Import`).

## How do I finish and release a session / close an engagement cleanly?

*App*: Workbench
*Before you start*: Save your latest revision in **Save private work** (`All changes stored`) and download any unsaved dates, estimates, or intake files.

1. Go to section 8 (**Save**) under **Finish this session**.
2. If you have typed unapplied input you do not want, select **Discard unsubmitted input** and confirm.
3. Select **Release and discard this session** and confirm.
4. If release is refused because of temporary test results or a pending save/import, expand **Review state that blocks session release**, clear or cancel the blocker, and retry release.

*How to tell it worked*: Status reports "Session released and discarded." and the start page returns (or your parked session opens).
*Common snag*: On a large engagement, release may ask you to run **Check server session**, open **Review a large session state**, click **Prepare complete review**, view every page, adopt the state, and retry release.
*See*: File 09 (`Workbench — Finish This Session`) and File 04 (`Workbench — Recovery — Review a large session state`).

## How do I stop Blueprint safely / shut down both apps?

*App*: Both
*Before you start*: Save your work in *every* open Workbench tab (including any parked session behind **Switch to the other open session**), download any unsaved separate files (**Dates unsaved**, **Estimate unsaved**, **Intake unsaved**), release your Workbench sessions, and save every open Guided Practice tab.

1. Select **Stop Blueprint** on the "Start Blueprint" chooser page (or at the top of Workbench or Guided Practice when started from the RC9 kit launcher).
2. Confirm the warning prompt.
3. On Mac, wait for `Blueprint stopped.` in Terminal before closing Terminal and your browser tabs. On Windows, wait for the Start Blueprint window to close, then close your browser tabs.

*How to tell it worked*: The launcher page switches to `Stopping Blueprint` with buttons disabled, and Terminal prints `Blueprint stopped.` (Mac) or the launcher window closes (Windows).
*Common snag*: Do not just close the browser tabs without stopping Blueprint, and never click **Stop Blueprint** before saving work in every tab.
*See*: File 09 (`Workbench — Stop Blueprint`) and File 02 (installing, starting, and stopping Blueprint).

## How do I turn on AI, give AI consent, or use a local model on my own computer?

*App*: Workbench
*Before you start*: Remember AI is optional, starts off on every launch, and requires per-engagement consent before sending anything. Use made-up data only (RC9 pilot kit).

1. Follow the setup, provider, key, and launch-limit steps in File 10 under "Workbench — AI — Turn on AI for this launch".
2. If using a model running locally on your own computer, follow "Workbench — AI — Use a model on your own computer (local AI)" in File 10.
3. Open your engagement and grant per-engagement consent per "Workbench — AI — Give AI consent for an engagement" in File 10 before approving any outbound preview.

*How to tell it worked*: **AI settings** and **AI consent** confirm your applied destination and consented features/data classes, and outbound previews show the exact payload or Discovery manifest before sending.
*Common snag*: AI turns off automatically whenever you choose **Stop Blueprint**, and keys and consent never carry over across restarts or saved files.
*See*: 10 AI in Blueprint ("Workbench — AI — Turn on AI for this launch", "Workbench — AI — Give AI consent for an engagement", "Workbench — AI — Use a model on your own computer (local AI)").

## How do I start Guided Practice / open orientation or the ungraded playground?

*App*: Guided Practice
*Before you start*: Open "Start Blueprint" and select "Learn with fictional data".

1. If a practice session is already open with unsaved changes, first tick **Discard current practice and unsubmitted input when replacing** on the start page (or save your work first). Without it, Blueprint does not replace the open session.
2. On the Guided Practice start page under **What would you like to try?**, select **Start orientation (recommended first)** for your first visit, **Start discovery practice** for the discovery exercise, or **Open ungraded playground** for ungraded sandbox practice.
3. To browse other lessons, paths, or the built-in glossary, scroll to **Course and reference** (or click **Browse all lessons**), pick a path and lesson, and select **Start this practice**.

*How to tell it worked*: Status reports "Practice opened." and the lesson tasks appear.
*Common snag*: Playground drafts are ungraded and hide **Check task**, **Check all**, **Download learning report**, **View printable learning summary**, and **Practice AI coach**.
*See*: File 03 (`Guided Practice — Start Page`).

## How do I check my Practice work, get a hint, or take the independent check?

*App*: Guided Practice
*Before you start*: Open a graded lesson, apply any edits inside the embedded workspace, and answer any multiple-choice questions on the task.

1. In mapping lessons, first select **Test mappings** in the lesson panel (expand **Raw check details (JSON)** if you want raw output). Testing runs the mappings; it does not grade the task.
2. Select **Check task** (for the current task) or **Check all** (for every task in the lesson).
3. Read the result: **Check task** shows "Passed" or "Not met yet". **Check all** shows how many tasks passed. Only tasks that have not passed contribute itemized feedback (for example **Go to question**).
4. If stuck, select **Show hint** (up to three local hints per task) or **Reveal solution** (marks the task as *assisted*).
5. To test your judgment without prompts on two different fictional cases, select **Independent check (different fictional case)**, answer both cases, and select **Check independent work**.

*How to tell it worked*: The task status badge updates to `Passed` (or `Not met yet` with guidance), and when the current task passes and another follows, a *Next task:* button with that task's title appears. You can also pick any task in the **Tasks** list.
*Common snag*: Editing the draft after a pass makes the previous check out of date; select **Check task** again after edits.
*See*: File 03 (`Guided Practice — Checking Work, Hints, and Independent Checks`).

## How do I save, restore, or print a learning summary in Guided Practice?

*App*: Guided Practice
*Before you start*: Apply or discard any unsubmitted input inside the embedded workspace (use **Discard unsubmitted workbench input** if you want to drop unsubmitted form edits).

1. Scroll to **Save** (or click **Save** in the sticky header).
2. Tick **I understand the file includes submitted text** and select **Save practice file** (or **Save playground draft** in playground) to download a `.squire-practice.json` file.
3. To resume later, pick that `.squire-practice.json` file in **Practice file** on the start page. Save any work you need first if possible. If unsaved changes or unsubmitted input remain, or the current session has expired or failed, tick **Discard current practice and unsubmitted input when replacing**. Select **Restore**. Graded lessons show a restoration summary; check restored tasks again to count them in the new session. Playground drafts have no graded tasks.
4. For facilitator evidence (graded lessons only), run **Check all** first, then select **Download learning report** (`.squire-learning-report.json`, cannot be restored) or **View printable learning summary** followed by **Print summary**.

*How to tell it worked*: Status reports "Practice file downloaded." on save, or "Practice opened." with a restoration summary on restore.
*Common snag*: Learning reports cannot be reopened with **Restore**; always keep your `.squire-practice.json` file to resume work.
*See*: File 03 (`Guided Practice — Save, Learning Report, and Printable Summary` and `Guided Practice — Start — Restore a practice file`).

## How do I reset a Practice task or reset the whole course?

*App*: Guided Practice
*Before you start*: Save a practice file first if you want a backup of your current state.

1. Under **Tasks**, select **Reset task** (reverts the workspace back to the checkpoint from when you switched to the current task and clears this task's answers, while keeping hints, assisted status, and history) OR select **Reset course** (resets the entire lesson to the start and clears all progress, hints, and assisted flags).
2. Read the confirmation prompt carefully and confirm.

*How to tell it worked*: Status reports "Practice reset." and the draft reloads cleanly.
*Common snag*: **Reset task** does *not* remove an assisted flag after revealing a solution; only **Reset course** clears assisted flags and hint counts.
*See*: File 03 (`Guided Practice — Reset — Reset task and Reset course`).

## How do I set up and use the optional Practice AI coach?

*App*: Guided Practice
*Before you start*: Open a graded lesson (not the ungraded playground or the optional AI simulation). Keep all practice data fictional.

1. Follow "Guided Practice — AI coach — Set up and use" in File 10 (and expand **Practice AI settings** in the lesson panel) to tick **Enable coach**, choose **Provider**, **Endpoint**, and **Model**, select **Apply Practice AI settings**, supply **Practice provider key** if needed with **Apply Practice key**, and select **I acknowledge this destination**.
2. Optionally select **Test Practice connection** to preview and send fixed synthetic connection probes.
3. Choose one of the three fixed questions in **Practice coach question** (**Why did this check fail?**, **Explain this step**, or **Give me a hint**), select **Preview coach request**, inspect **Inspect exact request body & SHA-256 digest**, and select **Send coach request**.
4. Select **Keep coach reply** or **Dismiss coach reply**.

*How to tell it worked*: The coach displays its reply (marked `not verified`) and keeps it for this session if you choose **Keep coach reply**.
*Common snag*: The Practice AI coach has separate settings and keys from Workbench and starts off on every launch; any change to your draft or hints invalidates an unsent preview.
*See*: 10 AI in Blueprint ("Guided Practice — AI coach — Set up and use") and File 03 (`Guided Practice — Practice AI Coach`).
