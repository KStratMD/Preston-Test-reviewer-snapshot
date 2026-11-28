import { SessionStore, SESSION_CAP, IDLE_MS, WARN_MS } from '../../../../src/blueprint/workbench/sessions';
import { emptyEngagement } from '../engagement/fixtures';

const setup = () => { let now = 1_000_000; return { store: new SessionStore(() => now), advance: (ms: number) => { now += ms; } }; };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

it('invalidates synchronously after inaccessibility and before asynchronous cleanup', async () => {
  const { store } = setup(), s = await store.create(emptyEngagement()); if (!s) throw Error('session');
  const events: string[] = []; let finish = () => {};
  Object.assign(s, { onInvalidate: () => { expect(store.getLive(s.id)).toBeUndefined(); events.push('invalidated'); } });
  s.onReclaim = () => { events.push('cleanup'); return new Promise<void>(resolve => { finish = resolve; }); };
  const released = store.release(s.id); expect(events).toEqual(['invalidated']);
  await tick(); expect(events).toEqual(['invalidated', 'cleanup']); finish(); await released;
});
it('expiry invalidation is synchronous even when worker cleanup is blocked', async () => {
  const { store, advance } = setup(), s = await store.create(emptyEngagement()); if (!s) throw Error('session');
  const invalidated = jest.fn(); let finish = () => {};
  Object.assign(s, { onInvalidate: invalidated }); s.onReclaim = () => new Promise<void>(resolve => { finish = resolve; });
  advance(IDLE_MS); expect(store.getLive(s.id)).toBeUndefined(); expect(invalidated).toHaveBeenCalledTimes(1);
  await tick(); finish(); await tick(); expect(store.size).toBe(0);
});
it('reentrant invalidation cannot start a duplicate reclaim and a throwing hook cannot strand cleanup', async () => {
  const { store } = setup(), s = await store.create(emptyEngagement()); if (!s) throw Error('session');
  const results: boolean[] = [], cleanup = jest.fn(async () => undefined);
  const invalidated = jest.fn(() => { void store.release(s.id).then(result => results.push(result)); throw Error('synthetic invalidation failure'); });
  Object.assign(s, { onInvalidate: invalidated }); s.onReclaim = cleanup;
  expect(await store.release(s.id)).toBe(true); expect(invalidated).toHaveBeenCalledTimes(1); expect(cleanup).toHaveBeenCalledTimes(1); expect(results).toEqual([false]);
});
it('exposes the same injected numeric time used by session expiry', async () => {
  const { store, advance } = setup(), s = await store.create(emptyEngagement()); if (!s) throw Error('session');
  expect(store.nowMillis()).toBe(1_000_000); advance(1234);
  expect(store.envelope(s).serverNow).toBe(new Date(store.nowMillis()).toISOString());
});

it('retains a failed expired reclaim while allowing spare capacity and retries it', async () => {
  const { store, advance } = setup();
  const expired = await store.create(emptyEngagement()); if (!expired) throw new Error('no session');
  expired.onReclaim = async () => { throw new Error('shutdown failed'); };
  advance(IDLE_MS);
  expect(await store.get(expired.id, false)).toBeUndefined();
  expect(store.size).toBe(1);
  const created = await Promise.all(Array.from({ length: 8 }, () => store.create(emptyEngagement())));
  expect(created.filter(Boolean)).toHaveLength(7);
  expect(store.size).toBe(8);
  expect(await store.get(expired.id, false)).toBeUndefined();
  expect(await store.sweep()).toEqual([]);
  expired.onReclaim = async () => {};
  expect(await store.sweep()).toEqual([expired.id]);
  expect(store.size).toBe(7);
  expect(await store.create(emptyEngagement())).toBeDefined();
  expect(store.size).toBe(8);
});

it('creates with spare capacity while shutdown is blocked and retains the worker slot', async () => {
  const { store, advance } = setup();
  const expired = await store.create(emptyEngagement()); if (!expired) throw new Error('no session');
  let finish = () => {}; expired.onReclaim = () => new Promise<void>(resolve => { finish = resolve; });
  advance(IDLE_MS);
  let result: unknown = 'pending';
  const creation = store.create(emptyEngagement()).then(s => { result = s; });
  await tick();
  expect(result).toEqual(expect.objectContaining({ id: expect.any(String) }));
  expect(store.size).toBe(2);
  expect(await store.get(expired.id, false)).toBeUndefined();
  finish(); await creation; await tick();
  expect(store.size).toBe(1);
});

it('isolates eight 256-bit credentials, refuses a ninth without eviction, and invalidates on restart', async () => {
  const { store } = setup(); const sessions = [];
  for (let i = 0; i < SESSION_CAP; i++) { const s = await store.create(emptyEngagement()); expect(s).toBeDefined(); if (!s) return; sessions.push(s); }
  expect(new Set(sessions.map(s => s.id)).size).toBe(8);
  expect(sessions.every(s => /^[a-f0-9]{64}$/.test(s.id))).toBe(true);
  expect(await store.create(emptyEngagement())).toBeUndefined();
  expect(await store.get('0'.repeat(64), true)).toBeUndefined();
  sessions[0].document.context.purpose = 'synthetic edit';
  expect((await store.get(sessions[1].id, false))?.document.context.purpose).not.toBe('synthetic edit');
  expect(await store.get(sessions[0].id, false)).toBe(sessions[0]);
  expect(await new SessionStore().get(sessions[0].id, false)).toBeUndefined();
});

