import { createHash } from 'node:crypto';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { T0 } from '../engagement/fixtures';

interface Opened {
  document: EngagementDocument;
  snapshot: unknown;
  session: { sessionId: string };
  releaseGuard: string;
  mutationEpoch: number;
}
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
  const store = new SessionStore(() => 1_000_000);
  const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
  const api = createWorkbenchApi({ store, runner, authoring: { newId: (prefix: string) => prefix + '_00000001', now: () => T0 }, now: () => T0 });
  const start = (body: Record<string, unknown>) => api.handle({ method: 'POST', path: '/api/workbench/sessions', body });
  const reopen = (raw: string) => start({ fileBase64: Buffer.from(raw).toString('base64') });
  const opened = (await start({ example: 'northwind' })).body as Opened;
  const sessionId = opened.session.sessionId;
  const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as Opened;
  const request = async (path: string, patch: Record<string, unknown> = {}) => {
    const now = await view();
    return api.handle({ method: 'POST', path: '/api/workbench/session/' + path, sessionId, mutationEpoch: now.mutationEpoch,
      body: { expectedSnapshot: now.snapshot, ...('confirm' in patch ? { expectedRelease: now.releaseGuard } : {}), ...patch } });
  };
  const queue = await request('agenda/queue', { expectedRevision: opened.document.revision.number });
  const key = (queue.body as {items: { key: string }[]}).items[0].key;
  const privateDates = [{ key, due: '2041-07-16', lastContact: '2038-05-03' }];
  const file = async () => {
    const result = await request('save', { privateDates });
    expect(result.status).toBe(200);
    return (result.body as {file: {bytes: string; name: string; digest: string; revision: number; saveId: string}}).file;
  };
  return { opened, reopen, view, request, privateDates, file, store };
}
test('the stored receipt covers the whole private file while the engagement and its ordinary serialization stay unchanged', async () => {
  const { file, opened, view, request, reopen, privateDates } = await fixture();
  const { bytes, name, digest, revision, saveId } = await file();
  expect(digest).toBe(hash(bytes));
  expect(name).toMatch(/\.squire-workbench\.private\.json$/);
  const saved = JSON.parse(bytes);
  expect(saved.engagementJson).toBe(serializeEngagement(opened.document, T0));
  expect(parseEngagementFile(saved.engagementJson).ok).toBe(true);
  expect(parseEngagementFile(bytes).ok).toBe(false);
  expect(JSON.parse(saved.agendaJson).dates).toEqual(privateDates);
  const current = await view();
  expect(current.document).toEqual(opened.document);
  expect(await request('save', { confirm: { revision, digest: hash(saved.engagementJson), saveId } }))
    .toMatchObject({ status: 409, body: { error: 'stale_save' } });
  expect((await request('save', { confirm: { revision, digest, saveId } })).status).toBe(200);
  const second = await reopen(bytes);
  expect(second.status).toBe(200);
  expect(second.body).toMatchObject({ privateDates, document: JSON.parse(saved.engagementJson) });
  const plain = await request('save');
  expect(plain.status).toBe(200);
  expect((plain.body as {file: {bytes: string}}).file.bytes).toBe(saved.engagementJson);
});

test('invalid dates, stale keys, duplicate keys and recipient wording cannot be included or start a pending save', async () => {
  const { request, privateDates: [date], file } = await fixture();
  for (const privateDates of [[], [date, date], [{...date, recipient: 'not a date'}], [{...date, due: '2041-02-29'}],
    [{key: date.key}], [{ ...date, key: 'question:q_ffffffff' }]]) {
    expect((await request('save', { privateDates })).status).toBe(422);
  }
  await file();
});

