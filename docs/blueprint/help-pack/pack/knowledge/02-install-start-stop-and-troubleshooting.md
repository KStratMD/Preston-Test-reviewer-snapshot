# Installing, starting, stopping and troubleshooting Blueprint RC9

Version: Blueprint RC9 · Help pack v1.0
App: Both (the offline kit and its launcher)
Authority: operational reference. For installing, starting, switching apps and stopping, this file wins over every other file except the privacy and safety rules.

This file covers the Windows and Mac kits for RC9: getting the kit, opening it the first time, the chooser page, switching between Guided Practice and the Workbench, stopping safely, and what to do when something goes wrong. It is written from the RC9 kit guides (START-HERE.txt and IT-AND-FALLBACK.txt) and the kit's launcher.

## Install — What the kit is and what you need

- RC9 comes as one ZIP for Windows and one for Mac. Each kit holds both apps: Guided Practice and the Workbench.
- Each kit includes its own copy of Node.js (version 22.23.1), so there is nothing else to install and you do not need administrator access.
- The Mac kit works on macOS 11 or later, on Apple silicon and Intel Macs. M-series Macs (M1 to M5) are Apple silicon; the kit already contains the right Node.js for them. Use a Mac that still gets security updates.
- RC9 is a private pilot for single-user laptops only. Do not run it on a shared machine, a terminal server, Citrix or a shared lab computer: another user on the same machine could control the apps.
- The Mac kit's own guide says it was *built, not yet tested on a Mac*. Use fictional data only.
- RC9 installs into its own folder and does not touch an earlier kit such as RC8. Never mix files from two kit versions.
- The optional offline lessons come separately as blueprint-tutorials-rc9.zip. Neither app needs them.

## Install — Check the download first

The kit is not signed with an Apple or Microsoft developer certificate, so check that your copy is the one Kerry (your training lead) sent before you open it.

1. Ask Kerry for the ZIP's SHA-256 fingerprint through a separate channel (for example, in an email rather than in the same Drive folder).
2. Check the downloaded ZIP's whole fingerprint against it before opening the ZIP. The kit's START-HERE.txt explains the check; if you are not comfortable doing it, ask Kerry or IT to help. This applies on Mac and Windows.
3. If the fingerprints differ, stop and tell Kerry. Do not open that copy; ask for a fresh copy.

(This help pack does not give Terminal or command-line steps. For the fingerprint check, use START-HERE.txt or ask Kerry or IT.)

## Install — Mac — Open the kit the first time

1. Double-click the verified ZIP in **Finder**. Open the folder squire-preston-pilot-rc9-mac and keep all its files together.
2. **Control-click** (or right-click) **Start Blueprint.command** and choose **Open**, then **Open** again if offered.
3. On macOS 15 and later you may only see **Done** or **Move to Trash**. Choose **Done**. Then open **System Settings > Privacy & Security**, scroll down to Security, choose **Open Anyway** next to Start Blueprint.command, and confirm with your Mac password. (On older Macs this is under System Preferences > Security & Privacy > General.) The **Open Anyway** button only shows for about an hour after the warning; if it is gone, try opening the file again first.
4. macOS may ask the same question about node-arm64 or node-x64 (the bundled Node.js for your chip). Handle it the same way.
5. A **Terminal** window opens and stays open while Blueprint runs. The first start shows *Unpacking Blueprint. This may take a minute...* and then your browser opens the chooser page.

Whether to allow an unsigned kit on a work laptop is your decision and your organization's policy. If policy blocks it, or macOS says the file is damaged or is malware, stop and ask IT. Do not look for a way around the block.

The Mac app always unpacks its files into a folder named Squire Blueprint rc9 in your Library's Application Support folder. That is the app's folder, not a place for your work. Keep your saved engagement files somewhere else that Squire approves.

## Install — Windows — Open the kit the first time

1. Right-click the verified ZIP and choose **Extract All**. Open the extracted folder squire-preston-pilot-rc9 and keep all its files together.
2. Double-click **Start Blueprint.cmd**. One Start Blueprint window opens; keep it open while you use Blueprint.
3. Your browser opens the chooser page. If Windows or your organization blocks the start, stop and ask IT.
4. Until you have made a choice, the chooser page also asks *Add shortcuts for this account?* (desktop and Start menu). Choose **Add shortcuts** or **No thanks**. Decline if you might move the kit folder later. (The Mac kit does not offer shortcuts.)

If the kit is in OneDrive, a network folder or a very long path, the launcher uses a private local folder instead. If Windows still cannot run it, extract the kit again to a short local folder such as one directly under your user folder.

## Start — The chooser page (Where would you like to start?)

The browser opens a page titled *Where would you like to start?* with two choices:

- **Learn with fictional data** opens Guided Practice. Start with orientation if this is your first visit.
- **Work on an engagement** opens the Workbench. Try the Northwind example (a fictional company) or open your own private copy.

