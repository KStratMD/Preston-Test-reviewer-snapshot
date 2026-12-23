import './isolatedListenerHome';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ConsentOptIn } from '../../../../src/blueprint/ai/authority';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { T0 } from '../engagement/fixtures';

async function listen(server: http.Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function close(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

/** Loopback test provider shared by the Q&A tests and the fictional training walkthrough. */
export function createTestProvider(model: string, respond: (
  request: { path: string; bytes: string },
) => Promise<{ content: string; tool_calls?: unknown[] }>): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const reply = await respond({ path: req.url ?? '', bytes: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model, choices: [{ finish_reason: reply.tool_calls ? 'tool_calls' : 'stop',
        message: { role: 'assistant', ...reply } }], usage: { prompt_tokens: 60, completion_tokens: 20 } }));
    } catch {
      res.writeHead(500).end();
    }
  });
}

export async function questionHost(initialReply: unknown, now?: () => number) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'workbench-question-'));
  const token = randomBytes(32).toString('hex');
  const store = new SessionStore(now);
  const host = createWorkbenchAiHost({ store, launchToken: token, diagnosticsSafe: true, preferencesDirectory: directory, environment: {} });
  const api = createWorkbenchApi({ store, aiHost: host, authoring: defaultAuthoringDeps, now: () => T0,
    runner: { run: async () => { throw new Error('Unexpected tool operation'); }, terminateFor: async () => undefined } });
  const app = createWorkbenchServer({ ai: { host, launchToken: token }, api });
  const sent: { path: string; bytes: string }[] = [];
  let raw = initialReply;
  let beforeReply: (() => Promise<void>) | undefined;
  const model = 'synthetic-question-model';
  const peer = createTestProvider(model, async request => {
    sent.push(request);
    await beforeReply?.();
    return { content: JSON.stringify(raw) };
  });
  const dispose = async () => {
    host.dispose();
    await Promise.all([close(peer), close(app)]);
    await fs.rm(directory, { recursive: true, force: true });
  };
  try {
    const browser = await listen(app);
    const provider = await listen(peer);
    const transport = { Origin: browser, 'X-Workbench-Token': token };
    async function post(route: string, body: unknown, headers = {}) {
      const response = await fetch(browser + '/api/workbench/' + route, {
        method: 'POST', headers: { ...transport, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      return { status: response.status, body: await response.json() };
    }
    const settings = await post('ai/settings', { action: 'apply', enabled: true, preferences: {
      generator: { kind: 'openai_compatible', canonicalBaseUrl: provider + '/v1', requestedModel: model },
      screener: { kind: 'local_decisions', canonicalBaseUrl: provider, requestedModel: 'synthetic-screener' },
      caps: A7_LIMITS.launch,
    } });
    expect(settings.status).toBe(200);
    async function generatorBinding() {
      const { kind, canonicalBaseUrl, generation } = (await post('ai/settings', { action: 'read' })).body.settings.generator;
      return { role: 'generator', kind, canonicalBaseUrl, generation };
    }
    expect((await post('ai/key', { action: 'set', binding: await generatorBinding(), key: 'WORKBENCH-QUESTION-FIXTURE-KEY' })).status).toBe(200);
    async function open(doc: EngagementDocument, optIns: ConsentOptIn[] = ['commercialFields', 'sourcePassages']) {
      const opened = await post('sessions', { fileBase64: Buffer.from(serializeEngagement(doc, T0)).toString('base64') });
      expect(opened.status).toBe(200);
      const id = opened.body.session.sessionId as string;
      const epoch = opened.body.mutationEpoch as number;
      const headers = { 'X-Workbench-Session': id, 'X-Workbench-Epoch': String(epoch) };
      const route = 'sessions/' + id + '/ai/';
      const ai = (action: string, body: unknown) => post(route + action, body, headers);
      const live = store.getLive(id);
      if (!live) throw new Error('Expected fixture session');
      async function inspect() {
        const response = await fetch(browser + '/api/workbench/session', { headers: { ...transport, ...headers } });
        expect(response.status).toBe(200);
        return response.json();
      }
      async function revisionAction(action: string, body: object = {}) {
        const current = await inspect();
        return post('session/' + action, { expectedRevision: current.session.revision, expectedSnapshot: current.snapshot, ...body }, headers);
      }
      async function replace(replacement: EngagementDocument) {
        const current = await inspect();
        const analyzed = await post('session/import/analyze', {
          expectedSnapshot: current.snapshot, fileBase64: Buffer.from(serializeEngagement(replacement, T0)).toString('base64'),
        }, headers);
        expect(analyzed.status).toBe(200);
        const applied = await post('session/import/apply', {
          mode: 'replace', confirmUnsaved: true, expectedSnapshot: analyzed.body.snapshot,
          analysisId: analyzed.body.analysisId, expectedRelease: analyzed.body.releaseGuard,
        }, headers);
        expect(applied).toMatchObject({ status: 200, body: { replaced: true, session: { sessionId: id } } });
        headers['X-Workbench-Epoch'] = String(applied.body.mutationEpoch);
      }
      const grant = async (options = optIns) => {
        const granted = await ai('consent', {
          action: 'grant', authorizer: 'Analyst', basis: 'Synthetic Q&A', features: [
            { feature: 'qa', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: options },
          ], recipients: [{ binding: await generatorBinding(), nonForwardingConfirmed: true,
            restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } }],
        });
        expect(granted).toMatchObject({ status: 200, body: { ok: true } });
      };
      await grant();
      async function upload(name: string, contents: string | Buffer) {
        const response = await fetch(browser + '/api/workbench/' + route + 'uploads', {
          method: 'POST', headers: { ...transport, ...headers, 'Content-Type': 'application/octet-stream', 'Sec-Fetch-Site': 'same-origin',
            'X-Blueprint-Filename': encodeURIComponent(name), 'X-Blueprint-Size': String(Buffer.byteLength(contents)) },
          body: typeof contents === 'string' ? contents : new Uint8Array(contents), signal: AbortSignal.timeout(8000),
        });
        return { status: response.status, body: await response.json() };
      }
      return { ai, live, grant, upload, inspect, revisionAction, replace };
    }
    return { open, sent, host, store, dispose,
      setReply(value: unknown) { raw = value; },
      delayReply(callback: () => Promise<void>) { beforeReply = callback; },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
