import { z } from 'zod';
import { parseA1 } from './anchors';
import { canonicalCopy, canonicalJson, CanonicalJsonError, contentDigest } from './canonical';
import { deepFreeze, DISCOVERY_LIMITS, type DeepReadonly } from './limits';
import type { ScreenLabel } from './screening';

/**
 * Pure protocol layer for the L1 comparison. It has no I/O, no clock, no
 * provider, no key and no quality authority: every output is `contract_only`
 * and `mechanical_fixture_only`. Nothing here proves that a human exists,
 * that a blinding held, or that a reviewed preregistration was approved.
 * `start` is always `no_start`.
 */
export const CONTRACT_ONLY = 'contract_only' as const;
export const MECHANICAL_FIXTURE_ONLY = 'mechanical_fixture_only' as const;
export const FIXED_PAIR_SCREENING = 'fixed_pair_screening' as const;
export const FREE_MANUAL_DISCOVERY = 'free_manual_discovery' as const;

/** Local copy of the screening labels; a test asserts it equals the runtime SCREEN_LABELS. */
export const L1_SCREEN_LABELS = [
  'supports_text', 'contradicts_text', 'does_not_address', 'insufficient_context',
] as const satisfies readonly ScreenLabel[];
export type L1ScreenLabel = typeof L1_SCREEN_LABELS[number];

/** Fixed-pair screening arms. A human labelling frozen pairs is NOT free manual discovery. */
export const SCREENING_ARMS = ['manual_screen', 'llm_screen', 'kev_screen'] as const;
export type ScreeningArm = typeof SCREENING_ARMS[number];

export type RefusalCode =
  | 'invalid_input' | 'input_out_of_bounds' | 'duplicate_id' | 'dangling_ref' | 'anchor_kind_mismatch'
  | 'not_fixture_scope' | 'not_fixture_key' | 'wrong_component' | 'scope_too_large' | 'scope_mismatch'
  | 'presentation_arms_not_in_arms' | 'presentation_map_mismatch' | 'invalid_clock'
  | 'dangling_family' | 'dangling_pair' | 'family_mismatch' | 'family_set_mismatch' | 'incomplete_arm'
  | 'duplicate_record' | 'key_incomplete' | 'unknown_arm' | 'seal_missing' | 'seal_not_before_presentation'
  | 'role_conflict' | 'unknown_role';

const REFUSAL_CODES: ReadonlySet<string> = new Set<RefusalCode>([
  'invalid_input', 'input_out_of_bounds', 'duplicate_id', 'dangling_ref', 'anchor_kind_mismatch',
  'not_fixture_scope', 'not_fixture_key', 'wrong_component', 'scope_too_large', 'scope_mismatch',
  'presentation_arms_not_in_arms', 'presentation_map_mismatch', 'invalid_clock',
  'dangling_family', 'dangling_pair', 'family_mismatch', 'family_set_mismatch', 'incomplete_arm',
  'duplicate_record', 'key_incomplete', 'unknown_arm', 'seal_missing', 'seal_not_before_presentation',
  'role_conflict', 'unknown_role',
]);

export class ComparisonRefusal extends Error {
  constructor(readonly code: RefusalCode, readonly detail = '') {
    super(`L1 comparison refused: ${code}${detail === '' ? '' : ` (${detail})`}`);
    this.name = 'ComparisonRefusal';
  }
}

export function refuse(code: RefusalCode, detail = ''): never {
  throw new ComparisonRefusal(code, detail);
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Take a detached, bounded snapshot before schema parsing or inspecting caller fields. */
export function copyComparisonInput(input: unknown, invalidCode: RefusalCode = 'invalid_input'): unknown {
  try {
    return canonicalCopy(input);
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    if (error.code === 'too_large' || error.code === 'too_deep') return refuse('input_out_of_bounds', error.code);
    if (error.code === 'nonfinite_number' && invalidCode === 'invalid_input') {
      return refuse('input_out_of_bounds', error.code);
    }
    return refuse(invalidCode, error.code);
  }
}

export function parseStrict<S extends z.ZodType>(
  schema: S,
  input: unknown,
  inspect?: (snapshot: unknown) => void,
): z.output<S> {
  const snapshot = copyComparisonInput(input);
  inspect?.(snapshot);
  return parseSnapshot(schema, snapshot);
}

/** The first schema issue decides the code. Unknown keys name their own path. */
function parseSnapshot<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const keys = (issue as { keys?: unknown }).keys;
  const path = [...issue.path, ...(Array.isArray(keys) ? keys : [])].map(String).join('.');
  let code: RefusalCode = 'invalid_input';
  if (issue.code === 'custom' && REFUSAL_CODES.has(issue.message)) code = issue.message as RefusalCode;
  else if (issue.code === 'too_big') code = 'input_out_of_bounds';
  return refuse(code, path === '' ? issue.message : path);
}