test('open refuses corrupt or mismatched dates even with an intact engagement and never allocates a partial session', async () => {
  const { reopen, file, store } = await fixture();
  const { bytes } = await file();
  const raw = JSON.parse(bytes);
  const agenda = JSON.parse(raw.agendaJson);
  const change = (patch: Record<string, unknown>) => {
    const agendaJson = JSON.stringify({ ...agenda, ...patch });
    return JSON.stringify({ ...raw, agendaJson, checksum: hash(JSON.stringify([raw.engagementJson, agendaJson])) });
  };
  for (const damaged of [bytes.replace('2041-07-16', '2041-07-17'), bytes.replace('{', '{"format":"squire-workbench-private",'),
    JSON.stringify({ ...raw, recipient: 'Private' }), change({ engagementId: 'eng_ffffffff' }), change({ coveredDigest: '0'.repeat(64) }),
    change({ dates: [{ key: 'question:q_ffffffff', due: '2041-07-16' }] })]) {
    expect((await reopen(damaged)).status).toBe(422);
    expect(store.size).toBe(1);
  }
});

test('session-only findings are marked in agenda/queue, refused on date entry and save with a clear message, while valid dates still save and reopen', async () => {
  const store = new SessionStore(() => 1_000_000);
  const runner = {
    terminateFor: jest.fn(async () => undefined),
    run: jest.fn(async (_sessionId: string, operation: string, payload: unknown) => {
      if (operation === 'test_mappings') {
        const { mappings } = payload as { mappings: EngagementDocument['technical']['mappings'] };
        return Object.fromEntries(mappings.map(m => [m.id, {
          ok: false,
          issues: ['synthetic golden case mismatch'],
          goldenPassed: 0,
          goldenTotal: m.goldenCases.length,
          coveredDesignDigest: mappingDesignDigest(m),
        }]));
      }
      if (operation === 'validate_contract') {
        return { ok: false, issues: ['synthetic contract issue'], reasons: [] };
      }
      throw new Error(`unexpected compute: ${operation}`);
    }),
  };
  const api = createWorkbenchApi({ store, runner, authoring: { newId: (prefix: string) => prefix + '_00000001', now: () => T0 }, now: () => T0 });
  const start = (body: Record<string, unknown>) => api.handle({ method: 'POST', path: '/api/workbench/sessions', body });
  const reopen = (raw: string) => start({ fileBase64: Buffer.from(raw).toString('base64') });
  const opened = (await start({ example: 'northwind' })).body as Opened;
  const sessionId = opened.session.sessionId;
  const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as Opened;
  const request = async (path: string, patch: Record<string, unknown> = {}) => {
    const now = await view();
    return api.handle({
      method: 'POST',
      path: '/api/workbench/session/' + path,
      sessionId,
      mutationEpoch: now.mutationEpoch,
      body: { expectedSnapshot: now.snapshot, ...patch },
    });
  };

  // Capture the synthetic_tests_not_run key before any session test run.
  const initialQueue = await request('agenda/queue', { expectedRevision: opened.document.revision.number });
  expect(initialQueue.status).toBe(200);
  const initialItems = (initialQueue.body as { items: { key: string; code: string | null; sessionOnly?: boolean }[] }).items;
  const notRunItem = initialItems.find(item => item.code === 'synthetic_tests_not_run');
  expect(notRunItem).toBeDefined();
  expect(notRunItem?.sessionOnly).toBe(false);

  // Run technical checks with a failure so session-only findings (synthetic_tests_failed / contract_validation_failed) appear.
  const mappingId = opened.document.technical.mappings[0].id;
  const checked = await request('test-mappings', {
    mappingIds: [mappingId],
  });
  expect(checked.status).toBe(200);

  const now = await view();
  const queue = await request('agenda/queue', { expectedRevision: now.document.revision.number });
  expect(queue.status).toBe(200);
  const queueItems = (queue.body as { items: { key: string; code: string | null; sessionOnly?: boolean }[] }).items;
  const sessionOnlyItem = queueItems.find(item => item.code === 'synthetic_tests_failed');
  const persistentItem = queueItems.find(item => item.code !== 'synthetic_tests_failed' && item.code !== 'contract_validation_failed');
  expect(sessionOnlyItem).toBeDefined();
  expect(persistentItem).toBeDefined();
  expect(sessionOnlyItem?.sessionOnly).toBe(true);
  expect(persistentItem?.sessionOnly).toBe(false);

  const sessionOnlyDate = { key: sessionOnlyItem?.key ?? '', due: '2041-07-16' };
  const notRunDate = { key: notRunItem?.key ?? '', due: '2041-07-19' };
  const validDate = { key: persistentItem?.key ?? '', due: '2041-08-20', lastContact: '2041-08-01' };

  // Recording a date on a session-only finding through agenda/draft is refused with a clear message.
  const drafted = await request('agenda/draft', {
    expectedRevision: now.document.revision.number,
    dates: [sessionOnlyDate],
    selections: [],
  });
  expect(drafted).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });

  // After a session test run, synthetic_tests_not_run is no longer in the live queue and is also refused.
  const notRunDraft = await request('agenda/draft', {
    expectedRevision: now.document.revision.number,
    dates: [notRunDate],
    selections: [],
  });
  expect(notRunDraft).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });
  const notRunSave = await request('save', { privateDates: [notRunDate] });
  expect(notRunSave).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });

  // Saving a private working file that still holds a session-only date gets a clear refusal, not generic invalid_agenda.
  const badSave = await request('save', { privateDates: [validDate, sessionOnlyDate] });
  expect(badSave).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });

  // Saving with only valid persistent dates still succeeds and reopens cleanly without session results.
  const goodSave = await request('save', { privateDates: [validDate] });
  expect(goodSave.status).toBe(200);
  const savedBytes = (goodSave.body as { file: { bytes: string } }).file.bytes;
  const reopened = await reopen(savedBytes);
  expect(reopened.status).toBe(200);
  expect(reopened.body).toMatchObject({ privateDates: [validDate] });
});

