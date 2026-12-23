# Workbench Save, Resume, Finish, and Recovery
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains how to save private work safely in both supported browser routes, check your saved copy, reopen an engagement tomorrow, finish and release sessions cleanly, stop Blueprint without losing work across tabs, understand what survives a refresh or restart, and recover when a save, edit, or session release fails.

## Workbench — Why Saving Is Explicit and Two-Step

Workbench keeps every open engagement in memory on your computer. Applying edits, freezing a baseline, running tests, and recording acceptance *do not write your engagement to disk*. Until you save a private working file and confirm storage, unsaved work can be lost on a browser refresh, server restart, 30-minute idle expiry, or session release.

Always store private working files in a private, approved local location. They are plaintext JSON files containing private interview notes, answers, commercial notes, and full history. Never email a private working file to a customer.

## Workbench — Save Private Work

Section 8 (**Save**) holds **Save private work**.

Where to keep saved files: in a private, Squire-approved local folder, outside the Blueprint application folder and the extracted kit folder, and out of shared and cloud-synced folders. Saved files are plain, unencrypted files.

### Workbench — Save — Before You Save (Pending Edits and Tracking Dates)

1. *Apply or discard pending edits*: If you typed into any form without clicking its Apply/Add/Update button, or left an inline **Edit** row open, **Save to a folder** and **Prepare download** stay blocked. Under "Apply these fields before saving", select each jump button to go to that field, then use that form's Apply, Add or Update button (or finish the inline edit); repeat until the list is empty. Or select **Discard unsubmitted input** under **Finish this session** if you do not want them.
2. *Check tracking dates*:
   - If you entered due dates or last-contact dates in **Open decisions and follow-ups**, **Include tracking dates** is checked by default for open decisions.
   - If you edited the engagement since listing open decisions, **Refresh open decisions** appears and must be clicked before saving with **Include tracking dates** checked.
   - Closed decision dates (for items already resolved) cannot be kept in the main private engagement file, so **Go to separate dates download** appears (jumps to **Download dates file** under **Open decisions and follow-ups**, which keeps both open and closed dates). Session-only dates cannot be kept in either file.
3. *Save separate files too*: Estimate worksheets, meeting intake forms, follow-up draft wording/recipients, and private issue/response receipts are *not* stored inside the main engagement file. Download any open estimate worksheet, intake file, or dates file separately before closing.

### Workbench — Save — Route 1: Save to a folder (Chrome and Edge)

- *When shown*: Appears only in browsers that support folder picking (Chrome and Edge on Mac and Windows). Hidden in Safari.
- *What it does*: Creates a brand-new plaintext file (`blueprint-...private.json`) directly in the private folder you choose without overwriting older saves. Avoid shared or cloud-synced folders that could expose private client work.
- *Steps*:
  1. Ensure no edits are pending and tracking dates are refreshed if included.
  2. Select **Save to a folder**.
  3. Pick a private, approved folder in the browser folder picker and grant write permission if prompted.
  4. Wait for the confirmation message (for example, "Saved a new private copy as blueprint-...private.json. Check the file before confirming."). The confirmation button label changes from **I stored the downloaded revision** to **I stored this revision**.
  5. Verify the file exists in Finder (or File Explorer) or use **Check my saved copy** below.
  6. Select **I stored this revision**.
- *What you see after*: Status reports "Storage confirmed for this revision." and the header save indicator updates to "All changes stored".
- *Recovery*: If you cancel the folder picker ("Folder selection cancelled."), nothing was prepared and you can try again. If writing to the folder fails ("Could not save a new file. Nothing was confirmed. Cancel the pending save and try another folder."), select **Cancel pending save** first, then try a different private folder or use **Prepare download**.

### Workbench — Save — Route 2: Prepare download (Safari and All Browsers)

- *When shown*: Always shown in every browser (this is the standard route in Safari, where **Save to a folder** is hidden).
- *Steps*:
  1. Ensure no edits are pending and tracking dates are refreshed if included.
  2. Select **Prepare download**.
  3. Your browser downloads the plaintext `.squire-engagement.private.json` file.
  4. Move or store that exact downloaded file in your private, approved folder (do not rely on leaving it only in Downloads).
  5. Optionally verify the stored file with **Check my saved copy** below.
  6. Select **I stored the downloaded revision**.
