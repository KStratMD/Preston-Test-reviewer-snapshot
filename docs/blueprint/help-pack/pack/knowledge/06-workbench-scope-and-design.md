# Workbench Scope and Technical Design
Version: Blueprint RC9 · Help pack v1.0
App: Workbench
Authority: operational reference (exact RC9 labels). If another file disagrees about how to do something, this file wins; for AI, consent and privacy, file 10 wins; for installing, starting and stopping, file 02 wins.

This file explains how to author Scope records (requirements, outcomes, inclusions, exclusions, options, constraints, dependencies, risks, decisions, unknowns, and assumptions) and Technical design records (systems, objects, existing transports, ownership, field mappings, worked test examples, local Design aids, catalogs, and technical declarations).

## Workbench — Scope

Section 3 (**Scope**) defines what the engagement will and will not deliver, what risks and constraints apply, what decisions have been made, and what remains unknown or assumed.

All new requirements, outcomes, inclusions, exclusions, and other shareable records start private (`Keep private`). To include them in an External review package, mark them shareable explicitly under **Sharing and record changes** (file 08).

### Workbench — Scope — Requirements

The **Requirements** table lists each requirement's statement, kind, status, and sharing setting. Select **Edit** beside any active requirement to edit its statement inline (apply or cancel an inline row edit before saving, freezing, or retiring that record).

- *Adding a requirement*:
  1. Type the rule in **New requirement**.
  2. Choose **Business** or **Integration** in **Requirement kind**.
  3. Select **Add requirement**.
- *Editing a requirement statement*: Choose it in **Requirement to edit**, update **Requirement statement**, and select **Update requirement statement** (or use the inline **Edit** button in the table).
- *Retiring a requirement*:
  1. Choose the requirement in **Requirement to retire**.
  2. Enter why in **Requirement retirement reason**.
  3. Select **Retire requirement** and confirm "Retire this requirement? Its references remain, and a change request will be created."
  - *What it changes*: Marks the requirement retired while preserving its history and links, and automatically creates a change request under **Readiness** so reviewers account for the change.

### Workbench — Scope — Outcomes, inclusions and exclusions

Under **Outcomes, inclusions and exclusions**, record the goals that define success and the explicit boundaries of scope.

- *Outcomes*: Enter **Outcome statement** and select **Add outcome**. Edit an existing outcome using **Outcome to edit**, **Edited outcome statement**, and **Update outcome statement**.
- *Inclusions*:
  1. Enter **Inclusion statement**.
  2. Choose **Inclusion disposition**:
     - **Link to deliverable**: When a deliverable will cover this inclusion (link it under **Readiness**).
     - **Unresolved with owner**: When delivery coverage is not settled yet; fill in **Unresolved inclusion owner** and **Unresolved inclusion condition**.
  3. Select **Add inclusion**.
  - Edit wording with **Inclusion to edit**, **Edited inclusion statement**, and **Update inclusion statement**.
  - Change disposition with **Inclusion disposition to edit**, **Updated inclusion disposition**, **Updated unresolved owner**, **Updated unresolved condition**, and **Update inclusion disposition** (switching from unresolved to linked asks for confirmation before clearing the unresolved owner and condition).
- *Exclusions*: Enter **Exclusion statement** and select **Add exclusion**. Edit wording with **Exclusion to edit**, **Edited exclusion statement**, and **Update exclusion statement**.

### Workbench — Scope — Options, constraints, dependencies and risks

Under **Options, constraints, dependencies and risks**, add and maintain project options, constraints, dependencies, and risks:

- *Options*: **Option statement** + **Add option**; edit with **Option to edit**, **Edited option statement**, **Update option statement**.
- *Constraints*: **Constraint statement** + **Add constraint**; edit with **Constraint to edit**, **Edited constraint statement**, **Update constraint statement**.
- *Dependencies*: **Dependency statement** + **Add dependency**; edit with **Dependency to edit**, **Edited dependency statement**, **Update dependency statement**.
- *Risks*:
  1. Enter **Risk statement**, choose **Risk severity** (**Low**, **Medium**, or **High**), and optionally enter **Risk mitigation (optional)**.
  2. Select **Add risk**.
  - Edit wording with **Risk to edit**, **Edited risk statement**, **Update risk statement**, or use the inline **Edit** button on an active risk row to update the statement and handling decision together.
  - Edit severity or mitigation with **Risk details to edit**, **Updated risk severity**, **Updated risk mitigation**, and **Update risk details**.

