import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAuthorityStore, type ConsentRecord } from '../../../../src/blueprint/ai/authority';
import * as credentials from '../../../../src/blueprint/ai/credentials';
import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { admitOriginals, createOriginalSeal, isAdmittedOriginal } from '../../../../src/blueprint/discovery/extraction/admission';
import { admitOperatorOriginals, buildStagedDiscoveryPacket, type OperatorSource } from '../../../../src/blueprint/discovery/extraction/operatorOriginals';
import { buildDiscoveryPacket } from '../../../../src/blueprint/discovery/extraction/packetBuilder';
import { extractText } from '../../../../src/blueprint/discovery/extraction/text';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { takeApprovedRun, type ManifestApproval, type PreviewHandle, type RunSelection } from '../../../../src/blueprint/workbench/aiManifest';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { encodeAttribution } from '../../../../src/blueprint/workbench/aiEvidence';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { readStageState } from '../../../../src/blueprint/workbench/aiUpload';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { emptyEngagement } from '../engagement/fixtures';
import { fixtureWorkbook, fixtureZip } from './extraction/generatedParserFixtures';

const token = 'e'.repeat(64);
const credentialPattern = 'sk-proj-' + 'SyntheticExample'.repeat(3);
const refusal = { ok: false, code: 'manifest_refused' };

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'blueprint-operator-manifest-'));
  const store = new SessionStore();
  const document = emptyEngagement('eng_0000000000000001');
  document.discovery.questions.push({
    id: 'q_0000000000000001', status: 'active', questionId: 'synthetic', text: 'Which system records the synthetic order?',
    applicability: 'applicable',
  });
  document.discovery.questions.push({
    id: 'q_0000000000000003', status: 'retired', retiredReason: 'Synthetic obsolete question',
    questionId: 'synthetic-retired', text: 'This retired question stays out of the approved packet', applicability: 'applicable',
  });
  const taintedQuestion = { type: 'question', id: 'q_0000000000000002' } as const;
  document.discovery.questions.push({
    id: taintedQuestion.id, status: 'active', questionId: 'synthetic-d3', text: 'Private text reconstructed from an accepted source',
    applicability: 'applicable',
  });
  document.evidence.push({
    ...encodeAttribution({
      feature: 'discovery', statementVersion: 1, usedD3: true, label: 'inferred', statement: 'blueprint-ai-discovery:v1:true:fixture',
      target: taintedQuestion, acceptedDigest: 'a'.repeat(64), requestDigest: 'b'.repeat(64), consentId: 'fixture-consent',
      generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', requestedModel: 'synthetic', match: 'matched' },
      screener: null,
    }), id: 'ev_0000000000000001', status: 'active',
  });
  const session = await store.create(document);
  if (!session) throw new Error('Missing fixture session');
  const sent = jest.fn();
  const host = createWorkbenchAiHost({
    store, launchToken: token, preferencesDirectory: directory, environment: {}, diagnosticsSafe: true, observeSettlement: sent,
  });
  const api = createWorkbenchApi({
    store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-12-03T00:00:00.000Z',
    runner: { run: async () => { throw new Error('Unexpected compute worker'); }, terminateFor: async () => undefined },
  });
  const server = createWorkbenchServer({ api, ai: { host, launchToken: token } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const http = async <T>(action: string, body: unknown, sessionRoute = true, extra: Record<string, string> = {}, binary?: Buffer) => {
    const prefix = sessionRoute ? '/api/workbench/sessions/' + session.id + '/ai/' : '/api/workbench/ai/';
    const response = await fetch(origin + prefix + action, { method: 'POST', headers: {
      'X-Workbench-Token': token, 'X-Workbench-Session': session.id, 'X-Workbench-Epoch': String(session.mutationEpoch),
      Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...extra,
    }, body: binary ? new Uint8Array(binary) : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as T };
  };
  return {
    http, session, host, sent,
    async consent(key?: string) {
      const generator = { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', requestedModel: 'synthetic-discovery' };
      const applied = await http('settings', {
        action: 'apply', enabled: true, preferences: { generator, caps: A7_LIMITS.launch },
      }, false);
      expect(applied.status).toBe(200);
      if (key) {
        const live = await http<{ settings: { generator: { generation: number } } }>('settings', { action: 'read' }, false);
        expect(await http('key', { action: 'set', key, binding: { role: 'generator',
          kind: generator.kind, canonicalBaseUrl: generator.canonicalBaseUrl, generation: live.body.settings.generator.generation },
        }, false)).toMatchObject({ status: 200, body: { ok: true } });
      }
      const settings = await http<{ settings: { generator: { generation: number } } }>('settings', { action: 'read' }, false);
      expect(settings.status).toBe(200);
      expect(await http('consent', {
        action: 'grant', authorizer: 'Synthetic operator', basis: 'Synthetic authorization',
        features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
        recipients: [{ binding: { role: 'generator', kind: generator.kind, canonicalBaseUrl: generator.canonicalBaseUrl,
          generation: settings.body.settings.generator.generation }, nonForwardingConfirmed: true,
        restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } }],
      })).toMatchObject({ status: 200, body: { ok: true } });
    },
    async stage(name: string, content: Buffer | string) {
      const bytes = typeof content === 'string' ? Buffer.from(content) : content;
      return http<{ uploadId: string }>('uploads', undefined, true, {
        'Content-Type': 'application/octet-stream', 'X-Blueprint-Size': String(bytes.length),
        'X-Blueprint-Filename': encodeURIComponent(name),
      }, bytes);
    },
    async list() {
      const result = await http<{ uploads: {
        uploadId: string; name: string; members: { occurrenceId: string; path: string; secret: string }[];
      }[] }>('uploads/list', {});
      expect(result).toMatchObject({ status: 200, body: { ok: true } });
      return result.body.uploads;
    },
    async preview(selection: RunSelection) {
      return http<PreviewHandle>('manifest/preview', { selection });
    },
    async approve(preview: Extract<PreviewHandle, { ok: true }>, changes: Record<string, string> = {}) {
      return http<ManifestApproval>('manifest/approve', { handle: preview.handle, digest: preview.digest, ...changes });
    },
    async close() {
      host.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function source(displayName: string, bytes = Buffer.from('Synthetic text')): OperatorSource {
  return { occurrenceId: crypto.randomUUID(), displayName, bytes, format: 'txt', extraction: extractText('txt', Buffer.from('Synthetic text')) };
}

test('operator admission cannot mint originals from a fabricated consent record', () => {
  expect(() => admitOperatorOriginals([source('note.txt')], {} as ConsentRecord)).toThrow('operator_consent_required');
});

test('admission rechecks selected bytes before hashing and keeps operator and synthetic seals separate', async () => {
  const authority = createAuthorityStore();
  const binding = {
    role: 'generator' as const, generation: 1, destination: canonicalDestination({
      role: 'generator', kind: 'openai_compatible', requestedModel: 'synthetic',
      canonicalBaseUrl: 'http://127.0.0.1:9/v1',
    }),
  };
  const scope = { app: 'workbench' as const, sessionId: 'test-session', engagementId: 'test-engagement', epoch: 1, replacementGeneration: 1, revision: 1 };
  const consent = authority.authorize({
    authorizer: 'Synthetic', basis: 'Synthetic test', features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D3'], optIns: [] }],
    recipients: [{ binding, nonForwardingConfirmed: true, restrictions: { processing: 'no restriction',
      provider: 'no restriction', onwardTransfer: 'no restriction' } }],
  }, scope);
  const note = source('note.txt');
  const valid = admitOperatorOriginals([note], consent);
  expect(valid.admitted).toHaveLength(1);
  expect(isAdmittedOriginal(valid.admitted[0])).toBe(false);
  const { bytes: ownedBytes, ...fields } = valid.admitted[0];
  const snapshots = [{
    originalSha256: fields.originalSha256, extraction: note.extraction, extractionSha256: contentDigest(note.extraction),
    declared: { origin: 'operator upload', version: null, date: null, environment: null },
  }];
  expect(buildStagedDiscoveryPacket(valid, snapshots).ok).toBe(true);
  const synthetic = admitOriginals(valid.report.fixtureId, [{ fileName: note.displayName, bytes: note.bytes }],
    new Set([fields.originalSha256]));
  expect(synthetic.report).toEqual(valid.report);
  expect(isAdmittedOriginal(synthetic.admitted[0])).toBe(true);
  const outsideSeal = { report: valid.report, admitted: [createOriginalSeal().seal(fields, ownedBytes)] };
  const rejectsBrand = { ok: false, issues: [{ code: 'not_admitted_original' }] };
  expect(buildStagedDiscoveryPacket(synthetic, snapshots)).toMatchObject(rejectsBrand);
  expect(buildStagedDiscoveryPacket(outsideSeal, snapshots)).toMatchObject(rejectsBrand);
  const extract = jest.fn();
  for (const admission of [valid, outsideSeal]) {
    expect(await buildDiscoveryPacket({ admission, declared: new Map(), requiredTopics: [], extract })).toMatchObject(rejectsBrand);
  }
  expect(extract).not.toHaveBeenCalled();
  const uncompressed = Buffer.alloc(8 * 1024 * 1024, 'x');
  const archive = { sha256: 'b'.repeat(64), memberPath: 'notes/a.txt' };
  const oversized = admitOperatorOriginals([
    ...['a.txt', 'b.txt', 'c.txt'].map(name => ({ ...source(name, uncompressed), archive })),
    { ...source('d.txt', Buffer.from('x')), archive },
  ], consent);
  expect(oversized.report.packetRejection).toBe('packet_original_bytes_exceeded');
  expect(oversized.admitted).toEqual([]);
  expect(oversized.report.entries.every(entry => entry.originalSha256 === null)).toBe(true);
  authority.revokeConsent(scope);
  expect(() => admitOperatorOriginals([source('note.txt')], consent)).toThrow('operator_consent_required');
});

test('local staging works without consent but a manifest and start handle require a live grant', async () => {
  const app = await fixture();
  try {
    expect(await app.stage('early.txt', 'Synthetic evidence before consent')).toMatchObject({ status: 200 });
    const [early] = await app.list();
    const selection = { occurrenceIds: [early.members[0].occurrenceId], questionIds: [] };
    expect(await app.preview(selection)).toEqual({ status: 403, body: refusal });
    await app.consent();
    const preview = (await app.preview(selection)).body;
    if (!preview.ok) throw new Error('Expected preview after granting consent');
    const approval = (await app.approve(preview)).body;
    if (!approval.ok) throw new Error('Expected an approved start handle');
    expect(await app.http('consent', { action: 'revoke' })).toMatchObject({ status: 200, body: { ok: true } });
    expect(takeApprovedRun(app.session, approval.startHandle, approval.digest)).toBeNull();
    expect(await app.stage('later.txt', 'Synthetic evidence after revocation')).toMatchObject({ status: 200 });
    expect((await app.list()).map(upload => upload.name)).toEqual(['early.txt', 'later.txt']);
    expect(await app.preview(selection)).toEqual({ status: 403, body: refusal });
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('selection freezes only the chosen occurrences in admission and path order', async () => {
  const app = await fixture();
  try {
    await app.consent();
    expect((await app.stage('ordered.zip', fixtureZip({ 'z.txt': 'Last ZIP member', 'a.xml': '<note>First XML member</note>' }))).status).toBe(200);
    expect((await app.stage('later.xml', '<note>Final XML upload</note>')).status).toBe(200);
    const [archive, lastUpload] = await app.list();
    expect(archive.members.map(row => row.path)).toEqual(['a.xml', 'z.txt']);
    const [first] = archive.members;
    const [third] = lastUpload.members;
    const [question, retiredQuestion, privateQuestion] = app.session.document.discovery.questions;
    const selection = { occurrenceIds: [third.occurrenceId, first.occurrenceId], questionIds: [question.id, privateQuestion.id, retiredQuestion.id] };
    const preview = (await app.preview(selection)).body;
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error('Expected preview');
    expect(preview.display.sources.map(row => [row.occurrenceId, row.id, row.name])).toEqual([
      [first.occurrenceId, 's01', 'a.xml'], [third.occurrenceId, 's02', 'later.xml'],
    ]);
    expect(preview.display.questions).toContain(question.text);
    expect(preview.display.questions).not.toContain(privateQuestion.text);
    expect(preview.display.questions).not.toContain(retiredQuestion.text);
    expect(preview.display.recipients.map(role => role.role)).toEqual(['generator']);
    const withoutD2 = (await app.preview({ ...selection, questionIds: [] })).body;
    expect(withoutD2.ok && !withoutD2.display.questions.includes(question.text)).toBe(true);
    expect((await app.approve(preview)).body).toEqual(refusal);
    const current = (await app.preview(selection)).body;
    if (!current.ok) throw new Error('Expected current preview');
    expect((await app.approve(current, { digest: '1'.repeat(64) })).body).toEqual(refusal);
    const refreshed = (await app.preview(selection)).body;
    if (!refreshed.ok) throw new Error('Expected refreshed preview');
    const approved = (await app.approve(refreshed)).body;
    expect(Object.keys(approved).sort()).toEqual(['digest', 'display', 'ok', 'startHandle']);
    if (!approved.ok) throw new Error('Expected approval');
    expect(approved.startHandle).not.toBe(refreshed.handle);
    expect((await app.approve(refreshed)).body).toEqual(refusal);
    const frozen = takeApprovedRun(app.session, approved.startHandle, approved.digest);
    if (!frozen) throw new Error('Expected host-owned approved run');
    expect(frozen.packet.sources.map(row => [row.displayName, row.format, row.extraction.passages[0].text])).toEqual([
      ['a.xml', 'xml', 'First XML member'], ['later.xml', 'xml', 'Final XML upload'],
    ]);
    expect(frozen?.packet.sources.some(row => row.displayName === 'z.txt')).toBe(false);
    expect(frozen?.manifestDigest).toBe(approved.digest);
    expect(sha256Hex(Buffer.from(frozen?.manifestBytes ?? ''))).toBe(approved.digest);
    expect(contentDigest(frozen?.packet.sources[0].extraction)).toBe(frozen?.packet.sources[0].extractionSha256);
    const provider = serializeTurn(frozen.roles[0].destination, frozen.templates[0], 'json_schema').toString('utf8');
    expect(provider).toContain(question.text);
    for (const omitted of ['z.txt', 'Last ZIP member', 'manifestDigest', 'occurrenceId', 'decisions', privateQuestion.text]) {
      expect(provider).not.toContain(omitted);
    }
    expect(takeApprovedRun(app.session, approved.startHandle, approved.digest)).toBeNull();
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('scans a workbook name, archive member path, sheet name, formula, and cached value', async () => {
  const app = await fixture();
  try {
    await app.consent();
    const sheetPattern = 'AKIA' + 'TEST'.repeat(4);
    const formulaPattern = 'xoxb-' + 'F'.repeat(20);
    const cachePattern = 'sk-proj-' + 'C'.repeat(36);
    const memberPattern = 'ghp_' + 'M'.repeat(36);
    const workbook = fixtureWorkbook(sheetPattern, '"' + formulaPattern + '"', cachePattern);
    const archive = fixtureZip({ ['reports/' + memberPattern + '.xlsx']: workbook });
    expect(await app.stage('Generated ' + credentialPattern + '.zip', archive)).toMatchObject({ status: 200, body: { accepted: 1 } });
    const [upload] = await app.list();
    const preview = (await app.preview({ occurrenceIds: [upload.members[0].occurrenceId], questionIds: [] })).body;
    if (!preview.ok) throw new Error('Expected workbook to require review');
    const matches = preview.confirmations.map(entry => [entry.origin, entry.digest]);
    for (const [field, value] of [
      ['fileName', credentialPattern], ['memberPath', memberPattern], ['sheets', sheetPattern],
      ['formula', formulaPattern], ['cachedValue', cachePattern],
    ]) {
      expect(matches.some(([origin, digest]) => origin.includes('/' + field) && digest === sha256Hex(Buffer.from(value)))).toBe(true);
    }
    expect((await app.approve(preview)).body).toEqual(refusal);
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('secret confirmation binds an exact occurrence and is rechecked when a matching source is added', async () => {
  const app = await fixture();
  try {
    await app.consent();
    await app.stage('synthetic.txt', credentialPattern);
    await app.stage('synthetic.txt', credentialPattern);
    const [first, second] = (await app.list()).map(upload => upload.members[0].occurrenceId);
    expect(first).not.toBe(second);
    const selection = { occurrenceIds: [first], questionIds: [] };
    const preview = (await app.preview(selection)).body;
    if (!preview.ok) throw new Error('Expected reviewable preview');
    expect(preview.confirmations).toHaveLength(1);
    expect(preview.confirmations[0].digest).toBe(sha256Hex(Buffer.from(credentialPattern)));
    expect((await app.approve(preview)).body).toEqual(refusal);
    const moved = (await app.preview({ ...selection, occurrenceIds: [second], exceptions: preview.confirmations })).body;
    expect(moved).toEqual(refusal);
    const fresh = (await app.preview(selection)).body;
    if (!fresh.ok) throw new Error('Expected fresh reviewable preview');
    const confirmed = (await app.preview({ ...selection, exceptions: fresh.confirmations })).body;
    if (!confirmed.ok) throw new Error('Expected confirmed preview');
    expect(confirmed.confirmations).toEqual([]);
    expect(confirmed.display.decisions).toEqual(fresh.confirmations);
    expect((await app.approve(confirmed)).body).toMatchObject({ ok: true });
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('one confirmed occurrence does not approve another copy in the same passage', async () => {
  const app = await fixture();
  try {
    await app.consent();
    await app.stage('generated.txt', credentialPattern + ' twice ' + credentialPattern);
    const [upload] = await app.list();
    const selection = { occurrenceIds: [upload.members[0].occurrenceId], questionIds: [] };
    expect(await app.http('uploads/inspect', { occurrenceId: upload.members[0].occurrenceId })).toMatchObject({
      status: 200, body: { text: credentialPattern + ' twice ' + credentialPattern },
    });
    const preview = (await app.preview(selection)).body;
    if (!preview.ok) throw new Error('Expected separate pattern confirmations');
    expect(preview.confirmations).toHaveLength(2);
    expect(preview.confirmations[0].origin).not.toBe(preview.confirmations[1].origin);
    const partial = (await app.preview({ ...selection, exceptions: [preview.confirmations[0]] })).body;
    if (!partial.ok) throw new Error('Expected partial review');
    expect(partial.confirmations).toEqual([preview.confirmations[1]]);
    expect((await app.approve(partial)).body).toEqual(refusal);
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('a registered credential is hidden from the list and refuses inspect and manifest confirmation', async () => {
  const app = await fixture();
  const key = credentialPattern;
  const scan = credentials.scanPatterns;
  const clean = credentials.createSecretRegistry(() => {});
  const observe = jest.spyOn(credentials, 'scanPatterns');
  try {
    await app.consent(key);
    expect((await app.stage('Generated ' + key + '.txt', 'Known value ' + key)).status).toBe(200);
    expect((await app.stage('clean-name.txt', 'Known value ' + key)).status).toBe(200);
    const [upload, textOnly] = await app.list();
    expect(upload.name).toBe('[hidden credential]');
    expect(upload.members[0]).toMatchObject({ path: '[hidden credential]', secret: 'refuse' });
    expect(JSON.stringify(upload)).not.toContain(key);
    const [member] = textOnly.members;
    expect(member.secret).toBe('refuse');
    expect(await app.http('uploads/inspect', { occurrenceId: member.occurrenceId })).toEqual({
      status: 403, body: { ok: false, error: 'ai_request_refused' },
    });
    const selection = { occurrenceIds: [member.occurrenceId], questionIds: [] };
    observe.mockClear();
    expect(await app.preview(selection)).toEqual({ status: 403, body: refusal });
    expect(observe).toHaveBeenCalledTimes(1);
    const [fields] = observe.mock.calls[0];
    const hypothetical = scan(fields, [], clean);
    if (hypothetical.action !== 'confirm') throw new Error('Expected a confirmable pattern without key registration');
    const request = { ...selection, exceptions: hypothetical.matches };
    expect(hypothetical.matches).toHaveLength(1);
    expect(await app.preview(request)).toEqual({ status: 403, body: refusal });

    // Discriminating control: the exact same exception would be accepted by
    // the manifest path if the synthetic value were unregistered.
    observe.mockImplementationOnce((candidateFields, exceptions) => scan(candidateFields, exceptions, clean));
    expect(await app.preview(request)).toMatchObject({
      status: 200, body: { ok: true, confirmations: [], display: { decisions: hypothetical.matches } },
    });
    expect(app.sent).not.toHaveBeenCalled();
  } finally { observe.mockRestore(); await app.close(); }
});

test('a changed staged extraction digest refuses preview through the real host', async () => {
  const app = await fixture();
  try {
    await app.consent();
    await app.stage('generated.txt', 'Synthetic note');
    const [upload] = await app.list();
    const member = readStageState(app.session)?.uploads.get(upload.uploadId)?.members[0];
    if (member?.ok !== true) throw new Error('Expected staged extraction');
    const selection = { occurrenceIds: [member.source.occurrenceId], questionIds: [] };
    expect((await app.preview(selection)).body).toMatchObject({ ok: true });
    member.source.extractionSha256 = 'b'.repeat(64);
    expect((await app.preview(selection)).body).toEqual(refusal);
  } finally { await app.close(); }
});

test.each(['preview', 'approved'] as const)('an in-place staged change invalidates an existing %s handle', async phase => {
  const app = await fixture();
  try {
    await app.consent();
    await app.stage('generated.txt', 'Synthetic note');
    const [upload] = await app.list();
    const staged = readStageState(app.session)?.uploads.get(upload.uploadId);
    const member = staged?.members[0];
    if (!staged || member?.ok !== true || !member.source.extraction) throw new Error('Expected staged extraction');
    const selection = { occurrenceIds: [member.source.occurrenceId], questionIds: [] };
    const preview = (await app.preview(selection)).body;
    if (!preview.ok) throw new Error('Expected preview before mutation');
    if (phase === 'preview') {
      member.source.extraction.passages[0].text = 'Different synthetic note';
      expect((await app.approve(preview)).body).toEqual(refusal);
      member.source.extraction.passages[0].text = 'Synthetic note';
      expect((await app.approve(preview)).body).toEqual(refusal);
      const next = (await app.preview(selection)).body;
      if (!next.ok) throw new Error('Expected fresh preview');
      staged.fileName = 'renamed.txt';
      expect((await app.approve(next)).body).toEqual(refusal);
    } else {
      const approval = (await app.approve(preview)).body;
      if (!approval.ok) throw new Error('Expected approved start handle before mutation');
      member.source.bytes[0] ^= 1;
      expect(takeApprovedRun(app.session, approval.startHandle, approval.digest)).toBeNull();
      member.source.bytes[0] ^= 1;
      expect(takeApprovedRun(app.session, approval.startHandle, approval.digest)).toBeNull();
    }
    expect(readStageState(app.session)?.uploads.get(upload.uploadId)).toBe(staged);
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

test('removal and same-ID replacement invalidate previews and approved start handles', async () => {
  const app = await fixture();
  try {
    await app.consent();
    for (const phase of ['preview', 'approved', 'replacement'] as const) {
      const upload = await app.stage('generated.txt', 'Synthetic evidence');
      const [staged] = await app.list();
      expect(staged.uploadId).toBe(upload.body.uploadId);
      const preview = (await app.preview({ occurrenceIds: [staged.members[0].occurrenceId], questionIds: [] })).body;
      if (!preview.ok) throw new Error('Expected preview before invalidation');
      const approved = phase === 'preview' ? undefined : (await app.approve(preview)).body;
      if (phase === 'replacement') {
        app.session.document = structuredClone(app.session.document);
        app.host.replaceDocument(app.session);
      } else {
        expect(await app.http('uploads/remove', { uploadId: staged.uploadId })).toMatchObject({ status: 200, body: { ok: true } });
      }
      if (approved?.ok) expect(takeApprovedRun(app.session, approved.startHandle, approved.digest)).toBeNull();
      expect((await app.approve(preview)).body).toEqual(refusal);
      expect(await app.list()).toEqual([]);
    }
    expect(app.sent).not.toHaveBeenCalled();
  } finally { await app.close(); }
});
