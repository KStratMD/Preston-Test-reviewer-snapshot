# Blueprint Factory Workbench

From a trusted checkout with dependencies installed, run
`npm run blueprint:workbench`. From the offline package, use the Workbench
launcher in the [package README](../../../scripts/blueprint-standalone/template/README.md).
Open the exact local address the launcher prints.

Synthetic data by default. Use real engagement data only when you are authorized.
AI features need AI consent for each engagement.

## Optional AI

The browser connects to Workbench over loopback. Workbench starts with AI off.
Ordinary authoring, repair, checks and packages work offline.
Set `BLUEPRINT_AI=off` before launching to hide the AI panels and refuse AI
requests for that launch. The switch accepts `off` in any case and ignores
surrounding whitespace. Workbench still checks saved AI evidence.
**AI settings**
shows the applied destination, model and request limits. After you review and
approve a test, the Workbench host resolves the configured destination and
sends the approved synthetic request. Other AI requests require the relevant
session consent and approval. Review the displayed data classes and each
recipient's terms, including onward transfer. Your provider may charge for use.

Save preferences writes the destinations, models and limits to a private file
in `~/.blueprint-ai/`. Keys and session consent stay in memory. Activity downloads
record attempt metadata. Review AI evidence in Workbench as recorded,
unprotected material. When an edit leaves AI-evidence notes or visibility out of date,
**Readiness and traceability → AI evidence** offers a local before-and-after repair card
(**Update AI evidence notes** for stale notes or **Restore AI attribution visibility** for
visibility-only warnings; compare **Current value** vs. **Proposed value**, then **Apply this repair**
or **Cancel repair preview**); clearing pending `notes` or `visibility` repairs is required before
**Freeze baseline**.

Once AI is configured and enabled via **Apply AI settings** (**Save AI preferences** is optional persistence) on an eligible session, **Discovery intake**, **Verification help**, and **Engagement Q&A** appear automatically, while **Live mapping suggestions** remain hidden until an active mapping has confirmed catalog bindings for both source and target objects. Actually sending previewed requests requires granting session **AI consent** (including **Confirm this local endpoint does not forward requests** for loopback endpoints), plus registering a key (`registry.authKey`) via **Set generator key** (or **Set screener key**) for remote destinations; keyless loopback destinations work without a registered key across **Discovery intake**, **Live mapping suggestions**, **Verification help**, and **Engagement Q&A** (a separate remote screener still requires its own key to use that screener; otherwise a generator-only manifest marks screening unavailable without forwarding to it):
1. **Discovery intake**: register a generator key via **Set generator key** when using a remote destination (optional on loopback; any separate remote screener also requires its own key to use that screener), grant **D2 and D3** (and confirm non-forwarding on loopback) in Discovery consent, choose files under **Discovery files**, click **Stage discovery files**, check **Include** on desired sources, inspect extracted text, run **Preview discovery manifest** → **Approve discovery manifest** → **Start approved discovery run**, select proposals, check quotes (or **No located source evidence**), complete required proposal fields (such as **Owner role** and **Condition** on a follow-up or unknown), enter **Discovery reviewer role**, and select **Preview discovery selection** → **Commit reviewed discovery selection**.
2. **Live mapping suggestions**: select an active mapping with confirmed catalog bindings for both source and target objects, click **Preview live mapping request** → **Send approved mapping request**, select suggestions, enter **Recorded reviewer role**, and select **Preview mapping acceptance** → **Accept reviewed mappings** (distinct from **Technical design → Design aids → Optional mapping suggestions**, a scripted replay when configured).
3. **Verification help**: choose a readiness finding, preview & send the request, and inspect the explanation and citations; when the response includes an example follow-up or unknown draft, review/complete it and select **Preview action** → **Accept reviewed action** (explanation-only responses have no draft to commit); deterministic checks still decide readiness.
4. **Engagement Q&A** *(consent label: **Document Q&A**)*: ask a question, inspect support & citations, keep/dismiss for the session, or add a follow-up via separate review.

If Workbench shows a restart notice, close the launcher and restart with only
`--no-deprecation`, `--no-warnings`, or `--enable-source-maps` as optional Node
flags. The restart page locks out Workbench file and AI actions.

See the full-checkout onboarding kit under `explainers/blueprint-factory/` (`tutorial-plan.md`, `first-30-minutes-card.html`, `starter-engagement.squire-engagement.json`, `video.html`/`video.mp4`, and `video-ai.html`/`video-ai.mp4`; omitted from the reviewer mirror and standalone tarball) for guided walkthroughs.

## Authoring

In **Start an engagement**, enter a synthetic title, customer reference and
responsible staff role, pick a profile, and select **Start**. Then set the purpose
under **Engagement** and choose **Apply context edits**. Use the section links to
move through the document.
Watch the record header for the revision and whether it is stored.

