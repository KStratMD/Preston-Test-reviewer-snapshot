import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createWorkbenchServer, CATALOG_BODY, SMALL_BODY } from '../../../../src/blueprint/workbench/server';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { syntheticCatalog } from '../design/fixtures';
import * as catalogModule from '../../../../src/blueprint/design/catalog';
import { installNetworkGuard } from '../design/networkGuard';

let restoreNetwork:()=>void=()=>undefined;
beforeAll(()=>{restoreNetwork=installNetworkGuard({allowLoopback:true});});
afterAll(()=>{restoreNetwork();});

type Wire = { status: number; body: Record<string, unknown>; text: string };
async function host() {
  jest.useRealTimers(); let serial = 0;
  const store = new SessionStore(() => 1000000);
  const api = createWorkbenchApi({ store, runner: { run: jest.fn(async () => { throw Error('unexpected compute'); }), terminateFor: async () => undefined }, authoring: { now: () => '2026-01-01T00:00:00.000Z', newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}` }, now: () => '2026-01-01T00:00:00.000Z' });
  const server = createWorkbenchServer({ api }); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const send = (path: string, raw = '', override: Record<string, string | undefined> = {}, method = 'POST', chunked = false): Promise<Wire> => new Promise((resolve, reject) => {
    const headers: Record<string, string | undefined> = { 'x-workbench-token': token, 'x-workbench-session': sessionId, 'x-workbench-epoch': '0', origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...(chunked ? {} : { 'content-length': String(Buffer.byteLength(raw)) }), ...override };
    for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key];
    const request = http.request({ hostname: '127.0.0.1', port, path, method, headers }, response => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(chunk)); response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8'); let body: Record<string, unknown> = {};
        try { body = JSON.parse(text); } catch { /* HTML bootstrap only. */ }
        resolve({ status: response.statusCode ?? 0, body, text });
      });
    });
    request.on('error', reject);
    if (chunked) { for (let offset = 0; offset < raw.length; offset += 32768) request.write(raw.slice(offset, offset + 32768)); request.end(); }
    else request.end(raw);
  });
  let token = ''; let sessionId = '';
  const bootstrap = await send('/', '', {}, 'GET'); token = bootstrap.text.match(/name="workbench-token" content="([a-f0-9]{64})"/)?.[1] ?? ''; expect(token).toHaveLength(64);
  const created = await send('/api/workbench/sessions', JSON.stringify({ create: { title: 'Synthetic transport', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' } }));
  expect(created.status).toBe(200); sessionId = (created.body.session as { sessionId: string }).sessionId;
  const tokens = { expectedSnapshot: created.body.snapshot, expectedCatalogGeneration: 0, expectedBindingsGeneration: 0 };
  const close = async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); };
  return { send, tokens, close, api, session: store.getLive(sessionId) };
}

it('imports an escape-heavy exact 2 MiB catalog through the planned base64 transport', async () => {
  expect(CATALOG_BODY).toBe(4 * Math.ceil(2097152 / 3) + 65536); const h = await host();
  try {
    const catalog = syntheticCatalog(); const field = catalog.systems[0].objects[0].fields[0];
    catalog.systems[0].objects[0].fields = Array.from({ length: 800 }, (_, i) => ({ ...field, path: `field${i}`, description: '"'.repeat(1000) }));
    const raw = JSON.stringify(catalog); expect(raw.length).toBeLessThan(2097152);
    const text = raw + ' '.repeat(2097152 - raw.length); expect(Buffer.byteLength(text)).toBe(2097152);
    expect(Buffer.byteLength(JSON.stringify(text))).toBeGreaterThan(2097152);
    const body = JSON.stringify({ ...h.tokens, fileBase64: Buffer.from(text).toString('base64') });
    expect(Buffer.byteLength(body)).toBeGreaterThan(SMALL_BODY); expect(Buffer.byteLength(body)).toBeLessThan(CATALOG_BODY);
    const response = await h.send('/api/workbench/session/catalog/import', body); expect(response.status).toBe(200); expect(response.body.catalogGeneration).toBe(1);
    expect(response.body.document).not.toHaveProperty('design'); expect(JSON.stringify(response.body.document)).not.toContain('synthetic-order-catalog');
  } finally { await h.close(); }
});
it.each(['length', 'stream'] as const)('rejects oversized encoded %s upload before API/parser', async mode => {
  const h = await host(); const parse = jest.spyOn(catalogModule, 'parseCatalogText'); const handle = jest.spyOn(h.api, 'handle');
  try {
    const response = await h.send('/api/workbench/session/catalog/import', mode === 'stream' ? ' '.repeat(CATALOG_BODY + 1) : '', mode === 'length' ? { 'content-length': String(CATALOG_BODY + 1) } : {}, 'POST', mode === 'stream');
    expect(response).toMatchObject({ status: 413, body: { ok: false, error: 'Body too large' } }); expect(parse).not.toHaveBeenCalled(); expect(handle).not.toHaveBeenCalled(); expect(h.session?.catalogGeneration).toBe(0);
  } finally { await h.close(); }
});
it.each(['catalog/import', 'catalog/clear', 'catalog/bind', 'design/diagnostics', 'design/test-drafts', 'design/test-review'])('enforces token/Host/Origin/session/method/epoch on %s', async action => {
  const h = await host(); const path = `/api/workbench/session/${action}`;
  try {
    const deniedHeaders:Record<string,string|undefined>[] = [{ 'x-workbench-token': 'invalid' }, { host: 'example.invalid' }, { origin: 'https://example.invalid' }, { 'x-workbench-session': undefined }];
    for (const override of deniedHeaders) expect((await h.send(path, '{}', override)).status).toBe(403);
    expect((await h.send(path, '', {}, 'GET')).status).toBe(405);
    expect((await h.send(path, '{}', { 'x-workbench-epoch': undefined })).status).toBe(422);
    expect((await h.send(path, '{}', { 'x-workbench-epoch': '1' })).status).toBe(409);
  } finally { await h.close(); }
});
it('distinguishes malformed transport JSON from strict parsed-body errors and keeps small routes bounded', async () => {
  const h = await host();
  try {
    expect(await h.send('/api/workbench/session/design/diagnostics', '{')).toMatchObject({ status: 400, body: { ok: false } });
    expect((await h.send('/api/workbench/session/design/diagnostics', '{')).body).toEqual({ ok: false });
    expect((await h.send('/api/workbench/session/design/diagnostics', 'null')).body).toEqual({ ok: false, error: 'invalid_request' });
    expect((await h.send('/api/workbench/session/design/diagnostics', ' '.repeat(SMALL_BODY + 1))).status).toBe(413);
    expect(() => http.request('https://example.invalid')).toThrow('NETWORK_DENIED');
  } finally { await h.close(); }
});
it.each([Buffer.from([0xff]).toString('base64'), 'Zh==', 'AA=A', Buffer.alloc(2097153, 32).toString('base64')])('rejects invalid transport catalog before parser', async encoded => {
  const h = await host(); const parse = jest.spyOn(catalogModule, 'parseCatalogText');
  try { const result = await h.send('/api/workbench/session/catalog/import', JSON.stringify({ ...h.tokens, fileBase64: encoded })); expect(result.status).toBe(encoded.length > 10 ? 413 : 422); expect(parse).not.toHaveBeenCalled(); expect(h.session?.design).toBeUndefined(); }
  finally { await h.close(); }
});
