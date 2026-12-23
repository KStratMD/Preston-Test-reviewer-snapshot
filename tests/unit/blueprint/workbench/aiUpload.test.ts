import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { extractText } from '../../../../src/blueprint/discovery/extraction/text';
import { ParserWorkerHost } from '../../../../src/blueprint/discovery/extraction/workerHost';
import type { MemberOutcome } from '../../../../src/blueprint/discovery/extraction/liveArchive';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import * as uploads from '../../../../src/blueprint/workbench/aiUpload';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { emptyEngagement } from '../engagement/fixtures';
import { fixtureZip, parserFixtures } from '../discovery/extraction/generatedParserFixtures';

const MiB = 1024 * 1024;
const token = 'f'.repeat(64);

async function fixture(options: { timeoutMs?: number; noAiHost?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blueprint-ai-upload-'));
  const store = new SessionStore();
  const session = await store.create(emptyEngagement());
  if (!session) throw new Error('Missing fixture session');
  const host = createWorkbenchAiHost({ store, launchToken: token, preferencesDirectory: directory, environment: {}, diagnosticsSafe: true });
  const api = createWorkbenchApi({
    store, aiHost: host, authoring: defaultAuthoringDeps, now: () => '2026-12-03T00:00:00.000Z',
    runner: { run: async () => { throw new Error('Unexpected compute worker'); }, terminateFor: async () => undefined },
  });
  const server = createWorkbenchServer({
    api, requestTimeoutMs: options.timeoutMs,
    ...(options.noAiHost ? {} : { ai: { host, launchToken: token } }),
  });
  const read = jest.fn();
  server.prependListener('request', request => {
    const resume = request.resume;
    request.resume = function () {
      read();
      return resume.call(this);
    };
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const origin = 'http://127.0.0.1:' + port;
  const route = '/api/workbench/sessions/' + session.id + '/ai/uploads';
  const requestHeaders = () => ({
    'X-Workbench-Token': token, 'X-Workbench-Session': session.id, 'X-Workbench-Epoch': String(session.mutationEpoch),
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/octet-stream',
    'X-Blueprint-Filename': 'Generated%20note.txt',
  });
  return {
    async send(headers: http.OutgoingHttpHeaders = {}, body: string | Buffer = 'note', target = route) {
      return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, path: target, method: 'POST', headers: {
          ...requestHeaders(), 'X-Blueprint-Size': String(Buffer.byteLength(body)), ...headers,
        } }, response => {
          let output = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { output += chunk; });
          response.on('end', () => {
            try { resolve({ status: response.statusCode ?? 0, body: JSON.parse(output) }); }
            catch (error) { reject(error); }
          });
          response.on('error', reject);
        });
        request.on('error', reject);
        if (body) request.write(body);
        request.end();
      });
    },
    hold(size: number, fileName?: string) {
      const request = http.request({
        host: '127.0.0.1', port, path: route, method: 'POST',
        headers: { ...requestHeaders(), 'Content-Length': size, 'X-Blueprint-Size': size,
          ...(fileName ? { 'X-Blueprint-Filename': fileName } : {}) },
      });
      request.on('error', () => {});
      const response = new Promise<number>(resolve => request.once('response', reply => {
        reply.resume();
        resolve(reply.statusCode ?? 0);
      }));
      request.flushHeaders();
      return { request, response };
    },
    read, route, session, store, host,
    async close() {
      host.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test.each([
  ['Host', { Host: 'localhost' }],
  ['launch token', { 'X-Workbench-Token': 'synthetic-wrong-token' }],
  ['session', { 'X-Workbench-Session': 'a'.repeat(64) }],
  ['origin', { Origin: 'http://127.0.0.1:1' }],
  ['fetch site', { 'Sec-Fetch-Site': 'cross-site' }],
  ['epoch', { 'X-Workbench-Epoch': '1' }],
  ['method content type', { 'Content-Type': 'application/json' }],
] as const)('upload refusal for %s reads no bytes or admits staging', async (_label, headers) => {
  const app = await fixture();
  const single = jest.spyOn(ParserWorkerHost.prototype, 'run');
  const archive = jest.spyOn(ParserWorkerHost.prototype, 'runArchive');
  try {
    expect(await app.send(headers)).toMatchObject({ status: 403, body: { ok: false } });
    expect(app.read).not.toHaveBeenCalled();
    expect(uploads.readStageState(app.session)).toBeUndefined();
    expect(single).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  } finally { single.mockRestore(); archive.mockRestore(); await app.close(); }
});

test('the octet-stream exception applies only to the session upload route', async () => {
  const app = await fixture();
  try {
    expect(await app.send({}, '{}', app.route.replace(/uploads$/, 'consent'))).toMatchObject({ status: 403, body: { ok: false } });
    expect(uploads.readStageState(app.session)).toBeUndefined();
  } finally { await app.close(); }
});

test('an upload URL without an AI host is refused without reading', async () => {
  const app = await fixture({ noAiHost: true });
  try {
    expect(await app.send()).toEqual({ status: 404, body: { ok: false } });
    expect(app.read).not.toHaveBeenCalled();
    expect(uploads.readStageState(app.session)).toBeUndefined();
  } finally { await app.close(); }
});

test.each([
  ['repeated', { 'X-Blueprint-Size': ['4', '4'] }, 'note'],
  ['conflicting', { 'X-Blueprint-Size': '5', 'Content-Length': '4' }, 'note'],
  ['unsafe integer', { 'X-Blueprint-Size': '9007199254740992' }, 'note'],
  ['per-upload limit', { 'X-Blueprint-Size': String(8 * MiB + 1) }, 'note'],
  ['invalid encoded filename', { 'X-Blueprint-Filename': '%GG' }, 'note'],
  ['bidirectional format control in filename', { 'X-Blueprint-Filename': 'synthetic%E2%80%AE.txt' }, 'note'],
  ['short', { 'X-Blueprint-Size': '5' }, 'note'],
  ['long', { 'X-Blueprint-Size': '3' }, 'note'],
])('a %s upload releases its reservation and a normal upload succeeds afterward', async (_label, headers, body) => {
  const app = await fixture();
  try {
    const result = await app.send(headers, body);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.body).toMatchObject({ ok: false });
    expect(await app.send()).toMatchObject({ status: 200, body: { ok: true } });
  } finally { await app.close(); }
});

