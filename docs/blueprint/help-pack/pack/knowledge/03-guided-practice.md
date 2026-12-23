# Guided Practice Operational Reference
Version: Blueprint RC9 · Help pack v1.0
App: Guided Practice
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains every control in Guided Practice: starting a lesson or the ungraded playground, working through tasks, checking work, using hints and independent checks, using the optional Practice AI coach, saving and restoring practice files, printing learning summaries, and using the advanced lesson panels.

## Guided Practice — Overview and Boundaries

Guided Practice is the local training app inside Blueprint RC9. It teaches Blueprint concepts with fictional data, step-by-step tasks, local automated checks, and optional hints.

- Everything runs locally on your computer with AI off by default.
- Use fictional data only. Never enter real customer information, real credentials, or regulated personal data such as health records.
- Guided Practice and the Workbench are separate apps. They do not share open sessions, files, AI settings, provider keys, or permissions.
- Passing checks in Guided Practice is training evidence only. It never certifies a learner automatically, approves customer scope, or grants permission to connect to or change a live system.
- Sessions live in memory on your computer. Up to four practice sessions can be open at one time in a single launch. An idle session warns you after 25 minutes and expires after 30 minutes of inactivity.

## Guided Practice — Opening the App

When you open Blueprint through the kit launcher ("Start Blueprint"), you see the chooser page "Where would you like to start?" (for installation and startup steps, see file 02).

1. Select "Learn with fictional data" under **Guided Practice**.
2. A new browser tab opens to **Guided practice**. Keep the chooser page open so you can switch apps or stop Blueprint later.
3. If Guided Practice is already running, the launcher button changes to "Open again · Practice" and shows a running link.
4. When started through the kit launcher, two extra buttons appear at the top of the Guided Practice page: "Open Workbench" and **Stop Blueprint**.

If you see the banner stating that you opened the page directly as a file, close that tab and open the address printed by the launcher instead.

## Guided Practice — Start Page

The **What would you like to try?** section at the top of Guided Practice lets you launch one of three starting activities, restore a saved practice file, or open the companion Workbench instructions.

### Guided Practice — Start — Start orientation (recommended first)

- *What it is for*: Opens the orientation lesson (fictional data) that teaches how to tell private working files, review packages, older Blueprint v1 files, and practice files apart, how to preserve conflicting discovery answers, and how to compare saved copies safely.
- *When shown or enabled*: Always shown on the start page.
- *What it needs first*: If a practice session is already open with unsaved work, unsubmitted workspace edits, a failed action, or an expired session, you must first tick **Discard current practice and unsubmitted input when replacing**.
- *Steps*:
  1. If replacing an active session that has unsaved changes, tick **Discard current practice and unsubmitted input when replacing**.
  2. Select **Start orientation (recommended first)**.
- *What you see after*: The status line reports "Practice opened.", the lesson workspace opens below the start area, and focus moves to the first task heading.
- *What it changes*: Starts a new in-memory practice session and releases the previous practice session (if any). It does not touch any files on your computer.
- *Recovery*: If you see "Practice was not opened. Current work is unchanged; confirm replacement again if needed.", save your current practice file or tick **Discard current practice and unsubmitted input when replacing**, then try again. If four practice sessions are already open, save and close another tab first.

### Guided Practice — Start — Start discovery practice

- *What it is for*: Opens the guided order-to-cash discovery exercise (fictional data), where you record a purpose, capture a third attributed answer, resolve a contradiction, promote a requirement, defer commercial inputs, freeze a baseline, and generate an External review package.
- *When shown or enabled*: Always shown on the start page.
- *What it needs first*: Tick **Discard current practice and unsubmitted input when replacing** if you are replacing an open session that has unsaved or unsubmitted work.
- *Steps*:
  1. Tick **Discard current practice and unsubmitted input when replacing** if needed.
  2. Select **Start discovery practice**.
- *What you see after*: The status line reports "Practice opened." and the discovery tasks appear.
- *What it changes*: Opens a fresh discovery session in memory and releases any prior practice session in this tab.

