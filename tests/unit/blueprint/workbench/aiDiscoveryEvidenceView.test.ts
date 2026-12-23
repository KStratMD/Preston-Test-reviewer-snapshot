import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ProposalBatchSchema } from '../../../../src/blueprint/discovery/proposals';

const sha256Utf8 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

class DomElement {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  type = '';
  name = '';
  value = '';
  checked = false;
  maxLength = 0;
  children: DomElement[] = [];
  options: DomElement[] = [];
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  listeners: Record<string, ((event?: unknown) => unknown)[]> = {};
  oninput: ((event?: unknown) => unknown) | null = null;
  onchange: ((event?: unknown) => unknown) | null = null;
  parentNode: DomElement | null = null;
  ownerDocument: DomDocument;

  constructor(tag: string, doc: DomDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }

  append(...nodes: Array<DomElement | string>) {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new DomElement('#TEXT', this.ownerDocument);
        textNode.textContent = node;
        textNode.parentNode = this;
        this.children.push(textNode);
      } else {
        node.parentNode = this;
        this.children.push(node);
        if (this.tagName === 'SELECT' && node.tagName === 'OPTION') {
          this.options.push(node);
          if (this.options.length === 1 && !this.value) this.value = node.value;
        }
      }
    }
  }

  prepend(...nodes: Array<DomElement | string>) {
    for (const node of [...nodes].reverse()) {
      if (typeof node === 'string') {
        const textNode = new DomElement('#TEXT', this.ownerDocument);
        textNode.textContent = node;
        textNode.parentNode = this;
        this.children.unshift(textNode);
      } else {
        node.parentNode = this;
        this.children.unshift(node);
      }
    }
  }

  replaceChildren(...nodes: Array<DomElement | string>) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    if (this.tagName === 'SELECT') {
      this.options = [];
      this.value = '';
    }
    this.append(...nodes);
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }

  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }

  hasAttribute(name: string) {
    return Object.hasOwn(this.attributes, name);
  }

  addEventListener(type: string, listener: (event?: unknown) => unknown) {
    (this.listeners[type] ??= []).push(listener);
  }

  dispatchEvent(event: { type: string; preventDefault?: () => void }) {
    for (const listener of this.listeners[event.type] ?? []) listener(event);
    if (event.type === 'input') {
      let cur: DomElement | null = this;
      while (cur) {
        cur.oninput?.(event);
        cur = cur.parentNode;
      }
    } else if (event.type === 'change') {
      let cur: DomElement | null = this;
      while (cur) {
        cur.onchange?.(event);
        cur = cur.parentNode;
      }
    }
  }

  click() {
    this.dispatchEvent({ type: 'click', preventDefault() {} });
  }

  findAll(predicate: (el: DomElement) => boolean): DomElement[] {
    const out: DomElement[] = [];
    const walk = (node: DomElement) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    for (const child of this.children) walk(child);
    return out;
  }

  fullText(): string {
    const parts: string[] = [];
    const walk = (node: DomElement) => {
      if (node.textContent) parts.push(node.textContent);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return parts.join(' ');
  }
}

class DomDocument {
  createElement(tag: string) {
    return new DomElement(tag, this);
  }
}

interface WorkbenchAiApi {
  groupDiscoveryProposals: (proposals: readonly Record<string, unknown>[]) => {
    questionGroups: {
      question: Record<string, unknown>;
      responses: { response: Record<string, unknown>; requirements: Record<string, unknown>[] }[];
      contradictions: Record<string, unknown>[];
    }[];
    unlinkedResponses: { response: Record<string, unknown>; requirements: Record<string, unknown>[] }[];
    unlinkedRequirements: Record<string, unknown>[];
    unlinkedContradictions: Record<string, unknown>[];
    unknowns: Record<string, unknown>[];
    followUps: Record<string, unknown>[];
  };
  renderDiscoveryReview: (
    container: DomElement,
    review: Record<string, unknown>,
    options?: {
      onPreview?: (edits: { reviewerRole: string; items: Record<string, unknown>[] }) => unknown;
      onCommit?: (handle: string) => unknown;
      onReject?: () => void;
      onStatus?: (message: string) => void;
    },
  ) => {
    groups: ReturnType<WorkbenchAiApi['groupDiscoveryProposals']>;
    readSelection: () => { reviewerRole: string; items: Record<string, unknown>[] };
    cards: { proposalId: string; kind: string; selected: DomElement; choices: { control: DomElement; ref: unknown }[] }[];
  };
}

function loadWorkbenchAi() {
  const doc = new DomDocument();
  const win: Record<string, unknown> = {
    setTimeout,
    clearTimeout,
  };
  const context = vm.createContext({
    document: doc,
    window: win,
    URL,
    Blob,
    Uint8Array,
    Map,
    Set,
    Promise,
    Object,
    Array,
    JSON,
    String,
    Number,
    Boolean,
    Error,
  });
  const source = readFileSync(path.resolve(__dirname, '../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
  vm.runInContext(source, context);
  return { doc, ai: win.WorkbenchAi as WorkbenchAiApi };
}

function makeRef(sourceId: string, start: number, end: number) {
  return {
    sourceId,
    originalSha256: 'a'.repeat(64),
    extractionSha256: 'b'.repeat(64),
    anchor: { kind: 'text', start, end },
  };
}

function makeCitation(sourceId: string, name: string, start: number, end: number, quote: string) {
  return {
    quote,
    ref: makeRef(sourceId, start, end),
    source: { id: sourceId, name },
  };
}

test('starts every proposal and citation checkbox unchecked and always sends explicit sourceRefs', async () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'notes.txt', 0, 10, 'Passage one');
  const c2 = makeCitation('s01', 'notes.txt', 11, 22, 'Passage two');
  const c3 = makeCitation('s01', 'notes.txt', 23, 36, 'Passage three');

  let capturedPreview: { reviewerRole: string; items: Record<string, unknown>[] } | undefined;
  ai.renderDiscoveryReview(
    container,
    {
      stale: false,
      bundle: {
        coverage: { screenedPairs: 0, unscreenedPairs: 3 },
        proposals: [
          { proposalId: 'p01', kind: 'question', text: 'Which ledger posts invoices?', sourceRefs: [] },
          { proposalId: 'p02', kind: 'response', questionProposalId: 'p01', text: 'ERP posts invoices.', sourceRefs: [c1.ref] },
        ],
        screens: [],
      },
      passages: [
        { proposalId: 'p01', citations: [] },
        { proposalId: 'p02', citations: [c1] },
      ],
      citationOptions: [c1, c2, c3],
      citationOptionsOmitted: 0,
      sourcePassages: [{
        sourceId: 's01',
        occurrenceId: 's01',
        name: 'notes.txt',
        passagesOmitted: 0,
        passages: [
          { passageId: 'p1', anchor: c1.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c1 },
          { passageId: 'p2', anchor: c2.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c2 },
          { passageId: 'p3', anchor: c3.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c3 },
        ],
      }],
      screenBindings: [],
      proposalClaimDigests: {
        p01: sha256Utf8('Which ledger posts invoices?'),
        p02: sha256Utf8('ERP posts invoices.'),
      },
      existingRoles: ['Solutions Architect'],
      gaps: [],
      questions: [],
      responses: [],
    },
    {
      onPreview: edits => {
        capturedPreview = edits;
        return { ok: true, handle: 'h1', items: [] };
      },
    },
  );

  const proposalBoxes = container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal');
  const citationBoxes = container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation');
  expect(proposalBoxes).toHaveLength(2);
  expect(citationBoxes.length).toBeGreaterThanOrEqual(6);
  expect(proposalBoxes.every(el => el.checked === false)).toBe(true);
  expect(citationBoxes.every(el => el.checked === false)).toBe(true);

  // Select p01 (no citations checked) and p02 (explicitly select 3rd eligible passage beyond first two).
  proposalBoxes[0].checked = true;
  proposalBoxes[1].checked = true;
  const p02ThirdPassageBox = citationBoxes.find(el => el.dataset.proposalId === 'p02' && el.dataset.passageId === 'p3');
  expect(p02ThirdPassageBox).toBeDefined();
  p02ThirdPassageBox!.checked = true;

  const reviewer = container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryReviewer')[0];
  reviewer.value = 'Solutions Architect';
  const previewBtn = container.findAll(el => el.tagName === 'BUTTON' && el.textContent === 'Preview discovery selection')[0];
  previewBtn.click();
  await new Promise(resolve => setImmediate(resolve));

  expect(capturedPreview).toBeDefined();
  expect(capturedPreview!.items).toHaveLength(2);
  expect(capturedPreview!.items[0]).toMatchObject({ proposalId: 'p01', sourceRefs: [] });
  expect(capturedPreview!.items[1]).toMatchObject({ proposalId: 'p02', sourceRefs: [c3.ref] });
});

