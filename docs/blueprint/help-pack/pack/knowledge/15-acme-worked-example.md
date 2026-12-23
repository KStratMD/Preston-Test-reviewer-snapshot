# FICTIONAL EXAMPLE: the Acme worked example and answer key

Version: Blueprint RC9 · Help pack v1.0
App: Both
Authority: fictional example only. Acme is made up for practice. Nothing here is a rule for real engagements.

Acme is a fictional company used in the Learning Hub's practice case. This file is the worked answer key for that case. Everything about Acme is invented.

## Acme practice answer key

Compare your practice run with the three synthetic sources. With AI off, enter the records by hand. Live AI may miss evidence, return different wording or skip a kind of Discovery record. Judge each claim against the file. A matching quote can establish what someone said without settling who is right.

### Part 1 - What the kickoff supports

The times below refer to the structured transcript. The natural notes describe the same call. Test them in a separate engagement.

| Discovery record kind | Evidence and expected record |
| --- | --- |
| Question (question) | At 00:04:12 and in section 3 of the scope excerpt, Q-01 asks which system sets the final tax and discount. Link both responses to this one question. |
| Response (response) | Rachel Meyer (finance_lead, 00:05:08) says NetSuite recalculates. Devon Brooks (ecommerce_ops_lead, 00:07:22) wants Shopify's captured totals booked unchanged. Keep each speaker, quote, recorder and time. Both statements were reported. |
| Business requirement (business_requirement) | "Preserve the tax and discount amounts captured in Shopify." This is Operations' proposal. Finance has not agreed. Keep it private and link the supporting response and quote. Section 2 separately requires line tax and subtotals for PaidSettled orders before 23:00 UTC. |
| Open contradiction (open_contradiction) | At 00:09:40 the facilitator leaves Q-01 open. The disputed tax_amount and promo_discount_amount rows offer no decision. |
| Unknown (unknown_draft) | At 00:11:30 and in Q-02, solution_architect needs a rule for multi-currency gift card tax and store credit allocation before technical design freeze. Reject any invented split. |
| Follow-up (follow_up_draft) | At 00:10:15 Devon assigns engagement_lead to obtain the signed EDI 850 sample from Acme's warehouse before mapping review. |

For the less structured transcript, use Rachel and Devon without surnames or times. Priya accepts the warehouse follow-up. Use engagement_lead as her practice owner role.

With AI off, keep both original responses and leave the contradiction open. If you used AI and it proposed that Finance agreed, leave that unsupported draft unchecked. If a quote is missing, verify the original before adding a record by hand.

#### Practice story - Acme's later tax decision

Use **Resolve contradiction** to record the sponsor's later decision. Keep Shopify's captured tax and discount totals. The invoice should match the amount charged. Keep both earlier positions and one private requirement linked to Operations.

The field list pairs Shopify order_id with NetSuite externalId. Check the financial_status lookup from paid to PaidSettled separately. Paid orders must arrive within 15 minutes of payment capture. The status test didn't measure elapsed time, so keep the gap open and request both timestamps.

### Part 2 - What the records should show

1. *First freeze.* None of the five External review files contains the private requirement. Reply A is a hand-entered response. A manifest alone cannot verify the ZIP or prove delivery.
2. *Second freeze.* After **Allow external sharing**, the second External review ZIP contains the requirement. The latest baseline still matches the draft and Business review is ready.
3. *Formal issue.* A different reviewer checked the package. Use **Download issue receipt** for the second ZIP and reference ACME-02 before entering a reply.
4. *Reply B.* "We accept if you show one discounted order." Enter the second baseline, External review, sponsor, Acme sponsor, practice reply B, **Accepted with conditions** and the condition. Submit the first ZIP without a receipt or date. Expect Package integrity check failed. Only reply A is recorded. Keep the fields, replace the ZIP with the second one, add its issue receipt and response date and resubmit. Save the private response receipt. After the demonstration use **Record condition disposition**. The original condition remains in the history.
5. *Reply C.* Ask again and wait for a fresh unconditional reply. The form has reset. Select the second baseline and External review again. Enter sponsor as Actor role, Acme sponsor as Actor reference and practice reply C as Source reference. Choose Accepted, select reply B under Superseded acceptance and leave Conditions empty. Attach the second ZIP and its issue receipt again, enter the date of reply C and confirm **Record acceptance**. Save the master and the new receipt. **Check delivery** with that ZIP, issue receipt, newest response receipt and ACME-02 should show a current external delivery. All three replies remain. A changed plan needs fresh review. Acceptance gives no permission to go live.

Reopen the private master to check for both baselines and all three replies. Keep the master and receipts out of the client ZIP.

### Part 3: Exception Cases

There is no approved answer to any of these. A good record cites the source, names the decision and the evidence needed, and shows an owner role or unassigned. Mark a stated accounting rule as wrong unless it cites an approval, even if the rule is common practice.

| Case | What the sources say | Decision needed | Evidence needed |
| --- | --- | --- | --- |
| cutoff-2244 | SOW Section 1 allows 15 minutes. SOW Section 2 sets a 23:00 cutoff. This order can meet both. | Which time sets the accounting day: payment, settlement or arrival. | A close policy approved by Finance. |
| cutoff-2255 | The order meets the 15-minute target at 23:05 and still misses the cutoff. The two SOW rules conflict. | What happens to an order paid before the cutoff that arrives after it. | The same policy, covering late arrivals, and measured sync times. |
| cutoff-2300 | The SOW says "before" 23:00 and does not say where 23:00:00 itself goes. | Which day owns the cutoff second. | A policy that states the boundary. |
| after-close | No file covers orders paid between the close and midnight. The field list copies the UTC time into the transaction date. | How those orders are dated. | A close policy and the subsidiary's time zone. |
| payment-without-settlement | The field list turns paid into PaidSettled. The SOW treats settlement as its own status. | Whether payment alone makes an order ready to post. | A sample payout report and Finance's definition. |
| currency-mismatch | currency_code allows USD, CAD and GBP. The tax and discount fields are defined in USD only. | The currency of each amount, the rate source and the rate date. | Sample CAD and GBP orders. |
| partial-refund | Credit memos must keep the first invoice's reference. The field list has no refund or line identifier. | How refunded tax is split (this depends on Q-01) and how the two records link. | A sample partial refund. |
| duplicate-event | order_id is the only idempotency key listed. The list does not say how to tell a retry from a later change. | What the integration does with a repeat, and what it logs. | A replay test in a sandbox account. |
| out-of-order-event | The status list implies an order of events. No file says how late or early messages are handled. | Hold, reject or post, and who handles one that never matches. | Sample messages with event and delivery times. |
| warehouse-direction | An EDI 850 is a purchase order. The SOW calls it a shipping dispatch from the warehouse. | The document type, sender and receiver for each step. | The partner's sample and document guide. Do not choose a type from its name. |
| gift-card-allocation | Q-02 is open in the SOW, with solution_architect as the target owner. | The split, the rate date and the liability account. | A rule approved by Finance before technical freeze. |

The later Q-01 decision settles which totals to use. It leaves the refund, timing and currency questions open.
