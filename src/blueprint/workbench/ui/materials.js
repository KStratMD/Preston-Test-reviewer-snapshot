/* global self, document, window */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./delivery.js'));
  else root.WorkbenchMaterials = factory(root.WorkbenchDelivery);
}(typeof self !== 'undefined' ? self : this, function (delivery) {
  'use strict';
  const CATEGORIES = { discovery: 'Discovery', configuration: 'Configuration', mapping: 'Mapping', exception_handling: 'Exception handling', testing: 'Testing', reconciliation: 'Reconciliation', cutover: 'Cutover', training: 'Training', support: 'Support' };
  /** Text, or the bytes of a ZIP. */
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type: typeof content === 'string' ? `${type};charset=utf-8` : type }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  /** Says what the client brief is, and why it is only a discussion draft when it is. */
  function describeBrief({ brief, delivery: check }) {
    const digest = `SHA-256 of this file: ${brief.sha256}.`;
    if (brief.status === 'issued') return `Summary of the issued package ${brief.baselineRef}. Read it before anyone sends it. Nothing was sent. ${digest}`;
    const why = brief.rejected ? ` ${delivery.explain('response_rejected')}` : check.reasons.length && check.reasons[0] !== 'issue_receipt_missing' ? ` ${delivery.explain(check.reasons[0])}` : ' To tie it to an issued package, choose the ZIP and its issue receipt under "Check a delivered ZIP".';
    return `Discussion draft for ${brief.baselineRef}. Nothing was sent.${why} ${digest}`;
  }

  /** Says whether the delivery pack can be handed over, and where the reasons are. */
  function describePack({ pack }) {
    const review = pack.needsReview ? ` ${pack.needsReview === 1 ? '1 record needs' : `${pack.needsReview} records need`} review, listed under "Needs review".` : '';
    const digest = `${review} SHA-256 of the ZIP: ${pack.sha256}.`.trim();
    if (pack.status === 'formal') return `Delivery pack for ${pack.baselineRef}. The client response and the readiness checks are current. Review it before anyone imports it. ${digest}`;
    return `Internal draft for ${pack.baselineRef}. Not ready for handoff: ${pack.blockers.length === 1 ? '1 item is' : `${pack.blockers.length} items are`} open, listed under "Before handoff". ${digest}`;
  }

  /** Files made from a frozen baseline. Client and internal files have their own buttons, previews and names. Nothing is kept. */
  function mount({ life, baselineSelect, openRecord, onEstimate = () => {} }) {
    const get = id => document.getElementById(id);
    const panel = get('materials-panel'); const estimateForm = get('materials-estimate'); const message = get('materials-message'); const output = get('materials-output'); const before = get('materials-before');
    let sessionId = null; let digest = null; let baselineId = ''; let previousJson; let estimateDirty = false;
    const markEstimate = changed => { estimateDirty = changed; onEstimate(changed); };
    const mayReplace = () => !estimateDirty || window.confirm('Discard the changes in this private estimate? Cancel to keep the worksheet and save it first.');
    const clear = () => { runner.drop(); message.textContent = ''; output.hidden = true; output.replaceChildren(); };
    const runner = delivery.createRunner({ clear, fail: (text, answer) => { const row = answer?.key && [...estimateForm.querySelectorAll('fieldset')].find(item => item.dataset.key === answer.key); message.textContent = row ? `${row.querySelector('legend').textContent}: ${text}` : answer?.key ? `${answer.key}: ${text}` : text; }, working: text => { message.textContent = text; } });
    const element = (tag, value) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; return node; };
    /** One previewed file with its own download button. */
    function preview(title, text, files) {
      const block = element('section'); block.append(element('h4', title));
      const shown = element('pre', text); shown.tabIndex = 0; shown.setAttribute('aria-label', `${title} preview`); block.append(shown);
      const actions = element('div'); actions.className = 'bp-finish-actions';
      for (const [label, name, content, type] of files) {
        const save = element('button', label);
        save.type = 'button';
        save.addEventListener('click', () => {
          download(name, content, type);
          if (type === 'application/json' && name.startsWith('estimate-worksheet-')) markEstimate(false);
        });
        actions.append(save);
      }
      block.append(actions); return block;
    }
    const show = (text, ...blocks) => { output.replaceChildren(...blocks); output.hidden = false; message.textContent = `${baselineSelect.selectedIndex < baselineSelect.options.length - 1 ? 'A newer baseline exists. Choose it above unless you mean to use this one. ' : ''}${text}`; };
    const baseline = () => { if (baselineSelect.value) return baselineSelect.value; clear(); message.textContent = 'Freeze a baseline and choose it above first.'; return null; };

    get('materials-brief').addEventListener('click', () => {
      const baselineId = baseline(); if (!baselineId) return;
      const [files, fields] = delivery.chosenEvidence();
      void runner.run(files, contents => life.clientBrief({ baselineId, ...fields(contents) }), answer => show(describeBrief(answer),
        preview('Client brief', answer.brief.text, [['Download client brief (.html)', `client-brief-${answer.brief.baselineRef}.html`, answer.brief.html, 'text/html']])));
    });
    get('materials-pack').addEventListener('click', () => {
      const chosen = baseline(); if (!chosen) return;
      const [files, fields] = delivery.chosenEvidence();
      void runner.run(files, contents => life.workItems({ baselineId: chosen, ...fields(contents) }), answer => {
        const bytes = Uint8Array.from(atob(answer.pack.zipBase64), char => char.charCodeAt(0));
        show(describePack(answer), preview('Delivery pack walkthrough', answer.pack.text, [['Download private delivery pack (.zip)', `delivery-pack-${answer.pack.baselineRef}.private.zip`, bytes, 'application/zip']]));
      });
    });
    /** Structured private manager change review built from server-computed categories. Never shared with clients. */
    function renderChangeReview(impact) {
      const review = impact?.review;
      if (!review) return null;
      const box = element('section');
      box.id = 'manager-change-review';
      box.className = 'bp-internal bp-change-review';
      box.setAttribute('aria-labelledby', 'manager-change-review-heading');

      const banner = element('p', 'Private · For Squire managers only · Do not send to a client');
      banner.className = 'bp-pane-label';
      const heading = element('h4', 'Actionable change review');
      heading.id = 'manager-change-review-heading';
      const baselines = life.state?.()?.document?.history?.baselines ?? [];
      const resolveBaselineLabel = ref => {
        const idx = baselines.findIndex(item => item && item.externalRef === ref);
        return idx >= 0 ? `Baseline ${idx + 1}` : ref;
      };
      const beforeLabel = resolveBaselineLabel(review.beforeRef);
      const afterLabel = resolveBaselineLabel(review.afterRef);
      const scopeHeadline = review.externalScopeStatus === 'unknown'
        ? 'Client-visible scope could not be compared automatically. Treat it as changed and inspect both External packages.'
        : review.externalScopeChanged
          ? 'Client-visible scope changed. Send a new package and obtain a new client response.'
          : 'No change was found in client-visible scope, but a new baseline still requires its own client response.';
      const versionLine = element('p', `Comparing ${beforeLabel} → ${afterLabel}. ${scopeHeadline}${review.truncated ? ' Some lists were capped at 100 rows; download the full private report below for complete details.' : ''}`);
      versionLine.className = 'bp-hint';
      const refLine = element('p', `Public references: ${review.beforeRef} → ${review.afterRef}`);
      refLine.className = 'bp-hint';

      const evidence = element('section');
      evidence.id = 'change-review-evidence';
      evidence.className = 'bp-change-evidence';
      evidence.setAttribute('role', 'region');
      evidence.setAttribute('aria-live', 'polite');
      evidence.hidden = true;

      const hasLiveRecord = (doc, type, id) => {
        if (!doc || !type || !id) return false;
        const lists = {
          question: doc.discovery?.questions,
          follow_up: doc.discovery?.followUps,
          contradiction: doc.discovery?.contradictions,
          requirement: doc.scope?.requirements,
          inclusion: doc.scope?.inclusions,
          unknown: doc.scope?.unknowns,
          risk: doc.scope?.risks,
          deliverable: doc.delivery?.deliverables,
          acceptance_criterion: doc.delivery?.acceptanceCriteria,
          change_request: doc.delivery?.changeRequests,
          mapping: doc.technical?.mappings,
          system: doc.technical?.systems,
          object: doc.technical?.objects,
          ownership: doc.technical?.ownership,
        };
        const list = lists[type];
        if (!Array.isArray(list)) return false;
        const rec = list.find(item => item && item.id === id);
        if (!rec || rec.status === 'retired') return false;
        if ((type === 'change_request' || type === 'contradiction') && rec.state && rec.state !== 'open') return false;
        return true;
      };

      const cleanChangeLabel = text => String(text ?? '').replace(/\.\s*·/g, ' ·');
      const humanizeSummary = text => {
        const raw = String(text ?? '');
        if (!/\b(?:input|expected)\.[A-Za-z0-9_.-]+:/.test(raw)) return { plain: raw, raw: null };
        const rerunMatch = /\s*\(rerun needed[^)]*\)\s*$/i.exec(raw);
        const rerunNote = rerunMatch ? ` ${rerunMatch[0].trim()}` : '';
        const body = rerunMatch ? raw.slice(0, rerunMatch.index).trim() : raw.trim();
        const extraMatch = /\s*\(\+(\d+) more\)\s*$/.exec(body);
        const extraCount = extraMatch ? Number(extraMatch[1]) : 0;
        const core = extraMatch ? body.slice(0, extraMatch.index).trim() : body;
        const parts = core.split(';').map(s => s.trim()).filter(Boolean);
        let inCount = 0;
        let outCount = 0;
        for (const p of parts) {
          if (p.startsWith('input.')) inCount++;
          else if (p.startsWith('expected.')) outCount++;
        }
        const bits = [];
        if (inCount) bits.push(`${inCount} input ${inCount === 1 ? 'field' : 'fields'}`);
        if (outCount) bits.push(`${outCount} expected ${outCount === 1 ? 'output' : 'outputs'}`);
        if (extraCount) bits.push(`+${extraCount} more`);
        const detail = bits.length ? ` (${bits.join(', ')})` : '';
        return { plain: `Synthetic test example${detail}${rerunNote}`, raw };
      };

      const showEvidence = (groupTitle, row, clickedBtn) => {
        for (const btn of box.querySelectorAll('button.bp-change-row')) {
          btn.setAttribute('aria-expanded', String(btn === clickedBtn));
          btn.classList.toggle('bp-change-row-active', btn === clickedBtn);
        }
        evidence.replaceChildren();
        const evHeading = element('h5', `${groupTitle} · ${cleanChangeLabel(row.name)}`);
        evHeading.tabIndex = -1;
        const badge = element('p', `${row.clientVisible ? 'Visible to client in External review' : 'Private only (omitted from External review)'} · ${row.detail}`);
        badge.className = 'bp-hint';
        const beforeInfo = humanizeSummary(row.beforeSummary);
        const afterInfo = humanizeSummary(row.afterSummary);
        const diff = element('div');
        diff.className = 'bp-change-diff';
        const beforeCard = element('div');
        beforeCard.className = 'bp-change-side';
        beforeCard.append(element('strong', 'Before'), element('p', beforeInfo.plain));
        const afterCard = element('div');
        afterCard.className = 'bp-change-side';
        afterCard.append(element('strong', 'After'), element('p', afterInfo.plain));
        diff.append(beforeCard, afterCard);
        evidence.append(evHeading, badge, diff);
        if (beforeInfo.raw || afterInfo.raw) {
          const tech = element('details');
          tech.className = 'bp-tech-details';
          tech.append(element('summary', 'Technical details'));
          if (beforeInfo.raw) tech.append(element('p', `Before: ${beforeInfo.raw}`));
          if (afterInfo.raw) tech.append(element('p', `After: ${afterInfo.raw}`));
          evidence.append(tech);
        }

        const navTypes = new Set(['question', 'follow_up', 'requirement', 'deliverable', 'inclusion', 'contradiction', 'unknown', 'change_request', 'mapping', 'system', 'object', 'ownership', 'acceptance_criterion', 'risk']);
        const liveAvailable = row.change !== 'removed' && hasLiveRecord(life.state?.()?.document, row.recordType, row.recordId);
        if (typeof openRecord === 'function' && row.recordId && navTypes.has(row.recordType)) {
          if (liveAvailable) {
            const actions = element('div');
            actions.className = 'bp-finish-actions';
            const jumpBtn = element('button', 'Open record in Workbench');
            jumpBtn.type = 'button';
            jumpBtn.id = 'change-review-open-record';
            jumpBtn.addEventListener('click', () => openRecord({ code: 'open_record', records: [{ type: row.recordType, id: row.recordId }] }));
            actions.append(jumpBtn);
            evidence.append(actions);
          } else {
            const removedNote = element('p', 'This record is no longer active in the current draft. Frozen before/after evidence is shown above.');
            removedNote.className = 'bp-hint';
            evidence.append(removedNote);
          }
        }
        evidence.hidden = false;
        const bar = document.getElementById('workbar');
        const barBottom = bar ? Math.ceil(bar.getBoundingClientRect().bottom) + 12 : 120;
        evHeading.style.scrollMarginTop = `${barBottom}px`;
        evHeading.scrollIntoView?.({ block: 'start', behavior: 'instant' });
        const rect = evHeading.getBoundingClientRect?.();
        if (rect && rect.top < barBottom) {
          window.scrollBy?.({ top: rect.top - barBottom, behavior: 'instant' });
        }
        evHeading.focus?.({ preventScroll: true });
      };

      const privateRecordChanges = (Array.isArray(review.recordChanges) ? review.recordChanges : []).filter(row => !row.clientVisible);
      const groupRows = { ...review, privateRecordChanges };
      const groups = [
        ['clientVisibleChanges', 'Changes visible to the client', review.externalScopeStatus === 'unknown' ? 'Client-visible scope could not be compared automatically. Inspect both External packages by hand.' : 'No client-visible scope changes detected (a new baseline still needs its own response).'],
        ['testsToRepeat', 'Tests to repeat', 'No tests need to be repeated from these changes.'],
        ['removedTests', 'Removed tests', 'No tests were removed between these baselines.'],
        ['estimatesToRevisit', 'Estimates to revisit', 'No work estimate rows need revisiting from these changes.'],
        ['unresolvedUncertainty', 'Unresolved uncertainty', 'No unlinked or uncertain impacts detected.'],
        ['privateRecordChanges', 'Private record changes', 'No private-only record changes detected.'],
      ];
      const badgeLabel = { added: 'Added', changed: 'Changed', removed: 'Removed', retest: 'Repeat test', revisit: 'Revisit estimate', uncertain: 'Needs decision' };
      const listWrap = element('div');
      listWrap.className = 'bp-change-groups';

      for (const [key, title, emptyText] of groups) {
        const rows = Array.isArray(groupRows[key]) ? groupRows[key] : [];
        const groupEl = element('section');
        groupEl.className = 'bp-change-group';
        groupEl.dataset.changeGroup = key;
        const gHead = element('h5', `${title} (${rows.length})`);
        groupEl.append(gHead);
        if (!rows.length) {
          const empty = element('p', emptyText);
          empty.className = 'bp-hint';
          groupEl.append(empty);
        } else {
          const ul = element('ul');
          ul.className = 'bp-change-list';
          for (const row of rows) {
            const li = element('li');
            const btn = element('button');
            btn.type = 'button';
            btn.className = 'bp-change-row';
            btn.setAttribute('aria-expanded', 'false');
            const top = element('span');
            top.className = 'bp-change-row-head';
            const tag = element('span', badgeLabel[row.change] ?? row.change);
            tag.className = `bp-change-tag bp-change-tag-${row.change}`;
            const label = element('strong', cleanChangeLabel(row.name));
            top.append(tag, label);
            const beforeInfo = humanizeSummary(row.beforeSummary);
            const afterInfo = humanizeSummary(row.afterSummary);
            const sub = element('span', `${beforeInfo.plain} → ${afterInfo.plain}`);
            sub.className = 'bp-change-row-sub';
            btn.append(top, sub);
            btn.addEventListener('click', () => showEvidence(title, row, btn));
            li.append(btn);
            ul.append(li);
          }
          groupEl.append(ul);
        }
        listWrap.append(groupEl);
      }

      box.append(banner, heading, versionLine, refLine, evidence, listWrap);
      return box;
    }

    get('materials-impact').addEventListener('click', () => {
      const chosen = baseline(); if (!chosen) return;
      void runner.run([], () => life.changeImpact({ beforeId: before.value, baselineId: chosen }), ({ impact }) => {
        const structured = renderChangeReview(impact);
        show(
          `${impact.externalScopeChanged ? 'The scope that the client can read changed. Send a new package and ask for a new response.' : 'No change was found in the scope that the client can read. A new package still needs its own response.'}${impact.csvProblem ? ` The revised work list was not made. ${impact.csvProblem.key ?? 'A cell'}: it holds text that a spreadsheet cannot keep. Use the report instead.` : ''}`,
          ...(structured ? [structured] : []),
          preview('Change report', impact.text, [['Download private change report (.html)', `change-report-${impact.afterRef}.private.html`, impact.html, 'text/html'], ...(impact.csv === undefined ? [] : [['Download revised work list (.csv)', `revised-work-${impact.afterRef}.private.csv`, impact.csv, 'text/csv']])])
        );
      });
    });
    const closeEstimate = () => { estimateForm.hidden = true; estimateForm.replaceChildren(); previousJson = undefined; markEstimate(false); };
    function field(label, type, value, change) {
      const wrap = element('label'); const input = element('input'); input.type = type;
      if (type === 'number') { input.min = '0'; input.step = '1'; input.inputMode = 'numeric'; }
      if (type === 'checkbox') { input.checked = !!value; wrap.append(input, ` ${label}`); } else { input.value = value ?? ''; wrap.append(`${label} `, input); }
      if (change) input.addEventListener('input', change);
      return [wrap, input];
    }
    /** One group per row. Changing a number takes back its review, and any change takes back the total. */
    function showEstimate({ worksheet }) {
      const [reviewerLabel, reviewer] = field('Reviewer reference', 'text', worksheet.rows.find(row => row.reviewerRef)?.reviewerRef);
      const rows = worksheet.rows.map(row => {
        const group = element('fieldset'); group.dataset.key = row.key;
        group.append(element('legend', `${CATEGORIES[row.category] ?? row.category}: ${row.label}`));
        const [reviewedLabel, reviewed] = field('I reviewed this row', 'checkbox', row.reviewerRef);
        let saved = row.reviewerRef; const undo = () => { reviewed.checked = false; saved = ''; };
        reviewed.addEventListener('change', () => { saved = ''; });
        const inputs = [['Quantity', 'number', row.quantity], ['Low, minutes each', 'number', row.lowMinutes], ['High, minutes each', 'number', row.highMinutes], ['Reason', 'text', row.rationale]].map(([label, type, value]) => field(label, type, value, undo));
        group.append(...inputs.map(([label]) => label), reviewedLabel);
        // A reviewer named in the saved file stays on the rows that nobody touched, whoever reviews the others.
        return { group, read: () => {
          const [quantity, lowMinutes, highMinutes, rationale] = inputs.map(([, input]) => input.value);
          const number = (name, value) => value === '' ? {} : { [name]: Number(value) };
          return { key: row.key, ...number('quantity', quantity), ...number('lowMinutes', lowMinutes), ...number('highMinutes', highMinutes), rationale, reviewerRef: !reviewed.checked ? '' : saved || reviewer.value };
        } };
      });
      const submit = element('button', 'Add up'); submit.type = 'submit';
      estimateForm.replaceChildren(reviewerLabel, ...rows.map(row => row.group), submit);
      estimateForm.onsubmit = event => {
        event.preventDefault();
        void runner.run([], () => life.estimate({ baselineId, rows: rows.map(row => row.read()), ...(previousJson === undefined ? {} : { previousJson }) }), answer => {
          const { worksheet: sheet, json, html, text } = answer.estimate;
          show(sheet.subtotal.complete ? 'Every row is estimated and reviewed. The worksheet is private.' : 'The subtotal is incomplete. The worksheet is private.',
            preview('Private estimate', text, [['Download private worksheet (.json)', `estimate-worksheet-${sheet.baselineRef}.private.json`, json, 'application/json'], ['Download private worksheet to print (.html)', `estimate-worksheet-${sheet.baselineRef}.private.html`, html, 'text/html']]));
        });
      };
      estimateForm.hidden = false;
    }
    estimateForm.addEventListener('input', () => { clear(); markEstimate(true); });
    get('materials-estimate-file').addEventListener('change', clear);
    get('materials-estimate-open').addEventListener('click', () => {
      const chosenBaseline = baseline(); if (!chosenBaseline) return;
      const file = get('materials-estimate-file'); let text;
      void runner.run([[file.files[0] ?? null, 2 * 1024 * 1024, 'text']], ([content]) => { text = content; return life.estimate({ baselineId: chosenBaseline, ...(content === undefined ? {} : { previousJson: content }) }); }, answer => {
        if (!mayReplace()) return;
        closeEstimate(); previousJson = text; baselineId = chosenBaseline; file.value = '';
        showEstimate(answer.estimate);
        message.textContent = `${answer.estimate.worksheet.rows.length} rows from this baseline. Enter a quantity and a range of minutes for each.${text === undefined ? '' : ' Numbers from the saved worksheet are filled in. Rows without a review tick need a new review.'}`;
      });
    });
    baselineSelect.addEventListener('change', () => {
      if (baselineSelect.value === baselineId) return;
      if (!mayReplace()) { baselineSelect.value = baselineId; return; }
      clear(); closeEstimate();
    });
    before.addEventListener('change', clear);
    get('delivery-check-form').addEventListener('input', clear);

    /** Called on every render of the shell. */
    function sync(state) {
      const nextSession = state.session?.sessionId ?? null; const nextDigest = state.snapshot?.digest ?? null;
      if (nextSession !== sessionId) { panel.open = false; get('materials-estimate-file').value = ''; }
      if (nextSession !== sessionId || (!estimateForm.hidden && baselineSelect.value !== baselineId)) { clear(); closeEstimate(); }
      if (nextSession !== sessionId || nextDigest !== digest) clear();
      // The shell fills its own list after this call, so this one reads the engagement.
      const earlier = before.value; const baselines = state.document?.history?.baselines ?? [];
      before.replaceChildren(...baselines.map((row, index) => { const option = element('option', window.WorkbenchView?.formatBaselineLabel?.(row, index, baselines.length, state.document) ?? row.id); option.value = row.id; return option; }));
      if (baselines.some(row => row.id === earlier)) before.value = earlier;
      sessionId = nextSession; digest = nextDigest;
    }
    /** An open worksheet holds numbers that nobody saved yet, so the shell leaves its baseline selected. */
    return { sync, holdsBaseline: () => !estimateForm.hidden };
  }
  return { mount, describeBrief, describePack };
}));
