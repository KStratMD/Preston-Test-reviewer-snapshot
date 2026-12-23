# Workbench Start Page, Navigation, and Sessions
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains how to open the Workbench, start or reopen an engagement, navigate sections, use the header and session controls, follow the Next step guidance, review where a reopened engagement stands, handle session conflicts and large-state reviews, switch between open sessions, and run oversized document repair.

## Workbench — Getting Into the App

When you open Blueprint through the kit launcher ("Start Blueprint"), your browser shows the chooser page "Where would you like to start?" (for installing, starting, and stopping Blueprint, see file 02).

1. Under **Workbench**, select "Work on an engagement".
2. A new browser tab opens to **Blueprint workbench**. Keep the chooser tab open so you can open Guided Practice or stop Blueprint later.
3. If the Workbench is already running, the launcher button changes to "Open again · Workbench" and displays a running link.
4. When started through the kit launcher, two buttons appear near the top of the Workbench page: "Open Guided Practice" and **Stop Blueprint**.

At the top right, the status line states "Running locally on this computer. AI is off." By default, Workbench runs locally with fictional data and AI off. The RC9 pilot kit is for made-up data only: do not enter real client data.

## Workbench — Start or Open an Engagement

The **Start or open an engagement** panel appears when no engagement is open in this tab, and you can reopen it later using **Open another engagement**.

### Workbench — Start — Open synthetic example (Northwind)

- *What it is for*: Opens the built-in *Northwind* fictional order-to-cash example ("Can every paid order make the daily close?") so you can explore the Workbench safely without touching real client work. Northwind is a fictional example only; its choices are not rules for real engagements.
- *When shown or enabled*: Always shown on the start page (disabled while another request is running).
- *What it needs first*: If an engagement is already open with unsaved work or pending edits, Workbench asks you to confirm "Discard the current unsaved engagement and pending edits?". If an inline row edit is open, apply or cancel it first.
- *Steps*:
  1. Select **Open synthetic example (Northwind)**.
  2. Confirm the discard dialog if replacing an unsaved engagement.
- *What you see after*: Status reports "Northwind synthetic example opened." The start panel collapses, the **Engagement** view opens, and the revision line notes "Built-in example" and "unsaved" until you save a private copy.
- *What it changes*: Loads a fresh in-memory copy of Northwind. It does not change any file on your computer.

### Workbench — Start — Open file

- *What it is for*: Opens a previously saved Workbench private engagement file (`.squire-engagement.private.json`) or imports an older Blueprint v1 JSON file.
- *When shown or enabled*: Always shown under **Continue your work** on the start page.
- *What it needs first*: A JSON file no larger than 5 MiB. If replacing an open session, apply or cancel any open inline row edit first, and confirm discarding unsaved work if prompted.
- *Steps*:
  1. Select **Open saved engagement or older Blueprint v1 file** and choose your JSON file.
  2. Select **Open file**.
  3. Confirm discarding unsaved changes if replacing an active engagement.
- *What you see after*:
  - Status reports that the file opened (and notes if private tracking dates were restored).
  - The "Guidance goal" automatically switches to **Pick up a colleague’s file**.
  - **Where this engagement stands** opens automatically and loads the current state summary.
- *What it changes (and does not)*: Loads the engagement into a new in-memory session and restores any open tracking dates included in a Workbench save. Session-only items (mapping check results, active AI consent, staged files, imported catalogs, and estimate worksheets) never carry over from a file.
- *Recovery*:
  - Files over 5 MiB are refused with "Choose a JSON file no larger than 5 MiB."
  - If Workbench detects a possible password or key inside the file, it refuses to open it ("Blueprint found a possible password or key. Remove it and try again.").
  - If all eight session slots are full, release an open session first or wait for idle expiry (30 minutes).

### Workbench — Start — Or create a blank engagement

- *What it is for*: Starts a brand-new blank engagement from scratch.
- *When shown or enabled*: Collapsed by default under **Or create a blank engagement** inside **Continue your work**.
- *Fields*:
  - **Title** (required): Name of the engagement.
  - **Customer reference** (required): Client identifier or fictional reference.
  - **Responsible staff role** (required): Role accountable for the engagement.
  - **Profile**: Choose **Business only** (for engagements without an integration design) or **Integration design** (for full technical design and mapping tests). You can change this later under **Engagement details**.
- *Steps*:
  1. Expand **Or create a blank engagement**.
  2. Fill in **Title**, **Customer reference**, and **Responsible staff role**, and choose **Profile**.
  3. Select **Start**.
