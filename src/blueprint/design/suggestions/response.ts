import { z } from 'zod';
import { boundedArray } from '../../discovery/contracts';
import { deepFreeze, type DeepReadonly } from '../../discovery/limits';
import { digestCanonical } from '../../engagement/canonical';
import { fieldPathSlot } from '../catalog';
import { DESIGN_LIMITS } from '../limits';
import { boundedJson, SuggestionJsonLimitError } from './json';
import type { AttemptIssue, Suggestion, SuggestionRequest } from './types';
const L = DESIGN_LIMITS.suggestions;
const common = { suggestionId: z.string().regex(/^g(0[1-9]|1[0-9]|20)$/), kind: z.literal('field_mapping'), sourceFieldKey: z.string().regex(/^s[0-9]{3,4}$/), targetFieldKey: z.string().regex(/^t[0-9]{3,4}$/), rationale: z.string().max(500) };
const lookupSchema = z.strictObject({ entries: boundedArray(z.strictObject({ from: z.string().max(256), to: z.string().max(256) }), L.maxLookupEntries, 1), defaultValue: z.string().max(256).optional() });
const schema = z.strictObject({ responseVersion: z.literal(1), suggestions: boundedArray(z.discriminatedUnion('transformationType', [z.strictObject({ ...common, transformationType: z.literal('direct') }), z.strictObject({ ...common, transformationType: z.literal('lookup'), lookup: lookupSchema })]), L.maxSuggestions) });
export type SuggestionValidation = { ok: true; suggestions: DeepReadonly<Suggestion[]>; batchDigest: string } | { ok: false; error: 'invalid_response' | 'response_too_large'; issues: AttemptIssue[]; issuesOmitted: number };
export function validateSuggestionResponse(request: DeepReadonly<SuggestionRequest>, body: unknown): SuggestionValidation {
  const issues: AttemptIssue[] = []; let omitted = 0;
  const add = (suggestionIndex?: number) => { if (issues.length < L.maxTerminalIssues) issues.push({ code: 'invalid_response', ...(suggestionIndex !== undefined ? { suggestionIndex } : {}) }); else omitted++; };
  try {
    const parsed = schema.safeParse(boundedJson(body, L.maxResponseBytes));
    if (!parsed.success) {
      for (const issue of parsed.error.issues) add(issue.path[0] === 'suggestions' && typeof issue.path[1] === 'number' && issue.path[1] < L.maxSuggestions ? issue.path[1] : undefined);
      return { ok: false, error: 'invalid_response', issues, issuesOmitted: omitted };
    }
    // With the repository's strictNullChecks=false, Zod's optional inference
    // makes bounded-array entries optional in nested objects. Reconstruct the
    // admitted union explicitly rather than asserting an unvalidated type.
    const suggestions: Suggestion[] = [];
    for (const s of parsed.data.suggestions) {
      const base = { suggestionId: s.suggestionId, kind: s.kind, sourceFieldKey: s.sourceFieldKey, targetFieldKey: s.targetFieldKey, rationale: s.rationale };
      if (s.transformationType === 'direct') suggestions.push({ ...base, transformationType: 'direct' });
      else {
        if (!s.lookup.entries) return { ok: false, error: 'invalid_response', issues: [{ code: 'invalid_response' }], issuesOmitted: 0 };
        suggestions.push({ ...base, transformationType: 'lookup', lookup: { entries: s.lookup.entries.map(entry => ({ from: entry.from, to: entry.to })), ...(Object.hasOwn(s.lookup, 'defaultValue') ? { defaultValue: s.lookup.defaultValue } : {}) } });
      }
    }
    const sources = new Map(request.source.fields.map(f => [f.key, f])), targets = new Map(request.target.fields.map(f => [f.key, f]));
    const usedIds = new Set<string>(), usedTargets = new Set<string>();
    const mapped = new Set(request.target.fields.filter(f => request.mappedTargetKeys.includes(f.key)).map(f => fieldPathSlot(f.path)));
    const opted = new Set(request.optInKeys);
    suggestions.forEach((s, i) => {
      const source = sources.get(s.sourceFieldKey), target = targets.get(s.targetFieldKey);
      if (usedIds.has(s.suggestionId)) add(i); usedIds.add(s.suggestionId);
      if (!source || !target) { add(i); return; }
      const slot = fieldPathSlot(target.path); if (mapped.has(slot) || usedTargets.has(slot)) add(i); usedTargets.add(slot);
      if (s.transformationType === 'lookup') {
        if (!opted.has(source.key) || source.enumValues === undefined) add(i);
        if (target.type === 'enum' && (!opted.has(target.key) || target.enumValues === undefined)) add(i);
        const seen = new Set<string>();
        for (const entry of s.lookup.entries) {
          if (seen.has(entry.from) || !source.enumValues?.includes(entry.from) || target.type === 'enum' && !target.enumValues?.includes(entry.to)) add(i);
          seen.add(entry.from);
        }
        const defaultValue = s.lookup.defaultValue;
        if (Object.hasOwn(s.lookup, 'defaultValue') && target.type === 'enum' && (defaultValue === undefined || !target.enumValues?.includes(defaultValue))) add(i);
      }
    });
    if (issues.length) return { ok: false, error: 'invalid_response', issues, issuesOmitted: omitted };
    return { ok: true, suggestions: deepFreeze(suggestions), batchDigest: digestCanonical({ responseVersion: 1, suggestions }) };
  } catch (error) {
    const code = error instanceof SuggestionJsonLimitError ? 'response_too_large' : 'invalid_response';
    return { ok: false, error: code, issues: [{ code }], issuesOmitted: 0 };
  }
}
