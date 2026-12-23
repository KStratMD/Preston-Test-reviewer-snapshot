import { z } from 'zod';
import { canonicalCopy, CanonicalJsonError, canonicalJson, contentDigest } from './canonical';
import { deepFreeze, DISCOVERY_LIMITS } from './limits';
import type { DeepReadonly } from './limits';
import { bounded, ComparisonAnchorSchema, IdSchema, L1_SCREEN_LABELS, ShaSchema } from './l1ComparisonProtocol';
import { deny } from './l1ProspectiveRefusal';

export { ProspectiveRefusal } from './l1ProspectiveRefusal';

/** Public constructed mechanics only. No entry in this module admits a real trial or proves a human/source judgment. */
export const FIXTURE_AUTHORITY = Object.freeze({ qualityEvidence: 'contract_only', startAuthority: 'no_start' } as const);
export const Count = z.number().refine(n => Number.isSafeInteger(n) && n >= 0);
const Utc = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
});
export const ArmSchema = z.enum(['manual', 'llm_only', 'kev_hybrid']);
export type Arm = z.output<typeof ArmSchema>;
export const HandlingSchema = z.enum(['assertion', 'open_conflict', 'explicit_unknown', 'follow_up']);
export const LabelSchema = z.enum(L1_SCREEN_LABELS);
export function strict<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  let copy: unknown;
  try {
    copy = canonicalCopy(input);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return deny('noncanonical_input');
    throw error;
  }
  const result = schema.safeParse(copy);
  if (!result.success) return deny('invalid_input');
  return result.data;
}
export function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) deny('duplicate_id');
}
const SourceId = z.string().regex(/^s(0[1-9]|1[0-2])$/);
export const SourceRefSchema = z.strictObject({ sourceId: SourceId, originalSha256: ShaSchema, extractionSha256: ShaSchema,
  passageId: IdSchema, anchor: ComparisonAnchorSchema, contextPassageIds: bounded(IdSchema, DISCOVERY_LIMITS.structural.maxContextPassages) });
export type SourceRefV1 = z.output<typeof SourceRefSchema>;
const PassageSchema = z.strictObject({ passageId: IdSchema, anchor: ComparisonAnchorSchema,
  text: z.string().min(1).max(DISCOVERY_LIMITS.text.maxPassageChars), contextPassageIds: bounded(IdSchema, DISCOVERY_LIMITS.structural.maxContextPassages) });
const SourceSchema = z.strictObject({ sourceId: SourceId, originalSha256: ShaSchema, extractionSha256: ShaSchema,
  passages: bounded(PassageSchema, DISCOVERY_LIMITS.structural.maxPassagesPerExtraction, 1) });
const PacketSchema = z.strictObject({ packetId: IdSchema, split: z.enum(['development', 'holdout']), sources: bounded(SourceSchema, DISCOVERY_LIMITS.packet.maxSources, 1) });
const FamilySchema = z.strictObject({ familyId: IdSchema, packetId: IdSchema, pairIds: bounded(IdSchema, DISCOVERY_LIMITS.screening.maxPairsPerRun, 1) });
export const FamilyTaskBriefSchema = z.strictObject({ schemaVersion: z.literal(1), familyId: IdSchema, packetId: IdSchema,
  briefText: z.string().min(1).max(DISCOVERY_LIMITS.text.maxPassageChars), eligibleSourceIds: bounded(SourceId, DISCOVERY_LIMITS.packet.maxSources, 1),
  eligiblePassageIds: bounded(IdSchema, DISCOVERY_LIMITS.structural.maxPassagesPerExtraction, 1),
  contextPassageIds: bounded(IdSchema, DISCOVERY_LIMITS.structural.maxContextPassages), sourceBindingSha256: ShaSchema });
const CueApprovalSchema = z.strictObject({ familyId: IdSchema, briefSha256: ShaSchema, sourceBindingSha256: ShaSchema,
  reviewerSessionId: IdSchema, decision: z.literal('accepted'), sealedAtUtc: Utc });
const TupleSchema = z.strictObject({ admissionSha256: ShaSchema, evaluationSha256: ShaSchema, keySha256: ShaSchema });
const DEVELOPMENT_TUPLE = Object.freeze({
  admissionSha256: '77dab111e38779d5764e2057a7335fae2204bca38c53638410fa940776e37aa2',
  evaluationSha256: '3c1e08a70f3b73f1bf7044f0132390ef19ac7ae0e190fc9f55b458ae4dfe91bc',
  keySha256: '2ab998ae062d2261e17b026f1186d06dcf9a67a79f601bf70760d47bf0edd0ec',
});
const ScopeSchema = z.strictObject({ format: z.literal('blueprint-l1-prospective-fixture-scope'), schemaVersion: z.literal(1),
  qualityEvidence: z.literal('contract_only'), startAuthority: z.literal('no_start'), packets: bounded(PacketSchema, 12, 12),
  families: bounded(FamilySchema, 38, 38), briefs: bounded(FamilyTaskBriefSchema, 38, 38),
  cueApprovals: bounded(CueApprovalSchema, 38, 38), sourceBindingSha256: ShaSchema, developmentTuple: TupleSchema });
