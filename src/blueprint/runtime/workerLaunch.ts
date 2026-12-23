import path from 'node:path';

export interface WorkerLaunch { entry: string; execArgv?: string[]; env: Record<string, string> }

export function resolveWorkerLaunch(callerFile: string, resolveTsNode: () => string = () => require.resolve('ts-node/register/transpile-only')): WorkerLaunch {
  const extension = path.extname(callerFile);
  const directory = path.dirname(callerFile);
  if (extension === '.js') return Object.freeze({ entry: path.join(directory, 'worker.js'), env: {} });
  if (extension !== '.ts') throw new Error(`Unsupported worker caller: ${extension}`);
  return Object.freeze({
    entry: path.join(directory, 'worker.ts'),
    execArgv: ['-r', resolveTsNode()],
    env: { TS_NODE_PROJECT: path.resolve(directory, '../../../tsconfig.dev.json') },
  });
}
