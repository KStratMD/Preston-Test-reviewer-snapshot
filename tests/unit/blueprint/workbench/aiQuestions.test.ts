import { createHash } from 'node:crypto';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { projectRecords, type ProjectionRequest } from '../../../../src/blueprint/workbench/aiProjection';
import { judgeAnswer, retrieveQuestion, type QuestionInput, type QuestionPassage } from '../../../../src/blueprint/workbench/aiQuestions';
import { questionHost } from './aiQuestionFixture';

const question = 'What evidence supports the requirements?';
const privateQuestion = ' Which private renewal does the evidence support? ';
const rankingText = [
  'The evidence supports the requirements.',
  'Evidence confirms the requirements.',
  'Evidence covers the requirements.',
];
const requirementIds = rankingText.map((_, index) => 'req_' + (index + 1).toString(16).padStart(16, '0'));
const privateId = 'risk_0000000000000001';
const d2: ProjectionRequest = { feature: 'qa', dataClasses: ['D2'], optIns: [] };

const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function engagement(text = 'Private imported evidence supports the requirements.') {
  const doc = createEngagement(defaultAuthoringDeps, {
    title: 'Engagement Q&A fixture', customerRef: 'Synthetic Q&A', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  rankingText.forEach((statement, index) => doc.scope.requirements.push({
    id: requirementIds[index], status: 'active', shareable: false, statement, kind: 'business', sourceResponseIds: [],
  }));
  doc.scope.risks.push({
    id: privateId, status: 'active', severity: 'medium', statement: text, legacy: { alias: 'Import', index: 0, refs: {} },
  });
  return doc;
}

function passage(occurrenceId: string, text = 'lead Approved source text. tail'): QuestionPassage {
  return {
    source: {
      occurrenceId, name: 'source.txt', format: 'txt', originalSha256: 'a'.repeat(64), extractionSha256: 'b'.repeat(64),
      memberPath: 'source.txt', archiveSha256: 'c'.repeat(64),
    },
    passageId: 't1',
    anchor: { kind: 'text', start: 10, end: 10 + text.length },
    text,
    start: 5,
    end: 26,
  };
}

const retrieve = (request: Partial<QuestionInput> = {}) => retrieveQuestion(projectRecords(engagement(), d2), {
  question, passages: [], allowPrivateQuestion: false, allowSourcePassages: false, ...request,
});

const support = { kind: 'record', type: 'requirement', handle: 'r01', field: 'statement' };
const reply = (sufficiency: string, citations: readonly unknown[]) => ({
  answer: 'The fixture records support the requirements.', citations, sufficiency,
});

describe('authorized question retrieval', () => {
  test('ranks authorized text deterministically with projection order for a tie and pins exact bytes', () => {
    const first = retrieve();
    expect(first.wire.records.map(record => record.fields.statement)).toEqual(rankingText);
    expect(first.bodyDigest).toBe(sha(JSON.stringify(first.wire)));
    expect(first.questionDigest).toBe(sha(question));
    expect(first.usedD3).toBe(false);
    expect(JSON.stringify(first.wire)).not.toContain(requirementIds[0]);
    const changed = retrieveQuestion(projectRecords(engagement('Alternate withheld sentinel with no overlap.'), d2), {
      question, passages: [], allowPrivateQuestion: false, allowSourcePassages: false,
    });
    expect(changed.wire).toEqual(first.wire);
    expect(changed.bodyDigest).toBe(first.bodyDigest);
  });

  test('treats unclassified free text as private and preserves the exact authorized question', () => {
    expect(() => retrieve({ question: privateQuestion })).toThrow('ai_request_refused');
    const accepted = retrieve({ question: privateQuestion, allowPrivateQuestion: true });
    expect(accepted.wire.question).toBe(privateQuestion);
    expect(accepted.questionDigest).toBe(sha(privateQuestion));
    expect(accepted.questionDigest).not.toBe(sha(privateQuestion.trim()));
    expect(accepted.usedD3).toBe(true);
  });

  test('accepts the exact text of an already authorized D2 question', () => {
    const doc = engagement();
    const known = 'Which evidence verifies these requirements?';
    doc.discovery.questions.push({ id: 'q_0000000000000001', status: 'active', questionId: 'q-fixture', text: known, applicability: 'applicable' });
    const projected = retrieveQuestion(projectRecords(doc, d2), {
      question: known, passages: [], allowPrivateQuestion: false, allowSourcePassages: false,
    });
    expect(projected.wire.question).toBe(known);
    expect(projected.usedD3).toBe(false);
  });

  test('leaves a D3 record outside the rank and request until the applicable opt-in is present', () => {
    const records = projectRecords(engagement(), { ...d2, dataClasses: ['D2', 'D3'], optIns: ['commercialFields'] });
    const privateProjection = retrieveQuestion(records, {
      question, passages: [], allowPrivateQuestion: true, allowSourcePassages: false,
    });
    expect(privateProjection.wire.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ fields: expect.objectContaining({ statement: expect.stringContaining('Private imported') }) }),
    ]));
    expect(privateProjection.usedD3).toBe(true);
    expect(JSON.stringify(privateProjection.wire)).not.toContain(privateId);
  });

  test('sends a selected nonblank passage slice without local source identity', () => {
    const selection = passage('593c0e77-2ec2-480b-b745-9c356452601e');
    expect(() => retrieve({ passages: [selection] })).toThrow('ai_request_refused');
    const projected = retrieve({ passages: [selection], allowSourcePassages: true });
    expect(projected.wire.passages).toEqual([{ handle: 'p01', start: 5, end: 26, text: 'Approved source text.' }]);
    expect(projected.usedD3).toBe(true);
    expect(JSON.stringify(projected.wire)).not.toMatch(/lead|tail|source\.txt|593c0e77/);
    expect(() => retrieve({ passages: [{ ...selection, text: ' '.repeat(31) }], allowSourcePassages: true }))
      .toThrow('ai_request_refused');
  });
});