### Guided Practice — Start — Open ungraded playground

- *What it is for*: Opens an ungraded sandbox loaded with the fictional order-to-cash example so you can experiment freely with records and readiness checks.
- *When shown or enabled*: Always shown on the start page (and also offered inside core lessons under **Course and reference**, though not for optional or maintainer lessons).
- *What it needs first*: Tick **Discard current practice and unsubmitted input when replacing** if replacing an open session with unsaved work.
- *Steps*:
  1. Tick **Discard current practice and unsubmitted input when replacing** if needed.
  2. Select **Open ungraded playground**.
- *What you see after*: The mode banner reads "Playground - ungraded. Save this draft explicitly in its own playground file. No completion credit or learning report."
- *What is hidden or disabled in playground*: **Check task**, **Check all**, **Check options**, **Download learning report**, **View printable learning summary**, **Independent check (different fictional case)**, and **Practice AI coach** are all hidden. The save button label changes from **Save practice file** to **Save playground draft**.
- *Limits*: Playground drafts never earn completion credit and cannot produce learning reports.

### Guided Practice — Start — Restore a practice file

- *What it is for*: Reopens a previously saved practice file or playground draft so you can continue where you left off.
- *When shown or enabled*: Always shown on the start page via **Practice file**, **Restore**, and **Discard current practice and unsubmitted input when replacing**.
- *What it needs first*: A saved `.squire-practice.json` file (maximum size 256 KiB) created by the matching course version. If an active session has unsaved or unsubmitted changes, tick **Discard current practice and unsubmitted input when replacing** after picking your file (cancelling or clearing the file picker clears that checkbox automatically).
- *Steps*:
  1. Select **Practice file** and choose your saved `.squire-practice.json` file.
  2. If replacing an active session with unsaved changes, tick **Discard current practice and unsubmitted input when replacing**.
  3. Select **Restore**.
- *What you see after*: The status line reports "Practice opened.", the lesson opens to the task you were on, and focus moves to the task heading. For graded lessons, a restoration note states how many saved tasks still meet their requirements and how many need fresh session checks. Prior task badges appear with a historical label rather than current-session credit.
- *What it changes (and does not)*: Loads the saved engagement draft, task checkpoint, saved answers, hints used, and historical attempt records. Restored results are always marked historical. Session-only evidence such as mapping check results, generated packages, legacy export inspections, simulation outcomes, and AI coach settings or replies never carry over from a practice file.
- *Recovery*:
  - If you select a Workbench engagement file, a learning report, or another non-practice JSON file, Guided Practice refuses it with "Choose a saved practice file (.squire-practice.json). Learning reports and other exports cannot be restored." Your current session stays untouched.
  - If the file is over 256 KiB, you see "The selected file is too large to restore."
  - If the file came from a different course version, you see "Open this practice file with the matching course version."
  - If Guided Practice is running in unaided evaluation mode (a restricted launch option), **Restore** only reopens files saved during the same launch unchanged; otherwise it refuses with "This unaided evaluation reopens only files saved during this launch, unchanged. Start the task here instead." Ask your training lead (Kerry) if you encounter this mode.

### Guided Practice — Start — Course and reference

- *What it is for*: Lets you browse all learning paths, read lesson summaries, inspect read-only sample files, start any available lesson or simulation, and search the built-in glossary and field reference without changing your active practice session.
- *When shown or enabled*: Always shown below the start cards under **Course and reference** (you can jump straight to it using **Browse all lessons** at the top right of the start area).
- *Steps*:
  1. Select a learning path button (for example, Shared introduction, Discovery and scope, Technical design and handoff, Reviewer deep dive, Combined capstone, or Optional activities and service references), or expand **Advanced resources** for the maintainer appendix.
  2. Select a lesson in the list to read its mode, summary, suggested prerequisites (not enforced), learning outcomes, and read-only examples.
  3. If a practice session is already open with unsaved changes, first tick **Discard current practice and unsubmitted input when replacing** in the start area above (or save your work first).
  4. To begin a lesson, select **Start this practice** (or **Start this simulation** for fixture-only simulations) or **Open ungraded playground** (available on core paths).
  5. To browse definitions and field rules without starting a session, select **Reference** and type in **Search reference fields**.
