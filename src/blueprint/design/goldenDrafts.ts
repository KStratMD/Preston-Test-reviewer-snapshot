import { toPath } from 'lodash';
import { FieldPathSchema, resolveLookupTable } from '../../domain/mapping/MappingContract';
import type { MappingRecord } from '../engagement/document';
import { deepFreeze, type DeepReadonly } from '../discovery/limits';
import { fieldPathSlot, type CatalogObject, type CatalogFieldType } from './catalog';
import { DESIGN_LIMITS } from './limits';

export type GoldenInputDraft = {
  draftId: string;
  reason: 'all_fields' | 'required_missing' | 'lookup_miss' | 'empty_string';
  fieldMappingIndex?: number;
  input: { fields: Record<string, unknown>; metadata: Record<string, unknown> };
};

const DRAFT_LIMIT_MESSAGES = {
  draft_array_index_limit: `draft_array_index_limit: maximum array index is ${DESIGN_LIMITS.drafts.maxArrayIndex}`,
  draft_array_size_limit: `draft_array_size_limit: maximum aggregate array slots is ${DESIGN_LIMITS.drafts.maxArraySlots}`,
  draft_array_property_conflict: 'draft_array_property_conflict: a named path segment cannot be written into an array container',
  draft_path_depth_limit: `draft_path_depth_limit: maximum path segments is ${DESIGN_LIMITS.drafts.maxPathSegments}`,
} as const;
export type GoldenDraftLimitCode = keyof typeof DRAFT_LIMIT_MESSAGES;

/** A visible draft-only refusal; canonical manual mapping paths stay unchanged. */
export class GoldenDraftLimitError extends RangeError {
  constructor(readonly code: GoldenDraftLimitCode = 'draft_array_index_limit') {
    super(DRAFT_LIMIT_MESSAGES[code]);
    this.name = 'GoldenDraftLimitError';
  }
}

export const PLACEHOLDER_BY_TYPE = deepFreeze({
  string: 'sample-text', integer: 1, decimal: '1.00', boolean: true,
  date: '2026-01-01', datetime: '2026-01-01T00:00:00Z', enum: 'sample-enum',
  reference: 'sample-ref', object: {}, array: [], unknown: 'sample-text',
});

/** Never reuse an inherited object/function as an intermediate path container. */
function write(fields: Record<string, unknown>, segments: string[], value: unknown): void {
  let cursor: object = fields;
  const named = (container: object, segment: string): boolean => Array.isArray(container) && !/^(0|[1-9]\d*)$/.test(segment);
  const refuse = (): never => { throw new GoldenDraftLimitError('draft_array_property_conflict'); };
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    if (named(cursor, segment)) refuse();
    const existing: unknown = Object.hasOwn(cursor, segment) ? Reflect.get(cursor, segment) : undefined;
    if (existing !== null && typeof existing === 'object') cursor = existing;
    else {
      const next = segments[i + 1];
      const child = /^(0|[1-9]\d*)$/.test(next) && Number(next) < 0xffffffff ? [] : {};
      Object.defineProperty(cursor, segment, { value: child, enumerable: true, writable: true, configurable: true });
      cursor = child;
    }
  }
  if (named(cursor, segments[segments.length - 1])) refuse();
  Object.defineProperty(cursor, segments[segments.length - 1], { value, enumerable: true, writable: true, configurable: true });
}

