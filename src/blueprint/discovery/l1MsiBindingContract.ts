import { z } from 'zod';
import { bounded, IdSchema, ShaSchema } from './l1ComparisonProtocol';
import { Count, LabelSchema, SourceRefSchema } from './l1ProspectiveProtocol';
import { DISCOVERY_LIMITS } from './limits';

export const AUTHORITY_FORMAT = 'blueprint-l1-msi-binding-authority-synthetic40';
export const DRAFT_FORMAT = 'blueprint-l1-msi-author-draft-synthetic40';
export const FINAL_FORMAT = 'blueprint-l1-msi-binding-final-synthetic40';
const COHORT_SIZE = 40;
const MAX_INSTRUCTIONS = 16;
export const MAX_LITERAL_ROWS = 512;

export type JudgmentLabel = 'supports_text' | 'contradicts_text' | 'does_not_address' | 'insufficient_context';

export interface SourceLocator { kind: 'passage'; packetId: string; sourceId: string; passageId: string }
export interface CaseLocator { familyId: string; pairId: string }
export interface AuthorCase {
  caseLocator: CaseLocator;
  text: string;
  judgment: JudgmentLabel;
  rationale: string;
  sourceLocators: SourceLocator[];
}
export interface AuthorPayload { cases: AuthorCase[] }
export interface AuthorDraft extends AuthorPayload {
  format: 'blueprint-l1-msi-author-draft-synthetic40';
  schemaVersion: 1;
}

export interface AuthoritySlot {
  slotIndex: number;
  familyId: string;
  packetId: string;
  pairId: string;
  layoutId: string;
  orderIndex: number;
  humanLabel: '';
  humanRationale: '';
}
export interface BindingAuthority {
  format: 'blueprint-l1-msi-binding-authority-synthetic40';
  schemaVersion: 1;
  scopeSha256: string;
  sourceBindingSha256: string;
  rubricSha256: string;
  materialReferenceSha256: string;
  instructions: string[];
  slots: AuthoritySlot[];
}

export interface BoundSourceRef {
  sourceId: string;
  originalSha256: string;
  extractionSha256: string;
  passageId: string;
  anchor: Record<string, unknown>;
  contextPassageIds: string[];
}
export interface FinalCase {
  slotIndex: number;
  familyId: string;
  packetId: string;
  pairId: string;
  layoutId: string;
  orderIndex: number;
  briefSha256: string;
  humanLabel: '';
  humanRationale: '';
  text: string;
  judgment: JudgmentLabel;
  rationale: string;
  sourceLocators: SourceLocator[];
  sourceRefs: BoundSourceRef[];
}
export interface FinalBinding {
  format: 'blueprint-l1-msi-binding-final-synthetic40';
  schemaVersion: 1;
  qualityEvidence: 'contract_only';
  startAuthority: 'no_start';
  pins: {
    authorityRawSha256: string;
    scopeRawSha256: string;
    draftRawSha256: string;
    authorityCanonicalSha256: string;
    draftCanonicalSha256: string;
  };
  scopeSha256: string;
  sourceBindingSha256: string;
  rubricSha256: string;
  materialReferenceSha256: string;
  instructions: string[];
  cases: FinalCase[];
}

/** Raw SHA-256 pins supplied by the coordinator, never by a model. */
export interface PinSet { authorityRawSha256: string; scopeRawSha256: string; draftRawSha256: string }
export interface AssembleInput {
  authorityBytes: Uint8Array;
  scopeBytes: Uint8Array;
  draftBytes: Uint8Array;
  pins: PinSet;
}
export interface ValidateInput extends AssembleInput { finalBytes: Uint8Array }
export interface ValidationReceipt { finalRawSha256: string; finalCanonicalSha256: string }

/** Fixed projection of the retained public literal operation. */
export interface LiteralBindingRow { id: string; family: string; claim: string; evidence_sha256: string }
/** manifestBytes are [m1, m3] in that order; manifestRawSha256 are the matching trusted pins. */
export interface LiteralAssembleInput { manifestBytes: readonly Uint8Array[]; manifestRawSha256: readonly string[] }
export interface LiteralValidateInput extends LiteralAssembleInput { outputBytes: Uint8Array; outputRawSha256: string }
export interface LiteralValidation { rowCount: number; outputRawSha256: string; outputCanonicalSha256: string }

