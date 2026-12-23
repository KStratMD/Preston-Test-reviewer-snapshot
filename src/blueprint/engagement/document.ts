import { z } from 'zod';
import { FieldMappingSchema } from '../../domain/mapping/MappingContract';
import { BlueprintSpecSchema } from '../schema/blueprintSpec';
import { MAX_STRING_CHARS } from './bounds';

export const ENGAGEMENT_FORMAT = 'squire-engagement' as const;
export const ENGAGEMENT_SCHEMA_VERSION = 1 as const;
export const EVIDENCE_LABELS = ['reported', 'assumed', 'inferred', 'synthetic_test', 'recorded_external_observation'] as const;
export const PROFILES = ['business_only', 'integration_design'] as const;
export const STAGES = ['business_review', 'technical_handoff'] as const;
export const LINK_KINDS = ['satisfied_by', 'delivers', 'decided_by', 'tested_by', 'evidenced_by', 'derived_from', 'blocks', 'accepts'] as const;
export const CAPABILITIES = ['customer_collaboration', 'ai_design_assistance', 'suitecentral_connected_pilot', 'schema_tools'] as const;

const Text = z.string().max(MAX_STRING_CHARS);
const Id = z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/, 'engagement ID must be <prefix>_<hex>');
const Alias = z.string().regex(/^x-[a-f0-9]{12}$/, 'external alias must be x-<12 hex>');
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const Status = { id: Id, status: z.enum(['active', 'retired']), retiredReason: Text.optional() };
const Share = { shareable: z.boolean(), externalAlias: Alias.optional() };
// Projection metadata for raw v1 imports: source aliases, positions, reference strings and original consumer bindings.
const Legacy = { legacy: z.object({ alias: Text, index: z.number().int().min(0), refs: z.record(z.string(), z.union([Text, z.array(Text)])), originalConsumerIds: z.array(Id.nullable()).optional(), consumerSelectionEdited: z.boolean().optional(), editedRefFields: z.array(z.enum(['fromSystemId', 'toSystemId', 'systemId', 'objectId', 'ownerSystemId', 'sourceObjectId', 'targetObjectId'])).optional() }).strict().optional() };
const Ref = z.object({ type: z.string(), id: Id }).strict(); // type validated against RECORD_TYPES in references.ts

const Question = z.object({ ...Status, questionId: Text, text: Text, applicability: z.enum(['applicable', 'not_applicable', 'undecided']), notApplicableReason: Text.optional() }).strict();
const Response = z.object({ ...Status, questionId: Id, respondentRole: Text, respondentRef: Text, recordedByRole: Text, recordedAt: Text, sourceRef: Text.optional(), text: Text, evidenceLabel: z.enum(EVIDENCE_LABELS) }).strict();
const Contradiction = z.object({ ...Status, questionId: Id, responseIds: z.array(Id).min(2), state: z.enum(['open', 'resolved']), decisionId: Id.optional() }).strict();
const FollowUp = z.object({ ...Status, text: Text, ownerRole: Text, condition: Text, state: z.enum(['open', 'done']) }).strict();

const Requirement = z.object({ ...Status, ...Share, statement: Text, kind: z.enum(['business', 'integration']), sourceResponseIds: z.array(Id), coverageJustification: Text.optional() }).strict();
const Outcome = z.object({ ...Status, ...Share, statement: Text }).strict();
const Inclusion = z.object({ ...Status, ...Share, statement: Text, disposition: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linked') }).strict(),
  z.object({ kind: z.literal('unresolved'), ownerRole: Text, condition: Text }).strict(),
]) }).strict();
const Exclusion = z.object({ ...Status, ...Share, statement: Text }).strict();
const Option = z.object({ ...Status, statement: Text, decisionId: Id.optional() }).strict();
const Assumption = z.object({ ...Status, statement: Text, ownerRole: Text, condition: Text, reviewable: z.boolean() }).strict();
const Statement = z.object({ ...Status, statement: Text }).strict();
const Risk = z.object({ ...Status, ...Legacy, statement: Text, severity: z.enum(['low', 'medium', 'high']), mitigation: Text.optional(), disposition: Text.optional() }).strict();
const Unknown = z.object({ ...Status, statement: Text, critical: z.boolean(), ownerRole: Text, resolutionCondition: Text, blocks: z.array(z.enum(STAGES)), resolution: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decision'), decisionId: Id }).strict(),
  z.object({ kind: z.literal('assumption'), assumptionId: Id }).strict(),
]).optional() }).strict();

const Deliverable = z.object({ ...Status, ...Share, title: Text, responsibleRole: Text, description: Text.optional() }).strict();
const Milestone = z.object({ ...Status, ...Share, title: Text, target: Text.optional() }).strict();
const AcceptanceCriterion = z.object({ ...Status, ...Share, statement: Text, deliverableId: Id.optional(), tolerance: z.object({ required: z.boolean(), value: Text.optional() }).strict() }).strict();
const ChangeRequest = z.object({ ...Status, statement: Text, state: z.enum(['open', 'dispositioned']), disposition: Text.optional() }).strict();