/** Pure proposals only: callers must supply expected results and recheck live capacity. */
export function draftGoldenInputs(mapping: MappingRecord, source: DeepReadonly<CatalogObject> | null): GoldenInputDraft[] {
  const capacity = Math.max(0, DESIGN_LIMITS.drafts.maxGoldenCases - mapping.goldenCases.length);
  if (!capacity) return [];
  const catalog = new Map(source?.fields.map(field => [fieldPathSlot(field.path), field]));
  const uniquePaths = new Map<string, string[]>();
  const slotsByPrefix = new Map<string, number>();
  let arraySlots = 0;
  const path = (value: string): string[] => {
    const segments = toPath(FieldPathSchema.parse(value));
    if (segments.length > DESIGN_LIMITS.drafts.maxPathSegments) throw new GoldenDraftLimitError('draft_path_depth_limit');
    // The root is the fields object. Numeric descendants can be array indices,
    // even when a catalog array placeholder already supplied their container.
    if (segments.some((segment, index) => index > 0 && /^(0|[1-9]\d*)$/.test(segment) && Number(segment) > DESIGN_LIMITS.drafts.maxArrayIndex)) throw new GoldenDraftLimitError();
    const key = JSON.stringify(segments), prior = uniquePaths.get(key);
    if (prior) return prior;
    // Count each container's maximum extent once. All branch drafts use a
    // subset of these paths, so this full-draft budget covers every build.
    for (let i = 1; i < segments.length; i++) {
      if (!/^(0|[1-9]\d*)$/.test(segments[i])) continue;
      const prefix = JSON.stringify(segments.slice(0, i)), slots = Number(segments[i]) + 1;
      const previous = slotsByPrefix.get(prefix) ?? 0;
      if (slots <= previous) continue;
      arraySlots += slots - previous;
      if (arraySlots > DESIGN_LIMITS.drafts.maxArraySlots) throw new GoldenDraftLimitError('draft_array_size_limit');
      slotsByPrefix.set(prefix, slots);
    }
    uniquePaths.set(key, segments);
    return segments;
  };
  const rows = mapping.fieldMappings.map(row => {
    const segments = path(row.sourceField);
    if (row.transformationType === 'concatenation') for (const extra of row.transformationConfig?.fields ?? []) path(extra);
    return { row, segments, type: catalog.get(JSON.stringify(segments))?.type ?? 'string' };
  });
  const unique = [...uniquePaths.values()].sort((a, b) => a.length - b.length);
  const placeholder = (segments: string[]): unknown => {
    const field = catalog.get(JSON.stringify(segments));
    const type: CatalogFieldType = field?.type ?? 'string';
    return structuredClone(type === 'enum' ? field?.enumValues?.[0] ?? PLACEHOLDER_BY_TYPE.enum : PLACEHOLDER_BY_TYPE[type]);
  };
  const build = (omit?: string[]): GoldenInputDraft['input'] => {
    const fields: Record<string, unknown> = {};
    for (const segments of unique) {
      if (omit && omit.every((segment, i) => segments[i] === segment)) continue;
      write(fields, segments, placeholder(segments));
    }
    return { fields, metadata: {} };
  };
  const drafts: GoldenInputDraft[] = [];
  const add = (reason: GoldenInputDraft['reason'], input: GoldenInputDraft['input'], index?: number): void => {
    drafts.push({ draftId: `${mapping.id}:${reason}${index === undefined ? '' : `:${index}`}`, reason, ...(index === undefined ? {} : { fieldMappingIndex: index }), input });
  };
  add('all_fields', build());
  for (let i = 0; i < rows.length && drafts.length < capacity; i++) if (rows[i].row.isRequired) add('required_missing', build(rows[i].segments), i);
  for (let i = 0; i < rows.length && drafts.length < capacity; i++) {
    const { row, segments } = rows[i];
    if (row.transformationType !== 'lookup') continue;
    const table = resolveLookupTable(row.transformationConfig ?? {});
    let value = '__blueprint_unmatched__', suffix = 0;
    while (table && Object.hasOwn(table, value)) value = `__blueprint_unmatched__${++suffix}`;
    const input = build(); write(input.fields, segments, value); add('lookup_miss', input, i);
  }
  for (let i = 0; i < rows.length && drafts.length < capacity; i++) {
    const { row, segments, type } = rows[i];
    if (!row.isRequired || type !== 'string') continue;
    const input = build(); write(input.fields, segments, ''); add('empty_string', input, i);
  }
  return drafts;
}