it('reports server-relative warning and expiry, with only activity renewing', async () => {
  const { store, advance } = setup(); const s = await store.create(emptyEngagement()); if (!s) throw new Error('no session');
  expect(s.dirty).toBe(true);
  expect(store.envelope(s)).toEqual({ sessionId: s.id, revision: s.document.revision.number, dirty: true, warnAt: new Date(1_000_000 + WARN_MS).toISOString(), expiresAt: new Date(1_000_000 + IDLE_MS).toISOString(), serverNow: new Date(1_000_000).toISOString(), warnInMs: WARN_MS, expiresInMs: IDLE_MS });
  advance(WARN_MS); expect(await store.get(s.id, false)).toBe(s);
  expect(store.envelope(s)).toMatchObject({ warnInMs: 0, expiresInMs: IDLE_MS - WARN_MS });
  advance(IDLE_MS - WARN_MS - 1); expect(await store.get(s.id, true)).toBe(s);
  advance(IDLE_MS - 1); expect(await store.get(s.id, false)).toBe(s);
  advance(1); expect(await store.get(s.id, false)).toBeUndefined();
  await store.sweep(); expect(store.size).toBe(0);
});

it('keeps reclaiming sessions inaccessible and occupying capacity until termination, then reuses the slot', async () => {
  const { store, advance } = setup(); const sessions = [];
  for (let i = 0; i < SESSION_CAP; i++) { const s = await store.create(emptyEngagement()); if (!s) throw new Error('early cap'); sessions.push(s); }
  let finish = () => {}; const termination = new Promise<void>(resolve => { finish = resolve; });
  sessions[0].onReclaim = () => termination;
  advance(IDLE_MS); for (const s of sessions.slice(1)) s.lastActivity += IDLE_MS;
  let result: unknown = 'pending'; const create = store.create(emptyEngagement()).then(s => { result = s; });
  await tick(); expect(result).toBe('pending'); expect(store.size).toBe(8);
  expect(await store.get(sessions[0].id, false)).toBeUndefined();
  expect(await store.release(sessions[0].id)).toBe(false);
  finish(); await create; expect(result).toEqual(expect.objectContaining({ id: expect.any(String) }));
  expect(store.size).toBe(8); expect(await store.sweep()).toEqual([]);
});

it('awaits release and is idempotent', async () => {
  const { store } = setup(); const s = await store.create(emptyEngagement()); if (!s) throw new Error('no session');
  let finish = () => {}; s.onReclaim = () => new Promise<void>(resolve => { finish = resolve; });
  let done = false; const released = store.release(s.id).then(value => { done = true; return value; });
  await tick(); expect(done).toBe(false); expect(await store.get(s.id, false)).toBeUndefined();
  finish(); expect(await released).toBe(true); expect(await store.release(s.id)).toBe(false); expect(store.size).toBe(0);
});

it('propagates reclaim failure and retains the inaccessible slot until a successful retry', async () => {
  const { store } = setup(); const s = await store.create(emptyEngagement()); if (!s) throw new Error('no session');
  s.onReclaim = async () => { throw new Error('termination failed'); };
  await expect(store.release(s.id)).rejects.toThrow('termination failed');
  expect(store.size).toBe(1); expect(await store.get(s.id, false)).toBeUndefined();
  s.onReclaim = async () => {}; expect(await store.release(s.id)).toBe(true); expect(store.size).toBe(0);
});

it('isolates drafts even when sessions are created from the same input document', async () => {
  const { store } = setup(); const document = emptyEngagement();
  const first = await store.create(document); const second = await store.create(document);
  if (!first || !second) throw new Error('no session');
  first.document.context.purpose = 'synthetic change';
  expect(second.document.context.purpose).not.toBe('synthetic change');
  expect(document.context.purpose).not.toBe('synthetic change');
});
it('atomically rejects callbacks for released, replaced or expired session identities', async () => {
  const {store,advance} = setup(); const session = await store.create(emptyEngagement()); if (!session) throw new Error('missing');
  const callback = jest.fn(() => 'mutated');
  expect(store.withLive(session,callback)).toEqual({ok:true,value:'mutated'});
  callback.mockClear(); advance(IDLE_MS);
  expect(store.withLive(session,callback)).toEqual({ok:false}); expect(callback).not.toHaveBeenCalled();
  await store.sweep(); expect(store.withLive(session,callback)).toEqual({ok:false});
  const other = await store.create(emptyEngagement()); if (!other) throw new Error('missing');
  expect(await store.release(other.id)).toBe(true); expect(store.withLive(other,callback)).toEqual({ok:false}); expect(callback).not.toHaveBeenCalled();
});
