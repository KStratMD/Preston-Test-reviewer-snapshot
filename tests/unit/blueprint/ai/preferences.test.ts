import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthorityStore, type WorkbenchBinding } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createPreferences, type PreferenceCaps, type Preferences } from '../../../../src/blueprint/ai/preferences';

const caps = { requests: 300, bodyBytes: 41_943_040, estimatedTokens: 6_000_000 };
const base: Preferences = {
  generator: { kind: 'openai', canonicalBaseUrl: 'https://api.openai.com', requestedModel: 'fixture-model' },
  caps,
};
const preset = {
  BLUEPRINT_AI_PROVIDER: 'openai_compatible',
  BLUEPRINT_AI_MODEL: 'fixture-local',
  BLUEPRINT_AI_BASE_URL: 'http://127.0.0.1:38311/v1/',
  BLUEPRINT_AI_API_KEY: 'synthetic-unused-environment-value',
};
const screener = { kind: 'openai_decisions' as const, canonicalBaseUrl: 'https://api.openai.com', requestedModel: 'fixture-screen' };
let root: string;
let dir: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'bp-ai-preferences-'));
  dir = join(root, 'private');
});
afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

function registry() {
  return createSecretRegistry(() => {});
}

test('pins the approved A7 ceilings in the shared data', () => {
  expect(A7_LIMITS).toEqual({
    launch: caps,
    request: { maxOutputTokens: 8000, bodyBytes: 1_048_576, responseBytes: 4_194_304, wallTimeMs: 180_000 },
    discovery: { wallTimeMs: 900_000, modelTurnMs: 120_000, modelTurns: 30, toolCalls: 80, screeningCalls: 120 },
    sources: { count: 12, bytesPerSource: 8_388_608, totalBytes: 25_165_824 },
  });
});

test('loads only a validated in-memory preset on absence, without writing anything', async () => {
  const store = createPreferences(dir, preset, registry());
  const expected = { generator: { kind: 'openai_compatible', requestedModel: 'fixture-local',
    canonicalBaseUrl: 'http://127.0.0.1:38311/v1' }, caps };
  await expect(store.loadPreferences('workbench')).resolves.toEqual(expected);
  await expect(store.loadPreferences('practice')).resolves.toEqual(expected);
  await expect(createPreferences(dir, {}, registry()).loadPreferences('workbench')).resolves.toBeNull();
  await expect(fs.readdir(root)).resolves.toEqual([]);
});

test('uses the whole saved file after restart and keeps the two apps private and separate', async () => {
  const store = createPreferences(dir, preset, registry());
  const saved = { ...base, screener, caps: { requests: 1, bodyBytes: 7, estimatedTokens: 20 } };
  const practice = { ...base, generator: { ...base.generator, versionLabel: 'fixture-v1' } };
  await store.savePreferences('workbench', saved);
  await store.savePreferences('practice', practice);
  const restarted = createPreferences(dir, { ...preset, BLUEPRINT_AI_MODEL: 'different' }, registry());
  await expect(restarted.loadPreferences('workbench')).resolves.toEqual(saved);
  await expect(restarted.loadPreferences('practice')).resolves.toEqual(practice);
  expect(JSON.parse(await fs.readFile(join(dir, 'workbench.json'), 'utf8'))).toEqual(saved);
  expect((await fs.readdir(dir)).sort()).toEqual(['practice.json', 'workbench.json']);
  if (process.platform !== 'win32') {
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(join(dir, 'workbench.json'))).mode & 0o777).toBe(0o600);
  }
});

test('invalid existing files leave the selected app idle despite a valid preset', async () => {
  await fs.mkdir(dir, { mode: 0o700 });
  const store = createPreferences(dir, preset, registry());
  for (const value of ['{"generator":', JSON.stringify({ ...base, consent: { approved: true } }),
    JSON.stringify({ ...base, generator: { ...base.generator, canonicalBaseUrl: 'http://remote.example/v1' } })]) {
    const path = join(dir, 'workbench.json');
    await fs.writeFile(path, value, { mode: 0o600 });
    await expect(store.loadPreferences('workbench')).resolves.toBeNull();
    await expect(fs.readFile(path, 'utf8')).resolves.toBe(value);
  }
  await fs.writeFile(join(dir, 'practice.json'), JSON.stringify({ ...base, screener }), { mode: 0o600 });
  await expect(store.loadPreferences('practice')).resolves.toBeNull();
});

