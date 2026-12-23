# Frequently asked questions and glossary

Version: Blueprint RC9 · Help pack v1.0
App: Both
Authority: concepts and training (from the Learning Hub FAQ and glossary). For exact steps and button names, files 02-11 win; for installing and starting, file 02 wins; for AI, consent and privacy, file 10 wins. RC9 pilot kit: made-up data only, and nothing goes to a client without approval from Preston or his delegate.

Short answers to common questions about Blueprint, and definitions of the terms the apps use.

FAQ & Glossary · Blueprint Factory

## Blueprint Factory FAQ & Glossary

Start with made-up orders. See what needs a decision, check the design and prepare a review package. This guide was written for the RC7 pilot build and is kept here for its explanations. Where it differs from RC9, the operational files 02-11 are correct.

*On this page*

### FAQ

#### FAQ — What you gain

##### What you gain — What does AI do for me?

- Start with draft questions, answers and requirements from approved files. Check each quoted passage. AI can also flag disagreements and missing details.
- Review suggested field pairs. Ask for a plain explanation of a readiness finding and a draft follow-up.
- Ask about the engagement and check the citations. For example, does the source say “paid orders” or “all orders”? Leave the broader claim unchecked.
- AI is off until you turn it on. You choose what to send and which changes to accept. Try made-up data first.

##### What you gain — What does Blueprint automate without AI?

- The same checks show readiness gaps as you work and test mappings against known examples.
- One frozen baseline supplies all five review files. External review leaves private records out. Check the shared wording before sending, only after approval from Preston or his delegate.
- Compare baselines to see what changed. Package fingerprints and private receipts tie a formal reply to the exact ZIP.

#### FAQ — The basics

##### The basics — What is Blueprint Factory?

It is Squire's internal tool for describing a customer integration before anyone builds it. You record discovery, agree scope, describe how data should move and prove the mappings with synthetic tests. The result is a frozen baseline and readable review packages.

##### Does it build or run the integration?

Blueprint never builds the integration, sends the review files or connects to customer systems. Readiness, passing tests and recorded acceptance are evidence for review. Permission to connect to or change a real system is always decided outside Blueprint Factory.

##### The basics — Who is it for?

New and current Squire analysts, consultants, engineers and reviewers. No coding is needed for the core path. It is internal tooling, not something customers use.

##### The basics — What are Workbench and Guided Practice?

Workbench is where you work on an engagement (in the RC9 pilot kit, with made-up data only). Guided Practice is a course with lessons, hints and graded checks, using made-up data only; once you turn AI on in Guided Practice, the coach can use AI.

##### What are the six kinds of Discovery record?

With optional AI, Discovery can draft six kinds of record in Stage 4. A run may produce only some of them. In Stage 5, check the quotes and commit only the records you want to keep.

| Kind | Meaning | Acme example | What to check |
|---|---|---|---|
| Question | What we asked. | Which system sets final tax and discounts on paid Shopify orders? | Can both teams answer the same question? |
| Response | What someone said. | Rachel in Finance expects NetSuite to recalculate tax. | Match the quote to the speaker, role and question. |
| Business requirement | A proposed rule for the system. | Preserve the tax and discount amounts captured in Shopify. | Keep Operations’ proposal private and link Devon’s response and quote. Finance has not agreed. |
| Open contradiction | Two answers that disagree. | Finance wants a new calculation. Operations wants the original totals. | Keep both answers. Acme decides after the meeting. |
| Unknown | An open gap still waiting for an answer. | How should Acme allocate tax and store credit for multi-currency gift cards? | The solution architect needs a rule before the design is frozen. |
| Follow-up | A task someone must finish. | Get a signed EDI 850 sample from Acme’s warehouse. | The engagement lead needs to get it before mapping review. |

#### FAQ — Getting started

##### Getting started — What do I need?

Ask your training lead for the Windows x64 or Mac rc9 pilot kit (single-user managed laptops only). Node v22.23.1 is included in both kits, and the tutorials are a separate pack. Use Chrome or Edge for **Save to a folder** (Safari uses **Prepare download**). Manual IT fallback requires Node 22.19.0 or later in the 22 line, or Node 24.6.0 or later (Node 23 is unsupported).

