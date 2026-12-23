import type { Anchor, ExtractedCell, Extraction, SourceFormat, XmlAnchor } from './contracts';
import { DISCOVERY_LIMITS, type DeepReadonly } from './limits';

/**
 * Anchor resolution against actual extraction data. A quote is always cut by
 * this code from validated extraction data, never taken from a model. Every
 * failure is exact: there is no best-effort relocation to a nearby passage,
 * run, cell or row.
 */
export type AnchorFailure =
  | 'anchor_kind_mismatch'
  | 'anchor_out_of_bounds'
  | 'surrogate_boundary'
  | 'hidden_content_excluded'
  | 'cell_unavailable'
  | 'merged_master_outside_range';

/** Positional header text for CSV evidence; duplicate or empty names keep their column. */
export interface HeaderContext {
  column: number;
  text: string | null;
}

export type AnchorResolution =
  | { ok: true; quote: string; headerContext: HeaderContext[] | null }
  | { ok: false; reason: AnchorFailure };

type ReadonlyExtraction = DeepReadonly<Extraction>;
type ReadonlyCell = DeepReadonly<ExtractedCell>;

const ANCHOR_KIND: Readonly<Record<SourceFormat, Anchor['kind']>> = Object.freeze({
  txt: 'text', md: 'text', csv: 'csv', pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', xml: 'xml',
});

export function anchorKindFor(format: SourceFormat): Anchor['kind'] {
  return ANCHOR_KIND[format];
}

const A1_ADDRESS = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;

/** Canonical uppercase A1 address within the column/row policy, or null. */
export function parseA1(address: string): { row: number; column: number } | null {
  const match = A1_ADDRESS.exec(address);
  if (!match) return null;
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  const row = Number(match[2]);
  const { maxColumns, maxRowsPerSheet } = DISCOVERY_LIMITS.spreadsheet;
  return column <= maxColumns && row <= maxRowsPerSheet ? { row, column } : null;
}

export function formatA1(row: number, column: number): string {
  let letters = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  }
  return letters + row;
}

/** CSV cells use positional R1C1 display addresses on sheet 1. */
export function formatR1C1(row: number, column: number): string {
  return `R${row}C${column}`;
}

const fail = (reason: AnchorFailure): AnchorResolution => ({ ok: false, reason });
const located = (quote: string, headerContext: HeaderContext[] | null = null): AnchorResolution =>
  ({ ok: true, quote, headerContext });

export type AnchorResolver = (anchor: DeepReadonly<Anchor>) => AnchorResolution;

/** Constant-time hidden-cell membership after a bounded rectangle-edge sweep. */
export function createCellExclusionIndex(extraction: ReadonlyExtraction): (cell: ReadonlyCell) => boolean {
  // Sweep rectangle edges once. At most 2 * 1,000 * 128 column
  // updates and 12 * 5,000 row fills replace a gap scan per visited cell.
  const edges = new Map<number, Map<number, { first: number; last: number; delta: number }[]>>();
  const edge = (sheet: number, row: number, first: number, last: number, delta: number) => {
    let rows = edges.get(sheet);
    if (!rows) { rows = new Map(); edges.set(sheet, rows); }
    const changes = rows.get(row) ?? [];
    changes.push({ first, last, delta });
    rows.set(row, changes);
  };
  for (const gap of extraction.gaps) {
    if (gap.code !== 'hidden_content_excluded' || gap.anchor === null) continue;
    const anchor = gap.anchor;
    if (anchor.kind === 'csv') {
      edge(1, anchor.row, anchor.firstColumn, anchor.lastColumn, 1);
      edge(1, anchor.row + 1, anchor.firstColumn, anchor.lastColumn, -1);
    } else if (anchor.kind === 'xlsx') {
      const first = parseA1(anchor.firstCell);
      const last = parseA1(anchor.lastCell);
      if (!first || !last) continue;
      edge(anchor.sheet, first.row, first.column, last.column, 1);
      edge(anchor.sheet, last.row + 1, first.column, last.column, -1);
    }
  }
  const excludedRows = new Map<number, bigint[]>();
  for (const [sheet, rows] of edges) {
    const ordered = [...rows.keys()].sort((left, right) => left - right);
    const masks = Array<bigint>(DISCOVERY_LIMITS.spreadsheet.maxRowsPerSheet + 1).fill(0n);
    const counts = new Int32Array(DISCOVERY_LIMITS.spreadsheet.maxColumns + 1);
    let mask = 0n;
    ordered.forEach((row, index) => {
      for (const change of rows.get(row)!) {
        for (let column = change.first; column <= change.last; column++) {
          counts[column] += change.delta;
          const bit = 1n << BigInt(column - 1);
          if (counts[column] > 0) mask |= bit;
          else mask &= ~bit;
        }
      }
      masks.fill(mask, row, ordered[index + 1] ?? masks.length);
    });
    excludedRows.set(sheet, masks);
  }
  return cell => cell.hidden || ((excludedRows.get(cell.sheet)?.[cell.row] ?? 0n) & (1n << BigInt(cell.column - 1))) !== 0n;
}

