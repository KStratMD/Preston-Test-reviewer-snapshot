import http from 'node:http';
import { createPracticeServer } from '../practice/server';
import { createWorkbenchServer } from '../workbench/server';
import { createWorkbenchApi } from '../workbench/api';
import { SessionStore } from '../workbench/sessions';
import { ComputeRunner } from '../workbench/compute';
import { defaultAuthoringDeps } from '../engagement/authoring';

export type LaunchKind = 'practice' | 'workbench';

const FORCED_EXIT_WATCHDOG_MS = 1500;

export function createLoopbackServer(kind: LaunchKind): http.Server {
  if (kind === 'practice') return createPracticeServer();
  return createWorkbenchServer({
    api: createWorkbenchApi({
      store: new SessionStore(),
      runner: new ComputeRunner(),
      authoring: defaultAuthoringDeps,
      now: () => new Date().toISOString(),
    }),
  });
}

export function launch(kind: LaunchKind, deps: {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  port?: number;
  exit?: (code: number) => void;
  signals?: NodeJS.EventEmitter;
  server?: http.Server;
} = {}): http.Server {
  const server = deps.server ?? createLoopbackServer(kind);
  const label = kind === 'practice' ? 'Practice' : 'Workbench';
  server.on('error', () => {
    (deps.stderr ?? process.stderr).write(`${label} could not start.\n`);
    process.exitCode = 1;
  });
  server.listen(deps.port ?? 0, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      (deps.stdout ?? process.stdout).write(`${label}: http://127.0.0.1:${address.port}/\n`);
    }
  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.closeAllConnections();
    server.close();
    setTimeout(() => (deps.exit ?? process.exit)(0), FORCED_EXIT_WATCHDOG_MS).unref();
  };
  const signals = deps.signals ?? process;
  signals.on('SIGINT', shutdown);
  signals.on('SIGTERM', shutdown);
  return server;
}
