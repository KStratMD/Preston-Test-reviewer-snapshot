import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import { join } from 'node:path';
import { scanSink, type SecretRegistry } from './credentials';
import { canonicalDestination, type Destination } from './destination';
import { A7_LIMITS } from './limits';

export type AppKind = 'workbench' | 'practice';
export type RolePreference = Readonly<{
  kind: Destination['kind'];
  requestedModel: string;
  canonicalBaseUrl: string;
  versionLabel?: string;
}>;
export type PreferenceCaps = Readonly<{ requests: number; bodyBytes: number; estimatedTokens: number }>;
export type Preferences = Readonly<{ generator: RolePreference; screener?: RolePreference; caps: PreferenceCaps }>;
export interface PreferenceStore {
  loadPreferences(app: AppKind): Promise<Preferences | null>;
  savePreferences(app: AppKind, prefs: Preferences): Promise<void>;
}

const CAP_FIELDS = ['requests', 'bodyBytes', 'estimatedTokens'] as const;
const ROLE_FIELDS = ['kind', 'requestedModel', 'canonicalBaseUrl'];
const MAX_FILE_BYTES = 64 * 1024;

function closedRecord(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!required.every(key => Object.hasOwn(value, key))
    || !Reflect.ownKeys(value).every(key => typeof key === 'string' && (required.includes(key) || optional.includes(key)))) return null;
  return value as Record<string, unknown>;
}

function preference(destination: Destination): RolePreference {
  const { kind, requestedModel, canonicalBaseUrl, versionLabel } = destination;
  const base = { kind, requestedModel, canonicalBaseUrl };
  return versionLabel === null ? base : { ...base, versionLabel };
}

function parseRole(input: unknown, role: Destination['role']): RolePreference | null {
  const value = closedRecord(input, ROLE_FIELDS, ['versionLabel']);
  if (!value || typeof value.canonicalBaseUrl !== 'string'
    || (Object.hasOwn(value, 'versionLabel') && typeof value.versionLabel !== 'string')) return null;
  try {
    return preference(canonicalDestination({ ...value, role }));
  } catch {
    return null;
  }
}

function parseCaps(input: unknown): PreferenceCaps | null {
  const value = closedRecord(input, CAP_FIELDS);
  if (!value) return null;
  const parsed = { requests: 0, bodyBytes: 0, estimatedTokens: 0 };
  for (const key of CAP_FIELDS) {
    const cap = value[key];
    if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 1 || cap > A7_LIMITS.launch[key]) return null;
    parsed[key] = cap;
  }
  return parsed;
}

function absent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function privateEntry(stats: Stats): boolean {
  return process.platform === 'win32' || (stats.uid === process.getuid?.() && (stats.mode & 0o077) === 0);
}

export function createPreferences(baseDir: string, env: Readonly<NodeJS.ProcessEnv>, registry: SecretRegistry): PreferenceStore {
  let pending = Promise.resolve();

  function secretFree(content: unknown): boolean {
    return scanSink({ sink: 'settings', direction: 'internal', content }, registry).action === 'allow';
  }

  function normalize(app: AppKind, raw: unknown): Preferences | null {
    if (!secretFree(raw)) return null;
    const input = closedRecord(raw, ['generator', 'caps'], app === 'workbench' ? ['screener'] : []);
    if (!input) return null;
    const generator = parseRole(input.generator, 'generator');
    const caps = parseCaps(input.caps);
    if (!generator || !caps) return null;
    const hasScreener = Object.hasOwn(input, 'screener');
    const screener = hasScreener ? parseRole(input.screener, 'screener') : null;
    if (hasScreener && !screener) return null;
    const result = screener ? { generator, screener, caps } : { generator, caps };
    return secretFree(result) ? result : null;
  }

  function preset(app: AppKind): Preferences | null {
    try {
      const generator = preference(canonicalDestination({
        role: 'generator',
        kind: env.BLUEPRINT_AI_PROVIDER,
        requestedModel: env.BLUEPRINT_AI_MODEL,
        canonicalBaseUrl: env.BLUEPRINT_AI_BASE_URL,
      }));
      return normalize(app, { generator, caps: A7_LIMITS.launch });
    } catch {
      return null;
    }
  }

  async function privateDirectory(): Promise<boolean> {
    const dir = await fs.lstat(baseDir);
    return dir.isDirectory() && privateEntry(dir);
  }

  async function replaceable(path: string): Promise<boolean> {
    try {
      const current = await fs.lstat(path);
      return current.isFile() && privateEntry(current);
    } catch (error) {
      if (absent(error)) return true;
      throw error;
    }
  }

  async function replace(path: string, bytes: Buffer): Promise<void> {
    let temporary: string | undefined;
    try {
      await fs.mkdir(baseDir, { recursive: true, mode: 0o700 });
      if (!(await privateDirectory())) throw new Error('preferences_write_failed');
      const sibling = join(baseDir, `.${randomUUID()}.tmp`);
      const file = await fs.open(sibling, 'wx', 0o600);
      temporary = sibling;
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      if (process.platform !== 'win32' && (!(await privateDirectory()) || !(await replaceable(path)))) {
        throw new Error('preferences_write_failed');
      }
      if (!secretFree(bytes)) throw new Error('preferences_write_failed');
      await fs.rename(sibling, path);
      temporary = undefined;
    } catch {
      throw new Error('preferences_write_failed');
    } finally {
      if (temporary !== undefined) await fs.unlink(temporary).catch((): undefined => undefined);
    }
  }

  return Object.freeze<PreferenceStore>({
    async loadPreferences(app) {
      if (app !== 'workbench' && app !== 'practice') return null;
      let bytes: Buffer;
      try {
        if (!(await privateDirectory())) return null;
        const path = join(baseDir, `${app}.json`);
        const file = await fs.lstat(path);
        if (!file.isFile() || !privateEntry(file) || file.size > MAX_FILE_BYTES) return null;
        bytes = await fs.readFile(path);
      } catch (error) {
        return absent(error) ? preset(app) : null;
      }
      if (bytes.length > MAX_FILE_BYTES || !secretFree(bytes)) return null;
      try {
        return normalize(app, JSON.parse(bytes.toString('utf8')));
      } catch {
        return null;
      }
    },
    async savePreferences(app, raw) {
      if (app !== 'workbench' && app !== 'practice') throw new Error('invalid_preferences');
      const prefs = normalize(app, raw);
      if (!prefs) throw new Error('invalid_preferences');
      const bytes = Buffer.from(JSON.stringify(prefs), 'utf8');
      if (!secretFree(bytes)) throw new Error('invalid_preferences');
      const save = pending.then(() => replace(join(baseDir, `${app}.json`), bytes));
      pending = save.catch((): undefined => undefined);
      await save;
    },
  });
}