const SystemRole = BlueprintSpecSchema.shape.systems.element.shape.role;
const TransportOwner = BlueprintSpecSchema.shape.integrationPaths.element.shape.owner;
const SquireRole = BlueprintSpecSchema.shape.integrationPaths.element.shape.squireRole;
const ConflictPolicy = BlueprintSpecSchema.shape.ownership.element.shape.conflictPolicy;
const GoldenCase = BlueprintSpecSchema.shape.mappings.element.shape.goldenCases.element;
const System = z.object({ ...Status, ...Legacy, role: SystemRole.optional(), vendor: Text.optional(), edition: Text.optional(), apiVersion: Text.optional(), authModel: Text.optional(), evidenceRung: z.number().int().min(1).max(6).optional() }).strict();
const Transport = z.object({ ...Status, ...Legacy, fromSystemId: Id.optional(), toSystemId: Id.optional(), owner: TransportOwner.optional(), product: Text.optional(), squireRole: SquireRole.optional() }).strict();
const ObjectRecord = z.object({ ...Status, ...Legacy, systemId: Id.optional(), apiObject: Text.optional(), keyFields: z.array(Text) }).strict();
const Ownership = z.object({ ...Status, ...Legacy, objectId: Id.optional(), ownerSystemId: Id.optional(), consumerSystemIds: z.array(Id), conflictPolicy: ConflictPolicy.optional(), fieldOverrides: z.array(z.object({ field: Text, owner: Text }).strict()) }).strict();
const Mapping = z.object({ ...Status, ...Legacy, sourceObjectId: Id.optional(), targetObjectId: Id.optional(), fieldMappings: z.array(FieldMappingSchema), goldenCases: z.array(GoldenCase), selectedForDelivery: z.boolean(), testsApplicability: z.enum(['applicable', 'not_applicable']), testsNotApplicableReason: Text.optional() }).strict();
const Rule = z.object({ ...Status, description: Text }).strict();
const NotApplicable = z.object({ section: z.enum(['integration_design', 'mapping_tests']), reason: Text }).strict();
// Codex R6: semantic findings of an imported original block technical handoff until staff record a disposition (the original itself stays immutable).
const ImportDisposition = z.object({ attachmentId: Id, statement: Text, decidedAt: Text }).strict();
// Explicit v1-only technical contract draft: every field optional, populated on import or entered consciously (spec §7).
const V1Draft = z.object({
  metadata: z.object({ id: Text.optional(), name: Text.optional(), version: Text.optional(), customerRef: Text.optional(), author: Text.optional(), createdAt: Text.optional(), evidenceLevel: z.enum(['discovery', 'validated', 'approved']).optional() }).strict(),
  goals: z.array(BlueprintSpecSchema.shape.goals.element), exceptions: z.array(BlueprintSpecSchema.shape.exceptions.element),
  approvals: BlueprintSpecSchema.shape.approvals.optional(), dlp: BlueprintSpecSchema.shape.dlp.optional(),
  testPlan: z.object({ fixtureSets: z.array(Text), goldenRecords: z.array(Text), acceptance: z.array(Text), tolerances: z.object({ amountMinorUnits: z.number().int().min(0).optional() }).strict() }).strict(),
  adapterRequirements: z.array(BlueprintSpecSchema.shape.adapterRequirements.element), backlog: z.array(BlueprintSpecSchema.shape.backlog.element),
  blockers: z.array(BlueprintSpecSchema.shape.blockers.element), openQuestions: z.array(Text), exclusions: z.array(Text),
  proposalInputs: BlueprintSpecSchema.shape.proposalInputs.optional(), outcomes: z.array(BlueprintSpecSchema.shape.outcomes.element),
  transformations: z.array(z.unknown()), // inert legacy technical declarations; never executed
}).strict();

