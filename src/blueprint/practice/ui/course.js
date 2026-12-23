/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PracticeCourse = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Display copy only. Authored lessons and checkpoint digests use the original exercise identifiers.
  function lessonText(value) {
    return value.replace(/\b(a )?raw v1(?: Blueprint)?/gi, (_, article) => (article === 'A ' ? 'An ' : article ? 'an ' : '') + 'older Blueprint v1').replace('The T4 import and repair exercise is assessed only in d-import and is not covered by this capstone.',
      'The separate import and repair lesson assesses hands-on repairs. This capstone does not.')
      .replace('This capstone assesses import provenance by recognition only; the hands-on import repair is the separate d-import exercise.',
        'Here you only need to recognize where the import came from. Practice repairs in the separate import and repair lesson.');
  }
  function trainingReference(value) {
    if (value === 'synthetic-k1-ref') return 'Meal-kit shipments (training)';
    if (value === 'synthetic-k2-ref') return 'Payment status (training)';
    if (value === 'synthetic-k3-ref') return 'Bike rentals (training)';
    const person = /^R-(CTRL|ECOM|FIN|FLEET|SUB|SUP|WH)-(?:K[123]|D[1236])$/.exec(value);
    if (person) return ({ CTRL: 'Controller', ECOM: 'E-commerce', FIN: 'Finance', FLEET: 'Fleet', SUB: 'Subscriptions', SUP: 'Support', WH: 'Warehouse' })[person[1]];
    const source = /^interview-(controller|ecommerce|finance|fleet|subscriptions|support|warehouse)-(?:k[123]|d[1236])(b?)$/.exec(value);
    return source ? source[1] + ' interview' + (source[2] ? ' (follow-up)' : '') : value;
  }
  function mount({ document, paths, modules, detail, course, onStartModule, onStartPlayground, onExample }) {
    const node = (tag, text) => { const element = document.createElement(tag); element.textContent = lessonText(text || ''); return element; };
    function showModule(module) {
      const nodes = [node('h3', module.title), node('p', `Mode: ${module.mode === 'reference_only' ? 'Reference only - no session or credit' : module.mode === 'simulation' ? 'Fixture-only simulation - no execution authority' : module.mode === 'practice' ? 'Practice - local synthetic work' : 'Planned connection - reference only'}`), node('p', module.summary)];
      if (module.prerequisites.length) {
        const names = module.prerequisites.map(id => course.modules.find(item => item.id === id)?.title || id);
        nodes.push(node('p', `Suggested first (not required): ${names.join(', ')}`));
      }
      if (['practice', 'simulation'].includes(module.mode) && module.availability === 'available' && module.scenario && typeof onStartModule === 'function') {
        const start = node('button', module.mode === 'simulation' ? 'Start this simulation' : 'Start this practice'); start.type = 'button';
        start.dataset.startScenario = module.scenario.id;
        start.onclick = () => onStartModule({ ...module.scenario }, module.path, module.mode);
        const actions = node('div', ''); actions.className = 'bp-finish-actions'; actions.append(start); nodes.push(actions);
        if (!['optional', 'maintainer'].includes(module.path) && typeof onStartPlayground === 'function') {
          const playground = node('button', 'Open ungraded playground'); playground.type = 'button';
          playground.onclick = () => onStartPlayground({ ...module.scenario }, module.path); actions.append(playground);
        }
      } else {
        nodes.push(node('p', 'This lesson is available for reading. Start or restore practice using the controls above.'));
      }
      for (const outcome of module.outcomes || []) {
        nodes.push(node('h4', 'What you will learn'), node('p', lessonText(outcome.why)), node('h4', outcome.example.title), node('p', outcome.example.body), node('p', outcome.variation));
      }
      for (const example of course.examples || []) {
        if (!(module.outcomes || []).some(o => example.outcomeIds.includes(o.outcomeId))) continue;
        const button = node('button', `Inspect read-only example: ${example.title}`); button.type = 'button';
        const content = node('div', '');
        button.onclick = async () => {
          if (typeof onExample !== 'function') return;
          try { const asset = await onExample(example.id); content.replaceChildren(...asset.files.flatMap(file => [node('h4', file.name), node('pre', file.text)])); }
          catch { content.replaceChildren(node('p', 'The example could not be loaded.')); }
        };
        nodes.push(button, content);
      }
      for (const id of module.sourceIds) {
        const source = course.references.find(item => item.id === id);
        if (source) nodes.push(node('h4', source.title), node('p', source.text));
      }
      detail.replaceChildren(...nodes);
    }
    function showPath(path) {
      for (const button of pathButtons) {
        if (button.dataset.pathId === path.id) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
      const items = course.modules.filter(item => item.path === path.id).map(item => {
        const li = node('li', ''); const button = node('button', item.title); button.type = 'button';
        button.dataset.moduleId = item.id;
        button.onclick = () => showModule(item); li.append(button); return li;
      });
      modules.replaceChildren(...items); detail.replaceChildren(node('h3', path.title), node('p', path.summary));
    }
    const pathButtons = course.paths.map(path => {
      const button = node('button', path.title); button.type = 'button'; button.dataset.pathId = path.id;
      const count = course.modules.filter(m => m.path === path.id).length;
      const desc = node('span', `${count} ${count === 1 ? 'lesson' : 'lessons'}. ${path.summary}`);
      desc.id = `path-desc-${path.id}`;
      desc.className = 'bp-path-desc';
      desc.setAttribute('aria-hidden', 'true');
      button.setAttribute('aria-describedby', desc.id);
      button.append(desc);
      button.onclick = () => showPath(path);
      return button;
    });
    function showReference() {
      for (const button of pathButtons) button.removeAttribute('aria-current');
      const referenceNodes = [];
      const fieldGroups = [];
      for (const entry of course.glossary) referenceNodes.push(node('h4', entry.term), node('p', entry.definition));
      for (const entry of course.referenceDetails || []) {
        const headings = [node('h4', entry.title)];
        if (entry.note) headings.push(node('p', entry.note));
        const rows = [];
        for (const field of entry.fields || []) {
          const presence = field.presence === 'record-value' ? 'value for each present entry; no named key required'
            : field.optional ? `optional${field.ownOptional === false ? ' through ancestor' : ''}` : 'required within present container';
          const facts = field.type ? [field.path, field.type, presence,
            field.values ? `values: ${field.values.map(value => JSON.stringify(value)).join(', ')}` : '',
            ...(field.branches || []).map(branch => `when ${branch}`),
            ...(field.exports || []).map(value => `${value.artifact}: ${value.mode === 'descendants' ? 'selected descendant projection' : 'value when present'}`)].filter(Boolean).join(' — ')
            : `${field.path}${field.optional ? ' (optional)' : ' (required)'}`;
          const row = node('p', facts);
          row.dataset.referencePath = field.path;
          row.dataset.referenceBranch = (field.branches || []).join('|');
          rows.push(row);
        }
        if (rows.length) fieldGroups.push({ headings, rows });
        referenceNodes.push(...headings, ...rows);
        for (const value of entry.values || []) referenceNodes.push(node('p', value));
        for (const value of entry.exports || []) referenceNodes.push(node('p', value));
        for (const question of entry.questions || []) referenceNodes.push(node('p', question.question || ''));
      }
      const search = node('input', '');
      search.type = 'search';
      const label = node('label', 'Search reference fields');
      label.append(search);
      const status = node('p', '');
      status.role = 'status';
      const results = node('div', '');
      results.replaceChildren(...referenceNodes);
      let announcement;
      search.oninput = () => {
        clearTimeout(announcement);
        status.textContent = '';
        const query = search.value.trim().toLowerCase();
        if (!query) {
          results.replaceChildren(...referenceNodes);
          return;
        }
        const matches = [];
        let count = 0;
        for (const { headings, rows } of fieldGroups) {
          const matchingRows = rows.filter(row => row.dataset.referencePath.toLowerCase().includes(query));
          if (matchingRows.length) matches.push(...headings, ...matchingRows);
          count += matchingRows.length;
        }
        results.replaceChildren(...matches);
        const message = count === 0 ? 'No matching fields. Clear search to see all reference material.'
          : `${count} matching ${count === 1 ? 'field' : 'fields'}`;
        announcement = setTimeout(() => { status.textContent = message; }, 300);
      };
      modules.replaceChildren();
      detail.replaceChildren(node('h3', 'Reference'), label, status, results);
    }
    const referenceButton = node('button', 'Reference'); referenceButton.type = 'button'; referenceButton.onclick = showReference;
    const learning = pathButtons.filter(button => button.dataset.pathId !== 'maintainer');
    const appendix = pathButtons.find(button => button.dataset.pathId === 'maintainer');
    paths.replaceChildren(...learning, referenceButton);
    if (appendix) {
      const advanced = node('details', '');
      advanced.append(node('summary', 'Advanced resources'), appendix);
      paths.append(advanced);
    }
    if (course.paths.length) showPath(course.paths[0]); else showReference();
  }
  /** Each event selection invalidates every displayed result and any pending result publication. */
  function mountSimulation({ document, root, activity, run }) {
    const node = (tag, text = '') => { const element = document.createElement(tag); element.textContent = text; return element; };
    const event = node('select'); const choice = node('select'); const button = node('button', 'Run fixture and record choice'); button.type = 'button';
    const eventLabel = node('label', 'Synthetic event '); eventLabel.append(event);
    const choiceLabel = node('label', 'Your boundary judgment '); choiceLabel.append(choice);
    event.setAttribute('aria-label', 'Synthetic event'); choice.setAttribute('aria-label', 'Your boundary judgment');
    for (const entry of activity.events) { const option = node('option', entry.label); option.value = entry.id; event.append(option); }
    const blank = node('option', 'Choose a judgment'); blank.value = ''; choice.append(blank);
    for (const entry of activity.choices) { const option = node('option', entry.label); option.value = entry.id; choice.append(option); }
    choice.value = '';
    const results = Object.fromEntries(['verdict', 'explanation', 'initialEligibility', 'executable', 'reasons', 'differences', 'status'].map(key => [key, node('p')]));
    let generation = 0; let disposed = false;
    const clear = () => { generation++; for (const field of Object.values(results)) field.textContent = ''; };
    event.onchange = () => { clear(); choice.value = ''; }; choice.onchange = clear;
    button.onclick = async () => {
      clear(); const captured = generation; const eventId = event.value; const choiceId = choice.value;
      // The host independently refuses missing and unknown choices.
      const result = await run({ activityId: activity.activityId, eventId, choiceId });
      if (disposed || !result || captured !== generation || event.value !== eventId || choice.value !== choiceId) return;
      results.verdict.textContent = `Fixture verdict: ${result.verdict}`;
      results.explanation.textContent = result.explanation;
      results.initialEligibility.textContent = result.initialEligibility === undefined ? '' : `Synthetic initial eligibility: ${result.initialEligibility}. No live authority.`;
      results.executable.textContent = result.executable === undefined ? '' : `Synthetic consumer eligibility: ${result.executable}. No live authority.`;
      results.reasons.textContent = (result.reasons || []).join('; ');
      results.differences.textContent = (result.differences || []).join('; ');
      results.status.textContent = result.status ? `Fixture-only producer status: ${result.status.state}; ${result.status.reason}. This is separate from assertFresh and is never an envelope.` : '';
    };
    root.append(node('h4', activity.label), eventLabel, choiceLabel, button, ...Object.values(results));
    return { event, choice, run: button, results, dispose: () => { disposed = true; clear(); } };
  }

  // Authored, plain, synthetic concept-reteach cards used ONLY after a guided miss.
  // Never shown during unaided evaluation or playground mode, and never alter original task grades.
  const RETEACH_CONCEPTS = Object.freeze({
    readiness_vs_authority: Object.freeze({
      conceptId: 'readiness_vs_authority',
      title: 'Ready for review vs authorized to act',
      counterexample: 'Counterexample (Harbor Freightways, fictional): Every business-review check is green and the analyst recorded a clear purpose. The integration team still cannot turn on order sync — green readiness only shows the draft is complete enough for a person to review, not that a customer approved scope or granted system access.',
      freshProblem: Object.freeze({
        prompt: 'Cedar Mill Supply’s draft shows Business review ready: met after every required field is filled in. A project manager asks whether the team can start syncing invoices tonight. What is true?',
        choices: Object.freeze([
          { id: 'a', text: 'Yes — a met readiness milestone authorizes production sync.' },
          { id: 'b', text: 'No — readiness only means the draft is ready for human review; client acceptance and execution authority are separate.' },
          { id: 'c', text: 'Yes — once the purpose is applied, no further human review is needed.' },
        ]),
        correctChoiceId: 'b',
        correctExplanation: 'Readiness checks verify draft completeness only. Human review, client acceptance, and any permission to operate a live system are separate decisions.',
        incorrectExplanation: 'A green readiness milestone never approves scope or authorizes live execution. It only shows the draft is ready for a person to review.',
      }),
    }),
    staff_recorded_attribution: Object.freeze({
      conceptId: 'staff_recorded_attribution',
      title: 'Recording sourced answers without a customer login',
      counterexample: 'Counterexample (Briarwood Parts, fictional): An analyst waits two weeks for the warehouse director to create a login before typing notes from a phone interview. Blueprint does not require a customer account for staff-recorded discovery — record who spoke, the source (such as a phone call), and when it was recorded, while remembering that a typed role is attribution rather than verified identity.',
      freshProblem: Object.freeze({
        prompt: 'During a phone call with Briarwood Parts, the operations lead confirms the daily shipping cutoff. The customer has no account in Blueprint. May the analyst record this answer?',
        choices: Object.freeze([
          { id: 'a', text: 'Yes — record the sourced phone answer with attribution naming who said it, the source, and when, without requiring a customer login.' },
          { id: 'b', text: 'No — the customer must log in with a customer account before any discovery answer can be recorded.' },
          { id: 'c', text: 'Yes, and mark the typed speaker role as authenticated by the application.' },
        ]),
        correctChoiceId: 'a',
        correctExplanation: 'Staff-recorded discovery never requires a customer login. Record the answer with clear attribution (speaker role, source, and timestamp) without claiming the application authenticated the speaker.',
        incorrectExplanation: 'Staff may record sourced phone or interview answers without a customer account as long as they include attribution — and never treat a typed role as verified authentication.',
      }),
    }),
    evidence_and_disagreement: Object.freeze({
      conceptId: 'evidence_and_disagreement',
      title: 'Preserving competing accounts and attribution',
      counterexample: 'Counterexample (Ridgeway Bakery, fictional): Sales says returns post on receipt; Finance says returns post after inspection. Overwriting the first answer hides why a later cutoff rule was chosen, and typing a speaker role only records who was reported to speak — Blueprint never authenticates that person.',
      freshProblem: Object.freeze({
        prompt: 'During a Bramble Logistics interview, Warehouse and Accounting give conflicting daily cutoff times. What should the analyst do?',
        choices: Object.freeze([
          { id: 'a', text: 'Delete the earlier answer so only one version remains in the record.' },
          { id: 'b', text: 'Mark the second answer as authenticated by the application.' },
          { id: 'c', text: 'Keep both attributed answers, record the contradiction, and resolve it with an explicit decision and rationale.' },
        ]),
        correctChoiceId: 'c',
        correctExplanation: 'Keeping both attributed answers preserves the evidence trail so reviewers can see the disagreement and why the chosen decision won.',
        incorrectExplanation: 'Do not overwrite conflicting answers or treat a typed speaker role as verified identity. Keep both accounts and record an explicit decision.',
      }),
    }),
    audience_and_privacy: Object.freeze({
      conceptId: 'audience_and_privacy',
      title: 'Private working file vs External review package',
      counterexample: 'Counterexample (Kestrel Medical, fictional): An analyst downloads the Internal package and emails it to the client because it shows the full scope. That leaks private interview notes, commercial inputs, and unshared risks. Audience and freshness are separate: any External review package omits private material (even from an earlier baseline), while freezing a new baseline after changing covered content is what updates the package to the latest scope.',
      freshProblem: Object.freeze({
        prompt: 'You updated a shared requirement in Summit Tools after freezing Baseline 1 and need to send an up-to-date review copy to the client. Which action is correct?',
        choices: Object.freeze([
          { id: 'a', text: 'Freeze Baseline 2, generate an External review package for Baseline 2, and inspect all five files before sharing.' },
          { id: 'b', text: 'Send the private working JSON file so the client can see the latest edit.' },
          { id: 'c', text: 'Send the Internal package from Baseline 1 because it has complete details.' },
        ]),
        correctChoiceId: 'a',
        correctExplanation: 'External review packages omit private notes and internal details, and freezing Baseline 2 updates the package to reflect the changed covered content.',
        incorrectExplanation: 'Never send the private working file or an Internal package to a client. Audience controls privacy (External omits private material), and freezing a new baseline updates the package after covered content changes.',
      }),
    }),
    traceability_and_coverage: Object.freeze({
      conceptId: 'traceability_and_coverage',
      title: 'Linking requirements to deliverables or recording coverage justification',
      counterexample: 'Counterexample (Pinecrest Retail, fictional): A requirement says "Sync daily refunds" and a deliverable is titled "Refund job", with no link and no nontechnical coverage justification recorded. Blueprint never guesses that two similar titles belong together — an analyst must either add an explicit link to the deliverable or record a substantive nontechnical coverage justification.',
      freshProblem: Object.freeze({
        prompt: 'In Alder Hardware, a requirement was promoted from an interview answer, no nontechnical coverage justification was recorded, and a matching deliverable already exists in Delivery. Why does Readiness still flag the requirement as uncovered?',
        choices: Object.freeze([
          { id: 'a', text: 'Because the deliverable title is too short for matching.' },
          { id: 'b', text: 'Because requirements are linked automatically only after generating a package.' },
          { id: 'c', text: 'Because Blueprint does not infer coverage from similar wording — it needs either an explicit link to a deliverable or a substantive nontechnical coverage justification.' },
        ]),
        correctChoiceId: 'c',
        correctExplanation: 'Blueprint requires an explicit link to a deliverable or a substantive nontechnical coverage justification so reviewers can verify coverage without guesswork.',
        incorrectExplanation: 'Blueprint never infers links from similar titles. Either record an explicit link to the deliverable or record a substantive nontechnical coverage justification.',
      }),
    }),
    commercial_and_baseline_discipline: Object.freeze({
      conceptId: 'commercial_and_baseline_discipline',
      title: 'Record what is still open and keep baselines current',
      counterexample: 'Counterexample (Linden Foods, fictional): Commercial pricing is not finalized, so the analyst leaves commercial inputs blank and assumes reviewers will understand. Blank fields stay unknown and block review until a person records what is still open (deferred or provided), and changes to covered content after a freeze make the prior baseline stale.',
      freshProblem: Object.freeze({
        prompt: 'Pricing is not ready yet for Maple Grove Parts, and the team wants to finish business review today. What should the analyst record?',
        choices: Object.freeze([
          { id: 'a', text: 'Leave commercial inputs set to unknown and ignore the blocker.' },
          { id: 'b', text: 'Record what is still open by marking commercial inputs as deferred so reviewers see the open commercial item without inventing prices.' },
          { id: 'c', text: 'Type an estimated placeholder price into the External review copy.' },
        ]),
        correctChoiceId: 'b',
        correctExplanation: 'Marking commercial inputs deferred records what is still open honestly without inventing prices or leaving the field unresolved.',
        incorrectExplanation: 'Leaving commercial inputs unknown blocks review, and invented prices mislead reviewers. Record what is still open by marking them deferred when not yet finalized.',
      }),
    }),
    technical_checks_and_evidence: Object.freeze({
      conceptId: 'technical_checks_and_evidence',
      title: 'Synthetic mapping checks vs live system proof',
      counterexample: 'Counterexample (Oakridge Apparel, fictional): Every synthetic example passes on the Order-to-ERP mapping, so an engineer assumes live credentials and API permissions are verified. Synthetic checks only test the local mapping specification against fictional inputs; changing a field mapping or example invalidates earlier test results until checks are rerun.',
      freshProblem: Object.freeze({
        prompt: 'After all synthetic mapping examples pass for Cobalt Outdoor, the analyst adds one required field mapping. What happens to the earlier test results?',
        choices: Object.freeze([
          { id: 'a', text: 'It remains current because the earlier fields did not change.' },
          { id: 'b', text: 'Blueprint connects to the live sandbox to verify the new field automatically.' },
          { id: 'c', text: 'They become stale and must be rerun against the updated field mapping and examples; synthetic passes still never prove live vendor connectivity.' },
        ]),
        correctChoiceId: 'c',
        correctExplanation: 'Changing a field mapping or example invalidates earlier test results so stale passes cannot hide regressions, and synthetic checks never contact live systems.',
        incorrectExplanation: 'Field mapping and example changes invalidate earlier test results (unlike changing delivery selection alone). Rerun the synthetic checks, and remember Blueprint never connects to live vendor systems.',
      }),
    }),
  });

  function reteachForMiss({ assessment, task, unaidedEvaluation = false, playground = false } = {}) {
    if (!assessment || assessment.passed || unaidedEvaluation || playground) return null;
    const missedQuestions = (assessment.questions || []).filter(q => q.status !== 'correct');
    const missedCriteria = (assessment.criteria || []).filter(c => c.status === 'not_met');
    if (!missedQuestions.length && !missedCriteria.length && !(assessment.failedAnchors || []).length) return null;

    const qIds = new Set(missedQuestions.map(q => q.id));
    if (qIds.has('purpose-effect') || qIds.has('c1-accepted')) return RETEACH_CONCEPTS.readiness_vs_authority;
    if (qIds.has('c2-login')) return RETEACH_CONCEPTS.staff_recorded_attribution;
    if (qIds.has('c2-keep')) return RETEACH_CONCEPTS.evidence_and_disagreement;
    if (qIds.has('c3-share') || qIds.has('c1-master') || qIds.has('c1-package')) return RETEACH_CONCEPTS.audience_and_privacy;

    const kinds = new Set(missedCriteria.map(c => c.kind));
    if (kinds.has('package_generated') || kinds.has('external_package_excludes')) return RETEACH_CONCEPTS.audience_and_privacy;
    if (kinds.has('requirement_promoted') || kinds.has('link_exists')) return RETEACH_CONCEPTS.traceability_and_coverage;
    if (kinds.has('mapping_canon_passes')) return RETEACH_CONCEPTS.technical_checks_and_evidence;
    if (kinds.has('baseline_current')) return RETEACH_CONCEPTS.commercial_and_baseline_discipline;
    if (kinds.has('readiness_stage')) return RETEACH_CONCEPTS.readiness_vs_authority;

    const taskId = String(task?.id || assessment.taskId || '').toLowerCase();
    const section = String(task?.section || '').toLowerCase();
    if (taskId.includes('purpose') || taskId.includes('readiness') || taskId.includes('orientation')) return RETEACH_CONCEPTS.readiness_vs_authority;
    if (taskId.includes('response') || taskId.includes('ownership') || section === 'discovery') return RETEACH_CONCEPTS.evidence_and_disagreement;
    if (taskId.includes('promote') || taskId.includes('link') || section === 'scope') return RETEACH_CONCEPTS.traceability_and_coverage;
    if (taskId.includes('commercial') || taskId.includes('baseline') || taskId.includes('acceptance') || section === 'delivery') return RETEACH_CONCEPTS.commercial_and_baseline_discipline;
    if (taskId.includes('export') || taskId.includes('package') || section === 'packages') return RETEACH_CONCEPTS.audience_and_privacy;
    if (section === 'technical' || section === 'tests') return RETEACH_CONCEPTS.technical_checks_and_evidence;
    return null;
  }

  function checkReteachProblem(conceptId, choiceId) {
    const concept = Object.hasOwn(RETEACH_CONCEPTS, conceptId) ? RETEACH_CONCEPTS[conceptId] : null;
    if (!concept) return { correct: false, explanation: 'Select a concept practice problem first.' };
    const problem = concept.freshProblem;
    const valid = problem.choices.some(c => c.id === choiceId);
    if (!valid) return { correct: false, explanation: 'Choose an answer option before checking.' };
    const correct = choiceId === problem.correctChoiceId;
    return {
      correct,
      explanation: correct ? problem.correctExplanation : problem.incorrectExplanation,
    };
  }

  // Fixed Workbench handoff prompts across discovery, mapping, and reviewer lessons.
  // Never copy learner answers, names, client data, reflections, or session identifiers into the handoff.
  const WORKBENCH_HANDOFF_PROMPTS = Object.freeze({
    'order-to-cash-discovery': Object.freeze({
      'record-purpose': 'In Northwind, choose Engagement (1). Fill in Purpose and apply the edit. Which business review finding clears?',
      'capture-third-response': 'In Northwind’s Discovery section (2), compare the sources on the two answers about order ownership. Who would you ask next?',
      'resolve-ownership': 'In Northwind’s Discovery section (2), compare the two ownership answers. Which point in the order process does each person describe?',
      'promote-and-link': 'In Northwind’s Discovery section (2), draft a requirement from the timing answer. Review it against the original before deciding whether to apply it.',
      'commercial-disposition': 'In Northwind’s Delivery section (7), inspect the commercial inputs. What would you need to confirm before changing them?',
      'baseline-and-export': 'Open Northwind. Freeze a fictional version, then compare the Internal and External previews in Packages (9). Which details stay private?',
    }),
    'd-discovery': Object.freeze({
      'bank-and-custom': 'In Workbench Discovery (2), inspect the recorded questions and note which answers still need attribution before promoting scope.',
      'response-evidence': 'In Workbench Discovery (2), review competing stakeholder answers side by side without overwriting the original wording.',
      'promote': 'In Workbench Scope (3), confirm that every promoted requirement cites an explicit discovery answer rather than an unstated assumption.',
      'resolve': 'In Workbench Discovery (2), record a decision and rationale for an open disagreement and verify both original accounts stay visible.',
      'supersede': 'In Workbench Discovery (2), inspect how a later clarification updates the current position while preserving the superseded record.',
    }),
    'd-scope-delivery': Object.freeze({
      'scope-records': 'In Workbench Scope (3), review the requirement trace table to confirm each shared requirement is written in plain language.',
      'coverage': 'In Workbench Scope (3) and Readiness (6), verify that each shared requirement has an explicit deliverable or mapping link.',
      'delivery': 'In Workbench Delivery (7), confirm commercial inputs and open follow-ups are explicitly stated before freezing a baseline.',
      'change': 'In Workbench Packages (9), compare two baselines in the private manager change review to see which client-visible rows moved.',
      'review': 'In Workbench Delivery (7), check that client acceptance is recorded only after reviewing the exact frozen version.',
      'packages': 'In Workbench Packages (9), generate an External review package and confirm private notes and internal details are excluded.',
    }),
    'd-mappings': Object.freeze({
      'direct': 'In Workbench Design (4) and Tests (5), inspect a direct field mapping and run synthetic checks. Verify which example fails if a required target field is unmapped.',
      'lookup': 'In Workbench Design (4), inspect a lookup mapping rule and confirm what fallback or error condition applies when a code is missing.',
      'calculation': 'In Workbench Design (4) and Tests (5), verify a calculated field against at least two synthetic test examples and inspect expected vs observed outputs.',
      'concatenation': 'In Workbench Design (4) and Tests (5), inspect a combined-field rule and confirm editing the rule invalidates prior passing test evidence until rerun.',
    }),
    'd-handoff': Object.freeze({
      'declarations': 'In Workbench Design (4), review explicit technical declarations and confirm every unmapped or deferred field carries a clear note.',
      'technical-handoff': 'In Workbench Readiness (6) and Packages (9), freeze a version and inspect the technical handoff artifact in the Internal vs External previews. A person still observes and approves the handoff.',
    }),
    'd-landscape': Object.freeze({
      'landscape': 'In Workbench Design (4), review the source and target systems and confirm no live credentials or connection details are entered.',
      'keys-and-owners': 'In Workbench Design (4), inspect identifier keys and system owners and confirm disagreements stay visible in Discovery.',
    }),
    'd-review': Object.freeze({
      'conditional': 'In Workbench Delivery (7), inspect how a conditional acceptance records explicit conditions separately from full sign-off.',
      'condition': 'In Workbench Delivery (7) and Packages (9), verify how an unmet review condition blocks clean handoff until resolved on a current baseline.',
      'late-change': 'In Workbench Packages (9), edit a shared requirement after freezing Baseline 1, freeze Baseline 2, and confirm the reviewer must respond to the new frozen version.',
      'revoke': 'In Workbench Delivery (7), confirm that revoking or superseding an earlier acceptance removes approval immediately without rewriting baseline history.',
    }),
  });

  function handoffPromptForTask(scenarioId, taskId, { unaidedEvaluation = false, playground = false } = {}) {
    if (unaidedEvaluation || playground) return null;
    if (!scenarioId || !taskId || !Object.hasOwn(WORKBENCH_HANDOFF_PROMPTS, scenarioId)) return null;
    const scenarioPrompts = WORKBENCH_HANDOFF_PROMPTS[scenarioId];
    return Object.hasOwn(scenarioPrompts, taskId) ? scenarioPrompts[taskId] : null;
  }

  // Unprompted independent check on different fictional cases (never Northwind).
  // No hints, no solution reveal, no AI coach; learner free text stays local and never prints.
  const INDEPENDENT_CASES = Object.freeze([
    Object.freeze({
      id: 'mismatch-diagnosis',
      caseTitle: 'Case 1 · Vanguard Cold-Chain (fictional) — Explain a mapping mismatch',
      scenarioSummary: 'Source field shipment_temp_c (-4.2) maps to target storage_band. Example "Sub-zero vaccine crate" expected "frozen" (<= -18 C) and observed "chilled" (-5 C to 4 C). The rule currently checks temp < 0 -> "chilled", and the last green test run was recorded before this threshold edit.',
      question: 'Without prompts, which diagnosis accurately explains the mismatch and what must happen next?',
      explanationPrompt: 'Optional local note (stays in this browser tab only; never printed or exported): explain the mismatch in one plain sentence for a facilitator.',
      choices: Object.freeze([
        { id: 'keep-prior-pass', text: 'Keep the earlier green test result because only one threshold line changed.' },
        { id: 'threshold-and-stale', text: 'The threshold rule routes -4.2 C to "chilled" instead of enforcing the <= -18 C rule, and prior test evidence is now stale — inspect storage_band, fix the rule or expectation with human review, and rerun checks.' },
        { id: 'connect-sandbox', text: 'Connect Blueprint to the warehouse sensor API to verify the real freezer reading.' },
      ]),
      correctChoiceId: 'threshold-and-stale',
      correctSummary: 'Correct: you identified both the threshold mismatch on storage_band and the stale prior evidence without assuming live connectivity.',
      incorrectSummary: 'Review the mismatch carefully: compare the expected vs observed band, check why prior green evidence cannot carry over after an edit, and remember Blueprint never connects to live systems.',
    }),
    Object.freeze({
      id: 'external-version',
      caseTitle: 'Case 2 · Crestline Medical Devices (fictional) — Identify the correct External version',
      scenarioSummary: 'After freezing Baseline 1, the analyst updated a shared recall-notification requirement and froze Baseline 2. Four local artifacts sit in the folder: (A) Baseline 1 External review package; (B) Baseline 2 Internal full package (includes private interview quotes and commercial margins); (C) Editable private working JSON file with tracking dates; (D) Baseline 2 External review package (0 internal notes, 0 private quotes).',
      question: 'Without prompts, which artifact is the right External version to inspect and send for client business review?',
      explanationPrompt: 'Optional local note (stays in this browser tab only; never printed or exported): state why the other three options must not be sent.',
      choices: Object.freeze([
        { id: 'baseline1-external', text: '(A) Baseline 1 External review package — because it was already frozen earlier.' },
        { id: 'baseline2-internal', text: '(B) Baseline 2 Internal full package — because it includes every detail from Baseline 2.' },
        { id: 'private-working-json', text: '(C) Private working JSON file — because it is the latest editable master with dates.' },
        { id: 'baseline2-external', text: '(D) Baseline 2 External review package — it matches the current shared scope after the edit and omits internal notes, private quotes, and working dates.' },
      ]),
      correctChoiceId: 'baseline2-external',
      correctSummary: 'Correct: Baseline 2 External reflects the current frozen shared scope while keeping private notes, quotes, commercial inputs, and working files strictly internal.',
      incorrectSummary: 'Check both currency and audience: Baseline 1 is outdated after the scope edit, Internal exposes private material, and the private working file is never for client distribution.',
    }),
  ]);

  function evaluateIndependentCheck(choices = {}) {
    const results = INDEPENDENT_CASES.map(item => {
      const selected = typeof choices[item.id] === 'string' ? choices[item.id] : '';
      const valid = item.choices.some(choice => choice.id === selected);
      const passed = valid && selected === item.correctChoiceId;
      return {
        id: item.id,
        caseTitle: item.caseTitle,
        answered: valid,
        passed,
        summary: !valid ? 'Select an answer before checking.' : passed ? item.correctSummary : item.incorrectSummary,
      };
    });
    const answeredCount = results.filter(r => r.answered).length;
    const passedCount = results.filter(r => r.passed).length;
    const totalCount = INDEPENDENT_CASES.length;
    return {
      results,
      answeredCount,
      passedCount,
      totalCount,
      allAnswered: answeredCount === totalCount,
      allPassed: passedCount === totalCount,
    };
  }

  function buildFacilitatorRubric({ tasks = [], progress = [], restoredSession = false, refreshResults = false, independentResult = null } = {}) {
    const progressByTask = new Map((Array.isArray(progress) ? progress : []).map(item => [item.taskId, item]));
    let unassistedPassed = 0;
    let assistedPassed = 0;
    let guidedNotMet = 0;
    let historicalCount = 0;
    let historicalPassed = 0;

    for (const task of tasks) {
      const p = progressByTask.get(task.id);
      const latest = p?.attempts?.at?.(-1);
      const isHistorical = Boolean(refreshResults || latest?.restored);
      if (isHistorical && latest) {
        historicalCount++;
        if (latest.outcome === 'passed') historicalPassed++;
        continue;
      }
      if (p?.current === 'passed') {
        if (p.assisted || (p.hintsUsed || 0) > 0) assistedPassed++;
        else unassistedPassed++;
      } else if (p && (p.totalAttempts || 0) > 0) {
        guidedNotMet++;
      }
    }

    const independentStatus = !independentResult
      ? 'Not attempted in this session'
      : independentResult.allPassed
        ? `Completed — ${independentResult.passedCount} of ${independentResult.totalCount} passed (unprompted)`
        : `Attempted — ${independentResult.passedCount} of ${independentResult.totalCount} passed (unprompted; review needed)`;

    return {
      guided: {
        label: 'Guided evidence (current session)',
        unassistedPassed,
        assistedPassed,
        notMet: guidedNotMet,
        totalTasks: tasks.length,
        summary: `${unassistedPassed} unassisted pass, ${assistedPassed} assisted/hinted pass, ${guidedNotMet} not met yet (of ${tasks.length} tasks).`,
      },
      restored: {
        label: 'Restored evidence (historical)',
        restoredSession: Boolean(restoredSession),
        historicalCount,
        historicalPassed,
        summary: historicalCount > 0
          ? `${historicalCount} task(s) carry historical results from a reopened practice file (${historicalPassed} historically passed). Recheck in a live session before counting as current guided evidence.`
          : restoredSession
            ? 'Session was reopened from a practice file; all checked tasks have been rechecked in this session.'
            : 'None — started fresh in this session.',
      },
      independent: {
        label: 'Independent evidence (unprompted fictional case)',
        attempted: Boolean(independentResult),
        passedCount: independentResult?.passedCount ?? 0,
        totalCount: independentResult?.totalCount ?? INDEPENDENT_CASES.length,
        allPassed: Boolean(independentResult?.allPassed),
        status: independentStatus,
      },
      observationChecklist: [
        'Facilitator observed the learner complete a Workbench task directly without guided prompts.',
        'Learner explained a mapping mismatch or readiness blocker in plain language without reading raw JSON.',
        'Learner selected the current frozen External review package and kept Internal and private files separate.',
        'Learner confirmed human gates: Practice results and green readiness never grant client acceptance or live execution authority.',
      ],
      boundaryNote: 'Synthetic training only. Guided, restored, and independent evidence are kept separate. A person (facilitator) must observe live Workbench work; this summary provides no automatic cross-app credit, does not certify a learner, and does not approve any engagement.',
    };
  }

  return {
    mount,
    mountSimulation,
    lessonText,
    trainingReference,
    RETEACH_CONCEPTS,
    reteachForMiss,
    checkReteachProblem,
    WORKBENCH_HANDOFF_PROMPTS,
    handoffPromptForTask,
    INDEPENDENT_CASES,
    evaluateIndependentCheck,
    buildFacilitatorRubric,
  };
}));