##### Getting started — Where should a new person start?

1. Watch How Blueprint works.
2. Watch One interview, two ways.
3. Watch Try Workbench on Northwind. Fix Northwind’s missing purpose, save the private file and reopen it with the Steps 1–5 card.
4. Follow Acme through ten stages on the whiteboard or play Part 1 and Part 2.
5. Watch What's in a review package?, then build a practice package from Northwind.
6. Try the Acme case in a blank engagement with AI off first. Compare your work with the answer key.
7. Start Guided Practice with orientation and finish one capstone. Take the First client desk checklist to your first client run.

##### Getting started — Can I use it offline?

Yes. With AI off, Workbench and Guided Practice run on your computer without network calls; starting Blueprint resets AI to off, so it starts off each time you start Blueprint and turns off when you choose Stop Blueprint. Workbench and Guided Practice each have their own AI settings (model and key) — in Guided Practice, enter any needed key in the **Practice provider key** field — and nothing is sent until you approve the preview (Gate 1). After you approve the preview for a hosted model, Workbench sends the selected made-up excerpts to that provider, and Guided Practice sends only the approved coach request to its configured provider. A model service running on your computer keeps requests on it unless that service forwards them; Workbench cannot check this and asks you to confirm. The Learning Hub can be downloaded as a ZIP. The standalone app archive leaves out the onboarding kit.

#### FAQ — Meetings and open items

##### How do I prepare for a customer meeting?

1. Open **Prepare a meeting from an intake file or form**, choose a **Meeting pattern** (order-to-cash or purchase-to-pay — you can also try the fictional *Alder Supply* purchase-to-pay example on the start screen), or choose **Download blank intake form**.
2. Use a plain text editor. Keep the JSON structure and match customerRef to the open engagement. Select the file and choose **Check intake file**.
3. Review the proposed current process, questions and gaps. Choose **Download preparation list (internal)** for the meeting. Select what belongs in the draft and choose **Add chosen items**.

##### How do I see what is still open?

1. Open **Open decisions and follow-ups** and choose **List open decisions**. Add dates as needed.
2. Expand **Add to a follow-up draft**. Fill in **Recipient**, write or select the wording and tick **I have reviewed this wording**.
3. Choose **Prepare drafts**. Check each draft for private details before copying it. Workbench sends nothing.
4. Keep the internal list private. Use **Download dates file** and keep any needed drafts separately. Closing the page loses unsaved dates and wording.

#### FAQ — Engagements and saving

##### Engagements and saving — Where is my work saved?

Edits stay in memory. Committing a selection, freezing and recording a reply do not save the file. Apply pending edits (including any inline row edit). In **8 Save** (**Save private work**), choose **Save to a folder** (Chrome or Edge) or **Prepare download**. Store the exact revision privately, check it on disk (optionally run **Check my saved copy** to verify the exact saved bytes locally), then choose **I stored this revision** (for Save to a folder) or **I stored the downloaded revision** (for Prepare download). Repeat after changes.

##### Why does it say “Storage was not confirmed” when I have no pending edits?

1. First, apply any edits you really do have pending. If there are none, the engagement has probably grown large enough that Workbench wants you to review every page of it before it confirms a save. In RC9 the message reads “Storage was not confirmed.” and, when fields are still waiting, names them.
2. Keep the file you downloaded. You don’t need to prepare it again.
3. Select **Check server session**, open **Review a large session state** and choose **Prepare complete review**.
4. Read each page, using **Next page** until you reach the end. Then choose **Use reviewed server state** and confirm.
5. Choose **I stored the downloaded revision** again.
6. If release asks for another review, repeat **Check server session** → **Review a large session state** → **Prepare complete review**, read and adopt every page, then retry release. Keep the confirmed download.

##### What happens if I close the browser without saving?

Unsaved work is at risk. Refreshing can lose access to the session, and unreleased sessions expire after 30 minutes of inactivity or when the server stops. Save, then **Release and discard this session** before closing.