### Workbench — Scope — Decide how to handle a risk (Standard decision helper)

At the top of **Scope**, record how each risk will be handled (every active risk needs a handling decision before business review):

1. Select the risk in **Choose a risk**.
2. Optionally use **Standard decision (optional)** to draft consistent wording:
   - Choose **Decision** (**Accept**, **Mitigate**, **Transfer**, or **Defer**).
   - Choose **Owner role** (for example, Integration architect, Engagement lead, Finance lead, Project manager, Business analyst, or Security lead).
   - Type why in **Reason**.
   - Select **Insert standard decision** to copy the formatted draft into **Decide how to handle this risk and explain why** (you can edit it freely afterward).
3. Review or type the final text in **Decide how to handle this risk and explain why**.
4. Select **Apply risk decision**.

### Workbench — Scope — Decisions and Supersede decision

Decisions settle open questions, contradictions, and unknowns. Decisions are never overwritten silently; when a choice changes later, you supersede the earlier decision so history stays intact.

- *Adding a decision*:
  1. Fill in **Decision statement**, **Decision rationale**, **Decision responsible role**, and **Decision date** (with optional **Decision time (UTC, optional)** once a date is set, and optional **Selected value (optional)**).
  2. Select **Add decision**.
- *Superseding a decision*:
  1. Choose the active decision in **Decision to supersede**.
  2. Enter **Replacement decision statement**, **Replacement decision rationale**, **Replacement decision responsible role**, and optional **Replacement selected value (optional)**.
  3. Select **Supersede decision** and confirm "Supersede this decision with the replacement and preserve its history?".
  - *What it changes*: Records the replacement decision as current and marks the prior decision superseded while keeping it visible in history.

### Workbench — Scope — Unknowns and how to resolve them

Unknowns capture open gaps that could block review or handoff.

- *Adding an unknown*:
  1. Enter **Unknown statement**, **Unknown owner role**, and **Unknown resolution condition**.
  2. Set **Critical unknown** (**No** or **Yes**) and **Stages blocked by unknown** (**None**, **Business review**, **Technical handoff**, or **Both**).
  3. Select **Add unknown**.
- *Editing an unknown*: Choose it in **Unknown to edit**, update **Owner role for selected unknown**, **Resolution condition for selected unknown**, **Selected unknown is critical**, and **Stages blocked by selected unknown**, and select **Update unknown**.
- *Resolving an unknown with a decision*:
  1. Choose the open unknown in **Unknown to resolve**.
  2. Choose an active decision in **Resolving decision**.
  3. Select **Resolve unknown with decision**.
- *Resolving an unknown with an assumption*:
  1. Choose the open unknown in **Unknown for assumption resolution**.
  2. Choose an assumption in **Resolving assumption**.
  3. Select **Resolve unknown with assumption** and confirm "Record this assumption as the unknown resolution? This replaces any existing resolution; check readiness afterward."
- *Important limit*: As noted on screen, a critical technical unknown requires a *decision* (not an assumption) for technical handoff readiness.

### Workbench — Scope — Assumptions

- *Adding an assumption*: Enter **Assumption statement**, **Assumption owner role**, and **Assumption review condition**, choose **Reviewable assumption** (**Yes** or **No**), and select **Add assumption**.
- *Editing an assumption*: Choose it in **Assumption to edit**, edit **Edited assumption statement**, **Owner role for selected assumption**, **Review condition for selected assumption**, and **Selected assumption is reviewable**, and select **Update assumption statement**.

To retire other scope records (outcomes, inclusions, exclusions, options, constraints, dependencies, risks, unknowns, assumptions) or acceptance criteria, use **Retire selected record** under **Sharing and record changes** in **Delivery** (file 08).

## Workbench — Technical Design

Section 4 (**Technical design**) describes the systems, API objects, existing transports, data ownership, field mappings, worked test examples, local Design aids, and technical declarations. Never enter real passwords, API keys, or secrets anywhere in Technical design.

### Workbench — Design — Systems