/** Every time value is an explicit caller-supplied non-negative safe integer; nothing reads a clock. */
export function requireClock(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return refuse('invalid_clock');
  return value;
}

const ClockSchema = z.number().refine(value => Number.isSafeInteger(value) && value >= 0, { message: 'invalid_clock' });

export const ShaSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const IdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const PairIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const SourceIdSchema = z.string().regex(/^s(0[1-9]|1[0-2])$/);
export const ArmSchema = z.enum(SCREENING_ARMS);

/** Array length is checked before any element is parsed, so an oversize input never walks its elements. */
export function bounded<T extends z.ZodType>(item: T, max: number, min = 0) {
  return z.array(z.unknown()).min(min).max(max).pipe(z.array(item));
}

/** Canonical digest, with an over-cap value mapped to a stable refusal. */
export function digestOrRefuse(value: unknown): string {
  try {
    return contentDigest(value);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return refuse(error.code === 'too_large' ? 'scope_too_large' : 'invalid_input', error.code);
    throw error;
  }
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const L = DISCOVERY_LIMITS;
const S = L.structural;
const MAX_FAMILIES_PER_PACKET = 120;
const MAX_PAIRS_PER_PACKET = 120;
const MAX_PACKETS = 32;

// ---------------------------------------------------------------- scope

/** Zod 4 runs refinements after continuable issues; every cross-field check here runs only on a clean payload. */
const whenClean = { when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0 };

export const SCOPE_FORMAT = 'blueprint-l1-comparison-fixture-scope' as const;
export const MINIMUM_DESCRIPTOR_FORMAT = 'blueprint-l1-comparison-minimum-descriptor' as const;

const FamilySchema = z.strictObject({ familyId: IdSchema, pairIds: bounded(PairIdSchema, MAX_PAIRS_PER_PACKET, 1) });
const PacketSchema = z.strictObject({ packetId: IdSchema, families: bounded(FamilySchema, MAX_FAMILIES_PER_PACKET, 1) });

const FixtureScopeSchema = z.strictObject({
  format: z.literal(SCOPE_FORMAT),
  schemaVersion: z.literal(1),
  corpus: z.strictObject({ packets: bounded(PacketSchema, MAX_PACKETS, 1) }),
  arms: bounded(ArmSchema, SCREENING_ARMS.length, 2),
  presentationArms: bounded(ArmSchema, SCREENING_ARMS.length, 1),
  orderSeedSha256: ShaSchema,
  roles: z.strictObject({ operator: z.literal('M1'), reviewers: z.tuple([z.literal('R1'), z.literal('R2')]) }),
  rubricSha256: ShaSchema,
  presentationMapSha256: ShaSchema,
  timingSchemaVersion: z.literal(1),
  preregistrationSha256: ShaSchema.nullable(),
}).superRefine((scope, ctx) => {
  const add = (code: RefusalCode, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message: code, path });
  const packetIds = new Set<string>();
  const familyIds = new Set<string>();
  const pairIds = new Set<string>();
  scope.corpus.packets.forEach((packet, packetIndex) => {
    if (packetIds.has(packet.packetId)) add('duplicate_id', ['corpus', 'packets', packetIndex, 'packetId']);
    packetIds.add(packet.packetId);
    let pairTotal = 0;
    packet.families.forEach((family, familyIndex) => {
      if (familyIds.has(family.familyId)) add('duplicate_id', ['corpus', 'packets', packetIndex, 'families', familyIndex, 'familyId']);
      familyIds.add(family.familyId);
      family.pairIds.forEach(pairId => {
        if (pairIds.has(pairId)) add('duplicate_id', ['corpus', 'packets', packetIndex, 'families', familyIndex, 'pairIds']);
        pairIds.add(pairId);
      });
      pairTotal += family.pairIds.length;
    });
    if (pairTotal > MAX_PAIRS_PER_PACKET) add('input_out_of_bounds', ['corpus', 'packets', packetIndex]);
  });
  if (new Set(scope.arms).size !== scope.arms.length) add('duplicate_id', ['arms']);
  if (new Set(scope.presentationArms).size !== scope.presentationArms.length) add('duplicate_id', ['presentationArms']);
  if (scope.presentationArms.some(arm => !scope.arms.includes(arm))) add('presentation_arms_not_in_arms', ['presentationArms']);
}, whenClean);
export type FixtureScopeV1 = z.output<typeof FixtureScopeSchema>;

