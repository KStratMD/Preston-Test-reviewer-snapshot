import { randomBytes } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { z } from 'zod';
import { EngagementDocumentSchema, RecordSchemas, CAPABILITIES, LINK_KINDS, PROFILES, type EngagementDocument, type EngagementProfile, type LinkRecord } from './document';
import { RECORD_REGISTRY, RECORD_TYPES, listRecords, findRecord, type RecordRef, type RecordType, type AnyRecord } from './records';
import { validateReferences, liveReferencesTo } from './references';
import { checkDocumentBounds, measureCanonicalContent, measureSavedBytes, verifyDocumentAttachments } from './documentBounds';
import { MAX_DOCUMENT_BYTES, MAX_EMBEDDED, MAX_JSON_DEPTH, MAX_RECORDS, MAX_STRING_CHARS, checkJsonBoundsBounded } from './bounds';
import { canonicalize, digestCanonical } from './canonical';
import { freezeHistory } from './immutable';
import { countIdentified } from './records';
import { verifyBaseline } from './baselines';

export interface AuthoringDeps { newId(prefix: string): string; now(): string }
export const defaultAuthoringDeps: AuthoringDeps = { newId: prefix => `${prefix}_${randomBytes(8).toString('hex')}`, now: () => new Date().toISOString() };
export const newExternalAlias = (): string => `x-${randomBytes(6).toString('hex')}`;

/** Host-owned attribution families, including future versions of each format. */
export const RESERVED_SOURCE_REF_PREFIXES = ['blueprint-mapping-test-review:', 'blueprint-design-suggestion:'] as const;
export function isReservedEvidence(record: { sourceRef?: string }): boolean {
  const sourceRef = record.sourceRef;
  return typeof sourceRef === 'string' && RESERVED_SOURCE_REF_PREFIXES.some(prefix => sourceRef.startsWith(prefix));
}

/** Fields only the authoring service writes; never accepted from a caller (Codex R16). */
const IMMUTABLE_FIELDS = ['id', 'status', 'retiredReason', 'externalAlias', 'legacy'] as const;
/** Fields whose only legitimate path is a dedicated operation (contradiction resolution, supersession), never a generic patch. */
const OPERATION_OWNED_FIELDS: Partial<Record<RecordType, readonly string[]>> = { contradiction: ['state', 'decisionId'], decision: ['supersededById', 'revokedReason'] };
const shape = (type: RecordType): Record<string, z.ZodTypeAny> => (RecordSchemas[type] as unknown as { shape: Record<string, z.ZodTypeAny> }).shape;
const omitKeys = (type: RecordType): string[] => [...IMMUTABLE_FIELDS, ...(OPERATION_OWNED_FIELDS[type] ?? [])];
/** Draft schema for add_record: the record schema without service-owned fields, strict. */
export const draftSchema = (type: RecordType): z.ZodTypeAny => { const s = shape(type); return z.object(Object.fromEntries(Object.entries(s).filter(([k]) => !omitKeys(type).includes(k)))).strict(); };
/** Patch schema for update_record: every remaining field optional, strict; `clear` names optional fields to delete (Codex R11). */
export const patchSchema = (type: RecordType): z.ZodTypeAny => { const s = shape(type); const editable = Object.entries(s).filter(([k]) => !omitKeys(type).includes(k)); return z.object(Object.fromEntries(editable.map(([k, v]) => [k, v.optional()]))).strict(); };
export const clearableKeys = (type: RecordType): string[] => Object.entries(shape(type)).filter(([k, v]) => !omitKeys(type).includes(k) && v.isOptional()).map(([k]) => k);

