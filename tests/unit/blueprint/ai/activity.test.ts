import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import {
  appendAttempt, createActivityLog, downloadActivity, dropSessionLog, readRows,
  type AttemptRow, type LogScope,
} from '../../../../src/blueprint/ai/activity';

const original = { kind: 'session', app: 'workbench', launchId: 'launch', sessionId: 'session', lifetimeId: 'life-1' } as const;
const replaced = { ...original, lifetimeId: 'life-2' } as const;
const sibling = { ...original, sessionId: 'sibling' } as const;
const launch: LogScope = { kind: 'launch', app: 'workbench', launchId: 'launch' };
const attempt: AttemptRow = {
  time: '2026-12-01T21:15:00.000Z',
  feature: 'mapping',
  role: 'generator',
  engagementHandle: 'opaque-3cb0ae0f',
  authorityId: 'consent-1',
  destination: 'https://api.openai.com',
  requestedModel: 'fixture-model',
  matchStatus: 'matched',
  bodyDigest: 'a'.repeat(64),
  bodyBytes: 101,
  reservedTokens: 410,
  usage: { inputTokens: 12, outputTokens: 15 },
  outcome: 'ok',
  exceptionCount: 0,
};

function setup() {
  const registry = createSecretRegistry(() => undefined);
  return { log: createActivityLog(registry), registry };
}

test('ordinary revisions retain history, while each replacement has a new lifetime', () => {
  const { log } = setup();
  const initial = { scope: original, revision: 2, engagementId: 'engagement-private-id-0001' };
  const edited = { ...initial, revision: 3 };
  appendAttempt(log, initial.scope, attempt);
  appendAttempt(log, edited.scope, { ...attempt, authorityId: 'consent-2' });
  expect(readRows(log, edited.scope).map(row => row.authorityId)).toEqual(['consent-1', 'consent-2']);
  expect(readRows(log, replaced)).toEqual([]);
  expect(downloadActivity(log, initial.scope).toString('utf8')).not.toContain(initial.engagementId);
});

test('dropping one lifetime leaves other sessions and launch probes intact', () => {
  const { log } = setup();
  appendAttempt(log, original, attempt);
  appendAttempt(log, sibling, attempt);
  appendAttempt(log, launch, { ...attempt, feature: 'tool_call', engagementHandle: null, authorityId: null });
  dropSessionLog(log, original);
  appendAttempt(log, original, attempt);
  expect(readRows(log, original)).toEqual([]);
  expect(readRows(log, sibling)).toEqual([attempt]);
  expect(readRows(log, launch)).toMatchObject([{ feature: 'tool_call', engagementHandle: null }]);
});

test('redacts registered values during append and metadata that becomes sensitive after append', () => {
  const { log, registry } = setup();
  const early = 'synthetic-value-early-581453';
  const late = 'synthetic-value-late-959301';
  registry.registerLocal('launch', early, 'fixture-1');
  appendAttempt(log, original, { ...attempt, requestedModel: `model-${early}`, engagementHandle: late });
  expect(readRows(log, original)[0].requestedModel).toBe('model-[redacted]');
  expect(readRows(log, original)[0].engagementHandle).toBe(late);
  registry.registerLocal('launch', late, 'fixture-2');
  const download = downloadActivity(log, original).toString('utf8');
  expect(download).not.toContain(early);
  expect(download).not.toContain(late);
  expect(JSON.parse(download)).toMatchObject([{ requestedModel: 'model-[redacted]', engagementHandle: '[redacted]' }]);
  expect(JSON.stringify(readRows(log, original))).not.toContain(late);
});

test.each(['engagementHandle', attempt.bodyDigest])('refuses the whole download when redaction cannot preserve %s', value => {
  const { log, registry } = setup();
  appendAttempt(log, original, attempt);
  registry.registerLocal('launch', value, 'fixture');
  let download: Buffer | undefined;
  expect(() => { download = downloadActivity(log, original); }).toThrow(/^activity_download_refused$/);
  expect(download).toBeUndefined();
});

test.each(['payload', 'rawModel', 'vendorMessage', 'reportedModel'])('rejects extra attempt column %s', column => {
  const { log } = setup();
  expect(() => appendAttempt(log, original, { ...attempt, [column]: 'synthetic-data' })).toThrow(/^invalid_activity_row$/);
  expect(readRows(log, original)).toEqual([]);
});

test('exports only the specified columns and keeps its own immutable copy', () => {
  const { log } = setup();
  const usage = { inputTokens: 12, outputTokens: 15 };
  const row = { ...attempt, usage };
  appendAttempt(log, original, row);
  row.requestedModel = 'alternate-model';
  usage.inputTokens = 500;
  const rows = JSON.parse(downloadActivity(log, original).toString('utf8'));
  expect(Object.keys(rows[0]).sort()).toEqual([
    'time', 'feature', 'role', 'engagementHandle', 'authorityId', 'destination', 'requestedModel', 'matchStatus',
    'bodyDigest', 'bodyBytes', 'reservedTokens', 'usage', 'outcome', 'exceptionCount',
  ].sort());
  expect(Object.keys(rows[0].usage).sort()).toEqual(['inputTokens', 'outputTokens']);
  expect(rows).toEqual([attempt]);
});