test('accepted scope edited after baseline keeps draft_changed_since_baseline eligible before and after save and reopen (P2-1)', async () => {
  const store = new SessionStore(() => 1_000_000);
  let seq = 0;
  const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
  const api = createWorkbenchApi({
    store,
    runner,
    authoring: { newId: (prefix: string) => `${prefix}_${(++seq).toString(16).padStart(8, '0')}`, now: () => T0 },
    now: () => T0,
  });
  const start = (body: Record<string, unknown>) => api.handle({ method: 'POST', path: '/api/workbench/sessions', body });
  const openSession = (sessionId: string) => {
    const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as Opened;
    const request = async (path: string, patch: Record<string, unknown> = {}) => {
      const now = await view();
      return api.handle({
        method: 'POST',
        path: '/api/workbench/session/' + path,
        sessionId,
        mutationEpoch: now.mutationEpoch,
        body: { expectedSnapshot: now.snapshot, ...patch },
      });
    };
    return { view, request };
  };

  const opened = (await start({ example: 'northwind' })).body as Opened;
  const s1 = openSession(opened.session.sessionId);

  const frozen = await s1.request('baseline', { expectedRevision: opened.document.revision.number });
  expect(frozen.status).toBe(200);
  const baselineId = (frozen.body as { baseline: { id: string } }).baseline.id;

  const afterFreeze = await s1.view();
  const accepted = await s1.request('acceptance', {
    expectedRevision: afterFreeze.document.revision.number,
    baselineId,
    audience: 'external_review',
    actorRole: 'sponsor',
    actorRef: 'Synthetic Sponsor',
    sourceRef: 'synthetic-signoff-1',
    disposition: 'accepted',
    conditions: [],
  });
  expect(accepted.status).toBe(200);

  const afterAccept = await s1.view();
  const edited = await s1.request('edit', {
    expectedRevision: afterAccept.document.revision.number,
    edit: { op: 'set_context', patch: { purpose: 'Updated synthetic purpose after acceptance' } },
  });
  expect(edited.status).toBe(200);

  const afterEdit = await s1.view();
  const queue = await s1.request('agenda/queue', { expectedRevision: afterEdit.document.revision.number });
  expect(queue.status).toBe(200);
  const queueItems = (queue.body as { items: { key: string; code: string | null; sessionOnly?: boolean }[] }).items;
  const changedDecision = queueItems.find(item => item.code === 'draft_changed_since_baseline');
  expect(changedDecision).toBeDefined();
  expect(changedDecision?.sessionOnly).toBe(false);

  const changedDate = { key: changedDecision?.key ?? '', due: '2042-05-15', lastContact: '2042-05-01' };
  const drafted = await s1.request('agenda/draft', {
    expectedRevision: afterEdit.document.revision.number,
    dates: [changedDate],
    selections: [],
  });
  expect(drafted.status).toBe(200);

  const saved = await s1.request('save', { privateDates: [changedDate] });
  expect(saved.status).toBe(200);
  const savedBytes = (saved.body as { file: { bytes: string } }).file.bytes;

  const reopened = await start({ fileBase64: Buffer.from(savedBytes).toString('base64') });
  expect(reopened.status).toBe(200);
  expect(reopened.body).toMatchObject({ privateDates: [changedDate] });

  const reopenedOpened = reopened.body as Opened;
  const s2 = openSession(reopenedOpened.session.sessionId);
  const reopenedQueue = await s2.request('agenda/queue', { expectedRevision: reopenedOpened.document.revision.number });
  expect(reopenedQueue.status).toBe(200);
  const reopenedItems = (reopenedQueue.body as { items: { key: string; code: string | null; sessionOnly?: boolean }[] }).items;
  const reopenedChanged = reopenedItems.find(item => item.code === 'draft_changed_since_baseline');
  expect(reopenedChanged).toBeDefined();
  expect(reopenedChanged?.key).toBe(changedDecision?.key);
  expect(reopenedChanged?.sessionOnly).toBe(false);
});

