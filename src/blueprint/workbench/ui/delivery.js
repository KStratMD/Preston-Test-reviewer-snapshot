/* global self, document, window, Option */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchDelivery = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_FILE_BYTES = 5 * 1024 * 1024;
  const MAX_RECEIPT_BYTES = 64 * 1024;
  const STATES = {
    unverified: 'Not verified.',
    manifest_only: 'The manifest matches the issue receipt. The ZIP itself was not checked.',
    zip_checked: 'The ZIP matches the issue receipt. No response is tied to it yet.',
    response_recorded: 'A response is recorded for this ZIP, but it does not count as current.',
    current_external: 'This ZIP has a current External response.',
    stale: 'Out of date.',
  };
  const REASONS = {
    invalid_request: 'Fill in every field in the form, then try again.',
    invalid_input: 'Fill in both names, the review date and the delivery reference.',
    invalid_review_date: 'The review date is before this package was made, or later than tomorrow. Enter the day the reviewer read this package.',
    same_reviewer: 'The reviewer has to be a different person from the preparer.',
    issue_receipt_missing: 'Choose the issue receipt that was made when this package was prepared.',
    issue_receipt_invalid: 'The issue receipt could not be read. Choose the original file.',
    engagement_mismatch: 'The issue receipt belongs to another engagement.',
    baseline_mismatch: 'The issue receipt or package does not match a baseline in this engagement.',
    zip_missing: 'Choose the exact ZIP that was sent to check the package itself.',
    package_audience_mismatch: 'The package is not an External review package. Generate one for External review.',
    package_integrity_mismatch: 'The package is damaged, or it does not match this baseline. Use the ZIP that was downloaded here.',
    package_too_large: 'The engagement is over the 1 MiB package limit, so it cannot be checked here.',
    zip_differs_from_issue: 'These are not the files named on the issue receipt. A regenerated package is a different package, even with the same scope.',
    draft_changed_since_baseline: 'The draft changed after this baseline was frozen. Freeze a new baseline and send a new package.',
    newer_baseline: 'A newer baseline exists. Use the newest baseline and send a new package.',
    not_ready_for_review: 'Business review still has gaps. Settle them under Readiness before a formal issue.',
    evidence_repairs_open: 'Some AI-evidence repairs are still open. Finish them before a formal issue.',
    external_refreeze_required: 'This baseline cannot be sent outside for the current draft. Freeze a new baseline first.',
    package_failed: 'This baseline holds content that cannot be sent outside. Review it, then freeze a new baseline.',
    response_receipt_missing: 'No response receipt was given. Choose it, or record the response first.',
    response_receipt_invalid: 'The response receipt could not be read. Choose the original file or rebuild it.',
    response_mismatch: 'The response does not belong to this issue receipt and package.',
    response_before_review: 'The response is dated before the package was reviewed. Check both dates.',
    response_predates_package: 'The response was recorded before this package was generated, so it answered something else.',
    date_after_recording: 'The review or response date is later than the day the response was recorded. Check both dates.',
    invalid_response_date: 'Enter the date of the response as a real calendar date.',
    response_fields_missing: 'The saved response has a blank role, name or source, so a receipt cannot name it.',
    receipt_too_large: 'The role, name or source is too long for a receipt. Shorten it, for example to a ticket number.',
    response_already_recorded: 'This response is already in the history. Use "Rebuild a response receipt" instead of recording it again.',
    response_revoked: 'The response was revoked.',
    response_superseded: 'A later response replaced this one.',
    response_rejected: 'The client rejected this package.',
    conditions_open: 'The response has open conditions. Settle each one, then record the reconfirmation.',
    awaiting_reconfirmation: 'The conditions are settled, but the client has not reconfirmed yet.',
    later_response_recorded: 'A later response is in the history. Review it, and revoke it if it was recorded by mistake.',
    delivery_not_confirmed: 'Type the delivery reference from the message or ticket you sent, not from the receipt.',
    delivery_reference_mismatch: 'The delivery reference you typed differs from the issue receipt. Check which message carried this ZIP.',
    delivery_check_failed: 'The files could not be checked. Nothing was changed.',
    baseline_invalid: 'This baseline is damaged and cannot be used. Freeze a new baseline.',
    estimate_file_invalid: 'The saved worksheet could not be read, or it was edited outside the Workbench. Choose the original .private.json file.',
    other_engagement: 'That file belongs to another engagement.',
    count_invalid: 'The quantity has to be a whole number, zero or more.',
    minutes_not_whole: 'Minutes have to be whole numbers, zero or more.',
    range_reversed: 'The low number is above the high number.',
    total_unsafe: 'The total is too large to add up exactly. Check the quantity and minutes.',
    same_baseline: 'Choose two different baselines.',
    baseline_order: 'The earlier baseline has to be older than the baseline above. Swap them.',
    other_client: 'The two baselines name different clients. Compare them by hand.',
    cell_formula: 'This cell starts with a character that a spreadsheet can run as a formula (=, +, - or @). Reword the record, freeze a new baseline and try again.',
    cell_control_character: 'This cell holds a character that a spreadsheet cannot keep. Retype the text in the record, freeze a new baseline and try again.',
    cell_too_long: 'This cell is longer than a spreadsheet allows. Shorten the record, freeze a new baseline and try again.',
    row_unknown: 'A row does not belong to this baseline. Open the worksheet again.',
    row_repeated: 'A row was sent twice. Open the worksheet again.',
    secret_detected: 'This content looks like it holds a password or key. Remove it, then try again.',
    session_changed: 'The engagement changed while the files were checked. Try again.',
  };
  const OTHER = 'The files could not be checked. Nothing was changed. Check the session and try again.';
  const explain = code => Object.hasOwn(REASONS, code ?? '') ? REASONS[code] : OTHER;
  const describeState = result => [Object.hasOwn(STATES, result.state) ? STATES[result.state] : STATES.unverified, ...result.reasons.map(explain)].join(' ');

  function toBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    return window.btoa(binary);
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  /** Receipt names stay inside this pattern, whatever the file says. */
  const nameFor = (kind, id) => `delivery-${kind}-${/^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : 'receipt'}.private.json`;
  function saveResponseReceipt(text) {
    let id = ''; try { id = JSON.parse(text).acceptanceId ?? ''; } catch { /* Use the plain name. */ }
    download(nameFor('response', id), text);
  }

  const chosenFile = id => document.getElementById(id).files?.[0] ?? null;
  const optional = (name, value) => value === undefined || value === '' ? {} : { [name]: value };
  /** Reads the chosen files and runs one action at a time. A newer click or a changed form drops the older answer. */
  function createRunner({ clear, fail, working }) {
    let sequence = 0; let previous = Promise.resolve();
    async function run(files, action, done) {
      clear();
      const mine = sequence;
      for (const [chosen, limit] of files) {
        if (chosen && chosen.size > limit) { fail(`"${chosen.name}" is too large to check here.`); return; }
      }
      working('Checking the files...');
      const earlier = previous; let finished; previous = new Promise(resolve => { finished = resolve; });
      try {
        await earlier;
        if (mine !== sequence) return;
        let contents;
        try { contents = await Promise.all(files.map(async ([chosen, , kind]) => !chosen ? undefined : kind === 'zip' ? toBase64(new Uint8Array(await chosen.arrayBuffer())) : chosen.text())); }
        catch { if (mine === sequence) fail('A file could not be read. Choose it again.'); return; }
        if (mine !== sequence) return;
        const answer = await action(contents);
        if (mine !== sequence) return;
        if (answer.ok) done(answer);
        else fail(answer.needsEdits ? 'Apply or discard your unsaved edits first.' : answer.stale ? REASONS.session_changed : explain(answer.error), answer);
      } finally { finished(); }
    }
    return { run, drop: () => { sequence++; } };
  }
  /** The files and reference chosen under "Check a delivered ZIP", as [files to read, how to name what was read]. */
  function chosenEvidence() {
    const bundle = chosenFile('delivery-check-package');
    const isManifest = !!bundle && (bundle.name.toLowerCase().endsWith('.json') || bundle.type === 'application/json');
    const typed = document.getElementById('delivery-check-reference').value;
    return [[[bundle, MAX_FILE_BYTES, isManifest ? 'text' : 'zip'], [chosenFile('delivery-check-issue'), MAX_RECEIPT_BYTES, 'text'], [chosenFile('delivery-check-response'), MAX_RECEIPT_BYTES, 'text']],
      ([content, issueReceipt, responseReceipt]) => ({ ...optional(isManifest ? 'manifestJson' : 'zipBase64', content), ...optional('issueReceipt', issueReceipt), ...optional('responseReceipt', responseReceipt), ...optional('confirmedDeliveryRef', typed) })];
  }

  /**
   * The private panel beside package downloads. It keeps nothing: each action reads the chosen files again, and a
   * result disappears as soon as a file, a field or the engagement changes.
   */
  function mount({ life, status, baselineSelect }) {
    const get = id => document.getElementById(id);
    const panel = get('delivery-panel'); const [issueForm, checkForm, rebuildForm] = ['issue', 'check', 'rebuild'].map(name => get(`delivery-${name}-form`));
    const result = get('delivery-result'); const acceptance = get('delivery-rebuild-acceptance');
    let sessionId = null; let digest = null;
    const clearResult = () => { runner.drop(); result.textContent = ''; delete result.dataset.state; };
    const show = value => { result.dataset.state = value.state; result.textContent = describeState(value); };
    const fail = text => { delete result.dataset.state; result.textContent = text; };
    const file = chosenFile;
    const runner = createRunner({ clear: clearResult, fail, working: text => { result.textContent = text; } });
    const run = runner.run;
    const reuse = get('delivery-use-generated');
    const issueZip = get('delivery-issue-zip');
    const reviewed = get('delivery-preview-reviewed');
    let generated = null;
    function chooseSource() {
      clearResult();
      reviewed.checked = false;
      issueZip.disabled = reuse.checked;
      issueZip.required = !reuse.checked;
    }
    function offerGenerated(candidate) {
      if (!generated && !candidate) return;
      generated = candidate;
      get('delivery-generated').hidden = !candidate;
      get('delivery-generated-name').textContent = candidate?.name ?? '';
      if (reuse.checked) {
        reuse.checked = false;
        chooseSource();
      }
    }
    reuse.addEventListener('change', chooseSource);
    issueZip.addEventListener('change', chooseSource);

    for (const form of [issueForm, checkForm, rebuildForm]) form.addEventListener('input', clearResult);
    baselineSelect.addEventListener('change', chooseSource);
    issueForm.addEventListener('submit', event => {
      event.preventDefault();
      const fields = { baselineId: baselineSelect.value, preparerRef: get('delivery-preparer').value, reviewerRef: get('delivery-reviewer').value, reviewDate: get('delivery-review-date').value, deliveryRef: get('delivery-reference').value, previewReviewed: get('delivery-preview-reviewed').checked };
      if (!fields.baselineId) { fail('Freeze a baseline and choose it above first.'); return; }
      const source = reuse.checked ? generated : null;
      const zip = reuse.checked ? source?.read() : file('delivery-issue-zip');
      if (!zip) {
        offerGenerated(null);
        fail('Choose a current external ZIP or generate another one.');
        return;
      }
      void run([[zip, MAX_FILE_BYTES, 'zip']], ([zipBase64]) => {
        // Reading can yield to an edit or a different selection. Recheck before dispatch.
        if (source && (source !== generated || !reuse.checked || source.read() !== zip)) return { ok: false, stale: true };
        return life.prepareIssue({ ...fields, zipBase64 });
      }, answer => {
        let ref = ''; try { ref = JSON.parse(answer.issueReceipt).baselineRef ?? ''; } catch { /* Use the plain name. */ }
        download(nameFor('issue', ref), answer.issueReceipt);
        result.dataset.state = answer.delivery.state;
        result.textContent = 'Issue receipt downloaded. Keep it with the private master, and send only the ZIP. Nothing was sent or recorded here.';
        status.textContent = 'Issue receipt downloaded. Nothing was sent.';
      });
    });
    checkForm.addEventListener('submit', event => {
      event.preventDefault();
      const [files, fields] = chosenEvidence();
      void run(files, contents => life.checkDelivery(fields(contents)), answer => show(answer.delivery));
    });
    rebuildForm.addEventListener('submit', event => {
      event.preventDefault();
      const fields = { acceptanceId: acceptance.value, responseDate: get('delivery-rebuild-date').value, reviewerConfirmed: get('delivery-rebuild-confirmed').checked };
      void run([[file('delivery-rebuild-zip'), MAX_FILE_BYTES, 'zip'], [file('delivery-rebuild-issue'), MAX_RECEIPT_BYTES, 'text']],
        ([zipBase64, issueReceipt]) => life.rebuildResponseReceipt({ ...fields, zipBase64, issueReceipt }), answer => {
          saveResponseReceipt(answer.responseReceipt);
          fail('Response receipt downloaded. No new response was recorded. Keep the receipt with the private master.');
        });
    });

    /** Called on every render of the shell. */
    function sync(state) {
      const nextSession = state.session?.sessionId ?? null; const nextDigest = state.snapshot?.digest ?? null;
      if (nextSession !== sessionId || nextDigest !== digest) {
        offerGenerated(null);
        clearResult();
      }
      if (nextSession !== sessionId) { for (const form of [issueForm, checkForm, rebuildForm]) form.reset(); panel.open = false; }
      sessionId = nextSession; digest = nextDigest;
      const previous = acceptance.value;
      acceptance.replaceChildren(new Option('Choose the saved response...', ''), ...(state.document?.history?.acceptances ?? []).filter(row => row.audience === 'external_review').map((row, index) => new Option(`Response ${index+1}: ${row.disposition.replaceAll('_', ' ')}, ${row.sourceRef}`, row.id)));
      acceptance.value = [...acceptance.options].some(option => option.value === previous) ? previous : '';
    }
    return { sync, offerGenerated };
  }
  return { mount, explain, describeState, saveResponseReceipt, createRunner, chosenEvidence };
}));