describe('whole-answer support', () => {
  test.each(['supported', 'partial'])('rejects a mixed %s answer as a whole', sufficiency => {
    expect(judgeAnswer(retrieve(), reply(sufficiency, [support, { ...support, handle: 'r99' }])))
      .toMatchObject({ status: 'unsupported', citations: [], canAdd: false });
  });

  test.each<[string, readonly unknown[]]>([
    ['absent', []], ['unknown handle', [{ ...support, handle: 'r99' }]], ['wrong type', [{ ...support, type: 'risk' }]],
    ['status', [{ ...support, field: 'status' }]], ['unsent field', [{ ...support, field: 'coverageJustification' }]],
    ['ID', [{ ...support, field: 'id' }]], ['duplicate', [support, support]],
  ])('rejects %s citations', (_case, citations) => {
    expect(judgeAnswer(retrieve(), reply('supported', citations))).toMatchObject({ status: 'unsupported', canAdd: false });
  });

  test('binds field evidence to the locally typed record and keeps an insufficient answer read-only', () => {
    const projection = retrieve();
    expect(judgeAnswer(projection, reply('partial', [support]))).toMatchObject({
      status: 'partial', answer: 'The fixture records support the requirements.', questionDigest: sha(question), canAdd: true,
      citations: [{ kind: 'record', text: rankingText[0], recipe: { role: 'evidence', feature: 'qa', fields: ['statement'],
        ref: { type: 'requirement', id: requirementIds[0] } } }],
    });
    expect(judgeAnswer(projection, reply('insufficient_evidence', []))).toMatchObject({
      status: 'insufficient_evidence', citations: [], canAdd: false,
    });
  });

  test('resolves only the exact cited occurrence and range and retains the other tick as context', () => {
    const first = passage('593c0e77-2ec2-480b-b745-9c356452601e');
    const second = passage('21df16ad-2a88-40d2-944c-b95774a4561f');
    const projection = retrieve({ passages: [first, second], allowSourcePassages: true });
    const cite = { kind: 'passage', handle: 'p02', start: 5, end: 26 };
    const accepted = judgeAnswer(projection, reply('supported', [cite]));
    expect(accepted).toMatchObject({
      status: 'supported', canAdd: true,
      citations: [{ kind: 'passage', passage: { source: second.source, text: 'Approved source text.' } }],
      context: [{ source: first.source }],
    });
    expect(accepted.context[0]).not.toHaveProperty('text');
    expect(judgeAnswer(projection, reply('partial', [{ ...cite, start: 4 }])))
      .toMatchObject({ status: 'unsupported', canAdd: false });
  });
});

