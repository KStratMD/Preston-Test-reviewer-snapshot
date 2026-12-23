# Astra 6.3 code review of the help pack, round 2 (2026-12-21)

Check of the round-1 fixes. The four remaining wording issues and one new one were fixed as written in the table.

| Finding | Status | Evidence (file:line) | Exact fix if not fixed |
|---|---|---|---|
| F01 | FIXED | 01:51, 04:17, 10:33,106, 11:15,567, ASSISTANT-INSTRUCTIONS.md:17, 00-READ-ME-FIRST.md:33 ↔ both kit launchers:12 | — |
| F02 | FIXED | 10:19,72 ↔ workbench/ui/index.html:100 | — |
| F03 | FIXED | 10:21 ↔ workbench/ui/ai.js:276,2490–2495 | — |
| F04 | FIXED | 03:152 ↔ practice/ui/practice.js:907–927 | — |
| F05 | FIXED | 02:43–44 ↔ kit-launcher-windows.cjs:192,281–284 | — |
| F06 | FIXED | 02:55 ↔ both kit launchers:12 | — |
| F07 | STILL WRONG | 03:151 ↔ practice/ui/practice.js:1112–1117,1154–1178 | Replace the first two sentences with “Only tasks that have not passed contribute itemized feedback. A wrong or unanswered question on the current task offers **Go to question**.” Change the final sentence to “Feedback for other tasks listed by **Check all** is text only.” |
| F08 | FIXED | 03:257 ↔ practice/ui/coach.js:245–249,342–384 | — |
| F09 | FIXED | 04:142 ↔ workbench/ui/app.js:442,958–973 | — |
| F10 | FIXED | 06:211 ↔ workbench/api.ts:781–790, design/testReview.ts:33–36 | — |
| F11 | FIXED | 06:246 ↔ workbench/api.ts:772–775, design/testReview.ts:30–35 | — |
| F12 | FIXED | 08:197, 11:517 ↔ workbench/ui/materials.js:172–181,193–210 | — |
| F13 | FIXED | 08:217, 11:531 ↔ workbench/ui/lifecycle.js:1200,1366–1371, app.js:1034,1956 | — |
| F14 | FIXED | 08:216, 11:531,534 ↔ workbench/ui/app.js:1933–1952 | — |
| F15 | FIXED | 09:20 ↔ workbench/ui/app.js:664–670,703–708 | — |
| F16 | STILL WRONG | 10:26 ↔ workbench/ui/ai.js:272,2305–2313,2610–2615,2973–3000,3360–3373 | Replace the task-availability explanation with “Discovery intake requires AI and an eligible engagement. Verification help and Engagement Q&A also require a generator. Live mapping suggestions additionally requires confirmed bindings and an active mapping with both objects bound. Missing panels alone do not establish engagement ineligibility. The consent form is hidden when engagement identifiers are ineligible.” |
| F17 | FIXED | 10:61–62 ↔ workbench/ui/ai.js:247–254,321–328,3867–3872 | — |
| F18 | STILL WRONG | 10:74 ↔ workbench/ui/ai.js:2543–2554 | Replace “read any warning that the baseline has changed” with “read any warning that accepting the action will make the frozen baseline stale.” |
| F19 | FIXED | 11:595–596 ↔ practice/ui/practice.js:1104–1107,1335–1342, index.html:86 | — |
| F20 | STILL WRONG | 11:612 ↔ practice/ui/practice.js:121,164,1290,1312–1328, practice-shell-state.js:10,20–22 | Replace the conditional sentence with “Save any work you need first if possible. If unsaved changes or unsubmitted input remain, or the current session has expired or failed, tick **Discard current practice and unsubmitted input when replacing**.” |
| F21 | FIXED | 00-pack-index:49, 03:221, 11:570,575,636,643 ↔ 09:14, 10:77,90 | — |
| F22 | FIXED | 03:197 ↔ practice/ui/practice.js:1511–1516 | — |
| F23 | FIXED | 03:223 ↔ practice/ui/practice.js:691, coach.js:53–68, practice/server.ts:85 | — |
| F24 | FIXED | 03:282 ↔ practice/ui/practice.js:1465–1478 | — |
| F25 | FIXED | 04:232 ↔ workbench/ui/lifecycle.js:396–399 | — |
| F26 | FIXED | 10:65 ↔ ai/activity.ts:10–30 | — |
| F27 | FIXED | 11:596–601 ↔ practice/ui/practice.js:714,922–927,1104–1107 | — |
| New — feedback after passing | NEW DEFECT | 11:597 ↔ practice/ui/practice.js:1112–1117,1178 | Replace step 3 with “**Check task** shows ‘Passed’ or ‘Not met yet’. **Check all** shows how many tasks passed. Only tasks that have not passed contribute itemized feedback.” |
| New — Open again paragraph | FIXED | 02:57 ↔ kit-launcher-mac.cjs:12, kit-launcher-windows.cjs:12 | — |

**SHIP after fixes**