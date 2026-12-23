import { z } from 'zod';
import {
  anchorKindFor,
  createAnchorResolver,
  formatA1,
  formatR1C1,
  parseA1,
  type AnchorFailure,
  type AnchorResolver,
  type HeaderContext,
} from './anchors';
import { CanonicalJsonError, canonicalJson, canonicalJsonByteLength, contentDigest, sha256Hex } from './canonical';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION, deepFreeze, type DeepReadonly } from './limits';

/**
 * Strict wire contracts for discovery packets (specification section 4).
 * Every external value enters through these schemas: unknown keys are
 * rejected, arrays are length-checked before any element is parsed, and a
 * packet is accepted only when each extraction digest and passage anchor
 * checks out against the actual extraction data.
 */
const L = DISCOVERY_LIMITS;
const S = DISCOVERY_LIMITS.structural;

const int = (min: number, max: number) => z.number().int().min(min).max(max);

/** Length check first, so an oversize array yields one issue instead of one per element. */
export function boundedArray<T extends z.ZodType>(item: T, max: number, min = 0) {
  return z.array(z.unknown()).min(min).max(max).pipe(z.array(item));
}

/**
 * Zod 4 still runs refinements after continuable issues (an oversize array,
 * an unknown key). Every refinement here reads cross-field or hashes data, so
 * it runs only on a payload that has no issues at all.
 */
export const whenClean = { when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0 };

const printable = (text: string) => [...text].every(character => {
  const code = character.codePointAt(0) ?? 0;
  return code > 31 && code !== 127;
});
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const LabelSchema = z.string().min(1).max(S.maxLabelChars).refine(printable, { ...whenClean, message: 'control_character' });
const VersionSchema = z.string().max(S.maxVersionChars).refine(printable, { ...whenClean, message: 'control_character' });
const FixtureIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const SourceIdSchema = z.string().regex(/^s(0[1-9]|1[0-2])$/);
const PassageIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const A1Schema = z.string().max(16).refine(address => parseA1(address) !== null, { ...whenClean, message: 'invalid_a1_address' });
const CellTextSchema = z.string().max(L.text.maxCellChars).nullable();

export const SourceFormatSchema = z.enum(['txt', 'md', 'csv', 'pdf', 'docx', 'xlsx', 'xml']);
export const GapCodeSchema = z.enum([
  'unsupported_format', 'encrypted', 'invalid_encoding', 'corrupt',
  'resource_limit', 'needs_transcription', 'layout_uncertain',
  'hidden_content_excluded', 'formula_not_evaluated', 'unsupported_content',
  'display_unavailable',
]);

const TextAnchorSchema = z.strictObject({
  kind: z.literal('text'),
  start: int(0, L.text.maxCharsPerFile),
  end: int(0, L.text.maxCharsPerFile),
}).refine(anchor => anchor.start < anchor.end, { ...whenClean, message: 'empty_or_reversed_range' });

const PdfAnchorSchema = z.strictObject({
  kind: z.literal('pdf'),
  page: int(1, L.pdf.maxPages),
  firstRun: int(1, S.maxPdfRunsPerExtraction),
  lastRun: int(1, S.maxPdfRunsPerExtraction),
}).refine(anchor => anchor.firstRun <= anchor.lastRun, { ...whenClean, message: 'empty_or_reversed_range' });

const DocxAnchorSchema = z.strictObject({
  kind: z.literal('docx'),
  block: int(1, S.maxPassagesPerExtraction),
  row: int(1, S.maxPassagesPerExtraction).nullable(),
  cell: int(1, S.maxPassagesPerExtraction).nullable(),
}).refine(anchor => (anchor.row === null) === (anchor.cell === null), { ...whenClean, message: 'docx_row_cell_mismatch' });

const CsvAnchorSchema = z.strictObject({
  kind: z.literal('csv'),
  row: int(1, L.spreadsheet.maxRowsPerSheet),
  firstColumn: int(1, L.spreadsheet.maxColumns),
  lastColumn: int(1, L.spreadsheet.maxColumns),
}).refine(anchor => anchor.firstColumn <= anchor.lastColumn, { ...whenClean, message: 'empty_or_reversed_range' });

const XlsxAnchorSchema = z.strictObject({
  kind: z.literal('xlsx'),
  sheet: int(1, L.spreadsheet.maxSheets),
  firstCell: A1Schema,
  lastCell: A1Schema,
}).refine(anchor => {
  const first = parseA1(anchor.firstCell);
  const last = parseA1(anchor.lastCell);
  return first !== null && last !== null && first.row <= last.row && first.column <= last.column;
}, { ...whenClean, message: 'empty_or_reversed_range' });

