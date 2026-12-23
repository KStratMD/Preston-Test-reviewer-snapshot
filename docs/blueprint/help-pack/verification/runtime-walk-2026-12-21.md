# RC9 runtime walk, 2026-12-21

A copy of the RC9 Windows kit was started on a Windows 11 laptop (launcher with its browser-opening step turned off) and driven in a separate browser. Only the built-in Northwind example and Guided Practice were used. These notes record what the screens showed, to check the help pack against the running app.

## Workbench

- chooser after start: "Open again · Workbench" + "Running · http://127.0.0.1:PORT/"
- Workbench header: Open Guided Practice / Stop Blueprint; banner "Running locally on this computer. AI is off."
- Northwind opened: "Northwind synthetic example opened."; header "Revision 1 · Built-in example · unsaved", "Not stored yet", "About 30 min left", Keep working, Go to save options; section nav "1 Engagement ... 9 Packages" works as tabs (one section shown at a time)
- Purpose apply: "Context applied. The engagement is unsaved."; Revision 2; Business review ready Blocked -> Met
- Save: in this browser Save to a folder hidden; Prepare download -> "Download prepared · confirm it's stored" (header), "Download requested. 0 dates included · 0 omitted."; I stored the downloaded revision -> "Storage confirmed for this revision.", header "Revision 2 · saved", "All changes stored"; tab title bullet disappears
- Freeze baseline (Delivery > Freeze a version) -> "Baseline frozen. The engagement is unsaved." new revision 3; reminder "You froze a baseline. It is only in this session until you save..."
- Packages: Baseline for package, Package audience (Internal / External review), Generate package -> "Generated for: External review · Check before sharing (Baseline 1)", "Package generated. Review all five files before sharing."; buttons get audience suffix: "Download displayed artifact · External review", "Download package (.zip) · External review"
- What the recipient sees -> "External review · Read-only recipient preview", Exit recipient view; left panel "What you are being asked to review"
- AI settings: saved preferences loaded (OpenAI-compatible, http://127.0.0.1:1234/v1, qwen/qwen4-35b-a3b); Apply -> "AI settings applied.", banner "AI is enabled. Review and approve what the host sends.", setup hint "Settings applied for this launch..."; AI consent appears; key form "Key absent"; Verification help and Engagement Q&A panels appear
- Consent recipient: "Approved requests go to 127.0.0.1:1234 on this computer. Blueprint cannot observe forwarding by this server." + three restriction selects (Not yet determined / No restriction / Restricted)

## Guided Practice

- Start page: "What would you like to try?" with Start orientation (recommended first), Start discovery practice, Open ungraded playground; Practice file + Restore; Open Workbench / Stop Blueprint at the top.
- Start orientation -> "Practice opened."; lesson task "Four kinds of file", "Step 1 of 4", Previous step / Next step, Show workspace.
- Check task with no answers -> task status "Not met yet" and one line per unmet criterion, each with Go to question.
- Show hint -> the hint text appears in the lesson panel.
- Save: Save practice file is disabled until "I understand the file includes submitted text" is ticked; then Save practice file -> "Practice file downloaded."
- Coach: "Coach is off. Lessons and checks run locally."; Practice AI settings lists OpenAI-compatible, Anthropic, OpenAI, Gemini.

## Stop

- Chooser Stop Blueprint asks "Stop Blueprint? Unsaved work in both apps and all tabs will be lost. Save first." (the test browser could not show the dialog, so it was answered Yes by script).
- The chooser then shows: On Mac, wait for "Blueprint stopped." in Terminal. On Windows, wait for the Start Blueprint window to close. Then close these tabs.
- The launcher printed "Blueprint stopped." and exited with code 0.

## Not walked

Mac kit (no Mac available), Save to a folder (not offered by the test browser), sending an AI request (no model was running), Discovery intake, mapping and tests.