test('a late release cannot free another occurrence reserved in the recovered slot', () => {
  const state = uploads.createStageState(3);
  const limits = Array.from({ length: uploads.MAX_STAGED_UPLOADS - 1 }, () => uploads.reserveUpload(state, 0));
  const old = uploads.reserveUpload(state, MiB);
  expect(() => uploads.reserveUpload(state, 0)).toThrow();
  old.release();
  const replacement = uploads.reserveUpload(state, MiB);
  expect(replacement.uploadId).not.toBe(old.uploadId);
  expect(replacement.generation).toBe(3);
  old.release();
  expect(() => uploads.reserveUpload(state, 0)).toThrow();
  replacement.release();
  for (const lease of limits) lease.release();
});

test('removing a staged upload twice releases only the matching slot and declared bytes', () => {
  const state = uploads.createStageState(2);
  const leases = [0, 1, 2].map(() => uploads.reserveUpload(state, 8 * MiB));
  const first = leases[0];
  state.uploads.set(first.uploadId, {
    uploadId: first.uploadId, generation: first.generation, fileName: 'Generated.txt',
    originalBytes: 8 * MiB, originalSha256: 'a'.repeat(64), archive: false, members: [],
  });
  expect(() => uploads.reserveUpload(state, 1)).toThrow();
  expect(uploads.removeStagedUpload(state, first.uploadId)).toBe(true);
  const next = uploads.reserveUpload(state, 8 * MiB);
  expect(uploads.removeStagedUpload(state, first.uploadId)).toBe(false);
  expect(() => uploads.reserveUpload(state, 1)).toThrow();
  expect(state.uploads.has(first.uploadId)).toBe(false);
  next.release();
});

function refusedMembers(pathWidth: number, fill = 0): MemberOutcome[] {
  return Array.from({ length: 256 }, (_, index) => {
    const prefix = 'fixture-' + index.toString().padStart(3, '0');
    const extra = Math.max(0, Math.min(512 - pathWidth, fill - index * (512 - pathWidth)));
    return { path: prefix.padEnd(pathWidth + extra, 'a'), declaredBytes: 0, compressedBytes: 0,
      ok: false, reason: 'unsupported_type' };
  });
}