test('groups proposals hierarchically with unlinked items and renders two-parent contradictions once without duplicate selection', () => {
  const { doc, ai } = loadWorkbenchAi();
  const c1 = makeCitation('s01', 'a.txt', 0, 5, 'Quote A');
  const proposals = [
    { proposalId: 'p01', kind: 'question', text: 'Q1?', sourceRefs: [] },
    { proposalId: 'p02', kind: 'response', questionProposalId: 'p01', text: 'R1', sourceRefs: [c1.ref] },
    { proposalId: 'p03', kind: 'response', questionProposalId: 'p01', text: 'R2', sourceRefs: [c1.ref] },
    { proposalId: 'p04', kind: 'business_requirement', responseProposalId: 'p02', text: 'Req from R1', sourceRefs: [c1.ref] },
    { proposalId: 'p05', kind: 'open_contradiction', questionProposalId: 'p01', responseProposalIds: ['p02', 'p03'], text: 'R1 conflicts with R2', sourceRefs: [] },
    { proposalId: 'p06', kind: 'response', questionProposalId: null, text: 'Unlinked R', sourceRefs: [c1.ref] },
    { proposalId: 'p07', kind: 'business_requirement', responseProposalId: 'p06', text: 'Req from unlinked R', sourceRefs: [c1.ref] },
    { proposalId: 'p08', kind: 'unknown_draft', text: 'Unknown item', sourceRefs: [] },
    { proposalId: 'p09', kind: 'follow_up_draft', text: 'Follow-up item', sourceRefs: [] },
  ];

  const grouped = ai.groupDiscoveryProposals(proposals);
  expect(grouped.questionGroups).toHaveLength(1);
  expect(grouped.questionGroups[0].responses.map(r => r.response.proposalId)).toEqual(['p02', 'p03']);
  expect(grouped.questionGroups[0].responses[0].requirements.map(r => r.proposalId)).toEqual(['p04']);
  expect(grouped.questionGroups[0].contradictions.map(c => c.proposalId)).toEqual(['p05']);
  expect(grouped.unlinkedResponses).toHaveLength(1);
  expect(grouped.unlinkedResponses[0].requirements.map(r => r.proposalId)).toEqual(['p07']);
  expect(grouped.unknowns.map(u => u.proposalId)).toEqual(['p08']);
  expect(grouped.followUps.map(f => f.proposalId)).toEqual(['p09']);

  const container = doc.createElement('div');
  const controller = ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: { coverage: { screenedPairs: 0, unscreenedPairs: 0 }, proposals, screens: [] },
    passages: proposals.map(p => ({ proposalId: p.proposalId, citations: p.sourceRefs.length ? [c1] : [] })),
    citationOptions: [c1],
    sourcePassages: [],
    screenBindings: [],
    proposalClaimDigests: {},
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });

  // Two-parent contradiction p05 is rendered ONCE with both parent response IDs and a single checkbox.
  const contradictionCards = container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p05');
  expect(contradictionCards).toHaveLength(1);
  expect(contradictionCards[0].fullText()).toContain('p02');
  expect(contradictionCards[0].fullText()).toContain('p03');
  const p05Checkboxes = container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal' && el.dataset.proposalId === 'p05');
  expect(p05Checkboxes).toHaveLength(1);

  // Requirement p04 is nested inside p02's branch inside p01's question group.
  const qGroup = container.findAll(el => el.dataset.groupQuestionId === 'p01')[0];
  const rBranch = qGroup.findAll(el => el.dataset.branchResponseId === 'p02')[0];
  expect(rBranch.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p04')).toHaveLength(1);

  // Unlinked items are preserved in their respective groups.
  expect(container.findAll(el => el.dataset.groupKind === 'unlinked-responses')[0].findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p07')).toHaveLength(1);
  expect(container.findAll(el => el.dataset.groupKind === 'unknowns')[0].findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p08')).toHaveLength(1);
  expect(container.findAll(el => el.dataset.groupKind === 'follow-ups')[0].findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p09')).toHaveLength(1);

  // Selecting every proposal checkbox produces exactly 9 unique items (zero duplicate selection).
  for (const box of container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal')) box.checked = true;
  const ids = controller.readSelection().items.map(item => item.proposalId);
  expect(ids).toHaveLength(9);
  expect(new Set(ids).size).toBe(9);
});

test('populates deterministic role picker datalist strictly from existingRoles and supports manual typing', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'a.txt', 0, 10, 'Quote text');
  const controller = ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: {
      coverage: { screenedPairs: 0, unscreenedPairs: 0 },
      proposals: [
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'AI mentions Imaginary Role', sourceRefs: [c1.ref] },
        { proposalId: 'p02', kind: 'follow_up_draft', text: 'Follow up with Imaginary Role', sourceRefs: [] },
      ],
      screens: [],
    },
    passages: [{ proposalId: 'p01', citations: [c1] }, { proposalId: 'p02', citations: [] }],
    citationOptions: [c1],
    sourcePassages: [],
    screenBindings: [],
    proposalClaimDigests: {},
    existingRoles: ['Engagement Lead', 'Finance Controller'],
    gaps: [],
    questions: [],
    responses: [],
  });

  const datalist = container.findAll(el => el.tagName === 'DATALIST' && el.id === 'ai-discovery-roles')[0];
  expect(datalist).toBeDefined();
  expect(datalist.children.map(option => option.value)).toEqual(['Engagement Lead', 'Finance Controller']);
  expect(datalist.children.map(option => option.value)).not.toContain('Imaginary Role');

  const reviewer = container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryReviewer')[0];
  const respondent = container.findAll(el => el.tagName === 'INPUT' && el.name === 'respondentRole')[0];
  const owner = container.findAll(el => el.tagName === 'INPUT' && el.name === 'ownerRole')[0];
  expect(reviewer.getAttribute('list')).toBe('ai-discovery-roles');
  expect(respondent.getAttribute('list')).toBe('ai-discovery-roles');
  expect(owner.getAttribute('list')).toBe('ai-discovery-roles');

  // Manual typing works freely alongside the datalist.
  for (const box of container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal')) box.checked = true;
  reviewer.value = 'Manually Typed Reviewer';
  respondent.value = 'Manually Typed Respondent';
  owner.value = 'Manually Typed Owner';
  const selection = controller.readSelection();
  expect(selection.reviewerRole).toBe('Manually Typed Reviewer');
  expect(selection.items[0]).toMatchObject({ proposalId: 'p01', respondentRole: 'Manually Typed Respondent' });
  expect(selection.items[1]).toMatchObject({ proposalId: 'p02', ownerRole: 'Manually Typed Owner' });
});

test('shows Unscreened immediately on wording mismatch and immediately on input edit, plus structural gap, formula-cache, and unavailable badges', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'orders.csv', 0, 18, 'Order100\tConfirmed');
  const c2 = makeCitation('s02', 'calc.xlsx', 0, 14, 'Total\t=SUM(A1)');
  const c3 = makeCitation('s01', 'orders.csv', 19, 34, 'Order101\tShipped');
  const screenedClaim = 'Order100 is confirmed.';
  const mismatchedClaim = 'Order100 is confirmed with extra wording.';

  ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: {
      coverage: { screenedPairs: 1, unscreenedPairs: 2 },
      proposals: [
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: screenedClaim, sourceRefs: [c1.ref] },
        { proposalId: 'p02', kind: 'response', questionProposalId: null, text: mismatchedClaim, sourceRefs: [c1.ref] },
        { proposalId: 'p03', kind: 'response', questionProposalId: null, text: 'Cached spreadsheet total.', sourceRefs: [c2.ref] },
      ],
      screens: [
        { pairId: 'pair-001', availability: 'available', label: 'supports_text', modelId: 'screener', distribution: null, reason: null },
        { pairId: 'pair-002', availability: 'unavailable', label: null, modelId: 'screener', distribution: null, reason: 'formula_cache_unverified' },
      ],
    },
    passages: [
      { proposalId: 'p01', citations: [c1] },
      { proposalId: 'p02', citations: [c1] },
      { proposalId: 'p03', citations: [c2] },
    ],
    citationOptions: [c1, c3, c2],
    sourcePassages: [
      {
        sourceId: 's01',
        occurrenceId: 's01',
        name: 'orders.csv',
        passagesOmitted: 0,
        passages: [
          { passageId: 'p1', anchor: c1.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c1 },
          { passageId: 'p2', anchor: c3.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c3 },
        ],
      },
      {
        sourceId: 's02',
        occurrenceId: 's02',
        name: 'calc.xlsx',
        passagesOmitted: 0,
        passages: [
          {
            passageId: 'p1',
            anchor: c2.ref.anchor,
            eligibleForScreening: true,
            formulaCacheDependent: true,
            gaps: [
              { code: 'formula_not_evaluated', anchor: c2.ref.anchor, detail: 'Cached value' },
              { code: 'layout_uncertain', anchor: c2.ref.anchor, detail: 'Merged cells' },
            ],
            citation: c2,
          },
        ],
      },
    ],
    screenBindings: [
      {
        runId: 'run-1',
        candidateId: 'c01',
        pairId: 'pair-001',
        sourceId: 's01',
        passageId: 'p1',
        anchor: c1.ref.anchor,
        claimSha256: sha256Utf8(screenedClaim),
        contextSha256: 'c'.repeat(64),
        requestedModel: 'screener',
        versionLabel: null,
        rubricVersion: 1,
        availability: 'available',
        reason: null,
        formulaCacheDependent: false,
        gaps: [],
        gapsOmitted: 0,
      },
      {
        runId: 'run-1',
        candidateId: 'c02',
        pairId: 'pair-002',
        sourceId: 's02',
        passageId: 'p1',
        anchor: c2.ref.anchor,
        claimSha256: sha256Utf8('Cached spreadsheet total.'),
        contextSha256: 'd'.repeat(64),
        requestedModel: 'screener',
        versionLabel: null,
        rubricVersion: 1,
        availability: 'unavailable',
        reason: 'formula_cache_unverified',
        formulaCacheDependent: true,
        gaps: [{ code: 'formula_not_evaluated', anchor: c2.ref.anchor, note: 'Cached' }],
        gapsOmitted: 0,
      },
    ],
    proposalClaimDigests: {
      p01: sha256Utf8(screenedClaim),
      p02: sha256Utf8(mismatchedClaim),
      p03: sha256Utf8('Cached spreadsheet total.'),
    },
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });

  const badgesFor = (proposalId: string) => {
    const card = container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === proposalId)[0];
    const strip = card.findAll(el => el.className === 'bp-discovery-badges')[0];
    return strip.children.map(chip => chip.textContent);
  };

  // p01 matches screened candidate text & available screen -> NOT unscreened initially.
  expect(badgesFor('p01')).not.toContain('Unscreened');
  // p02 wording differs from screened candidate text -> Unscreened immediately on first render.
  expect(badgesFor('p02')).toContain('Unscreened');
  // p03 has formula-cache guard, extraction gaps, unavailable screen, and Unscreened.
  expect(badgesFor('p03')).toEqual(expect.arrayContaining([
    'Unscreened',
    'Formula cache unverified',
    'Screen unavailable: formula_cache_unverified',
    'Extraction gap: formula_not_evaluated',
    'Extraction gap: layout_uncertain',
  ]));

  // Editing p01's wording flips it to Unscreened immediately on input event.
  const p01Card = container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p01')[0];
  const p01Textarea = p01Card.findAll(el => el.tagName === 'TEXTAREA')[0];
  p01Textarea.value = 'Order100 is confirmed (reviewer edited).';
  p01Textarea.dispatchEvent({ type: 'input' });
  expect(badgesFor('p01')).toContain('Unscreened');

  // Reverting p01 back to exact original wording restores screened badge state.
  p01Textarea.value = screenedClaim;
  p01Textarea.dispatchEvent({ type: 'input' });
  expect(badgesFor('p01')).not.toContain('Unscreened');

  // Other host-located passages render with location prefix so exact quote stays unique on cited blockquote.
  const otherQuotes = p01Card.findAll(el => el.className === 'bp-evidence-other-quote').map(el => el.textContent);
  expect(otherQuotes.some(text => text.includes(' — Order101\tShipped'))).toBe(true);
});

