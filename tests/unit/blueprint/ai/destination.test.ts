import { canonicalDestination, requestTarget } from '../../../../src/blueprint/ai/destination';

const compatible = { role: 'generator', kind: 'openai_compatible', requestedModel: 'ns/sample' };
const base = (canonicalBaseUrl: string) => canonicalDestination({ ...compatible, canonicalBaseUrl });

test('normalizes the base and binds immutable identity fields', () => {
  const destination = canonicalDestination({
    ...compatible, canonicalBaseUrl: 'https://BÜCHER.example:443/v1/', versionLabel: 'ns/test-1.0',
  });
  expect(destination).toEqual({
    ...compatible, canonicalBaseUrl: 'https://xn--bcher-kva.example/v1', versionLabel: 'ns/test-1.0',
    destinationClass: 'custom_remote',
  });
  expect(Object.isFrozen(destination)).toBe(true);
  expect(requestTarget(destination).href).toBe('https://xn--bcher-kva.example/v1/chat/completions');
  expect(requestTarget(base('https://example.test/')).href).toBe('https://example.test/chat/completions');
});

test.each([
  ' https://example.test', 'https://example.test /v1', 'https://example.test/\tv1',
  'https://example.test/v1\n', 'https://example.test/\u0000', 'https://example.test/\u0085',
  'https://example.test/%20', 'https://example.test/%00', 'https://example.test/%ZZ',
  'https://example.test\\v1', 'https://user@example.test', 'https://@example.test', 'https://example.test?',
  'https://example.test#', 'https://example.test/v1/../other', 'https://example.test/./v1',
  'https://example.test/%2e/v1', 'https://example.test/a%2Fb', 'https://example.test/a%5Cb',
  'https://example.test/%252e/v1', 'https://%65xample.test/v1', 'https:///example.test/v1',
  'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1', 'https://127.1',
  'https://127.000.0.1', 'https://127.0.0.1.', 'https://[0:0:0:0:0:0:0:1]',
  'http://example.test', 'http://127.0.0.2', 'http://[::ffff:127.0.0.1]', 'http://localhost.',
  'http://192.168.0.1', 'ftp://example.test', 'https://example.test:65536',
])('refuses ambiguous or disallowed raw base %j', (raw) => {
  expect(() => base(raw)).toThrow('invalid_destination');
});

test.each([
  ['http://127.0.0.1:80/v1/', 'http://127.0.0.1/v1'],
  ['http://LOCALHOST:1234/', 'http://localhost:1234'],
  ['https://[::1]:443/v1', 'https://[::1]/v1'],
])('keeps a local endpoint strictly loopback %s', (raw, canonical) => {
  expect(base(raw)).toMatchObject({ destinationClass: 'local', canonicalBaseUrl: canonical });
  expect(requestTarget(base(raw)).href).toBe(`${canonical}/chat/completions`);
});

test.each([
  ['anthropic', 'https://api.anthropic.com', 'https://api.anthropic.com/v1/messages'],
  ['openai', 'https://api.openai.com', 'https://api.openai.com/v1/chat/completions'],
  ['gemini', 'https://generativelanguage.googleapis.com',
    'https://generativelanguage.googleapis.com/v1beta/models/fixture%3A1:generateContent'],
])('uses the fixed hosted origin and route for %s', (kind, origin, target) => {
  const input = { role: 'generator', kind, requestedModel: 'fixture:1' };
  const destination = canonicalDestination(input);
  expect(destination).toMatchObject({ canonicalBaseUrl: origin, destinationClass: 'hosted', versionLabel: null });
  expect(requestTarget(destination).href).toBe(target);
  expect(() => canonicalDestination({ ...input, canonicalBaseUrl: 'https://other.test' })).toThrow('invalid_destination');
  expect(() => canonicalDestination({ ...input, canonicalBaseUrl: `${origin}/v1` })).toThrow('invalid_destination');
  expect(() => requestTarget({ ...destination, canonicalBaseUrl: 'https://other.test' })).toThrow('invalid_destination');
});

test.each([
  '', '/fixture', 'fixture/', 'fixture//other', 'fixture/.', 'fixture/..', '.fixture',
  'fixture+other', 'fixture?other', 'fixture%2fother', 'fixture\n', '模', 'f'.repeat(129),
])('validates model IDs and version labels with the same grammar %j', (value) => {
  expect(() => canonicalDestination({ ...compatible, requestedModel: value, canonicalBaseUrl: 'https://example.test' }))
    .toThrow('invalid_destination');
  expect(() => canonicalDestination({ ...compatible, versionLabel: value, canonicalBaseUrl: 'https://example.test' }))
    .toThrow('invalid_destination');
});

test('accepts both model length boundaries, with slash support confined to the approved kinds', () => {
  for (const requestedModel of ['x', 'x'.repeat(128)]) {
    expect(canonicalDestination({ role: 'generator', kind: 'openai', requestedModel }).requestedModel)
      .toBe(requestedModel);
  }
  expect(base('https://example.test').requestedModel).toBe('ns/sample');
  expect(() => canonicalDestination({ role: 'generator', kind: 'openai', requestedModel: 'ns/sample' }))
    .toThrow('invalid_destination');
});