const syntheticArchive = fixtureZip({ 'generated.txt': 'note' });

async function stageArchive(app: Awaited<ReturnType<typeof fixture>>) {
  return app.send({ 'X-Blueprint-Filename': 'archive.zip' }, syntheticArchive);
}

test('expanded originals consume the shared byte budget and an over-budget archive rolls back', async () => {
  const app = await fixture();
  const bytes = Buffer.from('generated member');
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementation(async (_archive, accept) => {
    accept({ path: 'member.txt', declaredBytes: bytes.length, compressedBytes: bytes.length, ok: true,
      bytes, format: 'txt', sha256: 'a'.repeat(64), extraction: extractText('txt', bytes) });
    return { status: 'succeeded', archive: { ok: true }, exitCode: 1 };
  });
  try {
    expect(await app.send()).toMatchObject({ status: 200 });
    const state = uploads.readStageState(app.session);
    if (!state) throw new Error('Expected live stage state');
    const [survivor] = state.uploads.keys();
    const fill = [uploads.reserveUpload(state, 8 * MiB), uploads.reserveUpload(state, 8 * MiB),
      uploads.reserveUpload(state, 8 * MiB - 4 - syntheticArchive.length - bytes.length + 1)];
    expect(await stageArchive(app)).toEqual({ status: 413, body: { ok: false, error: 'upload_refused' } });
    expect([...state.uploads.keys()]).toEqual([survivor]);
    fill[2].release();
    const exact = uploads.reserveUpload(state, 8 * MiB - 4 - syntheticArchive.length - bytes.length);
    expect(await stageArchive(app)).toMatchObject({ status: 200, body: { accepted: 1 } });
    expect(() => uploads.reserveUpload(state, 1)).toThrow();
    exact.release();
    fill[0].release();
    fill[1].release();
  } finally { worker.mockRestore(); await app.close(); }
});

test('a busy parser returns a retryable refusal without staging the file as invalid', async () => {
  const app = await fixture();
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'run').mockResolvedValueOnce({
    status: 'unavailable', gap: { code: 'resource_limit', detail: 'parser_queue_limit_exceeded' }, exitCode: -1,
  });
  try {
    expect(await app.send()).toEqual({ status: 503, body: { ok: false, error: 'upload_refused' } });
    expect(uploads.readStageState(app.session)?.uploads.size).toBe(0);
    expect(await app.send()).toMatchObject({ status: 200, body: { accepted: 1, refused: 0 } });
  } finally { worker.mockRestore(); await app.close(); }
});

test.each([['archive_budget', 413], ['corrupt', 400]] as const)(
  'an archive %s terminal result has the corresponding refusal status and rolls back its rows', async (reason, status) => {
    const app = await fixture();
    const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementationOnce(async (_archive, accept) => {
      accept(refusedMembers(16)[0]);
      return { status: 'succeeded', archive: { ok: false, reason }, exitCode: 1 };
    });
    try {
      expect(await app.send()).toMatchObject({ status: 200 });
      const state = uploads.readStageState(app.session);
      if (!state) throw new Error('Expected live stage state');
      const [survivor] = state.uploads.keys();
      const previousManifestBytes = uploads.stagedManifestBytes(state);
      expect(await stageArchive(app)).toEqual({ status, body: { ok: false, error: 'upload_refused' } });
      expect([...state.uploads.keys()]).toEqual([survivor]);
      expect(uploads.stagedManifestBytes(state)).toBe(previousManifestBytes);
      expect(await stageArchive(app)).toMatchObject({ status: 200, body: { accepted: 1, refused: 0 } });
    } finally { worker.mockRestore(); await app.close(); }
  },
);

