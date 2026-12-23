import { z } from 'zod';
import { parseA1 } from './anchors';
import {
  SourceRefSchema,
  boundedArray,
  isValidatedDiscoveryPacket,
  resolveSourceRef,
  whenClean,
  type Anchor,
  type ContractIssue,
  type ValidatedDiscoveryPacket,
} from './contracts';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';

/**
 * Candidate claims and exhaustive small-corpus pair retrieval (specification
 * section 7). A candidate is an atomic claim the coordinator wants screened,
 * with at most four references it cites. Retrieval does not trust those
 * citations to find evidence: it enumerates every eligible passage of every
 * source, the cited source and every other one, so a generator that omits an
 * opposing source cannot hide it. The stable order is candidate ID, then
 * source ID, then passage order within the extraction (passage IDs are
 * assigned in original order). The 120-pair screening cap is applied only
 * after enumeration; everything beyond it is reported per candidate as
 * unscreened, by count and exact first passage, never dropped silently and
 * never labelled.
 */
const P = DISCOVERY_LIMITS.proposals;

export const CandidateIdSchema = z.string().regex(/^c(0[1-9]|1[0-9]|2[0-4])$/);

/** Strict: a candidate cannot carry a quote, a label, a rationale or any other field. */
export const CandidateSchema = z.strictObject({
  candidateId: CandidateIdSchema,
  text: z.string().min(1).max(P.maxTextChars),
  sourceRefs: boundedArray(SourceRefSchema, P.maxSourceRefsPerProposal),
});
export type Candidate = z.infer<typeof CandidateSchema>;

export const CandidateBatchSchema = boundedArray(CandidateSchema, P.maxProposals, 1).superRefine((candidates, ctx) => {
  const ids = new Set<string>();
  candidates.forEach((candidate, index) => {
    if (ids.has(candidate.candidateId)) ctx.addIssue({ code: 'custom', message: 'duplicate_candidate_id', path: [index, 'candidateId'] });
    ids.add(candidate.candidateId);
  });
}, whenClean);

export type CandidateValidation =
  | { ok: true; candidates: DeepReadonly<Candidate[]> }
  | { ok: false; issues: ContractIssue[]; issuesOmitted?: number };

/** Every cited reference must resolve to a located quote in the host's packet; a forged source or stale digest rejects the batch. */
export function validateCandidates(packet: ValidatedDiscoveryPacket, input: unknown): CandidateValidation {
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('validateCandidates requires a packet returned by parseDiscoveryPacket');
  const parsed = CandidateBatchSchema.safeParse(input);
  if (!parsed.success) {
    const omitted = parsed.error.issues.length - DISCOVERY_LIMITS.structural.maxReportedIssues;
    return { ok: false, issues: parsed.error.issues.slice(0, DISCOVERY_LIMITS.structural.maxReportedIssues).map(issue => ({
      path: issue.path.map(String).join('.'),
      code: issue.code === 'custom' ? issue.message : issue.code,
    })), ...(omitted > 0 ? { issuesOmitted: omitted } : {}) };
  }
  const issues: ContractIssue[] = [];
  parsed.data.forEach((candidate, index) => candidate.sourceRefs.forEach((ref, refIndex) => {
    const resolved = resolveSourceRef(packet, ref);
    if (resolved.status !== 'located') issues.push({ path: `${index}.sourceRefs.${refIndex}`, code: `source_ref_${resolved.reason}` });
  }));
  if (issues.length > 0) {
    const omitted = issues.length - DISCOVERY_LIMITS.structural.maxReportedIssues;
    return { ok: false, issues: issues.slice(0, DISCOVERY_LIMITS.structural.maxReportedIssues), ...(omitted > 0 ? { issuesOmitted: omitted } : {}) };
  }
  const sorted = [...parsed.data].sort((left, right) => left.candidateId.localeCompare(right.candidateId));
  return { ok: true, candidates: deepFreeze(sorted) };
}

type ReadonlyAnchor = DeepReadonly<Anchor>;