declare const scopeBrand: unique symbol;
type ParsedScope = z.output<typeof ScopeSchema>;
export type ProspectiveFixtureScopeV1 = DeepReadonly<ParsedScope>;
export type VerifiedProspectiveScopeV1 = ParsedScope & { readonly [scopeBrand]: true };
type Passage = z.output<typeof PassageSchema>;
type Source = z.output<typeof SourceSchema>;
type Packet = z.output<typeof PacketSchema>;
type IndexedSource = { source: Source; passages: ReadonlyMap<string, Passage> };
type IndexedFamily = {
  family: z.output<typeof FamilySchema>;
  packet: Packet;
  brief: z.output<typeof FamilyTaskBriefSchema>;
  sources: ReadonlyMap<string, IndexedSource>;
  primaryOwners: ReadonlyMap<string, string>;
  contextOwners: ReadonlyMap<string, string>;
};
const scopes = new WeakMap<object, ReadonlyMap<string, IndexedFamily>>();
export function requireProspectiveFixtureScopeV1(input: unknown): VerifiedProspectiveScopeV1 {
  if (typeof input !== 'object' || input === null || !scopes.has(input)) return deny('unverified_scope');
  return input as VerifiedProspectiveScopeV1;
}
function checkPacketSources(packet: Packet): void {
  unique(packet.sources.map(source => source.sourceId));
  for (const source of packet.sources) {
    const passages = new Set(source.passages.map(passage => passage.passageId));
    if (passages.size !== source.passages.length) deny('duplicate_id');
    for (const passage of source.passages) {
      unique(passage.contextPassageIds);
      if (passage.contextPassageIds.some(id => id === passage.passageId || !passages.has(id))) deny('source_binding');
    }
  }
}

/** Check the pinned fixture structure and cues before callers resolve passage roles. */
export function parseProspectiveFixtureScopeV1(input: unknown): ProspectiveFixtureScopeV1 {
  const s = strict(ScopeSchema, input);
  if (canonicalJson(s.developmentTuple) !== canonicalJson(DEVELOPMENT_TUPLE)) deny('development_tuple');
  if (s.sourceBindingSha256 !== contentDigest(s.packets)) deny('source_binding');
  unique(s.packets.map(p => p.packetId));
  unique(s.families.map(f => f.familyId));
  unique(s.families.flatMap(f => f.pairIds));
  unique(s.briefs.map(b => b.familyId));
  unique(s.cueApprovals.map(c => c.familyId));
  const packets = new Map(s.packets.map(packet => [packet.packetId, packet]));
  const usedPacketIds = new Set(s.families.map(family => family.packetId));
  for (const packet of s.packets) {
    checkPacketSources(packet);
    if (!usedPacketIds.has(packet.packetId)) deny('empty_packet');
  }
  for (const split of ['development', 'holdout'] as const) {
    const packets = s.packets.filter(p => p.split === split), packetIds = new Set(packets.map(p => p.packetId));
    const families = s.families.filter(f => packetIds.has(f.packetId));
    if (packets.length !== (split === 'development' ? 8 : 4) || families.length !== (split === 'development' ? 26 : 12)
      || families.flatMap(f => f.pairIds).length !== (split === 'development' ? 80 : 40)) deny('exact_cohort');
    if (split === 'holdout' && families.some(f => f.pairIds.length > 6)) deny('new_family_pair_cap');
  }
  const briefs = new Map(s.briefs.map(brief => [brief.familyId, brief]));
  const cueApprovals = new Map(s.cueApprovals.map(cue => [cue.familyId, cue]));
  for (const family of s.families) {
    const packet = packets.get(family.packetId);
    const brief = briefs.get(family.familyId);
    if (!packet || !brief || brief.packetId !== family.packetId || brief.sourceBindingSha256 !== s.sourceBindingSha256) {
      deny('family_binding');
    }
    unique(brief.eligibleSourceIds);
    unique(brief.eligiblePassageIds);
    unique(brief.contextPassageIds);
    const sourceIds = new Set(packet.sources.map(source => source.sourceId));
    if (brief.eligibleSourceIds.some(sourceId => !sourceIds.has(sourceId))) deny('source_scope');
    const cue = cueApprovals.get(family.familyId);
    if (!cue || cue.sourceBindingSha256 !== s.sourceBindingSha256 || cue.briefSha256 !== contentDigest(brief)) deny('cue_approval');
  }
  return deepFreeze(s);
}

