import { isArrayBuffer, isUint8Array } from 'node:util/types';

/**
 * Byte copies that caller-controlled objects cannot redirect.
 *
 * %TypedArray%.prototype.slice allocates its result through the source's
 * species constructor (`constructor[Symbol.species]`), which an own property,
 * a subclass or a process-wide override can replace: the "copy" can then be
 * larger than the source, or an array the caller keeps and changes later. A
 * copy here is allocated as a plain Uint8Array of the source's intrinsic
 * length and filled by the intrinsic `set`, which reads the source through
 * its internal slots and never consults a species, getter or own property.
 */
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const intrinsicBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get! as (this: Uint8Array) => ArrayBufferLike;
const intrinsicDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')!.get! as (this: ArrayBuffer) => boolean;
const intrinsicResizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')!.get! as (this: ArrayBuffer) => boolean;

/** %TypedArray%.prototype.byteLength, which an own `byteLength` or `length` property or a subclass getter cannot shadow. */
export const intrinsicByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get! as (this: Uint8Array) => number;
const intrinsicSet = (typedArrayPrototype as { set: (this: Uint8Array, source: ArrayLike<number>) => void }).set;
const PlainUint8Array = Uint8Array;

/** A genuine byte view backed by an attached, fixed ArrayBuffer. */
export function isFixedUint8Array(value: unknown): value is Uint8Array {
  if (!isUint8Array(value)) return false;
  const backing = intrinsicBuffer.call(value);
  return isArrayBuffer(backing) && !intrinsicDetached.call(backing) && !intrinsicResizable.call(backing);
}

/** A fresh, plain Uint8Array holding exactly the source's bytes; throws TypeError if the source is not a typed array. */
export function copyBytes(source: Uint8Array): Uint8Array {
  const copy = new PlainUint8Array(intrinsicByteLength.call(source));
  intrinsicSet.call(copy, source);
  return copy;
}