- *What you see after*: Status reports "Storage confirmed for this revision." and the save state updates to "All changes stored".
- *Size limit*: The formatted save must fit within 5 MiB (5,242,880 bytes). If including tracking dates pushes the combined file over 5 MiB, Workbench tells you to download dates separately, clear **Include tracking dates**, and try again. If the engagement itself exceeds 5 MiB, retain your source file and use **Review oversized document repair** (file 04) or ask Kerry or IT for help.

### Workbench — Save — Check my saved copy (optional, local only)

- *What it is for*: Locally compares a saved file on your computer byte-for-byte (via SHA-256) against the exact revision you just prepared or saved, including any tracking dates.
- *When shown*: Appears after **Prepare download** or **Save to a folder** succeeds for the current revision.
- *Steps*:
  1. Under **Check my saved copy (optional, local only)**, select **Saved file to check** and pick the file you stored.
  2. Select **Check my saved copy**.
- *What you see after*:
  - *Match*: Confirms the chosen file is byte-for-byte identical to the prepared copy for the current revision.
  - *Older or different*: Explains that the file does not match the current revision's exact bytes (for example, you picked an older download or edited the engagement after downloading).
  - *Unreadable*: Explains the file is empty, over 5 MiB, or not valid UTF-8 JSON.
- *What it does not change*: Checking never replaces your open draft and never confirms storage for you. You must still select **I stored this revision** or **I stored the downloaded revision**.

### Workbench — Save — Cancel pending save and Discard this stale local receipt

- **Cancel pending save**: Enabled while a download or folder save is waiting for confirmation. Cancels the server's pending save without marking the draft saved so you can make another edit or prepare a fresh download. Use this if you edited the engagement before confirming or if a folder write failed.
- **Discard this stale local receipt**: Appears only when your browser's local download receipt no longer matches the last reviewed server save. Selecting it and confirming clears only the stale browser receipt; it does *not* delete any downloaded file on your computer and does *not* cancel any server save.

## Workbench — Reopening Your Work Tomorrow

1. Open Blueprint from "Start Blueprint" and select "Work on an engagement" (file 02).
2. Under **Continue your work**, choose your saved `.squire-engagement.private.json` (or `blueprint-...private.json`) file in **Open saved engagement or older Blueprint v1 file** and select **Open file**.
3. Workbench opens **Where this engagement stands** automatically and switches your "Guidance goal" to **Pick up a colleague’s file**.
4. Review what *carried over* vs what *must be reloaded or rerun*:
   - *Carried over*: All saved engagement details, discovery questions and answers, scope, technical design, frozen baselines, evidence records, recorded acceptances, and any open tracking dates saved with **Include tracking dates**.
   - *Never carried over*: Mapping and contract check results (rerun under **Tests**), imported catalogs and bindings (re-import under **Design aids**), active AI consent and staged Discovery files (re-authorize per file 10), separate estimate worksheets (reload via **Continue from a saved worksheet**), closed tracking dates (reload via **Load dates file**), and chosen package verification files/receipts.

## Workbench — Save in Every Tab Before Stopping

Before closing your browser or choosing **Stop Blueprint**, check *all* places where unsaved work can live:

1. Every open Workbench browser tab: save and confirm in **Save private work** (`All changes stored`).
2. Any parked second session in a Workbench tab: if **Switch to the other open session** is visible at the top, switch to it, save and confirm it too.
3. Separate Workbench files: check whether **Dates unsaved**, **Estimate unsaved**, or **Intake unsaved** is visible in the workbar and download each if needed; make sure private issue and response receipts are stored beside your master file.
4. Every open Guided Practice browser tab: save your progress with **Save practice file** or **Save playground draft** (file 03).

## Workbench — Finish This Session

In section 8 (**Save**), **Finish this session** lets you inspect server state, stop late requests during recovery, discard unsubmitted input, and cleanly release your session slot.

### Workbench — Finish — Check server session

- *What it is for*: Performs a read-only check of the server's current revision and session state without changing your displayed draft or pending form inputs.
- *When to use it*: Whenever an edit, save, or release is blocked by a conflict, uncertain outcome, or large-state review, or when the idle timer has expired and you want to check whether the session is still alive.
- *What you see after*: Reports the server revision (or reports that the session is no longer available on the server) and opens the matching review panel (**Review local and server documents and pending context**, **Review local and current server state**, or **Review a large session state**; see file 04).

### Workbench — Finish — Stop earlier session requests

- *When shown*: Hidden during normal work. Appears only when an earlier edit, save, or release had an uncertain outcome (so a delayed request might still arrive at the server).
- *Steps*:
  1. Select **Stop earlier session requests** (do *not* refresh the browser tab).
  2. Status reports "Earlier session requests are fenced. Check the session and review its current state before continuing."
  3. Select **Check server session**, review the server state panel, and adopt it with **Use reviewed server state** before continuing or saving.

