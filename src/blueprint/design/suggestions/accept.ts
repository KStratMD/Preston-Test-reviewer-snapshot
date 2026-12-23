import { validateMappingSet, type FieldMapping } from '../../../domain/mapping/MappingContract';
import type { DeepReadonly } from '../../discovery/limits';
import { commitMutation, RESERVED_SOURCE_REF_PREFIXES, type AuthoringDeps } from '../../engagement/authoring';
import { EngagementDocumentSchema, type EngagementDocument } from '../../engagement/document';
import { MAX_DOCUMENT_BYTES } from '../../engagement/bounds';
import { measureSavedBytes } from '../../engagement/documentBounds';
import type { SuggestionAdapterDescriptor, SuggestionFailure } from './types';

const SAVED_AT = '2000-01-01T00:00:00.000Z';
const REPLAY_LIMITATIONS = 'Operator-recorded acceptance of scripted mock (replay) suggestions, not a model result. It does not authenticate the reviewer or establish current passing tests or live vendor compatibility.';

/** @internal Read-only original-admission probe, before any candidate work. */
export function checkOriginalForAcceptance(document: DeepReadonly<EngagementDocument>): SuggestionFailure | undefined {
  // The existing measurer only reads. Keep its legacy mutable signature at this boundary.
  const original = measureSavedBytes(document as EngagementDocument, SAVED_AT);
  if (original.status === 'invalid_or_traversal_limit') return { ok: false, error: 'repair_measurement_unavailable' };
  if (original.status === 'byte_limit_exceeded' || original.bytes > MAX_DOCUMENT_BYTES) return { ok: false, error: 'repair_original_too_large' };
  return undefined;
}

/** @internal Pure candidate builder. It has no host capability, receipt or install authority. */
export function buildMappingCandidate(
  document: DeepReadonly<EngagementDocument>, mappingId: string, fieldMappings: DeepReadonly<FieldMapping[]>,
): { ok: true; document: EngagementDocument } | SuggestionFailure {
  const originalRefusal = checkOriginalForAcceptance(document);
  if (originalRefusal) return originalRefusal;
  const rows = validateMappingSet(fieldMappings);
  if (rows.ok === false) return { ok: false, error: 'invalid_candidate' };
  const candidate = EngagementDocumentSchema.parse(document);
  const mapping = candidate.technical.mappings.find(m => m.id === mappingId && m.status === 'active');
  if (!mapping) return { ok: false, error: 'unknown_mapping' };
  mapping.fieldMappings = rows.mappings;
  return { ok: true, document: candidate };
}

export function buildAcceptedDocument(
  document: DeepReadonly<EngagementDocument>, mappingId: string, fieldMappings: DeepReadonly<FieldMapping[]>,
  provenance: { descriptor: DeepReadonly<SuggestionAdapterDescriptor>; requestDigest: string }, reviewerRole: string, deps: AuthoringDeps,
  commitCandidate: typeof commitMutation = commitMutation,
): { ok: true; document: EngagementDocument } | SuggestionFailure {
  const mapped = buildMappingCandidate(document, mappingId, fieldMappings);
  if (mapped.ok === false) return mapped;
  const candidate = mapped.document;
  const observedAt = deps.now(), evidenceId = deps.newId('ev'), descriptor = provenance.descriptor;
  const replay = descriptor.mode === 'replay' ? ` Scripted mock: scripted_mock (replay); script ID ${descriptor.scriptId}; SHA-256 ${descriptor.scriptSha256}.` : '';
  candidate.evidence.push({ id: evidenceId, status: 'active', label: 'inferred', sourceRef: `${RESERVED_SOURCE_REF_PREFIXES[1]}v1:${descriptor.mode}:${descriptor.adapterId}:${provenance.requestDigest}`, statement: `Design suggestions accepted by ${reviewerRole} for targets: ${fieldMappings.slice(document.technical.mappings.find(m => m.id === mappingId)?.fieldMappings.length ?? 0).map(row => row.targetField).join(', ')}.${replay}`, observedAt, environment: 'synthetic workbench', ...(descriptor.mode === 'replay' ? { limitations: REPLAY_LIMITATIONS } : {}) });
  candidate.links.push({ id: deps.newId('link'), kind: 'evidenced_by', from: { type: 'mapping', id: mappingId }, to: { type: 'evidence', id: evidenceId } });
  const result = commitCandidate(document as EngagementDocument, candidate, { newId: prefix => deps.newId(prefix), now: () => observedAt });
  if (result.ok === false) return { ok: false, error: 'commit_failed' };
  const measured = measureSavedBytes(result.document, SAVED_AT);
  if (measured.status !== 'ok' || measured.bytes > MAX_DOCUMENT_BYTES) return { ok: false, error: 'commit_failed' };
  return result;
}