const XmlAnchorSchema = z.strictObject({
  kind: z.literal('xml'),
  ordinal: int(1, L.xml.maxNodes),
  start: int(0, L.text.maxCharsPerFile),
  end: int(0, L.text.maxCharsPerFile),
}).refine(anchor => anchor.start < anchor.end, { ...whenClean, message: 'empty_or_reversed_range' });

export type XmlAnchor = z.infer<typeof XmlAnchorSchema>;

export const AnchorSchema = z.discriminatedUnion('kind', [
  TextAnchorSchema, PdfAnchorSchema, DocxAnchorSchema, CsvAnchorSchema, XlsxAnchorSchema, XmlAnchorSchema,
]).refine(anchor => Buffer.byteLength(canonicalJson(anchor), 'utf8') <= L.anchor.maxJsonBytes, { ...whenClean, message: 'anchor_too_large' });

export const SourceRefSchema = z.strictObject({
  sourceId: SourceIdSchema,
  originalSha256: Sha256Schema,
  extractionSha256: Sha256Schema,
  anchor: AnchorSchema,
});

export const PassageSchema = z.strictObject({
  passageId: PassageIdSchema,
  anchor: AnchorSchema,
  text: z.string().min(1).max(L.text.maxPassageChars),
  contextPassageIds: boundedArray(PassageIdSchema, S.maxContextPassages),
  eligibleForScreening: z.boolean(),
  xmlDisplayPath: z.string().min(1).max(L.xml.maxDisplayPathChars).refine(printable, { ...whenClean, message: 'control_character' }).optional(),
}).refine(passage => passage.xmlDisplayPath === undefined || passage.anchor.kind === 'xml',
  { ...whenClean, path: ['xmlDisplayPath'], message: 'xml_display_path_not_applicable' });

export const ExtractionGapSchema = z.strictObject({
  code: GapCodeSchema,
  anchor: AnchorSchema.nullable(),
  detail: z.string().max(S.maxGapDetailChars),
});

export const ExtractedCellSchema = z.strictObject({
  sheet: int(1, L.spreadsheet.maxSheets),
  row: int(1, L.spreadsheet.maxRowsPerSheet),
  column: int(1, L.spreadsheet.maxColumns),
  address: z.string().max(16),
  rawType: z.string().min(1).max(32),
  rawValue: CellTextSchema,
  text: CellTextSchema,
  displayText: CellTextSchema,
  styleIndex: int(0, 65_535).nullable(),
  numberFormat: z.string().max(L.text.maxFormatNameChars).nullable(),
  formula: CellTextSchema,
  formulaKind: z.enum(['none', 'plain', 'shared', 'array', 'unsupported']),
  formulaMaster: A1Schema.nullable(),
  cachedValue: CellTextSchema,
  dateSystem: z.enum(['1900', '1904']).nullable(),
  hidden: z.boolean(),
  mergedMaster: A1Schema.nullable(),
  eligibleForScreening: z.boolean(),
}).superRefine((cell, ctx) => {
  if ((cell.formulaKind === 'none') !== (cell.formula === null)
    || (cell.formulaMaster !== null && cell.formulaKind !== 'shared')) {
    ctx.addIssue({ code: 'custom', message: 'formula_kind_mismatch', path: ['formulaKind'] });
  }
  if (cell.eligibleForScreening && (cell.hidden || cell.text === null)) {
    ctx.addIssue({ code: 'custom', message: 'hidden_cell_eligible', path: ['eligibleForScreening'] });
  }
  if (cell.mergedMaster !== null && cell.mergedMaster === cell.address) {
    ctx.addIssue({ code: 'custom', message: 'merged_master_self', path: ['mergedMaster'] });
  }
}, whenClean);

export const PdfRunSchema = z.strictObject({
  page: int(1, L.pdf.maxPages),
  run: int(1, S.maxPdfRunsPerExtraction),
  text: z.string().max(L.text.maxPassageChars),
  transform: z.array(z.unknown()).length(6).pipe(z.array(z.number())),
  hasEOL: z.boolean(),
});

