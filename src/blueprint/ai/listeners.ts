import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type ListenerOptions = Readonly<{ registryDir?: string }>;

function errno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function pathFor(options?: ListenerOptions): string {
  return options?.registryDir ?? join(homedir(), '.blueprint-ai', 'listeners');
}

function privatePath(path: Stats): boolean {
  return process.platform === 'win32' || (path.uid === process.getuid?.() && (path.mode & 0o077) === 0);
}

function validPort(port: number): boolean {
  return Number.isSafeInteger(port) && port >= 1 && port <= 65_535;
}

async function unlink(path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (error) {
    if (!errno(error, 'ENOENT')) throw error;
  }
}

export async function registerListener(port: number, options?: ListenerOptions): Promise<() => Promise<void>> {
  if (!validPort(port)) throw new Error('listener_registration_failed');
  const directory = pathFor(options);
  // Use an immutable name per registration so removing a stale owner can never remove a replacement.
  const path = join(directory, `${port}-${randomUUID()}.listener`);
  let owned = false;
  try {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const stats = await fs.lstat(directory);
    if (!stats.isDirectory() || !privatePath(stats)) throw new Error('listener_registration_failed');
    const file = await fs.open(path, 'wx', 0o600);
    owned = true;
    try {
      await file.writeFile(`${process.pid}\n`, 'ascii');
    } finally {
      await file.close();
    }
  } catch {
    if (owned) await unlink(path).catch((): undefined => undefined);
    throw new Error('listener_registration_failed');
  }
  return async () => { await unlink(path); };
}

export async function isListener(port: number, options?: ListenerOptions): Promise<boolean> {
  if (!validPort(port)) return true;
  const directory = pathFor(options);
  let stats: Stats;
  try {
    stats = await fs.lstat(directory);
  } catch (error) {
    return !errno(error, 'ENOENT');
  }
  if (!stats.isDirectory() || !privatePath(stats)) return true;

  try {
    const names = await fs.readdir(directory);
    for (const name of names) {
      if (!name.startsWith(`${port}-`)) continue;
      const path = join(directory, name);
      const entry = await fs.lstat(path);
      if (!entry.isFile() || !privatePath(entry) || entry.size > 17) return true;
      const value = await fs.readFile(path, 'ascii');
      if (!/^[1-9]\d{0,15}\n$/.test(value)) return true;
      const pid = Number(value);
      if (!Number.isSafeInteger(pid)) return true;
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // An inaccessible owner might still be alive. Only a confirmed exit frees its port.
        if (!errno(error, 'ESRCH')) return true;
      }
    }
    return false;
  } catch {
    // A changing or unreadable registry is unsafe for this attempt.
    return true;
  }
}
