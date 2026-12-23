import { createHmac } from 'node:crypto';
import type { IdentityIndexEntry } from '../../../../src/blueprint/collaboration/contracts';
import {
  hmacHasher, normaliseIdentifier, nullScanner, SyntheticIdentityProvider,
} from '../../../../src/blueprint/collaboration/ports';
import { counterRandom, fixedClock, TEST_KEY } from './fixtures';

const refusal = { ok: false, code: 'synthetic_identity_required' };
const assertion = (identifier: string, kind: 'internal' | 'customer' = 'customer') => ({ synthetic: true, kind, identifier });

function setup(index: ReadonlyMap<string, IdentityIndexEntry> = new Map()) {
  const hasher = hmacHasher(TEST_KEY);
  const random = counterRandom();
  const read = jest.fn(() => index);
  return { provider: new SyntheticIdentityProvider(hasher, random, read), hasher, read };
}

test.each([
  [' Alice@EXAMPLE.test ', 'alice@example.test'],
  [' BOB@EXAMPLE.invalid ', 'bob@example.invalid'],
])('normalizes and verifies %s on its exact reserved domain', (raw, normalized) => {
  expect(normaliseIdentifier(raw)).toBe(normalized);
  const { provider, hasher, read } = setup();
  const result = provider.verify(assertion(raw));
  const identifierDigest = hasher.digest(normalized);
  const principal = {
    principalId: 'prn_0000000000000001', kind: 'customer', identifierDigest, assurance: 'synthetic',
  };
  expect(result).toEqual({ ok: true, value: {
    principal, proposedIndex: { identifierDigest, principalId: principal.principalId, kind: 'customer' },
  } });
  if (!result.ok) throw new Error('expected a verified synthetic principal');
  expect(Object.isFrozen(result.value.proposedIndex)).toBe(true);
  expect(JSON.stringify(result)).not.toContain(normalized);
  expect(read).toHaveBeenCalledTimes(1);
});

test.each([
  'a@example.com', 'a@sub.example.test', 'a@example.test.evil.com', 'a@sub.example.invalid',
  'a@example.test.', '@example.test', 'ab example@example.test', 'a@@example.test',
  'example.test', 'a@',
])('refuses %s without consulting the identity index', raw => {
  const { provider, read } = setup();
  expect(normaliseIdentifier(raw)).toBeUndefined();
  expect(provider.verify(assertion(raw))).toEqual(refusal);
  expect(read).not.toHaveBeenCalled();
});

test('admits 254 characters and refuses 255 after trimming', () => {
  const accepted = 'a'.repeat(241) + '@example.test';
  const rejected = 'b' + accepted;
  const { provider } = setup();
  expect(accepted).toHaveLength(254);
  expect(rejected).toHaveLength(255);
  expect(normaliseIdentifier(' ' + accepted + ' ')).toBe(accepted);
  expect(provider.verify(assertion(accepted))).toMatchObject({ ok: true });
  expect(normaliseIdentifier(rejected)).toBeUndefined();
  expect(provider.verify(assertion(rejected))).toEqual(refusal);
});

test('rejects extra fields, foreign assurance, and non-data assertions', () => {
  const { provider, read } = setup();
  const valid = assertion('a@example.test');
  const get = jest.fn(() => 'a@example.test');
  const accessor = { synthetic: true, kind: 'customer', get identifier() { return get(); } };
  const inherited: unknown = Object.create(valid);
  for (const input of [
    null, { ...valid, synthetic: false }, { ...valid, assurance: 'external' },
    { ...valid, kind: 'staff' }, { ...valid, extra: true }, accessor, inherited,
  ]) expect(provider.verify(input)).toEqual(refusal);
  expect(get).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test('verification alone proposes fresh IDs and leaves the index unchanged', () => {
  const index = new Map<string, IdentityIndexEntry>();
  const { provider } = setup(index);
  const first = provider.verify(assertion('alice@example.test'));
  const again = provider.verify(assertion('ALICE@example.test'));
  expect(first).toMatchObject({ ok: true, value: { principal: { principalId: 'prn_0000000000000001' } } });
  expect(again).toMatchObject({ ok: true, value: { principal: { principalId: 'prn_0000000000000002' } } });
  expect(index).toEqual(new Map());
});

test('a matching committed entry reuses its ID, and a kind mismatch refuses unchanged', () => {
  const index = new Map<string, IdentityIndexEntry>();
  const { provider, hasher } = setup(index);
  const identifierDigest = hasher.digest('alice@example.test');
  const stored = Object.freeze({
    identifierDigest, principalId: 'prn_0123456789abcdef', kind: 'internal',
  } as const);
  index.set(identifierDigest, stored);
  const before = JSON.stringify([...index.entries()]);
  const result = provider.verify(assertion(' ALICE@EXAMPLE.TEST ', 'internal'));
  expect(result).toEqual({ ok: true, value: {
    principal: { ...stored, assurance: 'synthetic' }, proposedIndex: null,
  } });
  expect(provider.verify(assertion('alice@example.test', 'customer'))).toEqual(refusal);
  expect(JSON.stringify([...index.entries()])).toBe(before);
  expect(provider.verify(assertion('new@example.test'))).toMatchObject({
    ok: true, value: { principal: { principalId: 'prn_0000000000000001' } },
  });
});

test('hashes using captured key bytes and reports the offline scanner status', () => {
  const key = Buffer.from(TEST_KEY);
  const hasher = hmacHasher(key);
  const value = 'seed@example.invalid';
  const expected = createHmac('sha256', TEST_KEY).update(value).digest('hex');
  key.fill(0);
  expect(hasher.digest(value)).toBe(expected);
  expect(hasher.digest(value)).toMatch(/^[a-f0-9]{64}$/);
  expect(nullScanner.scan(value)).toEqual({ status: 'not_scanned', codes: [] });
  const clock = fixedClock(1000);
  expect(clock.now()).toBe(1000);
  clock.advance(20);
  expect(clock.now()).toBe(1020);
});
