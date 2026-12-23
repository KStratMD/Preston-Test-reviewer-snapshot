const courseShell = require('../../../../src/blueprint/practice/ui/course.js');
import fs from 'node:fs';
import path from 'node:path';

class Element {
  children: Element[] = []; textContent = ''; type = ''; id = ''; className = ''; onclick?: () => void;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  removeAttribute(name: string) { delete this.attributes[name]; }
  getAttribute(name: string) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
}
function buttons(node: Element): Element[] {
  return node.type === 'button' ? [node] : node.children.flatMap(buttons);
}
const documentStub = { createElement: () => new Element() };
const content = {
  paths: [{ id: 'shared', title: 'Shared', summary: 'Overview' }],
  modules: [{ id: 'd-mappings', title: 'Mappings', path: 'shared', mode: 'practice', availability: 'browse_only', summary: '<img src=x>', prerequisites: ['other'], sourceIds: [], outcomes: [{ outcomeId: 'T2', why: 'Why', example: { title: 'Example', body: 'Body' }, variation: 'Wrong' }] }],
  glossary: [], references: [], referenceDetails: [],
};

test('S6 rich reference facts are literal and record placeholders never require a named key', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, referenceDetails: [{ id: 'blueprint-schema-fields', title: 'Legacy Blueprint v1 fields (reference only)', fields: [{ path: 'example{key}', type: 'unknown', ownOptional: null, optional: false, presence: 'record-value', branches: ['fields branch'], values: ['<img src=x>'], exports: [{ artifact: 'blueprint.export.json', mode: 'value' }] }] }] } });
  paths.children[1].onclick!();
  const all = (node: Element): string => node.textContent + ' ' + node.children.map(all).join(' ');
  expect(all(detail)).toContain('unknown'); expect(all(detail)).toContain('no named key required');
  expect(all(detail)).toContain('blueprint.export.json'); expect(all(detail)).toContain('<img src=x>');
  expect(all(detail)).not.toContain('example{key} (required)');
});

test('browse_course_does_not_replace_workspace', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const workspace = { pendingInput: 'retain this', session: 'original' };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: content });
  expect(paths.children[0].dataset.pathId).toBe('shared');
  paths.children[0].onclick!(); modules.children[0].children[0].onclick!();
  expect(modules.children[0].children[0].dataset.moduleId).toBe('d-mappings');
  expect(workspace).toEqual({ pendingInput: 'retain this', session: 'original' });
  expect(detail.children.map(node => node.textContent)).toContain('<img src=x>');
  expect(buttons(detail)).toHaveLength(0);
  expect(detail.children.map(node => node.textContent).join(' ')).toContain('not required');
});

test('an available course lesson starts only when its start button is selected', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const start = jest.fn();
  const lesson = { ...content.modules[0], path: 'discovery', availability: 'available', scenario: { id: 'order-to-cash-discovery', version: 1 } };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, paths: [{ id: 'discovery', title: 'Discovery', summary: 'Overview' }], modules: [lesson] }, onStartModule: start });
  modules.children[0].children[0].onclick!();
  expect(start).not.toHaveBeenCalled();
  const button = buttons(detail).find(node => node.textContent === 'Start this practice');
  expect(button).toBeDefined(); button!.onclick!();
  expect(button!.dataset.startScenario).toBe('order-to-cash-discovery');
  expect(start).toHaveBeenCalledWith({ id: 'order-to-cash-discovery', version: 1 }, 'discovery', 'practice');
});

test('reference details are displayed as text including nested optional fields', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, referenceDetails: [{ id: 'metadata', title: 'Metadata', fields: [{ path: 'legacy.alias', optional: true }], values: ['approved'], exports: ['proposal.md'], questions: [{ question: 'Which system?' }] }] } });
  const all = (node: Element): string => node.textContent + ' ' + node.children.map(all).join(' ');
  paths.children[1].onclick!();
  expect(all(detail)).toContain('legacy.alias (optional)');
  expect(all(detail)).toContain('approved');
  expect(all(detail)).toContain('proposal.md');
  expect(all(detail)).toContain('Which system?');
  paths.children[0].onclick!();
  paths.children[1].onclick!();
  expect(all(detail)).toContain('legacy.alias (optional)');
});