/**
 * One resolver per extraction. Cell, run and block lookups are built once, on
 * first use, instead of rebuilding an index per anchor. Packet validation
 * separately budgets distinct range traversal and reuses repeated resolutions.
 */
export function createAnchorResolver(format: SourceFormat, extraction: ReadonlyExtraction): AnchorResolver {
  let cells: Map<string, ReadonlyCell> | undefined;
  let runs: Map<string, DeepReadonly<Extraction['pdfRuns'][number]>> | undefined;
  let blocks: Map<string, string[]> | undefined;
  let xml: Map<number, XmlPassage[]> | undefined;
  const lookup: Lookup = {
    excluded: createCellExclusionIndex(extraction),
    cell: (sheet, row, column) => {
      cells ??= new Map(extraction.cells.map(item => [`${item.sheet}:${item.row}:${item.column}`, item]));
      return cells.get(`${sheet}:${row}:${column}`);
    },
    run: (page, run) => {
      runs ??= new Map(extraction.pdfRuns.map(item => [`${item.page}:${item.run}`, item]));
      return runs.get(`${page}:${run}`);
    },
    block: key => {
      if (!blocks) {
        blocks = new Map();
        for (const passage of extraction.passages) {
          if (passage.anchor.kind !== 'docx') continue;
          const at = docxKey(passage.anchor);
          const texts = blocks.get(at) ?? [];
          texts.push(passage.text);
          blocks.set(at, texts);
        }
      }
      return blocks.get(key);
    },
  };
  return anchor => {
    if (anchor.kind !== ANCHOR_KIND[format]) return fail('anchor_kind_mismatch');
    switch (anchor.kind) {
      case 'text': return resolveText(extraction, anchor.start, anchor.end);
      case 'pdf': return resolvePdf(extraction, lookup, anchor.page, anchor.firstRun, anchor.lastRun);
      case 'docx': return resolveDocx(lookup, anchor);
      case 'xml':
        xml ??= indexXmlPassages(extraction);
        return resolveXml(xml.get(anchor.ordinal) ?? [], anchor.start, anchor.end);
      case 'csv': return resolveCsv(lookup, anchor.row, anchor.firstColumn, anchor.lastColumn);
      case 'xlsx': return resolveXlsx(extraction, lookup, anchor.sheet, anchor.firstCell, anchor.lastCell);
    }
  };
}

export function resolveAnchor(
  format: SourceFormat,
  extraction: ReadonlyExtraction,
  anchor: DeepReadonly<Anchor>,
): AnchorResolution {
  return createAnchorResolver(format, extraction)(anchor);
}

interface Lookup {
  excluded(cell: ReadonlyCell): boolean;
  cell(sheet: number, row: number, column: number): ReadonlyCell | undefined;
  run(page: number, run: number): DeepReadonly<Extraction['pdfRuns'][number]> | undefined;
  block(key: string): string[] | undefined;
}

type DocxAnchor = DeepReadonly<Extract<Anchor, { kind: 'docx' }>>;
const docxKey = (anchor: DocxAnchor) => `${anchor.block}:${anchor.row ?? ''}:${anchor.cell ?? ''}`;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

export function displayXmlPath(names: readonly string[]): string {
  const path = '/' + names.join('/');
  const max = DISCOVERY_LIMITS.xml.maxDisplayPathChars;
  if (path.length <= max) return path;
  const end = max - 1;
  return path.slice(0, splitsSurrogatePair(path, end) ? end - 1 : end) + '…';
}

export function displayXmlAnchor({ ordinal, start, end }: DeepReadonly<XmlAnchor>): string {
  return 'x:' + ordinal + ':' + start + '-' + end;
}

/** True when `index` falls between the two halves of a surrogate pair in `text`. */
export function splitsSurrogatePair(text: Pick<string, 'length' | 'charCodeAt'>, index: number): boolean {
  return index > 0 && index < text.length
    && isHighSurrogate(text.charCodeAt(index - 1)) && isLowSurrogate(text.charCodeAt(index));
}

/**
 * Half-open UTF-16 range over the decoded text, covered by one passage or by
 * passages that abut exactly. Text between passages was not extracted as
 * citable material, so a range touching it fails.
 */
function resolveText(extraction: ReadonlyExtraction, start: number, end: number): AnchorResolution {
  let cursor = start;
  let quote = '';
  for (const passage of extraction.passages) {
    if (passage.anchor.kind !== 'text' || passage.anchor.end <= cursor) continue;
    if (passage.anchor.start > cursor) break;
    const localStart = cursor - passage.anchor.start;
    const localEnd = Math.min(end, passage.anchor.end) - passage.anchor.start;
    if (cursor === start && splitsSurrogatePair(passage.text, localStart)) return fail('surrogate_boundary');
    if (passage.anchor.start + localEnd === end && splitsSurrogatePair(passage.text, localEnd)) {
      return fail('surrogate_boundary');
    }
    quote += passage.text.slice(localStart, localEnd);
    cursor = passage.anchor.start + localEnd;
    if (cursor === end) return located(quote);
  }
  return fail('anchor_out_of_bounds');
}