- *What you see after*: Status reports "Engagement started." and the **Engagement** view opens at Revision 1 (unsaved).

### Workbench — Start — Open purchase-to-pay example (Alder Supply)

- *What it is for*: Opens the built-in *Alder Supply* fictional purchase-to-pay example (matching approved vendor bills to purchase orders and receipts before AP posting). Like Northwind, Alder Supply is strictly fictional; its choices are examples, not rules.
- *Steps*: Select **Open purchase-to-pay example (Alder Supply)** and confirm discarding unsaved work if replacing an active session.
- *What you see after*: Status reports "Alder Supply purchase-to-pay synthetic example opened."

### Workbench — Start — Try Guided Practice and Set up AI

- **Try Guided Practice**: Explains how to open Guided Practice alongside the Workbench without mixing files or permissions. When started from the kit launcher, use "Open Guided Practice" at the top of the page (keep the Workbench tab open and save your engagement first). No work or permissions move between apps.
- **Set up AI**: Optional setup guide for turning AI on in this launch. Everything in Workbench works locally with AI off. For complete instructions on **AI settings**, **AI consent**, connection tests, data classes, and privacy, see file 10 (start with "Workbench — AI — Turn on AI for this launch" and "Workbench — AI — Give AI consent for an engagement").
- **Details for your training lead**: Notes that restricted pilot features (such as AI link ranking) require a launch option and an approved model, and restarting cannot grant model approval. If you think you need a restricted or pilot feature, ask your training lead (Kerry).
- **About sessions, downloads and data**: Summarizes that Workbench runs locally in memory, downloads are plaintext files you must store privately, and sessions expire after 30 minutes of inactivity unless extended or released.

## Workbench — Engagement Header and Session Controls

Once an engagement is open, a sticky workbar and header stay available at the top of the workspace.

### Workbench — Header — Open another engagement

- *What it is for*: Expands the **Start or open an engagement** panel above your active engagement so you can open a different file, start a blank engagement, or open a fictional example.
- *Runtime label change*: Displays **Open another engagement** when the start panel is closed, and changes to **Close start options** while the start panel is open.
- *What it does not change*: Opening or closing the start panel does not alter or release your active engagement until you actually choose to start or open another one.

### Workbench — Header — Section bar and Show all private sections

- *What they are for*: The numbered section bar switches cleanly between the nine Workbench areas so the page stays focused:
  1. **Engagement** (Next step, Where this engagement stands, Meeting intake, Open decisions and follow-ups, Engagement details)
  2. **Discovery**
  3. **Scope**
  4. **Design**
  5. **Tests**
  6. **Readiness** (including Milestones summary)
  7. **Delivery** (including Sharing and record changes)
  8. **Save** (including Compare an import and Finish this session)
  9. **Packages**
- *Count badges*: Sections with open readiness findings display a finding count dot; **Save** displays a count of unapplied fields or open row edits.
- **Show all private sections** / **Show one section**: Toggles between viewing one section at a time (default) and showing all nine sections stacked on one page. The label switches to **Show one section** when all sections are expanded.

### Workbench — Header — Find a task Alt J

- *What it is for*: Opens a quick search dialog (**Find a task**) to jump directly to any Workbench section, form, or action without scrolling.
- *How to open*: Select **Find a task Alt J** or press Alt + J anywhere in the engagement.
- *Steps*:
  1. Type one or more keywords (for example, `purpose`, `freeze`, `receipt`, or `mapping`).
  2. Use Up/Down arrows and press Enter to jump to a match (pressing Enter from the search box jumps to the first match).
  3. Select **Close** or press Esc to return to your work.
- *What it searches*: Searches only the fixed list of Workbench tasks. It never scans your engagement text, form inputs, or AI replies, and jumping never applies edits.

### Workbench — Header — Undo last edit

- *What it is for*: Reverses the most recent applied edit by sending a new forward edit at the next revision.
- *When shown or enabled*: Hidden until you apply a supported edit (such as context edits, profile change, interview notes, delivery or technical field updates, record edits, sharing choices, or adding/removing a link) in the current session. Disabled while Workbench is busy.
- *What it needs first*: No pending unapplied form edits and no open inline row edit. If any exist, Workbench tells you "Apply or discard pending edits before undoing the last applied edit."
- *Steps*: Select **Undo last edit** or press Alt + Z.
- *What you see after*: Status reports the undone action and the new revision number (for example, "Undid engagement context edit as Revision 3 (new edit; history and frozen baselines unchanged).").
- *What it does not change*: Undo never rewrites history, never alters frozen baselines, and never changes files already stored on your computer.

