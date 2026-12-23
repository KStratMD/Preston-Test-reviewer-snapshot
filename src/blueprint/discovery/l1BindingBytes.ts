import { isProxy, isSharedArrayBuffer, isUint8Array } from 'node:util/types';
import { checkRawJsonKeys } from '../engagement/rawJson';
import { canonicalJson, sha256Hex } from './canonical';
import { deny } from './l1ProspectiveRefusal';
import { DISCOVERY_LIMITS } from './limits';

function intrinsicGetter<T>(prototype: object, property: string): (value: object) => T {
  const getter = Object.getOwnPropertyDescriptor(prototype, property)?.get;
  if (getter === undefined) throw new Error(`Missing binary buffer getter: ${property}`);
  return value => getter.call(value) as T;
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const bufferOf = intrinsicGetter<ArrayBufferLike>(typedArrayPrototype, 'buffer');
const byteLengthOf = intrinsicGetter<number>(typedArrayPrototype, 'byteLength');
const isResizable = intrinsicGetter<boolean>(ArrayBuffer.prototype, 'resizable');
const isDetached = intrinsicGetter<boolean>(ArrayBuffer.prototype, 'detached');
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

interface BindingBytes {
  readonly rawSha256: string;
  parseJson(): unknown;
  matchesCanonicalArtifact(value: unknown): boolean;
}

/** Admit an ordinary fixed byte view, then keep the hashed bytes private. */
export function snapshotBindingBytes(input: unknown): BindingBytes {
  if (isProxy(input) || !isUint8Array(input)) return deny('invalid_input');
  const backing = bufferOf(input);
  if (isSharedArrayBuffer(backing) || isResizable(backing) || isDetached(backing)) return deny('invalid_input');
  if (byteLengthOf(input) > DISCOVERY_LIMITS.packet.maxSerializedBytes) return deny('input_out_of_bounds');

  // Constructing from a typed array copies its actual byte range without calling its iterator or species.
  const bytes = new Uint8Array(input);
  return Object.freeze({
    rawSha256: sha256Hex(bytes),
    parseJson(): unknown {
      try {
        const text = decoder.decode(bytes);
        checkRawJsonKeys(text, false, {
          // The raw scanner measures container depth from zero at the root.
          maxDepth: DISCOVERY_LIMITS.packet.maxJsonDepth - 1,
          maxStringChars: DISCOVERY_LIMITS.packet.maxSerializedBytes,
          rejectPrototypeKeys: false,
        });
        return JSON.parse(text) as unknown;
      } catch {
        return deny('invalid_input');
      }
    },
    matchesCanonicalArtifact(value: unknown): boolean {
      const canonical = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
      return canonical.length === bytes.length && canonical.every((byte, index) => byte === bytes[index]);
    },
  });
}

export function pinBindingBytes(value: unknown, expectedRawSha256: unknown): BindingBytes {
  const admitted = snapshotBindingBytes(value);
  if (admitted.rawSha256 !== expectedRawSha256) return deny('pin_mismatch');
  return admitted;
}