// ---------------------------------------------------------------- strict schemas (shared contract)

const Text = z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars);
const LocatorSchema = z.strictObject({
  kind: z.literal('passage'), packetId: IdSchema, sourceId: SourceRefSchema.shape.sourceId, passageId: IdSchema,
});
const AuthorCaseSchema = z.strictObject({
  caseLocator: z.strictObject({ familyId: IdSchema, pairId: IdSchema }),
  text: Text,
  judgment: LabelSchema,
  rationale: Text,
  sourceLocators: bounded(LocatorSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal, 1),
});
const AuthorCases = bounded(AuthorCaseSchema, COHORT_SIZE, COHORT_SIZE);
export const AuthorPayloadSchema = z.strictObject({ cases: AuthorCases });
export const AuthorDraftSchema = z.strictObject({ format: z.literal(DRAFT_FORMAT), schemaVersion: z.literal(1), cases: AuthorCases });

const Instructions = bounded(z.string().min(1).max(DISCOVERY_LIMITS.text.maxPassageChars), MAX_INSTRUCTIONS, 1);
const SlotSchema = z.strictObject({
  slotIndex: Count, familyId: IdSchema, packetId: IdSchema, pairId: IdSchema, layoutId: IdSchema, orderIndex: Count,
  humanLabel: z.literal(''), humanRationale: z.literal(''),
});
export const AuthoritySchema = z.strictObject({
  format: z.literal(AUTHORITY_FORMAT), schemaVersion: z.literal(1),
  scopeSha256: ShaSchema, sourceBindingSha256: ShaSchema, rubricSha256: ShaSchema, materialReferenceSha256: ShaSchema,
  instructions: Instructions, slots: bounded(SlotSchema, COHORT_SIZE, COHORT_SIZE),
});

const FinalCaseSchema = z.strictObject({
  slotIndex: Count, familyId: IdSchema, packetId: IdSchema, pairId: IdSchema, layoutId: IdSchema, orderIndex: Count, briefSha256: ShaSchema,
  humanLabel: z.literal(''), humanRationale: z.literal(''),
  text: Text, judgment: LabelSchema, rationale: Text,
  sourceLocators: bounded(LocatorSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal, 1),
  sourceRefs: bounded(SourceRefSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal, 1),
});
export const FinalSchema = z.strictObject({
  format: z.literal(FINAL_FORMAT), schemaVersion: z.literal(1),
  qualityEvidence: z.literal('contract_only'), startAuthority: z.literal('no_start'),
  pins: z.strictObject({
    authorityRawSha256: ShaSchema, scopeRawSha256: ShaSchema, draftRawSha256: ShaSchema, authorityCanonicalSha256: ShaSchema, draftCanonicalSha256: ShaSchema,
  }),
  scopeSha256: ShaSchema, sourceBindingSha256: ShaSchema, rubricSha256: ShaSchema, materialReferenceSha256: ShaSchema,
  instructions: Instructions, cases: bounded(FinalCaseSchema, COHORT_SIZE, COHORT_SIZE),
});

// Retained public manifests: the four projected fields are required and typed (nonempty id/family, string claim, strict ShaSchema evidence_sha256).
// Nonprojected retained fields are deliberately ignored (z.object strips them); their semantics are not interpreted here.
const NonEmpty = z.string().min(1);
const ManifestCaseSchema = z.object({ id: NonEmpty, family: NonEmpty, claim: z.string(), evidence_sha256: ShaSchema });
export const LiteralManifestSchema = z.object({ cases: bounded(ManifestCaseSchema, MAX_LITERAL_ROWS, 1) });
export const LiteralRowsSchema = bounded(
  z.strictObject({ id: NonEmpty, family: NonEmpty, claim: z.string(), evidence_sha256: ShaSchema }), MAX_LITERAL_ROWS, 1);