- *Adding a system*:
  1. Enter **System vendor** (for example, NetSuite or Shopify).
  2. Choose **System role** (**Not set**, **Commerce**, **ERP**, **Payments**, **Fulfillment**, **Tax**, or **Other**).
  3. Optionally describe the authentication method (never actual credentials) in **System authentication model**.
  4. Select **Add system**.
- *Editing a system*: Update vendor name with **System to edit**, **Edited system vendor**, and **Update system vendor**. Update the authentication model with **System authentication to edit**, **Authentication model for selected system**, and **Update system authentication**.

### Workbench — Design — Objects

- *Adding an object*:
  1. Choose the system in **Object system**.
  2. Enter the **API object name** (for example, `salesorder` or `Invoice`).
  3. Enter key field names in **Object key fields, one per line** (at least one key field is needed for technical readiness).
  4. Select **Add object**.
- *Editing object keys*: Choose the object in **Object keys to edit**, enter **Key fields, one per line**, and select **Update object keys**.

### Workbench — Design — Existing transports

- *Adding a transport*:
  1. Choose **Transport source system** and **Transport destination system**.
  2. Choose **Transport owner** (**Existing vendor connector**, **Partner product**, **Customer built**, **iPaaS**, or **Squire**).
  3. Optionally enter **Transport product (optional)**.
  4. Choose **Squire transport role** (**Observe and propose**, **Observe, reconcile and apply**, or **Own transport**).
  5. Select **Add transport**.
- *Editing transport product or linking evidence*: Update the product name with **Transport product to edit**, **product**, and **Update transport product**. Link a transport to an evidence record using **Transport for evidence**, **Supporting transport evidence**, and **Link transport to evidence**.

### Workbench — Design — Ownership, Consumers, and Field Overrides

- *Adding an ownership record*:
  1. Choose **Owned object**, **Owner system**, optional **Consumer system (optional)**, and **Conflict policy** (**Source wins**, **Target wins**, **Reject with alert**, **Merge field level**, or **Queue for human**).
  2. Select **Add ownership**.
- *Retiring an ownership record*: Choose it in **Ownership record to retire**, enter **Ownership retirement reason**, and select **Retire ownership record**.
- *Managing consumers* (under **Ownership consumers and field overrides**):
  - Add a consumer: Choose **Ownership for consumer**, choose **System to add as consumer**, and select **Add consumer**.
  - Remove a consumer: Choose **Consumer entry to remove** and select **Remove consumer** (confirms before removing).
  - *Imported v1 note*: If an ownership record came from an older Blueprint v1 import with raw consumer aliases, the first consumer edit warns you that the projected contract will switch from the original alias list to the selected systems (leaving the preserved original import unchanged).
- *Managing field overrides*:
  - Add an override: Choose **Ownership for field override**, enter **Override field**, choose **Override owner system alias**, and select **Add field override**.
  - Remove an override: Choose **Field override to remove** and select **Remove field override** (confirms before removing).

### Workbench — Design — Mapping Design (Create draft, Field mappings, Transformations, Examples)

Under **Mapping design**, define how fields move from a source object to a target object and add worked synthetic examples ("golden cases") that prove the rules.

#### Workbench — Design — Create mapping draft and delivery selection

1. Set **Include new mapping in delivery** (**Yes** or **No**).
2. Choose **Source object** and **Target object**.
3. Select **Create mapping draft**.

To include or exclude an existing mapping from delivery later, use **Mapping delivery selection to edit**, **Selected for delivery** (**Yes** or **No**), and **Update mapping delivery selection**.

#### Workbench — Design — Add field mapping and Update field paths

1. Choose the mapping in **Mapping for new field**.
2. If you imported and bound a catalog in **Design aids**, expand **Pick paths from the catalog** to search and select exact paths. Otherwise type **Source field path** and **Target field path**.
3. Choose **Transformation**:
   - **Direct**: Copies the source value as-is.
   - **Lookup**: Maps codes using **Lookup entries, one key=value per line**.
   - **Calculation**: Computes a value using **Calculation expression**.
   - **Concatenation**: Joins multiple source fields using **Concatenation field paths, one per line** and **Concatenation separator**.
4. Set **Required field** (**Yes** or **No**).
5. Select **Add field mapping**.

To edit paths on an existing row, choose it in **Field row to edit** (optionally using **Change paths from the catalog**), update **Edited source path** and **Edited target path**, and select **Update field paths**.

#### Workbench — Design — Update transformation