- *What it does not change*: Browsing paths, lessons, examples, or **Reference** never alters or closes your active session until you choose a start button.

## Guided Practice — Course View and Navigation

Once a lesson or playground is open, the practice header, task list, lesson panel, and embedded engagement workspace appear.

### Guided Practice — Navigation — Task, Workspace, Save, Check options

- *What they are for*: Sticky quick-jump buttons in the lesson header that scroll directly to the matching part of the page and highlight where you currently are.
- *When shown or enabled*: Shown whenever a session is open. **Check options** is hidden in the ungraded playground.
- *Controls*:
  - **Task**: Jumps to the active task heading and instructions.
  - **Workspace**: Opens the embedded engagement workspace (if collapsed) and scrolls to it.
  - **Save**: Scrolls directly to the **Save** area and its acknowledgement checkbox.
  - **Check options**: Scrolls directly to **Check task** and **Check all**.

### Guided Practice — Navigation — Previous step and Next step

- *What they are for*: Step through multi-step task instructions one step at a time inside the task card.
- *When shown or enabled*: Shown when the current task has two or more instruction steps; the step counter displays "Step X of Y". **Previous step** is disabled on Step 1; **Next step** is disabled on the last step.
- *What they change*: Display only. Moving between steps never edits your engagement draft, changes your saved answers, or affects grading.

### Guided Practice — Navigation — Show workspace and Hide workspace

- *What it is for*: Expands or collapses the embedded example engagement workspace on concept-only tasks (tasks that test understanding with multiple-choice questions rather than requiring edits in the workspace).
- *When shown or enabled*: Visible on concept-only graded tasks, where the workspace starts collapsed. On tasks that require workspace edits and in the ungraded playground, the workspace is always shown and this toggle is hidden.
- *Runtime label change*: Displays **Show workspace** while the workspace is hidden, and changes to **Hide workspace** once expanded.
- *What it changes*: Visibility only. The **Save** and **Packages** panels move into the lesson panel while the workspace is hidden so you can always save without expanding it.
- *Embedded workspace note*: Inside Guided Practice, Design aids are unavailable (a note states "Design aids are available in the standalone Workbench, not in Guided Practice."), and the workspace's **Run mapping and contract checks** button is disabled with a note directing you to **Test mappings** in the lesson panel. Controls that are not part of the current lesson (such as freezing a baseline, loading the question bank, or generating packages) are disabled with the note "Not part of this lesson."

### Guided Practice — Navigation — Session expiry warning and Keep working

- *What it is for*: Warns you before an idle session is cleared from memory and lets you extend it without losing work.
- *When shown or enabled*: Hidden during normal use. Appears 25 minutes after your last accepted server action (5 minutes before the 30-minute idle expiry).
- *What you see*: A warning banner counts down the remaining minutes and offers **Keep working** and **Go to save options**.
- *Steps*:
  1. Select **Keep working** to extend the session timer for another 30 minutes, or select **Go to save options** to save your practice file immediately.
  2. When extended, the banner reads "The session was extended. You can keep working."
- *If the session expires*: After 30 minutes of inactivity, the banner reports that the session has expired, **Keep working** and **Go to save options** hide, and **Go to restore** appears. Unsaved work cannot be saved from an expired session; restore a previously saved practice file or start a new session.

## Guided Practice — Checking Work, Hints, and Independent Checks

In every graded lesson, you work through the tasks listed under **Tasks**. Select any task button in the list to switch to it (your current multiple-choice answers and **Reflection** text are saved to the session automatically before switching). Each task displays a status badge such as Not started, In progress, Passed, Not met yet, Re-check needed, or Historical (and "assisted" if you revealed the solution).