Apply pending edits before saving. Choose **Go to save options** and
**Prepare download**. Verify the downloaded file is in your chosen location
before selecting **I stored the downloaded revision**. Keep your plaintext
originals and downloads in an approved location. Explicitly release each
session after saving and before refreshing or closing. Older downloads remain
on disk after release. Unreleased sessions expire after 30 minutes of inactivity
or when the server stops. Refreshing can lose the session credentials and access
to unsaved work.

## Preparing, following up and resuming

- **Prepare a meeting from an intake file** reads a short intake file and proposes questions. A person chooses what to add.
- **Open decisions and follow-ups** lists what still needs a person, worked out from the records. Drafts hold only reviewed wording, and nothing is sent. Due dates stay in a private file that you download.
- **Where this engagement stands** opens by itself after you open a saved file. It names the engagement, revision and latest baseline, then lists what to check again and what is still open. Mapping check results, AI permission and chosen files do not carry over from an earlier session.
- After a freeze, a recorded response or new answers, Workbench asks for a private save. The session counts as stored only after you confirm that you stored the downloaded file.
- **Compare an import** says how another copy differs from the open draft. It never replaces the draft without your choice, and a later revision number does not show that a copy holds the other copy's changes.

## Issuing a package and preparing delivery materials

Packages are generated and downloaded under "Delivery and acceptance". The Workbench does not send them.

- **Formal issue and delivery check** ties one External ZIP to the person who prepared it, a different reviewer and the delivery reference. Download the issue receipt and keep it with the ZIP. A response counts as current only with that ZIP, its receipt, the response receipt and the delivery reference typed again.
- **Prepare delivery materials** makes files from the baseline you choose. The client brief is one printable page built from the External content of that baseline. It says "Discussion draft" unless the issued ZIP and its receipt are chosen under "Check a delivered ZIP". It does not replace the package and nobody accepts it. Squire has not approved its layout yet.
- The **estimate worksheet** lists one row for each piece of work in the baseline: open questions, deliverables, mappings, tests, reconciliation, cutover, training and support. You enter a quantity and a range of whole minutes, a reason and a reviewer. A row without numbers stays "Needs estimate" and the subtotal says it is incomplete. The worksheet has no rates or prices. To continue later, download the `.private.json` file and choose it again. On a newer baseline the numbers come back, but every row needs a new review.
- The **delivery pack** is a private ZIP for the delivery team: `work-items.csv`, `configuration.csv`, `uat.csv`, `walkthrough.md` and a manifest. It says "Internal draft" and lists what is open until the client response and the readiness checks are current for that baseline. Expected results that nobody stated stay blank. Import rows by `item_key`: the same record keeps its key on every export, so update the existing item when the revision differs. A cell that a spreadsheet could run as a formula gets "Text: " in front. The Workbench refuses a cell that a spreadsheet cannot keep, and names its file, row and column.
- The **change report** compares an earlier baseline with the chosen one. It follows the recorded links to the work, estimates and tests to check again, and lists changes that nothing links to. It creates and closes no tasks. A new baseline always needs a new client response.

Nothing here is saved in the engagement file. Changing the draft, the baseline or a chosen file clears the preview.

## Oversized documents and repair

If an edit reports that an already oversized document requires repair, the
repair panel lists the eight eligible fields and their sizes. Choose one field,
enter a shorter value, review the complete before and after values, and confirm.
Cancel sends no repair and keeps the typed text. Each confirmed repair changes
only that field; the workbench may require several reductions or external repair.
Retained baselines and import originals are not changed. Review and clear session
evidence or cancel staged saves and imports before repairing.

Source files and formatted saves are limited to 5 MiB. Normalized document
admission is limited to 10 MiB. Ordinary HTTP request bodies, mapping compute
input and the document input for package generation are limited to 1 MiB.
File admission and field catalog import
have separate request allowances for encoding files of up to 5 MiB and
2 MiB, respectively.

## Session requests and recovery

Session creation returns `mutationEpoch` with the session. Direct API callers
must pass the current integer as `mutationEpoch` on POSTs to an existing session.
HTTP clients send it as `X-Workbench-Epoch`. Clients that omit it receive 422, and
clients using an older epoch receive 409. GET inspection does not fence a
request and does not settle a previously unknown outcome.

For an existing session with an unknown mutation outcome, an authenticated
`POST /api/workbench/session/recovery-fence` carries the captured epoch and a
random 64-hex `fenceId`. The fence advances the epoch only when all accepted
session mutations have drained. Repeating the same fence ID and captured epoch
returns its receipt while it is still current. A different fence at an old
epoch is refused. The fence invalidates the untouched-session cleanup token and
the previous release guard. After fencing, inspect and explicitly review the
current session before selecting it; do not retry the uncertain mutation
automatically. The fence does not determine whether that mutation previously
completed.

An unknown standalone creation or unknown `new_session` import can leave a
session whose identity is unavailable. A session fence cannot settle that
outcome. The UI keeps recovery blocked for those cases; launch-scoped creation
receipts are not implemented.