1. Choose the row in **Transformation row to edit**.
2. Choose **Updated transformation** (**Direct**, **Lookup**, **Calculation**, or **Concatenation**).
3. Enter the matching configuration: **Updated calculation expression**, **Updated concatenation paths, one per line** and **Updated concatenation separator**, or **Lookup entries to add or replace, one key=value per line**.
4. Select **Update transformation**.
- *Confirmations and limits*: Switching transformation types asks for confirmation and replaces the old configuration. Editing entries on an inline JSON lookup table confirms before rewriting the table; duplicate or prototype keys and non-string values cannot be changed through this form, while unchanged nested values are preserved.

#### Workbench — Design — Worked test examples (Quick form, Rename, Field edit)

Every active mapping selected for delivery needs worked synthetic examples so **Tests** can verify it (maximum 10 examples per mapping). Use fictional values only.

- *Quick form* (up to two scalar inputs and two scalar outputs; leave a value blank for `Null`; for larger or nested examples, use **Write a test example** in **Design aids** below):
  1. Choose **Mapping for example** and enter **Example name**.
  2. Enter **Input field name**, **Input value**, and **Input value type** (**Text**, **Number**, **Boolean**, or **Null**), plus optional **Second input field name (optional)**, **Second input value**, and **Second input type**.
  3. Choose **Expected result**:
     - **Output fields**: Fill in **Expected output field name**, **Expected output value**, **Expected value type**, and, if the example produces a second field, **Second expected field name (optional)**, **Second expected value** and **Second expected type**.
     - **Error**: Enter text the error must contain in **Expected error text** (up to 200 characters).
  4. Select **Add example**.
- *Renaming an example*: Choose **Example to rename**, enter **Updated example name**, and select **Rename example**.
- *Editing a single field inside an example*:
  1. Choose **Example for field edit**.
  2. Choose **Example field location** (**Input**, **Expected output fields**, or **Expected error text**) and **Example field action** (**Change existing scalar**, **Add member or append array item**, **Remove member or array item**, or **Replace value and type**).
  3. Enter **Example field name** (a top-level name or a JSON Pointer such as `/address/items/0/code`; escape `/` as `~1` and `~` as `~0`).
  4. Choose **Example field value type** (**Text**, **Number**, **Boolean**, **Null**, **Empty object**, or **Empty array**) and enter **Example field value** (leave empty for Null, objects, or arrays).
  5. Select **Update example field** and confirm the dialog.
- *Reminder*: Editing any field mapping or example makes earlier passing mapping checks stale. Rerun checks under **Tests** (file 07) afterward.

### Workbench — Design — Design Aids (Catalogs, Local Suggestions, Test Example Builder, and Mock vs AI)

**Design aids** sits at the top of **Technical design** (it is available only in Workbench, not in Guided Practice). Imported catalogs, bindings and suggestions are advisory and session-only: catalogs are never saved in the engagement file, and you must re-import and re-bind them after reopening a saved engagement. Two actions here do change the engagement: adding an example and recording a synthetic test review. Save private work afterwards to keep them.

#### Workbench — Design Aids — Import catalog, Bindings, and Advisory Diagnostics

- *What they are for*: Load a synthetic or approved field catalog JSON file (maximum 2 MiB) into the current session so Workbench can check field paths, suggest local name matches, and offer path pickers.
- *Steps*:
  1. Choose a catalog JSON file in **Synthetic or approved catalog JSON** and select **Import catalog**.
  2. Review the proposed object bindings (if multiple catalog objects match, the dropdown flags it as ambiguous so you choose explicitly). A preview lists each object's field paths and types.
  3. Select **Apply reviewed catalog bindings**.
  4. Select **Refresh advisory diagnostics** anytime to see catalog-dependent and catalog-independent advisory findings.
  5. Select **Clear session catalog** to drop the imported catalog from memory.

#### Workbench — Design Aids — Suggest fields and tests locally (No AI)

- *What it is for*: Runs strictly *locally* on your computer with *no AI* to propose direct field pairs (unique, same-type name matches between bound source and target catalog objects, up to 20 pairs) and a missing-required-field test example draft.
- *Steps*:
  1. Choose an active mapping in **Mapping for drafts and review**.
  2. Select **Suggest fields and tests locally**.
  3. Review the suggested pairs. Select **Apply field pair** beside a match to copy both paths into **Add field mapping** (nothing is added until you review the transformation and select **Add field mapping**).
  4. If a missing-field test draft is offered, select **Apply test draft** to load the draft input into the test example editor, supply the expected output or error yourself, and add it explicitly.

