# AI in Blueprint: setup, consent, local models and data safety

Version: Blueprint RC9 · Help pack v1.0
App: Both (the Workbench and the Guided Practice coach have separate AI settings)
Authority: operational reference and safety rules. For AI, consent and privacy, this file wins over every other file except the assistant's own privacy and safety rules.

This file covers what AI does in Blueprint, how to turn it on in the Workbench, how to give consent for an engagement, how to use a model on your own computer, the Guided Practice AI coach, and what data can leave your computer. AI is optional. Everything in Blueprint works with AI off.

## AI — What AI does and does not do in Blueprint

- AI is off every time Blueprint starts, and it turns off again when you choose **Stop Blueprint**.
- With AI off you can still do everything: Discovery, meeting preparation, scope, design, checks, findings, review packages and delivery materials. Blueprint's own checks run on your computer and do not use AI.
- With AI on, the Workbench can help with four kinds of task, each of which you start yourself:
  - **Discovery intake**: drafts Discovery records (questions, answers, requirements, unknowns, contradictions, follow-ups) from client files you stage and approve.
  - **Live mapping suggestions**: suggests field pairs for a mapping in the technical design.
  - **Verification help**: explains a readiness finding.
  - **Engagement Q&A**: answers a question about the engagement's own records and the passages you choose.
- AI never changes your engagement by itself. Blueprint has two approval steps:
  - *Gate 1*: you approve before anything leaves the Workbench. Single-request tasks (mapping, verification, Q&A) show the exact request. *Discovery intake* shows a manifest instead: the recipients, sources, questions, tools and scope of the run you are approving.
  - *Gate 2*: you review what the AI proposes and accept or reject it before it becomes part of the engagement.
- Secrets are prohibited (data class D4). Blueprint checks requests for things that look like passwords or keys and blocks the request with *Possible credentials blocked this request. Confirm only matches you have checked.* Remove any real secret. Choose **Confirm these false positives** only after checking every flagged match yourself. The check is a safety net, not a guarantee: never type secrets into Blueprint.
- A connection test only shows that the service answers. It says nothing about the quality of the AI's answers.

## AI — Where the AI controls are

- **Workbench:** on the Workbench start page, under **Set up AI** (a four-step guide), **AI settings** and **AI consent**. **AI consent** only appears once AI is enabled and an engagement is open. *Discovery intake* needs AI enabled and an eligible engagement open. *Verification help* and *Engagement Q&A* also need a generator. *Live mapping suggestions* also needs confirmed bindings and an active mapping whose source and target objects are both bound. A missing panel usually means one of these is not in place yet; it does not by itself mean the engagement is ineligible. **AI consent** is hidden when the engagement is not eligible for AI; if so, keep working without AI and ask Kerry.
- **Guided Practice:** under *Practice AI coach*, in **Practice AI settings**.
- The two apps have separate settings and separate keys. Turning AI on in one does not turn it on in the other.
- If **Set up AI** says *Settings are unavailable for this launch*, this launch does not allow AI settings. You can keep working with AI off; ask Kerry about an approved setup.

## Workbench — AI — Turn on AI for this launch

Before you start: use only a service, address and model that Squire has approved, and use fictional (made-up) data only: the RC9 pilot kit is for made-up data.

1. On the Workbench start page, open **Set up AI** and choose **Review settings** (or open **AI settings** directly). **Set up AI** lists four steps; its buttons (**Review settings**, **Find connection tests**, **Review engagement consent**) jump to the matching place and become available as you go.
2. Tick **Enable AI for this launch**.
3. Under the generator destination, choose a provider: **OpenAI-compatible server**, **OpenAI**, **Anthropic** or **Google Gemini**. For OpenAI, Anthropic and Google Gemini the base URL is filled in for you. For **OpenAI-compatible server** you type the base URL (for example, a model running on your own computer; see "Use a model on your own computer" below).
4. Type the model name exactly as the provider lists it. The expected version is optional.
5. Leave **Configure a separate screening recipient** unticked unless Kerry has asked you to use a second model to check the first one's claims.
6. Check the **Launch limits**: **Maximum requests**, **Maximum total request size (MB)** and **Maximum estimated tokens**. They cap what this launch can send; a request that would go over a limit is refused, so raise them if Squire allows.
7. Choose **Apply AI settings**.
8. If the provider needs a key, the key form appears under the settings: paste the key into the API key field and choose the button that sets it (for example *Set generator key*). The status changes from *Key absent* to *Key present*. Keys stay in memory for this launch only and are never saved to a file.
9. Optional: choose **Prepare connection tests**, check the full request address and the fictional test prompt, and approve the test. *Connection test passed.* means the service answered.