test('unknown keys and cleared synthetic_tests_failed keys are refused by agenda/draft and save with ineligible_date (P2-2)', async () => {
  const store = new SessionStore(() => 1_000_000);
  const runner = {
    terminateFor: jest.fn(async () => undefined),
    run: jest.fn(async (_sessionId: string, operation: string, payload: unknown) => {
      if (operation === 'test_mappings') {
        const { mappings } = payload as { mappings: EngagementDocument['technical']['mappings'] };
        return Object.fromEntries(mappings.map(m => [m.id, {
          ok: false,
          issues: ['synthetic golden case mismatch'],
          goldenPassed: 0,
          goldenTotal: m.goldenCases.length,
          coveredDesignDigest: mappingDesignDigest(m),
        }]));
      }
      if (operation === 'validate_contract') {
        return { ok: false, issues: ['synthetic contract issue'], reasons: [] };
      }
      throw new Error(`unexpected compute: ${operation}`);
    }),
  };
  const api = createWorkbenchApi({ store, runner, authoring: { newId: (prefix: string) => prefix + '_00000001', now: () => T0 }, now: () => T0 });
  const opened = (await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'northwind' } })).body as Opened;
  const sessionId = opened.session.sessionId;
  const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId })).body as Opened;
  const request = async (path: string, patch: Record<string, unknown> = {}) => {
    const now = await view();
    return api.handle({
      method: 'POST',
      path: '/api/workbench/session/' + path,
      sessionId,
      mutationEpoch: now.mutationEpoch,
      body: { expectedSnapshot: now.snapshot, ...patch },
    });
  };

  // Unknown key is refused by both agenda/draft and save with the single ineligible_date error code and message.
  const unknownDate = { key: 'question:q_ffffffff', due: '2041-07-16' };
  expect(await request('agenda/draft', {
    expectedRevision: opened.document.revision.number,
    dates: [unknownDate],
    selections: [],
  })).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });
  expect(await request('save', { privateDates: [unknownDate] })).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });

  // Trigger synthetic_tests_failed, record its key, then clear evidence so the finding disappears from both queues.
  const mappingId = opened.document.technical.mappings[0].id;
  expect((await request('test-mappings', { mappingIds: [mappingId] })).status).toBe(200);
  const failedQueue = await request('agenda/queue', { expectedRevision: (await view()).document.revision.number });
  const failedKey = (failedQueue.body as { items: { key: string; code: string | null }[] }).items
    .find(item => item.code === 'synthetic_tests_failed')?.key;
  expect(failedKey).toBeDefined();

  const beforeClear = await view();
  const cleared = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/clear-evidence',
    sessionId,
    mutationEpoch: beforeClear.mutationEpoch,
    body: { expectedRelease: beforeClear.releaseGuard },
  });
  expect(cleared.status).toBe(200);

  const clearedDate = { key: failedKey ?? '', due: '2041-07-16' };
  expect(await request('agenda/draft', {
    expectedRevision: (await view()).document.revision.number,
    dates: [clearedDate],
    selections: [],
  })).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });
  expect(await request('save', { privateDates: [clearedDate] })).toMatchObject({
    status: 422,
    body: { ok: false, error: 'ineligible_date', message: expect.stringMatching(/reopen/i) },
  });
});