test('two HTTP uploads race for the last slot, and only the winner starts a worker', async () => {
  const app = await fixture();
  const row = refusedMembers(16)[0];
  let notifyStarted = (_: (result: MemberOutcome) => boolean) => {};
  let notifyAborted = () => {};
  const started = new Promise<(result: MemberOutcome) => boolean>(resolve => { notifyStarted = resolve; });
  const aborted = new Promise<void>(resolve => { notifyAborted = resolve; });
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementationOnce(async (_archive, accept, options) => {
    notifyStarted(accept);
    await new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
    notifyAborted();
    return { status: 'cancelled', exitCode: 1 };
  });
  let client: http.ClientRequest | undefined;
  try {
    expect(await app.send()).toMatchObject({ status: 200 });
    const state = uploads.readStageState(app.session);
    if (!state) throw new Error('Expected live stage state');
    const fill = Array.from({ length: uploads.MAX_STAGED_UPLOADS - 2 }, () => uploads.reserveUpload(state, 0));
    const held = app.hold(syntheticArchive.length, 'archive.zip');
    client = held.request;
    client.end(syntheticArchive);
    const late = await started;
    expect(await stageArchive(app)).toMatchObject({ status: 413 });
    expect(worker).toHaveBeenCalledTimes(1);
    client.destroy();
    await aborted;
    await new Promise(resolve => setImmediate(resolve));
    expect(await stageArchive(app)).toMatchObject({ status: 200 });
    expect(late(row)).toBe(false);
    expect(await stageArchive(app)).toMatchObject({ status: 413 });
    expect(state.uploads.size).toBe(2);
    for (const lease of fill) lease.release();
  } finally { client?.destroy(); worker.mockRestore(); await app.close(); }
});

test('the HTTP timeout restores the byte budget while a contending upload reads no bytes', async () => {
  const app = await fixture({ timeoutMs: 400 });
  const held = app.hold(8 * MiB);
  try {
    while (!uploads.readStageState(app.session)) {
      await new Promise(resolve => setImmediate(resolve));
      if (held.request.destroyed) throw new Error('Held upload never obtained a stage reservation');
    }
    const state = uploads.readStageState(app.session);
    if (!state) throw new Error('Expected pending upload stage');
    const fill = [uploads.reserveUpload(state, 8 * MiB), uploads.reserveUpload(state, 8 * MiB)];
    app.read.mockClear();
    expect(await app.send()).toMatchObject({ status: 413 });
    expect(app.read).not.toHaveBeenCalled();
    expect(await held.response).toBe(408);
    const restored = uploads.reserveUpload(state, 8 * MiB);
    restored.release();
    for (const lease of fill) lease.release();
  } finally { held.request.destroy(); await app.close(); }
});

test('session reclaim removes the stage and releases its leases', async () => {
  const app = await fixture();
  try {
    expect(await app.send()).toMatchObject({ status: 200 });
    const state = uploads.readStageState(app.session);
    if (!state) throw new Error('Expected live stage state');
    const pending = uploads.reserveUpload(state, MiB);
    expect(await app.store.release(app.session.id)).toBe(true);
    expect(uploads.readStageState(app.session)).toBeUndefined();
    expect(state.uploads.size).toBe(0);
    expect(pending.signal.aborted).toBe(true);
  } finally { await app.close(); }
});

test('stages an archive through the parser worker with bounded XML and PDF extractions', async () => {
  const app = await fixture();
  try {
    const pdf = parserFixtures().find(([format]) => format === 'pdf');
    if (!pdf) throw new Error('Missing synthetic PDF');
    const archive = fixtureZip({ 'note.xml': '<record>Generated XML</record>', 'page.pdf': pdf[1] });
    const accepted = await app.send({ 'X-Blueprint-Filename': 'archive.zip' }, archive);
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, accepted: 2, refused: 0 } });
    const state = uploads.readStageState(app.session);
    const [staged] = state?.uploads.values() ?? [];
    expect(staged?.members).toMatchObject([
      { path: 'note.xml', ok: true, source: { format: 'xml', extraction: { passages: [{ text: 'Generated XML' }] } } },
      { path: 'page.pdf', ok: true, source: { format: 'pdf', extraction: { passages: [{ text: 'Synthetic PDF' }] } } },
    ]);
    expect(JSON.stringify(accepted.body)).not.toContain('Generated XML');
    expect(JSON.stringify(accepted.body)).not.toContain('Synthetic PDF');
  } finally { await app.close(); }
});