const Evidence = z.object({ ...Status, label: z.enum(EVIDENCE_LABELS), statement: Text, sourceRef: Text.optional(), observedAt: Text.optional(), environment: Text.optional(), limitations: Text.optional() }).strict();
const Decision = z.object({ ...Status, ...Share, statement: Text, rationale: Text, responsibleRole: Text, decidedAt: Text, selectedValue: Text.optional(), supersededById: Id.optional(), revokedReason: Text.optional() }).strict();
const Link = z.object({ id: Id, kind: z.enum(LINK_KINDS), from: Ref, to: Ref }).strict();
const Capability = z.object({ id: Id, capability: z.enum(CAPABILITIES), rationale: Text, status: z.literal('proposed') }).strict();
const Condition = z.object({ id: Id, statement: Text, disposition: z.object({ statement: Text, decidedAt: Text }).strict().optional() }).strict();
export const BaselineRecordSchema = z.object({ id: Id, externalRef: Alias, createdAt: Text, profile: z.enum(PROFILES), packageGenerationVersion: z.number().int().min(1), canonicalizationVersion: z.number().int().min(1), digest: Sha256, coveredContent: z.unknown() }).strict();
export const AttachmentDigestsSchema = z.array(z.object({ id: Id, kind: z.literal('raw_v1_import'), sha256: Sha256 }).strict());
const Acceptance = z.object({ id: Id, baselineId: Id, audience: z.enum(['internal_full', 'external_review']), audienceDigest: Sha256, actorRole: Text, actorRef: Text, sourceRef: Text, recordedAt: Text, disposition: z.enum(['accepted', 'accepted_with_conditions', 'rejected']), conditions: z.array(Condition), reconfirmedAt: Text.optional(), supersededById: Id.optional(), revokedAt: Text.optional(), revokedReason: Text.optional(), imported: z.boolean() }).strict().superRefine((review, ctx) => {
  if (review.disposition === 'accepted' && review.conditions.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['conditions'], message: 'unconditional acceptance cannot carry conditions' });
  if (review.disposition === 'accepted_with_conditions' && !review.conditions.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['conditions'], message: 'conditional acceptance requires at least one condition' });
});
const Attachment = z.object({ id: Id, kind: z.literal('raw_v1_import'), importedAt: Text, sha256: Sha256, document: z.unknown(), findings: z.array(Text) }).strict();

export const EngagementDocumentSchema = z.object({
  format: z.literal(ENGAGEMENT_FORMAT), engagementSchemaVersion: z.literal(ENGAGEMENT_SCHEMA_VERSION), engagementId: Id,
  revision: z.object({ number: z.number().int().min(1), parentDigest: Sha256.nullable(), updatedAt: Text, savedAt: Text.optional() }).strict(),
  context: z.object({ customerRef: Text, title: Text, purpose: Text, profile: z.enum(PROFILES), responsibleStaffRole: Text, deliveryProcess: Text, currentProcess: Text }).strict(),
  discovery: z.object({ questions: z.array(Question), responses: z.array(Response), contradictions: z.array(Contradiction), followUps: z.array(FollowUp), interviewNotes: Text }).strict(),
  scope: z.object({ requirements: z.array(Requirement), outcomes: z.array(Outcome), inclusions: z.array(Inclusion), exclusions: z.array(Exclusion), options: z.array(Option), assumptions: z.array(Assumption), constraints: z.array(Statement), dependencies: z.array(Statement), risks: z.array(Risk), unknowns: z.array(Unknown) }).strict(),
  delivery: z.object({ deliverables: z.array(Deliverable), milestones: z.array(Milestone), acceptanceCriteria: z.array(AcceptanceCriterion), changeRequests: z.array(ChangeRequest), estimateBasis: Text.optional(), supportRole: Text.optional(), handoffRole: Text.optional(),
    commercialInputs: z.object({ disposition: z.enum(['unknown', 'provided', 'deferred']), price: Text.optional(), basis: Text.optional(), internalNotes: Text.optional() }).strict() }).strict(),
  technical: z.object({ systems: z.array(System), transports: z.array(Transport), objects: z.array(ObjectRecord), ownership: z.array(Ownership), mappings: z.array(Mapping), rules: z.array(Rule), securityRequirements: z.array(Statement), architecture: z.object({ summary: Text, diagramText: Text }).strict(), operatingNotes: Text, implementationNotes: Text, notApplicable: z.array(NotApplicable), importDispositions: z.array(ImportDisposition), v1: V1Draft }).strict(),
  evidence: z.array(Evidence), decisions: z.array(Decision), links: z.array(Link), capabilities: z.array(Capability),
  history: z.object({ baselines: z.array(BaselineRecordSchema), acceptances: z.array(Acceptance) }).strict(),
  attachments: z.array(Attachment),
}).strict();

export type EngagementDocument = z.infer<typeof EngagementDocumentSchema>;
export type EngagementProfile = typeof PROFILES[number];
export type EvidenceLabel = typeof EVIDENCE_LABELS[number];
export type BaselineRecord = z.infer<typeof BaselineRecordSchema>;
export type AcceptanceRecord = z.infer<typeof Acceptance>;
export type LinkRecord = z.infer<typeof Link>;
export type MappingRecord = z.infer<typeof Mapping>;
export type V1DraftRecord = z.infer<typeof V1Draft>;
export const RecordSchemas = { question: Question, response: Response, contradiction: Contradiction, follow_up: FollowUp, requirement: Requirement, outcome: Outcome, inclusion: Inclusion, exclusion: Exclusion, option: Option, assumption: Assumption, constraint: Statement, dependency: Statement, risk: Risk, unknown: Unknown, deliverable: Deliverable, milestone: Milestone, acceptance_criterion: AcceptanceCriterion, change_request: ChangeRequest, system: System, transport: Transport, object: ObjectRecord, ownership: Ownership, mapping: Mapping, rule: Rule, security_requirement: Statement, evidence: Evidence, decision: Decision, capability: Capability } as const;