test.each([
  { BLUEPRINT_AI_PROVIDER: 'unknown' },
  { BLUEPRINT_AI_MODEL: '../untrusted' },
  { BLUEPRINT_AI_BASE_URL: 'http://remote.example/v1' },
])('invalid environment presets leave the app idle without a write %#', async override => {
  const store = createPreferences(dir, { ...preset, ...override }, registry());
  await expect(store.loadPreferences('workbench')).resolves.toBeNull();
  await expect(fs.readdir(root)).resolves.toEqual([]);
});

const dimensions: readonly (keyof PreferenceCaps)[] = ['requests', 'bodyBytes', 'estimatedTokens'];
test.each(dimensions)('accepts one and the approved maximum and refuses invalid %s', async field => {
  const store = createPreferences(dir, {}, registry());
  const path = join(dir, 'workbench.json');
  const withCap = (value: number): Preferences => ({ ...base, caps: { ...caps, [field]: value } });
  await store.savePreferences('workbench', withCap(1));
  await expect(store.loadPreferences('workbench')).resolves.toEqual(withCap(1));
  await store.savePreferences('workbench', withCap(caps[field]));
  await expect(store.loadPreferences('workbench')).resolves.toEqual(base);
  const saved = await fs.readFile(path);
  for (const invalid of [0, -1, caps[field] + 1, Number.MAX_SAFE_INTEGER + 1, 1.5, NaN, Infinity]) {
    await expect(store.savePreferences('workbench', withCap(invalid))).rejects.toThrow('invalid_preferences');
    await expect(fs.readFile(path)).resolves.toEqual(saved);
  }
});

test('refuses over-scoped and secret values and preserves the prior file bytes', async () => {
  const secrets = registry();
  const store = createPreferences(dir, {}, secrets);
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const warn = jest.spyOn(console, 'error').mockImplementation(() => {});
  await store.savePreferences('practice', base);
  const path = join(dir, 'practice.json');
  const before = await fs.readFile(path);
  const secretModel = 'fixture-hidden-model';
  secrets.registerLocal('session', secretModel, 'practice');
  const invalid = [
    { ...base, screener }, { ...base, screener: undefined },
    { ...base, generator: { ...base.generator, key: 'synthetic-form-field' } },
    { ...base, consent: 'synthetic-authority' },
    { ...base, generator: { ...base.generator, requestedModel: secretModel } },
    { ...base, caps: { ...caps, extra: 5 } },
    Object.defineProperty({ ...base }, 'key', { value: 'synthetic-hidden-field' }),
  ];
  for (const value of invalid) {
    await expect(store.savePreferences('practice', value)).rejects.toThrow('invalid_preferences');
    await expect(fs.readFile(path)).resolves.toEqual(before);
  }
  await expect(store.loadPreferences('practice')).resolves.toEqual(base);
  secrets.registerLocal('session', base.generator.requestedModel, 'practice');
  await expect(store.loadPreferences('practice')).resolves.toBeNull();
  expect(log).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test('writes canonical provider, base and version identities', async () => {
  const store = createPreferences(dir, {}, registry());
  const prefs: Preferences = { ...base, generator: { kind: 'openai_compatible', requestedModel: 'example/model-v1',
    canonicalBaseUrl: 'https://BÜCHER.example:443/v1/', versionLabel: 'example/reference-v1' } };
  await store.savePreferences('workbench', prefs);
  await expect(store.loadPreferences('workbench')).resolves.toEqual({
    ...prefs, generator: { ...prefs.generator, canonicalBaseUrl: 'https://xn--bcher-kva.example/v1' },
  });
});

test('keeps the previous bytes and removes only the temporary sibling if replacement fails', async () => {
  const store = createPreferences(dir, {}, registry());
  await store.savePreferences('workbench', base);
  const path = join(dir, 'workbench.json');
  const before = await fs.readFile(path);
  const rename = jest.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('synthetic write failure'), { code: 'EACCES' }));
  await expect(store.savePreferences('workbench', { ...base, caps: { ...caps, requests: 3 } }))
    .rejects.toThrow('preferences_write_failed');
  expect(rename).toHaveBeenCalledTimes(1);
  await expect(fs.readFile(path)).resolves.toEqual(before);
  await expect(fs.readdir(dir)).resolves.toEqual(['workbench.json']);
  await expect(store.savePreferences('workbench', base)).resolves.toBeUndefined();
});