##### What carries over when I reopen an engagement?

- The master keeps saved records, baselines, evidence and responses. Read **Where this engagement stands** when you reopen it.
- Load any session-only catalogs and confirm their connections again. Rerun checks. Active AI consent, staged files and kept Q&A answers do not carry over.
- Download the private worksheet as JSON before changing baselines or closing. Keep dates and receipts separately too.

##### Can two people edit one engagement together?

There is no live sync. Save and hand off one private master through approved storage, one editor at a time. If copies diverge, use **Compare an import** to check for a newer, older, identical, conflicting or unrelated copy without overwriting your work.

#### FAQ — Customer review

##### Does the customer need to install Blueprint?

No. Send only the checked External review ZIP, only after approval from Preston or his delegate. The customer can unzip it and read index.html offline in a browser, or read the Markdown files. Collect the reply separately.

##### Can I send the master engagement file to the customer?

No. .squire-engagement.private.json is the plaintext master with private material. Send a package generated for the External review audience instead, only after approval from Preston or his delegate.

##### Can I freeze a baseline with open findings?

Yes. Every open finding blocks its own readiness check, but you can still freeze a snapshot. Clear blocking AI evidence issues first. Business review ready must be met before formal issue.

##### When do I need an AI evidence repair?

- Ordinary edits automatically refresh affected evidence notes when a record or its cited material changes. An earlier-version warning alone allows freezing. Check the evidence again.
- Unrelated edits leave a stale saved note alone. The separate Northwind repair exercise has one. The built-in example does not. You can also be asked to restore a hidden attribution that should still be visible.
- Under *Readiness and traceability* open **AI evidence**. Choose **Update AI evidence notes** or **Restore AI attribution visibility**. Compare **Current value** with **Proposed value**. Only if correct, choose **Apply this repair** and confirm. Check the blocker cleared, then save. This works locally.
- If freezing is blocked and no repair is offered, keep the original and report the problem.

##### What is the difference between Internal and External review?

Internal packages include private material for your own team. External review packages include only shareable records, with neutral labels and aliases. The audience starts blank in each new session and can stay selected when you change baselines, so check it every time. Before you download a package for a customer, check that the Workbench banner says *Generated for: External review*. For a ZIP you already have, its package-manifest.json says "audience": "external_review".

##### Customer review — What is in a package?

Five files: discovery.md, scope-proposal.md, technical-handoff.md, the script-free Review page (index.html) and the Package manifest (package-manifest.json).

##### How can I tell whether a package was changed?

The manifest lists the size and SHA-256 hash of each of the four content files. You can optionally attach the ZIP or manifest when you record acceptance, and Blueprint refuses a mismatch with no override. Checking a manifest alone cannot check the other files. It doesn't prove who sent the file.

##### Does Business review ready or recorded acceptance mean the customer approved it?

No. Business review ready means the draft meets the checks for review. Staff can record acceptance, conditions or rejection. Even an Internal acceptance can meet Scope acceptance recorded. Check the audience, result and baseline.

##### How do I tie a customer's reply to the package I sent?

1. Meet **Business review ready**. Select the latest baseline matching the unchanged draft and clear blocking AI evidence issues. Generate and inspect the External review package, and get approval from Preston or his delegate before sending.
2. Before sending (only after approval from Preston or his delegate), open **Formal issue and delivery check (private)**. Under **1. Prepare for issue**, choose the exact ZIP. Name the preparer and a different reviewer. Enter **Review date** and *Delivery reference* for the message or ticket. Confirm **The reviewer read the package preview**. Choose **Download issue receipt**. Send only the ZIP.
3. On reply, open **Delivery and acceptance**. Select the same baseline and External review. Enter Actor role, Actor reference, Source reference, Disposition and any conditions. Under *Verify reviewed package*, attach the sent ZIP.
4. In **Tie the response to a formal issue (optional, private)**, add the issue receipt and **Date of the response**. Choose **Record acceptance** and confirm. Keep the downloaded response receipt privately with the issue receipt and ZIP. Use **Save private work** again to preserve the reply.
5. Under **2. Check a delivered ZIP**, load the sent ZIP and both receipts. Copy the delivery reference from the sent message or ticket. Choose **Check delivery**. A manifest alone cannot establish a current formal response.

