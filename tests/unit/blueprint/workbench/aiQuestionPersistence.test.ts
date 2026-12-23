import { createHash, randomUUID } from 'node:crypto';
import { createAuthorityStore } from '../../../../src/blueprint/ai/authority';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import {
  decodeAttribution, decodeQuestionStatement, encodeAttribution, encodeConsent, encodeDiscoveryStatement, encodeQuestionStatement,
  substantiveDigest, type QuestionStatementV1,
} from '../../../../src/blueprint/workbench/aiEvidence';
import { lookupStatementCheck } from '../../../../src/blueprint/workbench/aiStatementChecks';
import { fixtureZip } from '../discovery/extraction/generatedParserFixtures';
import { T0 } from '../engagement/fixtures';
import { questionHost } from './aiQuestionFixture';

const question = 'What evidence supports the requirements?';
const requirementId = 'req_0000000000000001';
const recordCitation = { kind: 'record', handle: 'r01', type: 'requirement', field: 'statement' };
const reply = (sufficiency: 'supported' | 'partial' | 'insufficient_evidence', citations: readonly unknown[]) => ({
  answer: 'Confirm the source proof before review.', citations, sufficiency,
});

function engagement() {
  const doc = createEngagement(defaultAuthoringDeps, {
    title: 'Synthetic Q&A acceptance', customerRef: 'Synthetic', profile: 'business_only', responsibleStaffRole: 'Analyst',
  });
  doc.scope.requirements.push({ id: requirementId, status: 'active', kind: 'business', shareable: false,
    statement: 'The evidence supports the requirements.', sourceResponseIds: [] });
  return doc;
}

function reopen(doc: ReturnType<typeof engagement>) {
  const reopened = parseEngagementFile(serializeEngagement(doc, T0));
  if (!reopened.ok) throw new Error(reopened.errors.join(', '));
  return reopened.document;
}

type QuestionSession = Awaited<ReturnType<Awaited<ReturnType<typeof questionHost>>['open']>>;
type Preview = { handle: string; sha256: string; body: string };
async function prepare(session: QuestionSession, passageIds: readonly string[] = [], optIns: readonly string[] = []): Promise<Preview> {
  const result = await session.ai('question/preview', { question, passageIds, optIns });
  expect(result).toMatchObject({ status: 200, body: { ok: true, preview: { handle: expect.any(String), sha256: expect.any(String) } } });
  return result.body.preview;
}

function dispatch(session: QuestionSession, preview: Preview) {
  return session.ai('question/dispatch', { handle: preview.handle, digest: preview.sha256 });
}

const followUp = (answerId: string, text = 'Review the cited evidence with the operations team.') => ({ answerId, text });