test('manifest limit admits exact UTF-8 charge and rolls back one byte over beside a surviving upload', async () => {
  const app = await fixture();
  let rows = refusedMembers(480);
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementation(async (_bytes, accept) => {
    for (const row of rows) if (!accept(row)) break;
    return { status: 'succeeded', archive: { ok: true }, exitCode: 1 };
  });
  try {
    expect(await stageArchive(app)).toMatchObject({ status: 200 });
    const state = uploads.readStageState(app.session);
    if (!state) throw new Error('Expected live stage state');
    expect(state.uploads.size).toBe(1);
    const [survivor] = state.uploads.keys();
    rows = refusedMembers(16);
    expect(await stageArchive(app)).toMatchObject({ status: 200 });
    const exactExtra = uploads.MAX_STAGED_MANIFEST_BYTES - uploads.stagedManifestBytes(state);
    expect(exactExtra).toBeGreaterThan(0);
    expect(exactExtra).toBeLessThan(256 * (512 - 16));
    const probe = [...state.uploads.keys()].find(id => id !== survivor);
    if (!probe) throw new Error('Expected independent upload identity');
    expect(uploads.removeStagedUpload(state, probe)).toBe(true);

    rows = refusedMembers(16, exactExtra + 1);
    expect((await stageArchive(app)).status).toBeGreaterThanOrEqual(400);
    expect([...state.uploads.keys()]).toEqual([survivor]);
    rows = refusedMembers(16, exactExtra);
    expect(await stageArchive(app)).toMatchObject({ status: 200 });
    expect(uploads.stagedManifestBytes(state)).toBe(256 * 1024);
  } finally { worker.mockRestore(); await app.close(); }
});

test('provisional manifest rows consume the shared budget during a concurrent upload', async () => {
  const app = await fixture();
  let notifyStarted = () => {};
  let release = () => {};
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  const done = new Promise<void>(resolve => { release = resolve; });
  const partial = refusedMembers(450);
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementation(async (_bytes, accept) => {
    for (const row of partial) if (!accept(row)) break;
    return { status: 'succeeded', archive: { ok: true }, exitCode: 1 };
  }).mockImplementationOnce(async (_bytes, accept) => {
    for (const row of partial) if (!accept(row)) break;
    notifyStarted();
    await done;
    return { status: 'succeeded', archive: { ok: true }, exitCode: 1 };
  });
  try {
    const pending = stageArchive(app);
    await started;
    const state = uploads.readStageState(app.session);
    expect(state?.uploads.size).toBe(0);
    expect(await stageArchive(app)).toMatchObject({ status: 413 });
    expect(state?.uploads.size).toBe(0);
    release();
    expect(await pending).toMatchObject({ status: 200 });
    expect(state?.uploads.size).toBe(1);
  } finally { release(); worker.mockRestore(); await app.close(); }
});

test.each([{ ok: true }, { ok: false, reason: 'archive_budget' }] as const)('replacement rejects a late archive result (ok: $ok)', async archive => {
  const app = await fixture();
  let notifyStarted = () => {};
  let allowWorker = () => {};
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  const workerDone = new Promise<void>(resolve => { allowWorker = resolve; });
  const worker = jest.spyOn(ParserWorkerHost.prototype, 'runArchive').mockImplementationOnce(async (_bytes, accept) => {
    accept({ path: 'tentative.txt', declaredBytes: 0, compressedBytes: 0, ok: false, reason: 'unsupported_type' });
    notifyStarted();
    await workerDone;
    return { status: 'succeeded', archive, exitCode: 1 };
  });
  try {
    expect(await app.send()).toMatchObject({ status: 200 });
    const prior = uploads.readStageState(app.session);
    expect(prior?.uploads.size).toBe(1);
    const pending = stageArchive(app);
    const earlier = await Promise.race([started.then(() => 'started'), pending.then(() => 'finished')]);
    expect(earlier).toBe('started');
    expect(prior?.uploads.size).toBe(1);
    app.session.document = emptyEngagement('eng_' + '2'.repeat(8));
    app.host.replaceDocument(app.session);
    allowWorker();
    expect(await pending).toMatchObject({ status: 403, body: { ok: false } });
    expect(prior?.uploads.size).toBe(0);
    expect(await app.send()).toMatchObject({ status: 200 });
    expect(uploads.readStageState(app.session)).not.toBe(prior);
  } finally { allowWorker(); worker.mockRestore(); await app.close(); }
});