What you should see: *AI settings applied.*, and the banner at the top changes to *Running locally on this computer. AI is enabled. Review and approve what the host sends.* **Set up AI** now says *Settings applied for this launch. Open an engagement to review task consent. Nothing is sent just by opening these steps.* **Download launch activity** saves a record of this launch's AI activity.

Optional: **Save AI preferences** saves the provider, address, model and limits to a private settings file on this computer so you do not retype them next time. Keys, consent and permission to send are never saved; AI still starts off at every launch.

## Workbench — AI — Give AI consent for an engagement

Consent is per engagement and starts fresh every time you start Blueprint or switch engagements.

1. Open the engagement (an example or your own file).
2. Open **AI consent** (or choose **Review engagement consent** in **Set up AI**).
3. Fill in **Authorizer** (who authorized the use of AI for this engagement) and **Authority basis** (why, for example the client's written agreement or, with this pilot kit, "fictional practice data").
4. Tick each feature you allow (for example *Discovery* or *Mapping support*) and the data classes it may use:
   - D1: system, object and field structure (names and types, no business content).
   - D2: notes, requirements and other non-secret text you typed.
   - D3: text extracted from client files you staged, accepted quotes, and sensitive or commercial fields when you allow them.
   - D4: secrets or credentials, which are always prohibited.
5. For each recipient (for example *Generator recipient*), check the destination and its data-handling terms. For a model on your own computer, tick **Confirm this local endpoint does not forward requests** only if you know it keeps requests on your computer. For a custom remote server (an OpenAI-compatible address that is not on your computer), fill in **Endpoint operator**, **Retention terms** and **Training terms**.
6. For each recipient, set **Processing restriction**, **Provider restriction** and **Onward transfer restriction**. Consent can be granted only when all three are *No restriction*. If you cannot honestly choose *No restriction* for all three, stop and check with Kerry; do not grant consent.
7. Choose **Grant AI consent**. You should see *Consent recorded for this session.*

To withdraw it, choose **Revoke AI consent** (*Consent revoked.*). **Download session activity** saves an activity log of this session's AI requests: destination, model, size, usage and outcome. It does not contain the text that was sent.

## Workbench — AI — Use an AI task (the approval steps)

Every AI task follows the same pattern, so you approve what leaves your computer before it goes:

1. In the task panel, choose what to work on (for example, stage and select client files for *Discovery intake*, choose a mapping for *Live mapping suggestions*, a finding for *Verification help*, or type a question for *Engagement Q&A*).
2. Choose the task's preview button (for example **Preview discovery manifest**, **Preview live mapping request**, **Preview verification request** or **Preview question request**). For mapping, verification and Q&A, read the exact request and its recipient. For Discovery, read the manifest: recipients, sources, questions, tools and scope.
3. Approve and send (for example **Approve discovery manifest** then **Start approved discovery run**, or **Send approved mapping request**).
4. Review every proposal. Accept only what is right (for example **Commit reviewed discovery selection** or **Accept reviewed mappings**); reject the rest (**Reject all proposals**, **Reject suggestions**). For Q&A, choose **Keep answer** or **Dismiss answer**. For *Verification help*: an explanation alone has nothing to accept. If it proposes an action, review its text, owner and condition, fill in **Reviewer role**, choose **Preview action**, read any warning that accepting the action will make the frozen baseline stale, then choose **Accept reviewed action** or **Reject suggestion**.
5. Save your engagement afterwards (file 09). Accepted AI work is marked with its AI attribution.

## Workbench — AI — Use a model on your own computer (local AI)

A model running on your own computer (a *local model*) keeps the requests on your computer, as long as that program does not forward them elsewhere. It needs no API key and has no per-request charges.

A setup that has been checked with Blueprint RC9 on a 64 GB Mac: the free LM Studio app running the Qwen4 35B-A3B model. It passed Blueprint's connection and structured-answer checks. The quality of its answers compared with Claude or ChatGPT has not been measured, so judge its proposals carefully.

1. Install LM Studio, download the model, and turn on LM Studio's local server. Kerry can help with this part.
2. In the Workbench **AI settings**, tick **Enable AI for this launch** and choose the provider **OpenAI-compatible server**.
3. Base URL: http://127.0.0.1:1234/v1 (LM Studio's usual address; use the address LM Studio shows if it is different, keeping /v1 at the end).
4. Model: the model's identifier as LM Studio shows it (for this model, qwen/qwen4-35b-a3b).
5. Choose **Apply AI settings**. No key is needed for a model on your own computer.
6. When you give consent, the recipient says requests go to 127.0.0.1 *on this computer*. Tick **Confirm this local endpoint does not forward requests** only if you know LM Studio is not forwarding them. Blueprint cannot check this for you.

## Guided Practice — AI coach — Set up and use

The Practice AI coach is optional and starts off. Lessons, checks and hints all work without it. It answers only three fixed questions about the current lesson: *Why did this check fail?*, *Explain this step* and *Give me a hint*. It is not a general chat.

1. In Guided Practice, open **Practice AI settings**.
2. Tick **Enable coach**. Choose a **Provider** (OpenAI-compatible, Anthropic, OpenAI or Gemini), check the **Endpoint** (filled in for all but OpenAI-compatible; for a local model use the same base URL as the Workbench, for example http://127.0.0.1:1234/v1) and type the **Model**.
3. Choose **Apply Practice AI settings**. If the provider needs a key, paste it into **Practice provider key** and choose **Apply Practice key**.
4. Read the destination and choose **I acknowledge this destination**.
5. Optional: **Test Practice connection** sends a fixed fictional test after you approve it.
6. Pick a question in **Practice coach question**, choose **Preview coach request**, check what will be sent, then **Send coach request**.
7. Choose **Keep coach reply** or **Dismiss coach reply**.

**Clear key and disable coach** removes the key and turns the coach off. The coach sends only the current lesson, hints you have already revealed, the chosen question and your current check results.

## AI — Data safety rules

- Use made-up data only with the RC9 pilot kit. The kit's chooser page says *Use made-up data only.* Do not enter real client or engagement data; ask Kerry before any real use. The Northwind, Alder Supply and Acme examples are all fictional.
- Never type passwords, keys or other secrets anywhere except the key field in the AI settings.
- Only send material to a service Squire has approved, and check the recipient each time.
- A hosted service (OpenAI, Anthropic, Google Gemini) receives what you approve. Each provider's data terms are shown in the consent step; check the terms for Squire's account.
- Using an AI service can cost money. The launch limits cap how much one launch can send.
- Saved files are not encrypted. Keep them in a private, Squire-approved local folder, outside the Blueprint application and kit folders and outside shared or cloud-synced folders.
- The Learning Hub's *Client AI and data safety brief* is written so you can share it with a customer.

## AI — Questions people ask

- *Do I have to use AI?* No. Every feature works with AI off.
- *Can I use my company's Claude or ChatGPT chat subscription as the key?* No. The Workbench needs an API key from the provider's developer platform (or a model on your own computer). A chat subscription is not an API key. Ask Kerry or Squire IT about an API key.
- *Is my key saved?* No. Keys live in memory for one launch only.
- *Why did AI turn off?* AI is off at every start and after **Stop Blueprint**. Turn it on again in **AI settings**, and give consent again for the engagement.
- *Does consent carry over when I reopen a file?* No. AI permission, chosen files and check results never carry over from an earlier session.
- *Which AI tasks are locked?* Some extra features (for example AI link ranking and contradiction screening with a separate screener) need a special launch option and an approved model. They are not part of the normal RC9 setup. Ask Kerry.
