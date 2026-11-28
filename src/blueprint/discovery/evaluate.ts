import { z } from 'zod';
import { contentDigest } from './canonical';
import { boundedArray, isValidatedDiscoveryPacket, resolveSourceRef, type ValidatedDiscoveryPacket } from './contracts';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';
import { anchorsIntersect, overflowContains } from './retrieval';
import { SCREEN_LABELS, type ScreenLabel } from './screening';
import type { ReviewBundle } from './tools';

/**
 * Independent offline scoring (specification section 8). The evaluator reads
 * a finished review bundle, the host packet and fixture keys that no model,
 * tool or screener projection ever contained. It reports three things that
 * must not be merged:
 *
 * - labels: the screen outcome for each authored semantic case;
 * - opposing-pair retrieval: whether each key pair reached screening;
 * - semantic omissions: whether any proposal cites the passage that states
 *   each required business fact.
 *
 * The bundle's own lexical topic exposure is copied through untouched and
 * labelled as mechanical exposure, never counted as semantic recall. Every
 * result is `qualityEvidence: 'contract_only'`: scripted replays simulate
 * quality; they do not measure it.
 */
const PassageRefSchema = z.strictObject({
  sourceId: z.string().regex(/^s(0[1-9]|1[0-2])$/),
  passageId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
});
const CaseIdSchema = z.string().regex(/^S(0[1-9]|1\d|2[0-8])$/);
const LabelSchema = z.enum(SCREEN_LABELS);

const PacketKeySchema = z.strictObject({
  fixtureId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  casePassages: z.record(CaseIdSchema, PassageRefSchema),
  opposingPairs: boundedArray(z.strictObject({
    id: z.string().regex(/^OP-[A-Z][0-9]$/),
    claimCase: CaseIdSchema,
    opposing: PassageRefSchema,
    expectedLabel: LabelSchema,
  }), DISCOVERY_LIMITS.screening.maxPairsPerRun),
  requiredFacts: boundedArray(z.strictObject({
    id: z.string().regex(/^F-[A-Z][0-9]$/),
    topic: z.string().min(1).max(DISCOVERY_LIMITS.structural.maxRequiredTopicChars),
    fact: z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars),
    evidence: boundedArray(PassageRefSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal, 1),
  }), DISCOVERY_LIMITS.structural.maxRequiredTopics),
});

export const EvaluationKeysSchema = z.strictObject({
  format: z.literal('blueprint-discovery-evaluation-keys'),
  schemaVersion: z.literal(1),
  keyStatus: z.literal('provisional_development_keys'),
  note: z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars),
  packets: boundedArray(PacketKeySchema, DISCOVERY_LIMITS.packet.maxSources, 1),
});
export type EvaluationKeys = z.infer<typeof EvaluationKeysSchema>;
export type PacketKey = EvaluationKeys['packets'][number];

export interface SemanticCaseKey {
  id: string;
  claim: string;
  expectedLabel: ScreenLabel;
}

export type CaseOutcome = 'match' | 'mismatch' | 'unavailable' | 'unscreened' | 'overflow' | 'not_retrieved' | 'no_candidate';
export type PairStatus = 'screened' | 'unavailable' | 'unscreened' | 'overflow' | 'not_retrieved' | 'no_candidate';

export interface PacketEvaluation {
  qualityEvidence: 'contract_only';
  labels: {
    total: number;
    counts: Record<CaseOutcome, number>;
    /** Wrong decisive labels: a mismatch whose observed label is supports_text or contradicts_text. */
    decisiveErrors: number;
    cases: { caseId: string; expected: ScreenLabel; observed: ScreenLabel | null; outcome: CaseOutcome; reason: string | null }[];
  };
  opposingPairs: {
    required: number;
    retrieved: number;
    screened: number;
    pairs: { id: string; status: PairStatus; observed: ScreenLabel | null; expected: ScreenLabel }[];
  };
  /**
   * `omitted`: evidence was extracted but no proposal cites it. `unavailable`:
   * none of the fact's evidence passages exists in the packet (its source or
   * page was not extracted), so no run could cite it; never counted as covered.
   */
  semanticOmissions: { required: number; covered: string[]; omitted: string[]; unavailable: string[] };
  /** Mechanical: literal topic strings in passages shown to the run. Not semantic recall. */
  lexicalExposure: { located: string[]; unlocated: string[] };
}

type Bundle = DeepReadonly<ReviewBundle>;

/**
 * Screen status of claim-text x passage in the bundle, looking at every
 * candidate with that exact claim text. An absent pair is `overflow` only
 * when that passage is itself in a candidate's reported overflow; a passage
 * retrieval never enumerated (ineligible, or not in the packet) is
 * `not_retrieved` even when other passages of the same candidate overflowed.
 */
