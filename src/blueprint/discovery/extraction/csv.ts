import * as Papa from 'papaparse';
import { formatR1C1 } from '../anchors';
import type { ExtractedCell, Extraction, ExtractionGap, Passage } from '../contracts';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';
import { bomLabel, decodeSourceText, gapExtraction } from './text';

/**
 * CSV extraction (specification sections 4 and 5).
 *
 * - Fatal UTF-8 decoding with one leading BOM removed, then Papa Parse into
 *   an array of string arrays with exactly the options below: no header
 *   mapping, no type inference, no skipped lines, no comma splitting by hand.
 *   Values stay raw strings, so leading zeros, dates and quoted commas or
 *   newlines are preserved; nothing is inferred.
 * - Identity is positional: record n is CSV row n (record 1 is the header),
 *   column c is its c-th field, and cells carry `R<n>C<c>` addresses on sheet
 *   1. Duplicate or empty header names keep their positions.
 * - A record with a Papa error, or whose width differs from the header's, is
 *   recorded as a `corrupt` gap and contributes no cells, so a missing or
 *   extra field can never shift later values under the wrong header. A
 *   present empty field is an empty-string cell; a missing field has no cell.
 * - The line end after the final record does not start another record.
 * - Screening units are row fragments (groupRowFragments). Raw cells stay
 *   addressable but are not screened on their own.
 * - Over-limit input (text, records, columns, cells, passages or gaps) is an
 *   explicit resource_limit gap with no evidence, never a truncated success;
 *   an oversize single cell stays unavailable with its own gap.
 */
const L = DISCOVERY_LIMITS;

export const CSV_PARSER_ID = 'blueprint-csv';
/** Parser policy plus the exact locked Papa Parse version (checked against the lockfile and the standalone kit pin in csvParserPolicy.test.ts). */
export const CSV_PARSER_POLICY = '1.0.0+papaparse-5.7.2';

export const csvOptions = Object.freeze({
  header: false,
  dynamicTyping: false,
  skipEmptyLines: false,
  delimiter: ',',
  newline: '',
  quoteChar: '"',
  escapeChar: '"',
} as const);

/** One contiguous group of cells in a row: `[first, last]` one-based columns, inclusive. */
export interface RowFragment {
  firstColumn: number;
  lastColumn: number;
}

/**
 * Deterministic row grouping shared by CSV and XLSX: contiguous available
 * cells (text not null), at most 16 columns and 8,000 characters of
 * tab-joined text, split only at cell boundaries. An unavailable cell ends a
 * fragment and belongs to none. `boundaries` are columns that must start a
 * new fragment, so data fragments never straddle a header fragment edge.
 * Fragments whose cells are all empty strings are dropped.
 */
export function groupRowFragments(texts: readonly (string | null)[], boundaries: ReadonlySet<number> = new Set()): RowFragment[] {
  const { maxFragmentColumns, maxFragmentChars } = L.spreadsheet;
  const fragments: RowFragment[] = [];
  let open: (RowFragment & { chars: number; content: boolean }) | null = null;
  const close = () => {
    if (open?.content) fragments.push({ firstColumn: open.firstColumn, lastColumn: open.lastColumn });
    open = null;
  };
  texts.forEach((text, index) => {
    const column = index + 1;
    if (text === null) {
      close();
      return;
    }
    if (open && (boundaries.has(column)
      || column - open.firstColumn + 1 > maxFragmentColumns
      || open.chars + 1 + text.length > maxFragmentChars)) {
      close();
    }
    if (open) {
      open.lastColumn = column;
      open.chars += 1 + text.length;
      open.content ||= text !== '';
    } else {
      open = { firstColumn: column, lastColumn: column, chars: text.length, content: text !== '' };
    }
  });
  close();
  return fragments;
}

function csvCell(row: number, column: number, value: string): ExtractedCell {
  const available = value.length <= L.text.maxCellChars;
  const text = available ? value : null;
  return {
    sheet: 1,
    row,
    column,
    address: formatR1C1(row, column),
    rawType: 'string',
    rawValue: text,
    text,
    displayText: text,
    styleIndex: null,
    numberFormat: null,
    formula: null,
    formulaKind: 'none',
    formulaMaster: null,
    cachedValue: null,
    dateSystem: null,
    hidden: false,
    mergedMaster: null,
    eligibleForScreening: false,
  };
}

const csvRange = (row: number, firstColumn: number, lastColumn: number) =>
  ({ kind: 'csv' as const, row, firstColumn, lastColumn: Math.min(Math.max(lastColumn, firstColumn), L.spreadsheet.maxColumns) });