const InventorySchema = z.strictObject({
  sheets: boundedArray(LabelSchema, L.spreadsheet.maxSheets),
  hiddenSheets: boundedArray(int(1, L.spreadsheet.maxSheets), L.spreadsheet.maxSheets),
  pages: int(0, L.pdf.maxPages).nullable(),
});

type Issue = (path: (string | number)[], code: string) => void;
const reporter = (ctx: z.RefinementCtx): Issue => (path, code) => ctx.addIssue({ code: 'custom', message: code, path });

const ExtractionObjectSchema = z.strictObject({
  schemaVersion: z.literal(1),
  parserId: LabelSchema,
  parserVersion: VersionSchema,
  policyVersion: z.literal(DISCOVERY_POLICY_VERSION),
  passages: boundedArray(PassageSchema, S.maxPassagesPerExtraction),
  cells: boundedArray(ExtractedCellSchema, L.spreadsheet.maxNonemptyCellsPerWorkbook),
  pdfRuns: boundedArray(PdfRunSchema, S.maxPdfRunsPerExtraction),
  gaps: boundedArray(ExtractionGapSchema, S.maxGapsPerExtraction),
  inventory: InventorySchema,
});

export const ExtractionSchema = ExtractionObjectSchema.superRefine((extraction, ctx) => checkExtraction(extraction, reporter(ctx)), whenClean);

/*
 * Extracted-text budget (section 3: 500,000 UTF-16 code units per file,
 * 1,500,000 per packet). The charge covers every textual surface a parser
 * extracted: passage text, PDF run text, and each cell's raw, formatted,
 * display, formula and cached text. Text is charged once, not once per copy:
 * - a cell field that repeats another field of the same cell counts once;
 * - a PDF, CSV or XLSX passage whose text is exactly the quote application
 *   code cuts from the runs or cells it anchors is a view of text already
 *   charged. A TXT, MD or DOCX passage is the only copy of its text, and a
 *   passage that differs from its quote is new text; both are charged.
 * The passage layer alone must also fit, so one quote repeated across many
 * passages cannot multiply stored text:
 *   charge = max(all passage text, run and cell text + passages that are not exact copies).
 * Not charged: format names, sheet names, gap details and other metadata. Each
 * has its own field and count cap, and the packet has its serialized-size cap.
 */
const CELL_TEXT_FIELDS = ['rawValue', 'text', 'displayText', 'formula', 'cachedValue'] as const;

function cellTextChars(cell: z.output<typeof ExtractedCellSchema>): number {
  const counted: string[] = [];
  let chars = 0;
  for (const field of CELL_TEXT_FIELDS) {
    const value = cell[field];
    if (value !== null && !counted.includes(value)) {
      counted.push(value);
      chars += value.length;
    }
  }
  return chars;
}

/** Run and cell text of one extraction: the layer that PDF, CSV and XLSX passages quote. */
const surfaceTextChars = (extraction: z.output<typeof ExtractionObjectSchema>) =>
  extraction.pdfRuns.reduce((sum, run) => sum + run.text.length, 0)
  + extraction.cells.reduce((sum, cell) => sum + cellTextChars(cell), 0);

const passageTextChars = (extraction: z.output<typeof ExtractionObjectSchema>) =>
  extraction.passages.reduce((sum, passage) => sum + passage.text.length + (passage.xmlDisplayPath?.length ?? 0), 0);

