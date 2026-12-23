import { buildDecisionQueue, orderDecisions, resolvedByDecision, type DecisionItem } from '../../../../src/blueprint/engagement/decisionQueue';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { emptyEngagement, hex, syntheticEngagement, T0 } from './fixtures';

const queue = (doc: EngagementDocument) => buildDecisionQueue(doc, deriveReadiness(doc, {}));
const about = (items: DecisionItem[], id: string) => items.filter(item => item.refs.some(ref => ref.id === id));
const Q = 'q_' + hex(1); const CONTRA = 'contra_' + hex(1); const UNK = 'unk_' + hex(1);
const reply = (n: number, text: string, questionId = Q) => ({ id: 'resp_' + hex(n), status: 'active' as const, questionId, respondentRole: 'finance_lead', respondentRef: `R${n}`, recordedByRole: 'consultant', recordedAt: T0, text, evidenceLabel: 'reported' as const });
const decide = (doc: EngagementDocument, revokedReason?: string) => {
  doc.decisions = [{ id: 'dec_' + hex(1), status: 'active', shareable: false, statement: 'The ERP owns it', rationale: 'Finance closes there', responsibleRole: 'finance_lead', decidedAt: T0, ...(revokedReason ? { revokedReason } : {}) }];
  doc.discovery.contradictions[0] = { ...doc.discovery.contradictions[0], state: 'resolved', decisionId: 'dec_' + hex(1) };
  return doc;
};

