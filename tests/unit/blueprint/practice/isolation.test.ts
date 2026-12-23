import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import ts from 'typescript';
import { serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { initialState, serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { T_LEARNER } from './support';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';

beforeEach(() => { jest.useRealTimers(); });
const request = (port: number, route: string, method = 'GET', body = '', headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...(method === 'POST' ? { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' } : {}), ...headers } }, res => { let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text })); }); req.on('error', reject); req.end(body);
});
const token = async (port: number, name: string) => (await request(port, '/')).body.match(new RegExp(`name="${name}" content="([a-f0-9]{64})"`))?.[1] ?? '';

async function crossChecks(p: number, q: number, w: number) {
    const [tp, tq, tw] = await Promise.all([token(p, 'practice-token'), token(q, 'practice-token'), token(w, 'workbench-token')]);
    expect(new Set([tp, tq, tw]).size).toBe(3); expect(tp).toMatch(/^[a-f0-9]{64}$/);
    const ph = { 'X-Practice-Token': tp }; const wh = { 'X-Workbench-Token': tw };
    const created = await request(p, '/api/practice/sessions', 'POST', JSON.stringify({ scenarioId: 'order-to-cash-discovery', path: 'discovery' }), ph);
    expect(created.status).toBe(200); const practice = JSON.parse(created.body); const pid = practice.session.sessionId as string;
    const ordinaryResponse = await request(w, '/api/workbench/sessions', 'POST', JSON.stringify({ create: { title: 'ORDINARY-SENTINEL-TITLE', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'lead' } }), wh);
    expect(ordinaryResponse.status).toBe(200); const ordinary = JSON.parse(ordinaryResponse.body); const oid = ordinary.session.sessionId as string;
    expect((await request(p, '/api/practice/catalog', 'GET', '', { 'X-Practice-Token': tq })).status).toBe(403);
    expect((await request(q, '/api/practice/catalog', 'GET', '', ph)).status).toBe(403);
    expect((await request(w, '/api/workbench/session', 'GET', '', { 'X-Workbench-Token': tp, 'X-Workbench-Session': oid })).status).toBe(403);
    const pr = `/api/practice/sessions/${pid}`; const ps = { ...ph, 'X-Practice-Session': pid };
    expect((await request(p, `${pr}/keep-working`, 'POST', '{}', { ...ps, Origin: `http://127.0.0.1:${w}` })).status).toBe(403);
    expect((await request(w, '/api/workbench/session/keep-working', 'POST', '{}', { ...wh, 'X-Workbench-Session': oid, Origin: `http://127.0.0.1:${p}` })).status).toBe(403);
    expect((await request(q, pr, 'GET', '', { 'X-Practice-Token': tq, 'X-Practice-Session': pid })).status).toBe(404);
    expect((await request(p, `/api/practice/sessions/${oid}`, 'GET', '', { ...ph, 'X-Practice-Session': oid })).status).toBe(404);
    expect((await request(p, `/api/practice/sessions/${oid}`, 'GET', '', ps)).status).toBe(403);
    expect((await request(w, '/api/workbench/session', 'GET', '', { ...wh, 'X-Workbench-Session': pid })).status).toBe(404);
    expect((await request(p, '/api/workbench/session', 'GET', '', ph)).status).toBe(404);
    expect((await request(w, '/api/practice/catalog', 'GET', '', wh)).status).toBe(404);
    const scenario = loadScenarioRepository().get('order-to-cash-discovery', 1); if (!scenario) throw new Error('missing scenario');
    const practiceFile = serializePracticeState(scenario, initialState(scenario), T_LEARNER);
    expect((await request(w, '/api/workbench/sessions', 'POST', JSON.stringify({ fileBase64: Buffer.from(practiceFile).toString('base64') }), wh)).status).toBe(422);
    const wrong = await request(p, '/api/practice/sessions', 'POST', JSON.stringify({ restore: serializeEngagement(ordinary.document, T_LEARNER) }), ph);
    expect(wrong.status).toBe(422); expect(wrong.body).not.toContain('ORDINARY-SENTINEL-TITLE');
    const edited = await request(p, `${pr}/edit`, 'POST', JSON.stringify({ expectedRevision: practice.session.revision, expectedEpoch: practice.session.epoch, edit: { op: 'set_context', patch: { purpose: 'Synthetic practice purpose' } } }), ps);
    expect(edited.status).toBe(200);
    expect((await request(p, `${pr}/release`, 'POST', '{}', ps)).status).toBe(200);
    const after = await request(w, '/api/workbench/session', 'GET', '', { ...wh, 'X-Workbench-Session': oid });
    expect(after.status).toBe(200); const current = JSON.parse(after.body);
    expect(current.document).toEqual(ordinary.document); expect(current.session.revision).toBe(ordinary.session.revision);
}

it('isolates processes, tokens, origins, sessions, routes, formats and ordinary revision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-isolation-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="practice-token" content="__PRACTICE_TOKEN__">');
  const children: ChildProcess[] = [];
  const start = (mode: string) => new Promise<number>((resolve, reject) => {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_ENV: 'test' };
    const child = fork(path.join(__dirname, 'host-child.cjs'), [mode, dir], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env }); children.push(child);
    let errors = ''; child.stderr?.on('data', chunk => { errors += chunk.toString(); });
    const timer = setTimeout(() => reject(new Error(`child did not start: ${errors}`)), 30000);
    child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`child exited ${code}: ${errors}`)); });
    child.once('message', message => { clearTimeout(timer); resolve((message as { port: number }).port); });
  });
  try {
    const [p, q, w] = await Promise.all([start('practice'), start('practice'), start('ordinary')]);
    expect(new Set(children.map(child => child.pid)).size).toBe(3);
    await crossChecks(p, q, w);
  } finally {
    await Promise.all(children.map(child => new Promise<void>(resolve => { if (child.exitCode !== null) { resolve(); return; } child.once('exit', () => resolve()); child.disconnect(); setTimeout(() => { child.kill(); resolve(); }, 5000).unref(); })));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

it('isolates separate server instances in one process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-isolation-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="practice-token" content="__PRACTICE_TOKEN__">');
  const ordinaryApi = createWorkbenchApi({ store: new SessionStore(), authoring: defaultAuthoringDeps, now: () => new Date().toISOString(), runner: { run: async () => {}, terminateFor: async () => {} } });
  const servers = [createPracticeServer({ assetDir: dir }), createPracticeServer({ assetDir: dir }), createWorkbenchServer({ api: ordinaryApi })];
  try {
    const ports = await Promise.all(servers.map(server => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))));
    await crossChecks(ports[0], ports[1], ports[2]);
  } finally {
    await Promise.all(servers.map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

// This tripwire checks direct module references in practice runtime files, not their transitive dependencies.
const forbidden = (source: string) => {
  const file = ts.createSourceFile('probe.ts', source, ts.ScriptTarget.Latest, true); const errors: string[] = [];
  const inspect = (specifier: string) => { if (/(?:^|\/)workbench(?:\/|$)|(?:^|\/)tests?(?:\/|$)|fixtures?/i.test(specifier)) errors.push(specifier); };
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) inspect(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) { const arg = node.arguments[0]; if (arg && ts.isStringLiteralLike(arg)) inspect(arg.text); else errors.push('dynamic module reference'); }
    if (ts.isImportEqualsDeclaration(node)) errors.push('import equals');
    ts.forEachChild(node, visit);
  }; visit(file); return errors;
};
it('direct dependency tripwire rejects ordinary transport, lifecycle, adapter and test fixtures', () => {
  const dir = path.resolve('src/blueprint/practice');
  for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.ts'))) expect({ name, errors: forbidden(fs.readFileSync(path.join(dir, name), 'utf8')) }).toEqual({ name, errors: [] });
  for (const spec of ['../workbench/server', '../workbench/api', '../workbench/ui/lifecycle', '../workbench/ui/ordinary-adapter', '../../../tests/fixtures/blueprint-practice/busy-worker.cjs']) expect(forbidden(`import value from '${spec}';`)).toEqual([spec]);
  expect(forbidden("const x = require('../workbench/server');")).toEqual(['../workbench/server']);
});
