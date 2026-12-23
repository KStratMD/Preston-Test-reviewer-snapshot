import { pinBindingBytes, snapshotBindingBytes } from '../../../../src/blueprint/discovery/l1BindingBytes';
import { sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { DISCOVERY_LIMITS } from '../../../../src/blueprint/discovery/limits';

const H = '0'.repeat(64);

describe('synthetic binding byte admission', () => {
  it('pins a Buffer subrange and reads only its private snapshot', () => {
    const bytes = Buffer.from('!{"x":1}?');
    const view = bytes.subarray(1, -1);
    const pin = sha256Hex(view);
    const admitted = pinBindingBytes(view, pin);
    bytes.fill(0);
    expect(admitted.rawSha256).toBe(pin);
    expect(admitted.parseJson()).toEqual({ x: 1 });
    expect(Object.isFrozen(admitted)).toBe(true);
  });

  it('refuses incorrect pins before reading malformed JSON', () => {
    const bytes = Uint8Array.of(0xff);
    expect(() => pinBindingBytes(bytes, H)).toThrow('pin_mismatch');
    expect(() => pinBindingBytes(bytes, sha256Hex(bytes)).parseJson()).toThrow('invalid_input');
    const withBom = Buffer.from('\ufeff{"x":1}');
    expect(() => pinBindingBytes(withBom, sha256Hex(withBom)).parseJson()).toThrow('invalid_input');
  });

  it('rejects duplicate JSON keys, including keys written with escapes', () => {
    for (const text of ['{"x":0,"x":1}', '{"nested":[{"x":0,"\\u0078":1}]}']) {
      const bytes = Buffer.from(text);
      expect(() => pinBindingBytes(bytes, sha256Hex(bytes)).parseJson()).toThrow('invalid_input');
    }
  });

  it('admits the exact container depth limit and refuses one extra level', () => {
    const limit = DISCOVERY_LIMITS.packet.maxJsonDepth;
    const nested = (depth: number) => Buffer.from('['.repeat(depth) + ']'.repeat(depth));
    const inBounds = nested(limit);
    const tooDeep = nested(limit + 1);
    expect(pinBindingBytes(inBounds, sha256Hex(inBounds)).parseJson()).toEqual(JSON.parse(inBounds.toString('utf8')));
    expect(() => pinBindingBytes(tooDeep, sha256Hex(tooDeep)).parseJson()).toThrow('invalid_input');
  });

  it('verifies canonical artifact bytes including the final newline', () => {
    const value = { b: 2, a: 1 };
    const canonical = Buffer.from('{"a":1,"b":2}\n');
    expect(snapshotBindingBytes(canonical).matchesCanonicalArtifact(value)).toBe(true);
    expect(snapshotBindingBytes(Buffer.from('{"b":2,"a":1}\n')).matchesCanonicalArtifact(value)).toBe(false);
    expect(snapshotBindingBytes(canonical.subarray(0, -1)).matchesCanonicalArtifact(value)).toBe(false);
  });

  it('rejects fake views and proxies without executing property traps', () => {
    const trap = jest.fn(() => { throw new Error('caller property read'); });
    const proxy = new Proxy(Uint8Array.of(1), { get: trap, getPrototypeOf: trap, ownKeys: trap });
    const fake = Object.defineProperty({ [Symbol.toStringTag]: 'Uint8Array' }, 'byteLength', { get: trap });
    for (const input of [proxy, fake, new Uint16Array(1), new Uint8ClampedArray(1), new DataView(new ArrayBuffer(1))]) {
      expect(() => snapshotBindingBytes(input)).toThrow('invalid_input');
    }
    expect(trap).not.toHaveBeenCalled();
  });

  it('reads intrinsic view metadata instead of caller-defined properties', () => {
    const bytes = Buffer.from('{"x":1}');
    const pin = sha256Hex(bytes);
    const trap = jest.fn(() => { throw new Error('caller property read'); });
    for (const key of ['buffer', 'byteLength', 'byteOffset', 'constructor', Symbol.iterator]) {
      Object.defineProperty(bytes, key, { get: trap });
    }
    expect(pinBindingBytes(bytes, pin).parseJson()).toEqual({ x: 1 });
    expect(trap).not.toHaveBeenCalled();
  });

  it('refuses shared, resizable and detached backing stores', () => {
    const shared = new Uint8Array(new SharedArrayBuffer(1));
    const resizable = new Uint8Array(Reflect.construct(ArrayBuffer, [1, { maxByteLength: 2 }]) as ArrayBuffer);
    const detached = Uint8Array.of(1);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    for (const view of [shared, resizable, detached]) {
      expect(() => snapshotBindingBytes(view)).toThrow('invalid_input');
    }
  });

  it('caps bytes by intrinsic view size before taking the snapshot', () => {
    const bytes = new Uint8Array(DISCOVERY_LIMITS.packet.maxSerializedBytes + 1);
    Object.defineProperty(bytes, 'byteLength', { value: 1 });
    expect(() => snapshotBindingBytes(bytes)).toThrow('input_out_of_bounds');
  });
});