test('D course offers a distinct playground action without changing the selected workspace while browsing', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const start = jest.fn(); const playground = jest.fn();
  const lesson = { ...content.modules[0], path: 'technical', availability: 'available', scenario: { id: 'd-mappings', version: 1 } };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, paths: [{ id: 'technical', title: 'Technical', summary: 'Overview' }], modules: [lesson] }, onStartModule: start, onStartPlayground: playground });
  modules.children[0].children[0].onclick!(); expect(start).not.toHaveBeenCalled(); expect(playground).not.toHaveBeenCalled();
  buttons(detail).find(node => node.textContent === 'Open ungraded playground')!.onclick!();
  expect(playground).toHaveBeenCalledWith({ id: 'd-mappings', version: 1 }, 'technical'); expect(start).not.toHaveBeenCalled();
  buttons(detail).find(node => node.textContent === 'Start this practice')!.onclick!();
  expect(start).toHaveBeenCalledWith({ id: 'd-mappings', version: 1 }, 'technical', 'practice');
});

test('direct_file_guide_uses_printed_custom_port_url', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../../../src/blueprint/practice/ui/index.html'), 'utf8');
  expect(html).toContain('Open the exact URL printed by the practice server');
  expect(html).not.toMatch(/http:\/\/127\.0\.0\.1:\d+/);
});

test('R3 Bet 8: reteachForMiss offers one authored counterexample and optional fresh problem on guided misses, stays off in unaided/playground, and contains no internal leaks', () => {
  const course = require('../../../../src/blueprint/practice/ui/course.js');
  expect(typeof course.reteachForMiss).toBe('function');
  expect(typeof course.checkReteachProblem).toBe('function');

  const missAssessment = {
    taskId: 'record-purpose',
    passed: false,
    criteria: [{ id: 'purpose', kind: 'readiness_stage', status: 'not_met' }],
    questions: [{ id: 'purpose-effect', status: 'incorrect' }],
    failedAnchors: [],
  };
  const task = { id: 'record-purpose', section: 'engagement', title: 'Record purpose' };

  // Never shown when passed, in unaided evaluation, or in playground
  expect(course.reteachForMiss({ assessment: { ...missAssessment, passed: true }, task })).toBeNull();
  expect(course.reteachForMiss({ assessment: missAssessment, task, unaidedEvaluation: true })).toBeNull();
  expect(course.reteachForMiss({ assessment: missAssessment, task, playground: true })).toBeNull();

  // Offers authored counterexample + fresh problem testing ready-for-review vs authorized-to-act
  const card = course.reteachForMiss({ assessment: missAssessment, task, unaidedEvaluation: false, playground: false });
  expect(card).toBeTruthy();
  expect(card.conceptId).toBe('readiness_vs_authority');
  expect(card.counterexample).toMatch(/fictional/i);
  expect(card.freshProblem.choices.length).toBeGreaterThanOrEqual(3);

  // Separate deterministic check on the fresh problem
  const wrong = course.checkReteachProblem(card.conceptId, 'a');
  expect(wrong.correct).toBe(false);
  const right = course.checkReteachProblem(card.conceptId, card.freshProblem.correctChoiceId);
  expect(right.correct).toBe(true);

  // Check every concept card for plain synthetic wording (zero internal codes, paths or sentinels)
  const serialized = JSON.stringify(course.RETEACH_CONCEPTS ?? {});
  expect(serialized).not.toMatch(/\bsrc\/|\.ts\b|SENTINEL|\bK[123]\b|\bd-import\b/i);
});