function briefPassageOwners(ids: readonly string[], sources: ReadonlyMap<string, IndexedSource>): Map<string, string> {
  const owners = new Map<string, string>();
  for (const id of ids) {
    let owner: string | undefined;
    for (const [sourceId, source] of sources) {
      if (!source.passages.has(id)) continue;
      if (owner !== undefined) deny('source_scope');
      owner = sourceId;
    }
    if (owner === undefined) deny('source_scope');
    owners.set(id, owner);
  }
  return owners;
}

export function validateProspectiveFixtureScopeV1(input: unknown): VerifiedProspectiveScopeV1 {
  const scope = parseProspectiveFixtureScopeV1(input) as VerifiedProspectiveScopeV1;
  const packets = new Map(scope.packets.map(packet => [packet.packetId, {
    packet,
    sources: new Map(packet.sources.map(source => [source.sourceId, {
      source, passages: new Map(source.passages.map(passage => [passage.passageId, passage])),
    }])),
  }]));
  const briefs = new Map(scope.briefs.map(brief => [brief.familyId, brief]));
  const families = new Map<string, IndexedFamily>();
  for (const family of scope.families) {
    const { packet, sources: packetSources } = packets.get(family.packetId) ?? deny('family_binding');
    const brief = briefs.get(family.familyId) ?? deny('family_binding');
    const sources = new Map(brief.eligibleSourceIds.map(id => [id, packetSources.get(id) ?? deny('source_scope')]));
    families.set(family.familyId, {
      family, packet, brief, sources,
      primaryOwners: briefPassageOwners(brief.eligiblePassageIds, sources),
      contextOwners: briefPassageOwners(brief.contextPassageIds, sources),
    });
  }
  scopes.set(scope, families);
  return scope;
}

function indexedFamily(scope: VerifiedProspectiveScopeV1, familyId: string): IndexedFamily {
  const admitted = requireProspectiveFixtureScopeV1(scope);
  const binding = scopes.get(admitted)?.get(familyId);
  if (!binding) return deny('family_binding');
  return binding;
}

export function familyBinding(scope: VerifiedProspectiveScopeV1, familyId: string) {
  const { family, packet, brief } = indexedFamily(scope, familyId);
  return { family, packet, brief };
}
export function validateFamilySourceRefV1(scope: VerifiedProspectiveScopeV1, familyId: string, input: unknown): SourceRefV1 {
  const { sources, primaryOwners, contextOwners } = indexedFamily(scope, familyId);
  const ref = strict(SourceRefSchema, input);
  const bound = sources.get(ref.sourceId);
  const passage = bound?.passages.get(ref.passageId);
  if (!bound || !passage || primaryOwners.get(ref.passageId) !== ref.sourceId) return deny('source_scope');
  if (ref.originalSha256 !== bound.source.originalSha256 || ref.extractionSha256 !== bound.source.extractionSha256
    || canonicalJson(ref.anchor) !== canonicalJson(passage.anchor)) return deny('anchor_binding');
  unique(ref.contextPassageIds);
  if (ref.contextPassageIds.some(id => contextOwners.get(id) !== ref.sourceId
    || !passage.contextPassageIds.includes(id))) return deny('source_scope');
  return ref;
}
const PERMUTATIONS: readonly (readonly Arm[])[] = [
  ['manual', 'llm_only', 'kev_hybrid'], ['manual', 'kev_hybrid', 'llm_only'],
  ['llm_only', 'manual', 'kev_hybrid'], ['llm_only', 'kev_hybrid', 'manual'],
  ['kev_hybrid', 'manual', 'llm_only'], ['kev_hybrid', 'llm_only', 'manual'],
];
export interface BlindScheduleRowV1 { familyId: string; split: 'development' | 'holdout'; reviewer: 'r1' | 'r2'; sequence: number; armOrder: Arm[] }
export interface VerifiedBlindScheduleV1 { schemaVersion: 1; qualityEvidence: 'contract_only'; startAuthority: 'no_start'; scopeSha256: string; seedSha256: string; rows: BlindScheduleRowV1[] }
const schedules = new WeakSet<object>();
export function requireBlindScheduleV1(input: unknown): VerifiedBlindScheduleV1 {
  if (typeof input !== 'object' || input === null || !schedules.has(input)) return deny('unverified_schedule');
  return input as VerifiedBlindScheduleV1;
}
export function buildBlindScheduleV1(scope: VerifiedProspectiveScopeV1, seedInput: unknown): VerifiedBlindScheduleV1 {
  const s = requireProspectiveFixtureScopeV1(scope), seedSha256 = strict(ShaSchema, seedInput), rows: BlindScheduleRowV1[] = [];
  for (const split of ['development', 'holdout'] as const) {
    const fs = s.families.filter(f => s.packets.find(p => p.packetId === f.packetId)?.split === split)
      .map(f => ({ familyId: f.familyId, key: contentDigest({ seedSha256, split, familyId: f.familyId }) }))
      .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.familyId < b.familyId ? -1 : 1);
    const counts = { r1: 0, r2: 0 };
    fs.forEach((f, i) => {
      const reviewer = i % 2 === 0 ? 'r1' : 'r2', index = counts[reviewer]++;
      rows.push({ familyId: f.familyId, split, reviewer, sequence: index, armOrder: [...PERMUTATIONS[index % 6]] });
    });
  }
  const schedule = deepFreeze({
    schemaVersion: 1 as const,
    ...FIXTURE_AUTHORITY,
    scopeSha256: contentDigest(s),
    seedSha256,
    rows,
  }) as VerifiedBlindScheduleV1;
  schedules.add(schedule);
  return schedule;
}
export const DraftRecordSchema = z.strictObject({ recordId: IdSchema, text: z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars),
  handling: HandlingSchema, sourceRefs: bounded(SourceRefSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal, 1) });