/** Format-independent consistency of one extraction. */
function checkExtraction(extraction: z.output<typeof ExtractionObjectSchema>, issue: Issue): void {
  const ids = new Set<string>();
  let xmlOrdinal = 0;
  let xmlEnd = 0;
  extraction.passages.forEach((passage, index) => {
    if (ids.has(passage.passageId)) issue(['passages', index, 'passageId'], 'duplicate_passage_id');
    ids.add(passage.passageId);
    const { anchor, text } = passage;
    if (anchor.kind !== 'xml') return;
    const start = anchor.ordinal === xmlOrdinal ? xmlEnd : 0;
    if (anchor.ordinal < xmlOrdinal || anchor.start !== start) issue(['passages', index, 'anchor'], 'xml_passages_out_of_order');
    if (text.length !== anchor.end - anchor.start) issue(['passages', index, 'text'], 'xml_anchor_length_mismatch');
    if (isLowSurrogateAt(text, 0) || isHighSurrogateAt(text, text.length - 1)) issue(['passages', index, 'text'], 'surrogate_boundary');
    xmlOrdinal = anchor.ordinal;
    xmlEnd = anchor.end;
  });
  extraction.passages.forEach((passage, index) => {
    if (passage.contextPassageIds.some(id => id === passage.passageId || !ids.has(id))) {
      issue(['passages', index, 'contextPassageIds'], 'invalid_context_passage');
    }
  });
  // Each layer alone must fit; the full per-file charge needs the format (checkSource).
  if (passageTextChars(extraction) > L.text.maxCharsPerFile) issue(['passages'], 'file_text_limit_exceeded');
  if (surfaceTextChars(extraction) > L.text.maxCharsPerFile) issue([], 'file_text_limit_exceeded');

  const cellKeys = new Set<string>();
  const hiddenSheets = new Set(extraction.inventory.hiddenSheets);
  extraction.cells.forEach((cell, index) => {
    const key = `${cell.sheet}:${cell.row}:${cell.column}`;
    if (cellKeys.has(key)) issue(['cells', index], 'duplicate_cell');
    cellKeys.add(key);
    if (cell.eligibleForScreening && hiddenSheets.has(cell.sheet)) issue(['cells', index, 'eligibleForScreening'], 'hidden_cell_eligible');
  });

  if (hiddenSheets.size !== extraction.inventory.hiddenSheets.length
    || extraction.inventory.hiddenSheets.some(sheet => sheet > extraction.inventory.sheets.length)) {
    issue(['inventory', 'hiddenSheets'], 'hidden_sheet_out_of_range');
  }

  const runsByPage = new Map<number, number[]>();
  extraction.pdfRuns.forEach((run, index) => {
    if (extraction.inventory.pages !== null && run.page > extraction.inventory.pages) issue(['pdfRuns', index, 'page'], 'pdf_page_out_of_range');
    const runs = runsByPage.get(run.page) ?? [];
    runs.push(run.run);
    runsByPage.set(run.page, runs);
  });
  for (const runs of runsByPage.values()) {
    const sorted = [...runs].sort((left, right) => left - right);
    if (sorted.some((run, index) => run !== index + 1)) issue(['pdfRuns'], 'pdf_runs_not_contiguous');
  }
}

/** Declared source metadata: declared, not authenticated. */
export const DeclaredSchema = z.strictObject({
  origin: LabelSchema,
  version: VersionSchema.nullable(),
  date: z.string().max(64).refine(printable, { ...whenClean, message: 'control_character' }).nullable(),
  environment: VersionSchema.nullable(),
});

const PacketSourceObjectSchema = z.strictObject({
  sourceId: SourceIdSchema,
  displayName: LabelSchema,
  format: SourceFormatSchema,
  originalSha256: Sha256Schema,
  originalBytes: int(0, L.packet.maxOriginalBytesPerSource),
  declared: DeclaredSchema,
  extractionSha256: Sha256Schema,
  extraction: ExtractionSchema,
});

/**
 * Not exported: it does not bind the extraction digest. parseDiscoveryPacket
 * does that after its serialized-size preflight, so nothing is hashed before
 * the packet is known to fit.
 */
const PacketSourceSchema = PacketSourceObjectSchema.superRefine((source, ctx) => checkSource(source, reporter(ctx)), whenClean);

/** Per-file extracted-text charge of each source that passed checkSource, read by the packet refinement. */
const textCharges = new WeakMap<object, number>();
const QUOTED_SURFACE_FORMATS: ReadonlySet<SourceFormat> = new Set<SourceFormat>(['pdf', 'csv', 'xlsx']);
/** Per-source traversal positions plus constructed quote/context characters, across distinct anchors. */
const MAX_ANCHOR_RESOLUTION_WORK = 1_000_000;

function anchorResolutionPositions(anchor: Exclude<Anchor, { kind: 'text' }>): number {
  switch (anchor.kind) {
    case 'pdf': return anchor.lastRun - anchor.firstRun + 1;
    case 'csv': return 2 * (anchor.lastColumn - anchor.firstColumn + 1); // Value and header lookups.
    case 'docx': return 1;
    case 'xml': return anchor.end - anchor.start;
    case 'xlsx': {
      const first = parseA1(anchor.firstCell);
      const last = parseA1(anchor.lastCell);
      return first && last ? (last.row - first.row + 1) * (last.column - first.column + 1) : Number.POSITIVE_INFINITY;
    }
  }
}