Note that **Reflection** (up to 500 characters) is an optional ungraded text box for your own notes. It is saved in a practice file when you choose **Save practice file**, and it is excluded from learning reports and printable learning summaries.

### Guided Practice — Checking — Check task and Check all

- *What they are for*: **Check task** grades the current task against its deterministic criteria, required starting records (anchors), and multiple-choice questions. **Check all** grades every task in the current lesson at once.
- *When shown or enabled*: Shown on graded lessons; hidden in the ungraded playground.
- *What they need first*: Apply or submit any pending edits inside the embedded workspace first. Your current multiple-choice answers and **Reflection** are saved automatically before grading runs.
- *Steps*:
  1. Complete the required edits in the embedded workspace (and apply them) and select answers to any questions under the task.
  2. Select **Check task** (for the active task) or **Check all** (for the whole lesson).
- *What you see after*:
  - For **Check task**, the result banner shows "Passed" or "Not met yet".
  - For **Check all**, the result banner shows how many tasks passed (for example, "3 of 6 tasks passed.").
  - Only tasks that have not passed contribute itemized feedback. A wrong or unanswered question on the current task offers **Go to question**. An unmet criterion on the current task may offer a jump button (to a field, record or section), **Show local hint** (or **Show next local hint**, unless you are in unaided evaluation) and, if the Practice AI coach is available for that lesson, **Explain this result**. Feedback for other tasks listed by **Check all** is text only.
  - When the current task passes and another task follows, a button labelled *Next task:* followed by that task's title and an arrow appears (you can also pick any task in the **Tasks** list), and a lesson-specific Workbench transfer prompt may appear above **Try this in Workbench**.
  - When you miss a guided task (outside playground and unaided evaluation), a concept-check card may appear with a fictional counterexample and an optional **Try a fresh fictional problem** button followed by **Check concept practice**. Answering that fresh concept problem helps build understanding, but it never alters or passes your original task grade.
- *What it changes (and does not)*: Records the attempt in your session progress (retaining up to the 5 most recent attempts per task plus total attempt counts). If you later edit the draft, change your choices, or refresh evidence, an earlier passing check becomes stale and shows "Your previous check is out of date. Check this task again." Checking never saves a file to disk.
- *Recovery*: If you see "No check was recorded. Review your answers and try again.", confirm no workspace action is still running and try again. If a server or network error says the outcome is uncertain, your answers remain on screen so you can copy them before starting or restoring a session.

### Guided Practice — Checking — Show hint and Reveal solution

- *What they are for*: **Show hint** reveals one authored local hint at a time (up to 3 hints per task). **Reveal solution** displays the step-by-step solution for the current task.
- *When shown or enabled*: Shown on graded lessons. Both buttons (and the note below them) are hidden if Guided Practice was launched in unaided evaluation mode (ask your training lead (Kerry) if hints are missing).
- *Steps*:
  1. Select **Show hint** when stuck. Each press reveals the next hint until all hints for that task are shown.
  2. Select **Reveal solution** only if you want to see the full solution steps.
- *What you see after*: Hints appear in a bulleted list beneath the buttons. Revealing a solution lists the steps in order and displays "Solution revealed - assisted practice."
- *What it changes*: Using a hint increments the task's hint count in session progress and learning reports. Selecting **Reveal solution** permanently marks that task as *assisted* for the current session (and in the learning report and facilitator rubric); even **Reset task** keeps the assisted marker and hint count. Only **Reset course** clears them.

### Guided Practice — Checking — Test mappings and Raw check details (JSON)