export const DraftDetailSchema = z.strictObject({ text: z.string().min(1).max(DISCOVERY_LIMITS.proposals.maxTextChars),
  sourceRefs: bounded(SourceRefSchema, DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal) });
export const ManualDiscoveryDraftSchema = z.strictObject({ schemaVersion: z.literal(1), scopeSha256: ShaSchema, familyId: IdSchema,
  briefSha256: ShaSchema, sourceBindingSha256: ShaSchema, formSha256: ShaSchema, records: bounded(DraftRecordSchema, 64),
  conflicts: bounded(DraftDetailSchema, DISCOVERY_LIMITS.structural.maxReportedIssues), gaps: bounded(DraftDetailSchema, DISCOVERY_LIMITS.structural.maxReportedIssues) });
declare const draftBrand: unique symbol;
export type VerifiedManualDiscoveryDraftV1 = z.output<typeof ManualDiscoveryDraftSchema> & { readonly [draftBrand]: true };
const drafts = new WeakSet<object>();
/** Structural fixture validation is NOT proof that manual text was written by a human. */
export function validateManualDiscoveryDraftV1(input: unknown, scope: VerifiedProspectiveScopeV1): VerifiedManualDiscoveryDraftV1 {
  const s = requireProspectiveFixtureScopeV1(scope);
  const draft = strict(ManualDiscoveryDraftSchema, input);
  const { brief } = familyBinding(s, draft.familyId);
  if (draft.scopeSha256 !== contentDigest(s) || draft.briefSha256 !== contentDigest(brief)
    || draft.sourceBindingSha256 !== s.sourceBindingSha256) deny('draft_binding');
  unique(draft.records.map(r => r.recordId));
  for (const item of [...draft.records, ...draft.conflicts, ...draft.gaps]) {
    unique(item.sourceRefs.map(r => contentDigest(r)));
    for (const ref of item.sourceRefs) validateFamilySourceRefV1(s, draft.familyId, ref);
  }
  const admitted = deepFreeze(draft) as VerifiedManualDiscoveryDraftV1;
  drafts.add(admitted);
  return admitted;
}
export function buildBlindCorrectionViewV1(input: VerifiedManualDiscoveryDraftV1, anonymousIdInput: unknown) {
  if (typeof input !== 'object' || input === null || !drafts.has(input)) return deny('unverified_draft');
  const anonymousId = strict(IdSchema, anonymousIdInput);
  const records = input.records.map((r, i) => ({ recordId: `anonymous-${i + 1}`, text: r.text, handling: r.handling,
    sourceRefs: canonicalCopy(r.sourceRefs) }));
  const body = { format: 'blueprint-l1-blind-correction-fixture-view' as const, schemaVersion: 1 as const,
    ...FIXTURE_AUTHORITY, anonymousId, records, conflicts: canonicalCopy(input.conflicts), gaps: canonicalCopy(input.gaps) };
  // The original-to-anonymous map is committed, but never exposed in the blind view.
  return deepFreeze({ ...body, projectionSha256: contentDigest({ body,
    recordMap: input.records.map((r, i) => ({ originalId: r.recordId, anonymousId: records[i].recordId })) }) });
}