/** Format-dependent consistency, actual passage-anchor resolution and the per-file text charge. */
function checkSource(source: z.output<typeof PacketSourceObjectSchema>, issue: Issue): void {
  const { format, extraction } = source;
  const spreadsheet = format === 'csv' || format === 'xlsx';
  if (!spreadsheet && extraction.cells.length > 0) issue(['extraction', 'cells'], 'cells_not_applicable');
  if (format !== 'pdf' && extraction.pdfRuns.length > 0) issue(['extraction', 'pdfRuns'], 'pdf_runs_not_applicable');
  const { inventory } = extraction;
  if ((format === 'pdf') !== (inventory.pages !== null)
    || (format !== 'xlsx' && (inventory.sheets.length > 0 || inventory.hiddenSheets.length > 0))) {
    issue(['extraction', 'inventory'], 'inventory_not_applicable');
  }

  extraction.cells.forEach((cell, index) => {
    const path = ['extraction', 'cells', index];
    const expected = format === 'csv' ? formatR1C1(cell.row, cell.column) : formatA1(cell.row, cell.column);
    if (cell.address !== expected) issue([...path, 'address'], 'cell_address_mismatch');
    if (format === 'csv' && (cell.sheet !== 1 || cell.mergedMaster !== null || cell.formula !== null)) {
      issue(path, 'csv_cell_not_positional');
    }
    if (format === 'xlsx' && cell.sheet > inventory.sheets.length) issue([...path, 'sheet'], 'cell_sheet_out_of_range');
  });

  const kind = anchorKindFor(format);
  extraction.gaps.forEach((gap, index) => {
    if (gap.anchor !== null && gap.anchor.kind !== kind) issue(['extraction', 'gaps', index, 'anchor'], 'anchor_kind_mismatch');
  });

  const resolve = createAnchorResolver(format, extraction);
  const resolvedAnchors = new Map<string, ReturnType<AnchorResolver>>();
  let resolutionWork = 0;
  let resolutionLimitExceeded = false;
  let previousEnd = 0;
  let copiedChars = 0;
  extraction.passages.forEach((passage, index) => {
    if (resolutionLimitExceeded) return;
    const path = ['extraction', 'passages', index];
    const { anchor, text } = passage;
    if (anchor.kind !== kind) {
      issue([...path, 'anchor'], 'anchor_kind_mismatch');
      return;
    }
    if (anchor.kind === 'text') {
      if (anchor.start < previousEnd) issue([...path, 'anchor'], 'text_passages_out_of_order');
      previousEnd = anchor.end;
      if (text.length !== anchor.end - anchor.start) issue([...path, 'text'], 'text_anchor_length_mismatch');
      if (isLowSurrogateAt(text, 0) || isHighSurrogateAt(text, text.length - 1)) issue([...path, 'text'], 'surrogate_boundary');
      return;
    }
    const key = canonicalJson(anchor);
    let resolved = resolvedAnchors.get(key);
    if (resolved === undefined) {
      resolutionWork += anchorResolutionPositions(anchor);
      if (resolutionWork <= MAX_ANCHOR_RESOLUTION_WORK) {
        resolved = resolve(anchor);
        if (resolved.ok) {
          resolutionWork += resolved.quote.length
            + (resolved.headerContext?.reduce((sum, header) => sum + (header.text?.length ?? 0), 0) ?? 0);
        }
      }
      if (resolutionWork > MAX_ANCHOR_RESOLUTION_WORK) {
        resolutionLimitExceeded = true;
        issue([...path, 'anchor'], 'anchor_resolution_work_limit_exceeded');
        return;
      }
      // A result exists whenever the traversal was admitted above.
      if (resolved === undefined) return;
      resolvedAnchors.set(key, resolved);
    }
    if (!resolved.ok) issue([...path, 'anchor'], 'passage_anchor_unresolved');
    else if (QUOTED_SURFACE_FORMATS.has(format) && resolved.quote === text) copiedChars += text.length;
  });

  const passageChars = passageTextChars(extraction);
  const charge = Math.max(passageChars, surfaceTextChars(extraction) + passageChars - copiedChars);
  if (charge > L.text.maxCharsPerFile) issue(['extraction'], 'file_text_limit_exceeded');
  textCharges.set(source, charge);
}

const isHighSurrogateAt = (text: string, index: number) => {
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff;
};
const isLowSurrogateAt = (text: string, index: number) => {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
};

export const RequiredTopicsSchema = boundedArray(z.string().min(1).max(S.maxRequiredTopicChars), S.maxRequiredTopics);