test('calibration guard hides qualitative screener chips, probability bars, thresholds, and confidence sorting in Phase 1', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'a.txt', 0, 10, 'Evidence one');
  const c2 = makeCitation('s01', 'a.txt', 11, 22, 'Evidence two');

  ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: {
      coverage: { screenedPairs: 2, unscreenedPairs: 0 },
      proposals: [
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Lower probability claim', sourceRefs: [c1.ref] },
        { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Higher probability claim', sourceRefs: [c2.ref] },
      ],
      screens: [
        {
          pairId: 'pair-001',
          availability: 'available',
          label: 'contradicts_text',
          modelId: 'screener',
          distribution: { supports_text: 0.12, contradicts_text: 0.81, does_not_address: 0.04, insufficient_context: 0.03 },
          reason: null,
        },
        {
          pairId: 'pair-002',
          availability: 'available',
          label: 'supports_text',
          modelId: 'screener',
          distribution: { supports_text: 0.96, contradicts_text: 0.01, does_not_address: 0.02, insufficient_context: 0.01 },
          reason: null,
        },
      ],
    },
    passages: [{ proposalId: 'p01', citations: [c1] }, { proposalId: 'p02', citations: [c2] }],
    citationOptions: [c1, c2],
    sourcePassages: [],
    screenBindings: [
      {
        runId: 'run-1', candidateId: 'c01', pairId: 'pair-001', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha256Utf8('Lower probability claim'), contextSha256: 'e'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, gaps: [], gapsOmitted: 0,
      },
      {
        runId: 'run-1', candidateId: 'c02', pairId: 'pair-002', sourceId: 's01', passageId: 'p2',
        anchor: c2.ref.anchor, claimSha256: sha256Utf8('Higher probability claim'), contextSha256: 'f'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, gaps: [], gapsOmitted: 0,
      },
    ],
    proposalClaimDigests: {
      p01: sha256Utf8('Lower probability claim'),
      p02: sha256Utf8('Higher probability claim'),
    },
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });

  const fullText = container.fullText();
  for (const forbidden of [
    'supports_text',
    'contradicts_text',
    'does_not_address',
    'insufficient_context',
    '0.96',
    '96%',
    '0.81',
    '81%',
    'threshold',
    'confidence',
  ]) {
    expect(fullText.toLowerCase()).not.toContain(forbidden);
  }
  expect(container.findAll(el => el.tagName === 'PROGRESS' || el.tagName === 'METER')).toHaveLength(0);

  // Order stays [p01, p02] — no confidence-based re-sorting.
  const renderedIds = container.findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId))
    .map(el => el.dataset.proposalId);
  expect(renderedIds).toEqual(['p01', 'p02']);
});

test('handles citation changes, prevents cross-claim unavailable bleed, respects fullQuoteScreened/untrimmed/condition edits, preserves union citations & collapsed disclosure, and caps datalist roles at 200 chars', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'orders.csv', 0, 12, 'Screened row');
  const c2 = makeCitation('s01', 'orders.csv', 13, 27, 'Unscreened row');
  const preciseSubCitation = {
    quote: 'B2 cached value',
    ref: { sourceId: 's02', originalSha256: 'a'.repeat(64), extractionSha256: 'b'.repeat(64), anchor: { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'B2' } },
    source: { id: 's02', name: 'sheet.xlsx' },
    formulaCacheDependent: true,
    gaps: [{ code: 'formula_not_evaluated', anchor: { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'B2' }, detail: 'Cached' }],
  };
  const sha = (s: string) => createHash('sha256').update(Buffer.from(s, 'utf16le')).digest('hex');

  ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: {
      coverage: { screenedPairs: 2, unscreenedPairs: 1 },
      proposals: [
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Claim A screened', sourceRefs: [c1.ref] },
        { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Claim B partial quote', sourceRefs: [c1.ref] },
        { proposalId: 'p03', kind: 'response', questionProposalId: null, text: '  Untrimmed claim  ', sourceRefs: [c1.ref] },
        { proposalId: 'p04', kind: 'unknown_draft', text: 'Unknown with condition', sourceRefs: [c1.ref] },
        { proposalId: 'p05', kind: 'response', questionProposalId: null, text: 'Sub-anchor citation claim', sourceRefs: [preciseSubCitation.ref] },
      ],
      screens: [],
    },
    passages: [
      { proposalId: 'p01', citations: [c1] },
      { proposalId: 'p02', citations: [c1] },
      { proposalId: 'p03', citations: [c1] },
      { proposalId: 'p04', citations: [c1] },
      { proposalId: 'p05', citations: [preciseSubCitation] },
    ],
    citationOptions: [c1, c2],
    sourcePassages: [{
      sourceId: 's01',
      occurrenceId: 's01',
      name: 'orders.csv',
      passagesOmitted: 0,
      passages: [
        { passageId: 'p1', anchor: c1.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c1 },
        { passageId: 'p2', anchor: c2.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c2 },
      ],
    }],
    screenBindings: [
      // Available screen for Claim A (p01)
      {
        runId: 'r1', candidateId: 'c01', pairId: 'pair-001', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha('Claim A screened'), contextSha256: '1'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1,
        availability: 'available', reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
      },
      // Unavailable screen for an unrelated claim on the same anchor — must NOT bleed onto p01!
      {
        runId: 'r1', candidateId: 'c99', pairId: 'pair-099', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha('Unrelated failing claim'), contextSha256: '1'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1,
        availability: 'unavailable', reason: 'provider_unavailable', formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
      },
      // Available screen for Claim B (p02), but fullQuoteScreened === false (DOCX shared-anchor partial slice)
      {
        runId: 'r1', candidateId: 'c02', pairId: 'pair-002', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha('Claim B partial quote'), contextSha256: '1'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1,
        availability: 'available', reason: null, formulaCacheDependent: false, fullQuoteScreened: false, gaps: [], gapsOmitted: 0,
      },
      // Available screen matching trimmed text of p03 ("Untrimmed claim"), while p03 itself has leading/trailing spaces
      {
        runId: 'r1', candidateId: 'c03', pairId: 'pair-003', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha('Untrimmed claim'), contextSha256: '1'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1,
        availability: 'available', reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
      },
      // Available screen for unknown_draft p04
      {
        runId: 'r1', candidateId: 'c04', pairId: 'pair-004', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha('Unknown with condition'), contextSha256: '1'.repeat(64),
        requestedModel: 'screener', versionLabel: null, rubricVersion: 1,
        availability: 'available', reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
      },
    ],
    proposalClaimDigests: {
      p01: sha('Claim A screened'),
      p02: sha('Claim B partial quote'),
      p03: sha('Untrimmed claim'),
      p04: sha('Unknown with condition'),
      p05: sha('Sub-anchor citation claim'),
    },
    existingRoles: ['Valid Role', 'Z'.repeat(201)],
    gaps: [],
    questions: [],
    responses: [],
  });

  const cardFor = (id: string) => container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === id)[0];
  const badgesFor = (id: string) => cardFor(id).findAll(el => el.className === 'bp-discovery-badges')[0].children.map(c => c.textContent);

  // 1. p01 starts screened and does NOT borrow provider_unavailable from unrelated claim c99 on the same anchor.
  expect(badgesFor('p01')).toEqual([]);

  // 2. Checking an unscreened citation (c2) on p01 WITHOUT editing wording immediately flips p01 to Unscreened.
  // Clearing the last checked citation keeps Unscreened (no fallback to original proposal citations); checking the screened citation (c1) clears Unscreened.
  const p01UnscreenedBox = cardFor('p01').findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation' && el.dataset.passageId === 'p2')[0];
  const p01ScreenedBox = cardFor('p01').findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation' && el.dataset.passageId === 'p1')[0];
  expect(p01UnscreenedBox).toBeDefined();
  expect(p01ScreenedBox).toBeDefined();
  p01UnscreenedBox.checked = true;
  p01UnscreenedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p01')).toContain('Unscreened');
  p01UnscreenedBox.checked = false;
  p01UnscreenedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p01')).toContain('Unscreened');
  p01ScreenedBox.checked = true;
  p01ScreenedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p01')).not.toContain('Unscreened');
  p01ScreenedBox.checked = false;
  p01ScreenedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p01')).toContain('Unscreened');

  // 3. p02 has fullQuoteScreened: false -> Unscreened immediately.
  expect(badgesFor('p02')).toContain('Unscreened');

  // 4. p03 has untrimmed proposal text -> Unscreened immediately.
  expect(badgesFor('p03')).toContain('Unscreened');

  // 5. Editing condition on p04 flips it to Unscreened immediately.
  expect(badgesFor('p04')).not.toContain('Unscreened');
  const p04Condition = cardFor('p04').findAll(el => el.tagName === 'INPUT' && el.name === 'condition')[0];
  p04Condition.value = 'Verify before go-live';
  p04Condition.dispatchEvent({ type: 'input' });
  expect(badgesFor('p04')).toContain('Unscreened');

  // 6. Partial sub-anchor citation on p05 renders formula-cache and extraction-gap badges directly from review.passages.
  expect(badgesFor('p05')).toEqual(expect.arrayContaining(['Formula cache unverified', 'Extraction gap: formula_not_evaluated']));

  // 7. Union of all review.passages citations: p01's replacement picker includes p05's precise B2 citation
  // inside its own sorted source group (s02, in source order), not an ungrouped trailing bucket!
  const p01OtherDetails = cardFor('p01').findAll(el => el.tagName === 'DETAILS' && el.className === 'bp-evidence-other-passages')[0];
  expect(p01OtherDetails).toBeDefined();
  expect(p01OtherDetails.open).toBe(false);
  const p01SourceGroups = p01OtherDetails.findAll(el => el.className === 'bp-evidence-source-group');
  expect(p01SourceGroups.map(el => el.dataset.sourceId)).toEqual(['s01', 's02']);
  expect(p01SourceGroups[1].fullText()).toContain('B2 cached value');

  // 8. Role picker datalist filters out >200-char roles.
  const datalist = container.findAll(el => el.tagName === 'DATALIST' && el.id === 'ai-discovery-roles')[0];
  expect(datalist.children.map(o => o.value)).toEqual(['Valid Role']);
});