const MinimumDescriptorSchema = z.strictObject({
  format: z.literal(MINIMUM_DESCRIPTOR_FORMAT),
  minPairs: z.literal(120),
  minFamilies: z.literal(30),
  minPackets: z.literal(12),
  minHeldOutFamilies: z.literal(10),
  minHeldOutPackets: z.literal(4),
});
export type MinimumDescriptorV1 = z.output<typeof MinimumDescriptorSchema>;

/** Counts only: no ids and no holdout content. Operational APIs refuse it as a scope. */
export function parseMinimumDescriptor(input: unknown): MinimumDescriptorV1 {
  return parseStrict(MinimumDescriptorSchema, input);
}

export interface ScopeIndex {
  /** pairId to its family and packet. */
  readonly pairs: ReadonlyMap<string, { readonly familyId: string; readonly packetId: string }>;
  /** familyId to its packet. */
  readonly families: ReadonlyMap<string, string>;
  /** Sorted family ids. */
  readonly familyOrder: readonly string[];
}

export interface ParsedScope {
  readonly scope: DeepReadonly<FixtureScopeV1>;
  readonly scopeSha256: string;
  readonly index: ScopeIndex;
  readonly qualityEvidence: typeof CONTRACT_ONLY;
  readonly authenticity: typeof MECHANICAL_FIXTURE_ONLY;
}

const armRank = (arm: ScreeningArm): number => SCREENING_ARMS.indexOf(arm);

function normalizeScope(scope: FixtureScopeV1): FixtureScopeV1 {
  return {
    ...scope,
    corpus: {
      packets: scope.corpus.packets
        .map(packet => ({
          packetId: packet.packetId,
          families: packet.families
            .map(family => ({ familyId: family.familyId, pairIds: [...family.pairIds].sort(byText) }))
            .sort((a, b) => byText(a.familyId, b.familyId)),
        }))
        .sort((a, b) => byText(a.packetId, b.packetId)),
    },
    arms: [...scope.arms].sort((a, b) => armRank(a) - armRank(b)),
    presentationArms: [...scope.presentationArms].sort((a, b) => armRank(a) - armRank(b)),
  };
}

/** Strictly parse a fixture scope. Refuses the minimum descriptor and any free-discovery arm. */
export function parseScope(scopeInput: unknown): ParsedScope {
  const input = copyComparisonInput(scopeInput);
  if (isRecord(input)) {
    if (typeof input.format === 'string' && input.format !== SCOPE_FORMAT) return refuse('not_fixture_scope', input.format);
    for (const key of ['arms', 'presentationArms']) {
      const list = input[key];
      if (Array.isArray(list) && list.length <= SCREENING_ARMS.length
        && list.some(arm => arm === FREE_MANUAL_DISCOVERY || arm === 'manual')) {
        return refuse('wrong_component', key);
      }
    }
  }
  const scope = normalizeScope(parseSnapshot(FixtureScopeSchema, input));
  const pairs = new Map<string, { familyId: string; packetId: string }>();
  const families = new Map<string, string>();
  for (const packet of scope.corpus.packets) {
    for (const family of packet.families) {
      families.set(family.familyId, packet.packetId);
      for (const pairId of family.pairIds) pairs.set(pairId, { familyId: family.familyId, packetId: packet.packetId });
    }
  }
  return {
    scope: deepFreeze(scope),
    scopeSha256: digestOrRefuse(scope),
    index: { pairs, families, familyOrder: [...families.keys()].sort(byText) },
    qualityEvidence: CONTRACT_ONLY,
    authenticity: MECHANICAL_FIXTURE_ONLY,
  };
}