interface XmlPassage {
  start: number;
  end: number;
  text: string;
}

function indexXmlPassages(extraction: ReadonlyExtraction): Map<number, XmlPassage[]> {
  const indexed = new Map<number, XmlPassage[]>();
  for (const { anchor, text } of extraction.passages) {
    if (anchor.kind !== 'xml') continue;
    const ranges = indexed.get(anchor.ordinal) ?? [];
    ranges.push({ start: anchor.start, end: anchor.end, text });
    indexed.set(anchor.ordinal, ranges);
  }
  return indexed;
}

function resolveXml(ranges: readonly XmlPassage[], start: number, end: number): AnchorResolution {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) return fail('anchor_out_of_bounds');
  // Valid extractions order the nonoverlapping pieces within each element.
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle].end <= start) low = middle + 1;
    else high = middle;
  }
  const quoted: string[] = [];
  let cursor = start;
  for (let index = low; index < ranges.length; index += 1) {
    const range = ranges[index];
    if (range.start > cursor || range.end <= cursor) return fail('anchor_out_of_bounds');
    const localStart = cursor - range.start;
    const localEnd = Math.min(end, range.end) - range.start;
    if (splitsSurrogatePair(range.text, localStart) || splitsSurrogatePair(range.text, localEnd)) return fail('surrogate_boundary');
    quoted.push(range.text.slice(localStart, localEnd));
    cursor = range.start + localEnd;
    if (cursor === end) return located(quoted.join(''));
  }
  return fail('anchor_out_of_bounds');
}

/** Inclusive run range on one page. Runs join with a newline only where the parser recorded a line end. */
function resolvePdf(extraction: ReadonlyExtraction, lookup: Lookup, page: number, firstRun: number, lastRun: number): AnchorResolution {
  const pages = extraction.inventory.pages;
  if (pages === null || page > pages) return fail('anchor_out_of_bounds');
  let quote = '';
  for (let index = firstRun; index <= lastRun; index += 1) {
    const run = lookup.run(page, index);
    if (!run) return fail('anchor_out_of_bounds');
    quote += run.text + (index < lastRun && run.hasEOL ? '\n' : '');
  }
  return located(quote);
}

/** Exact block (and, for tables, row and cell) match; passages split from one block concatenate in order. */
function resolveDocx(lookup: Lookup, anchor: DocxAnchor): AnchorResolution {
  const texts = lookup.block(docxKey(anchor));
  return texts ? located(texts.join('')) : fail('anchor_out_of_bounds');
}

/** One CSV record, contiguous positional columns, quoted cell by cell with header record 1 as context. */
function resolveCsv(lookup: Lookup, row: number, firstColumn: number, lastColumn: number): AnchorResolution {
  const parts: string[] = [];
  const headerContext: HeaderContext[] = [];
  for (let column = firstColumn; column <= lastColumn; column += 1) {
    const found = lookup.cell(1, row, column);
    if (!found) return fail('anchor_out_of_bounds');
    if (lookup.excluded(found)) return fail('hidden_content_excluded');
    if (found.text === null) return fail('cell_unavailable');
    parts.push(found.text);
    const header = lookup.cell(1, 1, column);
    // A hidden header is excluded content: it never becomes context.
    headerContext.push({ column, text: header === undefined || lookup.excluded(header) ? null : header.text });
  }
  return located(parts.join('\t'), headerContext);
}

/**
 * Rectangular A1 range on a visible worksheet. Every address must be an
 * extracted cell. A merged follower contributes an empty value when its
 * master is inside the range and fails the anchor otherwise.
 */
function resolveXlsx(extraction: ReadonlyExtraction, lookup: Lookup, sheet: number, firstCell: string, lastCell: string): AnchorResolution {
  if (sheet > extraction.inventory.sheets.length) return fail('anchor_out_of_bounds');
  if (extraction.inventory.hiddenSheets.includes(sheet)) return fail('hidden_content_excluded');
  const first = parseA1(firstCell);
  const last = parseA1(lastCell);
  if (!first || !last) return fail('anchor_out_of_bounds');
  const inRange = (address: string) => {
    const at = parseA1(address);
    return at !== null && at.row >= first.row && at.row <= last.row && at.column >= first.column && at.column <= last.column;
  };
  const rows: string[] = [];
  for (let row = first.row; row <= last.row; row += 1) {
    const parts: string[] = [];
    for (let column = first.column; column <= last.column; column += 1) {
      const found = lookup.cell(sheet, row, column);
      if (!found) return fail('anchor_out_of_bounds');
      if (lookup.excluded(found)) return fail('hidden_content_excluded');
      if (found.mergedMaster !== null) {
        if (!inRange(found.mergedMaster)) return fail('merged_master_outside_range');
        parts.push('');
        continue;
      }
      if (found.text === null) return fail('cell_unavailable');
      parts.push(found.text);
    }
    rows.push(parts.join('\t'));
  }
  return located(rows.join('\n'));
}