test('merges uncapped proposal citations into their own source bucket in anchor source order', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const s01Start = makeCitation('s01', 'first.txt', 0, 10, 'S1 start');
  const s01Middle = makeCitation('s01', 'first.txt', 15, 25, 'S1 middle uncapped');
  const s01End = makeCitation('s01', 'first.txt', 30, 40, 'S1 end');
  const s02Only = makeCitation('s02', 'second.txt', 0, 10, 'S2 only');

  ai.renderDiscoveryReview(container, {
    stale: false,
    bundle: {
      coverage: { screenedPairs: 0, unscreenedPairs: 0 },
      proposals: [
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Claim citing S2', sourceRefs: [s02Only.ref] },
        { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Claim citing uncapped S1 middle', sourceRefs: [s01Middle.ref] },
      ],
      screens: [],
    },
    passages: [
      { proposalId: 'p01', citations: [s02Only] },
      { proposalId: 'p02', citations: [s01Middle] },
    ],
    citationOptions: [s01Start, s01End, s02Only],
    sourcePassages: [
      {
        sourceId: 's01', occurrenceId: 's01', name: 'first.txt', passagesOmitted: 1,
        passages: [
          { passageId: 'p1', anchor: s01Start.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: s01Start },
          { passageId: 'p3', anchor: s01End.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: s01End },
        ],
      },
      {
        sourceId: 's02', occurrenceId: 's02', name: 'second.txt', passagesOmitted: 0,
        passages: [
          { passageId: 'p1', anchor: s02Only.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: s02Only },
        ],
      },
    ],
    screenBindings: [],
    proposalClaimDigests: {},
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });

  const p01Card = container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p01')[0];
  const groups = p01Card.findAll(el => el.className === 'bp-evidence-source-group');
  expect(groups.map(g => g.dataset.sourceId)).toEqual(['s01']);
  const quotes = groups[0].findAll(el => el.className === 'bp-evidence-other-quote').map(el => el.textContent);
  expect(quotes).toEqual([
    '{"kind":"text","start":0,"end":10} — S1 start',
    '{"kind":"text","start":15,"end":25} — S1 middle uncapped',
    '{"kind":"text","start":30,"end":40} — S1 end',
  ]);
});

test('PR 2C: verified + active calibrated triage sorts conflicts/ambiguous/gaps/unscreened first, preserves 1-click Source order toggle + edits, styles non-support like unscreened, and never displays a verified badge', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'notes.txt', 0, 14, 'Passage one.');
  const c2 = makeCitation('s01', 'notes.txt', 15, 30, 'Passage two.');
  const c3 = makeCitation('s01', 'notes.txt', 31, 46, 'Passage three.');
  const c4 = makeCitation('s01', 'notes.txt', 47, 62, 'Passage four.');
  const c5 = makeCitation('s01', 'notes.txt', 63, 78, 'Passage five.');
  const c6 = makeCitation('s01', 'notes.txt', 79, 95, 'Passage six.');

  const proposals = [
    { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Clear supported claim.', sourceRefs: [c1.ref] },
    { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Does not address claim.', sourceRefs: [c2.ref] },
    { proposalId: 'p03', kind: 'response', questionProposalId: null, text: 'Insufficient context claim.', sourceRefs: [c3.ref] },
    { proposalId: 'p04', kind: 'response', questionProposalId: null, text: 'Unscreened claim.', sourceRefs: [c4.ref] },
    { proposalId: 'p05', kind: 'response', questionProposalId: null, text: 'Ambiguous low-margin claim.', sourceRefs: [c5.ref] },
    { proposalId: 'p06', kind: 'response', questionProposalId: null, text: 'Conflicting claim.', sourceRefs: [c6.ref] },
  ];

  const binding = (
    pairId: string,
    passageId: string,
    citation: ReturnType<typeof makeCitation>,
    claim: string,
    label: string,
    distribution: Record<string, number>,
  ) => ({
    runId: 'run-triage',
    candidateId: 'c-' + pairId,
    pairId,
    sourceId: citation.ref.sourceId,
    passageId,
    anchor: citation.ref.anchor,
    claimSha256: sha256Utf8(claim),
    contextSha256: 'a'.repeat(64),
    requestedModel: 'kev-4b-2026-11-01',
    versionLabel: null,
    rubricVersion: 1,
    availability: 'available',
    reason: null,
    formulaCacheDependent: false,
    fullQuoteScreened: true,
    gaps: [],
    gapsOmitted: 0,
    label,
    distribution,
  });

  const controller = ai.renderDiscoveryReview(container, {
    stale: false,
    calibrationStatus: 'verified',
    calibrationReason: null,
    calibratedTriageActive: true,
    triageMode: 'trial',
    calibration: {
      calibrationStatus: 'verified',
      reason: null,
      attestationNotice: 'Runtime serving-model identity checks compare self-reported provider model strings strictly in memory against an independently trusted calibration manifest; this is not cryptographic attestation of model weights.',
    },
    bundle: {
      coverage: { screenedPairs: 5, unscreenedPairs: 1 },
      proposals,
      screens: [],
    },
    passages: [
      { proposalId: 'p01', citations: [c1] },
      { proposalId: 'p02', citations: [c2] },
      { proposalId: 'p03', citations: [c3] },
      { proposalId: 'p04', citations: [c4] },
      { proposalId: 'p05', citations: [c5] },
      { proposalId: 'p06', citations: [c6] },
    ],
    citationOptions: [c1, c2, c3, c4, c5, c6],
    sourcePassages: [{
      sourceId: 's01',
      occurrenceId: 's01',
      name: 'notes.txt',
      passagesOmitted: 0,
      passages: [c1, c2, c3, c4, c5, c6].map((citation, idx) => ({
        passageId: 'p' + (idx + 1),
        anchor: citation.ref.anchor,
        eligibleForScreening: true,
        formulaCacheDependent: false,
        gaps: [],
        citation,
      })),
    }],
    screenBindings: [
      binding('pair-001', 'p1', c1, 'Clear supported claim.', 'supports_text',
        { supports_text: 0.91, contradicts_text: 0.03, does_not_address: 0.03, insufficient_context: 0.03 }),
      binding('pair-002', 'p2', c2, 'Does not address claim.', 'does_not_address',
        { supports_text: 0.05, contradicts_text: 0.05, does_not_address: 0.85, insufficient_context: 0.05 }),
      binding('pair-003', 'p3', c3, 'Insufficient context claim.', 'insufficient_context',
        { supports_text: 0.05, contradicts_text: 0.05, does_not_address: 0.05, insufficient_context: 0.85 }),
      binding('pair-005', 'p5', c5, 'Ambiguous low-margin claim.', 'supports_text',
        { supports_text: 0.44, contradicts_text: 0.36, does_not_address: 0.10, insufficient_context: 0.10 }),
      binding('pair-006', 'p6', c6, 'Conflicting claim.', 'contradicts_text',
        { supports_text: 0.08, contradicts_text: 0.78, does_not_address: 0.07, insufficient_context: 0.07 }),
    ],
    proposalClaimDigests: Object.fromEntries(proposals.map(p => [p.proposalId, sha256Utf8(p.text)])),
    existingRoles: ['Lead'],
    gaps: [],
    questions: [],
    responses: [],
  });

  // 1. Default triage order surfaces contradicts (p06), ambiguous low-margin (p05), unscreened (p04),
  //    insufficient/does_not_address (p02, p03), then clear supports (p01) last — ZERO items hidden!
  const cardOrder = () => container.findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId))
    .map(el => el.dataset.proposalId);
  expect(cardOrder()).toEqual(['p06', 'p05', 'p04', 'p02', 'p03', 'p01']);

  // 2. ZERO proposal or citation checkboxes pre-checked
  expect(container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal').every(el => !el.checked)).toBe(true);
  expect(container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation').every(el => !el.checked)).toBe(true);

  // 3. Calibrated chips and distributions present; NEVER display a "verified" badge anywhere!
  const allBadges = container.findAll(el => el.className.includes('bp-discovery-badge'));
  expect(allBadges.some(el => el.textContent.toLowerCase().includes('verified'))).toBe(false);
  expect(allBadges.some(el => (el.dataset.badge ?? '').toLowerCase().includes('verified'))).toBe(false);
  expect(container.fullText().toLowerCase()).not.toContain('verified');

  const cardById = (id: string) => container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === id)[0];
  const badgesFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-badges')[0].children;
  const distFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-distribution')[0];

  expect(badgesFor('p06').map(b => b.textContent)).toEqual(['Text screen: contradicts']);
  expect(distFor('p06').hidden).toBe(false);
  expect(distFor('p06').textContent).toContain('contradicts 78%');
  expect(badgesFor('p05').map(b => b.textContent)).toEqual(['Text screen: supports']);
  expect(distFor('p05').textContent).toContain('low margin');
  expect(badgesFor('p02').map(b => b.textContent)).toEqual(['Text screen: does not address']);
  expect(badgesFor('p02')[0].dataset.styleGroup).toBe('unscreened');
  expect(badgesFor('p03').map(b => b.textContent)).toEqual(['Text screen: insufficient']);
  expect(badgesFor('p03')[0].dataset.styleGroup).toBe('unscreened');
  expect(badgesFor('p04').map(b => b.textContent)).toEqual(['Unscreened']);
  expect(badgesFor('p04')[0].dataset.styleGroup).toBe('unscreened');
  expect(distFor('p04').hidden).toBe(true);
  expect(badgesFor('p01').map(b => b.textContent)).toEqual(['Text screen: supports']);

  // Verify workbench.css explicitly styles does_not_address & insufficient identically to unscreened
  const css = readFileSync(path.resolve(__dirname, '../../../../src/blueprint/workbench/ui/workbench.css'), 'utf8');
  expect(css).toMatch(
    /\.bp-discovery-badge-unscreened,\s*\.bp-discovery-badge-screen-does-not-address,\s*\.bp-discovery-badge-screen-insufficient\s*\{[^}]*var\(--bp-neutral-bg\)/,
  );

  // 4. 1-click Source order toggle switches to source order [p01..p06] and back WITHOUT losing edits/selections
  const toggleBtn = container.findAll(el => el.tagName === 'BUTTON' && el.dataset.triageToggle === 'order')[0];
  expect(toggleBtn).toBeDefined();
  expect(toggleBtn.textContent).toBe('Source order');
  const p06Checkbox = cardById('p06').findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal')[0];
  p06Checkbox.checked = true;
  toggleBtn.click();
  expect(cardOrder()).toEqual(['p01', 'p02', 'p03', 'p04', 'p05', 'p06']);
  expect(toggleBtn.textContent).toBe('Calibrated triage order');
  expect(p06Checkbox.checked).toBe(true);
  expect(controller.readSelection().items.map(i => i.proposalId)).toEqual(['p06']);

  toggleBtn.click();
  expect(cardOrder()).toEqual(['p06', 'p05', 'p04', 'p02', 'p03', 'p01']);
  expect(p06Checkbox.checked).toBe(true);

  // 5. Immediate Unscreened invalidation strips calibrated chip & distribution AND live-resorts triage DOM on wording edit or citation switch
  const p06Textarea = cardById('p06').findAll(el => el.tagName === 'TEXTAREA')[0];
  p06Textarea.value = 'Reviewer edited conflicting claim.';
  p06Textarea.dispatchEvent({ type: 'input' });
  expect(badgesFor('p06').map(b => b.textContent)).toEqual(['Unscreened']);
  expect(distFor('p06').hidden).toBe(true);
  expect(distFor('p06').textContent).toBe('');
  expect(cardOrder()).toEqual(['p05', 'p04', 'p06', 'p02', 'p03', 'p01']);

  // Reverting wording restores calibrated chip, distribution, AND Tier 0 triage position
  p06Textarea.value = 'Conflicting claim.';
  p06Textarea.dispatchEvent({ type: 'input' });
  expect(badgesFor('p06').map(b => b.textContent)).toEqual(['Text screen: contradicts']);
  expect(distFor('p06').hidden).toBe(false);
  expect(cardOrder()).toEqual(['p06', 'p05', 'p04', 'p02', 'p03', 'p01']);

  const p06OtherBox = cardById('p06').findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation' && el.dataset.passageId === 'p1')[0];
  p06OtherBox.checked = true;
  p06OtherBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p06').map(b => b.textContent)).toEqual(['Unscreened']);
  expect(distFor('p06').hidden).toBe(true);
  expect(cardOrder()).toEqual(['p05', 'p04', 'p06', 'p02', 'p03', 'p01']);
});