/** Counts of the scoped fixture. There is deliberately no meets-minimum boolean. */
export function describeScopeCounts(input: unknown): {
  packets: number; families: number; pairs: number; heldOutPackets: 0; heldOutFamilies: 0;
} {
  const { index, scope } = parseScope(input);
  return {
    packets: scope.corpus.packets.length,
    families: index.families.size,
    pairs: index.pairs.size,
    heldOutPackets: 0,
    heldOutFamilies: 0,
  };
}

/** Always `no_start`. A non-null preregistration digest is mechanical-fixture-only, never proof of a review. */
export function decideStart(input: unknown): {
  start: 'no_start'; reason: 'no_preregistration' | 'mechanical_fixture_only_preregistration'; authenticity: typeof MECHANICAL_FIXTURE_ONLY;
} {
  const { scope } = parseScope(input);
  return {
    start: 'no_start',
    reason: scope.preregistrationSha256 === null ? 'no_preregistration' : 'mechanical_fixture_only_preregistration',
    authenticity: MECHANICAL_FIXTURE_ONLY,
  };
}

// ---------------------------------------------------------------- local anchor DTO

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const A1Schema = z.string().max(16).refine(address => parseA1(address) !== null, { message: 'invalid_a1_address' });
const emptyOrReversed = { message: 'empty_or_reversed_range' };

const TextAnchorDto = z.strictObject({
  kind: z.literal('text'), start: int(0, L.text.maxCharsPerFile), end: int(0, L.text.maxCharsPerFile),
}).refine(anchor => anchor.start < anchor.end, emptyOrReversed);
const PdfAnchorDto = z.strictObject({
  kind: z.literal('pdf'), page: int(1, L.pdf.maxPages), firstRun: int(1, S.maxPdfRunsPerExtraction), lastRun: int(1, S.maxPdfRunsPerExtraction),
}).refine(anchor => anchor.firstRun <= anchor.lastRun, emptyOrReversed);
const DocxAnchorDto = z.strictObject({
  kind: z.literal('docx'), block: int(1, S.maxPassagesPerExtraction),
  row: int(1, S.maxPassagesPerExtraction).nullable(), cell: int(1, S.maxPassagesPerExtraction).nullable(),
}).refine(anchor => (anchor.row === null) === (anchor.cell === null), { message: 'docx_row_cell_mismatch' });
const CsvAnchorDto = z.strictObject({
  kind: z.literal('csv'), row: int(1, L.spreadsheet.maxRowsPerSheet),
  firstColumn: int(1, L.spreadsheet.maxColumns), lastColumn: int(1, L.spreadsheet.maxColumns),
}).refine(anchor => anchor.firstColumn <= anchor.lastColumn, emptyOrReversed);
const XlsxAnchorDto = z.strictObject({
  kind: z.literal('xlsx'), sheet: int(1, L.spreadsheet.maxSheets), firstCell: A1Schema, lastCell: A1Schema,
}).refine(anchor => {
  const first = parseA1(anchor.firstCell);
  const last = parseA1(anchor.lastCell);
  return first !== null && last !== null && first.row <= last.row && first.column <= last.column;
}, emptyOrReversed);

/** Local anchor DTO mirroring the contract anchors. It resolves nothing and makes no packet claim. */
export const ComparisonAnchorSchema = z.discriminatedUnion('kind', [
  TextAnchorDto, PdfAnchorDto, DocxAnchorDto, CsvAnchorDto, XlsxAnchorDto,
]).refine(anchor => Buffer.byteLength(canonicalJson(anchor), 'utf8') <= L.anchor.maxJsonBytes, { message: 'anchor_too_large' });

// ---------------------------------------------------------------- manual raw packet

const FORMAT_ANCHOR_KIND = { txt: 'text', md: 'text', csv: 'csv', pdf: 'pdf', docx: 'docx', xlsx: 'xlsx' } as const;
const LabelText = z.string().min(1).max(S.maxLabelChars);