test('R3 B2-9: maps c2-login to staff-recorded attribution, returns null for unrecognized misses, uses accurate rule wording, and varies correct answer positions across an independent table', () => {
  const course = require('../../../../src/blueprint/practice/ui/course.js');

  // Unrecognized miss must return null (no unrelated fallback card)
  expect(course.reteachForMiss({
    assessment: {
      taskId: 'unknown-custom-task',
      passed: false,
      criteria: [{ id: 'custom-crit', kind: 'unmapped_custom_kind', status: 'not_met' }],
      questions: [{ id: 'unrecognized-q', status: 'incorrect' }],
      failedAnchors: [],
    },
    task: { id: 'unknown-custom-task', section: 'custom', title: 'Custom' },
  })).toBeNull();

  // Independent expected routing & answer verification table across ALL concept cards
  const cases = [
    {
      missedQuestionId: 'purpose-effect',
      expectedConcept: 'readiness_vs_authority',
      expectedCorrectText: /readiness only means.*human review/i,
      expectedWrongText: /authorizes production sync/i,
    },
    {
      missedQuestionId: 'c2-login',
      expectedConcept: 'staff_recorded_attribution',
      expectedCorrectText: /yes.*attribution|record.*source.*without.*customer account|without a customer login/i,
      expectedWrongText: /customer must log in|only.*customer account/i,
    },
    {
      missedQuestionId: 'c2-keep',
      expectedConcept: 'evidence_and_disagreement',
      expectedCorrectText: /keep both attributed answers/i,
      expectedWrongText: /delete the earlier answer/i,
    },
    {
      missedQuestionId: 'c3-share',
      expectedConcept: 'audience_and_privacy',
      expectedCorrectText: /freeze baseline 2.*external review package/i,
      expectedWrongText: /private working json/i,
    },
    {
      missedCriterionKind: 'link_exists',
      expectedConcept: 'traceability_and_coverage',
      expectedCorrectText: /explicit link.*nontechnical coverage justification|substantive nontechnical/i,
      expectedWrongText: /deliverable title is too short/i,
    },
    {
      missedCriterionKind: 'baseline_current',
      expectedConcept: 'commercial_and_baseline_discipline',
      expectedCorrectText: /deferred.*without inventing prices/i,
      expectedWrongText: /placeholder price/i,
    },
    {
      missedCriterionKind: 'mapping_canon_passes',
      expectedConcept: 'technical_checks_and_evidence',
      expectedCorrectText: /stale.*rerun.*never prove live/i,
      expectedWrongText: /remains current because the earlier fields/i,
    },
  ];

  const correctPositions = new Set<string>();
  for (const row of cases) {
    const assessment = {
      taskId: 't-check',
      passed: false,
      criteria: row.missedCriterionKind ? [{ id: 'c1', kind: row.missedCriterionKind, status: 'not_met' }] : [],
      questions: row.missedQuestionId ? [{ id: row.missedQuestionId, status: 'incorrect' }] : [],
      failedAnchors: [],
    };
    const card = course.reteachForMiss({ assessment, task: { id: 't-check', section: 'custom', title: 'Check' } });
    expect(card).toBeTruthy();
    expect(card.conceptId).toBe(row.expectedConcept);
    const matchedCorrect = card.freshProblem.choices.find((c: any) => row.expectedCorrectText.test(c.text));
    const matchedWrong = card.freshProblem.choices.find((c: any) => row.expectedWrongText.test(c.text));
    expect(matchedCorrect).toBeTruthy();
    expect(matchedWrong).toBeTruthy();
    expect(course.checkReteachProblem(card.conceptId, matchedCorrect.id).correct).toBe(true);
    expect(course.checkReteachProblem(card.conceptId, matchedWrong.id).correct).toBe(false);
    correctPositions.add(matchedCorrect.id);
  }
  // Correct answers must NOT all be in the same slot (must span a, b, c)
  expect(correctPositions.has('a')).toBe(true);
  expect(correctPositions.has('b')).toBe(true);
  expect(correctPositions.has('c')).toBe(true);

  // Plain, accurate wording checks (no overclaiming or jargon)
  const serialized = JSON.stringify(course.RETEACH_CONCEPTS);
  expect(serialized).not.toMatch(/explicit dispositions|prior check digests|only a freshly frozen external review package omits private material|any edit to a mapping invalidates|any edit after a freeze/i);
  expect(serialized).toMatch(/record what is still open/i);
  expect(serialized).toMatch(/earlier test results/i);
  expect(serialized).toMatch(/nontechnical coverage justification/i);
});

