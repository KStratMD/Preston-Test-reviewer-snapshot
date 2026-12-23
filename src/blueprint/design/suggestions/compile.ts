import { validateMappingSet, type FieldMapping } from '../../../domain/mapping/MappingContract';
import { deepFreeze, type DeepReadonly } from '../../discovery/limits';
import { digestCanonical } from '../../engagement/canonical';
import type { MappingRecord } from '../../engagement/document';
import type { Suggestion, SuggestionRequest } from './types';
import { validateSuggestionResponse } from './response';
export type CompiledSuggestions = { ok: true; candidates: DeepReadonly<Record<string, FieldMapping>>; fieldMappings: DeepReadonly<FieldMapping[]> } | { ok: false; error: 'invalid_candidate' };
export function compileSuggestions(mapping: DeepReadonly<MappingRecord>, request: DeepReadonly<SuggestionRequest>, suggestions: DeepReadonly<Suggestion[]>): CompiledSuggestions {
  const valid = validateSuggestionResponse(request, { responseVersion: 1, suggestions });
  if (valid.ok === false) return { ok: false, error: 'invalid_candidate' };
  try {
    const candidates: Record<string, FieldMapping> = Object.create(null);
    for (const suggestion of valid.suggestions) {
      const source = request.source.fields.find(f => f.key === suggestion.sourceFieldKey), target = request.target.fields.find(f => f.key === suggestion.targetFieldKey);
      if (!source || !target) return { ok: false, error: 'invalid_candidate' };
      const direct: FieldMapping = { sourceField: source.path, targetField: target.path, transformationType: 'direct', isRequired: target.required === true };
      if (suggestion.transformationType === 'direct') candidates[suggestion.suggestionId] = direct;
      else {
        const table: Record<string, string> = Object.create(null);
        for (const { from, to } of suggestion.lookup.entries) table[from] = to;
        candidates[suggestion.suggestionId] = { ...direct, transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: digestCanonical(table), mappings: table, ...(Object.hasOwn(suggestion.lookup, 'defaultValue') ? { defaultValue: suggestion.lookup.defaultValue } : {}) } };
      }
    }
    const fieldMappings = [...structuredClone(mapping.fieldMappings), ...valid.suggestions.map(s => candidates[s.suggestionId])];
    if (!validateMappingSet(fieldMappings).ok) return { ok: false, error: 'invalid_candidate' };
    return { ok: true, candidates: deepFreeze(candidates), fieldMappings: deepFreeze(fieldMappings) };
  } catch { return { ok: false, error: 'invalid_candidate' }; }
}