const Id = z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/);
const RecordTypeSchema = z.enum(RECORD_TYPES as [RecordType, ...RecordType[]]);
const Ref = z.object({ type: RecordTypeSchema, id: Id }).strict();
const DecisionDraft = z.object({ statement: z.string().max(MAX_STRING_CHARS), rationale: z.string().max(MAX_STRING_CHARS), responsibleRole: z.string().max(MAX_STRING_CHARS), selectedValue: z.string().max(MAX_STRING_CHARS).optional() }).strict();
type DecisionDraftInput = z.infer<typeof DecisionDraft>;
const contextShape = (EngagementDocumentSchema.shape.context as unknown as { shape: Record<string, z.ZodTypeAny> }).shape;
const deliveryShape = (EngagementDocumentSchema.shape.delivery as unknown as { shape: Record<string, z.ZodTypeAny> }).shape;
const technicalShape = (EngagementDocumentSchema.shape.technical as unknown as { shape: Record<string, z.ZodTypeAny> }).shape;
const pickOptional = (s: Record<string, z.ZodTypeAny>, keys: string[]) => z.object(Object.fromEntries(keys.map(k => [k, s[k].optional()]))).strict();
/** Strict discriminated command schemas: unknown operations, extra properties and out-of-scope patch keys are rejected before anything is applied (Codex R16). */
export const EngagementEditSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_context'), patch: pickOptional(contextShape, ['customerRef', 'title', 'purpose', 'responsibleStaffRole', 'deliveryProcess', 'currentProcess']) }).strict(),
  z.object({ op: z.literal('set_profile'), profile: z.enum(PROFILES) }).strict(),
  z.object({ op: z.literal('set_delivery_fields'), patch: pickOptional(deliveryShape, ['estimateBasis', 'supportRole', 'handoffRole', 'commercialInputs']), clear: z.array(z.enum(['estimateBasis', 'supportRole', 'handoffRole'])).optional() }).strict(),
  z.object({ op: z.literal('set_technical_fields'), patch: pickOptional(technicalShape, ['architecture', 'operatingNotes', 'implementationNotes', 'notApplicable', 'v1']) }).strict(),
  z.object({ op: z.literal('set_interview_notes'), text: z.string() }).strict(),
  z.object({ op: z.literal('add_record'), type: RecordTypeSchema, record: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ op: z.literal('update_record'), type: RecordTypeSchema, id: Id, patch: z.record(z.string(), z.unknown()), clear: z.array(z.string()).optional() }).strict(),
  z.object({ op: z.literal('retire_record'), type: RecordTypeSchema, id: Id, reason: z.string() }).strict(),
  z.object({ op: z.literal('delete_record'), type: RecordTypeSchema, id: Id }).strict(),
  z.object({ op: z.literal('add_link'), kind: z.enum(LINK_KINDS), from: Ref, to: Ref }).strict(),
  z.object({ op: z.literal('remove_link'), id: Id }).strict(),
  z.object({ op: z.literal('mark_shareable'), type: RecordTypeSchema, id: Id, shareable: z.boolean() }).strict(),
  z.object({ op: z.literal('promote_response'), responseId: Id, kind: z.enum(['requirement', 'decision']), statement: z.string(), rationale: z.string().optional(), responsibleRole: z.string().optional() }).strict(),
  z.object({ op: z.literal('resolve_contradiction'), contradictionId: Id, decision: DecisionDraft, affectedLinks: z.array(z.object({ kind: z.enum(LINK_KINDS), from: Ref }).strict()) }).strict(),
  z.object({ op: z.literal('supersede_decision'), decisionId: Id, decision: DecisionDraft }).strict(),
  z.object({ op: z.literal('set_capability_intention'), capability: z.enum(CAPABILITIES), rationale: z.string() }).strict(),
  z.object({ op: z.literal('remove_capability_intention'), id: Id }).strict(),
  z.object({ op: z.literal('disposition_condition'), acceptanceId: Id, conditionId: Id, statement: z.string() }).strict(),
  z.object({ op: z.literal('revoke_acceptance'), acceptanceId: Id, reason: z.string() }).strict(),
  z.object({ op: z.literal('disposition_import_findings'), attachmentId: Id, statement: z.string() }).strict(),
]);
export type EngagementEdit = z.infer<typeof EngagementEditSchema>;
export type RepairFailure = 'repair_operation_not_allowed' | 'repair_field_too_long' | 'repair_confirmation_required' | 'repair_digest_required' | 'repair_original_field_invalid' | 'repair_lone_surrogate' | 'repair_field_changed' | 'repair_invalid_document' | 'repair_invalid_references' | 'repair_frozen_changed' | 'repair_non_target_changed' | 'repair_original_too_large' | 'repair_measurement_unavailable' | 'repair_not_needed' | 'repair_no_content_change' | 'repair_content_not_smaller' | 'repair_representation_too_large' | 'repair_whole_grew';
export type EditResult = { ok: true; document: EngagementDocument } | { ok: false; code: 'stale_revision' | 'rejected'; message: string; currentRevision: number };
export type PolicyEditResult = EditResult | { ok: false; code: 'document_too_large' | RepairFailure; message: string; currentRevision: number };
export type RepairPolicy = { mode: 'normal' } | { mode: 'repair'; confirmRepair: boolean; expectedOldValueDigest: string };
// Own-key inspection materializes array index strings; refuse before allocating
// more than this many when checking for hidden direct-library properties.
const MAX_REPAIR_ARRAY_INSPECTION = 1_000_000;

const clone = <T>(value: T): T => structuredClone(value);
const reject = (doc: EngagementDocument, message: string): EditResult => ({ ok: false, code: 'rejected', message, currentRevision: doc.revision.number });
const zodMessage = (error: z.ZodError): string => error.issues.map(i => `${i.path.join('.') || '$'}: ${i.message}`).join('; ');
const plainOwnData = (value: object): boolean => {
  if (isProxy(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === null || proto === Object.prototype) && !Object.getOwnPropertySymbols(value).length && Object.getOwnPropertyNames(value).length === Object.keys(value).length && Object.values(Object.getOwnPropertyDescriptors(value)).every(descriptor => 'value' in descriptor);
};

/** Find a canonicalization diagnostic without building the document-sized JSON string. */
function boundedCanonicalDiagnostic(value: unknown): string | undefined {
  let visited = 0;
  const walk = (item: unknown, path: string, depth: number): string | undefined => {
    if (++visited > MAX_DOCUMENT_BYTES || depth > MAX_JSON_DEPTH) return;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number') return Number.isFinite(item) ? undefined : `non-finite number at ${path || '$'}`;
    if (typeof item !== 'object') return `unsupported ${typeof item} at ${path || '$'}`;
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length && visited <= MAX_DOCUMENT_BYTES; i++) {
        if (!(i in item)) return `undefined array item at ${path}[${i}]`;
        const issue = walk(item[i], `${path}[${i}]`, depth + 1); if (issue) return issue;
      }
      return;
    }
    const proto = Object.getPrototypeOf(item); if (proto !== null && Object.getPrototypeOf(proto) !== null) return `non-plain object at ${path || '$'}`;
    for (const key of Object.keys(item).sort()) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) return `forbidden key ${key} at ${path || '$'}`;
      const member = (item as Record<string, unknown>)[key]; if (member === undefined) return `undefined member ${key} at ${path || '$'}`;
      const issue = walk(member, path ? `${path}.${key}` : key, depth + 1); if (issue) return issue;
      if (visited > MAX_DOCUMENT_BYTES) return;
    }
  };
  return walk(value, '', 0);
}