test.each(['supported', 'partial'] as const)('an entire mixed %s answer cannot produce a follow-up', async sufficiency => {
  const fixture = await questionHost(reply(sufficiency, [recordCitation, { ...recordCitation, handle: 'r99' }]));
  try {
    const session = await fixture.open(engagement());
    const before = session.live.document;
    const result = await dispatch(session, await prepare(session));
    expect(result.body).toMatchObject({ ok: true, answerId: expect.any(String), review: { status: 'unsupported' } });
    expect((await session.ai('question/follow-up/preview', followUp(result.body.answerId))).status).toBe(403);
    expect((await session.ai('selection/commit', { handle: randomUUID() })).status).toBe(403);
    expect(session.live.document).toBe(before);
    expect(session.live.document.revision).toEqual(before.revision);
    expect(session.live.document.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('keeps or dismisses only a current session answer and rejects extra client review fields', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  try {
    const session = await fixture.open(engagement());
    const other = await fixture.open(engagement());
    const before = session.live.document;
    const { body } = await dispatch(session, await prepare(session));
    const answerId = body.answerId as string;
    for (const route of ['question/keep', 'question/dismiss', 'question/follow-up/preview']) {
      const command = route.endsWith('/preview') ? followUp(answerId) : { answerId };
      expect((await other.ai(route, command)).status).toBe(403);
      expect((await session.ai(route, { ...command, review: body.review })).status).toBe(403);
    }
    expect(await session.ai('question/keep', { answerId })).toMatchObject({ status: 200, body: { ok: true } });
    expect(session.live.document).toBe(before);
    expect(await session.ai('question/dismiss', { answerId })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await session.ai('question/follow-up/preview', followUp(answerId))).status).toBe(403);
    expect(session.live.document).toBe(before);
  } finally {
    await fixture.dispose();
  }
});

test('keeps only a cited identical passage as support after reopening and reports changed record citations', async () => {
  const quote = 'Synthetic extracts share the same text.';
  const fixture = await questionHost(null);
  try {
    const session = await fixture.open(engagement());
    const other = await fixture.open(engagement());
    const before = session.live.document;
    const checks = { map_0000000000000001: {
      coveredDesignDigest: 'f'.repeat(64), goldenPassed: 0, goldenTotal: 1, issues: ['Stale synthetic check'], ok: false,
    } };
    session.live.technicalChecks = checks;
    for (const owner of [session, session, other]) {
      expect(await owner.upload('source.txt', quote)).toMatchObject({ status: 200, body: { accepted: 1 } });
    }
    const list = await session.ai('question/passages', {});
    const sources = list.body.sources as { occurrenceId: string }[];
    const otherSource = (await other.ai('question/passages', {})).body.sources[0].occurrenceId as string;
    expect(sources).toHaveLength(2);
    const selected: string[] = [];
    for (const source of sources) {
      const { body } = await session.ai('question/passages', { occurrenceId: source.occurrenceId, offset: 0 });
      expect(body.passages[0].text).toBe(quote);
      selected.push(body.passages[0].id as string);
    }
    const foreign = (await other.ai('question/passages', { occurrenceId: otherSource, offset: 0 })).body.passages[0].id;
    expect((await session.ai('question/preview', { question, passageIds: [foreign], optIns: ['sourcePassages'] })).status).toBe(403);
    fixture.setReply(reply('supported', [recordCitation, { kind: 'passage', handle: 'p02', start: 0, end: quote.length }]));
    const { body: output } = await dispatch(session, await prepare(session, selected, ['sourcePassages']));
    const preview = await session.ai('question/follow-up/preview', followUp(output.answerId));
    expect(preview).toMatchObject({ status: 200, body: { ok: true, handle: expect.any(String), draft: { text: followUp('').text } } });
    const evidence = preview.body.evidence;
    expect(evidence).toMatchObject({
      target: { type: 'follow_up', id: expect.stringMatching(/^fu_/) },
      generator: { kind: 'openai_compatible', requestedModel: 'synthetic-question-model', match: 'matched' },
      consent: { id: expect.any(String), authorizer: 'Analyst', basis: 'Synthetic Q&A', usedD3: true },
      citations: [
        { kind: 'record', ref: { type: 'requirement', id: requirementId }, fields: ['statement'] },
        { kind: 'passage', source: { name: 'source.txt', occurrenceId: sources[1].occurrenceId }, quote, start: 0, end: quote.length },
      ],
      context: [{ source: { name: 'source.txt', occurrenceId: sources[0].occurrenceId }, start: 0, end: quote.length }],
    });
    expect(evidence.context[0]).not.toHaveProperty('quote');
    expect(evidence.context[0]).not.toHaveProperty('text');
    expect(session.live.document).toBe(before);
    const commit = { handle: preview.body.handle };
    expect(await session.ai('selection/commit', commit)).toMatchObject({ status: 200, body: { revision: before.revision.number + 1 } });
    expect((await session.ai('selection/commit', commit)).status).toBe(403);
    expect(session.live.technicalChecks).toEqual(checks);

    const saved = reopen(session.live.document);
    expect(saved.discovery.followUps).toHaveLength(1);
    const row = saved.evidence.find(item => item.sourceRef?.startsWith('blueprint-ai-attribution:v1:qa'));
    if (!row) throw new Error('Expected a recorded Q&A attribution');
    expect(decodeAttribution(row)).toMatchObject({ feature: 'qa', target: { type: 'follow_up' }, usedD3: true, screener: null });
    expect(decodeAttribution(row)).toMatchObject({ target: evidence.target, consentId: evidence.consent.id });
    const statement = decodeQuestionStatement(row.statement);
    expect(statement.questionDigest).toBe(createHash('sha256').update(question).digest('hex'));
    expect(statement.passages).toEqual([expect.objectContaining({ source: expect.objectContaining({ occurrenceId: sources[1].occurrenceId }), quote })]);
    expect(statement.context).toEqual([expect.objectContaining({ source: expect.objectContaining({ occurrenceId: sources[0].occurrenceId }) })]);
    expect(statement.context[0]).not.toHaveProperty('quote');
    expect(statement.passages[0].source.originalSha256).toBe(statement.context[0].source.originalSha256);
    expect(statement.passages[0].source.extractionSha256).toBe(statement.context[0].source.extractionSha256);
    expect(statement.passages[0].anchor).toEqual(statement.context[0].anchor);

    const verify = lookupStatementCheck('qa', 1);
    if (!verify) throw new Error('Q&A checker must be registered');
    expect(verify(saved, row)).toEqual([]);
    const changed = structuredClone(saved);
    changed.scope.requirements[0].statement = 'Different source text.';
    expect(verify(changed, row)).toEqual([{ kind: 'citation_changed', source: { type: 'requirement', id: requirementId } }]);
    changed.scope.requirements.length = 0;
    expect(verify(changed, row)).toEqual([{ kind: 'citation_missing', source: { type: 'requirement', id: requirementId } }]);
    expect(() => verify(saved, { ...row, statement: row.statement + ':surplus' })).toThrow('invalid_evidence');
  } finally {
    await fixture.dispose();
  }
});

test('marks only the changed citation on a reopened record with two cited fields', async () => {
  const doc = engagement();
  doc.scope.requirements[0].coverageJustification = 'Synthetic coverage rationale.';
  const fixture = await questionHost(reply('supported', [recordCitation, { ...recordCitation, field: 'coverageJustification' }]));
  try {
    const session = await fixture.open(doc);
    const { body: answer } = await dispatch(session, await prepare(session, [], ['commercialFields']));
    const preview = await session.ai('question/follow-up/preview', followUp(answer.answerId));
    expect(preview.status).toBe(200);
    expect((await session.ai('selection/commit', { handle: preview.body.handle })).status).toBe(200);
    const edited = structuredClone(session.live.document);
    edited.scope.requirements[0].coverageJustification = 'Updated synthetic rationale.';
    const opened = await fixture.open(edited);
    const [unchanged, changed] = (await opened.inspect()).aiQuestionAttributions[0].citations;
    expect(unchanged.fields).toEqual(['statement']);
    expect(unchanged).not.toHaveProperty('warning');
    expect(changed).toMatchObject({ fields: ['coverageJustification'], warning: 'Cited requirement ' + requirementId + ' has changed' });
    edited.scope.requirements.length = 0;
    const missing = await fixture.open(edited);
    const warnings = (await missing.inspect()).aiQuestionAttributions[0].citations;
    expect(warnings).toHaveLength(2);
    expect(warnings.every((citation: { warning?: string }) => citation.warning === 'Cited requirement ' + requirementId + ' is missing')).toBe(true);
  } finally {
    await fixture.dispose();
  }
});

test('a changed document or removed passage authority refuses the pending follow-up commit atomically', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  try {
    const session = await fixture.open(engagement());
    expect((await session.upload('note.txt', 'Synthetic note.')).status).toBe(200);
    const list = await session.ai('question/passages', {});
    const occurrenceId = list.body.sources[0].occurrenceId;
    const page = await session.ai('question/passages', { occurrenceId, offset: 0 });
    const { body } = await dispatch(session, await prepare(session, [page.body.passages[0].id], ['sourcePassages']));
    const staged = await session.ai('question/follow-up/preview', followUp(body.answerId));
    expect(staged.status).toBe(200);
    await session.grant(['commercialFields']);
    const before = session.live.document;
    expect((await session.ai('selection/commit', { handle: staged.body.handle })).status).toBe(403);
    expect(session.live.document).toBe(before);

    const { body: again } = await dispatch(session, await prepare(session));
    const preview = await session.ai('question/follow-up/preview', followUp(again.answerId));
    expect(preview.status).toBe(200);
    const changed = structuredClone(before);
    changed.scope.requirements[0].statement = 'Concurrent replacement of the evidence.';
    session.live.document = changed;
    expect((await session.ai('selection/commit', { handle: preview.body.handle })).status).toBe(403);
    expect(session.live.document).toBe(changed);
    expect(changed.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('rejects an old answer and an in-flight reply after document replacement in the same session', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  try {
    const session = await fixture.open(engagement());
    const first = await dispatch(session, await prepare(session));
    expect(await session.ai('question/keep', { answerId: first.body.answerId })).toMatchObject({ status: 200 });
    let begun!: () => void;
    const entered = new Promise<void>(resolve => { begun = resolve; });
    fixture.delayReply(async () => { begun(); await wait; });
    const pending = dispatch(session, await prepare(session));
    await Promise.race([entered, pending.then(() => { throw new Error('Expected a pending generator reply'); })]);
    const replacement = structuredClone(session.live.document);
    replacement.context.title = 'Same engagement, replaced draft';
    await session.replace(replacement);
    release();
    expect((await pending).status).toBe(403);
    await session.grant();
    expect((await session.ai('question/follow-up/preview', followUp(first.body.answerId))).status).toBe(403);
    expect(session.live.document.evidence).toHaveLength(0);
  } finally {
    release();
    await fixture.dispose();
  }
});

test('discards stale answers without letting old drafts exhaust the Keep limit', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  try {
    const session = await fixture.open(engagement());
    const first = await dispatch(session, await prepare(session));
    expect((await session.ai('question/keep', { answerId: first.body.answerId })).status).toBe(200);
    expect((await session.revisionAction('edit', { edit: { op: 'set_context', patch: { title: 'Updated first draft' } } })).status).toBe(200);
    expect((await session.ai('question/follow-up/preview', followUp(first.body.answerId))).status).toBe(403);
    const other = await fixture.open(engagement());
    expect((await other.ai('question/dismiss', { answerId: first.body.answerId })).status).toBe(403);
    expect((await session.ai('question/dismiss', { answerId: first.body.answerId })).status).toBe(200);
    for (let index = 0; index < 9; index++) {
      const next = await dispatch(session, await prepare(session));
      expect((await session.ai('question/keep', { answerId: next.body.answerId })).status).toBe(200);
      expect((await session.revisionAction('edit', { edit: { op: 'set_context', patch: { title: 'Revised draft ' + index } } })).status).toBe(200);
    }
    expect(session.live.document.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('received answers remain reviewable after the send deadline while the session stays current', async () => {
  let now = Date.now();
  const fixture = await questionHost(reply('supported', [recordCitation]), () => now);
  try {
    const session = await fixture.open(engagement());
    const answer = await dispatch(session, await prepare(session));
    expect(answer.status).toBe(200);
    now += A7_LIMITS.request.wallTimeMs + 1;
    const { answerId } = answer.body;
    expect((await session.ai('question/follow-up/preview', followUp(answerId))).status).toBe(200);
    expect((await session.ai('question/keep', { answerId })).status).toBe(200);
    expect((await session.ai('question/dismiss', { answerId })).status).toBe(200);
  } finally {
    await fixture.dispose();
  }
});

test('expires each reviewed follow-up receipt independently of the kept answer', async () => {
  let now = Date.now();
  const fixture = await questionHost(reply('supported', [recordCitation]), () => now);
  try {
    const session = await fixture.open(engagement());
    const original = session.live.document;
    const { body } = await dispatch(session, await prepare(session));
    const { answerId } = body;
    expect((await session.ai('question/keep', { answerId })).status).toBe(200);
    const first = await session.ai('question/follow-up/preview', followUp(answerId));
    expect(first.status).toBe(200);
    now += A7_LIMITS.request.wallTimeMs;
    const expired = { handle: first.body.handle };
    expect((await session.ai('selection/commit', expired)).status).toBe(403);
    expect((await session.ai('selection/commit', expired)).status).toBe(403);
    expect(session.live.document).toBe(original);
    const fresh = await session.ai('question/follow-up/preview', followUp(answerId));
    expect(fresh.status).toBe(200);
    expect(fresh.body.handle).not.toBe(first.body.handle);
    now += A7_LIMITS.request.wallTimeMs - 1;
    expect((await session.ai('selection/commit', { handle: fresh.body.handle })).status).toBe(200);
    expect(session.live.document.discovery.followUps).toHaveLength(1);
  } finally {
    await fixture.dispose();
  }
});

test('a refused new question leaves the current answer and its reviewed follow-up intact', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  try {
    const session = await fixture.open(engagement(), ['sourcePassages']);
    const { body } = await dispatch(session, await prepare(session));
    const selection = await session.ai('question/follow-up/preview', followUp(body.answerId));
    expect(selection.status).toBe(200);
    expect((await session.ai('question/preview', { question, passageIds: [], optIns: ['commercialFields'] })).status).toBe(403);
    expect(fixture.sent).toHaveLength(1);
    expect((await session.ai('question/keep', { answerId: body.answerId })).status).toBe(200);
    expect((await session.ai('selection/commit', { handle: selection.body.handle })).status).toBe(200);
  } finally {
    await fixture.dispose();
  }
});

test('removing staged sources frees only the Keep slots backed by those sources', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  const sourceText = 'Synthetic removable evidence.';
  try {
    const session = await fixture.open(engagement());
    const { body: retained } = await dispatch(session, await prepare(session));
    expect((await session.ai('question/keep', { answerId: retained.answerId })).status).toBe(200);
    fixture.setReply(reply('supported', [{ kind: 'passage', handle: 'p01', start: 0, end: sourceText.length }]));
    for (let index = 0; index < 9; index++) {
      const upload = await session.upload('removable.txt', sourceText);
      expect(upload.status).toBe(200);
      const sources = (await session.ai('question/passages', {})).body.sources;
      const page = await session.ai('question/passages', { occurrenceId: sources[0].occurrenceId, offset: 0 });
      const { body } = await dispatch(session, await prepare(session, [page.body.passages[0].id], ['sourcePassages']));
      expect((await session.ai('question/keep', { answerId: body.answerId })).status).toBe(200);
      expect((await session.ai('uploads/remove', { uploadId: upload.body.uploadId })).status).toBe(200);
      expect((await session.ai('question/follow-up/preview', followUp(body.answerId))).status).toBe(403);
    }
    expect((await session.ai('question/follow-up/preview', followUp(retained.answerId))).status).toBe(200);
  } finally {
    await fixture.dispose();
  }
});

test('a withheld-only citation does not authorize a follow-up', async () => {
  const doc = engagement();
  doc.scope.requirements.length = 0;
  const privateText = 'Private imported risk evidence';
  doc.scope.risks.push({ id: 'risk_0000000000000001', status: 'active', severity: 'medium', statement: privateText,
    legacy: { alias: 'Private imported risk', index: 0, refs: {} } });
  const fixture = await questionHost(reply('supported', [{ ...recordCitation, type: 'risk' }]));
  try {
    const session = await fixture.open(doc);
    const preview = await prepare(session);
    expect(previewRecords(preview)).toEqual([]);
    const { body } = await dispatch(session, preview);
    expect(body.review).toMatchObject({ status: 'unsupported', canAdd: false });
    expect((await session.ai('question/follow-up/preview', followUp(body.answerId))).status).toBe(403);
    expect(session.live.document.discovery.followUps).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('reads an answer with oversized citations without offering unsupported persistence', async () => {
  const fixture = await questionHost(reply('supported', ['p01', 'p02', 'p03'].map(handle => ({
    kind: 'passage', handle, start: 0, end: 7000,
  }))));
  try {
    const session = await fixture.open(engagement());
    const content = ['a', 'b', 'c'].map(value => value.repeat(7000)).join('\n\n');
    expect((await session.upload('large.txt', content)).status).toBe(200);
    const sources = (await session.ai('question/passages', {})).body.sources;
    const passages = (await session.ai('question/passages', { occurrenceId: sources[0].occurrenceId, offset: 0 })).body.passages;
    expect(passages).toHaveLength(3);
    const preview = await prepare(session, passages.map((item: { id: string }) => item.id), ['sourcePassages']);
    const { body } = await dispatch(session, preview);
    expect(body.review).toMatchObject({ status: 'supported', canAdd: false, followUpUnavailable: 'evidence_too_large' });
    expect((await session.ai('question/keep', { answerId: body.answerId })).status).toBe(200);
    expect((await session.ai('question/follow-up/preview', followUp(body.answerId))).status).toBe(403);
    expect((await session.ai('question/dismiss', { answerId: body.answerId })).status).toBe(200);
    expect(session.live.document.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('keeps a supported answer reviewable when an admitted archive member has an unsafe saved display name', async () => {
  const text = 'The archived evidence supports this requirement.';
  const fixture = await questionHost(reply('supported', [{ kind: 'passage', handle: 'p01', start: 0, end: text.length }]));
  try {
    const session = await fixture.open(engagement());
    expect(await session.upload('notes.zip', fixtureZip({ 'notes/format\u200bonly.txt': text })))
      .toMatchObject({ status: 200, body: { accepted: 1 } });
    const sources = (await session.ai('question/passages', {})).body.sources;
    const page = await session.ai('question/passages', { occurrenceId: sources[0].occurrenceId, offset: 0 });
    const preview = await prepare(session, [page.body.passages[0].id], ['sourcePassages']);
    const result = await dispatch(session, preview);
    expect(result).toMatchObject({ status: 200, body: { review: { status: 'supported', canAdd: false, followUpUnavailable: 'evidence_unavailable' } } });
    expect((await session.ai('question/follow-up/preview', followUp(result.body.answerId))).status).toBe(403);
    expect(session.live.document.evidence).toHaveLength(0);
  } finally {
    await fixture.dispose();
  }
});

test('repairs Q&A notes and visibility without altering either historical baseline', async () => {
  const fixture = await questionHost(reply('supported', [recordCitation]));
  try {
    const session = await fixture.open(engagement());
    const { body } = await dispatch(session, await prepare(session));
    const pending = await session.ai('question/follow-up/preview', followUp(body.answerId));
    expect((await session.ai('selection/commit', { handle: pending.body.handle })).status).toBe(200);
    const good = createBaseline(session.live.document, defaultAuthoringDeps);
    if (!good.ok) throw new Error('Unable to freeze the consistent Q&A baseline');
    const stale = structuredClone(good.document);
    stale.discovery.followUps[0].text = 'Target edited by an older Workbench.';
    stale.scope.requirements[0].statement = 'Citation edited too.';
    const attribution = stale.evidence.find(row => row.sourceRef?.startsWith('blueprint-ai-attribution:v1:qa'));
    if (!attribution) throw new Error('Expected Q&A attribution');
    attribution.status = 'retired';
    attribution.retiredReason = 'Older editor retired the evidence';
    const unsafe = createBaseline(stale, defaultAuthoringDeps);
    if (!unsafe.ok) throw new Error('Unable to construct the older unsafe snapshot');
    const opened = await fixture.open(unsafe.document);
    const exportBaseline = (baselineId: string) => opened.revisionAction('packages', { baselineId, audience: 'internal_full' });
    expect(await exportBaseline(good.baseline.id)).toMatchObject({ status: 200, body: { ok: true } });
    expect(await exportBaseline(unsafe.baseline.id)).toMatchObject({ status: 422, body: { error: 'ai_evidence_visibility_required' } });
    expect(await opened.revisionAction('baseline')).toMatchObject({ status: 422, body: { error: 'ai_evidence_visibility_required' } });
    const attributionId = attribution.id;
    async function repair(mode: 'repair_notes' | 'restore_visibility') {
      const preview = await opened.ai('repairs/preview', {
        mode, attributions: [{ type: 'evidence', id: attributionId }], revision: opened.live.document.revision.number,
      });
      expect(preview.status).toBe(200);
      expect((await opened.ai('repairs/commit', { handle: preview.body.handle })).status).toBe(200);
      return opened.live.document.evidence.find(row => row.id === attributionId);
    }
    const notes = await repair('repair_notes');
    expect(notes?.status).toBe('retired');
    expect(notes?.limitations).toContain('Supports an earlier version of the target record');
    expect(notes?.limitations).toContain('Cited requirement ' + requirementId + ' has changed');
    expect((await opened.revisionAction('baseline')).status).toBe(422);
    const visible = await repair('restore_visibility');
    expect(visible).toMatchObject({ id: attribution.id, status: 'active', limitations: notes?.limitations, statement: attribution.statement });
    expect((await opened.revisionAction('baseline')).status).toBe(200);
    expect((await exportBaseline(good.baseline.id)).status).toBe(200);
    expect((await exportBaseline(unsafe.baseline.id)).status).toBe(422);
    expect(opened.live.document.history.baselines.slice(0, 2)).toEqual(unsafe.document.history.baselines);
  } finally {
    await fixture.dispose();
  }
});

function engagementWithAcceptedQuote() {
  const doc = engagement();
  const questionId = 'q_0000000000000001';
  const responseId = 'resp_0000000000000001';
  const quote = 'Accepted quoted evidence supports the requirements.';
  doc.discovery.questions.push({ id: questionId, status: 'active', questionId: 'synthetic-source', text: 'What did the operator report?',
    applicability: 'applicable' });
  doc.discovery.responses.push({
    id: responseId, status: 'active', questionId, respondentRole: 'Analyst', respondentRef: 'Synthetic interview',
    recordedByRole: 'Reviewer', recordedAt: T0, text: 'Confidential source evidence supports the requirements.',
    evidenceLabel: 'reported', sourceRef: 'Synthetic source',
  });
  const target = { type: 'response' as const, id: responseId };
  const acceptedDigest = substantiveDigest(doc, target);
  if (!acceptedDigest) throw new Error('Missing synthetic response');
  const destination = canonicalDestination({ role: 'generator', kind: 'openai_compatible',
    canonicalBaseUrl: 'http://127.0.0.1:48881/v1', requestedModel: 'synthetic-earlier-model' });
  const consent = createAuthorityStore().authorize({
    authorizer: 'Analyst', basis: 'Synthetic previous discovery', features: [
      { feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] },
    ], recipients: [{
      binding: { role: 'generator', destination, generation: 1 }, nonForwardingConfirmed: true,
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    }],
  }, { app: 'workbench', sessionId: 'previous-synthetic-session', engagementId: doc.engagementId, epoch: 0,
    replacementGeneration: 0, revision: doc.revision.number });
  const source = { id: 's01', occurrenceId: randomUUID(), name: 'interview.txt', format: 'txt',
    originalSha256: '1'.repeat(64), extractionSha256: '2'.repeat(64) };
  const statement = encodeDiscoveryStatement({ version: 1, usedD3: true, manifestDigest: 'a'.repeat(64),
    kind: 'response', proposalId: 'p01', reviewerRole: 'Reviewer', edited: false, sources: [source],
    citations: [{ sourceIndex: 0, quote, ref: { sourceId: source.id, originalSha256: source.originalSha256,
      extractionSha256: source.extractionSha256, anchor: { kind: 'text', start: 0, end: quote.length } } }],
  });
  doc.evidence.push(
    { ...encodeConsent(consent), id: 'ev_0000000000000001', status: 'active', observedAt: T0, environment: 'operator workbench' },
    { ...encodeAttribution({ feature: 'discovery', statementVersion: 1, label: 'reported', usedD3: true, statement,
      target, acceptedDigest, requestDigest: 'a'.repeat(64), consentId: consent.id, screener: null,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: destination.canonicalBaseUrl,
        requestedModel: destination.requestedModel, match: 'matched' } }),
      id: 'ev_0000000000000002', status: 'active', observedAt: T0, environment: 'operator workbench' },
  );
  return { doc, quote };
}

function previewRecords(preview: Preview): { handle: string; type: string; quotes: string[] }[] {
  const wire = JSON.parse(preview.body);
  const content = wire.messages.find((row: { role: string }) => row.role === 'user').content;
  const block = typeof content === 'string' ? content : content[0].text;
  return JSON.parse(JSON.parse(block).text).records;
}

test('retains D3 boundaries for accepted quotes and a follow-up after reopening', async () => {
  const { doc, quote } = engagementWithAcceptedQuote();
  const fixture = await questionHost(null);
  try {
    const session = await fixture.open(doc, ['commercialFields', 'acceptedQuotes', 'sourcePassages']);
    const noOptIns = await prepare(session);
    expect(noOptIns.body).not.toContain(quote);
    expect(noOptIns.body).not.toContain(doc.discovery.responses[0].text);

    const optIns = ['commercialFields', 'acceptedQuotes', 'sourcePassages'] as const;
    const sourceText = 'Selected supplemental evidence.';
    expect((await session.upload('supplement.txt', sourceText)).status).toBe(200);
    const sourceId = (await session.ai('question/passages', {})).body.sources[0].occurrenceId;
    const passageIds = [(await session.ai('question/passages', { occurrenceId: sourceId, offset: 0 })).body.passages[0].id as string];
    for (const absent of optIns) {
      const reducedGrant = optIns.filter(option => option !== absent);
      await session.grant(reducedGrant);
      const command = { question, passageIds: absent === 'sourcePassages' ? passageIds : [], optIns: [absent] };
      const sentBeforePreview = fixture.sent.length;
      expect((await session.ai('question/preview', command)).status).toBe(403);
      expect(fixture.sent).toHaveLength(sentBeforePreview);
      expect(session.live.document.evidence).toEqual(doc.evidence);
      await session.grant([...optIns]);
      const allowed = await session.ai('question/preview', command);
      expect(allowed).toMatchObject({ status: 200, body: { ok: true, usedD3: true } });
      const preview: Preview = allowed.body.preview;
      expect(preview.body).toContain(absent === 'acceptedQuotes' ? quote
        : absent === 'commercialFields' ? doc.discovery.responses[0].text : sourceText);
      let citation: Record<string, unknown>;
      if (absent === 'sourcePassages') {
        citation = { kind: 'passage', handle: 'p01', start: 0, end: sourceText.length };
      } else {
        const record = previewRecords(preview).find(entry => entry.type === 'response');
        if (!record) throw new Error('Expected a projected response');
        citation = { kind: 'record', handle: record.handle, type: 'response',
          ...(absent === 'acceptedQuotes' ? { quoteIndex: 0 } : { field: 'text' }) };
      }
      fixture.setReply(reply('supported', [citation]));
      const returned = await dispatch(session, preview);
      expect(returned).toMatchObject({ status: 200, body: { review: { status: 'supported', canAdd: true } } });
      const input = followUp(returned.body.answerId);
      const selection = await session.ai('question/follow-up/preview', input);
      expect(selection.status).toBe(200);
      const original = session.live.document;
      await session.grant(reducedGrant);
      expect((await session.ai('question/follow-up/preview', input)).status).toBe(403);
      expect((await session.ai('selection/commit', { handle: selection.body.handle })).status).toBe(403);
      expect(session.live.document).toBe(original);
    }

    await session.grant([...optIns]);
    const opted = await prepare(session, [], ['acceptedQuotes']);
    const record = previewRecords(opted).find(entry => entry.type === 'response');
    if (!record) throw new Error('Expected a projected response quote');
    expect(record.quotes).toEqual([quote]);
    expect(opted.body).not.toContain(doc.discovery.responses[0].text);
    fixture.setReply(reply('supported', [{ kind: 'record', handle: record.handle, type: 'response', quoteIndex: 0 }]));
    const { body } = await dispatch(session, opted);
    const operator = 'Review the evidence that supports the requirements.';
    const chosen = await session.ai('question/follow-up/preview', followUp(body.answerId, operator));
    expect(chosen.status).toBe(200);
    expect((await session.ai('selection/commit', { handle: chosen.body.handle })).status).toBe(200);
    const saved = reopen(session.live.document);
    const attribution = saved.evidence.find(row => row.sourceRef?.startsWith('blueprint-ai-attribution:v1:qa'));
    if (!attribution) throw new Error('Q&A follow-up attribution is missing');
    expect(decodeQuestionStatement(attribution.statement).citations).toMatchObject([{
      feature: 'qa', role: 'evidence', quote: { attributionId: 'ev_0000000000000002', quoteIndex: 0 },
    }]);
    const opened = await fixture.open(saved, ['commercialFields', 'acceptedQuotes']);
    const off = await prepare(opened);
    expect(off.body).not.toContain(quote);
    expect(off.body).not.toContain(operator);
    const on = await prepare(opened, [], ['commercialFields', 'acceptedQuotes']);
    expect(on.body).toContain(quote);
    expect(on.body).toContain(operator);
  } finally {
    await fixture.dispose();
  }
});

test('the saved passage layout distinguishes strict context identity from support text', () => {
  const identity = {
    source: { occurrenceId: '593c0e77-2ec2-480b-b745-9c356452601e', name: 'source.txt', format: 'txt' as const,
      originalSha256: 'a'.repeat(64), extractionSha256: 'b'.repeat(64), archiveSha256: 'c'.repeat(64), memberPath: 'nested/source.txt' },
    passageId: 't1', anchor: { kind: 'text' as const, start: 0, end: 10 }, start: 0, end: 10,
  };
  const proof = { ...identity, quote: 'Exact text' };
  const value: QuestionStatementV1 = { version: 1, usedD3: true, requestDigest: 'e'.repeat(64), sufficiency: 'supported',
    questionDigest: 'f'.repeat(64), citations: [], passages: [proof], context: [
      { ...identity, source: { ...identity.source, occurrenceId: '21df16ad-2a88-40d2-944c-b95774a4561f' } },
    ] };
  expect(decodeQuestionStatement(encodeQuestionStatement(value))).toEqual(value);
  expect(() => encodeQuestionStatement({ ...value, context: [proof] })).toThrow('invalid_evidence');
  expect(() => encodeQuestionStatement({ ...value, context: [identity] })).toThrow('invalid_evidence');
  expect(() => encodeQuestionStatement({ ...value, usedD3: false })).toThrow('invalid_evidence');
  expect(() => encodeQuestionStatement({ ...value, passages: [{ ...proof, quote: 'changed range' }] })).toThrow('invalid_evidence');
});
