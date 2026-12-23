import { z } from 'zod';
import { toPath } from 'lodash';
import { FieldPathSchema } from '../../domain/mapping/MappingContract';
import { boundedArray, whenClean, toIssues, type ContractIssue } from '../discovery/contracts';
import { deepFreeze, type DeepReadonly } from '../discovery/limits';
import { digestCanonical } from '../engagement/canonical';
import { DESIGN_LIMITS } from './limits';

const L = DESIGN_LIMITS.catalog;

/** Identity for an already-validated canonical path; retain the original for display. */
export function fieldPathSlot(path: string): string {
  return JSON.stringify(toPath(path));
}

const FieldTypeSchema = z.enum([
  'string', 'integer', 'decimal', 'boolean', 'date', 'datetime',
  'enum', 'reference', 'object', 'array', 'unknown',
]);
const FieldSchema = z.strictObject({
  path: z.string().max(L.maxPathChars, { message: 'path_too_long' }).pipe(FieldPathSchema),
  type: FieldTypeSchema,
  required: z.boolean().nullable(),
  key: z.boolean(),
  readOnly: z.boolean().nullable(),
  maxLength: z.number().int().min(0).nullable(),
  enumValues: boundedArray(z.string().max(L.maxEnumValueChars), L.maxEnumValues).nullable(),
  referenceObject: z.string().nullable(),
  description: z.string().max(L.maxDescriptionChars).nullable(),
});

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

const ObjectSchema = z.strictObject({
  objectKey: z.string(),
  apiObject: z.string(),
  fields: boundedArray(FieldSchema, L.maxFieldsPerObject),
}).refine(object => unique(object.fields.map(field => fieldPathSlot(field.path))), {
  ...whenClean, path: ['fields'], message: 'duplicate_field_path',
});

const SystemSchema = z.strictObject({
  systemKey: z.string(),
  label: z.string().max(L.maxLabelChars),
  vendor: z.string().optional(),
  objects: boundedArray(ObjectSchema, L.maxObjects),
}).refine(system => unique(system.objects.map(object => object.objectKey)), {
  ...whenClean, path: ['objects'], message: 'duplicate_object_key',
});

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Count array lengths before parsing field elements or constructing slot indexes. */
const CountedInputSchema = z.unknown().transform((input, ctx) => {
  if (!record(input) || !Array.isArray(input.systems)) return input;
  const refuse = (path: (string | number)[], message: string) => {
    ctx.addIssue({ code: 'custom', path, message });
    return z.NEVER;
  };
  if (input.systems.length > L.maxSystems) return refuse(['systems'], 'systems_limit');
  let objects = 0;
  let fields = 0;
  for (let s = 0; s < input.systems.length; s++) {
    const system: unknown = input.systems[s];
    if (!record(system) || !Array.isArray(system.objects)) continue;
    objects += system.objects.length;
    if (objects > L.maxObjects) return refuse(['systems'], 'objects_limit');
    for (let o = 0; o < system.objects.length; o++) {
      const object: unknown = system.objects[o];
      if (!record(object) || !Array.isArray(object.fields)) continue;
      if (object.fields.length > L.maxFieldsPerObject) {
        return refuse(['systems', s, 'objects', o, 'fields'], 'fields_per_object_limit');
      }
      fields += object.fields.length;
      if (fields > L.maxFields) return refuse(['systems'], 'fields_limit');
    }
  }
  return input;
});

export const CatalogSchema = CountedInputSchema.pipe(z.strictObject({
  format: z.literal('squire-schema-catalog'),
  catalogSchemaVersion: z.literal(1),
  catalogId: z.string(),
  label: z.string().max(L.maxLabelChars),
  declaredVersion: z.string().optional(),
  origin: z.enum(['synthetic', 'operator_supplied']),
  systems: boundedArray(SystemSchema, L.maxSystems),
}).refine(catalog => unique(catalog.systems.map(system => system.systemKey)), {
  ...whenClean, path: ['systems'], message: 'duplicate_system_key',
})).superRefine((catalog, ctx) => {
  // Accessors can change between preflight and parsing. A failed bounded-array
  // parse may retain raw elements, so whenClean gates traversal of parsed output.
  // Retain the preflight's before-elements guard.
  let objects = 0;
  let fields = 0;
  for (const system of catalog.systems) {
    objects += system.objects.length;
    for (const object of system.objects) fields += object.fields.length;
  }
  if (objects > L.maxObjects) ctx.addIssue({ code: 'custom', path: ['systems'], message: 'objects_limit' });
  if (fields > L.maxFields) ctx.addIssue({ code: 'custom', path: ['systems'], message: 'fields_limit' });
}, whenClean);

export type Catalog = z.infer<typeof CatalogSchema>;
export type CatalogSystem = z.infer<typeof SystemSchema>;
export type CatalogObject = z.infer<typeof ObjectSchema>;
export type CatalogField = z.infer<typeof FieldSchema>;
export type CatalogFieldType = z.infer<typeof FieldTypeSchema>;
export type CatalogParse =
  | { ok: true; catalog: DeepReadonly<Catalog>; digest: string }
  | { ok: false; issues: ContractIssue[]; issuesOmitted?: number };

/** Pure unknown-value parser; production text admission uses the 2 MiB-bounded parseCatalogText. */
export function parseCatalog(input: unknown): CatalogParse {
  const result = CatalogSchema.safeParse(input);
  if (!result.success) {
    const issues = toIssues(result.error);
    const omitted = result.error.issues.length - issues.length;
    return { ok: false, issues, ...(omitted > 0 ? { issuesOmitted: omitted } : {}) };
  }
  // Optional undefined properties in in-memory callers have no JSON member.
  // Zod retains explicit undefined, whereas canonical JSON deliberately refuses it.
  if (result.data.declaredVersion === undefined) delete result.data.declaredVersion;
  for (const system of result.data.systems) if (system.vendor === undefined) delete system.vendor;
  const catalog = deepFreeze(result.data);
  return { ok: true, catalog, digest: digestCanonical(catalog) };
}

/** A lexical preflight: ignore structural characters inside JSON strings. */
function exceedsDepth(text: string): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const character of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === '{' || character === '[') {
      if (++depth > L.maxJsonDepth) return true;
    } else if (character === '}' || character === ']') depth--;
  }
  return false;
}

export function parseCatalogText(text: string): CatalogParse {
  if (Buffer.byteLength(text, 'utf8') > L.maxTextBytes) {
    return { ok: false, issues: [{ path: '', code: 'catalog_too_large' }] };
  }
  if (exceedsDepth(text)) return { ok: false, issues: [{ path: '', code: 'catalog_too_deep' }] };
  let input: unknown;
  try { input = JSON.parse(text); }
  catch { return { ok: false, issues: [{ path: '', code: 'invalid_json' }] }; }
  return parseCatalog(input);
}