test('PR 2C: citation switch to another screened passage invalidates, uncited/mixed contradictions surface, and ambiguous distribution aligns with driving triage reason', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'notes.txt', 0, 14, 'Support passage.');
  const c2 = makeCitation('s01', 'notes.txt', 15, 34, 'Conflict passage.');
  const c3 = makeCitation('s01', 'notes.txt', 35, 55, 'Insufficient passage.');
  const c4 = makeCitation('s01', 'notes.txt', 56, 75, 'Ambiguous passage.');
  const c5 = makeCitation('s01', 'notes.txt', 76, 96, 'Unscreened passage.');
  const mkBinding = (
    pairId: string,
    passageId: string,
    citation: ReturnType<typeof makeCitation>,
    claim: string,
    label: string,
    distribution: Record<string, number>,
  ) => ({
    runId: 'run-r2',
    candidateId: pairId,
    pairId,
    sourceId: 's01',
    passageId,
    anchor: citation.ref.anchor,
    claimSha256: sha256Utf8(claim),
    contextSha256: 'c'.repeat(64),
    requestedModel: 'kev-4b',
    versionLabel: 'kev-4b-2026-11-01',
    rubricVersion: 1,
    availability: 'available',
    reason: null,
    formulaCacheDependent: false,
    fullQuoteScreened: true,
    gaps: [],
    gapsOmitted: 0,
    label,
    distribution,
  });

  ai.renderDiscoveryReview(container, {
    stale: false,
    calibrationStatus: 'verified',
    calibratedTriageActive: true,
    triageMode: 'released',
    bundle: {
      coverage: { screenedPairs: 6, unscreenedPairs: 1 },
      proposals: [
        // p01: cited c1 supports, BUT uncited c2 contradicts exact claim -> must surface in Tier 0!
        { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Claim with uncited conflict.', sourceRefs: [c1.ref] },
        // p02: cited c2 contradicts + cited c5 unscreened -> must surface in Tier 0 with BOTH contradicts & Unscreened!
        { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Claim with mixed conflict.', sourceRefs: [c2.ref, c5.ref] },
        // p03: cited c3 insufficient (85%, margin 0.80) + cited c4 ambiguous (44%/36%, margin 0.08) -> Tier 1 displaying c4's low-margin distribution!
        { proposalId: 'p03', kind: 'response', questionProposalId: null, text: 'Claim with ambiguous second citation.', sourceRefs: [c3.ref, c4.ref] },
        // p04: cited c2 contradicts AND ALSO has a screened supports_text binding on c1 -> switching checked citation to c1 MUST invalidate to Unscreened!
        { proposalId: 'p04', kind: 'response', questionProposalId: null, text: 'Claim switchable to screened support.', sourceRefs: [c2.ref] },
      ],
      screens: [],
    },
    passages: [
      { proposalId: 'p01', citations: [c1] },
      { proposalId: 'p02', citations: [c2, c5] },
      { proposalId: 'p03', citations: [c3, c4] },
      { proposalId: 'p04', citations: [c2] },
    ],
    citationOptions: [c1, c2, c3, c4, c5],
    sourcePassages: [{
      sourceId: 's01',
      occurrenceId: 's01',
      name: 'notes.txt',
      passagesOmitted: 0,
      passages: [
        { passageId: 'p1', anchor: c1.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c1 },
        { passageId: 'p2', anchor: c2.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c2 },
        { passageId: 'p3', anchor: c3.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c3 },
        { passageId: 'p4', anchor: c4.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c4 },
        { passageId: 'p5', anchor: c5.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c5 },
      ],
    }],
    screenBindings: [
      mkBinding('pair-001', 'p1', c1, 'Claim with uncited conflict.', 'supports_text',
        { supports_text: 0.90, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 }),
      mkBinding('pair-002', 'p2', c2, 'Claim with uncited conflict.', 'contradicts_text',
        { supports_text: 0.04, contradicts_text: 0.84, does_not_address: 0.06, insufficient_context: 0.06 }),
      mkBinding('pair-003', 'p2', c2, 'Claim with mixed conflict.', 'contradicts_text',
        { supports_text: 0.05, contradicts_text: 0.80, does_not_address: 0.08, insufficient_context: 0.07 }),
      mkBinding('pair-004', 'p3', c3, 'Claim with ambiguous second citation.', 'insufficient_context',
        { supports_text: 0.05, contradicts_text: 0.05, does_not_address: 0.05, insufficient_context: 0.85 }),
      mkBinding('pair-005', 'p4', c4, 'Claim with ambiguous second citation.', 'supports_text',
        { supports_text: 0.44, contradicts_text: 0.36, does_not_address: 0.10, insufficient_context: 0.10 }),
      mkBinding('pair-006', 'p2', c2, 'Claim switchable to screened support.', 'contradicts_text',
        { supports_text: 0.05, contradicts_text: 0.88, does_not_address: 0.04, insufficient_context: 0.03 }),
      mkBinding('pair-007', 'p1', c1, 'Claim switchable to screened support.', 'supports_text',
        { supports_text: 0.92, contradicts_text: 0.02, does_not_address: 0.03, insufficient_context: 0.03 }),
    ],
    proposalClaimDigests: {
      p01: sha256Utf8('Claim with uncited conflict.'),
      p02: sha256Utf8('Claim with mixed conflict.'),
      p03: sha256Utf8('Claim with ambiguous second citation.'),
      p04: sha256Utf8('Claim switchable to screened support.'),
    },
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });

  const cardOrder = () => container.findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId))
    .map(el => el.dataset.proposalId);
  const cardById = (id: string) => container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === id)[0];
  const badgesFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-badges')[0].children.map(b => b.textContent);
  const distFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-distribution')[0];

  // Initial triage order: p04 (0.88 contradicts), p01 (0.84 uncited contradicts), p02 (0.80 mixed contradicts), p03 (Tier 1 ambiguous)
  expect(cardOrder()).toEqual(['p04', 'p01', 'p02', 'p03']);

  // Uncited contradiction on p01 surfaces with contradicts chip + inspectable uncited quote/location in Evidence View
  expect(badgesFor('p01')).toEqual(['Text screen: contradicts']);
  expect(distFor('p01').textContent).toContain('contradicts 84%');
  expect(distFor('p01').textContent).toContain('uncited passage');
  const p01UncitedBox = cardById('p01').findAll(el => el.dataset.uncitedContradiction === 'true')[0];
  expect(p01UncitedBox).toBeDefined();
  expect(p01UncitedBox.hidden).toBe(false);
  expect(p01UncitedBox.fullText()).toContain('Conflict passage.');
  expect(p01UncitedBox.fullText()).toContain('notes.txt');

  // Mixed cited contradiction + unscreened citation on p02 keeps contradicts chip AND Unscreened badge
  expect(badgesFor('p02')).toEqual(['Text screen: contradicts', 'Unscreened']);
  expect(distFor('p02').textContent).toContain('contradicts 80%');

  // Ambiguous p03 displays c4's low-margin distribution (44%/36% · low margin) WITH c4's citation location,
  // AND per-citation screen annotations on cited rows show BOTH c3 (insufficient) and c4 (supports · low margin · drives triage)!
  expect(badgesFor('p03')).toEqual(['Text screen: supports']);
  expect(distFor('p03').textContent).toContain('supports 44%');
  expect(distFor('p03').textContent).toContain('contradicts 36%');
  expect(distFor('p03').textContent).toContain('low margin');
  expect(distFor('p03').textContent).toContain('notes.txt');
  expect(distFor('p03').textContent).toContain('"start":56,"end":75');
  const p03RowAnnotations = cardById('p03').findAll(el => el.dataset.citationScreen === 'true');
  expect(p03RowAnnotations).toHaveLength(2);
  expect(p03RowAnnotations.every(el => el.hidden === false)).toBe(true);
  expect(p03RowAnnotations[0].fullText()).toContain('Text screen: insufficient');
  expect(p03RowAnnotations[0].fullText()).toContain('insufficient 85%');
  expect(p03RowAnnotations[1].fullText()).toContain('Text screen: supports');
  expect(p03RowAnnotations[1].fullText()).toContain('drives triage');
  expect(p03RowAnnotations[1].dataset.drivingCitation).toBe('true');

  // P1: Switching p04 to ANOTHER SCREENED citation (c1, supports_text 92%) MUST invalidate to Unscreened,
  // strip calibrated chip, distribution & per-citation screen annotations, AND live-resort p04 behind p03!
  const p04ScreenedSupportBox = cardById('p04').findAll(
    el => el.tagName === 'INPUT' && el.name === 'discoveryCitation' && el.dataset.passageId === 'p1',
  )[0];
  expect(p04ScreenedSupportBox).toBeDefined();
  p04ScreenedSupportBox.checked = true;
  p04ScreenedSupportBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p04')).toEqual(['Unscreened']);
  expect(distFor('p04').hidden).toBe(true);
  expect(distFor('p04').textContent).toBe('');
  expect(cardById('p04').findAll(el => el.dataset.citationScreen === 'true').every(el => el.hidden)).toBe(true);
  expect(cardOrder()).toEqual(['p01', 'p02', 'p03', 'p04']);

  // Editing p01 wording also hides the uncited contradiction box immediately!
  const p01Textarea = cardById('p01').findAll(el => el.tagName === 'TEXTAREA')[0];
  p01Textarea.value = 'Edited claim wording.';
  p01Textarea.dispatchEvent({ type: 'input' });
  expect(p01UncitedBox.hidden).toBe(true);

  // P2-3: Editing relationship/role/attribution controls (respondentRole, respondentRef, reported, questionId)
  // invalidates calibrated chips, distribution, and per-citation annotations immediately!
  const p03RoleInput = cardById('p03').findAll(el => el.tagName === 'INPUT' && el.name === 'respondentRole')[0];
  expect(p03RoleInput).toBeDefined();
  p03RoleInput.value = 'Finance Lead';
  p03RoleInput.dispatchEvent({ type: 'input' });
  expect(badgesFor('p03')).toEqual(['Unscreened']);
  expect(distFor('p03').hidden).toBe(true);
  expect(p03RowAnnotations.every(el => el.hidden)).toBe(true);
  p03RoleInput.value = '';
  p03RoleInput.dispatchEvent({ type: 'input' });
  expect(badgesFor('p03')).toEqual(['Text screen: supports']);
  expect(distFor('p03').hidden).toBe(false);

  const p03RefInput = cardById('p03').findAll(el => el.tagName === 'INPUT' && el.name === 'respondentRef')[0];
  expect(p03RefInput).toBeDefined();
  p03RefInput.value = 'ops-ref-1';
  p03RefInput.dispatchEvent({ type: 'input' });
  expect(badgesFor('p03')).toEqual(['Unscreened']);
  expect(distFor('p03').hidden).toBe(true);
  expect(p03RowAnnotations.every(el => el.hidden)).toBe(true);
  p03RefInput.value = '';
  p03RefInput.dispatchEvent({ type: 'input' });
  expect(badgesFor('p03')).toEqual(['Text screen: supports']);

  const p03ReportedBox = cardById('p03').findAll(el => el.tagName === 'INPUT' && el.name === 'reported')[0];
  expect(p03ReportedBox).toBeDefined();
  p03ReportedBox.checked = true;
  p03ReportedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p03')).toEqual(['Unscreened']);
  expect(distFor('p03').hidden).toBe(true);
  expect(p03RowAnnotations.every(el => el.hidden)).toBe(true);
  p03ReportedBox.checked = false;
  p03ReportedBox.dispatchEvent({ type: 'change' });
  expect(badgesFor('p03')).toEqual(['Text screen: supports']);
});

