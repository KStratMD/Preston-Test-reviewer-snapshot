import { diagnosticsSafe, discardDeprecatedKeyVariables } from '../../../../src/blueprint/ai/diagnostics';

const reportOff = { reportOnSignal: false, reportOnFatalError: false, reportOnUncaughtException: false };
const allowed = ['--no-deprecation', '--no-warnings', '--enable-source-maps'];

test('accepts a clean launch and explicit empty debugging controls', () => {
  expect(diagnosticsSafe([], {}, reportOff)).toBe(true);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '', NODE_DEBUG: '', NODE_DEBUG_NATIVE: '' }, reportOff)).toBe(true);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '    ' }, reportOff)).toBe(true);
});

test.each(allowed)('accepts the exact valueless option only in NODE_OPTIONS %s', (option) => {
  expect(diagnosticsSafe([], { NODE_OPTIONS: option }, reportOff)).toBe(true);
  expect(diagnosticsSafe([], { NODE_OPTIONS: ` "${option}" ${option} ` }, reportOff)).toBe(true);
  expect(diagnosticsSafe([option], {}, reportOff)).toBe(false);
});

test.each([
  '--no-warnings=x', '--NO-WARNINGS', '-r', '--require=fixture', '--import=fixture', '--loader=fixture',
  '--inspect', '--inspect-brk=127.0.0.1:9229', '--heapsnapshot-near-heap-limit=1', '--heap-snapshot-on-oom',
  '--heap-snapshot-on-gc', '--abort-on-uncaught-exception', '-abort_on_uncaught_exception',
  '--tls-keylog=fixture', '--experimental-config-file=fixture.json', '--diagnostic-dir=fixture',
  '--report-on-fatalerror', '--report-uncaught-exception', '--report-on-signal', '--cpu-prof', '--heap-prof',
  '--trace-warnings', '--some-future-option',
])('rejects an unapproved spelling from both launch sources %s', (option) => {
  expect(diagnosticsSafe([option], {}, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: option }, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: `--no-warnings "${option}"` }, reportOff)).toBe(false);
});

test('applies Node space and double-quote tokenization locally', () => {
  expect(diagnosticsSafe([], { NODE_OPTIONS: '"--no-war\\nings" --no-deprecation' }, reportOff)).toBe(true);
  expect(diagnosticsSafe([], { NODE_OPTIONS: " '--no-warnings'" }, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '--no-warnings\t--no-deprecation' }, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '--no-warnings ""' }, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '"--no-warnings' }, reportOff)).toBe(false);
  expect(diagnosticsSafe([], { NODE_OPTIONS: '"--no-warnings\\' }, reportOff)).toBe(false);
});

test.each([
  { NODE_DEBUG: '*' }, { NODE_DEBUG: 'http*' }, { NODE_DEBUG: 'HTTP' }, { NODE_DEBUG: ' ' },
  { NODE_DEBUG_NATIVE: '*' }, { NODE_DEBUG_NATIVE: 'http*' }, { NODE_DEBUG_NATIVE: 'NET' },
])('rejects debug settings even when options and report flags are safe %j', (env) => {
  expect(diagnosticsSafe([], env, reportOff)).toBe(false);
});

test.each(['reportOnSignal', 'reportOnFatalError', 'reportOnUncaughtException'] as const)(
  'rejects each enabled effective report flag %s', (name) => {
    expect(diagnosticsSafe([], { NODE_OPTIONS: '--no-warnings' }, { ...reportOff, [name]: true })).toBe(false);
  },
);

test('deletes deprecated variable names case-insensitively by presence without reading values', () => {
  const values: NodeJS.ProcessEnv = {
    BLUEPRINT_AI_API_KEY: '', bLuEPriNt_Provider_Api_KeY: 'synthetic-old-key-fixture',
    BLUEPRINT_API_KEY: 'synthetic-short-name-fixture', OTHER_API_KEY: 'synthetic-unrelated-fixture',
    BLUEPRINT_AI_API_KEY_HINT: 'keep', BLUEPRINT_AI_PROVIDER: 'openai',
  };
  const read = jest.fn();
  const env = new Proxy(values, { get(target, key, receiver) {
    read(key);
    return Reflect.get(target, key, receiver);
  } });
  expect(discardDeprecatedKeyVariables(env)).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(values).toEqual({
    OTHER_API_KEY: 'synthetic-unrelated-fixture', BLUEPRINT_AI_API_KEY_HINT: 'keep', BLUEPRINT_AI_PROVIDER: 'openai',
  });
  expect(discardDeprecatedKeyVariables(env)).toBe(false);
  expect(read).not.toHaveBeenCalled();
});
