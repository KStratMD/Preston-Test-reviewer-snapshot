import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { agendaFile, AgendaError, parseAgendaFile, privateTextIn, renderAgenda } from '../../../../src/blueprint/workbench/agenda';
import { buildDecisionQueue } from '../../../../src/blueprint/engagement/decisionQueue';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { hex, syntheticEngagement, T0 } from '../engagement/fixtures';

const MARK = 'PRIVATE-MARKER-7731';
/** The marker sits in every kind of text that staff can see but a recipient must not. */
function marked(): EngagementDocument {
  const doc = syntheticEngagement();
  doc.discovery.interviewNotes = `${MARK} notes`;
  doc.discovery.questions[0].text += ` ${MARK}`;
  for (const row of doc.discovery.responses) { row.text += ` ${MARK}`; row.respondentRef = MARK; row.sourceRef = `${MARK}.docx`; }
  doc.discovery.followUps = [{ id: 'fu_' + hex(1), status: 'active', text: `Chase ${MARK}`, ownerRole: MARK, condition: MARK, state: 'open' }];
  doc.scope.unknowns[0].statement += ` ${MARK}`; doc.scope.unknowns[0].ownerRole = MARK;
  doc.scope.risks[0].statement += ` ${MARK}`;
  doc.delivery.changeRequests = [{ id: 'cr_' + hex(1), status: 'active', statement: MARK, state: 'open' }];
  doc.delivery.commercialInputs = { disposition: 'provided', price: MARK, internalNotes: MARK };
  doc.evidence[0].statement = MARK; doc.evidence[0].sourceRef = `${MARK}.pdf`;
  doc.decisions = [{ id: 'dec_' + hex(9), status: 'active', shareable: false, statement: MARK, rationale: MARK, responsibleRole: MARK, decidedAt: T0 }];
  return doc;
}
const items = (doc: EngagementDocument) => buildDecisionQueue(doc, deriveReadiness(doc, {}));

describe('agenda draft', () => {
  it('puts only reviewed wording in recipient text and keeps the rest internal', () => {
    const doc = marked(); const rows = items(doc);
    const selections = rows.map((row, index) => ({ key: row.key, recipient: index % 2 ? 'Finance lead' : 'Warehouse lead', wording: `Reviewed question ${index}?`, reviewed: true as const }));
    const draft = renderAgenda(rows, selections);
    expect(draft.internal).toContain(MARK);
    expect(draft.internal).toMatch(/^INTERNAL/);
    expect(draft.recipients.map(entry => entry.recipient)).toEqual(['Warehouse lead', 'Finance lead']);
    for (const { text: recipientText } of draft.recipients) {
      expect(recipientText).not.toContain(MARK);
      expect(recipientText).not.toMatch(/\b[a-z]+_[a-f0-9]{8,32}\b/);
      expect(recipientText).toContain('Reviewed question');
    }
  });

  it('refuses a selection that is stale, repeated or not reviewed', () => {
    const rows = items(syntheticEngagement()); const pick = { key: rows[0].key, recipient: 'Finance lead', wording: 'Which system owns it?', reviewed: true as const };
    expect(() => renderAgenda(rows, [{ ...pick, key: 'question:q_ffffffff' }])).toThrow(new AgendaError('stale_selection'));
    expect(() => renderAgenda(rows, [pick, pick])).toThrow(new AgendaError('invalid_selection'));
    expect(() => renderAgenda(rows, [{ ...pick, reviewed: false as unknown as true }])).toThrow(new AgendaError('invalid_selection'));
    expect(() => renderAgenda(rows, [{ ...pick, wording: ' ' }])).toThrow(new AgendaError('invalid_selection'));
    expect(renderAgenda(rows, [pick, { ...pick, recipient: 'Sponsor' }]).recipients).toHaveLength(2);
  });

  it('finds copied private text and record IDs in recipient wording', () => {
    const doc = syntheticEngagement();
    expect(privateTextIn(doc, 'Which system should own the customer record?')).toBeNull();
    expect(privateTextIn(doc, 'You said: the ERP owns  the customer record. Right?')).toBe('copied_text');
    expect(privateTextIn(doc, 'Please look at req_00000001')).toBe('record_id');
    doc.discovery.interviewNotes = 'Call went long.\nThe CFO is leaving in March and nobody knows.\nBye.';
    expect(privateTextIn(doc, 'Note: The CFO is leaving in March and nobody knows.')).toBe('copied_text');
    expect(privateTextIn(doc, 'See interview-1 for the source')).toBe('copied_text');
  });

  const SECRET = 'the owner plans to close two stores next spring';
  const hide: [string, (doc: EngagementDocument) => void][] = [
    ['interview notes', d => { d.discovery.interviewNotes = `${SECRET}.`; }],
    ['an answer', d => { d.discovery.responses[0].text = `${SECRET}.`; }],
    ['a follow-up', d => { d.discovery.followUps = [{ id: 'fu_' + hex(1), status: 'active', text: `${SECRET}.`, ownerRole: 'lead', condition: '', state: 'open' }]; }],
    ['a follow-up condition', d => { d.discovery.followUps = [{ id: 'fu_' + hex(1), status: 'active', text: 'x', ownerRole: 'lead', condition: `${SECRET}.`, state: 'open' }]; }],
    ['an unknown', d => { d.scope.unknowns[0].statement = `${SECRET}.`; }],
    ['a risk', d => { d.scope.risks[0].statement = `${SECRET}.`; }],
    ['an unshared requirement', d => { d.scope.requirements[0].statement = `${SECRET}.`; d.scope.requirements[0].shareable = false; }],
    ['a change request', d => { d.delivery.changeRequests = [{ id: 'cr_' + hex(1), status: 'active', statement: `${SECRET}.`, state: 'open' }]; }],
    ['evidence limitations', d => { d.evidence[0].limitations = `${SECRET}.`; }],
    ['operating notes', d => { d.technical.operatingNotes = `${SECRET}.`; }],
    ['implementation notes', d => { d.technical.implementationNotes = `${SECRET}.`; }],
    ['the estimate basis', d => { d.delivery.estimateBasis = `${SECRET}.`; }],
    ['the current process', d => { d.context.currentProcess = `${SECRET}.`; }],
    ['the rationale of a shared decision', d => { d.decisions = [{ id: 'dec_' + hex(9), status: 'active', shareable: true, externalAlias: 'x-0000000000e9', statement: 'Post at settlement', rationale: `${SECRET}.`, responsibleRole: 'lead', decidedAt: T0 }]; }],
    ['the choice in a private decision', d => { d.decisions = [{ id: 'dec_' + hex(9), status: 'active', shareable: false, statement: 'Stores', selectedValue: `${SECRET}.`, rationale: 'r', responsibleRole: 'lead', decidedAt: T0 }]; }],
    ['a superseded decision', d => { d.decisions = [{ id: 'dec_' + hex(9), status: 'active', shareable: true, externalAlias: 'x-0000000000e9', supersededById: 'dec_' + hex(9), statement: `${SECRET}.`, rationale: 'r', responsibleRole: 'lead', decidedAt: T0 }]; }],
  ];
  it.each(hide)('finds words from %s even when they are turned into a question', (_label, change) => {
    const doc = syntheticEngagement(); change(doc);
    expect(privateTextIn(doc, `Is it true that ${SECRET}?`)).toBe('copied_text');
  });

  it('finds a rate written another way and the name of a person who answered', () => {
    const doc = syntheticEngagement(); doc.delivery.commercialInputs = { disposition: 'provided', price: '$185/hour' }; doc.discovery.responses[0].respondentRef = 'Dana Reyes';
    expect(privateTextIn(doc, 'Our rate is 185 per hour. Is that fine?')).toBe('copied_text');
    expect(privateTextIn(doc, 'Is Dana Reyes right about this?')).toBe('copied_text');
    expect(privateTextIn(doc, 'Dana Reyes', 'recipient')).toBeNull();
    expect(privateTextIn(doc, 'Do you ship 18 orders a day?')).toBeNull();
  });

  it('finds a short private phrase that is copied as it stands', () => {
    const doc = syntheticEngagement(); doc.context.purpose = 'Use ERP'; doc.discovery.responses[0].text = 'Bank confirms first.';
    expect(privateTextIn(doc, 'We will use ERP. Is that right?')).toBe('copied_text');
    expect(privateTextIn(doc, 'You said "bank confirms first", correct?')).toBe('copied_text');
    expect(privateTextIn(doc, 'Can you reuse ERPs here?')).toBeNull(); // whole words only
    doc.scope.requirements[0].statement = 'Use ERP for stock'; doc.scope.requirements[0].shareable = true;
    expect(privateTextIn(doc, 'We will use ERP. Is that right?')).toBeNull(); // a shared record says it too
  });

  it('does not block one word, a source name, a label or the short topic being asked about', () => {
    const doc = syntheticEngagement();
    doc.context.purpose = 'ERP'; doc.discovery.responses[0].sourceRef = 'kick-off meeting'; doc.scope.unknowns[0].statement = 'Order cutoff';
    for (const text of ['Does the ERP post it?', 'Can we confirm this in the kick-off meeting?', 'What order cutoff applies?']) expect(privateTextIn(doc, text)).toBeNull();
  });

  it('leaves shared wording, the written questions and role names alone', () => {
    const doc = syntheticEngagement();
    doc.scope.requirements[0].statement = 'Post every paid order within one business day'; doc.scope.requirements[0].shareable = true;
    doc.discovery.questions[0].text = 'Which system should own the customer record in the end?';
    doc.discovery.responses[0].text = doc.discovery.questions[0].text; doc.discovery.responses[0].respondentRole = 'Warehouse operations lead';
    for (const text of ['Is this right: post every paid order within one business day?', doc.discovery.questions[0].text, 'Can the warehouse operations lead confirm this?']) expect(privateTextIn(doc, text)).toBeNull();
  });
});

