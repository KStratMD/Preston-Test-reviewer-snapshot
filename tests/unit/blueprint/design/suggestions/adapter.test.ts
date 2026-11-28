import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createDesignSuggestionAdapter, type DesignSuggestionAdapter } from '../../../../../src/blueprint/design/suggestions/adapter';
import { parseDesignReplayScript } from '../../../../../src/blueprint/design/suggestions/replay';
import type { SuggestionRequest, SuggestionAttempt } from '../../../../../src/blueprint/design/suggestions/types';
import type { DeepReadonly } from '../../../../../src/blueprint/discovery/limits';
import type { DesignClock } from '../../../../../src/blueprint/design/limits';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { installNetworkGuard } from '../networkGuard';

const request: SuggestionRequest = { requestVersion: 1, task: 'field_mapping_suggestions', source: { objectKey: 'source', fields: [] }, target: { objectKey: 'target', fields: [] }, mappedTargetKeys: [], allowedTransformations: ['direct', 'lookup'], optInKeys: [] };
const digest = digestCanonical(request);
const signal = () => new AbortController().signal;
function clock() {
  const jobs = new Map<number, () => void>(); let next = 0;
  const delays: number[] = [];
  const value: DesignClock = { now: () => 0, schedule: (ms, run) => { delays.push(ms); const id = next++; jobs.set(id, run); return () => { jobs.delete(id); }; } };
  return { value, jobs, delays, flush: () => { for (const [id, run] of [...jobs]) { jobs.delete(id); run(); } } };
}
const entry = (attempt = 1, outcome: unknown = { kind: 'response', body: { responseVersion: 1, suggestions: [] } }, delayMs = 0, ignoreAbort = false) => ({ requestDigest: digest, attempt, delayMs, ignoreAbort, outcome });
const script = (entries = [entry()]) => ({ format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'synthetic-adapter', provenance: 'scripted_mock', entries });
const replay = (input: unknown, c = clock()) => createDesignSuggestionAdapter({ mode: 'replay', script: input, clock: c.value });
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());