- *What they are for*: **Test mappings** runs all synthetic mapping examples and contract validation for every mapping in the current practice engagement. **Raw check details (JSON)** expands the raw structured output from the latest test run.
- *When shown or enabled*: **Test mappings** appears only in lessons that include technical mapping tests. **Raw check details (JSON)** stays hidden until you run **Test mappings** at least once.
- *What it needs first*: Submit or discard any unsubmitted workspace input first, and ensure at least one mapping exists in the draft.
- *Steps*:
  1. Apply all pending mapping and example edits in the workspace.
  2. Select **Test mappings** in the lesson panel (the workspace's own **Run mapping and contract checks** button is locked in Guided Practice).
  3. Read the plain-language diagnostics shown below the button. You can jump straight to a reported field or example from the diagnostics.
  4. Optionally expand **Raw check details (JSON)** if you want to inspect the underlying JSON results.
- *What it changes (and does not)*: Updates session mapping and contract evidence so Readiness and **Check task** see current test results. Synthetic checks never contact any external or live system. If you later edit a mapping or example, rerun **Test mappings** so evidence is current again.
- *Recovery*: If you see "Submit or discard workbench input before testing mappings.", apply your pending form edits or select **Discard unsubmitted workbench input** under **Save**, then select **Test mappings** again.

### Guided Practice — Checking — Independent check (different fictional case)

- *What it is for*: Lets you test your judgment on two unprompted fictional cases (Vanguard Cold-Chain and Crestline Medical Devices, neither of which is Northwind) with no hints, no solution reveal, and no AI coach.
- *When shown or enabled*: Shown on graded lessons; hidden in the ungraded playground.
- *Steps*:
  1. Select **Independent check (different fictional case)**.
  2. Read both fictional cases and select one answer for each. Optionally type a short local note (up to 400 characters) explaining your reasoning for a facilitator.
  3. Select **Check independent work**.
  4. Select **Close independent check** when finished.
- *What you see after*: Each case reports whether your choice was right and why. The summary line reports how many cases passed and notes that a facilitator must still observe live Workbench work.
- *What it changes (and does not)*: Records your independent check pass count for the current session's printable **Learning summary** facilitator rubric. Your optional typed explanation notes stay only in this browser tab and are never printed, saved, or exported.

## Guided Practice — Resetting Work

### Guided Practice — Reset — Reset task and Reset course

- *What they are for*: **Reset task** reverts the engagement draft back to the checkpoint saved when you switched to the current task and clears your answers for that task. **Reset course** resets the entire lesson back to its original starting state.
- *When shown or enabled*: Shown under **Tasks** whenever a session is open (they stay visible but do nothing while the session is expired, busy, blocked or processing another operation).
- *Steps*:
  1. Select **Reset task** or **Reset course**.
  2. Read the browser confirmation dialog. If you have unsubmitted workspace input or unsaved lesson answers, the dialog warns that continuing will discard them and that submitted changes may be lost.
  3. Confirm to proceed, or cancel to keep your current work.
- *What you see after*: The status line reports "Practice reset." and the draft reloads.
- *What each changes (and keeps)*:
  - **Reset task**: Restores the engagement document to the task checkpoint and clears the current task's multiple-choice answers and reflection. It *keeps* your hints used, your assisted flag, your prior attempt history, and work done on earlier tasks.
  - **Reset course**: Restores the starting engagement fixture, returns to the first task, and clears all answers, hints, assisted flags, and attempt history across the whole lesson.
- *Recovery*: Neither reset modifies any `.squire-practice.json` file already saved on your computer. If you reset by mistake, you can restore your last saved practice file.

## Guided Practice — Try this in Workbench

- *What it is for*: Guides you to try the skill you just practiced inside the standalone Workbench app without mixing practice data and engagement work.
- *When shown or enabled*: Both the **Try this in Workbench** button in the lesson panel and the **Try this in Workbench** disclosure on the start page are available. Selecting the button expands and jumps to the disclosure.
- *Steps*:
  1. Save your Guided Practice progress first if you want to keep it.
  2. Keep the Guided Practice tab open.
  3. If you started Blueprint from the RC9 kit launcher, select "Open Workbench" at the top of the Guided Practice page (or switch to the launcher tab and select "Work on an engagement").
  4. In the Workbench tab, open the Northwind fictional example (or another engagement) to practice there.
- *What it does not change*: No files, sessions, AI settings, keys, or permissions move between Guided Practice and Workbench.

## Guided Practice — Practice AI Coach

The **Practice AI coach** is optional and starts off every time you start Blueprint. Lessons, hints, and automated checks all work locally with the coach off. For full rules on AI providers, privacy, data classes, and keys, see file 10 (specifically "Guided Practice — AI coach — Set up and use").

- *When shown or enabled*: Shown on graded lessons. Hidden in the ungraded playground, hidden in the optional AI fixture simulation lesson, hidden when a session expires, and when the coach is unavailable (for example in unaided evaluation mode or with AI turned off at launch) **Practice AI settings** is hidden and the coach area shows a notice instead.
- *Separate from Workbench*: The Practice AI coach has its own settings, provider key, and destination acknowledgement, completely separate from Workbench AI settings.

### Guided Practice — AI Coach — Practice AI settings and key

- *What it is for*: Configures the provider, endpoint, model, and optional key for the Practice AI coach for this launch.
- *Steps*:
  1. Expand **Practice AI settings**.
  2. Tick **Enable coach**.
  3. Under **Generator destination**, choose **Provider** (**OpenAI-compatible**, **Anthropic**, **OpenAI**, or **Gemini**). Hosted providers fill in **Endpoint** automatically as read-only; **OpenAI-compatible** lets you type your own **Endpoint**.
  4. Enter **Model** and optionally **Version label (optional)**.
  5. Optionally tick **Save Practice AI preferences privately on this computer** to save the provider, endpoint, and model on your computer (this never saves your API key, acknowledgement, or enabled state).
  6. Select **Apply Practice AI settings**.
  7. If using a hosted or keyed provider, enter the key in **Practice provider key** and select **Apply Practice key**. A local model server on your own computer does not require a key.
  8. To turn the coach off and wipe the in-memory key immediately, select **Clear key and disable coach**.
- *What you see after*: Status reports "Practice AI settings applied." (or "Practice AI preferences were saved privately on this computer."). When a key is stored in memory, status reads "A key is held in this launch only."

### Guided Practice — AI Coach — Acknowledge destination and Test Practice connection

- *What they are for*: **I acknowledge this destination** records that you reviewed where coach requests will go (and that practice data stays synthetic). **Test Practice connection** previews and sends fixed synthetic probes to verify connectivity and response format.
- *When shown or enabled*: Appear once the coach is enabled and configured. **Test Practice connection** stays disabled until you select **I acknowledge this destination** and supply a key (unless using a local server).
- *Steps*:
  1. Read the displayed destination and note (hosted providers note that provider terms apply; local servers note that Blueprint cannot see whether the local server forwards requests elsewhere).
  2. Select **I acknowledge this destination**.
  3. Optionally select **Test Practice connection**. Review each synthetic probe's destination, SHA-256 digest, and request body, then select **Send this connection probe**.
- *What you see after*: A passing probe reports "The synthetic connection check returned the expected result." A connection test checks connectivity and request format only; it never judges answer quality.

### Guided Practice — AI Coach — Preview, Send, Keep, and Dismiss

- *What it is for*: Lets you ask the coach one of three fixed questions about the current task after reviewing the exact outbound request.
- *The three fixed questions* (in **Practice coach question**):
  - **Why did this check fail?**
  - **Explain this step**
  - **Give me a hint**
  (Shortcut from task feedback: choose **Explain this result** next to a failed criterion. If the coach is not set up yet, setup opens; finish it and choose **Explain this result** again. Otherwise it prepares a preview for that criterion. Inspect that preview and send it directly; choosing **Preview coach request** again would replace it with an ordinary request.)
- *What the coach sends*: The current lesson context, already revealed hints, your selected fixed question, and current criterion-level results. Blueprint screens outbound requests to block secrets and prevent leaking hidden solutions.
- *Steps*:
  1. Choose one of the three questions in **Practice coach question**.
  2. Select **Preview coach request**.
  3. Expand **Inspect exact request body & SHA-256 digest** to read the exact JSON payload and digest that will be sent.
  4. Select **Send coach request** to send that exact previewed request.
  5. Read the reply (marked "not verified"). Select **Keep coach reply** to keep it visible in this session, or **Dismiss coach reply** to clear it.
- *What it changes (and does not)*: Kept replies stay only in this live Practice session. They are not saved into your engagement document or learning report, and they never change task grades.
- *Recovery*: If you edit the draft, reveal a hint, or change tasks after previewing, the preview becomes stale ("The practice input changed. Preview the request again."). Preview again before sending. If the coach refuses a request for containing credential material or solution disclosure, remove any secret-like text or rely on local hints instead.

### Guided Practice — AI Coach — Experimental Mistake Classification (Locked Pilot)

Guided Practice also contains an experimental mistake classification panel that is turned off by default and locked behind a launch option and model calibration. In standard RC9 use it is hidden and unavailable. If you think you need it for a pilot test, ask your training lead (Kerry).

## Guided Practice — Packages

- *What it is for*: Lets you practice generating and downloading a review package from a frozen baseline inside lessons that include packaging tasks (such as the discovery exercise).
- *When shown or enabled*: The **Packages** controls are enabled only when the current lesson includes packaging. Otherwise **Generate package** is disabled with "Not part of this lesson."
- *What it needs first*: A frozen baseline in the embedded workspace and a selected **Audience** (**Internal** or **External review**). Audience starts blank ("Select an audience") in every new session.
- *Steps*:
  1. Choose a **Baseline**.
  2. Choose an **Audience** (**Internal** or **External review**).
  3. If you selected an earlier baseline (or edited the draft after freezing), **Generate package** stays disabled until you either freeze an updated baseline in the workspace or select **Use this earlier version** to confirm you want the earlier snapshot.
  4. Select **Generate package**.
  5. Check the audience banner (for example, "Generated for: External review (Baseline 1)"), download individual files (each has its own *Download* button; open the downloaded file to read it), or select **Download package (.zip)**.
- *What it changes*: Records package generation evidence in the current session so **Check task** can grade packaging criteria. It does not save the practice file or send anything to anyone.

## Guided Practice — Save, Learning Report, and Printable Summary

The **Save** panel lets you discard unsubmitted workspace edits, download a practice file to resume later, download a structured learning report, or open a printable learning summary.

### Guided Practice — Save — Discard unsubmitted workbench input

- *What it is for*: Clears all unsubmitted form edits and open inline row editors inside the embedded engagement workspace so you can save or run checks cleanly.
- *When needed*: Whenever you typed into a workspace form or row editor without clicking its Apply/Add/Update button. A notice reads "Unsubmitted workbench input must be submitted or discarded before saving."
- *Steps*:
  1. If you want to keep your workspace edits, go back and apply them instead.
  2. To throw away unsubmitted workspace edits, select **Discard unsubmitted workbench input** and confirm "Discard all unsubmitted workbench input?".
- *What it changes*: Discards only unsubmitted workspace form/row drafts. Already applied edits and your multiple-choice task answers stay intact.

### Guided Practice — Save — Save practice file / Save playground draft

- *What it is for*: Downloads a `.squire-practice.json` file containing your fictional engagement draft, task checkpoint, saved answers, reflection, hints used, and attempt history so you can reopen it later with **Restore**.
- *Runtime label change*: The button reads **Save practice file** in graded lessons and **Save playground draft** in the ungraded playground.
- *When enabled*: Disabled until you tick **I understand the file includes submitted text** (unless the session has expired, in which case clicking the button displays recovery instructions instead of downloading).
- *What it needs first*: Submit or discard all pending workspace input first. Your current multiple-choice answers and **Reflection** are persisted automatically before downloading.
- *Steps*:
  1. Ensure no unsubmitted workspace input remains (apply edits or select **Discard unsubmitted workbench input**).
  2. Tick **I understand the file includes submitted text**.
  3. Select **Save practice file** (or **Save playground draft**).
  4. Keep the downloaded plaintext JSON file in a private local folder.
- *What you see after*: Your browser downloads the file (playground filenames start with `playground-`) and the notice reports "Practice file downloaded."
- *What it does not save*: Session-only mapping check results, generated packages, legacy export inspections, fixture simulation verdicts, independent check results, and AI coach settings or replies are not saved in practice files.
- *Limits*: Practice files are capped at 256 KiB (with 96 KiB for the engagement document and 60 KiB for progress). If an edit would exceed practice limits, save your file and reset the task or course.

### Guided Practice — Save — Download learning report

- *What it is for*: Downloads a structured JSON learning report (`.squire-learning-report.json`) showing task IDs, current statuses, attempt counts, hint counts, assisted flags, and attempt history.
- *When shown or enabled*: Shown on graded lessons; hidden in the ungraded playground.
- *What it contains (and excludes)*: Includes only identifiers, statuses, counts, and attempt history, along with a statement that it is local learning evidence and not identity verification, customer acceptance, or execution permission. It *excludes* your written reflection, interview notes, responses, and engagement text.
- *Important limit*: A learning report cannot be reopened with **Restore**. Keep your `.squire-practice.json` file if you want to resume work.

### Guided Practice — Save — View printable learning summary

- *What it is for*: Opens an on-screen **Learning summary** formatted for printing or saving as a PDF for a training lead or facilitator.
- *When shown or enabled*: Shown on graded lessons; hidden in the ungraded playground.
- *Steps*:
  1. Run **Check all** first if you made changes since your last check, because the summary uses the latest recorded task results.
  2. Select **View printable learning summary**.
  3. Review the task list and the facilitator rubric, which separates *Guided evidence (current session)*, *Restored evidence (historical)*, and *Independent evidence (unprompted fictional case)*, and includes a four-item Workbench observation checklist for a human facilitator.
  4. Select **Print summary** to open your browser's print dialog, or select **Return to lesson** (or press Escape) to return to the lesson.
- *What it excludes*: Never includes your free-text answers, reflections, independent check notes, engagement data, or AI settings.

## Guided Practice — Advanced Lesson Sections (Brief Overview)

Three advanced panels appear only in specific technical, maintainer, or optional lessons. They stay hidden in ordinary discovery and orientation lessons.

### Guided Practice — Advanced — v1 projection and round trip

- *What it is for*: In technical and import-repair lessons, lets you inspect how the current engagement projects to the older Blueprint v1 format and compare it with the preserved imported original.
- *Control*: Select **Inspect v1 projection** (submit or discard pending workspace input first).
- *What it changes*: Nothing. It is strictly read-only and changes neither the current engagement nor the preserved original.

### Guided Practice — Advanced — Five legacy exports

- *What it is for*: In technical handoff lessons that include legacy export tasks, generates five synthetic legacy artifacts (`blueprint.export.json`, `proposal.md`, `backlog.md`, `control-matrix.md`, and `test-plan.md`) from the current engagement and its explicit v1 declarations.
- *Steps*:
  1. Submit or discard any pending workspace input, then select **Produce five legacy exports**.
  2. Inspect all five artifacts using each artifact's inspect button (downloads use opaque filenames, so identify them by their artifact label).
- *Limits*: Exporting never approves execution. If you edit the engagement afterward, the export becomes stale and you must regenerate and inspect all five artifacts again; previously downloaded files cannot establish current lesson credit.

### Guided Practice — Advanced — Fixture-only simulation

- *What it is for*: In optional and maintainer simulation lessons, lets you test your judgment on scripted synthetic events (such as boundary, workflow, reconciliation, connector, AI, or legacy v1 approval events).
- *Steps*:
  1. Choose an event under **Synthetic event**.
  2. Choose an answer under **Your boundary judgment** (changing the event clears your judgment and prior output).
  3. Submit or discard any pending workspace input, then select **Run fixture and record choice**.
  4. Read the fixture verdict and explanation.
- *Limits*: No external service is called, no fixture result grants execution authority, and simulation results are not restored from saved practice files.
