import { z } from 'zod';
import { canonicalJson } from './canonical';
import {
  SourceRefSchema,
  boundedArray,
  isValidatedDiscoveryPacket,
  resolveSourceRef,
  toIssues,
  whenClean,
  type ContractIssue,
  type EvidenceResult,
  type ValidatedDiscoveryPacket,
} from './contracts';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';

/**
 * Strict first-slice proposal drafts (specification section 7). A model may
 * supply only an ID, a kind, bounded text, up to four source references and
 * the per-kind relationship fields below. Evidence labels, real-person roles,
 * domain IDs, sharing, readiness, acceptance, criticality, owners and
 * commands are not fields, so a strict object rejects them. Every source
 * reference must resolve against the validated packet; a proposal cannot
 * carry its own quote.
 */
const P = DISCOVERY_LIMITS.proposals;

export const PROPOSAL_KINDS = [
  'question', 'response', 'business_requirement', 'open_contradiction', 'unknown_draft', 'follow_up_draft',
] as const;
export type ProposalKind = typeof PROPOSAL_KINDS[number];

const ProposalIdSchema = z.string().regex(/^p(0[1-9]|1[0-9]|2[0-4])$/);
const common = {
  proposalId: ProposalIdSchema,
  text: z.string().min(1).max(P.maxTextChars),
  sourceRefs: boundedArray(SourceRefSchema, P.maxSourceRefsPerProposal),
};

const QuestionSchema = z.strictObject({ ...common, kind: z.literal('question') });
const ResponseSchema = z.strictObject({
  ...common,
  kind: z.literal('response'),
  sourceRefs: boundedArray(SourceRefSchema, P.maxSourceRefsPerProposal, 1),
  /** Null leaves the question for the operator to select. */
  questionProposalId: ProposalIdSchema.nullable(),
});
const BusinessRequirementSchema = z.strictObject({ ...common, kind: z.literal('business_requirement'), responseProposalId: ProposalIdSchema });
const OpenContradictionSchema = z.strictObject({
  ...common,
  kind: z.literal('open_contradiction'),
  questionProposalId: ProposalIdSchema,
  responseProposalIds: boundedArray(ProposalIdSchema, 2, 2),
});
/** Advisory only. */
const UnknownDraftSchema = z.strictObject({ ...common, kind: z.literal('unknown_draft') });
const FollowUpDraftSchema = z.strictObject({ ...common, kind: z.literal('follow_up_draft') });

export const ProposalSchema = z.discriminatedUnion('kind', [
  QuestionSchema, ResponseSchema, BusinessRequirementSchema, OpenContradictionSchema, UnknownDraftSchema, FollowUpDraftSchema,
]);
export type Proposal = z.infer<typeof ProposalSchema>;

/** Every relationship names a proposal of one required kind in the same batch. */
function relationships(proposal: Proposal): { path: string; target: string; kind: ProposalKind }[] {
  switch (proposal.kind) {
    case 'response':
      return proposal.questionProposalId === null ? [] : [{ path: 'questionProposalId', target: proposal.questionProposalId, kind: 'question' }];
    case 'business_requirement':
      return [{ path: 'responseProposalId', target: proposal.responseProposalId, kind: 'response' }];
    case 'open_contradiction':
      return [
        { path: 'questionProposalId', target: proposal.questionProposalId, kind: 'question' },
        ...proposal.responseProposalIds.map((target, index) => ({ path: `responseProposalIds.${index}`, target, kind: 'response' as const })),
      ];
    default:
      return [];
  }
}

/**
 * Relationships point only from responses, requirements and contradictions
 * to questions and responses, and questions point nowhere, so a kind-correct
 * relationship graph has no cycle; self-references fail the kind check.
 */
export const ProposalBatchSchema = boundedArray(ProposalSchema, P.maxProposals).superRefine((proposals, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', message, path });
  const kinds = new Map<string, ProposalKind>();
  proposals.forEach((proposal, index) => {
    if (kinds.has(proposal.proposalId)) issue([index, 'proposalId'], 'duplicate_proposal_id');
    else kinds.set(proposal.proposalId, proposal.kind);
  });
  proposals.forEach((proposal, index) => {
    const refs = proposal.sourceRefs.map(ref => canonicalJson(ref));
    if (new Set(refs).size !== refs.length) issue([index, 'sourceRefs'], 'duplicate_source_ref');
    if (proposal.kind === 'open_contradiction' && proposal.responseProposalIds[0] === proposal.responseProposalIds[1]) {
      issue([index, 'responseProposalIds'], 'duplicate_relationship');
    }
    for (const relation of relationships(proposal)) {
      const kind = kinds.get(relation.target);
      if (kind === undefined) issue([index, relation.path], 'dangling_relationship');
      else if (kind !== relation.kind) issue([index, relation.path], 'relationship_wrong_kind');
    }
  });
}, whenClean);

export type ProposalValidation =
  | { ok: true; proposals: DeepReadonly<Proposal[]>; evidence: ReadonlyMap<string, Extract<EvidenceResult, { status: 'located' }>[]> }
  | { ok: false; issues: ContractIssue[]; issuesOmitted?: number };

/**
 * Validate an untrusted proposal batch into a fresh, deeply frozen copy and
 * resolve every source reference against the host's validated packet. Any
 * failure rejects the whole batch with bounded structural issues; nothing
 * partial is returned.
 */
export function validateProposalBatch(packet: ValidatedDiscoveryPacket, input: unknown): ProposalValidation {
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('validateProposalBatch requires a packet returned by parseDiscoveryPacket');
  const parsed = ProposalBatchSchema.safeParse(input);
  if (!parsed.success) {
    const omitted = parsed.error.issues.length - DISCOVERY_LIMITS.structural.maxReportedIssues;
    return { ok: false, issues: toIssues(parsed.error), ...(omitted > 0 ? { issuesOmitted: omitted } : {}) };
  }
  const issues: ContractIssue[] = [];
  const evidence = new Map<string, Extract<EvidenceResult, { status: 'located' }>[]>();
  parsed.data.forEach((proposal, index) => {
    const located: Extract<EvidenceResult, { status: 'located' }>[] = [];
    proposal.sourceRefs.forEach((ref, refIndex) => {
      const result = resolveSourceRef(packet, ref);
      if (result.status === 'located') located.push(result);
      else issues.push({ path: `${index}.sourceRefs.${refIndex}`, code: `source_ref_${result.reason}` });
    });
    evidence.set(proposal.proposalId, located);
  });
  if (issues.length > 0) {
    const omitted = issues.length - DISCOVERY_LIMITS.structural.maxReportedIssues;
    return { ok: false, issues: issues.slice(0, DISCOVERY_LIMITS.structural.maxReportedIssues), ...(omitted > 0 ? { issuesOmitted: omitted } : {}) };
  }
  return { ok: true, proposals: deepFreeze(parsed.data), evidence };
}