/** True when two anchors of the same kind share any extracted material. Different kinds never intersect. */
export function anchorsIntersect(left: ReadonlyAnchor, right: ReadonlyAnchor): boolean {
  switch (left.kind) {
    case 'text':
      return right.kind === 'text' && left.start < right.end && right.start < left.end;
    case 'pdf':
      return right.kind === 'pdf' && left.page === right.page && left.firstRun <= right.lastRun && right.firstRun <= left.lastRun;
    case 'xml':
      return right.kind === 'xml' && left.ordinal === right.ordinal && left.start < right.end && right.start < left.end;
    case 'docx':
      // A null row/cell names the whole block.
      return right.kind === 'docx' && left.block === right.block
        && (left.row === null || right.row === null || (left.row === right.row && left.cell === right.cell));
    case 'csv':
      return right.kind === 'csv' && left.row === right.row && left.firstColumn <= right.lastColumn && right.firstColumn <= left.lastColumn;
    case 'xlsx': {
      if (right.kind !== 'xlsx' || left.sheet !== right.sheet) return false;
      const [a1, a2, b1, b2] = [parseA1(left.firstCell), parseA1(left.lastCell), parseA1(right.firstCell), parseA1(right.lastCell)];
      if (!a1 || !a2 || !b1 || !b2) return false;
      return a1.row <= b2.row && b1.row <= a2.row && a1.column <= b2.column && b1.column <= a2.column;
    }
  }
}

/**
 * A predicate for spreadsheet cells inside `anchor`. The range is parsed
 * once; cells are compared by sheet, row and column. Non-spreadsheet anchors
 * contain no cells.
 */
export function cellMatcher(anchor: ReadonlyAnchor): (cell: { sheet: number; row: number; column: number }) => boolean {
  if (anchor.kind === 'csv') {
    return cell => cell.sheet === 1 && cell.row === anchor.row && cell.column >= anchor.firstColumn && cell.column <= anchor.lastColumn;
  }
  if (anchor.kind !== 'xlsx') return () => false;
  const first = parseA1(anchor.firstCell);
  const last = parseA1(anchor.lastCell);
  if (!first || !last) return () => false;
  return cell => cell.sheet === anchor.sheet && cell.row >= first.row && cell.row <= last.row && cell.column >= first.column && cell.column <= last.column;
}

export interface PairRecord {
  pairId: string;
  candidateId: string;
  sourceId: string;
  passageId: string;
  /** The candidate cites a reference intersecting this passage. Informational only: retrieval never depends on it. */
  cited: boolean;
}

export interface PairInventory {
  /** Every eligible candidate-to-passage pair, before the screening cap. */
  eligiblePairs: number;
  /** The first 120 pairs in stable order, with host-assigned IDs. */
  screenable: PairRecord[];
  /** Pairs beyond the cap, per candidate. They are unscreened and carry no label. */
  overflow: OverflowRecord[];
}

/**
 * The unscreened tail of one candidate's pairs. Enumeration order is fixed,
 * so the first overflowed passage identifies every overflowed passage
 * exactly: it and each later eligible passage in source ID, then extraction
 * order. The record stays bounded however large the packet is;
 * `overflowPassages` expands it.
 */
export interface OverflowRecord {
  candidateId: string;
  pairs: number;
  firstPassage: { sourceId: string; passageId: string };
}

/** Every eligible passage, in the stable enumeration order: source ID, then extraction order. */
const eligibleIndexes = new WeakMap<object, {
  ordered: { sourceId: string; passageId: string; anchor: DeepReadonly<Anchor> }[];
  positions: ReadonlyMap<string, number>;
}>();
function eligiblePassages(packet: ValidatedDiscoveryPacket): { sourceId: string; passageId: string; anchor: DeepReadonly<Anchor> }[] {
  const cached = eligibleIndexes.get(packet);
  if (cached) return cached.ordered;
  const ordered = [...packet.sources].sort((left, right) => left.sourceId.localeCompare(right.sourceId)).flatMap(source => source.extraction.passages
    .filter(passage => passage.eligibleForScreening)
    .map(passage => ({ sourceId: source.sourceId, passageId: passage.passageId, anchor: passage.anchor })));
  eligibleIndexes.set(packet, { ordered, positions: new Map(ordered.map((item, index) => [passageKey(item.sourceId, item.passageId), index])) });
  return ordered;
}

function overflowStart(packet: ValidatedDiscoveryPacket, record: DeepReadonly<OverflowRecord>): number {
  const ordered = eligiblePassages(packet);
  const start = eligibleIndexes.get(packet)!.positions.get(passageKey(record.firstPassage.sourceId, record.firstPassage.passageId));
  if (start === undefined || ordered.length - start !== record.pairs) throw new TypeError(`overflow for ${record.candidateId} does not reconcile with the packet`);
  return start;
}