The page also shows *Where is Blueprint installed?* (the local app folder) and **Learning Hub · Find the tutorials**, which you can expand for instructions on getting the separate tutorials ZIP (ask your training lead for it). Keep the chooser page open: it is where you switch apps and where you stop Blueprint. Each app opens in its own browser tab.

Once an app is running, its button changes to *Open again · Workbench* or *Open again · Practice*, and the card shows *Running ·* followed by the app's local address. The address is a link you can use if the app's tab was closed.

## Start — If the browser does not open

- **Mac:** copy the full address that starts with http://127.0.0.1 from the **Terminal** window and paste it into **Safari** or **Chrome**.
- **Windows:** copy the address shown in the Start Blueprint window into **Edge** or **Chrome**.
- Each app gets its own address, and the address changes every time Blueprint starts. Never reuse an address from an earlier run.
- **Chrome** and **Edge** support **Save to a folder** in the Workbench. **Safari** does not; in Safari use **Prepare download** instead (see file 09).

## Start — Switching between Guided Practice and the Workbench

- When Blueprint runs from the kit, the top of the Workbench shows **Open Guided Practice** and **Stop Blueprint**, and the top of Guided Practice shows **Open Workbench** and **Stop Blueprint**.
- **Open Guided Practice** or **Open Workbench** opens the other app in a new tab. Keep your original tab open: unsaved work lives in that tab, and nothing moves between the apps (no work, no permissions, no AI settings).
- Opening an app again opens a new tab. Keep working in the original tab to keep your unsaved input.
- Starting the kit a second time while it is running takes you back to the running chooser page (*Blueprint is already open. Use the original window.*).

## Stop — Stop Blueprint safely

Stopping ends both apps and every tab. Anything you have not saved is lost.

1. Save first, in every tab: in the Workbench use the Save section (file 09); in Guided Practice use **Save practice file** (or **Save playground draft** in the playground; file 03).
2. Choose **Stop Blueprint** on the chooser page, or at the top of either app.
3. Confirm the question *Stop Blueprint? Unsaved work in both apps and all tabs will be lost. Save first.* (from an app, the wording is *Stop both Blueprint apps? Unsaved work in all tabs will be lost. Save first.*).
4. **Mac:** wait until **Terminal** shows *Blueprint stopped.* before closing the Terminal window. **Windows:** wait for the Start Blueprint window to close.
5. Close the Blueprint browser tabs.

Stopping also turns AI off. AI is off again the next time you start Blueprint, and any AI key you typed is gone (keys are kept only in memory).

## Troubleshooting — Messages from the launcher and what to do

| You see | What it means | What to do |
|---|---|---|
| *Do not use this kit. The files could not be verified. Ask your training lead.* | The kit's files failed their integrity check. | Stop. Get a fresh, verified copy of the kit from Kerry. Do not try to repair it yourself. |
| *Blueprint is already open. Use the original window.* | Blueprint is already running. | Use the chooser page or app tabs that are already open. |
| *Save your work and close the other Blueprint window before trying again. The app needs repair.* | Another Blueprint window is running while the app needs a repair. | Save your work, stop the other Blueprint window, then start again. |
| *An unfinished unpack folder was left alone. Ask IT before removing it.* | An earlier unpack did not finish. | Leave that folder alone and ask IT. |
| *Check that the folder is available offline and writable. Check permissions and free disk space.* | The kit or app folder cannot be written. | Move the kit to local storage (not iCloud, OneDrive or a network drive), check free space, or ask IT. |
| *Start Blueprint is unavailable. Check the launcher window.* | The chooser page lost contact with the launcher. | Look at the Terminal (Mac) or Start Blueprint window (Windows) for its message. |
| macOS or Windows blocks the file, or says it is damaged or malware | Security policy or a damaged copy. | Stop and ask IT. Do not override it with Terminal commands or settings changes. |

## Troubleshooting — Other common problems

- *Nothing happens when I open Start Blueprint.command or Start Blueprint.cmd.* Check that you extracted the whole ZIP and kept all files together. On a Mac, start from a private local folder if iCloud, **Downloads** or a network volume blocks it.
- *I lost my place after closing a tab.* Unsaved work lives only in the open tab and the running session. Reopen your last saved file with **Open file** (file 09).
- *I want to go back to an earlier kit.* Save your private files somewhere else, stop Blueprint, and open the earlier verified kit from its own separate folder. Ask IT if you are unsure.
- *Can I run commands from the kit's IT-AND-FALLBACK.txt?* Those manual steps are for IT or experienced staff, only with approval, and never to get around a failed check. Ask Kerry or IT instead.

## Install — The optional offline lessons (Learning Hub)

1. Check blueprint-tutorials-rc9.zip against the fingerprint Kerry gives you.
2. Extract it into its own folder and open index.html in your browser.
3. It contains the Learning Hub pages and all its videos, so you can watch them without being online. Neither app needs it.
