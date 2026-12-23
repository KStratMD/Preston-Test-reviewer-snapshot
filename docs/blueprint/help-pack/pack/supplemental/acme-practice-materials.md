# FICTIONAL EXAMPLE: Acme practice materials (kickoff transcripts and SOW excerpt)

Version: Blueprint RC9 · Help pack v1.0
App: Both
Authority: fictional practice input only.

Made-up meeting transcripts and a statement-of-work excerpt to practice with. Everything about Acme is invented.

## SYNTHETIC PRACTICE DATA -- NOT A REAL CLIENT
## Acme Kickoff Call Transcript Export (Structured Variant)

*Topic:* Order-to-Cash Tax Authority, Discounts & 3PL Readiness

[00:04:12] *Facilitator:* Welcome everyone. Let's confirm question Q-01 cleanly for the record: *Which system owns final promotional discount and tax calculation authority on paid Shopify orders?*

[00:05:08] *Rachel Meyer (Finance Lead -- CFO Office):* From Finance and audit compliance, *NetSuite ERP strictly owns final promotional discount and line-level sales tax authority* on every paid order and credit memo. Even when checkout passes preliminary totals from Shopify, NetSuite recalculates final tax jurisdiction rules and overrides discount posting before ledger close.

[00:07:22] *Devon Brooks (Ops Lead -- Ecommerce Operations):* Hold on -- on Shopify Plus flash sales and bundle promos, *Shopify Checkout locks the final promotional discount and customer-charged tax receipt* at payment capture, and Ops requires NetSuite to book the exact captured Shopify totals without recalculating them so customer invoices never drift from credit-card settlements.

[00:09:40] *Facilitator:* That is a direct conflict on Q-01 -- we'll keep both answers side by side and record it for a formal Finance vs. Ops decision before business review sign-off. Moving to EDI logistics: who owns collecting the signed EDI 850 sample from Acme 3PL?

[00:10:15] *Devon Brooks (Ops Lead):* Put that follow-up on *engagement_lead* -- condition: *obtain signed EDI 850 payload sample from Acme 3PL warehouse before mapping review*.

[00:11:30] *Rachel Meyer (Finance Lead):* One last open gap: Q3 launches Canadian and UK gift cards. Nobody has defined *multi-currency gift card redemption tax liability* yet -- assign that unknown to *solution_architect* with condition: *resolve allocation rule before technical freeze*.

## SYNTHETIC PRACTICE DATA -- NOT A REAL CLIENT
## Acme Kickoff Call Notes (Natural-Speech Variant)

Monday morning sync with Rachel (Finance), Devon (Ecommerce Ops), and Priya (Project Lead).
Goal: align on how Shopify Plus orders land in NetSuite before mapping starts.

Priya: Thanks for jumping on. Before we wire up the order sync, I want to make sure everyone agrees on which system has the final word on promotional discounts and sales tax once an order is paid.

Rachel: On the accounting side, NetSuite has to be the system of record for tax and promo discounts. Shopify can estimate tax at checkout and pass its numbers over, but before we close the daily ledger NetSuite recalculates the jurisdiction rules and posts the authoritative tax and discount lines. Otherwise our state filings won't tie out.

Devon: Wait, hold on -- that's going to break our customer receipts on flash sales and bundle promos. When a shopper checks out on Shopify Plus, Shopify locks the promo discount and charges their card for that exact tax amount. If NetSuite recalculates and changes the numbers after the fact, the invoice won't match the credit card settlement and customer support gets flooded. NetSuite needs to book the captured Shopify totals as-is.

Priya: Glad we surfaced that now instead of during testing. I'll keep both positions written down so Finance and Ops can make a formal call before we ask the sponsor to review scope. Quick check on the warehouse side -- do we have a real EDI 850 sample from Acme 3PL yet?

Devon: Not yet. They promised a signed test file last week, so somebody needs to chase them down before we start reviewing field mappings. Priya, can you track that down before mapping review?

Priya: Yes, I'll own getting the signed EDI 850 test payload from Acme 3PL before mapping review. Anything else still up in the air?

Rachel: One thing for Q3 -- marketing is rolling out Canadian and UK gift cards, and nobody has figured out how multi-currency gift card redemptions split tax and store credit liability. We don't have an answer today, so our solution architect needs to sort out that allocation rule before we freeze technical design.

Priya: Got it. And just to confirm the baseline timing from the SOW: every paid Shopify order in PaidSettled status still has to sync its final line-level tax and subtotals into NetSuite before the 11 PM UTC daily close, and we're leaving legacy store POS hardware and warehouse robotics for Phase 2.

Rachel: Correct.
Devon: Agreed on the close cutoff and Phase 2 boundary.

## SYNTHETIC PRACTICE DATA -- NOT A REAL CLIENT
## Acme Commerce -- Order-to-Cash Integration Statement of Work (Excerpt)

**Engagement**: Acme Shopify Plus to NetSuite Order-to-Cash (O2C) Sync
**Profile**: Integration Design (Synthetic Sandbox Fixture)

### 1. Business Outcomes & Scope Inclusions
- Sync paid online orders from *Shopify Plus* into *NetSuite ERP* within 15 minutes of payment capture so Finance closes daily revenue without manual journal re-entry.
- In scope: Shopify Order creation webhooks, settlement reconciliation, tax line mapping, and daily close verification.
- Out of scope: Legacy point-of-sale hardware upgrades and warehouse Robotics software (separate Phase 2 contract).

### 2. Authoritative Tax & Close Requirements
- All paid Shopify orders in settlement status PaidSettled must sync final line-level sales tax totals and order subtotals to NetSuite before the 11:00 PM UTC daily close cutoff.
- Refund and partial-return credit memos recalculated in NetSuite must preserve original invoice external order references.
- Warehouse fulfillment relies on an EDI 850 shipping dispatch from Acme's 3PL provider. Signed sample EDI 850 test payloads from the 3PL warehouse remain outstanding before technical mapping review begins (Owner target: engagement_lead).

### 3. Known Open Architecture Questions
- *Q-01:* Which system owns final promotional discount and line-level tax authority on paid Shopify orders before NetSuite posting?
- *Q-02 (Unknown for triage):* How will multi-currency gift card redemptions allocate tax and store credit liability in Q3 rollout? Resolution condition: resolve before technical design freeze (Owner target: solution_architect).