test.each([
  ['openai_decisions', 'https://api.openai.com', 'test', 'hosted', '/v1/decisions'],
  ['typesafe_jev', 'https://api.typesafe.ai', 'jev-1.13', 'hosted', '/v1/systemone'],
  ['openrouter_decisions', 'https://openrouter.ai', 'typesafe/jev-1.13', 'hosted', '/api/alpha/decisions'],
  ['local_decisions', 'http://localhost:8765', 'kev-4b', 'local', '/v1/systemone'],
])('routes %s to its verified decision endpoint', (kind, canonicalBaseUrl, requestedModel, destinationClass, expectedPath) => {
  const input = { kind, canonicalBaseUrl, requestedModel };
  const decision = canonicalDestination({ ...input, role: 'screener' });
  expect(decision).toMatchObject({ ...input, role: 'screener', destinationClass });
  expect(requestTarget(decision).href).toBe(canonicalBaseUrl + expectedPath);
  expect(() => canonicalDestination({ ...input, role: 'generator' })).toThrow('invalid_destination');
});

test('refuses invalid roles, kinds, local decision hosts and non-record inputs', () => {
  for (const input of [
    null, [], 'anthropic', { ...compatible, role: 'other' }, { ...compatible, kind: 'toString' },
    { ...compatible, role: 'other', canonicalBaseUrl: 'https://example.test' },
    { ...compatible, kind: 'toString', canonicalBaseUrl: 'https://example.test' },
    { ...compatible, role: 'screener', canonicalBaseUrl: 'https://example.test' },
    { kind: 'local_decisions', role: 'screener', canonicalBaseUrl: 'https://example.test', requestedModel: 'kev' },
    { kind: 'openai_decisions', role: 'screener', canonicalBaseUrl: 'https://localhost', requestedModel: 'decision' },
    { kind: 'typesafe_jev', role: 'screener', canonicalBaseUrl: 'https://example.test', requestedModel: 'typesafe/jev' },
  ]) expect(() => canonicalDestination(input)).toThrow('invalid_destination');
});

test.each([
  '0.0.0.0', '0.1.2.3', '127.1.2.3', '10.1.2.3', '172.16.0.1', '172.31.255.255',
  '192.168.0.1', '100.64.0.1', '100.127.255.255', '169.254.0.1', '169.254.169.254',
  '192.0.0.1', '192.0.0.9', '192.0.2.1', '192.88.99.0', '192.88.99.1', '192.88.99.255',
  '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1',
  '224.0.0.1', '239.0.0.1', '240.0.0.1', '255.255.255.255',
  '[::]', '[fe80::1]', '[febf::1]', '[fec0::1]', '[fc00::1]', '[fd00::1]', '[ff02::1]',
  '[::ffff:127.0.0.1]', '[::ffff:a9fe:a9fe]', '[::127.0.0.1]', '[64:ff9b::a9fe:a9fe]',
  '[64:ff9b:1::a9fe:a9fe]', '[2002:7f00:1::1]', '[2001:0:1::1]', '[2001:db8::1]', '[3fff::1]',
  '[2000::1]', '[2001:1000::1]', '[2003:4000::1]', '[2420::1]', '[2b00::1]', '[2d00::1]',
  '[3ffe::]', '[3ffe::1]', '[3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff]', '[3fff:1000::1]',
  'localhost.', 'example.test.',
])('rejects non-public HTTPS literals and ambiguous fully-qualified host spellings %s', (host) => {
  expect(() => base(`https://${host}/v1`)).toThrow('invalid_destination');
});

test.each([
  '8.8.8.8', '172.32.0.1', '192.88.98.1', '192.88.100.1',
  '[2001:4860:0:0:0:0:0:8888]', '[2606:4700::1111]',
  '[2003:3fff::1]', '[241f:ffff::1]', '[2c0f:ffff::1]',
])(
  'accepts an unambiguous public IPv4 or IPv6 literal %s', (host) => {
    expect(base(`https://${host}/v1`).destinationClass).toBe('custom_remote');
    expect(requestTarget(base(`https://${host}/v1`)).pathname).toBe('/v1/chat/completions');
  },
);

test('bounds the raw URL before normalization and rejects tampered normalized bindings', () => {
  const root = 'https://example.test';
  expect(base(root + '/'.repeat(4096 - root.length)).canonicalBaseUrl).toBe(root);
  expect(() => base(root + '/'.repeat(4097 - root.length))).toThrow('invalid_destination');
  const destination = base(root);
  expect(() => requestTarget({ ...destination, destinationClass: 'local' })).toThrow('invalid_destination');
  expect(() => requestTarget({ ...destination, canonicalBaseUrl: root + '/' })).toThrow('invalid_destination');
  expect(() => canonicalDestination({ role: 'generator', kind: 'openai', requestedModel: 'sample', versionLabel: 'ns/sample' }))
    .toThrow('invalid_destination');
});

test.each([{}, { requestedModel: 'other-model' }, { versionLabel: 'other-version' }])(
  'requires a canonical destination snapshot when building a target (%j)', (change) => {
    const destination = canonicalDestination({
      kind: 'gemini', role: 'generator', requestedModel: 'fixture-model', versionLabel: 'fixture-version',
    });
    const copied = Object.freeze({ ...destination, ...change });
    expect(() => requestTarget(copied)).toThrow('invalid_destination');
    expect(requestTarget(destination).pathname).toBe('/v1beta/models/fixture-model:generateContent');
    expect(requestTarget(canonicalDestination(copied)).pathname)
      .toBe(`/v1beta/models/${copied.requestedModel}:generateContent`);
  },
);