describe('agenda dates file', () => {
  const doc = syntheticEngagement(); const rows = items(doc);
  const dates = [{ key: rows[0].key, due: '2026-12-20', lastContact: '2026-12-11' }];
  const file = agendaFile(doc, dates);

  it('restores dates for the same engagement and marks them stale after a covered change', () => {
    expect(parseAgendaFile(file, doc)).toEqual({ dates, stale: false });
    const changed = structuredClone(doc); changed.context.purpose = 'Something else';
    expect(parseAgendaFile(file, changed)).toEqual({ dates, stale: true });
    expect(file).not.toContain(doc.discovery.responses[0].text);
  });

  it.each([
    ['another engagement', () => file.replace(doc.engagementId, 'eng_' + hex(99)), 'engagement_mismatch'],
    ['an impossible date', () => file.replace('2026-12-20', '2026-02-30'), 'invalid_agenda'],
    ['an unknown field', () => file.replace('"version"', '"extra":1,"version"'), 'invalid_agenda'],
    ['a repeated key', () => agendaFile(doc, dates).replace(/"dates": \[/, `"dates": [${JSON.stringify(dates[0])},`), 'invalid_agenda'],
    ['an oversized file', () => ' '.repeat(600_000), 'agenda_too_large'],
  ])('refuses %s', (_label, make, code) => {
    expect(() => parseAgendaFile(make(), doc)).toThrow(new AgendaError(code as 'invalid_agenda'));
  });
});

describe('agenda routes', () => {
  async function open() {
    const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
    let id = 0;
    const api = createWorkbenchApi({ store: new SessionStore(() => 1_000_000), runner, authoring: { newId: (prefix: string) => `${prefix}_${(++id).toString(16).padStart(8, '0')}`, now: () => T0 }, now: () => T0 });
    const opened = (await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { create: { title: 'Orders', customerRef: 'ACME', profile: 'business_only', responsibleStaffRole: 'lead' } } })).body as { session: { sessionId: string } };
    const sessionId = opened.session.sessionId;
    const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as { session: { revision: number }; snapshot: unknown; mutationEpoch: number; document: EngagementDocument };
    const post = async (action: string, fields: Record<string, unknown>) => { const now = await view(); return api.handle({ method: 'POST', path: `/api/workbench/session/${action}`, sessionId, mutationEpoch: now.mutationEpoch, body: { expectedRevision: now.session.revision, expectedSnapshot: now.snapshot, ...fields } }); };
    const edit = async (fields: Record<string, unknown>) => expect((await post('edit', fields)).status).toBe(200);
    await edit({ edit: { op: 'add_record', type: 'question', record: { questionId: 'goals', text: 'When does an order post?', applicability: 'applicable' } } });
    await edit({ edit: { op: 'add_record', type: 'outcome', record: { statement: 'Daily close is complete by noon', shareable: false } } });
    const doc = (await view()).document;
    await edit({ edit: { op: 'add_record', type: 'response', record: { questionId: doc.discovery.questions[0].id, respondentRole: 'finance_lead', respondentRef: 'R1', recordedByRole: 'lead', recordedAt: T0, text: 'Orders post when the bank confirms them', evidenceLabel: 'reported' } } });
    await edit({ edit: { op: 'add_record', type: 'response', record: { questionId: doc.discovery.questions[0].id, respondentRole: 'ops_lead', respondentRef: 'R2', recordedByRole: 'lead', recordedAt: T0, text: 'At shipment', evidenceLabel: 'reported' } } });
    return { view, post, key: `question:${doc.discovery.questions[0].id}`, outcome: doc.scope.outcomes[0].id, doc };
  }

  it('summarizes a reopened engagement from its records, for the current revision only', async () => {
    const { view, post, key } = await open(); const before = JSON.stringify((await view()).document);
    const answered = await post('resume', {});
    expect(answered).toMatchObject({ status: 200, body: { ok: true, summary: { title: 'Orders', customerRef: 'ACME', currentTechnicalProof: false, latestBaseline: null } } });
    expect(JSON.stringify(answered.body)).toContain(key);
    expect(await post('resume', { expectedRevision: 1 })).toMatchObject({ status: 409, body: { error: 'session_changed' } });
    expect(await post('resume', { extra: true })).toMatchObject({ status: 422 });
    expect(JSON.stringify((await view()).document)).toBe(before);
  });

  it('returns the queue and an unsent draft without changing the engagement', async () => {
    const { view, post, key } = await open(); const before = JSON.stringify((await view()).document);
    const listed = await post('agenda/queue', {});
    expect(listed).toMatchObject({ status: 200, body: { ok: true, dates: [], stale: false } });
    expect((listed.body as { items: { key: string }[] }).items.map(item => item.key)).toContain(key);
    const drafted = await post('agenda/draft', { dates: [{ key, due: '2026-12-20' }], selections: [{ key, recipient: 'Finance lead', reviewed: true, wording: 'When should an order post?' }] });
    expect(drafted).toMatchObject({ status: 200, body: { ok: true, draft: { recipients: [{ recipient: 'Finance lead' }] } } });
    expect((drafted.body as { draft: { internal: string } }).draft.internal).toContain('2026-12-20');
    expect((await post('agenda/queue', { agendaJson: (drafted.body as { agendaJson: string }).agendaJson })).body).toMatchObject({ dates: [{ key, due: '2026-12-20' }], stale: false });
    expect(JSON.stringify((await view()).document)).toBe(before);
  });

  it('uses the text of a shared record only while it is shared', async () => {
    const { post, key, outcome } = await open();
    const body = { dates: [], selections: [{ key, recipient: 'Finance lead', reviewed: true, sharedRef: { type: 'outcome', id: outcome } }] };
    expect(await post('agenda/draft', body)).toMatchObject({ status: 422, body: { error: 'not_shared' } });
    await post('edit', { edit: { op: 'mark_shareable', type: 'outcome', id: outcome, shareable: true } });
    const result = await post('agenda/draft', body);
    expect((result.body as { draft: { recipients: { text: string }[] } }).draft.recipients[0].text).toContain('Daily close is complete by noon');
  });

  it('never offers a decision that another one replaced', async () => {
    const { view, post, key } = await open();
    const edit = async (fields: Record<string, unknown>) => expect((await post('edit', { edit: fields })).status).toBe(200);
    await edit({ op: 'add_record', type: 'decision', record: { statement: 'Post at payment', rationale: 'r', responsibleRole: 'lead', decidedAt: T0, shareable: false } });
    const id = (await view()).document.decisions[0].id;
    await edit({ op: 'mark_shareable', type: 'decision', id, shareable: true });
    await edit({ op: 'supersede_decision', decisionId: id, decision: { statement: 'Post at settlement', rationale: 'r', responsibleRole: 'lead' } });
    expect(await post('agenda/draft', { dates: [], selections: [{ key, recipient: 'Finance lead', reviewed: true, sharedRef: { type: 'decision', id } }] })).toMatchObject({ status: 422, body: { error: 'not_shared' } });
  });

  it.each([
    ['copied private text', { selections: [{ recipient: 'A', reviewed: true, wording: 'We heard that orders post when the bank confirms them.' }] }, 422, 'private_text'],
    ['a stale key', { selections: [{ key: 'question:q_ffffffff', recipient: 'A', reviewed: true, wording: 'Hi?' }] }, 409, 'stale_selection'],
    ['an unreviewed line', { selections: [{ recipient: 'A', reviewed: false, wording: 'Hi?' }] }, 422, 'invalid_request'],
    ['a stale view', { expectedRevision: 99, selections: [] }, 409, 'session_changed'],
  ])('refuses %s', async (_label, fields, status, error) => {
    const { post, key } = await open();
    const selections = (fields.selections as Record<string, unknown>[]).map(row => ({ key, ...row }));
    expect(await post('agenda/draft', { dates: [], ...fields, selections })).toMatchObject({ status, body: { ok: false, error } });
  });
});