it('default is inert and exact four-argument async interface returns unavailable', async () => {
  const adapter: DesignSuggestionAdapter = createDesignSuggestionAdapter();
  const invoke: (r: DeepReadonly<SuggestionRequest>, d: string, a: number, s: AbortSignal) => Promise<SuggestionAttempt> = adapter.suggest;
  const pending = invoke(request, digest, 1, signal());
  expect(pending).toBeInstanceOf(Promise);
  await expect(pending).resolves.toEqual({ kind: 'unavailable', reason: 'not_configured' });
  expect(adapter.descriptor).toEqual({ adapterId: 'design-inert-v1', mode: 'inert', egress: 'none', dataUseRow: 'A4', provenance: 'none', scriptId: null, scriptSha256: null });
  expect(Object.isFrozen(adapter.descriptor)).toBe(true);
});
it('inert reads no argument and schedules no timers, clock work or I/O', async () => {
  const unread = new Proxy({}, { get: () => { throw Error('argument_read'); } });
  const timer = jest.spyOn(globalThis, 'setTimeout'); const interval = jest.spyOn(globalThis, 'setInterval');
  const immediate = jest.spyOn(globalThis, 'setImmediate'); const microtask = jest.spyOn(globalThis, 'queueMicrotask');
  const result = createDesignSuggestionAdapter().suggest(unread as SuggestionRequest, unread as unknown as string, unread as unknown as number, unread as AbortSignal);
  await expect(result).resolves.toEqual({ kind: 'unavailable', reason: 'not_configured' });
  for (const spy of [timer, interval, immediate, microtask]) expect(spy).not.toHaveBeenCalled();
});
it.each([null, {}, { mode: 'provider' }, { mode: 'REPLAY' }, { mode: 'inert', script: {} }])('refuses invalid factory configuration %p', config => {
  expect(() => createDesignSuggestionAdapter(config as Parameters<typeof createDesignSuggestionAdapter>[0])).toThrow(TypeError);
});
it('actual network guard blocks network after adapter import and invocation', async () => {
  await createDesignSuggestionAdapter().suggest(request, digest, 1, signal());
  expect(() => fetch('https://example.invalid')).toThrow('NETWORK_DENIED');
  expect(() => http.request('http://127.0.0.1')).toThrow('NETWORK_DENIED');
});
it('serves identical canonical request at distinct host attempts once each', async () => {
  const adapter = replay(script([entry(1, { kind: 'response', body: { first: true } }), entry(2, { kind: 'response', body: ['second'] })]));
  await expect(adapter.suggest(request, digest, 1, signal())).resolves.toEqual({ kind: 'ok', body: { first: true } });
  await expect(adapter.suggest(request, digest, 2, signal())).resolves.toEqual({ kind: 'ok', body: ['second'] });
  await expect(adapter.suggest(request, digest, 1, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'replay_entry_reused' });
  await expect(adapter.suggest(request, digest, 3, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'replay_entry_missing' });
  await expect(adapter.suggest(request, '0'.repeat(64), 1, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'replay_entry_missing' });
});
it('failure stays unavailable and malformed JSON-shaped response bodies are preserved', async () => {
  const adapter = replay(script([entry(1, { kind: 'failure' }), entry(2, { kind: 'response', body: { malformed: ['scripted'] } })]));
  await expect(adapter.suggest(request, digest, 1, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'adapter_failure' });
  await expect(adapter.suggest(request, digest, 2, signal())).resolves.toEqual({ kind: 'ok', body: { malformed: ['scripted'] } });
});
it('hang never settles or schedules even after abort and is consumed once', async () => {
  const c = clock(), controller = new AbortController();
  const adapter = replay(script([entry(1, { kind: 'hang' }, 10)]), c);
  let settled = false; void adapter.suggest(request, digest, 1, controller.signal).then(() => { settled = true; });
  controller.abort(); c.flush(); await Promise.resolve(); await Promise.resolve();
  expect(settled).toBe(false); expect(c.delays).toEqual([]);
  await expect(adapter.suggest(request, digest, 1, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'replay_entry_reused' });
});
it('delays only on injected clock and detaches frozen provenance/body from caller mutation', async () => {
  const c = clock(), input = script([entry(1, { kind: 'response', body: { nested: ['original'] } }, 17)]);
  const parsed = parseDesignReplayScript(input); expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw Error('parse');
  const adapter = replay(input, c), before = JSON.stringify(adapter.descriptor);
  input.scriptId = 'changed'; input.entries[0].outcome = { kind: 'failure' };
  expect(Object.isFrozen(parsed.script.entries[0].outcome)).toBe(true);
  expect(Object.isFrozen(adapter.descriptor)).toBe(true);
  expect(adapter.descriptor).toMatchObject({ mode: 'replay', adapterId: 'design-replay-v1', egress: 'none', dataUseRow: 'A5', provenance: 'scripted_mock', scriptId: 'synthetic-adapter', scriptSha256: parsed.scriptSha256 });
  expect(parsed.scriptSha256).toBe(digestCanonical(parsed.script));
  let settled = false; const pending = adapter.suggest(request, digest, 1, signal()).then(value => { settled = true; return value; });
  await Promise.resolve(); expect(settled).toBe(false); expect(c.delays).toEqual([17]);
  c.flush(); await expect(pending).resolves.toEqual({ kind: 'ok', body: { nested: ['original'] } });
  expect(JSON.stringify(adapter.descriptor)).toBe(before);
});
it.each([false, true])('abort handling and listener cleanup, ignoreAbort=%s', ignoreAbort => {
  const c = clock(), controller = new AbortController();
  const add = jest.spyOn(controller.signal, 'addEventListener'); const remove = jest.spyOn(controller.signal, 'removeEventListener');
  const adapter = replay(script([entry(1, { kind: 'response', body: null }, 10, ignoreAbort)]), c);
  const pending = adapter.suggest(request, digest, 1, controller.signal);
  controller.abort();
  expect(c.jobs.size).toBe(ignoreAbort ? 1 : 0);
  c.flush(); expect(ignoreAbort ? add.mock.calls.length : remove.mock.calls.length).toBe(ignoreAbort ? 0 : 1);
  return expect(pending).resolves.toEqual(ignoreAbort ? { kind: 'ok', body: null } : { kind: 'unavailable', reason: 'cancelled' });
});
it('normal delayed settlement removes its abort listener; preaborted calls consume the entry', async () => {
  const c = clock(), controller = new AbortController(), remove = jest.spyOn(controller.signal, 'removeEventListener');
  const adapter = replay(script([entry(1, { kind: 'response', body: 'late' }, 10), entry(2)]), c);
  const pending = adapter.suggest(request, digest, 1, controller.signal); c.flush();
  await expect(pending).resolves.toEqual({ kind: 'ok', body: 'late' }); expect(remove).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(adapter.suggest(request, digest, 2, controller.signal)).resolves.toEqual({ kind: 'unavailable', reason: 'cancelled' });
  await expect(adapter.suggest(request, digest, 2, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'replay_entry_reused' });
});
it('parser digest ignores object key ordering', () => {
  const input = script(); const reversed = Object.fromEntries(Object.entries(input).reverse());
  expect(parseDesignReplayScript(input)).toEqual(parseDesignReplayScript(reversed));
});
it.each([
  () => ({ ...script(), extra: 'SENTINEL' }), () => ({ ...script(), provenance: 'model' }),
  () => script([entry(), entry()]), () => script([entry(0)]), () => script([entry(11)]),
  () => script([{ ...entry(), requestDigest: digest.toUpperCase() }]),
  () => ({ ...script(), entries: [{ ...entry(), extra: true }] }), () => script([entry(1, { kind: 'failure', message: 'SENTINEL' })]),
  () => script([entry(1, { kind: 'response', body: undefined })]),
  () => script([entry(1, { kind: 'response', body: new Date() })]),
  () => script([entry(1, { kind: 'response', body: NaN })]),
  () => script([entry(1, { kind: 'response', body: { get text() { throw Error('SENTINEL'); } } })]),
  () => { const body: unknown[] = []; body.push(body); return script([entry(1, { kind: 'response', body })]); },
  () => script([entry(1, { kind: 'response', body: 'x'.repeat(256 * 1024) })]),
  () => script(Array.from({ length: 11 }, (_, i) => entry(i + 1))),
  () => script([entry(1, { kind: 'response', body: new Array(100000000) })]),
  () => script([entry(1, { kind: 'response', body: Array.from({ length: 1 }, (): unknown => undefined) })]),
  () => script([entry(1, { kind: 'response', body: { toJSON: () => ({}) } })]),
  () => { let body: unknown = null; for (let i = 0; i < 33; i++) body = [body]; return script([entry(1, { kind: 'response', body })]); },
])('strict bounded parser refuses malformed script without reflecting input %#', make => {
  const parsed = parseDesignReplayScript(make()); expect(parsed.ok).toBe(false);
  expect(JSON.stringify(parsed)).not.toContain('SENTINEL');
  expect(() => replay(make())).toThrow('Invalid design replay script');
});
it('replay construction is statically unreachable from launcher and package scripts', () => {
  const launcher = fs.readFileSync(path.resolve('scripts/blueprint-workbench.cjs'), 'utf8');
  expect(launcher).toMatch(/\.launch\('workbench'\)/);
  expect(launcher).not.toMatch(/replay|suggestionAdapter|createDesignSuggestionAdapter|mode\s*:/i);
  const scripts: Record<string, string> = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).scripts;
  for (const command of Object.values(scripts)) expect(command).not.toMatch(/design[^\n]*replay|suggestionAdapter|createDesignSuggestionAdapter/i);
});
it('capability intentions cannot select replay or change default inert behavior', async () => {
  const intention = { ai_design_assistance: { status: 'proposed' }, schema_tools: { status: 'proposed' } };
  for (const capabilities of [intention, {}]) {
    const r = { ...request, capabilities };
    const adapter = createDesignSuggestionAdapter();
    await expect(adapter.suggest(r, digest, 1, signal())).resolves.toEqual({ kind: 'unavailable', reason: 'not_configured' });
    expect(adapter.descriptor.mode).toBe('inert');
  }
});