const RawPassageSchema = z.strictObject({
  passageId: PairIdSchema,
  anchor: ComparisonAnchorSchema,
  text: z.string().min(1).max(L.text.maxPassageChars),
  contextPassageIds: bounded(PairIdSchema, S.maxContextPassages),
});
const RawInventorySchema = z.strictObject({
  sheets: bounded(LabelText, L.spreadsheet.maxSheets),
  hiddenSheets: bounded(int(1, L.spreadsheet.maxSheets), L.spreadsheet.maxSheets),
  pages: int(0, L.pdf.maxPages).nullable(),
});
const RawSourceSchema = z.strictObject({
  sourceId: SourceIdSchema,
  sourceFormat: z.enum(['txt', 'md', 'csv', 'pdf', 'docx', 'xlsx']),
  inventory: RawInventorySchema,
  passages: bounded(RawPassageSchema, S.maxPassagesPerExtraction),
});

/**
 * Raw fixture subset for a manual reader: sources, anchors, passage text and
 * inventory, nothing else. It is an explicit allowlist (every key strict), not
 * a validated or authenticated discovery packet, and it never claims that any
 * byte was verified. Passage text is raw data and is never keyword-scanned.
 */
export const ManualRawPacketSchema = z.strictObject({
  format: z.literal('blueprint-l1-comparison-manual-raw'),
  schemaVersion: z.literal(1),
  packetId: IdSchema,
  sources: bounded(RawSourceSchema, L.packet.maxSources, 1),
}).superRefine((packet, ctx) => {
  const add = (code: RefusalCode, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message: code, path });
  const sourceIds = new Set<string>();
  let packetChars = 0;
  packet.sources.forEach((source, sourceIndex) => {
    if (sourceIds.has(source.sourceId)) add('duplicate_id', ['sources', sourceIndex, 'sourceId']);
    sourceIds.add(source.sourceId);
    const passageIds = new Set<string>();
    let sourceChars = 0;
    source.passages.forEach((passage, passageIndex) => {
      if (passageIds.has(passage.passageId)) add('duplicate_id', ['sources', sourceIndex, 'passages', passageIndex, 'passageId']);
      passageIds.add(passage.passageId);
      if (passage.anchor.kind !== FORMAT_ANCHOR_KIND[source.sourceFormat]) {
        add('anchor_kind_mismatch', ['sources', sourceIndex, 'passages', passageIndex, 'anchor']);
      }
      sourceChars += passage.text.length;
    });
    source.passages.forEach((passage, passageIndex) => {
      if (passage.contextPassageIds.some(id => id === passage.passageId || !passageIds.has(id))) {
        add('dangling_ref', ['sources', sourceIndex, 'passages', passageIndex, 'contextPassageIds']);
      }
    });
    if (sourceChars > L.text.maxCharsPerFile) add('input_out_of_bounds', ['sources', sourceIndex, 'passages']);
    const { hiddenSheets, sheets } = source.inventory;
    if (new Set(hiddenSheets).size !== hiddenSheets.length || hiddenSheets.some(sheet => sheet > sheets.length)) {
      add('invalid_input', ['sources', sourceIndex, 'inventory', 'hiddenSheets']);
    }
    packetChars += sourceChars;
  });
  if (packetChars > L.text.maxCharsPerPacket) add('input_out_of_bounds', ['sources']);
}, whenClean);
export type ManualRawPacketV1 = z.output<typeof ManualRawPacketSchema>;

/** The manual reader's view: the raw fixture subset, frozen, equal to its input. */
export function buildManualPacket(input: unknown): DeepReadonly<ManualRawPacketV1> {
  return deepFreeze(parseStrict(ManualRawPacketSchema, input));
}

// ---------------------------------------------------------------- manual draft and seal

const DraftSourceRefSchema = z.strictObject({ sourceId: SourceIdSchema, passageId: PairIdSchema });
const DraftRecordSchema = z.strictObject({
  recordId: IdSchema,
  text: z.string().min(1).max(L.proposals.maxTextChars),
  sourceRefs: bounded(DraftSourceRefSchema, L.proposals.maxSourceRefsPerProposal, 1),
});
/** Human-authored records only: bounded text and source refs, no model fields. */
export const ManualDraftSchema = z.strictObject({
  format: z.literal('blueprint-l1-comparison-manual-draft'),
  schemaVersion: z.literal(1),
  records: bounded(DraftRecordSchema, L.proposals.maxProposals),
});