describe('agenda UI session-only date handling', () => {
  type Handler = (event?: Record<string, unknown>) => void;

  class MockElement {
    id = '';
    readonly tagName: string;
    className = '';
    type = '';
    value = '';
    checked = false;
    hidden = false;
    open = false;
    disabled = false;
    maxLength = 0;
    selectedIndex = 0;
    files: unknown[] = [];
    focused = false;
    readonly dataset: Record<string, string> = {};
    readonly attrs = new Map<string, string>();
    readonly children: MockElement[] = [];
    readonly listeners = new Map<string, Handler[]>();
    parentElement: MockElement | null = null;
    private _text = '';

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get textContent(): string {
      if (this.children.length) return this._text + this.children.map(c => c.textContent).join('');
      return this._text;
    }

    set textContent(next: string) {
      this._text = next;
      this.children.length = 0;
    }

    setAttribute(name: string, value: string): void {
      this.attrs.set(name, value);
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    removeAttribute(name: string): void {
      this.attrs.delete(name);
    }

    append(...nodes: MockElement[]): void {
      for (const node of nodes) {
        if (node.parentElement) {
          const idx = node.parentElement.children.indexOf(node);
          if (idx >= 0) node.parentElement.children.splice(idx, 1);
        }
        node.parentElement = this;
        this.children.push(node);
      }
    }

    replaceChildren(...nodes: MockElement[]): void {
      for (const child of this.children) child.parentElement = null;
      this.children.length = 0;
      this._text = '';
      this.append(...nodes);
    }

    addEventListener(type: string, fn: Handler): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }

    fire(type: string, event: Record<string, unknown> = {}): void {
      for (const fn of this.listeners.get(type) ?? []) fn({ target: this, ...event });
    }

    focus(): void {
      this.focused = true;
    }

    closest(selector: string): MockElement | null {
      let cur: MockElement | null = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    matches(selector: string): boolean {
      if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
      const attrMatch = selector.match(/^([a-z]+)\[type=["']?([^"'\]]+)["']?\]$/i);
      if (attrMatch) return this.tagName === attrMatch[1].toUpperCase() && this.type === attrMatch[2];
      return this.tagName === selector.toUpperCase();
    }

    querySelector(selector: string): MockElement | null {
      for (const child of this.children) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }

    querySelectorAll(selector: string): MockElement[] {
      const out: MockElement[] = [];
      for (const child of this.children) {
        if (child.matches(selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
      return out;
    }
  }

  function mountAgendaUi(
    queueItems: Record<string, unknown>[],
    draftResult?: Record<string, unknown>,
    opts?: {
      doc?: EngagementDocument;
      decisionQueue?: (agendaJson?: string) => Promise<Record<string, unknown>>;
      draftAgenda?: (fields: { dates: { key: string; due?: string; lastContact?: string }[]; selections: unknown[] }) => Promise<Record<string, unknown>>;
    },
  ) {
    const byId = new Map<string, MockElement>();
    const makeId = (id: string, tag = 'div') => {
      const el = new MockElement(tag);
      el.id = id;
      byId.set(id, el);
      return el;
    };
    const ids: [string, string][] = [
      ['agenda-message', 'p'],
      ['agenda-ineligible-dates', 'div'],
      ['agenda-ineligible-dates-text', 'p'],
      ['agenda-remove-ineligible-dates', 'button'],
      ['agenda-list', 'ul'],
      ['agenda-drafts', 'div'],
      ['agenda-refresh', 'button'],
      ['agenda-draft', 'button'],
      ['agenda-dates', 'button'],
      ['agenda-file', 'input'],
      ['agenda-meeting', 'button'],
      ['meeting-preview', 'div'],
      ['agenda-return', 'button'],
      ['meeting-items', 'div'],
      ['meeting-count', 'p'],
      ['meeting-title', 'h3'],
      ['copy-meeting-summary', 'button'],
      ['agenda-panel', 'details'],
      ['include-dates', 'input'],
      ['include-dates-label', 'label'],
      ['private-dates-option', 'div'],
      ['private-dates-scope', 'p'],
      ['private-dates-detail', 'p'],
      ['refresh-save-dates', 'button'],
      ['save-dates-separately', 'button'],
    ];
    for (const [id, tag] of ids) makeId(id, tag);
    const ineligibleNotice = byId.get('agenda-ineligible-dates');
    if (ineligibleNotice) ineligibleNotice.hidden = true;
    const includeDates = byId.get('include-dates');
    if (includeDates) includeDates.checked = true;
    const preview = byId.get('meeting-preview');
    if (preview) preview.hidden = true;

    const doc = opts?.doc ?? syntheticEngagement();
    const downloads: { name: string; text: string }[] = [];
    const blobStore = new Map<string, string>();
    let blobSeq = 0;
    const clipboardWrites: string[] = [];
    const document = {
      getElementById: (id: string) => byId.get(id) ?? null,
      createElement: (tag: string) => {
        const el = new MockElement(tag);
        if (tag === 'a') {
          (el as MockElement & { href?: string; download?: string; click?: () => void }).click = () => {
            const href = (el as MockElement & { href?: string }).href ?? '';
            const name = (el as MockElement & { download?: string }).download ?? '';
            downloads.push({ name, text: blobStore.get(href) ?? '' });
          };
        }
        return el;
      },
    };
    const confirmCalls: string[] = [];
    let confirmAnswer = true;
    const windowObj = {
      setTimeout: () => 0,
      confirm: (text: string) => { confirmCalls.push(text); return confirmAnswer; },
      WorkbenchView: {
        displayIdentifier: (value: string) => value,
        describeRecordRef: (_d: unknown, ref: { type: string; id: string }) => `${ref.type} ${ref.id}`,
      },
    };
    class FakeOption extends MockElement {
      constructor(label: string, value: string) {
        super('option');
        this.textContent = label;
        this.value = value;
      }
    }
    class FakeBlob {
      readonly text: string;
      constructor(public parts: unknown[], public opts?: unknown) {
        this.text = parts.map(p => String(p)).join('');
      }
    }
    const sandbox: Record<string, unknown> = {
      self: windowObj,
      window: windowObj,
      document,
      Option: FakeOption,
      URL: {
        createObjectURL: (blob: FakeBlob) => {
          const url = `blob:fake-${++blobSeq}`;
          blobStore.set(url, blob.text);
          return url;
        },
        revokeObjectURL: () => undefined,
      },
      Blob: FakeBlob,
      navigator: {
        clipboard: {
          writeText: async (text: string) => { clipboardWrites.push(text); },
        },
      },
    };
    const src = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/agenda.js'), 'utf8');
    vm.runInNewContext(src, sandbox);
    const api = (windowObj as unknown as {
      WorkbenchAgenda: {
        mount(opts: unknown): {
          sync(state: unknown): void;
          restoreDates(rows: { key: string; due?: string; lastContact?: string }[]): void;
          dateSelection(): { selected: { key: string; due?: string; lastContact?: string }[]; included: number; omitted: number; total: number };
          rememberDates(id: string, selected?: { key: string; due?: string; lastContact?: string }[]): void;
          confirmDates(id: string): unknown;
        };
        explain(code?: string): string;
        formatMeetingPlainText(opts: unknown): string;
      };
    }).WorkbenchAgenda;

    const state: {
      session: { sessionId: string; revision: number };
      snapshot: { digest: string; generation: number };
      technicalEvidenceDigest: string;
      contractValidation: { coveredContractDigest: string; ok: boolean; issues: string[]; reasons: string[] } | null;
      busy: boolean;
      pending: Record<string, unknown>;
      document: EngagementDocument;
    } = {
      session: { sessionId: 'sess_1', revision: 1 },
      snapshot: { digest: 'a'.repeat(64), generation: 1 },
      technicalEvidenceDigest: 'e'.repeat(64),
      contractValidation: null,
      busy: false,
      pending: {},
      document: doc,
    };
    const life = {
      state: () => state,
      decisionQueue: jest.fn(opts?.decisionQueue ?? (async (agendaJson?: string) => {
        const parsed = agendaJson ? JSON.parse(agendaJson) as { dates?: { key: string; due?: string; lastContact?: string }[] } : null;
        return { ok: true, items: queueItems, dates: parsed?.dates ?? [], stale: false };
      })),
      draftAgenda: jest.fn(opts?.draftAgenda ?? (async (fields: { dates: { key: string; due?: string; lastContact?: string }[] }) => draftResult ?? {
        ok: true,
        draft: { internal: 'INTERNAL', recipients: [] },
        agendaJson: agendaFile(doc, fields.dates),
      })),
    };
    const onDatesCalls: boolean[] = [];
    let datesReminderVisible = false;
    const mounted = api.mount({
      life,
      openRecord: jest.fn(),
      onDates: (changed: boolean) => {
        onDatesCalls.push(changed);
        datesReminderVisible = changed;
      },
    });
    mounted.sync(state);
    return {
      api,
      mounted,
      byId,
      life,
      state,
      doc,
      downloads,
      clipboardWrites,
      onDatesCalls,
      hasDatesReminder: () => datesReminderVisible,
      confirmCalls,
      setConfirmAnswer: (answer: boolean) => { confirmAnswer = answer; },
    };
  }

  const flush = () => new Promise(resolve => setImmediate(resolve));

  it('omits date inputs for session-only findings, shows why they cannot be saved, and excludes them from private save selection', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const sessionOnlyItem = {
      key: 'finding:synthetic_tests_failed:map_00000001',
      kind: 'finding',
      code: 'synthetic_tests_failed',
      subject: 'Mapping map_00000001: golden cases failed',
      refs: [{ type: 'mapping', id: 'map_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Mapping map_00000001: golden cases failed'],
      stage: 'technical_handoff',
      owner: null,
      nextAction: 'Fix the mapping or the expected result',
      checks: [],
      sessionOnly: true,
    };
    const { api, mounted, byId } = mountAgendaUi([persistentItem, sessionOnlyItem], {
      ok: false,
      error: 'ineligible_date',
      message: 'Tracking dates can only be saved for open decisions that remain when the file is reopened.',
    });

    byId.get('agenda-refresh')?.fire('click');
    await flush();

    const rows = byId.get('agenda-list')?.children ?? [];
    expect(rows).toHaveLength(2);
    const persistentRow = rows.find(r => r.dataset.agendaKey === persistentItem.key);
    const sessionOnlyRow = rows.find(r => r.dataset.agendaKey === sessionOnlyItem.key);
    expect(persistentRow?.querySelectorAll('input[type="date"]')).toHaveLength(2);
    expect(sessionOnlyRow?.querySelectorAll('input[type="date"]')).toHaveLength(0);
    expect(sessionOnlyRow?.textContent).toMatch(/cannot be saved in a private working file/i);

    // Meeting agenda review button on the session-only item must not throw without a date input.
    byId.get('agenda-meeting')?.fire('click');
    const reviewButtons = byId.get('meeting-items')?.querySelectorAll('button') ?? [];
    expect(reviewButtons.length).toBe(2);
    expect(() => {
      for (const btn of reviewButtons) btn.fire('click');
    }).not.toThrow();

    // If an existing session already holds a date on a session-only key alongside a valid date,
    // dateSelection excludes the session-only date so private save only sends valid dates.
    mounted.restoreDates([
      { key: persistentItem.key, due: '2041-08-20' },
      { key: sessionOnlyItem.key, due: '2041-07-16' },
    ]);
    const selection = mounted.dateSelection();
    expect(selection.selected).toEqual([{ key: persistentItem.key, due: '2041-08-20' }]);
    expect(selection.included).toBe(1);
    expect(selection.omitted).toBe(1);
    expect(byId.get('private-dates-detail')?.textContent).toMatch(/session-only|private working file/i);

    // explain() and API refusal messages surface a clear explanation rather than the generic fallback.
    expect(api.explain('ineligible_date')).not.toBe(api.explain('something_unknown'));
    expect(api.explain('ineligible_date')).toMatch(/reopen/i);
    byId.get('agenda-dates')?.fire('click');
    await flush();
    expect(byId.get('agenda-message')?.textContent).toContain('Tracking dates can only be saved for open decisions that remain when the file is reopened.');
  });

  it('lists loaded ineligible dates in a notice, keeps Prepare drafts and Download dates working with only eligible dates, and clears on remove (P2-3)', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const sessionOnlyItem = {
      key: 'finding:synthetic_tests_failed:map_00000001',
      kind: 'finding',
      code: 'synthetic_tests_failed',
      subject: 'Mapping map_00000001: golden cases failed',
      refs: [{ type: 'mapping', id: 'map_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Mapping map_00000001: golden cases failed'],
      stage: 'technical_handoff',
      owner: 'finance_lead',
      nextAction: 'Fix the mapping or the expected result',
      checks: [],
      sessionOnly: true,
    };
    const { byId, life, downloads } = mountAgendaUi([persistentItem, sessionOnlyItem]);
    const eligibleDate = { key: persistentItem.key, due: '2041-08-20' };
    const ineligibleDate = { key: sessionOnlyItem.key, due: '2041-07-16' };

    const agendaFileInput = byId.get('agenda-file');
    if (agendaFileInput) {
      agendaFileInput.files = [{
        size: 120,
        text: async () => JSON.stringify({ dates: [eligibleDate, ineligibleDate] }),
      }];
      agendaFileInput.fire('change');
    }
    await flush();

    // Notice lists the ineligible date.
    const notice = byId.get('agenda-ineligible-dates');
    const noticeText = byId.get('agenda-ineligible-dates-text');
    expect(notice?.hidden).toBe(false);
    expect(noticeText?.textContent).toContain("These dates can't be kept in a private working file or the separate dates file (session-only):");
    expect(noticeText?.textContent).toContain('golden cases failed');
    expect(noticeText?.textContent).not.toMatch(/map_[a-f0-9]{4,}/i);

    // Prepare drafts sends only the eligible date and succeeds while the notice is showing.
    byId.get('agenda-draft')?.fire('click');
    await flush();
    expect(life.draftAgenda).toHaveBeenCalledWith({ dates: [eligibleDate], selections: [] });
    expect(byId.get('agenda-drafts')?.hidden).toBe(false);

    // Download dates file sends only the eligible date and downloads only the eligible date.
    life.draftAgenda.mockClear();
    byId.get('agenda-dates')?.fire('click');
    await flush();
    expect(life.draftAgenda).toHaveBeenCalledWith({ dates: [eligibleDate], selections: [] });
    expect(downloads).toHaveLength(1);
    expect(JSON.parse(downloads[0].text).dates).toEqual([eligibleDate]);

    // Explicit remove action removes the ineligible date, clears the notice, and keeps the eligible date.
    byId.get('agenda-remove-ineligible-dates')?.fire('click');
    expect(notice?.hidden).toBe(true);
    expect(noticeText?.textContent).toBe('');
    const persistentRow = byId.get('agenda-list')?.children.find(r => r.dataset.agendaKey === persistentItem.key);
    expect(persistentRow?.querySelector('input[type="date"]')?.value).toBe('2041-08-20');
  });

  it('keeps meeting preview and copied summary aligned on eligibility and ordering (P3)', async () => {
    const datedEligible = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'Confirm order cutoff time',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const sessionOnlyItem = {
      key: 'finding:synthetic_tests_failed:map_00000001',
      kind: 'finding',
      code: 'synthetic_tests_failed',
      subject: 'Mapping map_00000001: golden cases failed',
      refs: [{ type: 'mapping', id: 'map_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Mapping map_00000001: golden cases failed'],
      stage: 'technical_handoff',
      owner: 'finance_lead',
      nextAction: 'Fix the mapping or the expected result',
      checks: [],
      sessionOnly: true,
    };
    const { mounted, byId, clipboardWrites } = mountAgendaUi([sessionOnlyItem, datedEligible]);

    byId.get('agenda-refresh')?.fire('click');
    await flush();
    // Session-only item holds an earlier imported date than the eligible item.
    mounted.restoreDates([
      { key: sessionOnlyItem.key, due: '2041-07-16', lastContact: '2041-07-10' },
      { key: datedEligible.key, due: '2041-08-20', lastContact: '2041-08-01' },
    ]);

    byId.get('agenda-meeting')?.fire('click');
    const previewItems = byId.get('meeting-items')?.querySelectorAll('li') ?? [];
    expect(previewItems).toHaveLength(2);
    // Dated eligible item must sort BEFORE session-only item despite the session-only item's earlier imported date.
    expect(previewItems[0].textContent).toContain('Confirm order cutoff time');
    expect(previewItems[0].textContent).toContain('Due 2041-08-20');
    expect(previewItems[1].textContent).toContain('golden cases failed');
    expect(previewItems[1].textContent).toContain('Session-only (not dated)');
    expect(previewItems[1].textContent).not.toContain('2041-07-16');
    expect(previewItems[1].textContent).not.toContain('2041-07-10');

    byId.get('copy-meeting-summary')?.fire('click');
    await flush();
    expect(clipboardWrites).toHaveLength(1);
    const copied = clipboardWrites[0];
    expect(copied).not.toContain('2041-07-16');
    expect(copied).not.toContain('2041-07-10');
    expect(copied).toContain('Session-only (not dated)');
    expect(copied).toContain('Due 2041-08-20');
    expect(copied.indexOf('Confirm order cutoff time')).toBeLessThan(copied.indexOf('golden cases failed'));
  });

  it('preserves closed-decision recovery in the separate dates download while never resubmitting hidden keys to agenda/draft', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const { byId, life, downloads } = mountAgendaUi([persistentItem]);
    const eligibleDate = { key: persistentItem.key, due: '2042-03-07' };
    const closedDate = { key: 'question:closed-test-record', due: '2042-02-17', lastContact: '2042-02-14' };

    const agendaFileInput = byId.get('agenda-file');
    if (agendaFileInput) {
      agendaFileInput.files = [{
        size: 120,
        text: async () => JSON.stringify({ dates: [closedDate, eligibleDate] }),
      }];
      agendaFileInput.fire('change');
    }
    await flush();

    // Notice describes the closed item without exposing its internal key; Prepare drafts and Download dates file submit ONLY eligibleDate to agenda/draft.
    expect(byId.get('agenda-ineligible-dates')?.hidden).toBe(false);
    expect(byId.get('agenda-ineligible-dates-text')?.textContent).toContain('Closed question');
    expect(byId.get('agenda-ineligible-dates-text')?.textContent).not.toContain('question:closed-test-record');

    byId.get('agenda-draft')?.fire('click');
    await flush();
    expect(life.draftAgenda).toHaveBeenCalledWith({ dates: [eligibleDate], selections: [] });

    life.draftAgenda.mockClear();
    byId.get('agenda-dates')?.fire('click');
    await flush();
    expect(life.draftAgenda).toHaveBeenCalledWith({ dates: [eligibleDate], selections: [] });
    expect(downloads).toHaveLength(1);
    expect(JSON.parse(downloads[0].text).dates).toEqual(expect.arrayContaining([closedDate, eligibleDate]));

    // Removing ineligible dates clears the notice and drops the closed date from future downloads.
    byId.get('agenda-remove-ineligible-dates')?.fire('click');
    expect(byId.get('agenda-ineligible-dates')?.hidden).toBe(true);
    byId.get('agenda-dates')?.fire('click');
    await flush();
    expect(downloads).toHaveLength(2);
    expect(JSON.parse(downloads[1].text).dates).toEqual([eligibleDate]);
  });

  it('hides/disables remove while the queue is stale or failed, keeps eligible date and reminder across failed refresh -> remove -> refresh (P2-1)', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    let failNext = false;
    const { mounted, byId, state, hasDatesReminder } = mountAgendaUi([persistentItem], undefined, {
      decisionQueue: async (agendaJson?: string) => {
        if (failNext) {
          failNext = false;
          return { ok: false, error: 'session_changed' };
        }
        const parsed = agendaJson ? JSON.parse(agendaJson) as { dates?: { key: string; due?: string; lastContact?: string }[] } : null;
        return { ok: true, items: [persistentItem], dates: parsed?.dates ?? [], stale: false };
      },
    });

    // Load two ineligible dates, then type one eligible date so the unsaved-dates reminder is active.
    const fileInput = byId.get('agenda-file');
    if (fileInput) {
      fileInput.files = [{
        size: 180,
        text: async () => JSON.stringify({
          dates: [
            { key: 'question:closed-1', due: '2042-01-10' },
            { key: 'finding:synthetic_tests_failed:map_00000001', due: '2042-01-11' },
          ],
        }),
      }];
      fileInput.fire('change');
    }
    await flush();

    const dueInput = byId.get('agenda-list')?.querySelector('input[type="date"]');
    expect(dueInput).toBeTruthy();
    if (dueInput) {
      dueInput.value = '2042-03-07';
      dueInput.fire('input');
    }
    expect(hasDatesReminder()).toBe(true);
    const removeBtn = byId.get('agenda-remove-ineligible-dates');
    expect(removeBtn?.hidden).toBe(false);
    expect(removeBtn?.disabled).toBe(false);

    // Document changes (e.g., baseline freeze) while the automatic queue refresh fails.
    failNext = true;
    state.snapshot = { digest: 'b'.repeat(64), generation: 2 };
    mounted.sync(state);
    await flush();
    await flush();

    // Remove must be unavailable while stale/failed.
    expect(removeBtn?.hidden || removeBtn?.disabled).toBe(true);

    // Even a synthetic click while stale must NOT wipe the eligible date or clear the reminder.
    removeBtn?.fire('click');
    expect(hasDatesReminder()).toBe(true);

    // Now refresh succeeds: eligible date and reminder are intact, remove becomes available again.
    byId.get('agenda-refresh')?.fire('click');
    await flush();
    await flush();

    const refreshedDue = byId.get('agenda-list')?.querySelector('input[type="date"]');
    expect(refreshedDue?.value).toBe('2042-03-07');
    expect(hasDatesReminder()).toBe(true);
    expect(removeBtn?.hidden).toBe(false);
    expect(removeBtn?.disabled).toBe(false);

    // Clicking remove now removes ONLY the stored ineligible keys, preserving the eligible date and reminder.
    removeBtn?.fire('click');
    expect(byId.get('agenda-ineligible-dates')?.hidden).toBe(true);
    expect(byId.get('agenda-list')?.querySelector('input[type="date"]')?.value).toBe('2042-03-07');
    expect(hasDatesReminder()).toBe(true);
    expect(mounted.dateSelection().selected).toEqual([{ key: persistentItem.key, due: '2042-03-07' }]);
  });

  it('refreshes eligibility and closes stale meeting preview when technicalEvidenceDigest or contractValidation changes, so drafts and dates download succeed without manual refresh (P2-2)', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const notRunItem = {
      key: 'finding:synthetic_tests_not_run:map_a000000000000001',
      kind: 'finding',
      code: 'synthetic_tests_not_run',
      subject: 'Mapping map_a000000000000001 has no synthetic test result',
      refs: [{ type: 'mapping', id: 'map_a000000000000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Mapping map_a000000000000001 has no synthetic test result'],
      stage: 'technical_handoff',
      owner: null,
      nextAction: 'Run the synthetic tests',
      checks: [],
      sessionOnly: false,
    };
    let activeItems: Record<string, unknown>[] = [persistentItem, notRunItem];
    const doc = syntheticEngagement();
    const { mounted, byId, life, state, downloads } = mountAgendaUi(activeItems, undefined, {
      doc,
      decisionQueue: async (agendaJson?: string) => {
        if (agendaJson !== undefined) {
          const held = parseAgendaFile(agendaJson, doc);
          return { ok: true, items: activeItems, dates: held.dates, stale: held.stale };
        }
        return { ok: true, items: activeItems, dates: [], stale: false };
      },
      draftAgenda: async fields => {
        const openKeys = new Set(activeItems.map(item => String(item.key)));
        if (fields.dates.some(row => !openKeys.has(row.key))) {
          return { ok: false, status: 422, error: 'ineligible_date', message: 'Tracking dates can only be saved for open decisions that remain when the file is reopened.' };
        }
        return { ok: true, draft: { internal: 'INTERNAL', recipients: [] }, agendaJson: agendaFile(doc, fields.dates) };
      },
    });

    byId.get('agenda-refresh')?.fire('click');
    await flush();

    // Enter a date on synthetic_tests_not_run and open the meeting preview.
    const notRunRow = byId.get('agenda-list')?.children.find(r => r.dataset.agendaKey === notRunItem.key);
    const notRunDue = notRunRow?.querySelector('input[type="date"]');
    expect(notRunDue).toBeTruthy();
    if (notRunDue) {
      notRunDue.value = '2042-06-01';
      notRunDue.fire('input');
    }
    byId.get('agenda-meeting')?.fire('click');
    expect(byId.get('meeting-preview')?.hidden).toBe(false);

    // Simulate running mapping checks: document digest stays unchanged, technicalEvidenceDigest changes, and synthetic_tests_not_run clears.
    activeItems = [persistentItem];
    state.technicalEvidenceDigest = 'f'.repeat(64);
    state.contractValidation = { coveredContractDigest: '1'.repeat(64), ok: true, issues: [], reasons: [] };
    mounted.sync(state);
    await flush();
    await flush();

    // Meeting preview closed and obsolete decision disappeared without manual refresh.
    expect(byId.get('meeting-preview')?.hidden).toBe(true);
    expect(byId.get('agenda-list')?.children.map(r => r.dataset.agendaKey)).toEqual([persistentItem.key]);

    // Prepare drafts and Download dates file both succeed without manual refresh.
    byId.get('agenda-draft')?.fire('click');
    await flush();
    expect(byId.get('agenda-drafts')?.hidden).toBe(false);
    expect(life.draftAgenda).toHaveBeenLastCalledWith({ dates: [], selections: [] });

    byId.get('agenda-dates')?.fire('click');
    await flush();
    await flush();
    expect(downloads).toHaveLength(1);
    expect(parseAgendaFile(downloads[0].text, doc).dates).toEqual([{ key: notRunItem.key, due: '2042-06-01' }]);

    // Clearing evidence changes technicalEvidenceDigest back and refreshes eligibility again.
    activeItems = [persistentItem, notRunItem];
    state.technicalEvidenceDigest = 'e'.repeat(64);
    state.contractValidation = null;
    mounted.sync(state);
    await flush();
    await flush();
    expect(byId.get('agenda-list')?.children.map(r => r.dataset.agendaKey)).toEqual([persistentItem.key, notRunItem.key]);
  });

  it('refuses oversized recovery downloads (5,000+1 rows and 4,900+1 double-dated rows), keeps the reminder, and allows normal recovery downloads that reload cleanly (P2-3)', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const doc = syntheticEngagement();
    const realQueue = async (agendaJson?: string) => {
      if (agendaJson !== undefined) {
        try {
          const held = parseAgendaFile(agendaJson, doc);
          return { ok: true, items: [persistentItem], dates: held.dates, stale: held.stale };
        } catch (cause) {
          if (cause instanceof AgendaError) {
            return { ok: false, status: cause.code === 'agenda_too_large' ? 413 : 422, error: cause.code };
          }
          throw cause;
        }
      }
      return { ok: true, items: [persistentItem], dates: [], stale: false };
    };

    // Case 1: 5,000 imported closed rows + 1 open row = 5,001 rows (exceeds 5,000-row limit).
    {
      const { byId, downloads, hasDatesReminder } = mountAgendaUi([persistentItem], undefined, { doc, decisionQueue: realQueue });
      const closed5000 = Array.from({ length: 5000 }, (_, i) => ({
        key: `question:closed_${String(i).padStart(4, '0')}`,
        due: '2042-02-17',
      }));
      const importedJson = agendaFile(doc, closed5000);
      expect(() => parseAgendaFile(importedJson, doc)).not.toThrow();

      const fileInput = byId.get('agenda-file');
      if (fileInput) {
        fileInput.files = [{ size: Buffer.byteLength(importedJson, 'utf8'), text: async () => importedJson }];
        fileInput.fire('change');
      }
      await flush();

      const due = byId.get('agenda-list')?.querySelector('input[type="date"]');
      if (due) { due.value = '2042-03-07'; due.fire('input'); }
      expect(hasDatesReminder()).toBe(true);

      byId.get('agenda-dates')?.fire('click');
      await flush();
      await flush();

      expect(downloads).toHaveLength(0);
      expect(hasDatesReminder()).toBe(true);
      expect(byId.get('agenda-message')?.textContent).toMatch(/5,000|limit|reduce|remove|separate/i);
      expect(byId.get('agenda-message')?.textContent).toMatch(/not downloaded/i); expect(byId.get('agenda-message')?.textContent).toMatch(/only (here|in this session)/i); expect(byId.get('agenda-message')?.textContent).not.toMatch(/still holds/i); expect(byId.get('agenda-message')?.textContent).not.toMatch(/save open dates in a private working file/i);
    }

    // Case 2: 4,900 imported closed rows with both dates (compact valid file <= 512 KiB) + 1 open row (> 512 KiB formatted download).
    {
      const { byId, downloads, hasDatesReminder } = mountAgendaUi([persistentItem], undefined, { doc, decisionQueue: realQueue });
      const closed4900 = Array.from({ length: 4900 }, (_, i) => ({
        key: `question:closed_${String(i).padStart(4, '0')}`,
        due: '2042-02-17',
        lastContact: '2042-02-14',
      }));
      const importedJson = JSON.stringify(JSON.parse(agendaFile(doc, closed4900)));
      expect(Buffer.byteLength(importedJson, 'utf8')).toBeLessThanOrEqual(512 * 1024);
      expect(() => parseAgendaFile(importedJson, doc)).not.toThrow();

      const fileInput = byId.get('agenda-file');
      if (fileInput) {
        fileInput.files = [{ size: Buffer.byteLength(importedJson, 'utf8'), text: async () => importedJson }];
        fileInput.fire('change');
      }
      await flush();

      const due = byId.get('agenda-list')?.querySelector('input[type="date"]');
      if (due) { due.value = '2042-03-07'; due.fire('input'); }
      expect(hasDatesReminder()).toBe(true);

      byId.get('agenda-dates')?.fire('click');
      await flush();
      await flush();

      expect(downloads).toHaveLength(0);
      expect(hasDatesReminder()).toBe(true);
      expect(byId.get('agenda-message')?.textContent).toMatch(/512|large|limit|reduce|remove|separate/i);
      expect(byId.get('agenda-message')?.textContent).toMatch(/not downloaded/i); expect(byId.get('agenda-message')?.textContent).toMatch(/only (here|in this session)/i); expect(byId.get('agenda-message')?.textContent).not.toMatch(/still holds/i); expect(byId.get('agenda-message')?.textContent).not.toMatch(/save open dates in a private working file/i);
    }

    // Case 3: Normal recovery download succeeds and reloads cleanly through parseAgendaFile.
    {
      const { byId, downloads, hasDatesReminder } = mountAgendaUi([persistentItem], undefined, { doc, decisionQueue: realQueue });
      const closedOne = { key: 'question:closed_0001', due: '2042-02-17', lastContact: '2042-02-14' };
      const importedJson = agendaFile(doc, [closedOne]);
      const fileInput = byId.get('agenda-file');
      if (fileInput) {
        fileInput.files = [{ size: Buffer.byteLength(importedJson, 'utf8'), text: async () => importedJson }];
        fileInput.fire('change');
      }
      await flush();

      const due = byId.get('agenda-list')?.querySelector('input[type="date"]');
      if (due) { due.value = '2042-03-07'; due.fire('input'); }
      byId.get('agenda-dates')?.fire('click');
      await flush();
      await flush();

      expect(downloads).toHaveLength(1);
      expect(hasDatesReminder()).toBe(false);
      const reloaded = parseAgendaFile(downloads[0].text, doc);
      expect(reloaded.stale).toBe(false);
      expect(reloaded.dates).toEqual(expect.arrayContaining([
        closedOne,
        { key: persistentItem.key, due: '2042-03-07' },
      ]));
    }
  });

  it('separates recoverable closed dates from unkeepable session-only dates in the notice and save confirmation, without exposing internal keys (P3)', async () => {
    const persistentItem = {
      key: 'question:q_00000001',
      kind: 'question',
      code: null,
      subject: 'When does an order post?',
      refs: [{ type: 'question', id: 'q_00000001' }],
      responseIds: [],
      evidenceRefs: [],
      reasons: ['Unanswered'],
      stage: 'business_review',
      owner: 'finance_lead',
      nextAction: 'Ask finance lead',
      checks: [],
      sessionOnly: false,
    };
    const { mounted, byId, hasDatesReminder } = mountAgendaUi([persistentItem]);
    const eligibleDate = { key: persistentItem.key, due: '2042-03-07' };
    const clearedClosedKey = 'finding:synthetic_tests_not_run:map_a000000000000001';
    const sessionOnlyKey = 'finding:synthetic_tests_failed:map_a000000000000001';

    const fileInput = byId.get('agenda-file');
    if (fileInput) {
      fileInput.files = [{
        size: 300,
        text: async () => JSON.stringify({
          dates: [
            eligibleDate,
            { key: clearedClosedKey, due: '2042-02-17' },
            { key: sessionOnlyKey, due: '2042-02-18' },
          ],
        }),
      }];
      fileInput.fire('change');
    }
    await flush();

    // Notice separates closed dates (kept by separate dates file) from session-only dates (kept by neither), with readable descriptions and no internal keys.
    const noticeText = byId.get('agenda-ineligible-dates-text')?.textContent ?? '';
    expect(noticeText).toMatch(/separate dates file/i);
    expect(noticeText).toMatch(/neither|either file/i);
    expect(noticeText).not.toContain(clearedClosedKey);
    expect(noticeText).not.toContain(sessionOnlyKey);
    expect(noticeText).not.toMatch(/finding:|map_[a-f0-9]{4,}|question:closed/i);

    // Save confirmation with mixed closed + session-only dates separates both cases cleanly without internal keys.
    mounted.rememberDates('save_1', [eligibleDate]);
    const mixedConfirm = mounted.confirmDates('save_1') as { message?: string };
    expect(typeof mixedConfirm).toBe('object');
    const mixedText = mixedConfirm?.message ?? '';
    expect(mixedText).toMatch(/separate dates file/i);
    expect(mixedText).toMatch(/neither|either/i);
    expect(mixedText).not.toContain(clearedClosedKey);
    expect(mixedText).not.toContain(sessionOnlyKey);
    expect(mixedText).not.toMatch(/finding:|map_[a-f0-9]{4,}/i);

    // Save confirmation with ONLY eligible + session-only dates does not advise saving session-only dates separately.
    const solo = mountAgendaUi([persistentItem]);
    const soloFile = solo.byId.get('agenda-file');
    if (soloFile) {
      soloFile.files = [{
        size: 200,
        text: async () => JSON.stringify({
          dates: [eligibleDate, { key: sessionOnlyKey, due: '2042-02-18' }],
        }),
      }];
      soloFile.fire('change');
    }
    await flush();
    solo.mounted.rememberDates('save_2', [eligibleDate]);
    const soloConfirm = solo.mounted.confirmDates('save_2') as { message?: string };
    expect(typeof soloConfirm).toBe('object');
    const soloText = soloConfirm?.message ?? '';
    expect(soloText).toMatch(/cannot be kept|neither|either/i);
    expect(soloText).not.toMatch(/save those dates separately/i);
    expect(soloText).not.toContain(sessionOnlyKey);
    expect(soloText).not.toMatch(/finding:|map_[a-f0-9]{4,}/i);
    expect(solo.hasDatesReminder()).toBe(false);
    // Keep unused helper referenced cleanly.
    expect(typeof hasDatesReminder()).toBe('boolean');
  });

  it('keeps the reminder when a date in the stored download has since been cleared', async () => {
    const item = (n: string) => ({
      key: `question:q_0000000${n}`, kind: 'question', code: null, subject: `Question ${n}`,
      refs: [{ type: 'question', id: `q_0000000${n}` }], responseIds: [], evidenceRefs: [], reasons: ['Unanswered'],
      stage: 'business_review', owner: 'finance_lead', nextAction: 'Ask finance lead', checks: [], sessionOnly: false,
    });
    const [a, b] = [item('1'), item('2')];
    for (const [rows, cleared] of [[[a], a], [[a, b], a]] as const) {
      const { mounted, hasDatesReminder } = mountAgendaUi([a, b]);
      await flush();
      const saved = rows.map(row => ({ key: row.key, due: '2041-07-16' }));
      mounted.restoreDates(saved);
      await flush();
      mounted.rememberDates('save_1', saved);
      mounted.restoreDates([{ key: cleared.key, due: '' }]);
      const result = mounted.confirmDates('save_1') as { message?: string };
      expect(result?.message ?? '').toMatch(/cleared/i);
      expect(result?.message ?? '').toContain(cleared.subject);
      expect(hasDatesReminder()).toBe(true);
    }
  });

  it('reports cleared dates alongside other omissions, including a cleared field on a kept row', async () => {
    const item = (n: string) => ({
      key: `question:q_0000000${n}`, kind: 'question', code: null, subject: `Question ${n}`,
      refs: [{ type: 'question', id: `q_0000000${n}` }], responseIds: [], evidenceRefs: [], reasons: ['Unanswered'],
      stage: 'business_review', owner: 'finance_lead', nextAction: 'Ask finance lead', checks: [], sessionOnly: false,
    });
    const [a, b] = [item('1'), item('2')];
    const closedKey = 'question:q_00000009';
    const { mounted, hasDatesReminder } = mountAgendaUi([a, b]);
    await flush();
    mounted.restoreDates([{ key: a.key, due: '2041-07-16' }, { key: closedKey, due: '2041-06-01' }]);
    await flush();
    mounted.rememberDates('save_1', [{ key: a.key, due: '2041-07-16' }]);
    mounted.restoreDates([{ key: a.key, due: '' }, { key: b.key, due: '2041-08-01' }]);
    const mixed = mounted.confirmDates('save_1') as { message?: string; open?: number; closed?: number };
    expect(mixed.open).toBe(1);
    expect(mixed.closed).toBe(1);
    expect(mixed.message ?? '').toMatch(/cleared/i);
    expect(mixed.message ?? '').toContain(a.subject);
    expect(hasDatesReminder()).toBe(true);

    const field = mountAgendaUi([a]);
    await flush();
    const both = { key: a.key, due: '2041-07-16', lastContact: '2041-05-01' };
    field.mounted.restoreDates([both]);
    await flush();
    field.mounted.rememberDates('save_2', [both]);
    field.mounted.restoreDates([{ key: a.key, due: '', lastContact: '2041-05-01' }]);
    const partial = field.mounted.confirmDates('save_2') as { message?: string; open?: number; closed?: number };
    expect(partial.open).toBe(0);
    expect(partial.closed).toBe(0);
    expect(partial.message ?? '').toMatch(/due date/i);
    expect(partial.message ?? '').not.toMatch(/were not in this download/i);
    expect(partial.message ?? '').toMatch(/cleared/i);
    expect(partial.message ?? '').toContain(a.subject);
    expect(field.hasDatesReminder()).toBe(true);
  });

  it('asks before removing closed dates and keeps them when the user declines', async () => {
    const live = {
      key: 'question:q_00000001', kind: 'question', code: null, subject: 'Question 1',
      refs: [{ type: 'question', id: 'q_00000001' }], responseIds: [], evidenceRefs: [], reasons: ['Unanswered'],
      stage: 'business_review', owner: 'finance_lead', nextAction: 'Ask finance lead', checks: [], sessionOnly: false,
    };
    const closedKey = 'question:q_00000009';
    const sessionOnlyKey = 'finding:synthetic_tests_failed:map_a000000000000001';
    const { mounted, byId, confirmCalls, setConfirmAnswer, downloads } = mountAgendaUi([live]);
    await flush();
    mounted.restoreDates([{ key: live.key, due: '2041-07-16' }, { key: closedKey, due: '2041-06-01', lastContact: '2041-05-20' }, { key: sessionOnlyKey, due: '2041-06-02' }]);
    await flush();
    setConfirmAnswer(false);
    byId.get('agenda-remove-ineligible-dates')?.fire('click');
    expect(confirmCalls.length).toBe(1);
    expect(confirmCalls[0]).toMatch(/2 closed dates/i);
    expect(confirmCalls[0]).toMatch(/only (here|in this session)|lost/i);
    byId.get('agenda-dates')?.fire('click');
    await flush();
    const kept = JSON.parse(downloads[downloads.length - 1].text).dates.map((row: { key: string }) => row.key);
    expect(kept).toContain(closedKey);
    expect(kept).not.toContain(sessionOnlyKey);
  });
});