test('PR 2C: valid calibrated results remain visible on open_contradiction and mixed-citation cards alongside Unscreened, drives-triage only marks actual rank drivers, uninspectable uncited conflicts do not rank Tier 0, and relationship edits invalidate them', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  const c1 = makeCitation('s01', 'notes.txt', 0, 18, 'Ambiguous evidence.');
  const c2 = makeCitation('s01', 'notes.txt', 19, 38, 'Unscreened evidence.');
  const c3 = makeCitation('s01', 'notes.txt', 39, 60, 'Open contradiction note.');
  const c4 = makeCitation('s01', 'notes.txt', 61, 80, 'Clear support evidence.');
  const missingUncitedAnchor = { kind: 'text', start: 500, end: 520 };
  const proposals = [
    { proposalId: 'p01', kind: 'question', text: 'Which feed is authoritative?', sourceRefs: [] },
    // Mixed-citation card: c1 has a valid low-margin 44%/36% screen, c2 is unscreened -> MUST show BOTH low-margin chip/dist AND Unscreened!
    { proposalId: 'p02', kind: 'response', questionProposalId: 'p01', text: 'Mixed low-margin claim.', sourceRefs: [c1.ref, c2.ref] },
    // Clear support response with an UNINSPECTABLE uncited contradicting binding (not present in sourcePassages) -> must NOT elevate to Tier 0!
    { proposalId: 'p03', kind: 'response', questionProposalId: 'p01', text: 'Supported claim with missing uncited conflict.', sourceRefs: [c4.ref] },
    // Schema-valid open_contradiction (p01..p24 IDs, non-null questionProposalId, distinct responseProposalIds) with non-contradicting screen -> Tier 0 driven by proposal kind (NO "drives triage" on c3)!
    { proposalId: 'p04', kind: 'open_contradiction', questionProposalId: 'p01', responseProposalIds: ['p02', 'p03'], text: 'Open contradiction with screen.', sourceRefs: [c3.ref] },
  ];
  expect(ProposalBatchSchema.safeParse(proposals).success).toBe(true);

  ai.renderDiscoveryReview(container, {
    stale: false,
    calibrationStatus: 'verified',
    calibratedTriageActive: true,
    triageMode: 'released',
    bundle: {
      coverage: { screenedPairs: 4, unscreenedPairs: 1 },
      proposals,
      screens: [],
    },
    passages: [
      { proposalId: 'p01', citations: [] },
      { proposalId: 'p02', citations: [c1, c2] },
      { proposalId: 'p03', citations: [c4] },
      { proposalId: 'p04', citations: [c3] },
    ],
    citationOptions: [c1, c2, c3, c4],
    sourcePassages: [{
      sourceId: 's01',
      occurrenceId: 's01',
      name: 'notes.txt',
      passagesOmitted: 0,
      passages: [
        { passageId: 'p1', anchor: c1.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c1 },
        { passageId: 'p2', anchor: c2.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c2 },
        { passageId: 'p3', anchor: c3.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c3 },
        { passageId: 'p4', anchor: c4.ref.anchor, eligibleForScreening: true, formulaCacheDependent: false, gaps: [], citation: c4 },
      ],
    }],
    screenBindings: [
      {
        runId: 'run-r3', candidateId: 'c01', pairId: 'pair-001', sourceId: 's01', passageId: 'p1',
        anchor: c1.ref.anchor, claimSha256: sha256Utf8('Mixed low-margin claim.'), contextSha256: 'd'.repeat(64),
        requestedModel: 'kev-4b', versionLabel: 'kev-4b-2026-11-01', rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
        label: 'supports_text',
        distribution: { supports_text: 0.44, contradicts_text: 0.36, does_not_address: 0.10, insufficient_context: 0.10 },
      },
      {
        runId: 'run-r3', candidateId: 'c02', pairId: 'pair-002', sourceId: 's01', passageId: 'p3',
        anchor: c3.ref.anchor, claimSha256: sha256Utf8('Open contradiction with screen.'), contextSha256: 'e'.repeat(64),
        requestedModel: 'kev-4b', versionLabel: 'kev-4b-2026-11-01', rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
        label: 'does_not_address',
        distribution: { supports_text: 0.05, contradicts_text: 0.05, does_not_address: 0.85, insufficient_context: 0.05 },
      },
      {
        runId: 'run-r3', candidateId: 'c03', pairId: 'pair-003', sourceId: 's01', passageId: 'p4',
        anchor: c4.ref.anchor, claimSha256: sha256Utf8('Supported claim with missing uncited conflict.'), contextSha256: 'f'.repeat(64),
        requestedModel: 'kev-4b', versionLabel: 'kev-4b-2026-11-01', rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
        label: 'supports_text',
        distribution: { supports_text: 0.91, contradicts_text: 0.03, does_not_address: 0.03, insufficient_context: 0.03 },
      },
      // Uncited contradiction on an anchor NOT present in sourcePassages -> must NOT drive p03 to Tier 0 without an inspectable quote!
      {
        runId: 'run-r3', candidateId: 'c03', pairId: 'pair-004', sourceId: 's01', passageId: 'p99',
        anchor: missingUncitedAnchor, claimSha256: sha256Utf8('Supported claim with missing uncited conflict.'), contextSha256: 'f'.repeat(64),
        requestedModel: 'kev-4b', versionLabel: 'kev-4b-2026-11-01', rubricVersion: 1, availability: 'available',
        reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
        label: 'contradicts_text',
        distribution: { supports_text: 0.04, contradicts_text: 0.88, does_not_address: 0.04, insufficient_context: 0.04 },
      },
    ],
    proposalClaimDigests: {
      p01: sha256Utf8('Which feed is authoritative?'),
      p02: sha256Utf8('Mixed low-margin claim.'),
      p03: sha256Utf8('Supported claim with missing uncited conflict.'),
      p04: sha256Utf8('Open contradiction with screen.'),
    },
    existingRoles: [],
    gaps: [],
    questions: [{ id: 'q_00000001', text: 'Existing question?' }],
    responses: [{ id: 'rsp_00000001', questionId: 'q_00000001', text: 'Existing response.' }],
  });

  const cardOrder = () => container.findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId))
    .map(el => el.dataset.proposalId);
  const cardById = (id: string) => container.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === id)[0];
  const badgesFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-badges')[0].children.map(b => b.textContent);
  const distFor = (id: string) => cardById(id).findAll(el => el.className === 'bp-discovery-distribution')[0];

  // Order: p04 (open_contradiction Tier 0), p02 (Tier 1 ambiguous), p01 (Tier 2 unscreened), p03 (Tier 3 supports — uninspectable uncited conflict did NOT elevate p03!)
  expect(cardOrder()).toEqual(['p04', 'p02', 'p01', 'p03']);
  expect(badgesFor('p04')).toEqual(['Text screen: does not address']);
  expect(distFor('p04').hidden).toBe(false);
  expect(distFor('p04').textContent).toContain('does not address 85%');
  // P2-4: p04's cited annotation MUST NOT be tagged "drives triage" because open_contradiction kind (not does_not_address) drove Tier 0!
  const p04Annotation = cardById('p04').findAll(el => el.dataset.citationScreen === 'true')[0];
  expect(p04Annotation.hidden).toBe(false);
  expect(p04Annotation.fullText()).not.toContain('drives triage');
  expect(p04Annotation.dataset.drivingCitation).toBeUndefined();

  // P2-4: p02's low-margin cited annotation DOES drive Tier 1, so it IS tagged "drives triage"!
  expect(badgesFor('p02')).toEqual(['Text screen: supports', 'Unscreened']);
  expect(distFor('p02').hidden).toBe(false);
  expect(distFor('p02').textContent).toContain('supports 44%');
  expect(distFor('p02').textContent).toContain('contradicts 36%');
  expect(distFor('p02').textContent).toContain('low margin');
  const p02Annotation = cardById('p02').findAll(el => el.dataset.citationScreen === 'true')[0];
  expect(p02Annotation.fullText()).toContain('drives triage');
  expect(p02Annotation.dataset.drivingCitation).toBe('true');

  // Changing questionId on p04 invalidates calibrated results immediately!
  const p04QuestionSelect = cardById('p04').findAll(el => el.tagName === 'SELECT' && el.name === 'questionId')[0];
  p04QuestionSelect.value = 'q_00000001';
  p04QuestionSelect.dispatchEvent({ type: 'change' });
  expect(badgesFor('p04')).toEqual(['Unscreened']);
  expect(distFor('p04').hidden).toBe(true);
});