const DiscoveryPacketV1Schema = z.strictObject({
  format: z.literal('blueprint-discovery-packet'),
  schemaVersion: z.literal(1),
  fixtureId: FixtureIdSchema,
  sources: boundedArray(PacketSourceSchema, L.packet.maxSources, 1),
  requiredTopics: RequiredTopicsSchema,
}).superRefine((packet, ctx) => {
  const issue = reporter(ctx);
  const ids = new Set<string>();
  let originalBytes = 0;
  let chars = 0;
  packet.sources.forEach((source, index) => {
    if (ids.has(source.sourceId)) issue(['sources', index, 'sourceId'], 'duplicate_source_id');
    ids.add(source.sourceId);
    originalBytes += source.originalBytes;
    // Every source passed checkSource before this runs; a missing charge fails closed.
    chars += textCharges.get(source) ?? Number.POSITIVE_INFINITY;
  });
  if (originalBytes > L.packet.maxOriginalBytesPerPacket) issue(['sources'], 'packet_original_bytes_exceeded');
  if (chars > L.text.maxCharsPerPacket) issue(['sources'], 'packet_text_limit_exceeded');
}, whenClean);

/**
 * Discriminated on schemaVersion so a later version is an explicit new branch.
 * Not exported: parseDiscoveryPacket is the only entry point, because it also
 * enforces the serialized-size cap before hashing and binds the digests.
 */
const DiscoveryPacketSchema = z.discriminatedUnion('schemaVersion', [DiscoveryPacketV1Schema]);

export type SourceFormat = z.infer<typeof SourceFormatSchema>;
export type GapCode = z.infer<typeof GapCodeSchema>;
export type Anchor = z.infer<typeof AnchorSchema>;
export type SourceRef = z.infer<typeof SourceRefSchema>;
export type Passage = z.infer<typeof PassageSchema>;
export type ExtractionGap = z.infer<typeof ExtractionGapSchema>;
export type ExtractedCell = z.infer<typeof ExtractedCellSchema>;
export type PdfRun = z.infer<typeof PdfRunSchema>;
export type Extraction = z.infer<typeof ExtractionSchema>;
export type PacketSource = z.infer<typeof PacketSourceSchema>;
export type DiscoveryPacket = z.infer<typeof DiscoveryPacketSchema>;

declare const validatedPacketBrand: unique symbol;
/** A deeply frozen packet returned by parseDiscoveryPacket in this process. */
export type ValidatedDiscoveryPacket = DeepReadonly<DiscoveryPacket> & { readonly [validatedPacketBrand]: true };
const validatedPackets = new WeakSet<object>();

export function isValidatedDiscoveryPacket(value: unknown): value is ValidatedDiscoveryPacket {
  return typeof value === 'object' && value !== null && validatedPackets.has(value);
}

export interface ContractIssue {
  path: string;
  code: string;
}

export type PacketParseResult =
  | { ok: true; packet: ValidatedDiscoveryPacket; packetSha256: string }
  | { ok: false; issues: ContractIssue[] };

export const toIssues = (error: z.ZodError): ContractIssue[] => error.issues.slice(0, S.maxReportedIssues).map(item => ({
  path: item.path.map(String).join('.'),
  code: item.code === 'custom' ? item.message : item.code,
}));

/**
 * Validate into a fresh local, deeply frozen DTO; then, before anything is
 * hashed, measure its exact canonical size without building it and stop at
 * the serialized-size cap. Only then bind each extraction digest and hash the
 * packet from one canonical serialization. Every hashed value is the local
 * DTO, never the caller's object.
 */
export function parseDiscoveryPacket(input: unknown): PacketParseResult {
  const parsed = DiscoveryPacketSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: toIssues(parsed.error) };
  try {
    canonicalJsonByteLength(parsed.data, L.packet.maxSerializedBytes);
  } catch (error) {
    if (error instanceof CanonicalJsonError && error.code === 'too_large') {
      return { ok: false, issues: [{ path: '', code: 'packet_serialized_bytes_exceeded' }] };
    }
    throw error;
  }
  const mismatched = parsed.data.sources.flatMap((source, index) =>
    contentDigest(source.extraction) === source.extractionSha256
      ? []
      : [{ path: `sources.${index}.extractionSha256`, code: 'extraction_digest_mismatch' }]);
  if (mismatched.length > 0) return { ok: false, issues: mismatched };
  const serialized = Buffer.from(canonicalJson(parsed.data), 'utf8');
  const packet = deepFreeze(parsed.data) as ValidatedDiscoveryPacket;
  validatedPackets.add(packet);
  return { ok: true, packet, packetSha256: sha256Hex(serialized) };
}