Keep the original ZIP. Regenerating can change its fingerprint. Typed names don't prove who anyone is. If you lose a receipt after saving the reply, use **Rebuild a response receipt** after a reviewer checks the reply, date and ZIP.

##### What if the customer accepts with conditions or changes their mind?

Choose **Accepted with conditions** and enter one condition per line. Use **Record condition disposition** for each, then ask again. When a new unconditional reply arrives for the unchanged baseline, select the prior reply under **Superseded acceptance (optional reconfirmation)**. Record the new reply, keep its receipt and save again. Changed scope needs a new baseline and review. For a withdrawal, use **Revoke acceptance** with the reason.

##### Customer review — What about prices, dates and signatures?

The worksheet estimates effort in minutes. A review response is a staff record. Handle quotes, delivery commitments and signatures through the usual contracting process.

#### FAQ — Delivery materials

##### Delivery materials — How do I prepare delivery materials?

Choose **Baseline for package** and open **Prepare delivery materials**. It also reads the files selected under **2. Check a delivered ZIP**.

- **Preview client brief** summarizes shared content. Load the matching ZIP and issue receipt to show a current issue even before a reply. Check the status on the preview.
- **Preview delivery pack** stays an internal draft until you load the sent ZIP, both receipts and matching delivery reference, have a current unconditional acceptance for that exact External review package and latest baseline, and meet all three readiness checks (Business review ready, Scope acceptance recorded and Technical handoff ready).
- **Open estimate worksheet**. Enter the reviewer reference, quantities, minute ranges and reasons. Tick **I reviewed this row** for each changed row. Choose **Add up**, then **Download private worksheet (.json)** before switching baselines or closing. Review carried estimates again on a newer baseline.
- For a change report, choose the newer baseline above, select **Earlier baseline** and choose **Compare baselines**.

##### Which delivery materials can I give the customer?

Only the client brief is meant for the customer, together with the External review package. Squire hasn't approved its layout yet, so get approval from Preston or his delegate before you send one. The estimate worksheet, delivery pack and change report are for Squire only, and so are both receipts. Workbench doesn't send any of them.

#### FAQ — Troubleshooting

##### Why was my file or edit refused?

