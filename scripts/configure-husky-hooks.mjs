#!/usr/bin/env node
// Configures git core.hooksPath to .husky on `npm install` so the
// pre-commit + pre-push hooks fire automatically on fresh clones.
// Silently skips when not in a git repo (e.g., production tarball
// installs in a container) and on Windows / non-POSIX shells where
// inline `2>/dev/null || true` redirection in a package.json script
// would fail to parse.
//
// Respects the Husky convention of `HUSKY=0` to disable installation
// in CI / production builds. ci-minimal.yml already sets HUSKY=0 to
// keep prepare-step output silent; the Dockerfile production stage
// also benefits from this short-circuit so the hook setup is fully
// optional in container builds.

import { execFileSync } from 'node:child_process';

if (process.env.HUSKY === '0') {
  // Skip silently — disabled by convention
  process.exit(0);
}

try {
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], {
    stdio: 'ignore',
  });
} catch {
  // git missing, not a git repo, or another non-fatal condition.
  // The hooks simply won't fire on this checkout — same outcome as
  // before this prepare script existed.
}
