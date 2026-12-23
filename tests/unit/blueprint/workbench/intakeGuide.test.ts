import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyEdit, createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { QUESTIONNAIRE } from '../../../../src/blueprint/schema/questionnaire';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { IntakeError, MAX_INTAKE_BYTES, parseIntake, previewIntake, type IntakePreview } from '../../../../src/blueprint/workbench/intakeGuide';

const raw = readFileSync(join(__dirname, '../../../fixtures/blueprint-squire/intake.json'), 'utf8');
const intake = (change: Record<string, unknown> = {}) => ({ ...JSON.parse(raw) as Record<string, unknown>, ...change });
let serial = 0;
const deps: AuthoringDeps = { newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}`, now: () => '2026-12-12T00:00:00.000Z' };
const blank = (customerRef = 'NORTHWIND') => createEngagement(deps, { title: 'Orders', customerRef, profile: 'business_only', responsibleStaffRole: 'engagement_lead' });
const edit = (doc: EngagementDocument, change: unknown) => {
  const result = applyEdit(doc, doc.revision.number, change, deps);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const addAll = (doc: EngagementDocument, preview: IntakePreview) => {
  let next = doc;
  for (const row of preview.newQuestions) next = edit(next, { op: 'add_record', type: 'question', record: { questionId: row.path, text: row.question, applicability: 'undecided' } });
  return next;
};
const code = (run: () => unknown) => { try { run(); } catch (error) { if (error instanceof IntakeError) return error.code; throw error; } return 'accepted'; };

it('offers nothing new once the same intake has been applied', () => {
  const start = blank();
  const first = previewIntake(intake(), start);
  expect(first.newQuestions.length).toBeGreaterThan(10);
  expect(new Set(first.newQuestions.map(row => row.path)).size).toBe(first.newQuestions.length);
  const afterApply = addAll(start, first);
  const again = previewIntake(intake(), afterApply);
  expect(again.newQuestions).toHaveLength(0);
  expect(again.existingMatches).toHaveLength(first.newQuestions.length);
});

it('uses the shared questionnaire wording for shared paths and its own versioned paths for the rest', () => {
  const shared = new Map(QUESTIONNAIRE.map(row => [row.path, row.question]));
  const { newQuestions } = previewIntake(intake(), blank());
  for (const row of newQuestions) {
    if (shared.has(row.path)) expect(row.question).toBe(shared.get(row.path));
    else expect(row.path).toMatch(/^squire\.o2c\.v1\.[a-z-]+$/);
  }
  expect(newQuestions.some(row => shared.has(row.path))).toBe(true);
});

it.each([
  ['netsuite', /subsidiar/i, /posting group/i],
  ['business_central', /posting group/i, /subsidiar/i],
] as const)('asks %s questions in that system\'s own terms', (erp, present, absent) => {
  const text = previewIntake(intake({ erp }), blank()).newQuestions.map(row => row.question).join('\n');
  expect(text).toMatch(present);
  expect(text).not.toMatch(absent);
});

it.each([['other'], [null]])('stays neutral when the ERP is %s', erp => {
  const preview = previewIntake(intake({ erp }), blank());
  const own = preview.newQuestions.filter(row => row.path.startsWith('squire.'));
  expect(own.length).toBeGreaterThan(3);
  expect(own.map(row => row.question).join('\n')).not.toMatch(/netsuite|business central|subsidiar|posting group/i);
  expect(preview.unresolved.some(row => row.field === 'erp')).toBe(erp === null);
});

it('refuses an intake for another customer', () => {
  expect(code(() => previewIntake(intake({ customerRef: 'ACME' }), blank()))).toBe('customer_mismatch');
  expect(code(() => previewIntake(intake({ customerRef: ' northwind ' }), blank()))).toBe('customer_mismatch');
});

it.each([
  ['an unknown field', intake({ owner: 'Sam' })],
  ['an unknown nested field', intake({ cutoff: { time: '23:00', timeZone: 'UTC', grace: 5 } })],
  ['another version', intake({ intakeVersion: 3 })],
  ['v1 with purchase_to_pay', intake({ intakeVersion: 1, process: 'purchase_to_pay' })],
  ['another process', intake({ process: 'procure_to_pay' })],
  ['v2 with unsupported process', intake({ intakeVersion: 2, process: 'procure_to_pay' })],
  ['an unknown ERP', intake({ erp: 'sap' })],
  ['an impossible time', intake({ cutoff: { time: '24:30', timeZone: 'UTC' } })],
  ['an unknown time zone', intake({ cutoff: { time: '23:00', timeZone: 'Warehouse time' } })],
  ['a currency that is not a code', intake({ currencies: ['dollars'] })],
  ['a repeated currency', intake({ currencies: ['USD', 'USD'] })],
  ['a blank outcome', intake({ outcomes: ['  '] })],
  ['a negative count', intake({ entityCount: -1 })],
  ['a value that is not a record', [intake()]],
])('refuses %s', (_label, value) => {
  expect(code(() => previewIntake(value, blank()))).toBe('invalid_intake');
});

it('reads only a small, unambiguous JSON file', () => {
  expect(parseIntake(raw)).toEqual(intake());
  expect(code(() => parseIntake('{'))).toBe('invalid_intake');
  expect(code(() => parseIntake('{"erp":"netsuite","erp":"other"}'))).toBe('invalid_intake');
  expect(code(() => parseIntake(' '.repeat(MAX_INTAKE_BYTES + 1)))).toBe('intake_too_large');
});

it('lists every missing answer and assigns nothing', () => {
  const preview = previewIntake(intake({ erp: null, entityCount: null, monthlyVolume: null, cutoff: null, currencies: [], outcomes: [], exclusions: [], source: null, target: null }), blank());
  expect(preview.unresolved.map(row => row.field).sort()).toEqual(['currencies', 'cutoff', 'entityCount', 'erp', 'exclusions', 'monthlyVolume', 'outcomes', 'source', 'target']);
  expect(JSON.stringify(preview)).not.toMatch(/"owner"|"respondent/);
});

it('proposes context text only as an unselected change and never hides a conflict', () => {
  const start = blank();
  const proposed = previewIntake(intake(), start).contextChanges;
  expect(proposed).toEqual([{ field: 'currentProcess', current: '', proposed: expect.stringContaining('Shopify Plus'), replaces: false }]);
  const written = edit(start, { op: 'set_context', patch: { currentProcess: 'Written by the lead' } });
  expect(previewIntake(intake(), written).contextChanges).toEqual([{ field: 'currentProcess', current: 'Written by the lead', proposed: proposed[0].proposed, replaces: true }]);
  const applied = edit(start, { op: 'set_context', patch: { currentProcess: proposed[0].proposed } });
  expect(previewIntake(intake(), applied).contextChanges).toEqual([]);
});

it('keeps each intake fact visible until a response to its question records it', () => {
  const start = addAll(blank(), previewIntake(intake(), blank()));
  const find = (doc: EngagementDocument) => previewIntake(intake(), doc).uncaptured.find(row => row.value === 'Store point-of-sale hardware');
  expect(find(start)).toMatchObject({ field: 'exclusions', path: 'exclusions' });
  const question = (path: string) => start.discovery.questions.find(row => row.questionId === path)?.id;
  const respond = (doc: EngagementDocument, path: string) => edit(doc, { op: 'add_record', type: 'response', record: { questionId: question(path), respondentRole: 'sponsor', respondentRef: 'Synthetic', recordedByRole: 'engagement_lead', recordedAt: '2026-12-12T00:00:00.000Z', text: 'We agreed: store  point-of-sale hardware stays out.', evidenceLabel: 'synthetic_test' } });
  expect(find(respond(start, 'goals'))).toBeDefined();
  expect(find(respond(start, 'exclusions'))).toBeUndefined();
});

it('does not count a bare number or name as recorded, or a value that the answer denies', () => {
  const start = addAll(blank(), previewIntake(intake(), blank()));
  const left = (path: string, text: string) => {
    const questionId = start.discovery.questions.find(row => row.questionId === path)?.id;
    const doc = edit(start, { op: 'add_record', type: 'response', record: { questionId, respondentRole: 'sponsor', respondentRef: 'S', recordedByRole: 'lead', recordedAt: '2026-12-12T00:00:00.000Z', text, evidenceLabel: 'reported' } });
    return previewIntake(intake(), doc).uncaptured.map(row => row.value);
  };
  const before = previewIntake(intake(), start).uncaptured;
  for (const row of before) expect(left(row.path, `We do not use ${row.value} any more.`)).toContain(row.value);
  const number = before.find(row => /^\d+$/.test(row.value));
  if (!number) throw new Error('missing');
  expect(left(number.path, `We run ${number.value} warehouses.`)).toContain(number.value);
  expect(left(number.path, `${number.value}.`)).not.toContain(number.value);
});

it('does not bring back a retired question and warns about equal wording under another path', () => {
  const start = blank();
  const row = previewIntake(intake(), start).newQuestions.find(item => item.path.startsWith('squire.'));
  if (!row) throw new Error('missing');
  let doc = edit(start, { op: 'add_record', type: 'question', record: { questionId: row.path, text: 'Own wording', applicability: 'undecided' } });
  doc = edit(doc, { op: 'retire_record', type: 'question', id: doc.discovery.questions[0].id, reason: 'Asked elsewhere' });
  const retired = previewIntake(intake(), doc);
  expect(retired.newQuestions.map(item => item.path)).not.toContain(row.path);
  expect(retired.existingMatches).toContainEqual({ path: row.path, question: 'Own wording', status: 'retired' });

  const twin = previewIntake(intake(), edit(start, { op: 'add_record', type: 'question', record: { questionId: 'Q-77', text: row.question, applicability: 'undecided' } }));
  expect(twin.newQuestions.map(item => item.path)).toContain(row.path);
  expect(twin.warnings).toContainEqual(expect.objectContaining({ code: 'same_wording', path: row.path }));
});

it('changes neither the engagement nor the input', () => {
  const doc = blank(); const input = intake();
  const before = JSON.stringify([doc, input]);
  previewIntake(input, doc);
  expect(JSON.stringify([doc, input])).toBe(before);
});

describe('intake preview route', () => {
  type Body = Record<string, unknown> & { session: { sessionId: string; revision: number }; snapshot: unknown; mutationEpoch: number; document: EngagementDocument };
  async function open(customerRef = 'NORTHWIND') {
    const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
    const api = createWorkbenchApi({ store: new SessionStore(() => 1_000_000), runner, authoring: deps, now: () => '2026-12-12T00:00:00.000Z' });
    const opened = (await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { create: { title: 'Orders', customerRef, profile: 'business_only', responsibleStaffRole: 'engagement_lead' } } })).body as Body;
    const sessionId = opened.session.sessionId;
    const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as Body;
    const post = async (action: string, fields: Record<string, unknown>) => {
      const now = await view();
      return api.handle({ method: 'POST', path: `/api/workbench/session/${action}`, sessionId, mutationEpoch: now.mutationEpoch, body: { expectedRevision: now.session.revision, expectedSnapshot: now.snapshot, ...fields } });
    };
    return { view, post };
  }

  it('previews without changing the engagement and states the file limits', async () => {
    const { view, post } = await open();
    const before = JSON.stringify((await view()).document);
    const result = await post('intake/preview', { intakeJson: raw });
    expect(result).toMatchObject({ status: 200, body: { ok: true, limits: { files: 12, bytesPerFile: 8 * 1024 * 1024, bytesPerRun: 24 * 1024 * 1024 } } });
    expect((result.body as { preview: IntakePreview }).preview.newQuestions.length).toBeGreaterThan(10);
    expect(JSON.stringify((await view()).document)).toBe(before);
  });

  it.each([
    ['another customer', { intakeJson: raw.replace('NORTHWIND', 'ACME') }, 422, 'customer_mismatch'],
    ['text that is not JSON', { intakeJson: 'hello' }, 422, 'invalid_intake'],
    ['a file over the limit', { intakeJson: ' '.repeat(MAX_INTAKE_BYTES + 1) }, 413, 'intake_too_large'],
    ['an unknown request field', { intakeJson: raw, apply: true }, 422, 'invalid_request'],
    ['a stale preview', { intakeJson: raw, expectedRevision: 99 }, 409, 'session_changed'],
  ])('refuses %s', async (_label, fields, status, error) => {
    const { post } = await open();
    expect(await post('intake/preview', fields)).toMatchObject({ status, body: { ok: false, error } });
  });
});

describe('R3 Bet 10: purchase-to-pay meeting template, versioned import, and sample parity with Northwind', () => {
  it('accepts intakeVersion 2 purchase_to_pay with P2P questions, ERP terms, and non-sales process wording while preserving v1 order_to_cash', () => {
    const p2pDoc = blank('alder-p2p-synthetic-001');
    const p2pInput = {
      intakeVersion: 2,
      customerRef: 'alder-p2p-synthetic-001',
      source: 'Alder Procurement Portal',
      target: 'Alder ERP',
      erp: 'netsuite',
      process: 'purchase_to_pay',
      entityCount: 3,
      monthlyVolume: 850,
      cutoff: { time: '16:00', timeZone: 'America/Chicago' },
      currencies: ['USD', 'EUR'],
      outcomes: ['Match approved vendor bills to purchase orders before AP posting'],
      exclusions: ['Employee expense reimbursements'],
      missingSamples: ['Three-way match variance sample'],
    };
    const preview = previewIntake(p2pInput, p2pDoc);
    const p2pOwned = preview.newQuestions.filter(q => q.path.startsWith('squire.p2p.v1.'));
    expect(p2pOwned.length).toBeGreaterThanOrEqual(6);
    expect(preview.newQuestions.some(q => q.path.startsWith('squire.o2c.v1.'))).toBe(false);
    expect(p2pOwned.map(q => q.question).join('\n')).toMatch(/vendor bill|purchase order|three-way/i);
    expect(preview.contextChanges[0]?.proposed).toMatch(/Purchase to pay from Alder Procurement Portal to Alder ERP/);
    expect(preview.contextChanges[0]?.proposed).toMatch(/Vendor invoices each month: 850/);
    expect(preview.contextChanges[0]?.proposed).toMatch(/AP payment cutoff: 16:00 America\/Chicago/);
    expect(preview.uncaptured.find(u => u.field === 'monthlyVolume')?.label).toBe('Vendor invoices each month');
    expect(preview.uncaptured.find(u => u.field === 'cutoff')?.label).toBe('AP payment cutoff');
  });

  it('opens the purchase_to_pay fictional sample via API and passes the same readiness and External/Internal package checks as Northwind', async () => {
    const { deriveReadiness, mappingDesignDigest } = require('../../../../src/blueprint/engagement/readiness');
    const { generatePackage } = require('../../../../src/blueprint/engagement/packages/generate');
    const { testMappings } = require('../../../../src/blueprint/practice/practiceOperations');
    const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
    const api = createWorkbenchApi({ store: new SessionStore(() => 1_000_000), runner, authoring: deps, now: () => '2026-12-12T00:00:00.000Z' });
    const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'purchase_to_pay' } });
    expect(opened.status).toBe(200);
    let doc = (opened.body as { document: EngagementDocument }).document;
    expect(doc.context.customerRef).toBe('alder-p2p-synthetic-001');
    expect(doc.context.title).toMatch(/Purchase to Pay/i);

    // Fill purpose (matching Northwind's first step) -> business_review_ready must pass cleanly
    doc = edit(doc, { op: 'set_context', patch: { purpose: 'Match approved vendor bills to purchase orders and post to ERP before daily AP cutoff.' } });
    const checks = await testMappings({ mappings: doc.technical.mappings.map(m => ({ id: m.id, fieldMappings: m.fieldMappings, goldenCases: m.goldenCases })) }) as Record<string, { ok: boolean; issues: string[]; goldenPassed: number; goldenTotal: number; coveredDesignDigest: string }>;
    const m0 = doc.technical.mappings[0];
    expect(checks[m0.id]).toMatchObject({ ok: true, goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(m0) });
    const ready = deriveReadiness(doc, { technicalChecks: checks, contractValidation: { ok: true, issues: [], reasons: [], coveredContractDigest: '0'.repeat(64) } });
    expect(ready.stages.business_review_ready.status).toBe('met');

    // Freeze baseline and generate both Internal and External packages -> External must omit private internal notes
    const { createBaseline } = require('../../../../src/blueprint/engagement/baselines');
    const frozen = createBaseline(doc, deps);
    if (!frozen.ok) throw new Error(frozen.message);
    doc = frozen.document;
    const blId = doc.history.baselines[0].id;
    const ext = generatePackage(doc, blId, 'external_review', { generatedAt: '2026-12-12T00:00:00.000Z', packageId: 'pkg_000000000000b2b1' });
    const intl = generatePackage(doc, blId, 'internal_full', { generatedAt: '2026-12-12T00:00:00.000Z', packageId: 'pkg_000000000000b2b2' });
    expect(Object.keys(ext.artifacts).length).toBeGreaterThanOrEqual(5);
    expect(Object.values(ext.artifacts).join('\n')).not.toContain('SYNTHETIC-INTERNAL-NOTE');
    expect(Object.values(intl.artifacts).join('\n')).toContain('SYNTHETIC-INTERNAL-NOTE');
  });
});