test('recovery dates payloads exceeding 5,000 rows or 512 KiB are rejected by agenda/queue with the same parser limits (P2-3)', async () => {
  const { opened, request, privateDates: [openDate] } = await fixture();
  const rev = opened.document.revision.number;

  // Prepare an ordinary eligible dates file from agenda/draft.
  const drafted = await request('agenda/draft', { expectedRevision: rev, dates: [openDate], selections: [] });
  expect(drafted.status).toBe(200);
  const baseFile = JSON.parse((drafted.body as { agendaJson: string }).agendaJson) as {
    kind: string;
    version: number;
    engagementId: string;
    coveredDigest: string;
    dates: { key: string; due?: string; lastContact?: string }[];
  };

  // Astra case 1: 5,000 imported rows + 1 open row = 5,001 rows -> 422 invalid_agenda.
  const overRows = `${JSON.stringify({
    ...baseFile,
    dates: [
      ...baseFile.dates,
      ...Array.from({ length: 5000 }, (_, i) => ({ key: `question:closed_${String(i).padStart(4, '0')}`, due: '2042-02-17' })),
    ],
  }, null, 2)}\n`;
  expect(Buffer.byteLength(overRows, 'utf8')).toBeLessThanOrEqual(512 * 1024);
  expect(await request('agenda/queue', { expectedRevision: rev, agendaJson: overRows })).toMatchObject({
    status: 422,
    body: { ok: false, error: 'invalid_agenda' },
  });

  // Astra case 2: 4,900 rows with both dates + 1 open row -> 413 agenda_too_large.
  const overBytes = `${JSON.stringify({
    ...baseFile,
    dates: [
      ...baseFile.dates,
      ...Array.from({ length: 4900 }, (_, i) => ({ key: `question:closed_${String(i).padStart(4, '0')}`, due: '2042-02-17', lastContact: '2042-02-14' })),
    ],
  }, null, 2)}\n`;
  expect(Buffer.byteLength(overBytes, 'utf8')).toBeGreaterThan(512 * 1024);
  expect(await request('agenda/queue', { expectedRevision: rev, agendaJson: overBytes })).toMatchObject({
    status: 413,
    body: { ok: false, error: 'agenda_too_large' },
  });

  // Normal recovery payload (1 open + 1 closed) validates and reloads cleanly.
  const normalRecovery = `${JSON.stringify({
    ...baseFile,
    dates: [...baseFile.dates, { key: 'question:closed_0001', due: '2042-02-17', lastContact: '2042-02-14' }],
  }, null, 2)}\n`;
  expect(await request('agenda/queue', { expectedRevision: rev, agendaJson: normalRecovery })).toMatchObject({
    status: 200,
    body: {
      ok: true,
      stale: false,
      dates: [openDate, { key: 'question:closed_0001', due: '2042-02-17', lastContact: '2042-02-14' }],
    },
  });
});