/** All persisted content, including history and attachments, without revision bookkeeping. Save stamps do not change a parent's content identity. */
export function revisionContentDigest(doc: EngagementDocument): string {
  const content: Partial<EngagementDocument> = { ...doc };
  delete content.revision;
  return digestCanonical(content);
}

export function createEngagement(deps: AuthoringDeps, init: { title: string; customerRef: string; profile: EngagementProfile; responsibleStaffRole: string }): EngagementDocument {
  return EngagementDocumentSchema.parse({
    format: 'squire-engagement', engagementSchemaVersion: 1, engagementId: deps.newId('eng'),
    revision: { number: 1, parentDigest: null, updatedAt: deps.now() },
    context: { customerRef: init.customerRef, title: init.title, purpose: '', profile: init.profile, responsibleStaffRole: init.responsibleStaffRole, deliveryProcess: '', currentProcess: '' },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [],
      v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    evidence: [], decisions: [], links: [], capabilities: [], history: { baselines: [], acceptances: [] }, attachments: [],
  });
}

function collectionOf(doc: EngagementDocument, type: RecordType): AnyRecord[] { return listRecords(doc, type); }
/** Service-owned defaults per type; the caller never supplies `status` (Codex R5: capabilities are `proposed`, not caller-labeled). */
const serviceFields = (type: RecordType): Record<string, unknown> => type === 'capability' ? { status: 'proposed' } : type === 'contradiction' ? { status: 'active', state: 'open' } : { status: 'active' };
function addRecord(doc: EngagementDocument, type: RecordType, record: Record<string, unknown>, deps: AuthoringDeps): AnyRecord | string {
  const draft = draftSchema(type).safeParse(record);
  if (!draft.success) return zodMessage(draft.error);
  const candidate: Record<string, unknown> = { id: deps.newId(RECORD_REGISTRY[type].prefix), ...serviceFields(type), ...(draft.data as Record<string, unknown>) };
  if ('shareable' in shape(type) && candidate.shareable === true) candidate.externalAlias = newExternalAlias();
  const parsed = RecordSchemas[type].safeParse(candidate);
  if (!parsed.success) return zodMessage(parsed.error);
  collectionOf(doc, type).push(parsed.data as AnyRecord);
  return parsed.data as AnyRecord;
}
function newDecision(doc: EngagementDocument, draft: DecisionDraftInput, deps: AuthoringDeps): string {
  const decision = addRecord(doc, 'decision', { ...draft, shareable: false, decidedAt: deps.now() }, deps);
  if (typeof decision === 'string') throw new Error(decision);
  return decision.id;
}
function addLink(doc: EngagementDocument, kind: LinkRecord['kind'], from: RecordRef, to: RecordRef, deps: AuthoringDeps): void {
  doc.links.push({ id: deps.newId('link'), kind, from, to });
}