#### Workbench — Design Aids — Preview draft inputs and Write a test example

- **Preview draft inputs**: Generates local draft test inputs for the selected mapping (when fewer than 10 examples exist). Select **Edit this draft** on any proposed input to open it in the test example editor and fill in the expected result yourself.
- **Write a test example** (changes to **Use the field form** when viewing JSON): Opens a full-featured test example builder that supports more than two fields (up to 100 flat fields in the form, or nested objects, arrays, and metadata in JSON).
  1. Choose a mapping in **Mapping for drafts and review** and select **Write a test example**.
  2. Enter **Draft example name**.
  3. Under **What goes in?**, enter synthetic input fields and types (select **Add input field** for more rows).
  4. Under **What should happen?**, choose **Expected outcome** (**Output fields** or **An error**), then add output rows with **Add output field** or enter **Expected error message**.
  5. For nested fields, arrays, or metadata, select **Edit as JSON** and edit **Complete draft input JSON (fields and metadata)** and **Explicit expected JSON (fields or error)** directly.
  6. Select **Add reviewed draft example** to save the example into the engagement draft, or **Discard draft preview** to cancel.

#### Workbench — Design Aids — Record synthetic test review

- *What it is for*: Records an operator-entered review note for the selected mapping's synthetic tests.
- *What it needs first*: The selected mapping needs applicable tests, at least one example, and passing results for the current design (run the checks under **Tests** first). The reviewer role and statement must not be blank. Use a separate reviewer if your process requires it; Blueprint records the role you type but does not check who you are.
- *Steps*: Choose the mapping in **Mapping for drafts and review**, enter **Reviewer role (operator-recorded)** and **Review statement**, and select **Record synthetic test review**.
- *Limits*: This review is operator-recorded attribution only; it never replaces current passing tests and never authenticates the reviewer.

#### Workbench — Design Aids — Optional mapping suggestions (What Is AI and What Is Not)

It is important not to confuse three different suggestion tools in Technical design:

1. **Suggest fields and tests locally**: 100% local, deterministic name-matching and missing-field drafting. Uses *no AI* and sends nothing off your computer.
2. **Optional mapping suggestions** (the sub-panel inside **Design aids**): This panel is a *scripted mock* replay harness, *not* a live AI model and *not* execution approval. In standard RC9 launches it shows "Suggestions are not configured. Manual editing remains available." Only if a scripted mock replay is configured at launch do its controls unlock (**Preview suggestion request**, **Exact outbound request**, **Request SHA-256**, **Request scripted mock suggestions**, **Check suggestion status**, **Cancel or reject all suggestions**, **Preview selected suggestions**, **Complete proposed field mappings**, **Advisory diagnostics before and after**, **Suggestion reviewer role (operator-recorded)**, and **Accept reviewed suggestions**). Enum values stay excluded unless you opt in per side.
3. *Live optional AI mapping suggestions*: Available only when AI is turned on for this launch and consented for this engagement (with D1 consent and confirmed source and target catalog bindings). For how to set up and run live AI mapping suggestions safely, see file 10.

### Workbench — Design — Technical Declarations, Exceptions, Applicability, Rules, Security, and Operating Notes

Below **Design aids**, additional forms record supporting technical details:

- **Apply technical declarations**: Records **Architecture summary**, **Architecture diagram text**, and **Implementation notes**.
- **Add exception declaration**: Records **Exception identifier**, **Exception type**, **Exception description**, **Exception severity** (**Low**, **Medium**, **High**), and **Exception disposition**.
- **Update technical applicability**: Marks **Integration design** or **Mapping tests** (under **Technical applicability section**) as **Applicable** or **Not applicable** (under **Technical applicability value**), with **Reason for technical inapplicability** required when marking **Not applicable** (for example, on a **Business only** engagement).
- **Apply operating notes**: Records private **Operating notes** (omitted from External review packages).
- **Update security requirement**: Edits **statement** on a selected **Security requirement to edit**.
- **Update rule description**: Edits **Updated rule description** on a selected **Rule to edit**.