export function extractCsv(bytes: Uint8Array): Extraction {
  const decoded = decodeSourceText(bytes);
  if (decoded.ok === false) {
    return gapExtraction('csv', CSV_PARSER_ID, CSV_PARSER_POLICY, { code: 'invalid_encoding', detail: 'utf8_decode_failed' });
  }
  const { text, bomRemoved } = decoded;
  const parserVersion = `${CSV_PARSER_POLICY}+${bomLabel(bomRemoved)}`;
  const limit = (detail: string) => gapExtraction('csv', CSV_PARSER_ID, parserVersion, { code: 'resource_limit', detail });
  if (text.length > L.text.maxCharsPerFile) return limit('file_text_limit_exceeded');

  // A fresh copy per parse, so nothing Papa does to its config can carry over.
  // Papa's typings list only explicit line ends; '' is its documented auto-detect value.
  const parsed = Papa.parse<string[]>(text, { ...csvOptions } as unknown as Papa.ParseConfig<string[]>);
  const records = parsed.data;
  const last = records[records.length - 1];
  if (last?.length === 1 && last[0] === '' && text.length > 0 && text.endsWith(parsed.meta.linebreak)) records.pop();

  if (records.length > L.spreadsheet.maxRowsPerSheet) return limit('row_limit_exceeded');
  if (records.length === 0) return csvExtraction(parserVersion, [], [], []);
  const width = records[0].length;
  if (width > L.spreadsheet.maxColumns) return limit('column_limit_exceeded');

  const erroneous = new Set<number>();
  for (const error of parsed.errors) {
    if (typeof error.row !== 'number') return gapExtraction('csv', CSV_PARSER_ID, parserVersion, { code: 'corrupt', detail: `csv_${error.code}` });
    erroneous.add(error.row);
  }
  if (erroneous.has(0)) return gapExtraction('csv', CSV_PARSER_ID, parserVersion, { code: 'corrupt', detail: 'csv_header_malformed' });

  const gaps: ExtractionGap[] = [];
  const wellFormed: boolean[] = records.map((record, index) => {
    const row = index + 1;
    if (erroneous.has(index)) {
      gaps.push({ code: 'corrupt', anchor: csvRange(row, 1, record.length), detail: 'csv_quote_error' });
      return false;
    }
    if (record.length !== width) {
      gaps.push({ code: 'corrupt', anchor: csvRange(row, 1, record.length), detail: `csv_row_width:${record.length}/${width}` });
      return false;
    }
    return true;
  });
  const cellCount = wellFormed.filter(Boolean).length * width;
  if (cellCount > L.spreadsheet.maxNonemptyCellsPerWorkbook) return limit('cell_limit_exceeded');

  const cells: ExtractedCell[] = [];
  const passages: Passage[] = [];
  const headerFragments: { fragment: RowFragment; passageId: string }[] = [];
  const boundaries = new Set<number>();
  for (const [index, record] of records.entries()) {
    if (!wellFormed[index]) continue;
    const row = index + 1;
    const rowCells = record.map((value, column) => csvCell(row, column + 1, value));
    cells.push(...rowCells);
    rowCells.forEach(cell => {
      if (cell.text === null) gaps.push({ code: 'resource_limit', anchor: csvRange(row, cell.column, cell.column), detail: 'cell_text_limit_exceeded' });
    });
    const texts = rowCells.map(cell => cell.text);
    const fragments = groupRowFragments(texts, row === 1 ? new Set() : boundaries);
    if (passages.length + fragments.length > L.structural.maxPassagesPerExtraction) return limit('passage_limit_exceeded');
    fragments.forEach((fragment, part) => {
      const passageId = fragments.length === 1 ? `r${row}` : `r${row}.${part + 1}`;
      const header = headerFragments.find(item => item.fragment.firstColumn <= fragment.firstColumn && fragment.lastColumn <= item.fragment.lastColumn);
      passages.push({
        passageId,
        anchor: { kind: 'csv', row, firstColumn: fragment.firstColumn, lastColumn: fragment.lastColumn },
        text: texts.slice(fragment.firstColumn - 1, fragment.lastColumn).join('\t'),
        contextPassageIds: row === 1 || !header ? [] : [header.passageId],
        // Record 1 is header context, not an independent business claim.
        eligibleForScreening: row !== 1,
      });
      if (row === 1) headerFragments.push({ fragment, passageId });
    });
    if (row === 1) {
      for (const { fragment } of headerFragments) {
        boundaries.add(fragment.firstColumn);
        boundaries.add(fragment.lastColumn + 1);
      }
    }
  }
  if (gaps.length > L.structural.maxGapsPerExtraction) return limit('gap_limit_exceeded');
  return csvExtraction(parserVersion, passages, cells, gaps);
}

function csvExtraction(parserVersion: string, passages: Passage[], cells: ExtractedCell[], gaps: ExtractionGap[]): Extraction {
  return {
    schemaVersion: 1,
    parserId: CSV_PARSER_ID,
    parserVersion,
    policyVersion: DISCOVERY_POLICY_VERSION,
    passages,
    cells,
    pdfRuns: [],
    gaps,
    inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
}