test.each(['directory', 'file'] as const)('rejects POSIX preferences when the %s has another owner', async target => {
  const store = createPreferences(dir, preset, registry());
  const path = join(dir, 'workbench.json');
  await store.savePreferences('workbench', base);
  const before = await fs.readFile(path);
  const targetPath = target === 'directory' ? dir : path;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
  const uid = 1234;
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  Object.defineProperty(process, 'getuid', { value: () => uid, configurable: true });
  const lstat = fs.lstat.bind(fs);
  let foreignPath: string | null = null;
  const owner = jest.spyOn(fs, 'lstat').mockImplementation(async file => {
    const stats = await lstat(file);
    return Object.assign(stats, {
      uid: file === foreignPath ? uid + 1 : uid,
      mode: stats.isDirectory() ? 0o40700 : 0o100600,
    });
  });
  try {
    await expect(store.loadPreferences('workbench')).resolves.toEqual(base);
    foreignPath = targetPath;
    await expect(store.loadPreferences('workbench')).resolves.toBeNull();
    await expect(store.savePreferences('workbench', { ...base, caps: { ...caps, requests: 2 } }))
      .rejects.toThrow(/^preferences_write_failed$/);
    await expect(fs.readFile(path)).resolves.toEqual(before);
    await expect(fs.readdir(dir)).resolves.toEqual(['workbench.json']);
  } finally {
    owner.mockRestore();
    if (platform) Object.defineProperty(process, 'platform', platform);
    if (getuid) Object.defineProperty(process, 'getuid', getuid);
    else Reflect.deleteProperty(process, 'getuid');
  }
});

test('concurrent saves publish a complete snapshot and leave the other app idle', async () => {
  const left = createPreferences(dir, {}, registry());
  const right = createPreferences(dir, {}, registry());
  const second = { ...base, caps: { ...caps, requests: 3 }, screener };
  await Promise.all([left.savePreferences('workbench', base), right.savePreferences('workbench', second)]);
  expect([base, second]).toContainEqual(await left.loadPreferences('workbench'));
  await expect(right.loadPreferences('practice')).resolves.toBeNull();
  await expect(fs.readdir(dir)).resolves.toEqual(['workbench.json']);
});

