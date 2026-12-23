import { deepFreeze, type DeepReadonly } from '../../discovery/limits';
import { canonicalize, digestCanonical } from '../../engagement/canonical';
import type { EngagementDocument } from '../../engagement/document';
import type { CatalogView } from '../binding';
import { fieldPathSlot, type CatalogField } from '../catalog';
import { DESIGN_LIMITS } from '../limits';
import type { FieldOption, RequestField, SuggestionRequest, SuggestionFailure } from './types';
import { boundedJson, SuggestionJsonLimitError } from './json';

/** Internal projection input. Enumeration values never enter the wire field list. */
export interface SuggestionPreview {
  source: RequestField[];
  target: RequestField[];
  fields: { key: string; path: string; enumAvailable: boolean }[];
  mappedTargetKeys: string[];
}
export type SuggestionRequestProjection = { ok: true; request: DeepReadonly<SuggestionRequest>; canonicalRequest: string; requestDigest: string } | SuggestionFailure;

export function buildLiveMappingRequest(
  doc: DeepReadonly<EngagementDocument>, mappingId: string, view: CatalogView, options: readonly FieldOption[],
): SuggestionRequestProjection {
  const projected = previewSuggestionRequest(doc, mappingId, view);
  if (projected.ok === false) return projected;
  const mapping = doc.technical.mappings.find(row => row.id === mappingId && row.status === 'active');
  const source = mapping?.sourceObjectId && view.objectFor(mapping.sourceObjectId);
  const target = mapping?.targetObjectId && view.objectFor(mapping.targetObjectId);
  if (!source || !target) return { ok: false, error: 'unbound' };

  const catalogFields = { source: source.fields, target: target.fields };
  const enums = new Set<string>();
  const descriptions = new Map<string, string>();
  for (const { side, path, option } of options) {
    const field = projected.preview[side].find(candidate => candidate.path === path);
    if (!field || !path.trim()) return { ok: false, error: 'unknown_opt_in' };
    if (option === 'enum') {
      if (field.enumValues === undefined || enums.has(field.key)) return { ok: false, error: 'unknown_opt_in' };
      enums.add(field.key);
    } else {
      const value = catalogFields[side].find(candidate => candidate.path === path)?.description;
      if (!value || descriptions.has(field.key)) return { ok: false, error: 'unknown_opt_in' };
      descriptions.set(field.key, value);
    }
  }

  const built = buildSuggestionRequest(projected.preview, [...enums]);
  if (built.ok === false) return built;
  const request = structuredClone(built.request);
  for (const field of [...request.source.fields, ...request.target.fields]) {
    const description = descriptions.get(field.key);
    if (description !== undefined) Object.assign(field, { description });
  }
  try {
    boundedJson(request, DESIGN_LIMITS.suggestions.maxRequestBytes);
    return { ok: true, request: deepFreeze(request), canonicalRequest: canonicalize(request), requestDigest: digestCanonical(request) };
  } catch (error) {
    return { ok: false, error: error instanceof SuggestionJsonLimitError ? 'request_too_large' : 'invalid_request' };
  }
}
export function previewSuggestionRequest(doc: DeepReadonly<EngagementDocument>, mappingId: string, view: CatalogView):
  { ok: true; preview: DeepReadonly<SuggestionPreview> } | SuggestionFailure {
  const mapping = doc.technical.mappings.find(m => m.id === mappingId && m.status === 'active');
  if (!mapping) return { ok: false, error: 'unknown_mapping' };
  const source = mapping.sourceObjectId && view.objectFor(mapping.sourceObjectId), target = mapping.targetObjectId && view.objectFor(mapping.targetObjectId);
  if (!source || !target) return { ok: false, error: 'unbound' };
  const L = DESIGN_LIMITS.suggestions;
  if (source.fields.length > L.maxFieldsPerSide || target.fields.length > L.maxFieldsPerSide || source.fields.length + target.fields.length > L.maxKeys) return { ok: false, error: 'request_too_large' };
  const project = (fields: DeepReadonly<CatalogField[]>, side: 's' | 't'): RequestField[] => fields.map((f, i) => ({
    key: `${side}${String(i + 1).padStart(3, '0')}`, path: f.path, type: f.type, required: f.required, isKey: f.key, readOnly: f.readOnly, maxLength: f.maxLength,
    ...(f.enumValues !== null ? { enumValues: [...f.enumValues] } : {}),
  }));
  const s = project(source.fields, 's'), t = project(target.fields, 't');
  const slots = new Set(mapping.fieldMappings.map(row => fieldPathSlot(row.targetField)));
  return { ok: true, preview: deepFreeze({ source: s, target: t, fields: [...s, ...t].map(f => ({ key: f.key, path: f.path, enumAvailable: f.enumValues !== undefined })), mappedTargetKeys: t.filter(f => slots.has(fieldPathSlot(f.path))).map(f => f.key) }) };
}
export function buildSuggestionRequest(preview: DeepReadonly<SuggestionPreview>, optInKeys: readonly string[]): SuggestionRequestProjection {
  if (!Array.isArray(optInKeys) || optInKeys.length > DESIGN_LIMITS.suggestions.maxKeys || optInKeys.some(k => typeof k !== 'string') || new Set(optInKeys).size !== optInKeys.length) return { ok: false, error: 'invalid_request' };
  const fields = [...preview.source, ...preview.target], available = new Set(fields.filter(f => f.enumValues !== undefined).map(f => f.key));
  if (optInKeys.some(k => !available.has(k))) return { ok: false, error: 'unknown_opt_in' };
  const opted = new Set(optInKeys);
  const project = (f: DeepReadonly<RequestField>): RequestField => ({ key: f.key, path: f.path, type: f.type, required: f.required, isKey: f.isKey, readOnly: f.readOnly, maxLength: f.maxLength, ...(opted.has(f.key) && f.enumValues !== undefined ? { enumValues: [...f.enumValues] } : {}) });
  const request: SuggestionRequest = { requestVersion: 1, task: 'field_mapping_suggestions', source: { objectKey: 'source', fields: preview.source.map(project) }, target: { objectKey: 'target', fields: preview.target.map(project) }, mappedTargetKeys: [...preview.mappedTargetKeys], allowedTransformations: ['direct', 'lookup'], optInKeys: fields.filter(f => opted.has(f.key)).map(f => f.key) };
  try {
    boundedJson(request, DESIGN_LIMITS.suggestions.maxRequestBytes);
    return { ok: true, request: deepFreeze(request), canonicalRequest: canonicalize(request), requestDigest: digestCanonical(request) };
  } catch (error) { return { ok: false, error: error instanceof SuggestionJsonLimitError ? 'request_too_large' : 'invalid_request' }; }
}