describe('decision queue', () => {
  it('keeps both sides of a conflicting answer in one open row', () => {
    const rows = about(queue(syntheticEngagement()), Q);
    expect(rows).toHaveLength(1);
    const [q01] = rows;
    expect(q01).toMatchObject({ key: `contradiction:${CONTRA}`, kind: 'contradiction', stage: 'business_review', owner: null });
    expect(q01.responseIds).toHaveLength(2);
    expect(q01.evidenceRefs).toEqual(expect.arrayContaining([{ type: 'response', id: 'resp_' + hex(1) }, { type: 'response', id: 'resp_' + hex(2) }]));
  });

  it('gives the same rows and keys when it is worked out again', () => {
    const doc = syntheticEngagement();
    const keys = queue(doc).map(item => item.key);
    expect(queue(structuredClone(doc)).map(item => item.key)).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('closes a conflict with a decision and opens it again when the decision is revoked', () => {
    expect(about(queue(decide(syntheticEngagement())), Q)).toHaveLength(0);
    expect(about(queue(decide(syntheticEngagement(), 'Wrong entity')), Q)).toMatchObject([{ key: `contradiction:${CONTRA}` }]);
  });

  it('opens the question again when a later answer falls outside the decision', () => {
    const doc = decide(syntheticEngagement()); doc.discovery.responses.push(reply(3, 'The warehouse owns it'));
    expect(about(queue(doc), Q)).toMatchObject([{ key: `question:${Q}`, kind: 'question', stage: null, responseIds: ['resp_' + hex(1), 'resp_' + hex(2), 'resp_' + hex(3)] }]);
  });

  it('lists a question until it has an answer, and different answers until someone compares them', () => {
    const doc = emptyEngagement();
    doc.discovery.questions = [
      { id: 'q_' + hex(5), status: 'active', questionId: 'a', text: 'When is an order posted?', applicability: 'applicable' },
      { id: 'q_' + hex(6), status: 'active', questionId: 'b', text: 'Not needed?', applicability: 'not_applicable', notApplicableReason: 'No stock' },
      { id: 'q_' + hex(7), status: 'retired', questionId: 'c', text: 'Old?', applicability: 'applicable' },
      { id: 'q_' + hex(8), status: 'active', questionId: 'd', text: 'Who reads it?', applicability: 'undecided' },
    ];
    const questions = () => queue(doc).filter(item => item.kind === 'question').map(item => [item.key, item.responseIds.length]);
    expect(questions()).toEqual([['question:q_' + hex(5), 0], ['question:q_' + hex(8), 0]]);
    doc.discovery.responses = [reply(9, '  ', 'q_' + hex(5))]; // a blank answer answers nothing
    expect(questions()).toEqual([['question:q_' + hex(5), 0], ['question:q_' + hex(8), 0]]);
    doc.discovery.responses = [reply(1, 'At shipment', 'q_' + hex(5)), reply(2, ' at  SHIPMENT ', 'q_' + hex(5))];
    expect(questions()).toEqual([['question:q_' + hex(8), 0]]);
    doc.discovery.responses.push(reply(3, 'At payment', 'q_' + hex(5)));
    expect(questions()).toEqual([['question:q_' + hex(5), 3], ['question:q_' + hex(8), 0]]);
  });

  it('keeps an unknown that an assumption settles for review but not for technical handoff', () => {
    const doc = syntheticEngagement();
    doc.scope.assumptions = [{ id: 'asm_' + hex(1), status: 'active', statement: 'One cent', ownerRole: 'finance_lead', condition: 'Until tie-out', reviewable: true }];
    doc.scope.unknowns[0] = { ...doc.scope.unknowns[0], blocks: ['business_review', 'technical_handoff'], resolution: { kind: 'assumption', assumptionId: 'asm_' + hex(1) } };
    expect(about(queue(doc), UNK)).toMatchObject([{ key: `unknown:${UNK}`, stage: 'technical_handoff', owner: 'finance_lead' }]);
    doc.scope.unknowns[0] = { ...doc.scope.unknowns[0], blocks: ['business_review'] };
    expect(about(queue(doc), UNK)).toHaveLength(0);
  });

  it.each(['statement', 'ownerRole', 'condition'] as const)('keeps an unknown open while its assumption has no %s', field => {
    const doc = syntheticEngagement();
    doc.scope.assumptions = [{ id: 'asm_' + hex(1), status: 'active', statement: 'One cent', ownerRole: 'finance_lead', condition: 'Until tie-out', reviewable: true }];
    // Readiness does not report an unknown that is not critical, so this list is the only place that shows it.
    doc.scope.unknowns[0] = { ...doc.scope.unknowns[0], critical: false, resolution: { kind: 'assumption', assumptionId: 'asm_' + hex(1) } };
    const listed = () => about(queue(doc), UNK).length > 0;
    expect(listed()).toBe(false);
    doc.scope.assumptions[0][field] = ' ';
    expect(listed()).toBe(true);
  });

  it('lists open follow-ups and unowned unknowns without inventing an owner', () => {
    const doc = syntheticEngagement();
    doc.discovery.followUps = [
      { id: 'fu_' + hex(1), status: 'active', text: 'Send a signed EDI sample', ownerRole: '', condition: 'Sample received', state: 'open' },
      { id: 'fu_' + hex(2), status: 'active', text: 'Done', ownerRole: 'x', condition: 'y', state: 'done' },
    ];
    doc.scope.unknowns.push({ id: 'unk_' + hex(2), status: 'active', statement: 'Rate source', critical: false, ownerRole: ' ', resolutionCondition: 'Named', blocks: [] });
    const rows = queue(doc);
    expect(about(rows, 'fu_' + hex(1))).toMatchObject([{ key: 'follow_up:fu_' + hex(1), owner: null, nextAction: 'Sample received' }]);
    expect(about(rows, 'fu_' + hex(2))).toHaveLength(0);
    expect(about(rows, 'unk_' + hex(2))).toMatchObject([{ owner: null, stage: null }]);
  });

  it('folds one finding reported by two stages but keeps different causes apart', () => {
    const doc = syntheticEngagement();
    doc.delivery.changeRequests = [{ id: 'cr_' + hex(1), status: 'active', statement: 'Add returns', state: 'open' }];
    const rows = queue(doc).filter(item => item.code === 'change_request_open');
    expect(rows).toMatchObject([{ stage: 'business_review', refs: [{ type: 'change_request', id: 'cr_' + hex(1) }] }]);
    const readiness = deriveReadiness(doc, {});
    const other = (message: string) => ({ code: 'contract_semantic_issue', message, records: [], nextAction: 'Repair' });
    readiness.stages.technical_handoff_ready.findings = [other('Duplicate alias'), other('Missing reference'), other('Duplicate alias')];
    expect(buildDecisionQueue(doc, readiness).filter(item => item.code === 'contract_semantic_issue').map(item => item.subject)).toEqual(expect.arrayContaining(['Duplicate alias', 'Missing reference']));
    expect(buildDecisionQueue(doc, readiness).filter(item => item.code === 'contract_semantic_issue')).toHaveLength(2);
  });

  it('proposes a check when the subject could move a consequential area, and none otherwise', () => {
    const doc = syntheticEngagement();
    expect(about(queue(doc), UNK)[0].checks.map(check => check.area)).toEqual(['reconciliation']);
    doc.scope.unknowns[0].statement = 'Colour of the button';
    expect(about(queue(doc), UNK)[0].checks).toEqual([]);
  });

  it('orders by blocking stage, then due date with undated last, then key', () => {
    const row = (key: string, stage: DecisionItem['stage']): DecisionItem => ({ key, kind: 'question', code: null, subject: key, refs: [], responseIds: [], evidenceRefs: [], reasons: [], stage, owner: null, nextAction: '', checks: [] });
    const rows = [row('e', null), row('d', 'technical_handoff'), row('c', 'business_review'), row('b', 'business_review'), row('a', 'business_review')];
    expect(orderDecisions(rows, new Map([['c', '2026-12-20'], ['e', '2026-01-01']])).map(item => item.key)).toEqual(['c', 'a', 'b', 'd', 'e']);
  });

  it('does not change the engagement', () => {
    const doc = syntheticEngagement(); const before = JSON.stringify(doc);
    queue(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

it.each<[string, Record<string, unknown>]>([
  ['complete', {}], ['value only', { statement: ' ', selectedValue: 'ERP' }], ['no statement or value', { statement: ' ' }], ['no reason', { rationale: ' ' }], ['no role', { responsibleRole: '' }],
  ['revoked', { revokedReason: 'Withdrawn' }], ['revoked without a reason', { revokedReason: '' }], ['superseded', { supersededById: 'dec_' + hex(2) }], ['retired', { status: 'retired' }], ['another id', { id: 'dec_' + hex(3) }],
])('settles a contradiction exactly when readiness does: %s', (_label, over) => {
  const doc = decide(syntheticEngagement()); Object.assign(doc.decisions[0], over);
  const open = deriveReadiness(doc, {}).stages.business_review_ready.findings.some(item => item.code === 'contradiction_open');
  expect(resolvedByDecision(doc, 'dec_' + hex(1))).toBe(!open);
});