test('PR 1E strictly rejects key, consent, nonForwardingConfirmed, and restrictions at root and role preference levels', async () => {
  const store = createPreferences(dir, {}, registry());
  const validWithScreener: Preferences = { ...base, screener };
  await store.savePreferences('workbench', validWithScreener);
  const path = join(dir, 'workbench.json');
  const originalBytes = await fs.readFile(path);

  const forbiddenFields: ReadonlyArray<readonly [string, unknown]> = [
    ['key', 'example-key-placeholder-pref'],
    ['consent', { approved: true, features: ['mapping'] }],
    ['nonForwardingConfirmed', true],
    ['restrictions', { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' }],
  ];

  for (const [field, value] of forbiddenFields) {
    const candidates = [
      { ...validWithScreener, [field]: value },
      { ...validWithScreener, generator: { ...validWithScreener.generator, [field]: value } },
      { ...validWithScreener, screener: { ...screener, [field]: value } },
    ];
    for (const candidate of candidates) {
      await expect(store.savePreferences('workbench', candidate as Preferences)).rejects.toThrow('invalid_preferences');
      await expect(fs.readFile(path)).resolves.toEqual(originalBytes);
      await fs.writeFile(path, JSON.stringify(candidate), { mode: 0o600 });
      await expect(store.loadPreferences('workbench')).resolves.toBeNull();
      await fs.writeFile(path, originalBytes, { mode: 0o600 });
    }
  }
  await expect(store.loadPreferences('workbench')).resolves.toEqual(validWithScreener);
});

test('PR 1E restart and engagement switch preserve closed preferences, fresh consent, not-yet-determined transfer defaults, and fresh local non-forwarding attestation', async () => {
  const localPrefs: Preferences = {
    generator: {
      kind: 'openai_compatible',
      canonicalBaseUrl: 'http://127.0.0.1:38311/v1',
      requestedModel: 'fixture-local-model',
    },
    caps,
  };
  const firstStore = createPreferences(dir, {}, registry());
  await firstStore.savePreferences('workbench', localPrefs);

  const firstBinding: RoleBinding = {
    role: 'generator',
    generation: 1,
    destination: canonicalDestination({ ...localPrefs.generator, role: 'generator' }),
  };
  const firstEngagement: WorkbenchBinding = {
    app: 'workbench',
    sessionId: 'sess-pr1e-a',
    engagementId: 'eng-pr1e-a',
    epoch: 1,
    replacementGeneration: 0,
    revision: 1,
  };
  const secondEngagement: WorkbenchBinding = {
    ...firstEngagement,
    sessionId: 'sess-pr1e-b',
    engagementId: 'eng-pr1e-b',
  };

  const firstAuthority = createAuthorityStore();
  const clearRestrictions = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
  const grant = firstAuthority.authorize({
    authorizer: 'Lead',
    basis: 'Synthetic engagement authorization',
    features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: [{ binding: firstBinding, restrictions: clearRestrictions, nonForwardingConfirmed: true }],
  }, firstEngagement);

  // Switching engagements rejects the first engagement's consent.
  expect(() => firstAuthority.requireConsent(grant.id, firstBinding, secondEngagement)).toThrow(/^consent_unavailable$/);

  // Simulating restart: preferences reload ONLY closed destination + caps (no enabled flag, key, consent, restrictions, or nonForwardingConfirmed).
  const restartedPrefs = createPreferences(dir, {}, registry());
  const loaded = await restartedPrefs.loadPreferences('workbench');
  expect(loaded).toEqual(localPrefs);
  expect(Object.keys(loaded ?? {}).sort()).toEqual(['caps', 'generator']);
  expect(Object.keys(loaded?.generator ?? {}).sort()).toEqual(['canonicalBaseUrl', 'kind', 'requestedModel']);

  // Restarted authority store starts with zero live consent and enforces fresh determinations + fresh local non-forwarding attestation.
  const restartedAuthority = createAuthorityStore();
  expect(() => restartedAuthority.requireConsent(grant.id, firstBinding, firstEngagement)).toThrow(/^consent_unavailable$/);
  expect(() => restartedAuthority.authorize({
    authorizer: 'Lead',
    basis: 'Synthetic restart check',
    features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: [{
      binding: firstBinding,
      restrictions: { processing: 'not yet determined', provider: 'no restriction', onwardTransfer: 'no restriction' },
      nonForwardingConfirmed: true,
    }],
  }, firstEngagement)).toThrow(/^consent_restricted$/);
  expect(() => restartedAuthority.authorize({
    authorizer: 'Lead',
    basis: 'Synthetic restart check',
    features: [{ feature: 'discovery', roles: ['generator'], dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients: [{
      binding: firstBinding,
      restrictions: clearRestrictions,
      nonForwardingConfirmed: false,
    }],
  }, firstEngagement)).toThrow(/^consent_unavailable$/);
});
