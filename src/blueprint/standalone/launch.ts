import type http from 'node:http';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { diagnosticsSafe, discardDeprecatedKeyVariables } from '../ai/diagnostics';
import type { CalibrationRegistry } from '../ai/calibrationRegistry';
import { createPracticeServer } from '../practice/server';
import { createWorkbenchAiHost, createWorkbenchAiHostForTest } from '../workbench/aiHost';
import { createWorkbenchServer } from '../workbench/server';
import { createWorkbenchApi } from '../workbench/api';
import { SessionStore } from '../workbench/sessions';
import { ComputeRunner } from '../workbench/compute';
import { defaultAuthoringDeps } from '../engagement/authoring';

export type LaunchKind = 'practice' | 'workbench';

const FORCED_EXIT_WATCHDOG_MS = 1500;

function buildLoopbackServer(kind: LaunchKind, calibrationRegistryOverride?: CalibrationRegistry): http.Server {
  // The kit supplies a private IPC channel. No addresses or app data cross it.
  const launcher = process.connected && process.send && process.env.BLUEPRINT_MANAGED === 'rc8'
    ? (action: 'other' | 'stop') => process.send?.(action) : undefined;
  if (kind === 'practice') return createPracticeServer({ coach: {}, launcher });
  const safe = diagnosticsSafe(process.execArgv, process.env, process.report);
  const deprecatedKeyDiscarded = discardDeprecatedKeyVariables(process.env);
  const store = new SessionStore();
  const launchToken = safe ? randomBytes(32).toString('hex') : null;
  const aiEnabled = safe && process.env.BLUEPRINT_AI?.trim().toLowerCase() !== 'off';
  const launchContext = {
    store, launchToken: launchToken ?? '', diagnosticsSafe: safe, deprecatedKeyDiscarded,
    preferencesDirectory: join(homedir(), '.blueprint-ai'), environment: process.env,
  };
  const ai = launchToken ? {
    launchToken,
    host: aiEnabled && calibrationRegistryOverride !== undefined
      ? createWorkbenchAiHostForTest({ ...launchContext, calibrationRegistry: calibrationRegistryOverride })
      : createWorkbenchAiHost(launchContext),
  } : undefined;
  return createWorkbenchServer({
    ai, launcher, diagnosticsSafe: safe, registerAppListener: true,
    api: createWorkbenchApi({
      store, aiHost: ai?.host,
      onCheckFailure: reason => { process.stderr.write('Credential check failed (' + reason + ').\n'); },
      runner: new ComputeRunner(),
      authoring: defaultAuthoringDeps,
      now: () => new Date().toISOString(),
    }),
  });
}

export function createLoopbackServer(kind: LaunchKind): http.Server {
  return buildLoopbackServer(kind);
}

export function createLoopbackServerForTest(
  kind: LaunchKind,
  options: { calibrationRegistry?: CalibrationRegistry } = {},
): http.Server {
  return buildLoopbackServer(kind, options.calibrationRegistry);
}

export function launch(kind: LaunchKind, deps: {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  port?: number;
  exit?: (code: number) => void;
  signals?: NodeJS.EventEmitter;
  /** An injected app server must emit its app readiness event. */
  server?: http.Server;
} = {}): http.Server {
  const server = deps.server ?? createLoopbackServer(kind);
  const label = kind === 'practice' ? 'Practice' : 'Workbench';
  server.on('error', () => {
    (deps.stderr ?? process.stderr).write(`${label} could not start.\n`);
    process.exitCode = 1;
  });
  const announce = () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      (deps.stdout ?? process.stdout).write(`${label}: http://127.0.0.1:${address.port}/\n`);
    }
  };
  server.once(`${kind}-ready`, announce);
  server.listen(deps.port ?? 0, '127.0.0.1');
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.closeAllConnections();
    server.close();
    setTimeout(() => (deps.exit ?? process.exit)(0), FORCED_EXIT_WATCHDOG_MS).unref();
  };
  const signals = deps.signals ?? process;
  if (process.connected && process.env.BLUEPRINT_MANAGED === 'rc8') {
    process.once('disconnect', shutdown);
  }
  signals.on('SIGINT', shutdown);
  signals.on('SIGTERM', shutdown);
  return server;
}