test('PR 2C: unverified or inactive reviews hide calibrated chips/probabilities/ranking and display exact inactive status note in source order', () => {
  const { doc, ai } = loadWorkbenchAi();
  const c1 = makeCitation('s01', 'notes.txt', 0, 14, 'Passage one.');
  const c2 = makeCitation('s01', 'notes.txt', 15, 30, 'Passage two.');

  for (const gateFlags of [
    { calibrationStatus: 'unverified', calibratedTriageActive: false, triageMode: 'inactive' },
    // Defense-in-depth: mismatched flags fail closed
    { calibrationStatus: 'unverified', calibratedTriageActive: true, triageMode: 'trial' },
    { calibrationStatus: 'verified', calibratedTriageActive: false, triageMode: 'inactive' },
    { calibrationStatus: 'verified', calibratedTriageActive: true, triageMode: 'inactive' },
  ]) {
    const container = doc.createElement('div');
    ai.renderDiscoveryReview(container, {
      stale: false,
      ...gateFlags,
      bundle: {
        coverage: { screenedPairs: 2, unscreenedPairs: 0 },
        proposals: [
          { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Supported first.', sourceRefs: [c1.ref] },
          { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Conflicting second.', sourceRefs: [c2.ref] },
        ],
        screens: [],
      },
      passages: [{ proposalId: 'p01', citations: [c1] }, { proposalId: 'p02', citations: [c2] }],
      citationOptions: [c1, c2],
      sourcePassages: [],
      screenBindings: [
        {
          runId: 'run-1', candidateId: 'c1', pairId: 'pair-001', sourceId: 's01', passageId: 'p1',
          anchor: c1.ref.anchor, claimSha256: sha256Utf8('Supported first.'), contextSha256: 'a'.repeat(64),
          requestedModel: 'screener', versionLabel: null, rubricVersion: 1, availability: 'available',
          reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
          label: 'supports_text',
          distribution: { supports_text: 0.9, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 },
        },
        {
          runId: 'run-1', candidateId: 'c2', pairId: 'pair-002', sourceId: 's01', passageId: 'p2',
          anchor: c2.ref.anchor, claimSha256: sha256Utf8('Conflicting second.'), contextSha256: 'b'.repeat(64),
          requestedModel: 'screener', versionLabel: null, rubricVersion: 1, availability: 'available',
          reason: null, formulaCacheDependent: false, fullQuoteScreened: true, gaps: [], gapsOmitted: 0,
          label: 'contradicts_text',
          distribution: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
        },
      ],
      proposalClaimDigests: {
        p01: sha256Utf8('Supported first.'),
        p02: sha256Utf8('Conflicting second.'),
      },
      existingRoles: [],
      gaps: [],
      questions: [],
      responses: [],
    });

    // Exact plain status note visible, zero toggle button, strict source order [p01, p02]
    expect(container.fullText()).toContain('Source order — calibrated triage inactive for this endpoint/model');
    expect(container.findAll(el => el.dataset.triageToggle === 'order')).toHaveLength(0);
    expect(container.findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId)).map(el => el.dataset.proposalId))
      .toEqual(['p01', 'p02']);
    expect(container.fullText()).not.toContain('Text screen:');
    expect(container.fullText()).not.toContain('85%');
    expect(container.fullText()).not.toContain('90%');
  }
});

test('PR 2C: an active verified review with zero proposals still shows the Source order toggle and the active triage status', () => {
  const { doc, ai } = loadWorkbenchAi();
  const container = doc.createElement('div');
  ai.renderDiscoveryReview(container, {
    stale: false,
    calibrationStatus: 'verified',
    calibratedTriageActive: true,
    triageMode: 'trial',
    bundle: { coverage: { screenedPairs: 0, unscreenedPairs: 0 }, proposals: [], screens: [] },
    passages: [],
    citationOptions: [],
    sourcePassages: [],
    screenBindings: [],
    proposalClaimDigests: {},
    existingRoles: [],
    gaps: [],
    questions: [],
    responses: [],
  });
  expect(container.findAll(el => el.dataset.triageStatus === 'active')).toHaveLength(1);
  const toggles = container.findAll(el => el.tagName === 'BUTTON' && el.dataset.triageToggle === 'order');
  expect(toggles).toHaveLength(1);
  expect(container.fullText()).not.toContain('Source order — calibrated triage inactive for this endpoint/model');
  const orderNote = container.findAll(el => el.dataset.triageOrderStatus === 'true')[0];
  expect(orderNote.textContent).toBe('Calibrated triage (trial) — conflicts, low-margin, unscreened, unavailable, and gap items first.');
  expect(toggles[0].textContent).toBe('Source order');
  expect(() => toggles[0].click()).not.toThrow();
  expect(orderNote.textContent).toBe('Source order — showing proposals in original hierarchical source order.');
  expect(toggles[0].textContent).toBe('Calibrated triage order');
  expect(() => toggles[0].click()).not.toThrow();
  expect(orderNote.textContent).toBe('Calibrated triage (trial) — conflicts, low-margin, unscreened, unavailable, and gap items first.');
  expect(toggles[0].textContent).toBe('Source order');
});

test('PR 2C: an excerpt-scoped contradiction from a partial-quote screen drives triage with an excerpt chip and the screened excerpt, never a citation-level label', () => {
  const { doc, ai } = loadWorkbenchAi();
  const c1 = makeCitation('s01', 'notes.docx', 0, 14, 'Passage one.');
  const c2 = makeCitation('s01', 'notes.docx', 15, 30, 'Long paragraph two.');
  const c3 = makeCitation('s01', 'notes.docx', 31, 46, 'Passage three.');
  const proposals = [
    { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'Supported claim.', sourceRefs: [c1.ref] },
    { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Claim with a non-conflicting tail.', sourceRefs: [c2.ref] },
    { proposalId: 'p03', kind: 'response', questionProposalId: null, text: 'Claim with a conflicting tail.', sourceRefs: [c3.ref] },
  ];
  const base = (pairId: string, passageId: string, citation: ReturnType<typeof makeCitation>, claim: string) => ({
    runId: 'run-excerpt', candidateId: 'c-' + pairId, pairId, sourceId: citation.ref.sourceId, passageId,
    anchor: citation.ref.anchor, claimSha256: sha256Utf8(claim), contextSha256: 'a'.repeat(64),
    requestedModel: 'kev-4b-2026-11-01', versionLabel: null, rubricVersion: 1, availability: 'available',
    reason: null, formulaCacheDependent: false, gaps: [], gapsOmitted: 0,
  });
  const render = (excerptScreen: Record<string, unknown> | undefined) => {
    const container = doc.createElement('div');
    ai.renderDiscoveryReview(container, {
      stale: false,
      calibrationStatus: 'verified',
      calibrationReason: null,
      calibratedTriageActive: true,
      triageMode: 'trial',
      bundle: { coverage: { screenedPairs: 3, unscreenedPairs: 0 }, proposals, screens: [] },
      passages: [{ proposalId: 'p01', citations: [c1] }, { proposalId: 'p02', citations: [c2] }, { proposalId: 'p03', citations: [c3] }],
      citationOptions: [c1, c2, c3],
      sourcePassages: [{
        sourceId: 's01', occurrenceId: 's01', name: 'notes.docx', passagesOmitted: 0,
        passages: [c1, c2, c3].map((citation, idx) => ({
          passageId: 'p' + (idx + 1), anchor: citation.ref.anchor, eligibleForScreening: true,
          formulaCacheDependent: false, gaps: [], citation,
        })),
      }],
      screenBindings: [
        {
          ...base('pair-001', 'p1', c1, 'Supported claim.'), fullQuoteScreened: true, label: 'supports_text',
          distribution: { supports_text: 0.9, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 },
        },
        { ...base('pair-003', 'p3', c3, 'Claim with a conflicting tail.'), fullQuoteScreened: false, ...(excerptScreen ? { excerptScreen } : {}) },
        {
          ...base('pair-002', 'p2', c2, 'Claim with a non-conflicting tail.'), fullQuoteScreened: false,
          // Only contradictions become excerpt signals: a supports excerpt is ignored.
          excerptScreen: {
            label: 'supports_text', excerpt: 'supporting tail', excerptTruncated: false,
            distribution: { supports_text: 0.9, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 },
          },
        },
      ],
      proposalClaimDigests: Object.fromEntries(proposals.map(p => [p.proposalId, sha256Utf8(p.text)])),
      existingRoles: [],
      gaps: [],
      questions: [],
      responses: [],
    });
    return container;
  };
  const order = (container: ReturnType<typeof render>) => container
    .findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId)).map(el => el.dataset.proposalId);

  const withExcerpt = render({
    label: 'contradicts_text', excerpt: 'tail-contradiction: the ERP does not record the order', excerptTruncated: false,
    distribution: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
  });
  // The excerpt conflict (p03, last unscreened card in source order) is promoted to Tier 0 ahead of p02, which
  // stays Unscreened ahead of the clean supported card.
  expect(order(withExcerpt)).toEqual(['p03', 'p02', 'p01']);
  const conflictCard = withExcerpt.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p03')[0];
  expect(conflictCard.fullText()).toContain('Text screen (excerpt): contradicts');
  expect(conflictCard.fullText()).not.toContain('Text screen: contradicts');
  expect(conflictCard.fullText()).toContain('screened excerpt');
  const excerptQuote = conflictCard.findAll(el => el.dataset.screenedExcerpt === 'true');
  expect(excerptQuote).toHaveLength(1);
  expect(excerptQuote[0].textContent).toBe('tail-contradiction: the ERP does not record the order');
  expect(conflictCard.fullText()).toContain('The screener judged this excerpt, not the whole passage. Citing the passage cites all of it.');
  // The excerpt sits in a cited passage, so no uncited heading is shown.
  expect(conflictCard.fullText()).not.toContain('uncited passage');
  const supportsTailCard = withExcerpt.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p02')[0];
  expect(supportsTailCard.fullText()).not.toContain('Text screen');
  expect(withExcerpt.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryProposal').every(el => !el.checked)).toBe(true);

  // A malformed excerpt signal (argmax is not contradicts) never drives triage.
  const malformed = render({
    label: 'contradicts_text', excerpt: 'tail', excerptTruncated: false,
    distribution: { supports_text: 0.85, contradicts_text: 0.05, does_not_address: 0.05, insufficient_context: 0.05 },
  });
  expect(malformed.fullText()).not.toContain('Text screen (excerpt)');
  expect(malformed.findAll(el => el.dataset.screenedExcerpt === 'true')).toHaveLength(0);
  expect(order(malformed)).toEqual(['p02', 'p03', 'p01']);
  // Without any excerpt signal the partial-quote cards are Unscreened and the supported card stays last.
  const without = render(undefined);
  expect(order(without)).toEqual(['p02', 'p03', 'p01']);
  expect(without.fullText()).not.toContain('Text screen (excerpt)');
});