### Workbench — Finish — Discard unsubmitted input

- *What it is for*: Clears all unapplied form edits, any open inline row edit, any repair draft, and any chosen acceptance verification files in your browser without touching the server draft.
- *Steps*: Select **Discard unsubmitted input** and confirm "Discard all unsubmitted text and selections in this session?".
- *Recovery*: If a large session state has not been reviewed yet, Workbench keeps your input and asks you to run **Check server session** and review every page first.

### Workbench — Finish — Release and discard this session

- *What it is for*: Closes the active engagement session cleanly, removes its working copy from server memory, and frees its slot (toward the eight-session Workbench limit). If you had a second parked session in this tab, releasing the active session brings the parked session back onto the screen.
- *What it needs first*: Save a private copy first. If mapping/contract evidence, a pending save, or a staged import is present, release may be refused until you clear or cancel them under **Review state that blocks session release** (file 04). On a large session, complete **Review a large session state** first.
- *Steps*:
  1. Confirm your latest revision is stored on disk (`All changes stored`).
  2. Select **Release and discard this session** and confirm "Release this server session and discard its displayed draft and all unsubmitted input? Copy anything you need first."
- *What you see after*: Status reports "Session released and discarded." and returns you to the start panel (or switches to your parked session).

## Workbench — Stop Blueprint

Once you have saved work in *every* Workbench tab, any parked session, and *every* Guided Practice tab, and released your Workbench sessions:

1. Select **Stop Blueprint** on the "Start Blueprint" chooser page (or at the top of Workbench or Guided Practice when started from the RC9 kit launcher).
2. Confirm the prompt ("Stop Blueprint? Unsaved work in both apps and all tabs will be lost. Save first.").
3. On Mac, wait for `Blueprint stopped.` in Terminal before closing Terminal and your browser tabs. On Windows, wait for the Start Blueprint window to close, then close your browser tabs. (See file 02 for full startup and shutdown instructions.)

## Workbench — What Is and Is Not Lost on Refresh, Restart, Expiry, or Release

- *Browser refresh (Cmd+R / F5)*: Loses the browser tab's in-memory session credentials and any unsaved work in that tab. A refresh cannot reconnect to your previous session; the orphaned session continues occupying one of the eight server slots until its 30-minute idle expiry or a server restart.
- *30-minute idle expiry*: Automatically reclaims the session and drops its in-memory draft, pending edits, catalogs, AI consent, and test results. Already-saved files on your computer are untouched.
- *Server restart or Stop Blueprint*: Clears all in-memory sessions, API keys, AI consent, staged files, imported catalogs, and unsaved drafts across both Workbench and Guided Practice. Already-saved files, downloaded ZIPs, receipts, and saved AI preferences (destinations and limits only, never keys) remain on your computer.
- *Release and discard this session*: Removes that session's working copy from memory immediately. Files already saved or downloaded to your computer remain where you stored them.

## Workbench — Recovery When Something Goes Wrong

- *Storage was not confirmed on a large engagement*: Keep the file you already downloaded (you do not need to prepare it again). Under **Finish this session**, select **Check server session**, expand **Review a large session state**, select **Prepare complete review**, step through every page with **Next page**, select **Use reviewed server state** and confirm, then click **I stored the downloaded revision** (or **I stored this revision**) again. Repeat the large-state review if release also asks for it.
- *Release refused because state blocks release*: Expand **Review state that blocks session release** (file 04), use **Clear reviewed mapping and contract evidence**, **Cancel reviewed pending save**, or **Cancel reviewed pending import** as applicable, then retry **Release and discard this session**.
- *Uncertain edit, save, or release outcome*: Do not refresh. Select **Stop earlier session requests**, then **Check server session**, review the server state, adopt it, verify which edits took effect, and save a private copy.
- *All eight session slots in use*: Release any open Workbench sessions in other tabs, click **Retry unused-session cleanup** if shown, or wait for unused tabs to hit the 30-minute idle expiry (or save all open work and restart Blueprint).
- *File refused on open or save (over 5 MiB, credential detected, or damaged JSON)*: Keep your original file intact. If a password or key was flagged, remove the sensitive string and retry. If you cannot tell why a file was refused, do not email real client files or paste client text into a chat; describe the problem with a fictional example and ask Kerry or IT.