export const ManualSealSchema = z.strictObject({
  format: z.literal('blueprint-l1-comparison-manual-seal'),
  schemaVersion: z.literal(1),
  component: z.literal(FREE_MANUAL_DISCOVERY),
  scopeSha256: ShaSchema,
  familyId: IdSchema,
  draftSha256: ShaSchema,
  startedAtMs: ClockSchema,
  endedAtMs: ClockSchema,
  sealedAtMs: ClockSchema,
  operator: z.literal('M1'),
  authenticity: z.literal(MECHANICAL_FIXTURE_ONLY),
  qualityEvidence: z.literal(CONTRACT_ONLY),
}).refine(
  seal => seal.startedAtMs <= seal.endedAtMs && seal.endedAtMs <= seal.sealedAtMs,
  { message: 'invalid_clock', path: ['sealedAtMs'], ...whenClean },
);
export type ManualSealV1 = z.output<typeof ManualSealSchema>;

/** Seal a human draft for one family. The clock values are explicit, ordered integers. */
export function sealManualDraft(
  scopeInput: unknown, packetInput: unknown, familyId: unknown, draftInput: unknown, clockInput: unknown,
): DeepReadonly<ManualSealV1> {
  const parsed = parseScope(scopeInput);
  const packetId = typeof familyId === 'string' ? parsed.index.families.get(familyId) : undefined;
  if (typeof familyId !== 'string' || packetId === undefined) return refuse('dangling_family');
  const packet = buildManualPacket(packetInput);
  if (packet.packetId !== packetId) return refuse('family_mismatch', 'packetId');
  const draft = parseStrict(ManualDraftSchema, draftInput);
  const passagesBySource = new Map(packet.sources.map(source => [source.sourceId, new Set(source.passages.map(passage => passage.passageId))]));
  const recordIds = new Set<string>();
  for (const record of draft.records) {
    if (recordIds.has(record.recordId)) return refuse('duplicate_id', record.recordId);
    recordIds.add(record.recordId);
    for (const ref of record.sourceRefs) {
      if (!passagesBySource.get(ref.sourceId)?.has(ref.passageId)) return refuse('dangling_ref', `${ref.sourceId}/${ref.passageId}`);
    }
  }
  const clock = copyComparisonInput(clockInput, 'invalid_clock');
  if (!isRecord(clock)) return refuse('invalid_clock');
  const startedAtMs = requireClock(clock.startedAtMs);
  const endedAtMs = requireClock(clock.endedAtMs);
  const sealedAtMs = requireClock(clock.sealedAtMs);
  if (endedAtMs < startedAtMs || sealedAtMs < endedAtMs) return refuse('invalid_clock', 'order');
  return deepFreeze({
    format: 'blueprint-l1-comparison-manual-seal' as const,
    schemaVersion: 1 as const,
    component: FREE_MANUAL_DISCOVERY,
    scopeSha256: parsed.scopeSha256,
    familyId,
    draftSha256: digestOrRefuse(draft),
    startedAtMs,
    endedAtMs,
    sealedAtMs,
    operator: 'M1' as const,
    authenticity: MECHANICAL_FIXTURE_ONLY,
    qualityEvidence: CONTRACT_ONLY,
  });
}

// ---------------------------------------------------------------- presentation

export interface PresentationMapEntry {
  readonly familyId: string;
  readonly arm: ScreeningArm;
  readonly presentationId: string;
}

function derivePresentationMap(parsed: ParsedScope): PresentationMapEntry[] {
  const { scope, index } = parsed;
  const bindingSha256 = digestOrRefuse({
    corpus: scope.corpus, arms: scope.arms, presentationArms: scope.presentationArms,
    orderSeedSha256: scope.orderSeedSha256, roles: scope.roles, rubricSha256: scope.rubricSha256,
    timingSchemaVersion: scope.timingSchemaVersion,
  });
  const entries: PresentationMapEntry[] = [];
  for (const familyId of index.familyOrder) {
    for (const arm of scope.presentationArms) {
      entries.push({
        familyId, arm,
        presentationId: digestOrRefuse({ bindingSha256, familyId, arm, seed: scope.orderSeedSha256 }),
      });
    }
  }
  return entries;
}