test('R3 Bet 9: handoffPromptForTask covers discovery, mapping, and reviewer handoffs; independent cases evaluate without prompts; facilitator rubric separates guided, restored, and independent evidence', () => {
  const course = require('../../../../src/blueprint/practice/ui/course.js');
  expect(typeof course.handoffPromptForTask).toBe('function');
  expect(typeof course.evaluateIndependentCheck).toBe('function');
  expect(typeof course.buildFacilitatorRubric).toBe('function');

  // Discovery, mapping, and reviewer handoffs all produce plain static prompts
  expect(course.handoffPromptForTask('order-to-cash-discovery', 'record-purpose')).toContain('Northwind');
  expect(course.handoffPromptForTask('d-mappings', 'direct')).toMatch(/Workbench|mapping/i);
  expect(course.handoffPromptForTask('d-handoff', 'technical-handoff')).toMatch(/Workbench|handoff|package/i);
  expect(course.handoffPromptForTask('d-review', 'conditional')).toMatch(/Workbench|External|acceptance|review/i);
  // Never returned during unaided evaluation or playground
  expect(course.handoffPromptForTask('d-mappings', 'direct', { unaidedEvaluation: true })).toBeNull();
  expect(course.handoffPromptForTask('d-review', 'conditional', { playground: true })).toBeNull();

  // Independent check uses different fictional cases (not Northwind) and evaluates mismatch + external version without prompts
  const cases = course.INDEPENDENT_CASES;
  expect(Array.isArray(cases)).toBe(true);
  expect(cases.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(cases)).not.toMatch(/Northwind|\bsrc\/|\.ts\b|SENTINEL|\bK[123]\b|\bd-import\b/i);
  const mismatchCase = cases.find((c: { id: string }) => c.id === 'mismatch-diagnosis');
  const versionCase = cases.find((c: { id: string }) => c.id === 'external-version');
  expect(mismatchCase).toBeTruthy();
  expect(versionCase).toBeTruthy();

  const wrongResult = course.evaluateIndependentCheck({
    [mismatchCase.id]: mismatchCase.choices.find((c: { id: string }) => c.id !== mismatchCase.correctChoiceId).id,
    [versionCase.id]: versionCase.choices.find((c: { id: string }) => c.id !== versionCase.correctChoiceId).id,
  });
  expect(wrongResult.passedCount).toBe(0);
  expect(wrongResult.allPassed).toBe(false);

  const rightResult = course.evaluateIndependentCheck({
    [mismatchCase.id]: mismatchCase.correctChoiceId,
    [versionCase.id]: versionCase.correctChoiceId,
  });
  expect(rightResult.passedCount).toBe(cases.length);
  expect(rightResult.allPassed).toBe(true);

  // Facilitator rubric clearly separates guided, restored, and independent evidence and excludes free text
  const rubric = course.buildFacilitatorRubric({
    tasks: [
      { id: 't1', title: 'Task 1' },
      { id: 't2', title: 'Task 2' },
      { id: 't3', title: 'Task 3' },
    ],
    progress: [
      { taskId: 't1', current: 'passed', assisted: false, hintsUsed: 0, attempts: [{ outcome: 'passed', restored: false }] },
      { taskId: 't2', current: 'passed', assisted: true, hintsUsed: 1, attempts: [{ outcome: 'passed', restored: false }] },
      { taskId: 't3', current: 'stale', assisted: false, hintsUsed: 0, attempts: [{ outcome: 'passed', restored: true }] },
    ],
    restoredSession: true,
    refreshResults: false,
    independentResult: rightResult,
  });
  expect(rubric.guided.unassistedPassed).toBe(1);
  expect(rubric.guided.assistedPassed).toBe(1);
  expect(rubric.restored.historicalCount).toBe(1);
  expect(rubric.independent.status).toMatch(/Completed/i);
  expect(rubric.independent.passedCount).toBe(cases.length);
  expect(rubric.observationChecklist.length).toBeGreaterThanOrEqual(3);
  expect(rubric.boundaryNote).toMatch(/person|facilitator/i);
  expect(rubric.boundaryNote).toMatch(/not certify|does not approve|no automatic/i);
});
