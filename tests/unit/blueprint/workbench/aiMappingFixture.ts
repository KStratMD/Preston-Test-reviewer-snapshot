import './isolatedListenerHome';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import type { ConsentClass, ConsentOptIn } from '../../../../src/blueprint/ai/authority';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import type { Session } from '../../../../src/blueprint/workbench/sessions';
import { body, setupLiveMappingDocument, T0 } from '../design/suggestions/fixtures';
import type { FieldOption, Suggestion } from '../../../../src/blueprint/design/suggestions/types';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';

export const secret = 'BLUEPRINT-MAPPING-FIXTURE-KEY-ONLY';
export const lookup = { source: 'Source mapping sentinel', target: 'Target mapping sentinel' };
export const values = { source: 'fixture-source-enum', target: 'fixture-target-enum' };
export const testPattern = 'sk-proj-' + 'TestABC123'.repeat(4);
export const mappingOptions: FieldOption[] = [
  { side: 'source', path: 'state', option: 'enum' },
  { side: 'source', path: 'state', option: 'description' },
  { side: 'target', path: 'state', option: 'enum' },
  { side: 'target', path: 'state', option: 'description' },
];
const disposals: (() => Promise<unknown>)[] = [];
beforeEach(() => jest.useRealTimers());
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
});

async function listen(server: http.Server): Promise<string> {
  disposals.push(() => {
    if (!server.listening) return Promise.resolve();
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

export async function mappingHost({
  description = lookup.source, targetDescription = lookup.target, grant = true, peerStatus = 200, suggestions,
  customize, extraDescriptions = 0, beforeReply,
}: {
  description?: string; targetDescription?: string; grant?: boolean; peerStatus?: number; suggestions?: Suggestion[];
  customize?: (document: EngagementDocument) => void; extraDescriptions?: number;
  beforeReply?: (requestNumber: number) => Promise<void>;
} = {}) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'blueprint-live-mapping-'));
  disposals.push(() => fs.rm(folder, { recursive: true, force: true }));
  const sent: Buffer[] = [];
  const provider = await listen(http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    sent.push(bytes);
    await beforeReply?.(sent.length);
    const { model } = JSON.parse(bytes.toString('utf8')) as { model: string };
    res.writeHead(peerStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(body(suggestions)) } }],
      usage: { prompt_tokens: 15, completion_tokens: 9 } }));
  }));
  let time = Date.now();
  const store = new SessionStore(() => time);
  const token = randomBytes(32).toString('hex');
  const host = createWorkbenchAiHost({ diagnosticsSafe: true, store, launchToken: token, preferencesDirectory: folder, environment: {} });
  const api = createWorkbenchApi({ store, aiHost: host, authoring: defaultAuthoringDeps, now: () => T0,
    runner: { run: async () => { throw Error('Unexpected compute'); }, terminateFor: async () => undefined } });
  const origin = await listen(createWorkbenchServer({ api, ai: { launchToken: token, host } }));
  async function post(route: string, command: unknown, headers: Record<string, string> = {}) {
    return fetch(origin + '/api/workbench/' + route, { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Workbench-Token': token, ...headers },
      body: JSON.stringify(command) });
  }
  const fixture = setupLiveMappingDocument();
  customize?.(fixture.doc);
  const extraPaths = Array.from({ length: extraDescriptions }, (_, index) => 'context' + index + '_' + 'd'.repeat(220));
  async function open(document = fixture.doc, bind = true) {
    const opened = await post('sessions', { fileBase64: Buffer.from(serializeEngagement(document, T0)).toString('base64') });
    expect(opened.status).toBe(200);
    const state = await opened.json() as { session: { sessionId: string }; mutationEpoch: number; snapshot: unknown };
    const id = state.session.sessionId;
    const headers = { 'X-Workbench-Session': id, 'X-Workbench-Epoch': String(state.mutationEpoch) };
    const live = store.getLive(id);
    if (!live) throw new Error('Expected admitted fixture session');
    const catalog = { ...fixture.catalog, systems: fixture.catalog.systems.map(system => ({ ...system,
      objects: system.objects.map((object, i) => ({ ...object, fields: [
        ...object.fields.map(field => field.path === 'state'
          ? { ...field, description: i === 0 ? description : targetDescription, enumValues: [i === 0 ? values.source : values.target] } : field),
        ...(i === 0 ? extraPaths.map(path => ({ ...object.fields[0], path, description: 'Synthetic context field' })) : []),
      ] })),
    })) };
    const tokens = () => ({ expectedSnapshot: state.snapshot, expectedCatalogGeneration: live.catalogGeneration,
      expectedBindingsGeneration: live.bindingsGeneration });
    const bindings = Object.fromEntries(fixture.doc.technical.objects.map((object, i) => [object.id,
      { systemKey: catalog.systems[0].systemKey, objectKey: catalog.systems[0].objects[i].objectKey }]));
    if (bind) {
      expect((await post('session/catalog/import', { ...tokens(), fileBase64: Buffer.from(JSON.stringify(catalog)).toString('base64') }, headers)).status).toBe(200);
      expect((await post('session/catalog/bind', { ...tokens(), bindings }, headers)).status).toBe(200);
    }
    return { live, headers, mappingId: fixture.doc.technical.mappings[0].id,
      ai: (route: string, value: unknown, overrides: Record<string, string> = {}) => post('sessions/' + id + '/ai/' + route, value, { ...headers, ...overrides }),
      legacy: (action: string, command: object) => post('session/design/suggest/' + action, {
        expectedRevision: live.document.revision.number, expectedSnapshot: state.snapshot, ...command,
      }, headers),
      prepareSave: () => post('session/save', { expectedSnapshot: state.snapshot }, headers),
      edit: (edit: object) => post('session/edit', { expectedSnapshot: state.snapshot, expectedRevision: live.document.revision.number, edit }, headers),
      replaceBindings: () => post('session/catalog/bind', { ...tokens(), bindings }, headers) };
  }
  const session = await open();
  const preferences = { generator: { kind: 'openai_compatible', canonicalBaseUrl: provider + '/v1', requestedModel: 'synthetic-model' }, caps: A7_LIMITS.launch };
  const apply = (requestedModel = preferences.generator.requestedModel) => post('ai/settings', { action: 'apply', enabled: true,
    preferences: { ...preferences, generator: { ...preferences.generator, requestedModel } } });
  expect((await apply()).status).toBe(200);
  async function generatorBinding() {
    const response = await post('ai/settings', { action: 'read' });
    expect(response.status).toBe(200);
    const { kind, canonicalBaseUrl, generation } = (await response.json()).settings.generator;
    return { role: 'generator', kind, canonicalBaseUrl, generation };
  }
  expect((await post('ai/key', { action: 'set', binding: await generatorBinding(), key: secret })).status).toBe(200);
  const binding = await generatorBinding();
  async function grantMapping(owner = session, optIns: ConsentOptIn[] = ['mappingEnums', 'fieldDescriptions'],
    dataClasses: ConsentClass[] = ['D1', 'D2']) {
    const response = await owner.ai('consent', { action: 'grant', authorizer: 'Synthetic operator', basis: 'Synthetic mapping fixture',
      features: [{ feature: 'mapping', dataClasses, roles: ['generator'], optIns }],
      recipients: [{ binding, nonForwardingConfirmed: true, restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } }] });
    expect(response.status).toBe(200);
  }
  if (grant) await grantMapping();
  function revokeWhenInstalled() {
    const original = store.withLive.bind(store);
    const spy = jest.spyOn(store, 'withLive').mockImplementation(<T>(live: Session, run: (current: Session, now: number) => T, activity?: boolean) => {
      const before = live.document;
      const result = original(live, run, activity);
      if (result.ok && live === session.live && live.document !== before) {
        spy.mockRestore();
        host.fenceSession(live);
      }
      return result;
    });
    return () => spy.mockRestore();
  }
  return { session, sent, open, grantMapping, apply, extraPaths, revokeWhenInstalled, advance(ms: number) { time += ms; } };
}

export async function approvedPreview(host: Awaited<ReturnType<typeof mappingHost>>, options: FieldOption[]) {
  const { session } = host;
  const sendsBeforePreview = host.sent.length;
  const response = await session.ai('mapping/preview', { mappingId: session.mappingId, options });
  expect(response.status).toBe(200);
  const { preview } = await response.json() as { preview: { handle: string; sha256: string; body: string } };
  expect(preview.sha256).toBe(createHash('sha256').update(preview.body, 'utf8').digest('hex'));
  expect(host.sent).toHaveLength(sendsBeforePreview);
  return preview;
}
