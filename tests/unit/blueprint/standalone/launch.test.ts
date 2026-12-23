import http from 'node:http';
import path from 'node:path';
import { once, EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import * as listenerRegistry from '../../../../src/blueprint/ai/listeners';
import { createLoopbackServer, launch } from '../../../../src/blueprint/standalone/launch';

const kinds = ['practice', 'workbench'] as const;
const close = (server: http.Server) => new Promise<void>(resolve => {
  server.closeAllConnections();
  server.close(() => resolve());
});

beforeEach(() => jest.useRealTimers());
afterEach(() => jest.useRealTimers());

it.each(kinds)('creates a %s server without listening', kind => {
  const server = createLoopbackServer(kind);
  expect(server.listening).toBe(false);
  expect(server.address()).toBeNull();
});

it.each(kinds)('launch binds loopback and prints the %s banner', async kind => {
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', chunk => { output += chunk.toString(); });
  const announced = once(stdout, 'data');
  const server = launch(kind, { stdout, signals: new EventEmitter() });
  try {
    await once(server, 'listening');
    await announced;
    expect(server.address()).toMatchObject({ address: '127.0.0.1' });
    expect(output).toMatch(kind === 'practice'
      ? /^Practice: http:\/\/127\.0\.0\.1:\d+\/\n$/
      : /^Workbench: http:\/\/127\.0\.0\.1:\d+\/\n$/);
  } finally { await close(server); }
});

it.each(kinds)('launch waits for the injected %s server to become ready', async kind => {
  const server = createLoopbackServer(kind);
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', chunk => { output += chunk.toString(); });
  let completeRegistration = () => {};
  const pending = new Promise<void>(resolve => { completeRegistration = resolve; });
  const original = listenerRegistry.registerListener;
  const registration = jest.spyOn(listenerRegistry, 'registerListener').mockImplementationOnce(async (port, options) => {
    await pending;
    return original(port, options);
  });
  const listening = once(server, 'listening');
  const ready = once(server, `${kind}-ready`);
  try {
    launch(kind, { server, stdout, signals: new EventEmitter() });
    await listening;
    const outputAtBind = output;
    completeRegistration();
    await ready;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback server');
    const label = kind === 'practice' ? 'Practice' : 'Workbench';
    expect(output).toBe(`${label}: http://127.0.0.1:${address.port}/\n`);
    expect(outputAtBind).toBe('');
  } finally {
    completeRegistration();
    await close(server);
    registration.mockRestore();
  }
});

it('listen error prints the fixed failure text', async () => {
  const occupied = http.createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const address = occupied.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  const stderr = new PassThrough();
  let output = '';
  stderr.on('data', chunk => { output += chunk.toString(); });
  const originalExitCode = process.exitCode;
  const server: http.Server = launch('workbench', { port: address.port, stderr, signals: new EventEmitter() });
  try {
    await new Promise<void>(resolve => server.once('error', () => resolve()));
    expect(output).toBe('Workbench could not start.\n');
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = originalExitCode;
    await close(server);
    await close(occupied);
  }
});

it.each(['SIGINT', 'SIGTERM'])('the first %s closes connections and fires the exit bound', signal => {
  jest.useFakeTimers();
  const server = http.createServer();
  jest.spyOn(server, 'listen').mockImplementation(() => server);
  const closeConnections = jest.spyOn(server, 'closeAllConnections');
  const closeServer = jest.spyOn(server, 'close').mockImplementation(() => server);
  const signals = new EventEmitter();
  const exit = jest.fn();
  launch('workbench', { server, signals, exit });
  signals.emit(signal);
  signals.emit(signal === 'SIGINT' ? 'SIGTERM' : 'SIGINT');
  expect(closeConnections).toHaveBeenCalledTimes(1);
  expect(closeServer).toHaveBeenCalledTimes(1);
  expect(closeConnections.mock.invocationCallOrder[0]).toBeLessThan(closeServer.mock.invocationCallOrder[0]);
  jest.advanceTimersByTime(1499);
  expect(exit).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledWith(0);
});

it.each(['SIGINT', 'SIGTERM'])('ignores repeated %s while shutting down', signal => {
  jest.useFakeTimers();
  const server = http.createServer();
  jest.spyOn(server, 'listen').mockImplementation(() => server);
  const closeServer = jest.spyOn(server, 'close').mockImplementation(() => server);
  const signals = new EventEmitter();
  launch('workbench', { server, signals, exit: jest.fn() });
  signals.emit(signal);
  expect(signals.listenerCount(signal)).toBe(1);
  signals.emit(signal);
  expect(closeServer).toHaveBeenCalledTimes(1);
});

it.each(kinds)('scripts launch %s from source', async kind => {
  const child = spawn(process.execPath, [path.resolve(`scripts/blueprint-${kind}.cjs`)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  let timeout: NodeJS.Timeout;
  try {
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`No ${kind} banner within 20 s: ${stderr}`)), 20000);
      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (/^(Practice|Workbench): http:\/\/127\.0\.0\.1:\d+\/\n$/.test(stdout)) resolve();
      });
      child.once('error', reject);
      child.once('exit', () => reject(new Error(`Exited before banner: ${stderr}`)));
    });
    expect(stdout).toMatch(kind === 'practice' ? /^Practice: / : /^Workbench: /);
    expect(stderr).toBe('');
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 2500);
    try { await exited; } finally { clearTimeout(forceKill); }
  }
  expect(child.signalCode).not.toBe('SIGKILL');
}, 25000);
