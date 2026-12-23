import { isProxy } from 'node:util/types';
import { z } from 'zod';
import { pinBindingBytes } from './l1BindingBytes';
import { ShaSchema } from './l1ComparisonProtocol';
import { AuthorDraftSchema, AuthoritySchema } from './l1MsiBindingContract';
import { strict } from './l1ProspectiveProtocol';
import { deny } from './l1ProspectiveRefusal';

export const bindingInputFields = Object.freeze(['authorityBytes', 'scopeBytes', 'draftBytes', 'pins'] as const);
export const literalInputFields = Object.freeze(['manifestBytes', 'manifestRawSha256'] as const);

const PinSchema = z.strictObject({
  authorityRawSha256: ShaSchema,
  scopeRawSha256: ShaSchema,
  draftRawSha256: ShaSchema,
});

function ownDataValue(input: object, name: string): unknown {
  const property = Object.getOwnPropertyDescriptor(input, name);
  if (!property?.enumerable || !Object.hasOwn(property, 'value')) return deny('invalid_input');
  return property.value as unknown;
}

/** Read an exact data envelope without calling getters or proxy traps. */
export function bindingFields<Key extends string>(input: unknown, keys: readonly Key[]): Record<Key, unknown> {
  if (typeof input !== 'object' || input === null || isProxy(input)
    || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== keys.length) {
    return deny('invalid_input');
  }
  return Object.fromEntries(keys.map(name => [name, ownDataValue(input, name)])) as Record<Key, unknown>;
}

export function parseBindingInputs<Scope>(input: Record<typeof bindingInputFields[number], unknown>, readScope: (value: unknown) => Scope) {
  const pins = strict(PinSchema, input.pins);
  const authority = pinBindingBytes(input.authorityBytes, pins.authorityRawSha256);
  const scope = pinBindingBytes(input.scopeBytes, pins.scopeRawSha256);
  const draft = pinBindingBytes(input.draftBytes, pins.draftRawSha256);

  // Verify all input pins before decoding any document.
  return {
    pins,
    scope: readScope(scope.parseJson()),
    authority: strict(AuthoritySchema, authority.parseJson()),
    draft: strict(AuthorDraftSchema, draft.parseJson()),
  };
}

function pair(input: unknown): [unknown, unknown] {
  if (isProxy(input) || !Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype
    || input.length !== 2 || Reflect.ownKeys(input).length !== 3) return deny('literal_inputs');
  return [ownDataValue(input, '0'), ownDataValue(input, '1')];
}

export function pinLiteralInputs(input: Record<typeof literalInputFields[number], unknown>) {
  const manifests = pair(input.manifestBytes);
  const pins = pair(input.manifestRawSha256);
  return manifests.map((bytes, index) => pinBindingBytes(bytes, pins[index]));
}