Read the message first; it usually says what to fix. Common causes are an engagement file over about 5.2 MB (5,242,880 bytes), a file from another engagement, a receipt or worksheet that was edited, or a draft that changed after its baseline was frozen. RC7 has two known limits. A file with a very large number of escaped characters (such as \n or \") can be refused without a clear reason, even under the size limit. In a file made outside Workbench, edits that link to records can be refused if those records' IDs use a different format. If you can't tell why, keep the original file and report it to Kerry (who supports the RC9 pilot). Describe the error and steps with made-up examples. Don’t email real customer files or paste their contents into a message.

#### FAQ — AI

##### AI — Do I have to use AI?

No. AI is optional: it starts off each time you start Blueprint and turns off when you choose Stop Blueprint. A full engagement can be documented, checked, frozen and packaged with no AI calls.

##### AI — What can the AI see?

Only the data classes you consent to for that engagement: D1 catalog schemas and metadata, D2 business and technical text you type plus optional catalog values and descriptions, and D3 text from customer files, accepted quotes, commercial fields and sensitive references. D4 secrets are never allowed. You approve the exact outbound request or Discovery manifest before anything is sent.

##### AI — Can the AI change my engagement?

No. It only proposes. Nothing it suggests is written until a person reviews the proposed change and any citations it has, then explicitly applies it. Some proposals have no located source evidence, and the review desk says so.

##### What will Blueprint never let AI do?

Connect to email, Slack, CRM or Zoom/Teams, or transcribe audio and video. Write unreviewed drafts, compute readiness, grade tests, build packages or record acceptance. Export API keys or the private master file.

##### How do I get customer conversations into Discovery?

With AI off, read the originals and enter answers in Discovery. For optional AI, export approved messages or transcripts as supported files. Audio and video are refused. A scan without a text layer may need transcription.

Read the full original. **Inspect** stops at 32,768 characters and more can be sent. Check permission for every recipient, including a separate screener. Stop if any restriction applies or permission is unclear. Follow Approve what AI may see.

##### AI — Which AI providers work?

Choose an approved generator to draft records. The optional screener can use OpenAI or OpenRouter decision models, TypeSafe Jev or a local decision server.

##### AI — Do I need an API key?

Not for a local model server on loopback (127.0.0.1, [::1] or localhost). A remote provider needs a key entered with **Set generator key** (a remote screener needs its own, set with **Set screener key**), and it stays in memory only. Verify local servers do not forward requests before confirming. Provider charges may apply.

##### Will customer data be used to train a model?

That depends on the provider, its tier and your agreement with it. Check the provider's no-training and retention terms before you allow D3 customer text.

##### Can I use it with regulated personal data, such as health records?

Keep regulated personal information (such as health records) out with AI off, local or hosted. Practice with made-up data. Ask your compliance team before any use with regulated personal data.

##### What are pilots, and are any turned on?

The five pilots are off by default and outside normal use in RC7. A launch setting can enable a pilot for testing.

- Word matching has its own launch switch. It suggests links between records locally, without AI. You decide whether to use a suggestion.
- A separate pilot can flag sensitive text with a local AI provider. You still review the shared text.
- AI link ranking, screening for conflicting answers and matching practice mistakes to hints also depend on model checks. A switch alone does not qualify a model.

The everyday AI features work without these pilots.

#### FAQ — Sharing the materials

##### Can I give the Client AI and data safety brief to a customer?

Not yet. It is marked pending counsel review, so route it through legal review first.

##### Sharing the materials — Who can see the learning sites?

*Blueprint Discovery, Explained* is a short overview for Squire executives. It opens for anyone with the link, so they don't need to ask for access. The *Blueprint Learning Hub* is for people who will use Blueprint Factory and want the detail of how it works. It is private to invited viewers.

### Glossary

#### Glossary — The product and its two apps

| Term | Meaning |
|---|---|
| Blueprint Factory | Squire's internal tool for describing a customer integration before anyone builds it: discovery, scope, technical design, tests and review packages. It grants no permission to connect to or run anything. |
| Workbench | Write and check an engagement in your browser. How to open Workbench. |
| Guided Practice | A separate course with lessons, hints and checks. How to open Guided Practice. Use made-up data only. |
| Learning Hub | The learning path with seven steps, ten whiteboard stages or two continuous parts, optional More examples, practice files and printable guides. |
| Standalone app archive | The app archive has both launchers. If IT installed Blueprint for you, ask IT how to start it. The full pilot kit adds START-HERE.txt and an older tutorial. The current Tutorial download on the Hub has the same filename. Use the Hub copy. |

#### Glossary — Starting, saving and reopening

| Term | Meaning |
|---|---|
| Engagement | The private, editable master document for one customer project. It is saved as .squire-engagement.private.json, which is plaintext JSON. |
| Profile | The kind of engagement chosen at the start: business only, or integration design. It changes which readiness checks apply. |
| Session | Workbench's in-memory working copy of an engagement. Save it, then choose **Release and discard this session** before closing. Unreleased sessions expire after 30 minutes of inactivity. |
| Save private work | Apply pending edits first. Choose **Prepare download**, store that exact revision privately and select **I stored the downloaded revision**. |
| Where this engagement stands | The summary that opens after you open a saved engagement. It shows the revision, the latest baseline, what to check again and what is still open. |
| Compare an import | Checks an opened engagement file against the active session (identical, newer, older, conflict or a different engagement) without overwriting your work. |

#### Glossary — Meetings, Discovery and Scope

| Term | Meaning |
|---|---|
| Intake file | A short form (JSON or two-column CSV) for an order-to-cash or purchase-to-pay project, up to about 65.5 KB (65,536 bytes). **Prepare a meeting from an intake file or form** turns it into proposed questions. It is read on your computer, without AI. |
| Discovery | The first section: questions, customer answers and open items. **Promote response** turns an answer into a requirement or a decision. |
| Contradiction | A record that two or more answers to one question conflict. Both answers stay on record even after a decision settles the issue. |
| Decision | A reasoned choice that settles a contradiction or an unknown. A later change supersedes it rather than rewriting it. |
| Open decisions and follow-ups | A list of what still needs a person, worked out from the records each time. To change an item, change its record. |
| Scope | The section that holds requirements and what is in or out. |
| Business requirement | A proposed rule for the system. It starts as shareable: false. |
| shareable: false | Decisions start private and cannot be changed through **Record sharing setting**. New requirements, deliverables, outcomes, inclusions, exclusions, milestones and acceptance criteria also start private. For those records, choose **Allow external sharing** only after approval. |

#### Glossary — Technical design and evidence

| Term | Meaning |
|---|---|
| Technical design | The section that describes systems, field catalogs and mappings. |
| Mapping | A rule for how fields in the source system turn into fields in the target system. |
| Active mapping | The mapping being worked on. Live AI mapping suggestions need confirmed source and target catalog bindings; ordinary mapping checks run without them. |
| Catalog | The list of fields for one system, bound to a mapping as its source or target. |
| Golden case | A fixed synthetic input paired with the exact output (or text the expected error must contain) a mapping must produce. |
| Mapping and contract checks | Blueprint runs your examples and separately checks the technical design. Finish all mapping edits and examples before running any check. Select each mapping under **Mapping to check** and choose **Run mapping and contract checks**. When prompted, review the existing evidence, run the checks again and confirm replacement. Keep results for readiness and package review. Before edits or release, open **Review state that blocks session release**, choose **Clear reviewed mapping and contract evidence** and confirm. Your examples remain.If **Clear reviewed mapping and contract evidence** is unavailable and Workbench says the state is too large, choose **Check server session** → **Review a large session state** → **Prepare complete review**. Read every page, choose **Use reviewed server state** and confirm. Then clear the evidence. Repeat the complete review if release requires it. |
| Evidence | A record that backs a claim. When you commit an AI suggestion, Workbench records its origin. A kept Q&A answer alone stays in the session. |
| "As recorded, not protected" | The label on saved attribution and history. It means the record is plaintext and not cryptographically sealed. |
| AI evidence repair | Ordinary edits automatically update affected notes. A stale saved note or a hidden attribution that should be visible can still block freezing. Review the repair before applying it. |

#### Glossary — Baselines, packages and responses

| Term | Meaning |
|---|---|
| Baseline | A snapshot of reviewable content with a fingerprint to detect changes. Later edits leave it intact. Open readiness findings allow freezing. Blocking AI evidence issues must clear first. Save the master separately. |
| Package | Five readable files generated from one baseline for one audience: discovery.md, scope-proposal.md, technical-handoff.md, the script-free Review page (index.html) and the Package manifest (package-manifest.json). |
| Audience | **Internal** includes private material. **External review** uses shared records and neutral labels. The choice starts blank and can persist across baselines. Check it every time. |
| Create a review package | Under **9 Packages** (formerly *Prepare External review*): choose the baseline, choose the audience (**External review** or **Internal**), generate the package, inspect the pre-export check card, rehearse verified External files in **What the recipient sees**, inspect all five files under **Artifact**, and download the ZIP. |
| Package manifest | package-manifest.json: the audience plus the byte count and SHA-256 hash of each content file. It makes changes detectable (tamper-evident), not impossible. |
| Custody check | Checking that a delivered ZIP or manifest matches the baseline and audience it claims. Acceptance refuses a mismatch with no override. |
| Projection digest | A hash of the selected content, audience and versions, independent of generation time. |
| Issue receipt | A private record of the exact External review ZIP, preparer, separate reviewer, review date and delivery reference. Keep it with the private master. |
| Recorded acceptance | A staff-entered review result (accepted, accepted with conditions, or rejected) for one baseline and one audience, with Actor role, Actor reference and Source reference. It does not prove identity and does not authorize anything. |
| Response receipt | A private file linking a recorded reply to one ZIP and issue receipt. It cannot restore an unsaved reply or prove who replied. |
| Runtime authorization | Permission to connect to or run against a real system. It is always decided outside Blueprint Factory. |

#### Glossary — Delivery materials

| Term | Meaning |
|---|---|
| Client brief | One printable page made from the External review content of a baseline. It goes with the package and doesn't replace it. Squire hasn't approved its layout yet, and the page says so. |
| Estimate worksheet | A separate private file of quantities and effort in minutes. Download the JSON before switching baselines or closing. Review carried estimates again. |
| Delivery pack | Private work items, settings, tests and a walkthrough. It stays an internal draft until you load the sent ZIP, both receipts and delivery reference and meet the handoff checks. |
| Change report | A private comparison of two baselines, paired with the private manager change review showing named client-visible changes, tests to repeat, estimates to revisit and unresolved uncertainty. A revised work list may also be available as a CSV file. |

#### Glossary — Readiness

| Term | Meaning |
|---|---|
| Readiness | Five built-in checks show whether the project is ready for each kind of review or handoff. Each check is met, blocked or unavailable. Readiness is evidence for review, not approval. |
| Draft can be saved | Readiness check 1 (called *Draft preservable* in older guides): the draft can be saved. It implies nothing about completeness. |
| Business review ready | Readiness check 2: ready to be reviewed, not accepted or legally approved. |
| Scope acceptance recorded | Readiness check 3 needs a current, unconditional acceptance for the latest matching baseline with no outstanding conditions. An Internal acceptance can count here. A formal delivery pack needs an acceptance for External review. |
| Technical handoff ready | Readiness check 4: design and tests are complete enough to hand over. Synthetic tests do not prove live vendor compatibility. |
| Platform preparation | Readiness check 5: always unavailable in Workbench, because platform access is granted outside Blueprint Factory. |
| Finding | A gap in readiness. Each open finding blocks its own check. You can still freeze a baseline. AI evidence repairs are a separate check. |
| Fix this / Preview readiness impact | **Fix this** jumps to the field behind a finding. **Preview readiness impact** shows how readiness would change before you apply the edit. |
| Readiness kernel | The deterministic code that decides pass or fail. AI never computes readiness. |

#### Glossary — AI controls

| Term | Meaning |
|---|---|
| AI off by default | AI starts off each time you start Blueprint and turns off when you choose Stop Blueprint. A whole engagement can be finished with no AI calls. |
| Data classes D1 to D4 | What AI may see: **D1** catalog schemas and capability metadata, **D2** business and technical text you type (questions, answers, requirements and decisions) plus optional catalog values and descriptions, **D3** text extracted or imported from customer files, accepted quotes, commercial fields and sensitive references, *D4* secrets (never allowed). |
| AI consent | Per-engagement, named consent for which features may run and which data classes they may send. Discovery needs D2 and D3. |
| Gate 1 (outbound approval) | You approve one request or the scope of a whole Discovery run before sending. The optional contradiction screening pilot uses a batch preview. |
| Gate 2 (pre-write check) | Nothing a model suggests is written until a person selects it and commits, and the host re-checks it against the current draft. |
| Generator | The model slot that reads and drafts: OpenAI, Anthropic, Google Gemini or an OpenAI-compatible server, either local (loopback) or at a remote HTTPS address. |
| Screener | An optional second model that checks claims against excerpts. Without a separate screener, Discovery uses the generator. If the chosen screener is unavailable, screening is unavailable. |
| Loopback / keyless | A local model server on 127.0.0.1 or another loopback address ([::1], localhost) needs no key. Remote providers need **Set generator key** (and **Set screener key**), and keys stay in memory only. |
| Discovery intake | AI drafts suggestions from selected files and questions. The meeting intake file is a separate tool that works without AI. |
| Staged files | Exported customer files added for Discovery: up to 32 uploads, about 8.4 MB (8,388,608 bytes) each and about 25.2 MB (25,165,824 bytes) in total, of which one Discovery run uses at most 12 selected sources (each selected file inside a ZIP counts as one). Types: PDF, DOCX, XLSX, XML, CSV, TXT, MD, and ZIP files holding those types. |
| Bounded parser | A local file reader. It works in memory without writing files or making network calls. It has a 10-second limit and a working heap limit of about 318.8 MB (318,767,104 bytes). |
| Discovery manifest | The recipients, sources, questions and limits you approve for a run. The scan catches known credential patterns only. Review the full files yourself. |
| Proposal | An AI draft waiting for review. A run makes at most 24, each citing up to 4 source passages. |
| ProposalKind | The six Discovery groups are Question (question), Response (response), Business requirement (business_requirement), Open contradiction (open_contradiction), Unknown (unknown_draft) and Follow-up (follow_up_draft). |
| Review desk | The grouped Discovery screen where proposals start unchecked. You pick and read each citation, fill the human fields and commit. |
| Accountability fields | You supply **Respondent role** and **Respondent reference** for an answer, **Owner role** and **Condition** for an unknown or follow-up, and **Discovery reviewer role** for the selection. |
| Mapping suggestions | Select the active mapping. Import the catalogs and bind both sides. In this engagement, grant **Mapping support** with D1. Check any optional D2 disclosure before approving it. After reopening, import, bind and authorize again. Preview the request before sending. Check suggested pairs, enter the **Recorded reviewer role** and preview before accepting. Customer quotes stay out. |
| Verification help | **Explain this finding** expands a built-in local explanation without AI. When you turn optional AI on in Workbench, **Ask AI to explain** can explain a gap and draft a follow-up or unknown (the earlier rc8 kit keeps AI off). D1 covers the explanation. To save an action, authorize D2 as well before requesting it. While AI is off, **Ask AI to explain** opens settings and sends nothing. |
| Engagement Q&A | Enable **Document Q&A** in consent. Look for citations to disclosed evidence, partial support, “Not enough evidence.” or “The full answer lacks valid citation support.” Check the text yourself. **Keep answer** lasts for this session. For supported or partial results, use **Add as follow-up** when offered and review separately. |
| Local handles | Stand-in IDs such as f01, r01 or cand_01 sent to a model instead of internal record IDs. |
| Single-use receipt | Workbench handles this approval for one request automatically. Only the private issue and response receipts are files you keep for formal delivery. |
| AI readiness drawer | **Check Discovery AI readiness** or **Check Q&A AI readiness**: a list of what that AI task still needs. |
| Reply screening | A check of model replies for leaked secrets before you see them. |
| Pilot | A feature being tested. The five pilots are off by default and outside normal use in RC7. Word matching works without AI when enabled at launch. |
| Capability check | **Prepare connection tests** checks whether a model can follow the request format. It does not measure answer quality. |
| Calibration manifest | The shipped record of models measured and pinned by exact name for confidence-based features. It is empty in RC7, so review order stays in source order. The AI link ranker has its own evaluation manifest, also empty. |
| Sensitive-data levels | AI off, local AI or hosted AI. Keep regulated personal information (such as health records) out at every level. Verify that local servers do not forward requests before confirming this. |

#### Glossary — Learning materials

| Term | Meaning |
|---|---|
| Northwind | Choose **Open synthetic example (Northwind)** to practice fixing a missing purpose. Only the separate repair exercise has a stale AI evidence note. |
| Acme sandbox | Practice files for a blank engagement. For optional Discovery, stage the scope excerpt, order fields and just one kickoff transcript. Keep the instructions, answer key and practice catalogs out of Discovery. |
| Practice coach | Optional help with a practice task; the coach can use AI once you turn AI on in Guided Practice. Review the lesson, hints, question and check details in the preview before approving a request. A provider may charge. |
| Capstones | Three practice engagements with less help: meal-kit shipments, payment-to-invoice status and bike rentals. |
| v1 Blueprint (BlueprintSpec v1) | The older versioned JSON spec for systems, mappings, ownership, approval policy, evidence and golden cases. Workbench can import it. Local validation never reports it as executable. |