export type PacketSourceCheck =
  | { ok: true; textChars: number }
  | { ok: false; issues: ContractIssue[] };

/**
 * Validate one packet source exactly as parseDiscoveryPacket validates each
 * of its sources, and return that source's per-file extracted-text charge.
 * It does not bind the extraction digest (parseDiscoveryPacket does). The
 * packet builder uses it to enforce the packet text budget source by source
 * with the same charge the packet refinement applies.
 */
export function checkPacketSource(input: unknown): PacketSourceCheck {
  const parsed = PacketSourceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: toIssues(parsed.error) };
  const textChars = textCharges.get(parsed.data);
  return textChars === undefined ? { ok: false, issues: [{ path: '', code: 'text_charge_missing' }] } : { ok: true, textChars };
}

/** One lazily indexed resolver per validated, frozen source. */
const resolvers = new WeakMap<object, AnchorResolver>();
function resolverFor(source: ValidatedDiscoveryPacket['sources'][number]): AnchorResolver {
  let resolver = resolvers.get(source);
  if (!resolver) {
    resolver = createAnchorResolver(source.format, source.extraction);
    resolvers.set(source, resolver);
  }
  return resolver;
}

export type EvidenceFailure =
  | AnchorFailure
  | 'invalid_source_ref'
  | 'unknown_source'
  | 'original_digest_mismatch'
  | 'extraction_digest_mismatch';

export type EvidenceResult =
  | { status: 'located'; sourceRef: DeepReadonly<SourceRef>; quote: string; headerContext: HeaderContext[] | null }
  | { status: 'quote_not_located'; reason: EvidenceFailure };

const notLocated = (reason: EvidenceFailure): EvidenceResult => ({ status: 'quote_not_located', reason });

/**
 * Resolve an untrusted source reference against a validated packet. The
 * reference must name an existing source and both of its bound digests; the
 * quote is cut by application code from the validated extraction. A
 * model-supplied quote is not part of the reference and is rejected.
 */
export function resolveSourceRef(packet: ValidatedDiscoveryPacket, ref: unknown): EvidenceResult {
  if (!isValidatedDiscoveryPacket(packet)) {
    throw new TypeError('resolveSourceRef requires a packet returned by parseDiscoveryPacket');
  }
  const parsed = SourceRefSchema.safeParse(ref);
  if (!parsed.success) return notLocated('invalid_source_ref');
  const sourceRef = deepFreeze(parsed.data);
  const source = packet.sources.find(item => item.sourceId === sourceRef.sourceId);
  if (!source) return notLocated('unknown_source');
  if (source.originalSha256 !== sourceRef.originalSha256) return notLocated('original_digest_mismatch');
  if (source.extractionSha256 !== sourceRef.extractionSha256) return notLocated('extraction_digest_mismatch');
  const resolved = resolverFor(source)(sourceRef.anchor);
  if (resolved.ok === false) return notLocated(resolved.reason);
  return { status: 'located', sourceRef, quote: resolved.quote, headerContext: resolved.headerContext };
}

/** `not_allowlisted`: F1-F3 admit only bundled synthetic originals whose SHA-256 is allowlisted (specification section 3). */
export const AdmissionRejectionSchema = z.enum([
  'unsupported_extension', 'signature_mismatch', 'original_too_large', 'packet_limit_exceeded', 'not_allowlisted',
]);
export type AdmissionRejection = z.infer<typeof AdmissionRejectionSchema>;
const ExtensionSchema = z.string().regex(/^[a-z0-9]{0,16}$/);

const AdmissionEntrySchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('admitted'),
    sourceId: SourceIdSchema,
    displayName: LabelSchema,
    originalExtension: ExtensionSchema,
    format: SourceFormatSchema,
    originalSha256: Sha256Schema,
    originalBytes: int(0, L.packet.maxOriginalBytesPerSource),
  }),
  z.strictObject({
    status: z.literal('rejected'),
    displayName: LabelSchema,
    originalExtension: ExtensionSchema,
    /** Null when a bound was exceeded, so the original was never copied or hashed. */
    originalSha256: Sha256Schema.nullable(),
    originalBytes: int(0, Number.MAX_SAFE_INTEGER),
    reason: AdmissionRejectionSchema,
  }),
]);

