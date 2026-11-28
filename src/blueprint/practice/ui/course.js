/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PracticeCourse = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function mount({ document, paths, modules, detail, course, onStartModule, onStartPlayground, onExample }) {
    const node = (tag, text) => { const element = document.createElement(tag); element.textContent = text; return element; };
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
        nodes.push(start);
        if (!['optional', 'maintainer'].includes(module.path) && typeof onStartPlayground === 'function') {
          const playground = node('button', 'Open ungraded playground'); playground.type = 'button';
          playground.onclick = () => onStartPlayground({ ...module.scenario }, module.path); nodes.push(playground);
        }
      } else {
        nodes.push(node('p', 'This lesson is available for reading. Start or restore practice using the controls above.'));
      }
      for (const outcome of module.outcomes || []) {
        nodes.push(node('h4', `Outcome ${outcome.outcomeId}`), node('p', outcome.why), node('h4', outcome.example.title), node('p', outcome.example.body), node('p', outcome.variation));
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
        if (source) nodes.push(node('h4', source.title), node('p', `${source.repoPath} - ${source.symbol}`), node('p', source.text));
      }
      detail.replaceChildren(...nodes);
    }
    function showPath(path) {
      const items = course.modules.filter(item => item.path === path.id).map(item => {
        const li = node('li', ''); const button = node('button', item.title); button.type = 'button';
        button.dataset.moduleId = item.id;
        button.onclick = () => showModule(item); li.append(button); return li;
      });
      modules.replaceChildren(...items); detail.replaceChildren(node('h3', path.title), node('p', path.summary));
    }
    const pathButtons = course.paths.map(path => {
      const button = node('button', path.title); button.type = 'button'; button.dataset.pathId = path.id; button.onclick = () => showPath(path); return button;
    });
    function showReference() {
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
    paths.replaceChildren(...pathButtons, referenceButton);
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
  return { mount, mountSimulation };
}));