/** The digest a scope must carry in `presentationMapSha256`, for the map derived from its own bindings. */
export function presentationMapSha256For(scopeInput: unknown): string {
  return digestOrRefuse(derivePresentationMap(parseScope(scopeInput)));
}

export interface ReviewerPresentationV1 {
  readonly format: 'blueprint-l1-comparison-reviewer-presentation';
  readonly schemaVersion: 1;
  readonly scopeSha256: string;
  readonly familyId: string;
  readonly packetId: string;
  readonly reviewerRole: string;
  readonly createdAtMs: number;
  readonly items: readonly { readonly presentationId: string }[];
  readonly assignmentMapSha256: string;
  readonly authenticity: typeof MECHANICAL_FIXTURE_ONLY;
  readonly qualityEvidence: typeof CONTRACT_ONLY;
}

export interface PresentationAssignmentV1 {
  readonly format: 'blueprint-l1-comparison-presentation-assignment';
  readonly schemaVersion: 1;
  readonly scopeSha256: string;
  readonly familyId: string;
  readonly entries: readonly { readonly presentationId: string; readonly arm: ScreeningArm }[];
}

/**
 * Build the reviewer's opaque view for one family. Refuses unless a manual seal
 * for that family exists in the same scope and was sealed strictly before the
 * presentation. The reviewer view carries opaque ids only; the assignment of
 * ids to arms is returned separately and only its digest enters the view.
 */
export function buildAssistedPresentation(
  scopeInput: unknown, sealsInput: unknown, familyId: unknown, optionsInput: unknown,
): { presentation: DeepReadonly<ReviewerPresentationV1>; armMap: DeepReadonly<PresentationAssignmentV1> } {
  const parsed = parseScope(scopeInput);
  const packetId = typeof familyId === 'string' ? parsed.index.families.get(familyId) : undefined;
  if (typeof familyId !== 'string' || packetId === undefined) return refuse('dangling_family');
  const map = derivePresentationMap(parsed);
  if (digestOrRefuse(map) !== parsed.scope.presentationMapSha256) return refuse('presentation_map_mismatch');
  const options = copyComparisonInput(optionsInput);
  if (!isRecord(options)) return refuse('invalid_input', 'options');
  const createdAtMs = requireClock(options.createdAtMs);
  const reviewerRole = options.reviewerRole;
  if (typeof reviewerRole !== 'string') return refuse('invalid_input', 'reviewerRole');
  if (reviewerRole === parsed.scope.roles.operator) return refuse('role_conflict');
  if (!(parsed.scope.roles.reviewers as readonly string[]).includes(reviewerRole)) return refuse('unknown_role');

  const sealList = copyComparisonInput(sealsInput);
  if (!Array.isArray(sealList)) return refuse('invalid_input', 'seals');
  if (sealList.length > MAX_PACKETS * MAX_FAMILIES_PER_PACKET) return refuse('input_out_of_bounds', 'seals');
  for (const item of sealList) {
    if (isRecord(item) && (item.component === FIXED_PAIR_SCREENING
      || (typeof item.format === 'string' && item.format.includes('screening-records')))) {
      return refuse('wrong_component');
    }
  }
  const sealsByFamily = new Map<string, ManualSealV1>();
  for (const item of sealList) {
    const seal = parseSnapshot(ManualSealSchema, item);
    if (seal.scopeSha256 !== parsed.scopeSha256) return refuse('scope_mismatch');
    if (!parsed.index.families.has(seal.familyId)) return refuse('dangling_family', seal.familyId);
    if (sealsByFamily.has(seal.familyId)) return refuse('duplicate_record', seal.familyId);
    sealsByFamily.set(seal.familyId, seal);
  }
  const seal = sealsByFamily.get(familyId);
  if (seal === undefined) return refuse('seal_missing');
  if (seal.sealedAtMs >= createdAtMs) return refuse('seal_not_before_presentation');

  const entries = map
    .filter(entry => entry.familyId === familyId)
    .map(entry => ({ presentationId: entry.presentationId, arm: entry.arm }))
    .sort((a, b) => byText(a.presentationId, b.presentationId));
  return {
    presentation: deepFreeze({
      format: 'blueprint-l1-comparison-reviewer-presentation' as const,
      schemaVersion: 1 as const,
      scopeSha256: parsed.scopeSha256,
      familyId,
      packetId,
      reviewerRole,
      createdAtMs,
      items: entries.map(entry => ({ presentationId: entry.presentationId })),
      assignmentMapSha256: digestOrRefuse(entries),
      authenticity: MECHANICAL_FIXTURE_ONLY,
      qualityEvidence: CONTRACT_ONLY,
    }),
    armMap: deepFreeze({
      format: 'blueprint-l1-comparison-presentation-assignment' as const,
      schemaVersion: 1 as const,
      scopeSha256: parsed.scopeSha256,
      familyId,
      entries,
    }),
  };
}