/** Exact overflow membership without allocating or rescanning the complete tail. */
export function overflowContains(packet: ValidatedDiscoveryPacket, record: DeepReadonly<OverflowRecord>, passage: { sourceId: string; passageId: string }): boolean {
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('overflowContains requires a packet returned by parseDiscoveryPacket');
  const start = overflowStart(packet, record);
  const position = eligibleIndexes.get(packet)!.positions.get(passageKey(passage.sourceId, passage.passageId));
  return position !== undefined && position >= start;
}

/**
 * The passages one overflow record stands for, in enumeration order. Throws
 * when the record does not reconcile with the packet: an unknown or
 * ineligible first passage, or a count that differs from the passages from
 * it onward.
 */
export function overflowPassages(packet: ValidatedDiscoveryPacket, record: DeepReadonly<OverflowRecord>): { sourceId: string; passageId: string }[] {
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('overflowPassages requires a packet returned by parseDiscoveryPacket');
  const ordered = eligiblePassages(packet);
  const start = overflowStart(packet, record);
  return ordered.slice(start).map(({ sourceId, passageId }) => ({ sourceId, passageId }));
}

const pairId = (index: number) => `pair-${String(index + 1).padStart(3, '0')}`;

/**
 * Enumerate all eligible pairs for validated candidates. Deterministic: the
 * same packet and candidates give the same pair IDs and order.
 */
export function enumeratePairs(
  packet: ValidatedDiscoveryPacket,
  candidates: DeepReadonly<Candidate[]>,
  cap: number = DISCOVERY_LIMITS.screening.maxPairsPerRun,
): PairInventory {
  if (!isValidatedDiscoveryPacket(packet)) throw new TypeError('enumeratePairs requires a packet returned by parseDiscoveryPacket');
  if (!Number.isSafeInteger(cap) || cap < 0 || cap > DISCOVERY_LIMITS.screening.maxPairsPerRun) throw new RangeError('invalid pair cap');
  const passages = eligiblePassages(packet);
  const ordered = [...candidates].sort((left, right) => left.candidateId.localeCompare(right.candidateId));
  const screenable: PairRecord[] = [];
  const overflow: OverflowRecord[] = [];
  for (const candidate of ordered) {
    const take = Math.min(cap - screenable.length, passages.length);
    for (let index = 0; index < take; index++) {
      const passage = passages[index];
      screenable.push({
        pairId: pairId(screenable.length),
        candidateId: candidate.candidateId,
        sourceId: passage.sourceId,
        passageId: passage.passageId,
        cited: candidate.sourceRefs.some(ref => ref.sourceId === passage.sourceId && anchorsIntersect(ref.anchor, passage.anchor)),
      });
    }
    if (take < passages.length) overflow.push({
      candidateId: candidate.candidateId, pairs: passages.length - take,
      firstPassage: { sourceId: passages[take].sourceId, passageId: passages[take].passageId },
    });
  }
  return { eligiblePairs: ordered.length * passages.length, screenable, overflow };
}

/**
 * Mechanical exposure coverage (section 7): a required topic is lexically
 * located when its literal, case-insensitive string occurs in an eligible
 * passage whose text was actually returned to the run. This measures what
 * the run was shown, not what it understood: semantic omission is scored
 * separately by the evaluator against fixture keys.
 */
export function lexicalTopicCoverage(
  packet: ValidatedDiscoveryPacket,
  exposed: ReadonlySet<string>,
): { lexicallyLocatedTopics: string[]; unlocatedTopics: string[] } {
  const texts: string[] = [];
  for (const source of packet.sources) {
    for (const passage of source.extraction.passages) {
      if (passage.eligibleForScreening && exposed.has(passageKey(source.sourceId, passage.passageId))) texts.push(passage.text.toLowerCase());
    }
  }
  const lexicallyLocatedTopics: string[] = [];
  const unlocatedTopics: string[] = [];
  for (const topic of packet.requiredTopics) {
    const needle = topic.toLowerCase();
    (texts.some(text => text.includes(needle)) ? lexicallyLocatedTopics : unlocatedTopics).push(topic);
  }
  return { lexicallyLocatedTopics, unlocatedTopics };
}

export const passageKey = (sourceId: string, passageId: string) => `${sourceId}/${passageId}`;
