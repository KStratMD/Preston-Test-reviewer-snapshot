import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fake peer can reuse a port recorded by another test or by a running app.
// Give each test its own home while exercising the actual listener checks.
let home: string | undefined;
let override: jest.SpyInstance<string, []> | undefined;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'blueprint-listener-test-'));
  override = jest.spyOn(os, 'homedir').mockReturnValue(home);
});

afterEach(async () => {
  override?.mockRestore();
  override = undefined;
  const owned = home;
  home = undefined;
  if (owned) await fs.rm(owned, { recursive: true, force: true });
});