test('binds PEM confirmation to the exact record or question even with escaped newlines', async () => {
  const fence = '-'.repeat(5);
  const fakePem = [`${fence}BEGIN PRIVATE KEY${fence}`, 'QUJD'.repeat(12), `${fence}END PRIVATE KEY${fence}`].join('\n');
  const fixture = await questionHost(reply('supported', [support]));
  try {
    const doc = engagement();
    doc.scope.requirements[0].statement += '\n' + fakePem;
    const { ai } = await fixture.open(doc);
    const prompt = { question, passageIds: [], optIns: [] };
    const fromRecord = await ai('question/preview', prompt);
    expect(fromRecord.body).toMatchObject({ ok: false, code: 'confirm_false_positive', matches: [
      { origin: expect.stringContaining('/statement#'), category: 'pem_private_key' },
    ] });
    expect(fixture.sent).toHaveLength(0);
    const confirmed = await ai('question/preview', { ...prompt, confirmationHandle: fromRecord.body.confirmationHandle });
    expect(confirmed.body.preview.body).toContain('BEGIN PRIVATE KEY');
    const { handle, sha256: digest, body } = confirmed.body.preview;
    expect((await ai('question/dispatch', { handle, digest })).body.review.status).toBe('supported');
    expect(fixture.sent).toEqual([{ path: '/v1/chat/completions', bytes: body }]);
    const clean = await fixture.open(engagement());
    const escaped = await clean.ai('question/preview', {
      ...prompt, question: 'Review ' + fakePem.replaceAll('\n', '\\n'), optIns: ['commercialFields'],
    });
    expect(escaped.body).toMatchObject({ ok: false, code: 'confirm_false_positive', matches: [
      { origin: expect.stringContaining('question#'), category: 'pem_private_key' },
    ] });
    expect((await clean.ai('question/preview', {
      ...prompt, question: 'WORKBENCH-QUESTION-FIXTURE-KEY', optIns: ['commercialFields'],
    })).status).toBe(403);
    expect(fixture.sent).toHaveLength(1);
  } finally {
    await fixture.dispose();
  }
});

test('guarded Q&A sends the approved body to the generator alone and leaves readiness intact', async () => {
  const fixture = await questionHost(reply('supported', [support]));
  const { sent } = fixture;
  try {
    const { ai, live } = await fixture.open(engagement());
    const before = live.document;
    const checks = { map_0000000000000001: { coveredDesignDigest: '1'.repeat(64), goldenPassed: 0, goldenTotal: 1, issues: [], ok: false } };
    live.technicalChecks = checks;
    const denied = await ai('question/preview', { question: privateQuestion, passageIds: [], optIns: [] });
    expect(denied.status).toBe(403);
    expect((await ai('question/preview', { question, passageIds: ['593c0e77-2ec2-480b-b745-9c356452601e:t1'], optIns: ['sourcePassages'] })).status)
      .toBe(403);
    const ambiguous = 'Review sk-proj-' + 'TestABC123'.repeat(4);
    const challenge = await ai('question/preview', { question: ambiguous, passageIds: [], optIns: ['commercialFields'] });
    expect(challenge.body).toMatchObject({ ok: false, code: 'confirm_false_positive', confirmationHandle: expect.any(String) });
    expect((await ai('question/preview', {
      question: ambiguous + ' changed', passageIds: [], optIns: ['commercialFields'], confirmationHandle: challenge.body.confirmationHandle,
    })).status).toBe(403);
    const staged = await ai('question/preview', { question, passageIds: [], optIns: [] });
    expect(staged.status).toBe(200);
    expect(staged.body).toMatchObject({ ok: true, preview: { handle: expect.any(String), sha256: expect.any(String), body: expect.any(String) } });
    expect(JSON.stringify(staged.body)).not.toMatch(/screener|Private imported evidence|risk_0000/);
    expect(sent).toHaveLength(0);
    const { handle, sha256: digest, body } = staged.body.preview;
    expect((await ai('question/dispatch', { handle, digest: '0'.repeat(64) })).status).toBe(403);
    expect(sent).toHaveLength(0);
    const answer = await ai('question/dispatch', { handle, digest });
    expect(answer.body).toMatchObject({ ok: true, answerId: expect.any(String), review: { status: 'supported', questionDigest: sha(question) } });
    expect(sent).toEqual([{ path: '/v1/chat/completions', bytes: body }]);
    expect((await ai('question/dispatch', { handle, digest })).status).toBe(403);
    const activity = await ai('activity/download', {});
    const entries = Buffer.from(activity.body.data, 'base64').toString('utf8');
    expect(entries).not.toMatch(/screener|screening/);
    expect(live.document).toBe(before);
    expect(live.technicalChecks).toBe(checks);
    expect(live.document.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});