### Workbench — Header — Shortcuts ?

- *What it is for*: Opens the **Keyboard shortcuts** reference dialog.
- *How to open*: Select **Shortcuts ?** or press `?` when not typing in a field. Select **Close** or press Esc to close.
- *Available shortcuts*:
  - Alt + J: Open **Find a task**
  - Alt + Z: Run **Undo last edit** (when no edits are pending)
  - `?`: Open **Keyboard shortcuts**
  - Alt + 1 through Alt + 9: Jump directly to Workbench sections 1 through 9
  - Up / Down + Enter: Navigate and pick results inside **Find a task**
  - Esc: Close an open dialog or collapse the **Session ▾** menu

### Workbench — Header — Revision status, Save now, Remind me in 15 minutes, and Session menu

- *Revision and save state*: Shows your current revision number and whether changes are stored or unsaved (the browser tab title also gains a leading dot when unsaved work exists). If you typed into fields without applying them, a pending-fields chip appears so you can jump straight to each unapplied field.
- **Go to save options**: Jumps directly to **Save private work**.
- **Save now** and **Remind me in 15 minutes**:
  - After 15 minutes with unsaved changes, a reminder bar appears ("You’ve had unsaved changes for at least 15 minutes.") with **Save now** (jumps to **Save private work**) and **Remind me in 15 minutes** (snoozes the reminder for another 15 minutes). This reminder is hidden while the session idle warning is showing its own **Save now**.
  - A second **Save now** button also appears in the workbar when your idle session timer drops to 10 minutes or less with unsaved work, or when the 25-minute expiry warning triggers.
- **Session ▾** / **Session ▴**: On narrow screens, expands or collapses the session status bar, idle warnings, and unsaved reminders. The arrow flips to **Session ▴** when open, and the button highlights whenever an unsaved separate file or warning needs attention.

### Workbench — Header — Keep working and idle timers

- *What it is for*: Extends your active Workbench session in memory before it expires from inactivity.
- *How idle timers work*:
  - Each Workbench session expires after 30 minutes of inactivity.
  - The workbar shows an approximate countdown ("About X min left").
  - If you have unsaved work and 10 minutes or less remain, an early warning strip and **Save now** appear.
  - At 25 minutes of inactivity (5 minutes before expiry), the warning reads "This session may expire soon. Save your work or choose Keep working."
  - If you also have a second (parked) session open, Workbench warns you when that parked session approaches expiry too.
- *Steps*: Select **Keep working**.
- *What you see after*: Status reports "Session activity renewed." and the 30-minute timer resets.
- *Recovery*: If the timer runs out ("The idle time estimate has ended. Keep this page open and check the server session."), do not refresh the tab. Go to **Finish this session** and select **Check server session** to see whether the session is still alive before copying any text you need.

### Workbench — Header — Unsaved separate-file buttons (Dates unsaved, Estimate unsaved, Intake unsaved)

Three reminder buttons appear in the workbar only when you have unsaved work that lives *outside* the main engagement draft:

- **Dates unsaved**: Appears when you enter or edit due dates or last-contact dates in **Open decisions and follow-ups** and have not yet saved them (either inside **Save private work** with **Include tracking dates** or via **Download dates file**). Clicking it jumps to **Download dates file**.
- **Estimate unsaved**: Appears when you edit numbers in **Open estimate worksheet** and have not downloaded the private worksheet JSON yet. Clicking it jumps to the worksheet's submit button.
- **Intake unsaved**: Appears when you type details into **Meeting intake** without downloading the private intake file or clearing the form. Clicking it jumps to **Review meeting intake**.

## Workbench — Next Step Panel

The **Next step** card sits at the top of the **Engagement** section and gives plain-language guidance on the highest-priority task right now. It is guidance only; it never sets audience, identity, or approval on your behalf.

### Workbench — Next Step — Guidance goal buttons

- **Prepare my first review**: Default when starting a blank engagement or opening Northwind or Alder Supply. Guides you through fixing business-review findings, saving, freezing a baseline, choosing an audience, generating and reviewing a package, and preparing handoff.
- **Pick up a colleague’s file**: Automatically selected when you open a file with **Open file** (you can also choose it manually anytime). Adds **Where this engagement stands** as Step 1 so you check what carried over and what must be rerun before editing.

### Workbench — Next Step — Action buttons