function pairStatus(bundle: Bundle, packet: ValidatedDiscoveryPacket, claim: string, passage: { sourceId: string; passageId: string }): { status: PairStatus; label: ScreenLabel | null; reason: string | null } {
  const candidates = bundle.candidates.filter(candidate => candidate.text === claim).map(candidate => candidate.candidateId);
  if (candidates.length === 0) return { status: 'no_candidate', label: null, reason: null };
  const pairs = bundle.pairs.filter(pair => candidates.includes(pair.candidateId) && pair.sourceId === passage.sourceId && pair.passageId === passage.passageId);
  if (pairs.length === 0) {
    const overflowed = bundle.retrieval.overflow.some(item => candidates.includes(item.candidateId)
      && overflowContains(packet, item, passage));
    return { status: overflowed ? 'overflow' : 'not_retrieved', label: null, reason: null };
  }
  const screens = pairs.flatMap(pair => bundle.screens.filter(screen => screen.pairId === pair.pairId));
  const available = screens.find(screen => screen.availability === 'available');
  if (available) return { status: 'screened', label: available.label, reason: null };
  if (screens.length > 0) return { status: 'unavailable', label: null, reason: screens[0].reason };
  return { status: 'unscreened', label: null, reason: null };
}

export function evaluatePacketRun(input: {
  bundle: Bundle;
  packet: ValidatedDiscoveryPacket;
  cases: readonly SemanticCaseKey[];
  key: PacketKey;
}): DeepReadonly<PacketEvaluation> {
  const { bundle, packet } = input;
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('evaluatePacketRun requires a packet returned by parseDiscoveryPacket');
  const key = PacketKeySchema.parse(input.key);
  if (key.fixtureId !== packet.fixtureId) throw new TypeError('the evaluation key does not match the packet fixtureId');
  if (bundle.packetSha256 !== contentDigest(packet)) throw new TypeError('the review bundle does not match the packet digest');
  const semanticCases = boundedArray(z.strictObject({
    id: CaseIdSchema, claim: z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars), expectedLabel: LabelSchema,
  }), 28).parse(input.cases);

  const counts: Record<CaseOutcome, number> = { match: 0, mismatch: 0, unavailable: 0, unscreened: 0, overflow: 0, not_retrieved: 0, no_candidate: 0 };
  let decisiveErrors = 0;
  const cases = semanticCases.map(item => {
    const passage = key.casePassages[item.id];
    if (!passage) throw new TypeError(`no case passage for ${item.id}`);
    const status = pairStatus(bundle, packet, item.claim, passage);
    const outcome: CaseOutcome = status.status === 'screened' ? (status.label === item.expectedLabel ? 'match' : 'mismatch') : status.status;
    counts[outcome] += 1;
    if (outcome === 'mismatch' && (status.label === 'supports_text' || status.label === 'contradicts_text')) decisiveErrors += 1;
    return { caseId: item.id, expected: item.expectedLabel, observed: status.label, outcome, reason: status.reason };
  });

  const claims = new Map(semanticCases.map(item => [item.id, item.claim]));
  const opposing = key.opposingPairs.map(pair => {
    const claim = claims.get(pair.claimCase);
    if (claim === undefined) throw new TypeError(`no semantic case ${pair.claimCase}`);
    const status = pairStatus(bundle, packet, claim, pair.opposing);
    return { id: pair.id, status: status.status, observed: status.label, expected: pair.expectedLabel };
  });

  const covered: string[] = [];
  const omitted: string[] = [];
  const unavailable: string[] = [];
  // Build once, rather than rescanning up to 50,000 passages for every fact
  // reference or resolving the same proposal reference once per fact.
  const passageIndexes = new Map(key.requiredFacts.length === 0 ? [] : packet.sources.map(source =>
    [source.sourceId, new Map(source.extraction.passages.map(passage => [passage.passageId, passage]))] as const));
  const locatedRefs = key.requiredFacts.length === 0 ? [] : bundle.proposals.flatMap(proposal => proposal.sourceRefs)
    .filter(ref => resolveSourceRef(packet, ref).status === 'located');
  for (const fact of key.requiredFacts) {
    const anchors = fact.evidence.flatMap(ref => {
      const passage = passageIndexes.get(ref.sourceId)?.get(ref.passageId);
      return passage ? [{ sourceId: ref.sourceId, anchor: passage.anchor }] : [];
    });
    if (anchors.length === 0) {
      unavailable.push(fact.id);
      continue;
    }
    const cited = locatedRefs.some(ref => anchors.some(evidence => evidence.sourceId === ref.sourceId && anchorsIntersect(evidence.anchor, ref.anchor)));
    (cited ? covered : omitted).push(fact.id);
  }

  return deepFreeze({
    qualityEvidence: 'contract_only',
    labels: { total: cases.length, counts, decisiveErrors, cases },
    opposingPairs: {
      required: opposing.length,
      retrieved: opposing.filter(pair => ['screened', 'unavailable', 'unscreened'].includes(pair.status)).length,
      screened: opposing.filter(pair => pair.status === 'screened').length,
      pairs: opposing,
    },
    semanticOmissions: { required: key.requiredFacts.length, covered, omitted, unavailable },
    lexicalExposure: { located: [...bundle.coverage.lexicallyLocatedTopics], unlocated: [...bundle.coverage.unlocatedTopics] },
  });
}