test('PR 2C: a contradicting passage that source order left out drives triage from read-only triageConflictPassages and is never citable', async () => {
  const { doc, ai } = loadWorkbenchAi();
  const c1 = makeCitation('s01', 'rows.csv', 0, 14, 'Passage one.');
  const c2 = makeCitation('s01', 'rows.csv', 15, 30, 'Passage two.');
  const c9 = makeCitation('s01', 'rows.csv', 900, 940, 'LATE-CONTRADICTION: order is never recorded.');
  const proposals = [
    { proposalId: 'p01', kind: 'response', questionProposalId: null, text: 'First claim.', sourceRefs: [c1.ref] },
    { proposalId: 'p02', kind: 'response', questionProposalId: null, text: 'Second claim.', sourceRefs: [c2.ref] },
  ];
  const supports = { supports_text: 0.9, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 };
  const binding = (pairId: string, passageId: string, citation: ReturnType<typeof makeCitation>, claim: string, label: string, distribution: Record<string, number>) => ({
    runId: 'run-conflict', candidateId: 'c-' + pairId, pairId, sourceId: citation.ref.sourceId, passageId,
    anchor: citation.ref.anchor, claimSha256: sha256Utf8(claim), contextSha256: 'a'.repeat(64),
    requestedModel: 'kev-4b-2026-11-01', versionLabel: null, rubricVersion: 1, availability: 'available',
    reason: null, formulaCacheDependent: false, gaps: [], gapsOmitted: 0, fullQuoteScreened: true, label, distribution,
  });
  const render = (options: { triageConflictPassages?: unknown; active?: boolean; excerptOnly?: boolean; lateCitable?: boolean; onPreview?: (edits: { items: Record<string, unknown>[] }) => unknown }) => {
    const active = options.active ?? true;
    const container = doc.createElement('div');
    ai.renderDiscoveryReview(container, {
      stale: false,
      calibrationStatus: active ? 'verified' : 'unverified',
      calibrationReason: null,
      calibratedTriageActive: active,
      triageMode: active ? 'trial' : null,
      bundle: { coverage: { screenedPairs: 3, unscreenedPairs: 0 }, proposals, screens: [] },
      passages: [{ proposalId: 'p01', citations: [c1] }, { proposalId: 'p02', citations: [c2] }],
      citationOptions: options.lateCitable ? [c1, c2, c9] : [c1, c2],
      sourcePassages: [{
        sourceId: 's01', occurrenceId: 's01', name: 'rows.csv', passagesOmitted: 7,
        passages: (options.lateCitable ? [c1, c2, c9] : [c1, c2]).map((citation, idx) => ({
          passageId: citation === c9 ? 'r9' : 'r' + (idx + 2), anchor: citation.ref.anchor, eligibleForScreening: true,
          formulaCacheDependent: false, gaps: [], citation,
        })),
      }],
      screenBindings: [
        binding('pair-001', 'r2', c1, 'First claim.', 'supports_text', supports),
        binding('pair-002', 'r3', c2, 'Second claim.', 'supports_text', supports),
        options.excerptOnly
          ? (({ label: _label, distribution, ...rest }) => ({
            ...rest,
            fullQuoteScreened: false,
            excerptScreen: { label: 'contradicts_text', distribution, excerpt: 'late tail: order is never recorded', excerptTruncated: false },
          }))(binding('pair-003', 'r9', c9, 'Second claim.', 'contradicts_text', { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 }))
          : binding('pair-003', 'r9', c9, 'Second claim.', 'contradicts_text', { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 }),
      ],
      ...(options.triageConflictPassages === undefined ? {} : { triageConflictPassages: options.triageConflictPassages }),
      proposalClaimDigests: Object.fromEntries(proposals.map(p => [p.proposalId, sha256Utf8(p.text)])),
      existingRoles: ['Solutions Architect'],
      gaps: [],
      questions: [],
      responses: [],
    }, options.onPreview ? { onPreview: options.onPreview } : undefined);
    return container;
  };
  const order = (container: ReturnType<typeof render>) => container
    .findAll(el => el.tagName === 'FIELDSET' && Boolean(el.dataset.proposalId)).map(el => el.dataset.proposalId);
  const citationChoices = (container: ReturnType<typeof render>) => container
    .findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation')
    .map(el => [el.dataset.proposalId, el.dataset.sourceId, el.dataset.passageId ?? '', el.dataset.cited].join('|'));
  // Select every proposal and every citation choice, preview, and return the sourceRefs that would be committed.
  const previewEverything = async (triageConflictPassages: unknown) => {
    let captured: { items: Record<string, unknown>[] } | undefined;
    const container = render({ triageConflictPassages, onPreview: edits => { captured = edits; return { ok: true, handle: 'h1', items: [] }; } });
    for (const box of container.findAll(el => el.tagName === 'INPUT' && (el.name === 'discoveryProposal' || el.name === 'discoveryCitation'))) box.checked = true;
    container.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryReviewer')[0].value = 'Solutions Architect';
    container.findAll(el => el.tagName === 'BUTTON' && el.textContent === 'Preview discovery selection')[0].click();
    await new Promise(resolve => setImmediate(resolve));
    expect(captured).toBeDefined();
    return { container, refs: captured!.items.flatMap(item => (item.sourceRefs as { anchor: unknown }[])) };
  };

  const withEvidence = render({ triageConflictPassages: [{ sourceId: 's01', anchor: c9.ref.anchor, citation: c9 }] });
  expect(order(withEvidence)).toEqual(['p02', 'p01']);
  const conflictCard = withEvidence.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p02')[0];
  expect(conflictCard.fullText()).toContain('Contradicting uncited passage');
  expect(conflictCard.fullText()).toContain('LATE-CONTRADICTION');
  expect(conflictCard.findAll(el => el.dataset.readOnlyEvidence === 'true')).toHaveLength(1);
  // Read-only: the evidence adds no citation choice, and selecting everything never commits its anchor.
  expect(citationChoices(withEvidence).sort()).toEqual(citationChoices(render({})).sort());
  const everything = await previewEverything([{ sourceId: 's01', anchor: c9.ref.anchor, citation: c9 }]);
  const baseline = await previewEverything(undefined);
  expect(everything.refs.length).toBeGreaterThan(0);
  expect(everything.refs).toEqual(baseline.refs);
  expect(everything.refs.some(ref => JSON.stringify(ref.anchor) === JSON.stringify(c9.ref.anchor))).toBe(false);

  // Without the evidence entry the uncited contradiction is not inspectable, so it cannot drive triage.
  expect(order(render({}))).toEqual(['p01', 'p02']);
  // A malformed entry (citation source differs from the entry) is ignored.
  const mismatched = { ...c9, ref: { ...c9.ref, sourceId: 's02' } };
  const malformed = render({ triageConflictPassages: [{ sourceId: 's01', anchor: c9.ref.anchor, citation: mismatched }] });
  expect(order(malformed)).toEqual(['p01', 'p02']);
  expect(malformed.fullText()).not.toContain('LATE-CONTRADICTION');
  // With triage inactive the evidence is ignored entirely.
  const inactive = render({ active: false, triageConflictPassages: [{ sourceId: 's01', anchor: c9.ref.anchor, citation: c9 }] });
  expect(order(inactive)).toEqual(['p01', 'p02']);
  expect(inactive.fullText()).not.toContain('LATE-CONTRADICTION');

  // An excerpt conflict in a passage the review cannot cite: labelled as an excerpt, read-only, and with no
  // citation guidance, because no Cite control exists for that passage.
  const excerptEvidence = render({ excerptOnly: true, triageConflictPassages: [{ sourceId: 's01', anchor: c9.ref.anchor, citation: c9 }] });
  expect(order(excerptEvidence)).toEqual(['p02', 'p01']);
  const excerptCard = excerptEvidence.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p02')[0];
  expect(excerptCard.fullText()).toContain('Contradicting excerpt in an uncited passage');
  expect(excerptCard.fullText()).toContain('Text screen (excerpt): contradicts');
  expect(excerptCard.findAll(el => el.dataset.readOnlyEvidence === 'true')).toHaveLength(1);
  expect(excerptCard.fullText()).toContain('The screener judged this excerpt, not the whole passage.');
  expect(excerptCard.fullText()).not.toContain('Citing the passage cites all of it.');

  // The same uncited excerpt conflict in a passage the review CAN cite (it has a Cite control among the other
  // host-located passages): citation guidance is shown and there is no inspection-only note.
  const citableExcerpt = render({ excerptOnly: true, lateCitable: true });
  expect(order(citableExcerpt)).toEqual(['p02', 'p01']);
  const citableCard = citableExcerpt.findAll(el => el.tagName === 'FIELDSET' && el.dataset.proposalId === 'p02')[0];
  expect(citableCard.fullText()).toContain('Contradicting excerpt in an uncited passage');
  expect(citableCard.findAll(el => el.tagName === 'INPUT' && el.name === 'discoveryCitation' && el.dataset.passageId === 'r9')).toHaveLength(1);
  expect(citableCard.findAll(el => el.dataset.readOnlyEvidence === 'true')).toHaveLength(0);
  expect(citableCard.fullText()).toContain('The screener judged this excerpt, not the whole passage. Citing the passage cites all of it.');
});