- *Primary action button* (initially **Review findings**, changes dynamically to match the current top priority, such as **Check this session**, **Apply or discard waiting edits**, **Fill in Purpose**, **Save private work**, **Freeze a baseline**, **Choose who will read the package**, or **Generate and review the package**): Jumps directly to the highest-priority item.
- **Check changes and package**: Jumps directly to **Create a review package** in **Packages**.
- **See blockers and owners**: Jumps directly to **Open decisions and follow-ups** so you can see who owns each open blocker.
- **Go to Save private work** (in the save prompt banner): Appears right below **Next step** immediately after major milestones such as freezing a baseline, recording acceptance, adding answers or discovery records, or replacing a draft from a file, reminding you that those changes live only in memory until saved.

## Workbench — Where This Engagement Stands

- *What it is for*: Summarizes the reopened engagement so you know its revision, last saved timestamp, latest baseline (and whether the draft changed since that baseline), whether mapping checks passed in *this* session, what must be checked again, and the top follow-ups.
- *When shown*: Available under **Where this engagement stands** in **Engagement**. Opens automatically after **Open file**.
- *Steps*:
  1. Expand **Where this engagement stands** and select **Show the current state**.
  2. Read the summary facts, **Check again** items (each with a jump button to mapping checks, **Freeze baseline**, delivery check, or dates file), and **Other follow-ups** (each with **Open the record**; up to 5 shown immediately, with an expandable list for the rest).
- *What never carries over across sessions*: Mapping check results, contract validation results, active AI consent, staged Discovery files, imported catalogs, and chosen verification files never carry over from an earlier session. If you edit the engagement while the panel is open, it clears and asks you to select **Show the current state** again.

## Workbench — Milestones Summary

The **Milestones** card (under **Readiness**) displays the five built-in readiness checks at a glance:

1. **Draft can be saved**
2. **Business review ready**
3. **Scope acceptance recorded**
4. **Technical handoff ready**
5. **Platform preparation** (always unavailable in Workbench, because live system access is granted outside Blueprint)

Each tile shows its status, its plain-language limit note, a button to jump directly to any findings blocking that stage, and an expandable **Technical details** disclosure. For full details on readiness findings, see file 07.

## Workbench — Session Conflict, Recovery, and Large-State Review Dialogs

Because Workbench keeps sessions in memory and protects you from silently overwriting or losing edits, it stops editing whenever a request's outcome is uncertain, the server version differs from what is on screen, or a large session state must be reviewed before changing or releasing it.

When editing is blocked, you see a guidance banner at the top of the engagement. *Do not refresh your browser tab*, because refreshing loses your session credentials. Instead, open **Finish this session** (in **Save**) and select **Check server session** (and **Stop earlier session requests** first if shown; see file 09). Checking the server session opens whichever review dialog fits your situation:

### Workbench — Recovery — Review local and server documents and pending context

- *When it appears*: After a conflict where only your **Engagement details** context fields had pending unapplied edits and both versions fit inside the review limit.
- *What it means*: The server has a newer revision than what your screen showed, while your typed context edits are still waiting in your browser.
- *What to choose*:
  1. Expand **Review local and server documents and pending context** and compare your local copy, the server copy, and your pending context text.
  2. Select **Use reviewed server version** to adopt the server's document.
  3. Your pending context text stays in the form; review it and apply it explicitly with **Apply context edits** (or discard it).

### Workbench — Recovery — Review local and current server state

- *When it appears*: After **Check server session** when local and server states differ (or after an uncertain edit, save, or release once fenced) and the complete review fits within 256 KiB.
- *What it means*: Workbench shows both documents, your pending unsubmitted input, any local save receipt or import analysis, and the server's current session state so nothing is hidden before you choose.
- *What to choose*:
  1. Expand **Review local and current server state** and inspect both documents and pending input.
  2. If an earlier request was uncertain, make sure you selected **Stop earlier session requests** first (otherwise **Use reviewed server state** stays disabled).
  3. Select **Use reviewed server state** and confirm the dialog.
- *What it changes*: Adopts the server document and session state while keeping your unsubmitted form input in this browser so you can review and apply or discard it yourself. Uncertain earlier operations are never retried automatically.

### Workbench — Recovery — Review a large session state