/** Every mutation (edits, baselines, acceptance) ends here: schema, references and document bounds are re-validated on the copy; the input is untouched on rejection (Codex R7 atomicity). */
export function commitMutation(input: EngagementDocument, doc: EngagementDocument, deps: AuthoringDeps): EditResult {
  return commitMutationInternal(input, doc, deps, false) as EditResult;
}
function commitMutationInternal(input: EngagementDocument, doc: EngagementDocument, deps: AuthoringDeps, p2cNormal: boolean): PolicyEditResult {
  doc.revision = { ...doc.revision, number: input.revision.number + 1, updatedAt: deps.now() };
  const parsed = EngagementDocumentSchema.safeParse(doc);
  if (!parsed.success) return reject(input, zodMessage(parsed.error));
  try {
    if (p2cNormal) {
      const content = measureCanonicalContent(input);
      if (content.status !== 'ok' || !content.digest) return { ok: false, code: 'repair_measurement_unavailable', message: 'repair_measurement_unavailable', currentRevision: input.revision.number };
      parsed.data.revision.parentDigest = content.digest;
    } else parsed.data.revision.parentDigest = revisionContentDigest(input);
    if (p2cNormal) {
      const bounds = checkJsonBoundsBounded(parsed.data);
      const preliminary = [...validateReferences(parsed.data), ...bounds];
      if (!bounds.length) {
        const records = countIdentified(parsed.data); if (records > MAX_RECORDS) preliminary.push(`document has ${records} identified records/links; the limit is ${MAX_RECORDS} — save an archive and start an explicitly linked successor engagement`);
        const embedded = parsed.data.history.baselines.length + parsed.data.attachments.length; if (embedded > MAX_EMBEDDED) preliminary.push(`document embeds ${embedded} baselines/import originals; the limit is ${MAX_EMBEDDED} — save an archive and start a linked successor`);
      }
      if (preliminary.length) return reject(input, preliminary.join('; '));
      const measured = measureSavedBytes(parsed.data, '2000-01-01T00:00:00.000Z');
      if (measured.status === 'invalid_or_traversal_limit') {
        // Preserve the legacy diagnostic for malformed JSON before reporting a measurement failure.
        const diagnostic = boundedCanonicalDiagnostic(parsed.data); if (diagnostic) return reject(input, diagnostic);
        return { ok: false, code: 'repair_measurement_unavailable', message: 'repair_measurement_unavailable', currentRevision: input.revision.number };
      }
      if (measured.status === 'byte_limit_exceeded' || measured.bytes > MAX_DOCUMENT_BYTES) return { ok: false, code: 'document_too_large', message: 'document_too_large', currentRevision: input.revision.number };
    }
    const issues = [...validateReferences(parsed.data), ...checkDocumentBounds(parsed.data)];
    if (issues.length) return reject(input, issues.join('; '));
    canonicalize(parsed.data);
  } catch (error) { return reject(input, error instanceof Error ? error.message : 'document contains a non-JSON value'); }
  return { ok: true, document: freezeHistory(parsed.data) }; // Codex R9: every returned document keeps its baselines and originals deeply frozen, even after structuredClone
}
/** Internal opt-in repair; callers must independently establish trusted admission and consent. */
function applyRepair(input: EngagementDocument, command: unknown, deps: AuthoringDeps, policy: object, currentRevision: number): PolicyEditResult {
  const fail = (code: RepairFailure): PolicyEditResult => ({ ok: false, code, message: code, currentRevision });
  const invalid = (): EditResult => ({ ok: false, code: 'rejected', message: 'invalid edit', currentRevision });
  const raw = command && typeof command === 'object' && !Array.isArray(command) ? command as Record<string, unknown> : null;
  if (!raw || !plainOwnData(raw) || !Object.hasOwn(raw, 'op') || typeof raw.op !== 'string') return invalid();
  let target: { path: string; set: (d: EngagementDocument, value: string) => void; value: unknown } | undefined;
  if (raw.op === 'set_context' || raw.op === 'set_technical_fields') {
    const patchValue: unknown = Object.getOwnPropertyDescriptor(raw, 'patch')?.value;
    const patch = patchValue && typeof patchValue === 'object' && !Array.isArray(patchValue) ? patchValue as Record<string, unknown> : null;
    if (!Object.hasOwn(raw, 'patch') || !patch || !plainOwnData(patch) || Object.keys(raw).some(k => k !== 'op' && k !== 'patch')) return invalid();
    const keys = Object.keys(patch); const allowed = raw.op === 'set_context' ? ['customerRef', 'title', 'purpose', 'responsibleStaffRole', 'deliveryProcess', 'currentProcess'] : ['operatingNotes'];
    if (keys.length !== 1 || !allowed.includes(keys[0])) return fail('repair_operation_not_allowed');
    const key = keys[0]; const section = raw.op === 'set_context' ? 'context' : 'technical';
    target = { path: `${section}.${key}`, value: patch[key], set: (d, value) => { (d[section] as unknown as Record<string, unknown>)[key] = value; } };
  } else if (raw.op === 'set_interview_notes') {
    if (!Object.hasOwn(raw, 'text') || Object.keys(raw).some(k => k !== 'op' && k !== 'text')) return invalid();
    target = { path: 'discovery.interviewNotes', value: raw.text, set: (d, value) => { d.discovery.interviewNotes = value; } };
  } else {
    return EngagementEditSchema.safeParse(command).success ? fail('repair_operation_not_allowed') : invalid();
  }
  if (typeof target.value !== 'string') return invalid();
  if (target.value.length > MAX_STRING_CHARS) return fail('repair_field_too_long');
  if (!EngagementEditSchema.safeParse(command).success) return invalid();
  const confirmation = Object.getOwnPropertyDescriptor(policy, 'confirmRepair')?.value;
  const expectedDigest: unknown = Object.getOwnPropertyDescriptor(policy, 'expectedOldValueDigest')?.value;
  if (confirmation !== true) return fail('repair_confirmation_required');
  if (typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)) return fail('repair_digest_required');
  if (isProxy(input)) return fail('repair_invalid_document');
  const [sectionName, fieldName] = target.path.split('.');
  const section = Object.getOwnPropertyDescriptor(input, sectionName);
  if (!section || !('value' in section)) return section ? fail('repair_invalid_document') : fail('repair_original_field_invalid');
  if (!section.value || typeof section.value !== 'object') return fail('repair_original_field_invalid');
  if (isProxy(section.value)) return fail('repair_invalid_document');
  const field = Object.getOwnPropertyDescriptor(section.value, fieldName);
  if (!field || !('value' in field)) return field ? fail('repair_invalid_document') : fail('repair_original_field_invalid');
  const old: unknown = field.value; if (typeof old !== 'string') return fail('repair_original_field_invalid');
  const unpaired = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s);
  if (unpaired(old) || unpaired(target.value)) return fail('repair_lone_surrogate');
  if (digestCanonical({ path: target.path, value: old }) !== expectedDigest) return fail('repair_field_changed');
  try {
    const structure = (value: unknown): 'ok' | 'invalid' | 'limit' => {
      let visited = 0; const invalid = Symbol('invalid'); const limit = Symbol('limit'); const seen = new Set<object>();
      const visit = (item: unknown, depth: number): void => {
        if (++visited > MAX_DOCUMENT_BYTES) throw limit;
        if (depth > MAX_JSON_DEPTH) throw invalid;
        if (item === null || typeof item === 'boolean') return;
        if (typeof item === 'string') { if (item.length > MAX_STRING_CHARS) throw invalid; return; }
        if (typeof item === 'number') { if (!Number.isFinite(item)) throw invalid; return; }
        if (!item || typeof item !== 'object') throw invalid;
        if (isProxy(item)) throw invalid;
        if (seen.has(item)) throw invalid;
        seen.add(item);
        if (Object.getOwnPropertySymbols(item).length) throw invalid;
        if (Array.isArray(item)) {
          if (item.length > MAX_REPAIR_ARRAY_INSPECTION || item.length > MAX_DOCUMENT_BYTES - visited) throw limit;
          if (Object.getOwnPropertyNames(item).length !== item.length + 1) throw invalid;
          for (let i = 0; i < item.length; i++) { const descriptor = Object.getOwnPropertyDescriptor(item, String(i)); if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw invalid; visit(descriptor.value, depth + 1); }
          return;
        }
        const proto = Object.getPrototypeOf(item); if (proto !== null && Object.getPrototypeOf(proto) !== null) throw invalid;
        const keys = Object.keys(item); if (Object.getOwnPropertyNames(item).length !== keys.length) throw invalid;
        for (const key of keys) { const descriptor = Object.getOwnPropertyDescriptor(item, key); if (!descriptor || !('value' in descriptor) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw invalid; visit(descriptor.value, depth + 1); }
      };
      try { visit(value, 0); return 'ok'; } catch (error) { return error === limit ? 'limit' : 'invalid'; }
    };
    const equal = (left: unknown, right: unknown): boolean | null => {
      let visited = 0;
      const walk = (a: unknown, b: unknown, depth: number): boolean => {
        if (++visited > MAX_DOCUMENT_BYTES || depth > MAX_JSON_DEPTH) throw new Error('comparison limit');
        if (a === b) return true;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
        if (Array.isArray(a) || Array.isArray(b)) {
          if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
          for (let i = 0; i < a.length; i++) if (!(i in a) || !(i in b) || !walk(a[i], b[i], depth + 1)) return false;
          return true;
        }
        const ak = Object.keys(a).sort(); const bk = Object.keys(b).sort();
        if (ak.length !== bk.length) return false;
        for (let i = 0; i < ak.length; i++) if (ak[i] !== bk[i] || !walk((a as Record<string, unknown>)[ak[i]], (b as Record<string, unknown>)[bk[i]], depth + 1)) return false;
        return true;
      };
      try { return walk(left, right, 0); } catch { return null; }
    };
    const structurallyValid = (d: EngagementDocument): boolean => !checkJsonBoundsBounded(d).length && countIdentified(d) <= MAX_RECORDS && d.history.baselines.length + d.attachments.length <= MAX_EMBEDDED && EngagementDocumentSchema.safeParse(d).success;
    const integrityValid = (d: EngagementDocument): boolean => {
      if (!d.history.baselines.every(b => verifyBaseline(b).ok)) return false;
      const checks = verifyDocumentAttachments(d);
      return checks.ok && checks.baselineErrors.every(errors => errors.length === 0) && checks.attachmentErrors.every(errors => errors.length === 0);
    };
    const originalStructure = structure(input);
    if (originalStructure === 'limit') return fail('repair_measurement_unavailable');
    if (originalStructure === 'invalid') return fail('repair_invalid_document');
    const liveInput = input;
    input = clone(input); // All subsequent verification, comparison and measurement use owned data.
    if (!structurallyValid(input) || !integrityValid(input)) return fail('repair_invalid_document');
    if (validateReferences(input).length) return fail('repair_invalid_references');
    const doc = clone(input); target.set(doc, target.value);
    doc.revision = { ...doc.revision, number: input.revision.number + 1, updatedAt: deps.now() };
    const candidateStructure = structure(doc);
    if (candidateStructure === 'limit') return fail('repair_measurement_unavailable');
    if (candidateStructure === 'invalid' || !structurallyValid(doc)) return fail('repair_invalid_document');
    if (validateReferences(doc).length) return fail('repair_invalid_references');
    const historyEqual = equal(input.history, doc.history); const attachmentsEqual = equal(input.attachments, doc.attachments);
    if (historyEqual === null || attachmentsEqual === null) return fail('repair_measurement_unavailable');
    if (!historyEqual || !attachmentsEqual) return fail('repair_frozen_changed');
    if (!integrityValid(doc)) return fail('repair_invalid_document');
    const restored = clone(doc); target.set(restored, old);
    const { revision: _oldRevision, ...oldContent } = input;
    const { revision: _restoredRevision, ...restoredContent } = restored;
    const contentEqual = equal(oldContent, restoredContent);
    if (contentEqual === null) return fail('repair_measurement_unavailable');
    if (!contentEqual) return fail('repair_non_target_changed');
    const before = measureSavedBytes(input, '2000-01-01T00:00:00.000Z');
    if (before.status === 'byte_limit_exceeded') return fail('repair_original_too_large');
    if (before.status !== 'ok') return fail('repair_measurement_unavailable');
    if (before.bytes <= MAX_DOCUMENT_BYTES) return fail('repair_not_needed');
    const originalContent = measureCanonicalContent(input);
    if (originalContent.status !== 'ok' || !originalContent.digest) return fail('repair_measurement_unavailable');
    doc.revision.parentDigest = originalContent.digest;
    const afterContent = measureCanonicalContent(doc);
    if (afterContent.status !== 'ok') return fail('repair_measurement_unavailable');
    if (afterContent.digest === originalContent.digest) return fail('repair_no_content_change');
    if (afterContent.bytes >= originalContent.bytes) return fail('repair_content_not_smaller');
    const after = measureSavedBytes(doc, '2000-01-01T00:00:00.000Z');
    if (after.status === 'byte_limit_exceeded') return fail('repair_representation_too_large');
    if (after.status !== 'ok') return fail('repair_measurement_unavailable');
    if (after.bytes > before.bytes) return fail('repair_whole_grew');
    const liveStructure = structure(liveInput);
    if (liveStructure === 'limit') return fail('repair_measurement_unavailable');
    if (liveStructure !== 'ok') return fail('repair_non_target_changed');
    const liveEqual = equal(liveInput, input);
    if (liveEqual === null) return fail('repair_measurement_unavailable');
    if (!liveEqual) return fail('repair_non_target_changed');
    return { ok: true, document: freezeHistory(doc) };
  } catch { return fail('repair_invalid_document'); }
}
/**
 * Validate and apply an edit on a copy. With no policy, the original strict
 * 5 MiB authoring contract applies. The optional P2C policy provides typed
 * normal-mode size failures or explicitly confirmed, one-field shrinking
 * repair. It does not authenticate a caller, prove source-file admission,
 * or guard a session against concurrent operations; callers must do that.
 * A repair refusal reports currentRevision -1 when an accessor or proxy
 * prevents safely inspecting the actual revision.
 */