/**
 * Admission outcome, kept separate from any packet: a rejected original never
 * becomes a PacketSource. Bounds are decided from lengths before any copy, so
 * a digest exists exactly for an original within the per-source bound in a
 * packet within its bounds, and only such an original can be inspected for a
 * signature or allowlist verdict.
 */
export const AdmissionReportSchema = z.strictObject({
  format: z.literal('blueprint-discovery-admission'),
  schemaVersion: z.literal(1),
  fixtureId: FixtureIdSchema,
  packetRejection: z.enum(['too_many_sources', 'packet_original_bytes_exceeded']).nullable(),
  entries: boundedArray(AdmissionEntrySchema, L.packet.maxSources),
  unlistedEntries: int(0, Number.MAX_SAFE_INTEGER),
}).superRefine((report, ctx) => {
  const flag = (message: string, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path });
  const tooMany = report.packetRejection === 'too_many_sources';
  if (tooMany !== (report.unlistedEntries > 0) || (tooMany && report.entries.length !== L.packet.maxSources)) {
    flag('source_count_mismatch', ['packetRejection']);
  }
  const totalBytes = report.entries.reduce((sum, entry) => sum + entry.originalBytes, 0);
  if ((report.packetRejection === 'packet_original_bytes_exceeded') !== (!tooMany && totalBytes > L.packet.maxOriginalBytesPerPacket)) {
    flag('packet_bytes_mismatch', ['packetRejection']);
  }
  report.entries.forEach((entry, index) => {
    const oversize = entry.originalBytes > L.packet.maxOriginalBytesPerSource;
    if (entry.status === 'admitted') {
      if (report.packetRejection !== null) flag('admitted_in_rejected_packet', ['entries', index]);
      return;
    }
    const inspectable = report.packetRejection === null && !oversize;
    if ((entry.originalSha256 !== null) !== inspectable) flag('digest_outside_policy', ['entries', index, 'originalSha256']);
    const reasonFits = entry.reason === 'unsupported_extension'
      || (entry.reason === 'original_too_large' ? oversize
        : entry.reason === 'packet_limit_exceeded' ? report.packetRejection !== null && !oversize
          : inspectable);
    if (!reasonFits) flag('reason_outside_policy', ['entries', index, 'reason']);
  });
}, whenClean);
export type AdmissionReport = z.infer<typeof AdmissionReportSchema>;

const DECLARED_FORMATS: Readonly<Record<string, SourceFormat>> = Object.freeze({
  txt: 'txt', md: 'md', csv: 'csv', pdf: 'pdf', docx: 'docx', xlsx: 'xlsx',
});
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];
const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((value, index) => bytes[index] === value);

/** The extension a file name declares, and the admitted format it names, if any. Reads no bytes. */
export function declaredExtension(fileName: string): { originalExtension: string; format: SourceFormat | undefined } {
  const dot = fileName.lastIndexOf('.');
  const extension = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  const originalExtension = /^[a-z0-9]{1,16}$/.test(extension) ? extension : '';
  const format = Object.prototype.hasOwnProperty.call(DECLARED_FORMATS, extension) ? DECLARED_FORMATS[extension] : undefined;
  return { originalExtension, format };
}

export type DeclaredFormatCheck =
  | { consistent: true; format: SourceFormat; originalExtension: string }
  | { consistent: false; reason: AdmissionRejection; originalExtension: string };

/**
 * First admission gate: the extension must name an admitted format and the
 * leading bytes must agree with it. An extension alone never admits a file.
 * This is a signature check only; ZIP structure, OOXML parts, PDF parsing and
 * fatal UTF-8 decoding are later admission/extraction steps.
 */
export function checkDeclaredFormat(fileName: string, bytes: Uint8Array): DeclaredFormatCheck {
  const { format, originalExtension } = declaredExtension(fileName);
  if (!format) return { consistent: false, reason: 'unsupported_extension', originalExtension };
  if (bytes.length > L.packet.maxOriginalBytesPerSource) return { consistent: false, reason: 'original_too_large', originalExtension };
  const zip = startsWith(bytes, ZIP_SIGNATURE);
  const pdf = startsWith(bytes, PDF_SIGNATURE);
  const matches = format === 'docx' || format === 'xlsx' ? zip
    : format === 'pdf' ? pdf
      : !zip && !pdf && !bytes.includes(0);
  return matches
    ? { consistent: true, format, originalExtension }
    : { consistent: false, reason: 'signature_mismatch', originalExtension };
}