- *When it appears*: When the engagement or session state is too large to display in a single panel (over 256 KiB) and you need to adopt server state, confirm a save, clear evidence, or release the session.
- *What it means*: Workbench splits the complete local and server state into pages inside your browser without sending anything elsewhere. You must open every page before Workbench allows you to adopt the state or proceed with release/confirmation.
- *Steps*:
  1. In **Finish this session**, select **Check server session**.
  2. Expand **Review a large session state**.
  3. Select **Prepare complete review** and wait for the page count to appear (if preparation times out after 10 seconds, try again).
  4. Read Page 1, then select **Next page** repeatedly (use **Previous page** to go back) until every page has been opened.
  5. Once all pages are opened (and recovery is not blocked by an unfenced uncertain request), **Use reviewed server state** enables. Select it and confirm.
  6. To exit without adopting anything, select **Cancel review**.
- *Common use*: If confirming storage or releasing a large engagement fails and asks for a complete review, run **Check server session**, complete all pages in **Review a large session state**, select **Use reviewed server state**, and then retry confirming storage or releasing.

### Workbench — Recovery — Review state that blocks session release

- *What it is for*: Displays temporary server-side session state that blocks replacing a draft, running certain edits, or releasing the session: existing mapping and contract evidence, a pending unconfirmed save, or a staged import analysis.
- *Controls*:
  - **Clear reviewed mapping and contract evidence**: Removes temporary test results from the server session (your mappings and test examples stay untouched; readiness updates to reflect no current test run).
  - **Cancel reviewed pending save**: Cancels an unconfirmed pending save on the server without marking the draft saved.
  - **Cancel reviewed pending import**: Discards a staged import analysis on the server.
- *If the state is too large*: All three buttons stay disabled with a notice asking you to run **Check server session** and complete **Review a large session state** first. Once you review and adopt the large state, the buttons unlock.

## Workbench — Managing Multiple Sessions and Cleanup

A single Workbench launch supports up to *eight* active sessions in memory across all browser tabs.

### Workbench — Sessions — Switch to the other open session

- *What it is for*: Switches this browser tab between your current engagement session and a second ("parked") session opened in the same tab (for example, after choosing **Open as another session** in **Compare an import**).
- *When shown or enabled*: Hidden unless a second session is parked in this tab.
- *What it needs first*: Apply or cancel any open inline row edit first, and confirm if you have an unsaved Meeting intake form.
- *Steps*: Select **Switch to the other open session** near the top of the page.
- *What you see after*: Status reports "Switched sessions; pending edits remain with their original session." Both sessions keep their own drafts, pending edits, and timers. Remember to save and release *both* sessions before closing or stopping Blueprint.

### Workbench — Sessions — Retry unused-session cleanup

- *What it is for*: Retries releasing an older background session slot whose earlier release could not be confirmed, freeing capacity toward the eight-session limit.
- *When shown or enabled*: Hidden during normal use. Appears near the top of the page only if an earlier session cleanup failed.
- *Steps*: Select **Retry unused-session cleanup**.
- *What you see after*: Status reports "Unused sessions released." and the button disappears. If it fails again, retry when the server is responsive, or wait for the 30-minute idle expiry.

## Workbench — Oversized Document Repair

An engagement file must stay under 5 MiB (5,242,880 bytes) when formatted. If an oversized document is opened or an edit triggers oversized document repair, Workbench opens **Review oversized document repair** so you can shorten a long text field safely.

- *What it can repair*: Eight text fields only: **Customer reference**, **Title**, **Purpose**, **Responsible staff role**, **Delivery process**, **Current process**, **Interview notes**, and **Operating notes**. Retained baselines and import originals are never modified by repair.
- *What it needs first*: Replacement text must be strictly shorter than the current field value, at most 20,000 characters, and must not contain session credentials.
- *Steps*:
  1. Under **Review oversized document repair**, inspect the measured formatted byte size and the length of each repairable field.
  2. Choose a field in **Field to repair**.
  3. Type a shorter replacement in **Shorter replacement**.
  4. Select **Preview repair**.
  5. Compare **Current value** and **Proposed value** side by side.
  6. Select **Apply this repair** and confirm the dialog.
- *Cancelling, reopening, or clearing a repair draft*:
  - Select **Cancel repair** to close the panel while keeping your typed replacement text in memory; **Reopen repair draft** then appears so you can resume where you left off.
  - If your repair draft cannot be reopened (for example, if it matched a session credential), **Clear repair draft** appears so you can clear only the repair draft without losing other pending edits.
- *When external repair is needed*: If shortening these eight fields still cannot bring the formatted document under 5 MiB (for example, because retained history or many records make it too large), keep your original file and shorten or split it outside the Workbench (ask Kerry or IT if you need help).