export function applyEdit(input: EngagementDocument, expectedRevision: number, command: unknown, deps?: AuthoringDeps): EditResult;
export function applyEdit(input: EngagementDocument, expectedRevision: number, command: unknown, deps: AuthoringDeps | undefined, policy: RepairPolicy): PolicyEditResult;
export function applyEdit(input: EngagementDocument, expectedRevision: number, command: unknown, deps: AuthoringDeps = defaultAuthoringDeps, policy?: RepairPolicy): PolicyEditResult {
  let currentRevision: number;
  if (policy) {
    if (isProxy(input)) return { ok: false, code: 'repair_invalid_document', message: 'invalid document; current revision unavailable', currentRevision: -1 };
    const revision = Object.getOwnPropertyDescriptor(input, 'revision');
    const revisionValue: unknown = revision && 'value' in revision ? revision.value : undefined;
    const number = revisionValue && typeof revisionValue === 'object' && !isProxy(revisionValue) ? Object.getOwnPropertyDescriptor(revisionValue, 'number') : undefined;
    if (!number || !('value' in number) || typeof number.value !== 'number') return { ok: false, code: 'repair_invalid_document', message: 'invalid document; current revision unavailable', currentRevision: -1 };
    currentRevision = number.value;
  } else currentRevision = input.revision.number;
  if (expectedRevision !== currentRevision) return { ok: false, code: 'stale_revision', message: `expected revision ${expectedRevision}, current is ${currentRevision}`, currentRevision };
  if (policy) {
    const invalidPolicy: EditResult = { ok: false, code: 'rejected', message: 'invalid edit policy', currentRevision };
    if (!plainOwnData(policy) || !Object.hasOwn(policy, 'mode')) return invalidPolicy;
    const mode: unknown = Object.getOwnPropertyDescriptor(policy, 'mode')?.value;
    if (Object.keys(policy).some(key => !(mode === 'repair' ? ['mode', 'confirmRepair', 'expectedOldValueDigest'] : ['mode']).includes(key))) return invalidPolicy;
    if (mode === 'repair') {
      try { return applyRepair(input, command, deps, policy, currentRevision); }
      catch { return { ok: false, code: 'repair_invalid_document', message: 'repair_invalid_document', currentRevision }; }
    }
    if (mode !== 'normal') return invalidPolicy;
  }
  const parsedEdit = EngagementEditSchema.safeParse(command);
  if (!parsedEdit.success) return reject(input, `invalid edit: ${zodMessage(parsedEdit.error)}`);
  if (policy?.mode === 'normal') {
    const size = measureSavedBytes(input, '2000-01-01T00:00:00.000Z');
    if (size.status === 'invalid_or_traversal_limit') return { ok: false, code: 'repair_measurement_unavailable', message: 'repair_measurement_unavailable', currentRevision: input.revision.number };
    if (size.status === 'byte_limit_exceeded' || size.bytes > MAX_DOCUMENT_BYTES) return { ok: false, code: 'document_too_large', message: 'document_too_large', currentRevision: input.revision.number };
  }
  const edit = parsedEdit.data; const doc = clone(input);
  switch (edit.op) {
    case 'set_context': Object.assign(doc.context, edit.patch); break;
    case 'set_profile': doc.context.profile = edit.profile; break; // checks change visibly; obligations (unknowns, inclusions, change requests) are untouched
    case 'set_delivery_fields': { Object.assign(doc.delivery, edit.patch); for (const key of edit.clear ?? []) delete (doc.delivery as Record<string, unknown>)[key]; break; }
    case 'set_technical_fields': Object.assign(doc.technical, edit.patch); break; // only the five allowlisted keys reach here; record collections are never patchable
    case 'set_interview_notes': doc.discovery.interviewNotes = edit.text; break;
    case 'add_record': {
      if (edit.type === 'evidence' && typeof edit.record.sourceRef === 'string' && isReservedEvidence({ sourceRef: edit.record.sourceRef })) return reject(input, 'reserved evidence can only be created by its host-owned operation');
      const r = addRecord(doc, edit.type, edit.record, deps); if (typeof r === 'string') return reject(input, r); break;
    }
    case 'update_record': {
      const record = findRecord(doc, { type: edit.type, id: edit.id }) as Record<string, unknown> | undefined;
      if (!record) return reject(input, `${edit.type} ${edit.id} not found`);
      if (edit.type === 'evidence' && (isReservedEvidence(doc.evidence.find(e => e.id === edit.id) ?? {}) || typeof edit.patch.sourceRef === 'string' && isReservedEvidence({ sourceRef: edit.patch.sourceRef }))) return reject(input, 'reserved evidence cannot be edited or cleared');
      const patch = patchSchema(edit.type).safeParse(edit.patch);
      if (!patch.success) return reject(input, `patch rejected: ${zodMessage(patch.error)}`); // immutable, operation-owned and unknown keys all fail here
      const clearable = clearableKeys(edit.type);
      for (const key of edit.clear ?? []) { if (!clearable.includes(key)) return reject(input, `${key} cannot be cleared on a ${edit.type}`); delete record[key]; }
      const validatedPatch = patch.data as Record<string, unknown>;
      Object.assign(record, validatedPatch);
      const legacy = record.legacy as { consumerSelectionEdited?: boolean; editedRefFields?: string[] } | undefined;
      const refFields = ['fromSystemId', 'toSystemId', 'systemId', 'objectId', 'ownerSystemId', 'sourceObjectId', 'targetObjectId'];
      const touchedRefs = [...Object.keys(validatedPatch), ...(edit.clear ?? [])].filter(key => refFields.includes(key));
      if (legacy && touchedRefs.length) legacy.editedRefFields = [...new Set([...(legacy.editedRefFields ?? []), ...touchedRefs])];
      if (edit.type === 'ownership' && Object.prototype.hasOwnProperty.call(patch.data, 'consumerSystemIds') && legacy) {
        legacy.consumerSelectionEdited = true;
      }
      break;
    }
    case 'retire_record': {
      if (!edit.reason.trim()) return reject(input, 'retirement requires a reason');
      const record = findRecord(doc, { type: edit.type, id: edit.id }) as (Record<string, unknown> & { status?: string }) | undefined;
      if (!record || !('status' in record) || record.status === 'retired') return reject(input, `${edit.type} ${edit.id} not found, not retirable or already retired`);
      record.status = 'retired'; record.retiredReason = edit.reason;
      // Codex R13: retirement creates an explicit obligation that blocks readiness until dispositioned; it never satisfies tests or coverage.
      if (edit.type === 'requirement') doc.delivery.changeRequests.push({ id: deps.newId('cr'), status: 'active', statement: `Requirement ${edit.id} retired: ${edit.reason}. Disposition its deliverables, tests and acceptance criteria.`, state: 'open' });
      break;
    }
    case 'delete_record': {
      if (edit.type === 'evidence' && isReservedEvidence(doc.evidence.find(e => e.id === edit.id) ?? {})) return reject(input, 'reserved evidence must be retained; retire it with a reason instead');
      // All attribution links count as history, even if either endpoint retired.
      // Check before live-reference filtering or the ordinary deletion cascade.
      if (doc.links.some(link => link.kind === 'evidenced_by' && link.from.type === edit.type && link.from.id === edit.id && link.to.type === 'evidence' && isReservedEvidence(doc.evidence.find(e => e.id === link.to.id) ?? {}))) return reject(input, 'reserved evidence attribution must be retained; retire the record with a reason instead');
      if (edit.type === 'change_request') {
        const request = doc.delivery.changeRequests.find(r => r.id === edit.id);
        if (request && (request.state !== 'dispositioned' || !request.disposition?.trim())) return reject(input, `change request ${edit.id} requires a disposition before deletion`);
      }
      const live = liveReferencesTo(doc, { type: edit.type, id: edit.id });
      if (live.length) return reject(input, `${edit.type} ${edit.id} has ${live.length} live reference(s); retire it with a reason instead`);
      const list = collectionOf(doc, edit.type); const index = list.findIndex(r => r.id === edit.id);
      if (index < 0) return reject(input, `${edit.type} ${edit.id} not found`);
      list.splice(index, 1); doc.links = doc.links.filter(l => !(l.from.type === edit.type && l.from.id === edit.id) && !(l.to.type === edit.type && l.to.id === edit.id)); break;
    }
    case 'add_link':
      // Only host-owned operations may create reserved attribution; a generic link would flip review status without session checks and could not be removed.
      if (edit.kind === 'evidenced_by' && edit.to.type === 'evidence' && isReservedEvidence(doc.evidence.find(e => e.id === edit.to.id) ?? {})) return reject(input, 'reserved evidence attribution can only be created by its host-owned operation');
      addLink(doc, edit.kind, edit.from, edit.to, deps); break; // semantic endpoint rules are enforced by validateReferences at commit
    case 'remove_link': {
      const link = doc.links.find(l => l.id === edit.id);
      if (link?.kind === 'evidenced_by' && link.to.type === 'evidence' && isReservedEvidence(doc.evidence.find(e => e.id === link.to.id) ?? {})) return reject(input, 'reserved evidence attribution cannot be removed');
      doc.links = doc.links.filter(l => l.id !== edit.id); break;
    }
    case 'mark_shareable': {
      const record = findRecord(doc, { type: edit.type, id: edit.id }) as (Record<string, unknown> & { shareable?: boolean; externalAlias?: string }) | undefined;
      if (!record || !('shareable' in record)) return reject(input, `${edit.type} ${edit.id} is not a shareable record type`);
      record.shareable = edit.shareable; if (!record.externalAlias) record.externalAlias = newExternalAlias(); break;
    }
    case 'promote_response': {
      const response = doc.discovery.responses.find(r => r.id === edit.responseId);
      if (!response) return reject(input, `response ${edit.responseId} not found`);
      const record = edit.kind === 'requirement'
        ? addRecord(doc, 'requirement', { statement: edit.statement, kind: 'business', sourceResponseIds: [response.id], shareable: false }, deps)
        : addRecord(doc, 'decision', { statement: edit.statement, rationale: edit.rationale ?? '', responsibleRole: edit.responsibleRole ?? '', decidedAt: deps.now(), shareable: false }, deps);
      if (typeof record === 'string') return reject(input, record);
      addLink(doc, 'derived_from', { type: edit.kind, id: record.id }, { type: 'response', id: response.id }, deps); break;
    }
    case 'resolve_contradiction': {
      const contradiction = doc.discovery.contradictions.find(c => c.id === edit.contradictionId);
      if (!contradiction) return reject(input, `contradiction ${edit.contradictionId} not found`);
      if (contradiction.state === 'resolved') return reject(input, 'contradiction already resolved; use supersede_decision on its decision instead');
      if (!edit.decision.statement.trim() && !edit.decision.selectedValue?.trim()) return reject(input, 'resolution requires a statement or selected value');
      if (!edit.decision.rationale.trim() || !edit.decision.responsibleRole.trim()) return reject(input, 'resolution requires rationale and responsible role');
      const decisionId = newDecision(doc, edit.decision, deps);
      contradiction.state = 'resolved'; contradiction.decisionId = decisionId;
      for (const link of edit.affectedLinks) addLink(doc, link.kind, link.from, { type: 'decision', id: decisionId }, deps); break;
    }
    case 'supersede_decision': {
      const prior = doc.decisions.find(d => d.id === edit.decisionId);
      if (!prior || prior.status !== 'active' || prior.supersededById) return reject(input, `decision ${edit.decisionId} is not an active, unsuperseded decision`);
      if (!edit.decision.statement.trim() && !edit.decision.selectedValue?.trim()) return reject(input, 'supersession requires a statement or selected value');
      if (!edit.decision.rationale.trim() || !edit.decision.responsibleRole.trim()) return reject(input, 'supersession requires rationale and responsible role');
      const next = newDecision(doc, edit.decision, deps); prior.supersededById = next;
      for (const c of doc.discovery.contradictions) if (c.decisionId === prior.id) c.decisionId = next; // the contradiction stays resolved, now by the superseding decision
      for (const u of doc.scope.unknowns) if (u.resolution?.kind === 'decision' && u.resolution.decisionId === prior.id) u.resolution = { kind: 'decision', decisionId: next };
      break;
    }
    case 'set_capability_intention': { const r = addRecord(doc, 'capability', { capability: edit.capability, rationale: edit.rationale }, deps); if (typeof r === 'string') return reject(input, r); break; }
    case 'remove_capability_intention': doc.capabilities = doc.capabilities.filter(c => c.id !== edit.id); break;
    case 'disposition_condition': {
      const acceptance = doc.history.acceptances.find(a => a.id === edit.acceptanceId); const condition = acceptance?.conditions.find(c => c.id === edit.conditionId);
      if (!acceptance || !condition) return reject(input, 'acceptance condition not found');
      if (!edit.statement.trim()) return reject(input, 'condition disposition requires a statement');
      if (condition.disposition?.statement.trim()) return reject(input, 'acceptance condition is already dispositioned');
      condition.disposition = { statement: edit.statement, decidedAt: deps.now() }; break;
    }
    case 'revoke_acceptance': {
      const acceptance = doc.history.acceptances.find(a => a.id === edit.acceptanceId);
      if (!acceptance) return reject(input, 'acceptance not found'); if (!edit.reason.trim()) return reject(input, 'revocation requires a reason');
      if (acceptance.revokedAt) return reject(input, 'acceptance is already revoked');
      acceptance.revokedAt = deps.now(); acceptance.revokedReason = edit.reason; break;
    }
    case 'disposition_import_findings': {
      const attachment = doc.attachments.find(a => a.id === edit.attachmentId);
      if (!attachment) return reject(input, 'attachment not found'); if (!edit.statement.trim()) return reject(input, 'a disposition statement is required');
      if (doc.technical.importDispositions.some(d => d.attachmentId === edit.attachmentId && d.statement.trim())) return reject(input, 'import findings already dispositioned');
      const blank = doc.technical.importDispositions.find(d => d.attachmentId === edit.attachmentId);
      if (blank) { blank.statement = edit.statement; blank.decidedAt = deps.now(); }
      else doc.technical.importDispositions.push({ attachmentId: edit.attachmentId, statement: edit.statement, decidedAt: deps.now() });
      break;
    }
  }
  return commitMutationInternal(input, doc, deps, policy?.mode === 'normal');
}
