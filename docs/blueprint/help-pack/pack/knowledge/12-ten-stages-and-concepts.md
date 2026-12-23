# The ten stages of a Blueprint engagement, and the main ideas

Version: Blueprint RC9 · Help pack v1.0
App: Both
Authority: concepts and training (from the Learning Hub's ten-stage whiteboard). For exact steps and button names, files 02-11 win; for AI, consent and privacy, file 10 wins. RC9 pilot kit: made-up data only, and nothing goes to a client without approval from Preston or his delegate.

How an engagement moves from client files to a customer reply in ten stages: what you do, what AI can do, and what Blueprint does at each stage, with and without AI. The worked examples follow Acme, a fictional company. This page was written for the RC7 pilot build; where it mentions RC7 limits or differs from RC9, the operational files 02-11 are correct.

BLUEPRINT FACTORY · OVERVIEW WHITEBOARD

## Ten stages from notes to reply

*AI can draft the records and find the quotes. Blueprint checks your work. Blueprint prepares five review files. You decide what Squire shares and keeps.*

AI is optional and starts off. You can write records yourself, test examples and prepare review files without it. Blueprint never builds the integration, sends the review files or connects to customer systems. Permission to connect to a customer’s systems is decided separately.

*Walk example* · Follow a made-up Acme order from Shopify to NetSuite. Acme’s kickoff files leave a tax question open. The later decision and customer replies are practice events.

Part 1 · From notes to records Part 2 · From records to a reply Technical reference · How AI helps (optional)

### Part 1 · From notes to records

← Prev stage Stage 1 / 10 Walk example →

Watch all of Part 1 · 6:13

Stages 1 to 5 in order, as one conversation.

*Select any stage.* Workbench reads files locally. **Start approved discovery run** can send approved content to the AI provider. Only the records you review and commit enter the draft.

1. Gather client files 2. Check files locally 3. Approve what AI may see 4. AI drafts records 5. Review and commit

#### Part 1 · From notes to records — Stage 1 · Gather client files

##### Stage 1 · Gather client files — You

Choose material the customer permits you to use. Export calls as text and check the transcript.

##### Stage 1 · Gather client files — AI

No AI request.

##### Stage 1 · Gather client files — Blueprint

Accepts supported files. It refuses audio and video.

##### Stage 1 · Gather client files — Work Blueprint takes off your hands

Start with the original documents and spreadsheet instead of copying the contents into a form.

##### Stage 1 · Gather client files — With AI on

File staging appears once you turn AI on in an open engagement. Turning it on sends nothing.

##### Stage 1 · Gather client files — With AI off

Read approved originals outside Workbench. Enter questions and responses in Discovery without AI approval.

##### Stage 1 · Gather client files — Acme example (fictional)

Use the scope excerpt, structured kickoff transcript and order field list. Leave out the recording, alternative transcript, instructions, answer key and practice catalogs.

Watch this stage

Stage 1 · Gather client files

*Technical detail*

- Blueprint has no live inbox, chat, CRM or call feed. Export approved messages, contracts and transcripts.
- Workbench reads TXT, MD, CSV, PDF, DOCX, XLSX, XML and ZIP archives containing supported files. A scan without a text layer may need transcription.
- Open a project and enable AI for Discovery intake. Choose *Discovery files → Stage discovery files*. Staged bytes stay in the local session for inspection.
- Each selected file inside a ZIP counts as a separate source.
- Practice files are acme-sow-excerpt.md, acme-kickoff-transcript.md and acme-order-fields.csv.

| Discovery intake | Maximum |
|---|---|
| Uploads | 32 |
| Selected sources per run | 12 |
| Per source | ≈ 8.4 MB (8,388,608 bytes) |
| Total | ≈ 25.2 MB (25,165,824 bytes) |

*Lifecycle navigation in Workbench:* Sections flow left-to-right in real order: **1 Engagement** → **2 Discovery** → **3 Scope** → **4 Design** → **5 Tests** → **6 Readiness** → **7 Delivery** → **8 Save** → **9 Packages**. Acme’s practice files are the scope excerpt, one kickoff transcript and the order fields. AI is optional in the rc9 pilot kit: it starts off each time you start Blueprint and turns off when you choose Stop Blueprint. AI controls in Workbench explain **D1**–D4 classes inline and keep keys strictly in memory (enter keys only in the AI settings key field).

#### Part 1 · From notes to records — Stage 2 · Check files locally

##### Stage 2 · Check files locally — You

Choose **Inspect**, compare the result with the complete original and select **Include** only for cleared material. A preview can stop early.

##### Stage 2 · Check files locally — AI

Has received nothing.

##### Stage 2 · Check files locally — Blueprint

Reads text and cells on your computer, keeps their source locations and flags material it couldn’t read.

##### Stage 2 · Check files locally — Work Blueprint takes off your hands

You don’t need to number paragraphs or copy cell references to locate the evidence later.

##### Stage 2 · Check files locally — With AI on

Turn AI on to see **Stage discovery files**. Turning it on sends nothing.

##### Stage 2 · Check files locally — With AI off

Check each original yourself. Record the filename and location with the answer you enter.

##### Stage 2 · Check files locally — Acme example (fictional)

Check both speakers in the transcript and the disputed tax_amount row in the field list. Include only the three approved sources.

Watch this stage

Stage 2 · Check files locally

Another example · Leave out a file that isn’t cleared (different practice customer · starts at 1:07 of 2:24)

*Technical detail*

- **Inspect** may show less than the run can disclose. Check the entire original, including anything missing from the preview.
- The local Node worker processes raw bytes in memory without disk writes or network calls. The validated packet (ValidatedDiscoveryPacket) stays in host memory.

| Local reader | Limit |
|---|---|
| Inspect preview | 32,768 characters |
| Time from worker launch | 10 seconds |
| Concurrent workers | 2 |
| Measured V8 heap ceiling | ≈ 318.8 MB (318,767,104 bytes) |

| Content | Limit |
|---|---|
| PDF | 50 pages |
| XLSX | 12 sheets, 5,000 rows per sheet |
| Text per file | 500,000 characters |
| Text per packet | 1.5 million characters |
| Serialized packet | ≈ 33.6 MB (33,554,432 bytes) |

*Finding the source*

- Text locations use UTF-16 start/end offsets. PDF uses pages and runs. DOCX uses blocks, rows and cells.
- CSV and XLSX use A1 addresses. XML uses x:ordinal:start-end.
- originalSha256 and extractionSha256 identify the input and extracted content.
- Watch for encrypted, needs_transcription, formula_not_evaluated and hidden_content_excluded. Obtain a readable version before relying on missing content.

#### Stage 3 · Approve what AI may see

##### Stage 3 · Approve what AI may see — You

Check permission for the task, every recipient, the sources, questions and limits. If anything is restricted or unclear, stop.

##### Stage 3 · Approve what AI may see — AI

Waits for you to approve the selection and then start the run.

##### Stage 3 · Approve what AI may see — Blueprint

Assembles the plan for the run, called a manifest, and scans for known credential patterns. The scan can miss private information.

##### Stage 3 · Approve what AI may see — Work Blueprint takes off your hands

Review the proposed request together in one place. A changed file selection requires fresh approval.

##### Stage 3 · Approve what AI may see — With AI off

Skip consent, approval and Start. Continue recording answers in Discovery.

##### Stage 3 · Approve what AI may see — Acme example (fictional)

Suppose Acme permits only this computer. Stop if the manifest names a second provider that Acme hasn’t cleared.

Watch this stage

Stage 3 · Approve what AI may see

*Technical detail*

- *AI consent → Grant AI consent* records named permission for this engagement and session. Discovery needs D2 business and technical text (such as questions) and D3 customer source text, with matching recipient disclosures.
- D1 describes system and field structure. D4 secrets must stay out.
- A local OpenAI-compatible server on loopback (127.0.0.1, ::1 or localhost) needs no key. Verify that it keeps requests there before confirming.
- A remote generator needs **Set generator key** after launch. A remote screener needs its own **Set screener key**.
- Keys stay in memory. Provider charges can apply.
- **Preview discovery manifest** shows an allowed scope. The service may request eligible passages as the run progresses.
- Known credentials and suspicious patterns are checked across eligible extracted strings and questions. Read the originals yourself.
- **Approve discovery manifest** binds approval to the SHA-256 manifestDigest and usage limits. **Start approved discovery run** sends the first request. Selection changes invalidate approval.

#### Part 1 · From notes to records — Stage 4 · AI drafts records

##### Stage 4 · AI drafts records — You

Wait for the review desk or choose **Cancel discovery run**. The drafts are outside the project until you review and commit them.

##### Stage 4 · AI drafts records — AI

The generator searches approved material and drafts records with references. An optional screener compares claims with excerpts for you to review.

##### Stage 4 · AI drafts records — Blueprint

Limits the run, checks source locations and shows missing evidence. Drafts start unchecked.

##### Stage 4 · AI drafts records — Work AI takes off your hands

Start with suggested wording and the relevant passages together. Spend your attention on what the customer meant.

##### Stage 4 · AI drafts records — With AI off

Write each question, record each response and link the requirements yourself. Keep unresolved issues visible.

##### Stage 4 · AI drafts records — Acme example (fictional)

Finance expects NetSuite to recalculate tax, while Operations wants Shopify’s captured totals. Keep both answers pending a decision.

*New to Discovery?* Optional

What comes out of Discovery? · 1:29

Watch Stage 4 · AI drafts records

Stage 4 · AI drafts records

*Technical detail*

- The generator can use nine tools within the approved scope. They produce a draft ReviewBundle without editing the engagement.
- The tools are inventory, read_passage, read_cells, profile_columns, retrieve_pairs, screen_pairs, propose, validate_scratch and review_bundle.
- Requests, bytes and estimated tokens are bounded.

| RC7 live Discovery | Maximum |
|---|---|
| Model turns per run | 30 |
| Tool calls per run | 80 |
| Time per model turn | 120 seconds |
| Time per run | 15 minutes |
| Tool results per page | ≈ 65.5 KB (65,536 bytes) |

| Screening and drafts | Maximum |
|---|---|
| Screening calls for claim/excerpt pairs | 120 per run |
| L1 projection | ≈ 4.1 KB (4,096 bytes) |
| Proposals | 24 per run |
| Source references | 4 per proposal |

- Without a separate screener the generator can check. If a configured screener is unavailable, screening is unavailable. An unscreened draft still needs review.
- Discovery can draft six kinds of record. A live run may produce a different selection.

#### Part 1 · From notes to records — Stage 5 · Review and commit

##### Stage 5 · Review and commit — You

Check each draft against the original and select only supported drafts and citations. Fill in missing details, preview, commit and save privately.

##### Stage 5 · Review and commit — AI

Cannot decide who agreed, resolve the disagreement or approve its drafts.

##### Stage 5 · Review and commit — Blueprint

Checks the selected evidence locally, applies the reviewed changes together and keeps both responses when you record a decision.

##### Stage 5 · Review and commit — Work Blueprint takes off your hands

Commit the linked records together without entering each one again.

##### Stage 5 · Review and commit — With AI off

Use **Add response** for each answer to the same question. Select both in **Contradictions**, choose **Record contradiction** and ask the customer before resolving it.

##### Stage 5 · Review and commit — Acme example (fictional)

Leave “Finance has agreed” unchecked because the kickoff provides no evidence of agreement. *Practice story · Acme’s later tax decision* — Keep Shopify’s captured tax and discount totals.

Watch this stage

Stage 5 · Review and commit

Another example · Correct an almost-right draft (different practice customer · starts at 0:40 of 2:03)

*Technical detail*

*Check the evidence*

- RC7 presents grouped proposals in source order. Confidence ordering needs separate calibration. Read the screening labels.
- Workbench resolves each SourceRef against the local packet and checks for a nonblank passage.
- *No located source evidence* means there is no located citation to inspect. Responses and requirements need a located quote.
- Select citations explicitly. A matching quotation can still support a different conclusion.

*Review and commit*

- For each response, supply **Respondent role** and **Respondent reference**. For unknowns and follow-ups, enter **Owner role** and **Condition**.
- Enter **Discovery reviewer role**. Choose **Preview discovery selection**, check the changes, then choose **Commit reviewed discovery selection**.
- A single-use selection receipt authorizes one atomic update. The saved records include links and ordinary evidence rows (ev_*) as recorded.
- New requirements default to shareable: false. A commit changes the working session in memory.
- **Resolve contradiction** records the decision, rationale and responsible role. Keep both earlier answers, including Finance’s and Operations’ original positions in the Acme example.

*Save privately*

- Under **Save private work**, choose **Save to a folder** (Chrome or Edge) or **Prepare download**. Store the unencrypted .squire-engagement.private.json securely, check it on disk (or use **Check my saved copy** to verify bytes locally) and choose **I stored this revision** (for Save to a folder) or **I stored the downloaded revision** (for Prepare download).
- If a large save requires review, keep that download. Choose *Check server session → Review a large session state → Prepare complete review*.
- Read every page using **Next page**, choose **Use reviewed server state**, confirm, then confirm storage again.
- Release the session after saving. Use **Open file** to return.

If release asks for another review, repeat *Check server session → Review a large session state → Prepare complete review*, read and adopt every page, then retry release. Keep the confirmed download.

resolveSourceRef(packet, ref) checks local non-whitespace excerpt before display/commit.

Walk example → Stage 6 · Match fields

### Six kinds of Discovery record

What comes out of Discovery? · 1:29

With optional AI, Discovery can draft six kinds of record in Stage 4. A run may produce only some of them. In Stage 5, check the quotes and commit only the records you want to keep.

| Kind | Meaning | Acme example | What to check |
|---|---|---|---|
| Question | What we asked. | Which system sets final tax and discounts on paid Shopify orders? | Can both teams answer the same question? |
| Response | What someone said. | Rachel in Finance expects NetSuite to recalculate tax. | Match the quote to the speaker, role and question. |
| Business requirement | A proposed rule for the system. | Preserve the tax and discount amounts captured in Shopify. | Keep Operations’ proposal private and link Devon’s response and quote. Finance has not agreed. |
| Open contradiction | Two answers that disagree. | Finance wants a new calculation. Operations wants the original totals. | Keep both answers. Acme decides after the meeting. |
| Unknown | An open gap still waiting for an answer. | How should Acme allocate tax and store credit for multi-currency gift cards? | The solution architect needs a rule before the design is frozen. |
| Follow-up | A task someone must finish. | Get a signed EDI 850 sample from Acme’s warehouse. | The engagement lead needs to get it before mapping review. |

*Technical detail*

Max 24 proposals/run · ≤4 source refs each

#### Six kinds of Discovery record — Question

Confirm the question and reviewer role. Eligible structural questions can use D2. Who sets tax and discounts? Keep one question for both answers. Ordinary AI attribution is recorded.

question · ev_*

#### Six kinds of Discovery record — Response

Confirm the question, select a located quote, supply the respondent role and reference. Starts inferred. Mark reported only if the person said it. Finance says NetSuite recalculates tax. Keep the question link, recorder role, observation time and evidence.

response · questionId · respondentRole · respondentRef · recordedByRole · observedAt · ev_*

#### Six kinds of Discovery record — Business requirement

Choose a located quote and supporting response from the batch or project. Starts private. Preserve captured Shopify totals is the Operations proposal. The record links to the response and evidence through derived_from and evidenced_by.

business_requirement · responseId · shareable: false · derived_from · evidenced_by

#### Six kinds of Discovery record — Open contradiction

Choose two distinct responses to the same confirmed question. Check the conflict explanation. Recalculate or preserve? Keep both response digests in evidence. An unresolved conflict blocks business review.

open_contradiction · state: "open" · business_review_ready · ev_*

#### Six kinds of Discovery record — Unknown

Supply an owner role and a resolution condition. Starts open with critical: false and blocks: []. The solution architect must resolve multi-currency gift card tax allocation before design freeze. Attribution tracks sources and the manifest digest.

unknown_draft · ownerRole · resolutionCondition · manifestDigest

#### Six kinds of Discovery record — Follow-up

Supply an owner role and completion condition. The task starts open. The engagement lead must obtain a signed EDI 850 sample before mapping review. Keep the assignment and source evidence.

follow_up_draft · ownerRole · condition · manifestDigest

### Part 2 · From records to a reply

← Prev stage Stage 6 / 10 Walk example →Next · Step 5 · Build a practice package from Northwind

Watch all of Part 2 · 5:55

Stages 6 to 10 in order, as one conversation.

*Select any stage.* Workbench checks mappings and readiness, freezes a snapshot and generates five files without AI. Save your private work separately.

6. Match fields 7. Test the mapping 8. Find gaps 9. Ask about the project 10. Package and reply

#### Part 2 · From records to a reply — Stage 6 · Match fields

##### Stage 6 · Match fields — You

Confirm each system’s field list for the active mapping. Check that the suggested fields mean the same thing before accepting a pair.

##### Stage 6 · Match fields — AI

Compares the two lists and suggests direct matches or lookup rules.

##### Stage 6 · Match fields — Blueprint

Requires both catalog bindings before a live suggestion request. Shows missing prerequisites and previews the selected changes.

##### Stage 6 · Match fields — Work AI takes off your hands

Start with likely matches even when two systems use different names for the same information.

##### Stage 6 · Match fields — With AI off

Compare both lists yourself. Under **Mapping design**, choose both paths, the transformation and any lookup entries, then choose **Add field mapping**.

##### Stage 6 · Match fields — Acme example (fictional)

The CSV explains why Shopify order_id matches NetSuite externalId. This exercise supplies separate practice catalogs for both systems.

For now, watch Stage 6 and leave your Northwind project open.

Watch this stage

Stage 6 · Match fields

*Optional field-matching exercise · Try after Step 6*

##### Stage 6 · Match fields — Practice catalogs · Do not stage

Save, confirm storage and release the previous engagement. Start a separate Integration design engagement. Enter Acme order sync, customer reference ACME and responsible staff role engagement_lead. Set the purpose to “Send paid Shopify orders to NetSuite for daily close.” Choose **Apply context edits**.

Use **Add system** for Shopify (Commerce) and NetSuite (ERP). Enter oauth as the authentication model for each made-up system. Use **Add object** for Order under Shopify with key order_id and SalesOrder under NetSuite with key externalId.

Under **Mapping design** choose Order as source and SalesOrder as target. Choose **Create mapping draft** and select it under **Mapping for drafts and review**. Under **Design aids**, select acme-practice-catalogs.json and choose **Import catalog**. Check Shopify / Order and NetSuite / SalesOrder, then choose **Apply reviewed catalog bindings**.

For optional AI in this engagement, check the recipient, select **Mapping support** with D1 and check optional D2 disclosures on each side before **Grant AI consent**. Choose **Suggest field pairs**, then **Preview live mapping request**. Import and bind again and authorize again after reopening.

*Technical detail*

- Use **Import catalog** in **Design aids**, check source and target for the active mapping and choose **Apply reviewed catalog bindings**. A staged CSV cannot confirm a catalog.
- Catalogs are session-only. Reload and confirm them after reopening.
- Enable **Mapping support** in consent. D1 shares schema details such as names, paths, types, keys and lengths.
- Source and target have independent options for D2 enum values and descriptions. Customer passages and golden example values stay out.
- *Preview live mapping request → Send approved mapping request*. Review the suggestion and supply **Recorded reviewer role**. Use *Preview mapping acceptance → Accept reviewed mappings*.
- Accepted field mappings have ordinary operator-recorded attribution and still need tests.

Mapping suggestions · Human-accepted fieldMappings awaiting deterministic Golden Case verification

#### Part 2 · From records to a reply — Stage 7 · Test the mapping

##### Stage 7 · Test the mapping — You

Supply a made-up example and its expected result. Check differences against the rule and rerun the example after changes.

##### Stage 7 · Test the mapping — AI

Does not grade the example or decide whether it passed.

##### Stage 7 · Test the mapping — Blueprint

Runs the example, compares the actual result with your expected answer and checks the technical contract separately.

##### Stage 7 · Test the mapping — Work Blueprint takes off your hands

Repeat the same calculation and comparison without working it out again by hand.

##### Stage 7 · Test the mapping — Several mappings

Finish all mapping edits and examples before running any check. Select each mapping under **Mapping to check** and choose **Run mapping and contract checks**. When prompted, review the existing evidence, run the checks again and confirm replacement. If Workbench asks for every page first, use the complete review below before retrying.

##### Stage 7 · Test the mapping — With AI off

Use **Add example**, select **Mapping to check** and choose **Run mapping and contract checks**. The same checks run locally.

##### Stage 7 · Test the mapping — Acme example (fictional)

Test the spreadsheet’s lookup from Shopify financial_status of paid to NetSuite PaidSettled. Add a refund example once Acme confirms the expected result.

##### Stage 7 · Test the mapping — Before editing or releasing the session

Check technical readiness first. Keep the results through any review or package that needs them. Clearing them can change readiness.

Review the results. Open **Review state that blocks session release** and choose **Clear reviewed mapping and contract evidence**. Confirm. Your examples remain. Rerun the checks after changing the design.

If **Clear reviewed mapping and contract evidence** is unavailable and Workbench says the state is too large, choose **Check server session** → **Review a large session state** → **Prepare complete review**. Read every page, choose **Use reviewed server state** and confirm. Then clear the evidence. Repeat the complete review if release requires it.

Watch this stage

Stage 7 · Test the mapping

Another example · Catch a wrong total (different practice customer · starts at 0:08 of 2:11)

*Technical detail*

- A Golden Case is one known input and expected result. Per-mapping execution reports goldenPassed and goldenTotal. The TechnicalCheckResult includes coveredDesignDigest for the design tested.
- validate_contract separately checks the full technical contract in a linear pass without executing it. The ContractValidationResult includes coveredContractDigest. After edits rerun the checks against the current design.
- A pass covers the example you supplied. Timing, live compatibility, deployment and authorization require separate evidence or decisions.

#### Part 2 · From records to a reply — Stage 8 · Find gaps

##### Stage 8 · Find gaps — You

Read the finding, decide what would fix it and preview the effect of your edit where available.

##### Stage 8 · Find gaps — AI

Where offered, can explain a finding and draft a follow-up or unknown.

##### Stage 8 · Find gaps — Blueprint

Rechecks the draft as you work. Its built-in rules determine readiness and point to missing information.

##### Stage 8 · Find gaps — Work Blueprint takes off your hands

Find an uncovered promise without rereading the whole design. Jump directly to a relevant control where available.

##### Stage 8 · Find gaps — With AI off

Use *Readiness → Fix this* where shown and preview supported edits before applying. Check the summary and write your own question if needed.

##### Stage 8 · Find gaps — Acme example (fictional)

Paid orders must arrive within 15 minutes of payment capture. The status test didn’t measure elapsed time, so keep the gap open and request both timestamps.

Watch this stage

Stage 8 · Find gaps

Another example · Ask AI to explain a gap (different practice customer · starts at 1:00 of 2:07)

*Technical detail*

*What the checks mean*

- The ten whiteboard stages describe the work. Workbench evaluates five readiness checks separately.

| Readiness check | Technical name |
|---|---|
| Draft preservable | draft_preservable |
| Business review ready | business_review_ready |
| Scope acceptance recorded | scope_acceptance_recorded |
| Technical handoff ready | technical_handoff_ready |
| Platform preparation · unavailable in Workbench | platform_preparation |

- An open contradiction blocks business review. An ordinary open finding blocks its own check. You can still freeze a snapshot.
- Scope acceptance requires a current unconditional acceptance against the latest unchanged baseline. Check its audience separately.
- For integration design, requirement_uncovered flags an active requirement without a qualifying deliverable or test link or recorded justification.
- Use **Link requirement to deliverable** or **Link requirement to mapping** only when it genuinely covers the promise.
- On supported forms, choose **Preview readiness impact**, apply the edit and check the summary. Write your own question if the customer needs to decide.

*Optional help*

- **Explain this finding** expands the built-in explanation; the optional AI button **Ask AI to explain** (Verification help) is advisory. Preview the text and recipient before sending.
- Local handles such as f01 and r01 replace internal IDs. Check the remaining text for identifying details.
- The reply can explain, propose add_follow_up or propose add_unknown. With existing mapping or contract checks, additions are limited to follow-ups and unknowns.
- Review the owner and condition, preview and confirm before applying. **Back to readiness summary** shows what still needs attention.

Readiness kernel · Local handles

#### Stage 9 · Ask about the project

##### Stage 9 · Ask about the project — You

Ask a question, open the cited record and check whether it supports the answer.

##### Stage 9 · Ask about the project — AI

Suggests an answer from the records and passages included in the request.

##### Stage 9 · Ask about the project — Blueprint

Checks that each citation leads to disclosed material. A valid reference can still point to the wrong conclusion.

##### Stage 9 · Ask about the project — Work AI takes off your hands

Start at the cited passage instead of searching every interview for one answer.

##### Stage 9 · Ask about the project — With AI off

Compare the responses, conflict and decision yourself. Local evidence repairs still work.

##### Stage 9 · Ask about the project — Acme example (fictional)

*Practice story · Acme’s later tax decision* — Check the decision to preserve Shopify totals. Operations expressed a preference at kickoff, when the question was still open.

Watch this stage

Stage 9 · Ask about the project

Another example · Reject a believable wrong answer (different practice customer · starts at 1:24 of 2:07)

*Technical detail*

- Grant **Document Q&A** consent. The default question or an exact eligible Discovery question uses D2.
- Custom wording, commercial fields, accepted quotes and selected source passages require matching D3 permissions and options. *Preview question request → Send approved question request*.
- Results may be supported, partial, insufficient evidence (insufficient_evidence) or unsupported. An invalid citation, including one to a record outside the request, makes the full answer unsupported.
- **Keep answer** lasts for this session. **Dismiss answer** discards it.
- For supported or partial results, review **Add as follow-up** separately where offered and save any changes.
- Ordinary edits refresh affected AI evidence notes. A warning about an earlier version alone permits freezing. Stale saved notes or an incorrectly hidden attribution block freezing.
- In *Readiness and traceability → AI evidence*, choose **Update AI evidence notes** or **Restore AI attribution visibility**.
- Compare both values. If correct, choose **Apply this repair**, confirm and save privately.

#### Part 2 · From records to a reply — Stage 10 · Package and reply

##### Stage 10 · Package and reply — You

Freeze the reviewed version, check its audience and files, then, only after approval from Preston or his delegate, send the customer ZIP yourself. Verify who replied, record their exact answer and save again.

##### Stage 10 · Package and reply — AI

Has no role in building the package or recording acceptance.

##### Stage 10 · Package and reply — Blueprint

Prepares five review files from one frozen baseline. Checks the ZIP and receipts you supply and tracks outstanding conditions.

##### Stage 10 · Package and reply — Work Blueprint takes off your hands

No assembling five review files or comparing copies line by line to work out which version the customer answered.

##### Stage 10 · Package and reply — With AI off

The whole process works with AI off. Check **External review** every time and keep the private master, Internal package and receipts with Squire.

##### Stage 10 · Package and reply — Acme example (fictional)

*Practice story · Acme’s discounted-order reply* — “We accept if you show one discounted order.” Record the condition, show the example and ask again.

##### Stage 10 · Package and reply — Practice story · After the demonstration

Acme confirms acceptance in a new reply. When the plan changes, that acceptance stays with the old snapshot, so request a fresh review.

##### After packaging and before later edits or release

If mapping results remain, finish the technical review and generate the package before clearing them.

Review the results. Open **Review state that blocks session release** and choose **Clear reviewed mapping and contract evidence**. Confirm. Your examples remain. Rerun the checks after changing the design.

If clearing is unavailable for a large project, choose *Check server session → Review a large session state → Prepare complete review*. Read every page, choose **Use reviewed server state** and confirm. Then clear the evidence as in Stage 7.

For a new unconditional reply on the same plan, reselect the baseline and External review. Enter the actor role, actor reference and new source reference again. Choose Accepted, select the earlier reply under *Superseded acceptance* and leave Conditions empty. Reattach the exact ZIP and issue receipt, enter the new response date and confirm **Record acceptance**. Keep the new receipt and check delivery again.

Save the latest private master and confirm storage before you release the session. If release asks for another review, repeat *Check server session → Review a large session state → Prepare complete review*, read and adopt every page, then retry release. Keep the confirmed download.

Watch this stage

Stage 10 · Package and reply

*Technical detail*

*Choose the version and audience*

- **Freeze baseline** fixes the covered content and attachment digests under SHA-256.
- Under **Create a review package**, choose the new **Baseline for package**. **Package audience** starts blank in a new session and can carry over across baselines.
- Check the selection and choose **Generate package**. Verify *Generated for: External review*.
- Inspect the wording and all artifacts before **Download package (.zip)**.

*Prepare a formal issue*

- Use the latest unchanged baseline with **Business review ready** met and blocking evidence problems cleared.
- Under *Formal issue and delivery check (private) → 1. Prepare for issue*, select that exact External review ZIP.
- Record the preparer, a different reviewer, review date and delivery reference. Confirm the reviewer read the preview.
- Choose **Download issue receipt**. Send only the reviewed ZIP through your approved channel, only after approval from Preston or his delegate. Keep those exact bytes. Regenerating may change them.

*Record the reply*

- Check the sender independently. Typed names cannot establish identity.
- Under **Delivery and acceptance**, select the same baseline and audience. Supply the actor role and reference, source, disposition and conditions.
- Under *Verify reviewed package*, attach the sent ZIP. Under **Tie the response to a formal issue (optional, private)** add the issue receipt and response date.
- Choose **Record acceptance**, confirm and keep the response receipt. Save the private master again. Store the ZIP and both receipts separately with it.

*Check the delivery*

- Under **2. Check a delivered ZIP**, supply the ZIP, issue receipt and response receipt when available.
- Copy the delivery reference from the actual message or ticket. Choose **Check delivery**.
- Ordinary review can check a ZIP or manifest. A manifest alone cannot verify a sent ZIP. A mismatch stops verification.

*Follow up on conditions*

- For **Accepted with conditions**, enter one condition per line. Use **Record condition disposition** for each. Ask for unconditional confirmation.
- Only when a new reply arrives, record it against the previous response using **Superseded acceptance (optional reconfirmation)**. Keep the new receipt and save again.
- A changed plan needs a new baseline and review. An acceptance never grants permission to go live.

createBaseline freezes coveredContent + attachment digests under SHA-256.

### Five files · Compare the audiences

Check audience every time · SHA-256 manifest

discovery.md scope-proposal.md technical-handoff.md index.html package-manifest.json

#### Five files · Compare the audiences — File · discovery.md

##### File · discovery.md — External review

Purpose, shared outcomes and open items. Omits the questionnaire, responses, conflicts and sources.

##### File · discovery.md — Internal

Questions, responses, respondent details, sources and disagreements.

#### Five files · Compare the audiences — File · scope-proposal.md

##### File · scope-proposal.md — External review

Shared work in and out of scope and shared requirements. Read for private wording.

##### File · scope-proposal.md — Internal

Also includes private requirements and team details such as commercial inputs.

#### Five files · Compare the audiences — File · technical-handoff.md

##### File · technical-handoff.md — External review

Shared requirements. Omits systems, mappings, tests, architecture and operating notes.

##### File · technical-handoff.md — Internal

Technical detail including mappings, security requirements, architecture and operating notes.

#### Five files · Compare the audiences — File · index.html · Review page

##### File · index.html · Review page — External review

Read-only, script-free page combining the three external documents. Inspect the whole page.

##### File · index.html · Review page — Internal

Combines the internal versions. Keep with the team.

#### Five files · Compare the audiences — File · package-manifest.json · Package manifest

##### File · package-manifest.json · Package manifest — External review

Audience, baseline alias, sizes and SHA-256 hashes for the four content files.

##### File · package-manifest.json · Package manifest — Internal

Internal identifiers and baseline fingerprint. Keep private.

### Technical reference · How AI helps (optional)

Start with drafts from selected documents, suggested field pairs, explanations of findings and cited answers. You decide what to send and accept. More examples · Watch Four jobs AI can start.

*Key:* Deterministic = no AI, same input gives the same answer · Optional AI = starts off each time you start Blueprint in the rc9 pilot kit and turns off when you choose Stop Blueprint; choose a model in Workbench or Guided Practice, enter its key in the AI settings key field if needed, and give consent and preview first (the earlier rc8 kit keeps AI off) · Pilot = off by default and outside normal use. A launch setting can enable a pilot for testing. · Person decides

1 Engagement

Deterministic Set title, customer reference, responsible staff role, profile, purpose and current process. Supported forms offer **Preview readiness impact** before you apply context edits.

2 Discovery

Optional AI Once you turn AI on in Workbench, Discovery intake drafts proposals from staged files. If you choose a hosted model, Workbench sends the selected made-up excerpts to that provider (enter keys only in the AI settings key field for each remote recipient). A model service running on your computer keeps requests on it unless that service forwards them; Workbench cannot check this and asks you to confirm. The grouped *review desk* shows proposals with badges; you pick citations explicitly, choose a reviewer role, then **Preview discovery selection**.

Deterministic Review order: calibrated triage falls back to *source order* whenever a model is unmeasured or has drifted. The shipped calibration manifest is empty, so today it always shows source order.

Pilot · off by default · AI With a verified model, screening could compare up to 12 answer pairs in one run. You would decide whether to record a disagreement and how to resolve it.

3 Scope

Pilot · off by default · no AI Word matching has its own launch switch. It suggests up to 12 records locally without AI, best matches first. Review both records and choose **Keep unlinked (none)** or **Use suggestion**. Gate 2 checks both records, their relationship, duplicates and the revision before saving a link.

Pilot · off by default · AI AI ranking has a separate switch and also needs an evaluated model. It uses approved D2 fields and temporary labels to suggest one match or none. The shipped evaluation list is empty.

4 Design

Deterministic Define systems, objects and field mappings. The active mapping shows its missing prerequisites inline (catalog bindings for source and target) before suggestions can run.

Optional AI Once you turn AI on in Workbench, live mapping suggestions propose field pairs; you select, preview and accept them as a reviewer role.

5 Tests

Deterministic Add synthetic golden examples and run **Run mapping and contract checks** locally with no AI. Blueprint compares actual and expected results and diagnoses mismatches.

6 Readiness

Deterministic An open readiness finding blocks its own check. You can still freeze after clearing blocking AI evidence issues. Where available, **Fix this** jumps to the field, and **Explain this finding** expands the built-in explanation. Supported forms add **Preview readiness impact**. Readiness stays the sole pass/fail referee.

Optional AI The separate AI button **Ask AI to explain** opens settings while AI is off. Once you turn AI on in Workbench, preview the request for an explanation and possible follow-up (the earlier rc8 kit keeps AI off). Accept only useful changes. **Check Discovery AI readiness** and **Check Q&A AI readiness** open a drawer listing what that task still needs, with **Open AI consent**.

7 Delivery

Person decides Freeze a baseline here. Return to record the reply and save the updated master. Acceptance grants no permission to run a live system.

8 Save

Person decides Under **Save private work**, choose **Save to a folder** (Chrome or Edge) or **Prepare download**. Check the saved file (optionally run **Check my saved copy** to verify bytes locally), then choose **I stored this revision** (for Save to a folder) or **I stored the downloaded revision** (for Prepare download).

9 Packages

Person decides Freeze the baseline under **7 Delivery**, then open **Create a review package** (choose baseline → choose audience → inspect the pre-export check card, **What the recipient sees** and preview → download ZIP). Packaging runs no AI.

Pilot · off by default · local AI When enabled with a local generator and consent, this check can flag sensitive text before sharing. Read the files yourself too. Changing a record to private only changes the draft. Freeze a new baseline, select it, check the audience and generate a new ZIP.

Guided Practice

Pilot · off by default · AI Matching a failed check to a specific hint needs a model verified for that task. Without verification the learner gets general feedback. Once you turn AI on in Guided Practice, the separate optional coach can use AI and receive lesson hints if you approve the preview.

Deterministic Check task lists unmet items. Use a shortcut or Show local hint where offered. Mapping exercises use golden cases.

*Checks and limits on AI requests*

- *Feature flag* for each pilot, off by default, checked before dispatch.
- *Named consent* for this feature and these data classes (D1–D3; secrets never) whenever engagement data is sent; synthetic connection tests use their own approval instead.
- *Gate 1, the outbound approval*: the exact payload for single-call tasks; for Discovery, a manifest of recipients, sources, questions and scope, with model requests built during the approved run; a batch preview for contradiction screening; and a separate approval for connection tests. (Gate 2 is the pre-write re-check before anything a model suggested is written.)
- *Usage limits* on requests, bytes and estimated tokens. Providers may still charge.
- *Reply screening* for leaked secrets before you see it.
- *Exact model identity* wherever calibration is relied on: pinned names only; aliases such as -latest or preview are refused.

*Who Does What: Two Model Slots*

Generator: reads and drafts

OpenAI, Anthropic, Google Gemini or an OpenAI-compatible server (local or remote). It drafts from selected files, suggests field pairs, answers questions and explains existing findings.

Screener · Checks whether passages support claims

OpenAI decisions, OpenRouter decisions, TypeSafe Jev, or a Local decision server. Labels whether a passage supports a claim (up to 120 claim–passage pairs per Discovery run). With no separate screener set, Discovery screening falls back to the generator; a configured screener that is unavailable leaves screening unavailable. You check the source and choose which changes to accept.

### Keep regulated personal information (such as health records) out at every level

1 · No AI

AI starts off each time you start Blueprint and turns off when you choose Stop Blueprint. You can still check readiness, test mappings, generate files and record responses.

2 · Local AI

A model service running on your computer keeps requests on it unless that service forwards them; Workbench cannot check this and asks you to confirm. The optional sensitivity check needs a local generator.

3 · Hosted AI

If you turn AI on and choose a hosted model, Workbench sends the selected made-up excerpts to that provider. Check provider terms, consent and the preview; a separate screener may receive excerpts too.

Practice with made-up data. Ask your compliance team before any use with regulated personal data.

*What Was Tested*

| Provider | Model | Check (December 2026) | Result |
|---|---|---|---|
| Anthropic | claude-haiku-5-5 | tool call | verified |
| OpenAI | gpt-6.1-terra | structured output | verified |
| Google | gemini-3.8-flash | tool call | verified |
| Local server (loopback) | qwen/qwen4-35b-a3b | tool call + structured output | verified |
| Local server (loopback) | kev-4b (screener) | decision choice | verified |
| TypeSafe | jev-1.14.0 (screener) | decision choice | verified |

Capability checks prove a model follows Blueprint’s request contract. They do not measure quality. Separately, a June 2026 connector benchmark with older models scored field-mapping suggestions on hand-labeled Salesforce → NetSuite (61 mappings: 95.1% and 96.7%) and Salesforce → Business Central (11 mappings: 100%, a small sample).

*How a Model Reaches a Calibrated Feature*

1. *Capability check*: it follows the request contract.
2. *Calibrated*: measured and pinned by its exact name.
3. *Beats the baseline* in a blinded evaluation, recorded in that feature’s shipped manifest (calibration, or the separate link-ranker evaluation manifest).
4. *Feature unlocks*, and you still choose what to accept.
5. Everyday AI workflows (Discovery, mapping, verification, Q&A) need settings, consent and Gate 1 approval. The pilots have separate launch settings. Word matching uses no model. Features that rely on model confidence require additional checks.

RC7 ships with no models listed for confidence-based Discovery ordering or AI link ranking. Discovery review follows source order. The separate word-matching pilot needs no model.

### Review requests and saved evidence

Before sending

For field pairs, explanations and Engagement Q&A, preview each request and check what the provider will receive. Approve the send only if the content and recipient are right. Check the reply against your records before accepting any change.

*Saved AI Evidence & Repair Cards*

Ordinary Workbench edits automatically refresh affected evidence notes. An earlier-version warning alone allows freezing. A stale saved note (as in the separate Northwind repair exercise) or a hidden attribution that should be visible blocks **Freeze baseline**. Open *Readiness and traceability* and find **AI evidence**. Choose **Update AI evidence notes** or **Restore AI attribution visibility**. Compare both values, choose **Apply this repair** only if correct and confirm. Then save privately.

*Hard Trust & Completion Boundaries*

What Blueprint Factory Keeps Strictly Off Limits to AI

- Never connects live to email, Slack, CRM, Zoom/Teams, or transcribes raw audio/video.
- Never writes unaccepted drafts into the engagement or forces applicable records like requirements past their shareable: false default.
- Never computes readiness, grades tests, generates deliverable packages, or records acceptance.
- Keep keys and the unencrypted working file (.squire-engagement.private.json) private. A package check can detect changes to files. Verify the identity of the person who replied separately.

Steps 1–5 card

Download whiteboard only · HTML without videos

For offline videos and working course links, download the Tutorial ZIP from the Learning Hub.