// ---------------------------------------------------------------- schedule

export interface ScheduleV1 {
  readonly format: 'blueprint-l1-comparison-schedule';
  readonly schemaVersion: 1;
  readonly component: typeof FIXED_PAIR_SCREENING;
  readonly scopeSha256: string;
  readonly orders: readonly { readonly familyId: string; readonly packetId: string; readonly order: readonly ScreeningArm[] }[];
  readonly orderCounts: readonly { readonly order: readonly ScreeningArm[]; readonly count: number }[];
  /** max count minus min count across every possible order, including unused ones. */
  readonly imbalance: number;
  /** arm to how many families placed it at each position. */
  readonly armPositionCounts: Readonly<Record<string, readonly number[]>>;
  /** ordered adjacent arm transitions, for carryover. */
  readonly carryoverPairs: readonly { readonly from: ScreeningArm; readonly to: ScreeningArm; readonly count: number }[];
  readonly qualityEvidence: typeof CONTRACT_ONLY;
  readonly authenticity: typeof MECHANICAL_FIXTURE_ONLY;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  items.forEach((item, at) => {
    const rest = [...items.slice(0, at), ...items.slice(at + 1)];
    for (const tail of permutations(rest)) out.push([item, ...tail]);
  });
  return out;
}

/** Deterministic counterbalanced arm orders: seeded family order, cycling the permutations of the scope arms. */
export function scheduleFamilies(scopeInput: unknown): DeepReadonly<ScheduleV1> {
  const parsed = parseScope(scopeInput);
  const { scope, index } = parsed;
  const keyed = index.familyOrder.map(familyId => ({ familyId, key: digestOrRefuse({ orderSeedSha256: scope.orderSeedSha256, familyId }) }));
  keyed.sort((a, b) => byText(a.key, b.key) || byText(a.familyId, b.familyId));
  const orders = permutations<ScreeningArm>(scope.arms);
  const counts = orders.map(() => 0);
  const positions: Record<string, number[]> = {};
  for (const arm of scope.arms) positions[arm] = scope.arms.map(() => 0);
  const transitions = new Map<string, number>();
  const placed = keyed.map(({ familyId }, rank) => {
    const at = rank % orders.length;
    const order = orders[at];
    counts[at] += 1;
    order.forEach((arm, position) => {
      positions[arm][position] += 1;
      const next = order[position + 1];
      if (next !== undefined) transitions.set(`${arm}>${next}`, (transitions.get(`${arm}>${next}`) ?? 0) + 1);
    });
    return { familyId, packetId: index.families.get(familyId) as string, order };
  });
  const carryoverPairs = scope.arms.flatMap(from => scope.arms
    .filter(to => to !== from)
    .map(to => ({ from, to, count: transitions.get(`${from}>${to}`) ?? 0 })));
  return deepFreeze({
    format: 'blueprint-l1-comparison-schedule' as const,
    schemaVersion: 1 as const,
    component: FIXED_PAIR_SCREENING,
    scopeSha256: parsed.scopeSha256,
    orders: placed,
    orderCounts: orders.map((order, at) => ({ order, count: counts[at] })),
    imbalance: Math.max(...counts) - Math.min(...counts),
    armPositionCounts: positions,
    carryoverPairs,
    qualityEvidence: CONTRACT_ONLY,
    authenticity: MECHANICAL_FIXTURE_ONLY,
  });
}
