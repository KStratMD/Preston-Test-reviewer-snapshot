import { formatA1 } from '../anchors';
import type { Anchor, ExtractedCell, Extraction, ExtractionGap, GapCode, Passage } from '../contracts';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';
import { groupRowFragments, type RowFragment } from './csv';
import {
  attribute, elements, HYPERLINK, is, isActiveEntry, isBlank, OoxmlPackage, OoxmlRejection, R, reject,
  type Relationship, type XElement, type XNode,
} from './ooxml';
import { gapExtraction } from './text';

/**
 * XLSX extraction (specification sections 3, 4 and 5), from the parts the
 * bounded ZIP reader retained after every one passed the SAX preflight, read
 * through the shared OOXML package layer (ooxml.ts: validated trees matched by
 * namespace URI and local name, and its whole-file rejections of macros,
 * macro sheets, ActiveX, external workbook links, data connections, query
 * tables and every External relationship but a hyperlink). Transitional
 * SpreadsheetML only: a strict-namespace package is an unsupported format.
 *
 * Workbook
 * - Sheets are the workbook's `<sheet>` entries in workbook order, numbered
 *   1.. (the anchor `sheet`); names are display metadata. Each is found by
 *   its r:id through the workbook relationships. `hidden` and `veryHidden`
 *   sheets are inventoried and excluded without being read; chart and dialog
 *   sheets are inventoried and excluded. More than 12 sheets rejects the file.
 * - `date1904` sets the epoch of every numeric value (`dateSystem`). Serials
 *   are never converted to dates.
 *
 * Cells
 * - `rawType` is the cell's `t` as written (`n` when absent), or `blank` for
 *   a cell with no value, formula or inline string. `rawValue` is the exact
 *   `<v>` text (a shared-string cell keeps its index; an inline string keeps
 *   its stored run text). `text` is the value read: the shared or inline
 *   string (rich-text runs in order, `_xHHHH_` escapes decoded), TRUE/FALSE,
 *   an error code, or the number shown in `displayText` when the display
 *   subset renders it and the raw lexical number otherwise.
 * - Display subset, string-based with no floating-point conversion: General
 *   and `@` show a canonical plain decimal of at most 11 characters and 15
 *   significant digits as written; `0`, zero-padded `00..0` and fixed
 *   `0.0..0` (up to six places) pad without rounding when the value's
 *   fractional digits already fit. Any other number (exponent, rounding,
 *   dates, times, currency, percent, grouping, sections, unknown built-in
 *   formats) has `displayText: null`, keeps its raw lexical text and gets a
 *   display_unavailable gap. `t="d"` values are never rendered either.
 * - Formulas are kept, never evaluated: `formula` is the stored text (empty
 *   on a shared-formula follower and on the other cells of an array or data
 *   table range), `formulaMaster` links a shared follower to its master, and
 *   `cachedValue` is the `<v>` cache, whose freshness is unknown
 *   (formula_not_evaluated). A formula with no cache has no text. Data
 *   tables and unknown formula types are `unsupported`.
 * - Hidden rows (hidden, or custom zero height) and hidden columns (hidden,
 *   or custom zero width) keep their cells with `hidden: true`; they are
 *   excluded from passages (hidden_content_excluded). A merged range's
 *   followers reference the top-left master (`mergedMaster`) and carry no
 *   text; a value stored in a follower is excluded, not shown.
 * - Emitted cells: every cell with a value, formula or inline string; a
 *   blank for each position between a row's first and last such cell (an
 *   absent cell reads as empty); and every cell of a merged range. The
 *   50,000-cell workbook bound counts emitted cells at each insertion, so it
 *   bounds nonempty cells and the blanks synthesized beside them.
 *
 * Passages
 * - A visible worksheet's rows become row fragments (csv.ts
 *   groupRowFragments: contiguous readable cells, at most 16 columns and
 *   8,000 characters, split only at cell boundaries). A hidden cell, merged
 *   follower or unavailable cell ends a fragment. Row 1 is header context
 *   only; a data fragment never straddles a header fragment's edge and cites
 *   the header fragment above it. IDs are `s<sheet>r<row>` (`.<k>` when a row
 *   has several fragments); the fragment's range anchor quotes its text.
 *
 * Excluded material is always a gap: cell gaps are merged into rectangles of
 * adjacent cells with the same code and detail; sheet-level material
 * (comments, drawings, embedded objects, form controls, header/footer,
 * conditional formatting, and the unread structures that can hold business
 * rules or data: data validations, table definitions, pivot tables, filter
 * criteria, data consolidation, custom properties, smart tags, extension
 * lists, other unsupported elements) is one gap per kind with no anchor
 * naming the sheet; user-defined names are one workbook gap. None of that
 * content is read or copied, and hyperlink targets are never followed or
 * copied. An empty container or a filter with no criteria holds nothing and
 * needs no gap. Rows, columns, nonempty cells, text, passages and gaps over
 * their bounds end the file with a resource_limit gap and no partial
 * evidence; structural corruption ends it with a corrupt gap.
 */
const L = DISCOVERY_LIMITS;
const SP = L.spreadsheet;

export const XLSX_PARSER_ID = 'blueprint-xlsx';
/** The locked xml2js and sax versions convert the XML, so they are part of the parser version (checked against the installed packages in tests). */
export const XLSX_PARSER_POLICY = '1.0.0+xml2js-0.6.2+sax-1.6.1';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const S_STRICT = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
export const SPREADSHEET_MAIN_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
]);
const REL_WORKSHEET = `${R}/worksheet`;
const REL_CHARTSHEET = `${R}/chartsheet`;
const REL_DIALOGSHEET = `${R}/dialogsheet`;
const REL_SHARED_STRINGS = `${R}/sharedStrings`;
const REL_STYLES = `${R}/styles`;
const REL_COMMENTS = `${R}/comments`;
const REL_THREADED_COMMENT = 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment';
/** Sheet relationships to parts holding content never read here, with the sheet-level gap each gets. */
const UNREAD_RELATIONSHIPS: ReadonlyMap<string, string> = new Map([
  [REL_COMMENTS, 'comments_not_read'], [REL_THREADED_COMMENT, 'comments_not_read'],
  [`${R}/table`, 'table_definition_not_read'], [`${R}/pivotTable`, 'pivot_table_not_read'],
]);

const isS = (node: XNode, local: string) => is(node, S, local);

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------
const MAX_SHEET_ROW = 1_048_576;
const MAX_SHEET_COLUMN = 16_384;

interface Cell2 { row: number; column: number }
interface Range { first: Cell2; last: Cell2 }

/** A canonical uppercase A1 cell reference within the sheet grid (not the policy limits), or null. */
function parseRef(ref: string): Cell2 | null {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!match) return null;
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  const row = Number(match[2]);
  return column <= MAX_SHEET_COLUMN && row <= MAX_SHEET_ROW ? { row, column } : null;
}

/** `A1` or `A1:B2`, first cell top-left of last. */
function parseRange(ref: string): Range | null {
  const [left, right, extra] = ref.split(':');
  if (extra !== undefined) return null;
  const first = parseRef(left);
  const last = right === undefined ? first : parseRef(right);
  if (!first || !last || first.row > last.row || first.column > last.column) return null;
  return { first, last };
}

const inRange = (range: Range, row: number, column: number) =>
  row >= range.first.row && row <= range.last.row && column >= range.first.column && column <= range.last.column;

/** Enforce the policy row and column bounds on a position that carries data. */
function withinPolicy(row: number, column: number): void {
  if (row > SP.maxRowsPerSheet) reject('resource_limit', 'row_limit_exceeded');
  if (column > SP.maxColumns) reject('resource_limit', 'column_limit_exceeded');
}

const xlsxAnchor = (sheet: number, first: Cell2, last: Cell2): Extract<Anchor, { kind: 'xlsx' }> =>
  ({ kind: 'xlsx', sheet, firstCell: formatA1(first.row, first.column), lastCell: formatA1(last.row, last.column) });

/** An xsd:boolean attribute; null when absent. */
function booleanAttribute(element: XElement, local: string, invalid: () => never): boolean | null {
  const value = attribute(element, '', local);
  if (value === null) return null;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return invalid();
}

function integerAttribute(element: XElement, local: string, invalid: () => never, max = 0xffffffff): number | null {
  const value = attribute(element, '', local);
  if (value === null) return null;
  if (!/^(0|[1-9][0-9]{0,9})$/.test(value) || Number(value) > max) return invalid();
  return Number(value);
}

// ---------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** ST_Xstring: `_xHHHH_` stands for one UTF-16 code unit (so `_x005F_` is a literal underscore). */
const decodeXstring = (text: string) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** The characters of one `<t>`/`<v>`/`<f>`: its text nodes joined exactly. */
function textContent(element: XElement, invalid: () => never): string {
  let text = '';
  for (const child of element.children) {
    if (child.type === 'text') text += child.text;
    else invalid();
  }
  return text;
}

interface RichString {
  /** Stored run text, `_xHHHH_` escapes as written. */
  raw: string;
  /** Decoded text, or null when decoding left an unpaired surrogate. */
  text: string | null;
  phonetic: boolean;
}

/** A shared-string item or inline string: plain `<t>` or rich-text runs in order; phonetic runs are excluded. */
function richString(container: XElement, invalid: () => never): RichString {
  let raw = '';
  let phonetic = false;
  for (const child of container.children) {
    if (isBlank(child)) continue;
    if (isS(child, 't')) raw += textContent(child as XElement, invalid);
    else if (isS(child, 'r')) {
      for (const part of (child as XElement).children) {
        if (isBlank(part) || isS(part, 'rPr')) continue;
        if (isS(part, 't')) raw += textContent(part as XElement, invalid);
        else invalid();
      }
    } else if (isS(child, 'rPh')) phonetic = true;
    else if (!isS(child, 'phoneticPr') && !isS(child, 'extLst')) invalid();
  }
  const decoded = decodeXstring(raw);
  return { raw, text: UNPAIRED_SURROGATE.test(decoded) ? null : decoded, phonetic };
}

// ---------------------------------------------------------------------------
// Number formats and the display subset
// ---------------------------------------------------------------------------
/** ECMA-376 Part 1, 18.8.30 built-in formats. Excel renders the date and time ones by locale; none of those is rendered here. */
const BUILTIN_FORMATS: Readonly<Record<number, string>> = Object.freeze({
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'mm-dd-yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
});

/** Exact decimal parts of a canonical plain number (no exponent, no redundant zeros), or null. */
function plainDecimal(raw: string): { sign: string; integer: string; fraction: string } | null {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(raw);
  if (!match) return null;
  const [, sign, integer, fraction = ''] = match;
  const digits = (integer + fraction).replace(/^0+/, '');
  // Excel keeps 15 significant digits; more would be rounded when shown. A negative zero would show as 0.
  if (digits.replace(/0+$/, '').length > 15 || (sign === '-' && digits === '')) return null;
  return { sign, integer, fraction };
}

/**
 * The display text of a numeric lexical value under a format code, or null
 * when showing it would need rounding, exponent expansion, a date, currency,
 * percent, grouping, sections or any format outside the subset.
 */
export function renderNumber(format: string | null, raw: string): string | null {
  if (format === null) return null;
  const value = plainDecimal(raw);
  if (!value) return null;
  const { sign, integer, fraction } = value;
  if (/^general$/i.test(format) || format === '@') {
    return !/0$/.test(fraction) && raw.length <= 11 ? raw : null;
  }
  const significantFraction = fraction.replace(/0+$/, '');
  if (/^0+$/.test(format)) {
    if (significantFraction !== '') return null;
    return sign + integer.padStart(format.length, '0');
  }
  const fixed = /^0\.(0{1,6})$/.exec(format);
  if (fixed) {
    const scale = fixed[1].length;
    if (significantFraction.length > scale) return null;
    return `${sign}${integer}.${significantFraction.padEnd(scale, '0')}`;
  }
  return null;
}

interface Styles {
  /** numFmtId of each cellXfs entry, or null when the package has no styles part. */
  xfs: number[] | null;
  custom: Map<number, string>;
}

function readStyles(root: XElement | null): Styles {
  const invalid = (): never => reject('corrupt', 'xlsx:styles_invalid');
  const custom = new Map<number, string>();
  if (root === null) return { xfs: null, custom };
  if (!isS(root, 'styleSheet')) invalid();
  const xfs: number[] = [];
  for (const child of elements(root)) {
    if (isS(child, 'numFmts')) {
      for (const format of elements(child)) {
        if (!isS(format, 'numFmt')) continue;
        const id = integerAttribute(format, 'numFmtId', invalid);
        const code = attribute(format, '', 'formatCode');
        if (id === null || code === null) invalid();
        custom.set(id!, code!);
      }
    } else if (isS(child, 'cellXfs')) {
      for (const xf of elements(child)) {
        if (isS(xf, 'xf')) xfs.push(integerAttribute(xf, 'numFmtId', invalid) ?? 0);
      }
    }
  }
  return { xfs, custom };
}

/** The format code of a cell style, or undefined when the style does not exist. */
function formatOf(styles: Styles, styleIndex: number | null): string | null | undefined {
  const index = styleIndex ?? 0;
  if (styles.xfs === null || styles.xfs.length === 0) return index === 0 ? 'General' : undefined;
  if (index >= styles.xfs.length) return styleIndex === null ? 'General' : undefined;
  const id = styles.xfs[index];
  const code = styles.custom.get(id) ?? BUILTIN_FORMATS[id] ?? null;
  return code !== null && code.length > L.text.maxFormatNameChars ? null : code;
}

// ---------------------------------------------------------------------------
// Worksheet reading
// ---------------------------------------------------------------------------
type Mark = { row: number; column: number; code: GapCode; detail: string };

interface FormulaRange { range: Range; master: string; kind: 'array' | 'unsupported' }

interface SheetResult {
  cells: ExtractedCell[];
  gaps: ExtractionGap[];
  passages: Passage[];
}

const NUMERIC = /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/;
const CELL_TYPES = new Set(['b', 'd', 'e', 'inlineStr', 'n', 's', 'str']);

/** Worksheet children that carry layout, view, print or protection settings, never cell content, and need no gap. */
const METADATA = new Set([
  'sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'sheetCalcPr', 'sheetProtection', 'protectedRanges',
  'sortState', 'customSheetViews', 'phoneticPr', 'printOptions', 'pageMargins', 'pageSetup', 'rowBreaks', 'colBreaks',
  'ignoredErrors', 'cellWatches', 'webPublishItems',
]);
/**
 * Worksheet containers whose entries can hold business rules or data that is
 * never read (validation lists and limits, table and column names, filter
 * values, consolidation sources, custom data, smart-tag values, extensions
 * such as x14 data validations), with the sheet-level gap each gets when it
 * has an entry. An empty container holds nothing.
 */
const UNREAD_CONTAINERS: Readonly<Record<string, string>> = Object.freeze({
  dataValidations: 'data_validation_not_read', tableParts: 'table_definition_not_read', autoFilter: 'filter_criteria_not_read',
  dataConsolidate: 'consolidation_not_read', customProperties: 'custom_properties_not_read', smartTags: 'smart_tags_not_read',
  extLst: 'extension_not_read',
});
/** Whether an unread container has an entry; an autoFilter only through a filter column (a sort alone holds no criteria). */
const hasEntry = (container: XElement) =>
  elements(container).some(child => container.local !== 'autoFilter' || isS(child, 'filterColumn'));
/** Worksheet children whose content is excluded, with the sheet-level gap each gets. */
const EXCLUDED: Readonly<Record<string, string>> = Object.freeze({
  drawing: 'drawing_excluded', legacyDrawing: 'drawing_excluded', picture: 'drawing_excluded',
  legacyDrawingHF: 'header_footer_not_read', drawingHF: 'header_footer_not_read', headerFooter: 'header_footer_not_read',
  oleObjects: 'embedded_object_excluded', controls: 'controls_excluded', conditionalFormatting: 'conditional_formatting_not_applied',
});

class SheetReader {
  private readonly invalid = (): never => reject('corrupt', 'xlsx:worksheet_invalid');
  private readonly cells = new Map<number, Map<number, ExtractedCell>>();
  private readonly rowHidden = new Map<number, boolean>();
  private readonly hiddenColumns = new Set<number>();
  private readonly marks: Mark[] = [];
  private readonly sheetGaps: ExtractionGap[] = [];
  private readonly rangeGaps: ExtractionGap[] = [];
  private readonly sharedMasters = new Map<string, { address: string; range: Range }>();
  private readonly formulaRanges: FormulaRange[] = [];
  private readonly merges: Range[] = [];
  /** Styles of present cells with no value, kept in case the cell becomes an emitted blank. */
  private readonly blankStyles = new Map<string, number | null>();
  private emitted = 0;

  constructor(
    private readonly sheet: number,
    private readonly root: XElement,
    private readonly relationships: ReadonlyMap<string, Relationship>,
    private readonly strings: readonly RichString[] | null,
    private readonly styles: Styles,
    private readonly dateSystem: '1900' | '1904',
    /** Cells already emitted from earlier sheets of the workbook. */
    private readonly cellsBefore: number,
  ) {}

  private sheetGap(code: GapCode, reason: string) {
    const detail = `xlsx:sheet${this.sheet}:${reason}`;
    if (!this.sheetGaps.some(gap => gap.detail === detail)) this.sheetGaps.push({ code, anchor: null, detail });
  }

  read(): SheetResult {
    if (this.root.uri === S_STRICT) reject('unsupported_format', 'xlsx:strict_ooxml_unsupported');
    if (!isS(this.root, 'worksheet')) this.invalid();
    for (const relationship of this.relationships.values()) {
      const reason = UNREAD_RELATIONSHIPS.get(relationship.type);
      if (reason !== undefined) this.sheetGap('unsupported_content', reason);
    }
    const children = this.root.children.filter(child => !isBlank(child));
    const sheetData = children.filter(child => isS(child, 'sheetData'));
    if (sheetData.length !== 1) this.invalid();
    // Columns, merges and formula ranges first: they decide how every cell reads.
    for (const child of children) {
      if (isS(child, 'cols')) this.columns(child as XElement);
      else if (isS(child, 'mergeCells')) this.mergeCells(child as XElement);
    }
    this.formulaMasters(sheetData[0] as XElement);
    this.sheetData(sheetData[0] as XElement);
    this.mergedCells();
    for (const child of children) {
      if (child.type === 'text') {
        this.sheetGap('unsupported_content', 'unsupported_element');
        continue;
      }
      if (child.uri === S && (child.local === 'sheetData' || child.local === 'cols' || child.local === 'mergeCells' || METADATA.has(child.local))) continue;
      if (isS(child, 'hyperlinks')) this.hyperlinks(child);
      else if (child.uri === S && Object.prototype.hasOwnProperty.call(UNREAD_CONTAINERS, child.local)) {
        if (hasEntry(child)) this.sheetGap('unsupported_content', UNREAD_CONTAINERS[child.local]);
      } else if (child.uri === S && Object.prototype.hasOwnProperty.call(EXCLUDED, child.local)) {
        if (child.local !== 'headerFooter' || elements(child).length > 0) this.sheetGap('unsupported_content', EXCLUDED[child.local]);
      } else this.sheetGap('unsupported_content', 'unsupported_element');
    }
    const cells = this.emittedCells();
    return { cells, gaps: [...this.sheetGaps, ...this.anchoredGaps()], passages: this.passages(cells) };
  }

  private columns(cols: XElement) {
    for (const col of elements(cols)) {
      if (!isS(col, 'col')) this.invalid();
      const min = integerAttribute(col, 'min', this.invalid, MAX_SHEET_COLUMN);
      const max = integerAttribute(col, 'max', this.invalid, MAX_SHEET_COLUMN);
      if (min === null || max === null || min < 1 || max < min) this.invalid();
      const hidden = booleanAttribute(col, 'hidden', this.invalid) === true
        || (booleanAttribute(col, 'customWidth', this.invalid) === true && Number(attribute(col, '', 'width')) === 0);
      if (!hidden) continue;
      // Only columns within the policy bound can hold extracted cells.
      for (let column = min!; column <= Math.min(max!, SP.maxColumns); column += 1) this.hiddenColumns.add(column);
    }
  }

  private mergeCells(mergeCells: XElement) {
    let area = 0;
    const covered = new Set<number>();
    for (const merge of elements(mergeCells)) {
      if (!isS(merge, 'mergeCell')) this.invalid();
      const range = parseRange(attribute(merge, '', 'ref') ?? '');
      if (!range || (range.first.row === range.last.row && range.first.column === range.last.column)) reject('corrupt', 'xlsx:merge_invalid');
      withinPolicy(range!.last.row, range!.last.column);
      area += (range!.last.row - range!.first.row + 1) * (range!.last.column - range!.first.column + 1);
      if (area > SP.maxNonemptyCellsPerWorkbook) reject('resource_limit', 'cell_limit_exceeded');
      // The area bound above keeps this set within the cell bound.
      for (let row = range!.first.row; row <= range!.last.row; row += 1) {
        for (let column = range!.first.column; column <= range!.last.column; column += 1) {
          const key = row * (SP.maxColumns + 1) + column;
          if (covered.has(key)) reject('corrupt', 'xlsx:merge_invalid');
          covered.add(key);
        }
      }
      this.merges.push(range!);
    }
  }

  /** Iterate `<row>`/`<c>` with their resolved positions, enforcing ascending order. */
  private *positions(sheetData: XElement): Generator<{ row: XElement; rowNumber: number; cell: XElement | null; column: number }> {
    let previousRow = 0;
    for (const row of sheetData.children) {
      if (isBlank(row)) continue;
      if (!isS(row, 'row')) this.invalid();
      const rowNumber = integerAttribute(row as XElement, 'r', this.invalid, MAX_SHEET_ROW) ?? previousRow + 1;
      if (rowNumber <= previousRow) this.invalid();
      previousRow = rowNumber;
      yield { row: row as XElement, rowNumber, cell: null, column: 0 };
      let previousColumn = 0;
      for (const cell of (row as XElement).children) {
        if (isBlank(cell) || isS(cell, 'extLst')) continue;
        if (!isS(cell, 'c')) this.invalid();
        const ref = attribute(cell as XElement, '', 'r');
        let column = previousColumn + 1;
        if (ref !== null) {
          const at = parseRef(ref);
          if (!at || at.row !== rowNumber) this.invalid();
          column = at!.column;
        }
        if (column <= previousColumn || column > MAX_SHEET_COLUMN) this.invalid();
        previousColumn = column;
        yield { row: row as XElement, rowNumber, cell: cell as XElement, column };
      }
    }
  }

  /** Shared-formula masters (by si) and array/data-table ranges, before any cell reads them. */
  private formulaMasters(sheetData: XElement) {
    for (const { rowNumber, cell, column } of this.positions(sheetData)) {
      const formula = cell && elements(cell).find(child => isS(child, 'f'));
      if (!formula) continue;
      const type = attribute(formula, '', 't') ?? 'normal';
      const ref = attribute(formula, '', 'ref');
      if (ref === null) continue;
      const range = parseRange(ref);
      if (!range) this.invalid();
      const address = formatA1(rowNumber, column);
      if (type === 'shared') {
        const si = attribute(formula, '', 'si');
        if (si === null || this.sharedMasters.has(si)) this.invalid();
        this.sharedMasters.set(si!, { address, range: range! });
      } else if (type === 'array' || type === 'dataTable') {
        this.formulaRanges.push({ range: range!, master: address, kind: type === 'array' ? 'array' : 'unsupported' });
      }
    }
  }

  private sheetData(sheetData: XElement) {
    for (const { row, rowNumber, cell, column } of this.positions(sheetData)) {
      if (!cell) {
        const hidden = booleanAttribute(row, 'hidden', this.invalid) === true
          || (booleanAttribute(row, 'customHeight', this.invalid) === true && Number(attribute(row, '', 'ht')) === 0);
        this.rowHidden.set(rowNumber, hidden);
        continue;
      }
      const record = this.cell(cell, rowNumber, column);
      if (record === null) continue;
      withinPolicy(rowNumber, column);
      let row2 = this.cells.get(rowNumber);
      if (!row2) this.cells.set(rowNumber, row2 = new Map());
      row2.set(column, record);
    }
  }

  /**
   * One more emitted cell. Every value cell is emitted, so bounding emitted
   * cells (values, span blanks and merged cells) at each insertion also bounds
   * nonempty cells, before any oversize allocation.
   */
  private count() {
    this.emitted += 1;
    if (this.cellsBefore + this.emitted > SP.maxNonemptyCellsPerWorkbook) reject('resource_limit', 'cell_limit_exceeded');
  }

  private mark(row: number, column: number, code: GapCode, detail: string) {
    this.marks.push({ row, column, code, detail });
  }

  /** One `<c>`; null for a present cell with no value, formula or inline string (it may become a blank later). */
  private cell(c: XElement, row: number, column: number): ExtractedCell | null {
    const address = formatA1(row, column);
    const type = attribute(c, '', 't') ?? 'n';
    if (!CELL_TYPES.has(type)) this.invalid();
    const styleIndex = integerAttribute(c, 's', this.invalid, 65_535);
    let v: string | null = null;
    let f: XElement | null = null;
    let inline: XElement | null = null;
    let unsupported = false;
    for (const child of c.children) {
      if (isBlank(child) || isS(child, 'extLst')) continue;
      if (isS(child, 'v') && v === null) v = textContent(child as XElement, this.invalid);
      else if (isS(child, 'f') && f === null) f = child as XElement;
      else if (isS(child, 'is') && inline === null) inline = child as XElement;
      else unsupported = true;
    }
    const valueCell = v !== null || f !== null || inline !== null;
    const array = f === null ? this.formulaRanges.find(item => inRange(item.range, row, column) && item.master !== address) : undefined;
    if (!valueCell && !unsupported) {
      this.blankStyles.set(`${row}:${column}`, styleIndex);
      return null;
    }
    this.count();

    const format = formatOf(this.styles, styleIndex);
    if (format === undefined) reject('corrupt', 'xlsx:style_missing');
    const record: ExtractedCell = {
      sheet: this.sheet, row, column, address, rawType: valueCell ? type : 'blank', rawValue: v, text: null, displayText: null,
      styleIndex, numberFormat: format ?? null, formula: null, formulaKind: 'none', formulaMaster: null, cachedValue: null,
      dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: false,
    };
    if (f !== null) this.formula(record, f);
    else if (array) {
      record.formula = '';
      record.formulaKind = array.kind;
      this.formulaGap(record);
    }
    if (record.formulaKind !== 'none') record.cachedValue = v;
    // Content that cannot be read leaves the value unavailable; the raw value and any formula stay.
    if (unsupported || attribute(c, '', 'vm') !== null) {
      this.mark(row, column, 'unsupported_content', unsupported ? 'xlsx:unsupported_element' : 'xlsx:rich_value_not_read');
      return this.bounded(record);
    }

    let text: string | null = null;
    let display: string | null = null;
    switch (type) {
      case 's': {
        if (v === null) break;
        if (!/^(0|[1-9][0-9]{0,9})$/.test(v) || this.strings === null || Number(v) >= this.strings.length) reject('corrupt', 'xlsx:shared_string_missing');
        const item = this.strings![Number(v)];
        text = this.stringText(item, row, column);
        display = text;
        break;
      }
      case 'inlineStr': {
        if (inline === null) break;
        const item = richString(inline, this.invalid);
        record.rawValue = item.raw;
        text = this.stringText(item, row, column);
        display = text;
        break;
      }
      case 'str':
        if (v === null) break;
        text = decodeXstring(v);
        if (UNPAIRED_SURROGATE.test(text)) {
          this.mark(row, column, 'invalid_encoding', 'xlsx:string_escape_invalid');
          text = null;
        }
        display = text;
        break;
      case 'b':
        if (v === null) break;
        if (v !== '0' && v !== '1') reject('corrupt', 'xlsx:cell_value_invalid');
        text = display = v === '1' ? 'TRUE' : 'FALSE';
        break;
      case 'e':
        text = display = v;
        break;
      case 'd':
        text = v;
        if (v !== null) this.mark(row, column, 'display_unavailable', 'xlsx:date_value_not_rendered');
        break;
      case 'n':
        if (v === null) break;
        if (!NUMERIC.test(v)) reject('corrupt', 'xlsx:cell_value_invalid');
        record.dateSystem = this.dateSystem;
        display = renderNumber(record.numberFormat, v);
        if (display === null) this.mark(row, column, 'display_unavailable', 'xlsx:number_format_not_rendered');
        text = display ?? v;
        break;
    }
    if (v === null && inline === null && record.formulaKind !== 'none') {
      this.mark(row, column, 'formula_not_evaluated', 'xlsx:formula_without_cached_value');
    }
    record.text = text;
    record.displayText = display;
    return this.bounded(record);
  }

  private stringText(item: RichString, row: number, column: number): string | null {
    if (item.phonetic) this.mark(row, column, 'unsupported_content', 'xlsx:phonetic_text_excluded');
    if (item.text === null) this.mark(row, column, 'invalid_encoding', 'xlsx:string_escape_invalid');
    return item.text;
  }

  private formula(record: ExtractedCell, f: XElement) {
    const type = attribute(f, '', 't') ?? 'normal';
    const text = textContent(f, this.invalid);
    record.formula = text;
    if (type === 'normal') record.formulaKind = 'plain';
    else if (type === 'array') record.formulaKind = 'array';
    else if (type === 'shared') {
      record.formulaKind = 'shared';
      const si = attribute(f, '', 'si');
      const master = si === null ? undefined : this.sharedMasters.get(si);
      if (master && master.address !== record.address) {
        if (inRange(master.range, record.row, record.column)) record.formulaMaster = master.address;
        else this.mark(record.row, record.column, 'corrupt', 'xlsx:shared_formula_master_missing');
      } else if (!master) this.mark(record.row, record.column, 'corrupt', 'xlsx:shared_formula_master_missing');
    } else record.formulaKind = 'unsupported';
    if (text.length > L.text.maxCellChars) {
      record.formula = '';
      record.formulaKind = 'unsupported';
      record.formulaMaster = null;
      this.mark(record.row, record.column, 'resource_limit', 'xlsx:formula_text_limit_exceeded');
    }
    this.formulaGap(record);
  }

  private formulaGap(record: ExtractedCell) {
    if (record.formulaKind === 'unsupported') this.mark(record.row, record.column, 'unsupported_content', 'xlsx:formula_type_unsupported');
    this.mark(record.row, record.column, 'formula_not_evaluated', 'xlsx:formula_cache_not_verified');
  }

  /** Values over the cell text bound leave the cell unavailable rather than truncated. */
  private bounded(record: ExtractedCell): ExtractedCell {
    const fields = ['rawValue', 'text', 'displayText', 'cachedValue'] as const;
    if (fields.some(field => (record[field]?.length ?? 0) > L.text.maxCellChars)) {
      for (const field of fields) record[field] = null;
      this.mark(record.row, record.column, 'resource_limit', 'cell_text_limit_exceeded');
    }
    return record;
  }

  private blank(row: number, column: number): ExtractedCell {
    const styleIndex = this.blankStyles.get(`${row}:${column}`) ?? null;
    const format = formatOf(this.styles, styleIndex);
    if (format === undefined) reject('corrupt', 'xlsx:style_missing');
    return {
      sheet: this.sheet, row, column, address: formatA1(row, column), rawType: 'blank', rawValue: null, text: '', displayText: '',
      styleIndex, numberFormat: this.blankStyles.has(`${row}:${column}`) ? format ?? null : null, formula: null, formulaKind: 'none',
      formulaMaster: null, cachedValue: null, dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: false,
    };
  }

  private put(record: ExtractedCell) {
    this.count();
    let row = this.cells.get(record.row);
    if (!row) this.cells.set(record.row, row = new Map());
    row.set(record.column, record);
  }

  /** Blanks inside each row's value span, then every merged range cell. */
  private mergedCells() {
    for (const [row, columns] of [...this.cells.entries()]) {
      const present = [...columns.keys()];
      for (let column = Math.min(...present) + 1; column < Math.max(...present); column += 1) {
        if (!columns.has(column)) this.put(this.blank(row, column));
      }
    }
    for (const range of this.merges) {
      const master = formatA1(range.first.row, range.first.column);
      for (let row = range.first.row; row <= range.last.row; row += 1) {
        for (let column = range.first.column; column <= range.last.column; column += 1) {
          const existing = this.cells.get(row)?.get(column);
          const record = existing ?? this.blank(row, column);
          if (!existing) this.put(record);
          if (row === range.first.row && column === range.first.column) continue;
          record.mergedMaster = master;
          if (record.rawType !== 'blank') this.mark(row, column, 'hidden_content_excluded', 'xlsx:merged_follower_value_excluded');
          record.text = null;
          record.displayText = null;
        }
      }
    }
  }

  private hyperlinks(hyperlinks: XElement) {
    for (const link of elements(hyperlinks)) {
      if (!isS(link, 'hyperlink')) continue;
      const id = attribute(link, R, 'id');
      if (id === null) continue;
      const range = parseRange(attribute(link, '', 'ref') ?? '');
      if (!range) this.invalid();
      const last = { row: Math.min(range!.last.row, SP.maxRowsPerSheet), column: Math.min(range!.last.column, SP.maxColumns) };
      if (range!.first.row > last.row || range!.first.column > last.column) continue;
      const known = this.relationships.get(id);
      const anchor = xlsxAnchor(this.sheet, range!.first, last);
      if (known?.type === HYPERLINK) this.rangeGaps.push({ code: 'unsupported_content', anchor, detail: 'xlsx:hyperlink_target_not_followed' });
      else this.rangeGaps.push({ code: 'corrupt', anchor, detail: 'xlsx:relationship_missing' });
    }
  }

  private emittedCells(): ExtractedCell[] {
    const cells: ExtractedCell[] = [];
    for (const row of [...this.cells.keys()].sort((left, right) => left - right)) {
      const columns = this.cells.get(row)!;
      for (const column of [...columns.keys()].sort((left, right) => left - right)) {
        const record = columns.get(column)!;
        withinPolicy(row, column);
        const rowHidden = this.rowHidden.get(row) === true;
        if (rowHidden || this.hiddenColumns.has(column)) {
          record.hidden = true;
          this.mark(row, column, 'hidden_content_excluded', rowHidden ? 'xlsx:hidden_row_excluded' : 'xlsx:hidden_column_excluded');
        }
        cells.push(record);
      }
    }
    return cells;
  }

  /** Cell marks merged into rectangles (runs in a row, then identical runs in consecutive rows), plus range gaps, in position order. */
  private anchoredGaps(): ExtractionGap[] {
    const keyed = new Map<string, Mark[]>();
    for (const mark of this.marks) {
      const key = `${mark.code}|${mark.detail}`;
      const list = keyed.get(key) ?? [];
      list.push(mark);
      keyed.set(key, list);
    }
    const rectangles: { range: Range; code: GapCode; detail: string }[] = [];
    for (const list of keyed.values()) {
      const cells = [...new Set(list.map(mark => `${mark.row}:${mark.column}`))]
        .map(key => key.split(':').map(Number) as [number, number])
        .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
      const open = new Map<string, Range>();
      let runs: Range[] = [];
      const flushRow = (row: number) => {
        const next = new Map<string, Range>();
        for (const run of runs) {
          const span = `${run.first.column}:${run.last.column}`;
          const above = open.get(span);
          if (above && above.last.row === row - 1) {
            above.last = { row, column: run.last.column };
            next.set(span, above);
            open.delete(span);
          } else {
            const range = { first: { ...run.first }, last: { ...run.last } };
            rectangles.push({ range, code: list[0].code, detail: list[0].detail });
            next.set(span, range);
          }
        }
        open.clear();
        for (const [span, range] of next) open.set(span, range);
        runs = [];
      };
      let currentRow = 0;
      for (const [row, column] of cells) {
        if (row !== currentRow) {
          if (currentRow !== 0) flushRow(currentRow);
          if (row !== currentRow + 1) open.clear();
          currentRow = row;
        }
        const last = runs[runs.length - 1];
        if (last && last.last.column === column - 1) last.last = { row, column };
        else runs.push({ first: { row, column }, last: { row, column } });
      }
      if (currentRow !== 0) flushRow(currentRow);
    }
    const gaps = [
      ...rectangles.map(item => ({ code: item.code, anchor: xlsxAnchor(this.sheet, item.range.first, item.range.last), detail: item.detail })),
      ...this.rangeGaps,
    ];
    const position = (gap: ExtractionGap) => {
      const anchor = gap.anchor as Extract<Anchor, { kind: 'xlsx' }>;
      const first = parseRef(anchor.firstCell)!;
      const last = parseRef(anchor.lastCell)!;
      return [first.row, first.column, last.row, last.column];
    };
    return gaps.sort((left, right) => {
      const [a, b] = [position(left), position(right)];
      for (let index = 0; index < 4; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
      return left.code < right.code ? -1 : left.code > right.code ? 1 : left.detail < right.detail ? -1 : left.detail > right.detail ? 1 : 0;
    });
  }

  /** Row fragments on this visible worksheet; row 1 is header context. */
  private passages(cells: readonly ExtractedCell[]): Passage[] {
    const byRow = new Map<number, ExtractedCell[]>();
    for (const cell of cells) {
      const row = byRow.get(cell.row) ?? [];
      row.push(cell);
      byRow.set(cell.row, row);
    }
    const passages: Passage[] = [];
    const headerFragments: { fragment: RowFragment; passageId: string }[] = [];
    const boundaries = new Set<number>();
    for (const [row, rowCells] of [...byRow.entries()].sort((left, right) => left[0] - right[0])) {
      const texts = new Array<string | null>(rowCells[rowCells.length - 1].column).fill(null);
      for (const cell of rowCells) texts[cell.column - 1] = cell.hidden || cell.mergedMaster !== null ? null : cell.text;
      const fragments = groupRowFragments(texts, row === 1 ? new Set() : boundaries);
      if (passages.length + fragments.length > L.structural.maxPassagesPerExtraction) reject('resource_limit', 'passage_limit_exceeded');
      fragments.forEach((fragment, part) => {
        const passageId = fragments.length === 1 ? `s${this.sheet}r${row}` : `s${this.sheet}r${row}.${part + 1}`;
        const header = headerFragments.find(item => item.fragment.firstColumn <= fragment.firstColumn && fragment.lastColumn <= item.fragment.lastColumn);
        passages.push({
          passageId,
          anchor: xlsxAnchor(this.sheet, { row, column: fragment.firstColumn }, { row, column: fragment.lastColumn }),
          text: texts.slice(fragment.firstColumn - 1, fragment.lastColumn).join('\t'),
          contextPassageIds: row === 1 || !header ? [] : [header.passageId],
          // Row 1 is header context, not an independent business claim.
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
    return passages;
  }
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------
interface SheetEntry { name: string; hidden: boolean; relationshipId: string }

const printable = (text: string) => [...text].every(character => {
  const code = character.codePointAt(0) ?? 0;
  return code > 31 && code !== 127;
});

function readWorkbook(root: XElement): { sheets: SheetEntry[]; dateSystem: '1900' | '1904'; userNames: boolean } {
  const invalid = (): never => reject('corrupt', 'xlsx:workbook_invalid');
  if (root.uri === S_STRICT) reject('unsupported_format', 'xlsx:strict_ooxml_unsupported');
  if (!isS(root, 'workbook')) invalid();
  const properties = elements(root).find(child => isS(child, 'workbookPr'));
  const dateSystem = properties && booleanAttribute(properties, 'date1904', invalid) === true ? '1904' : '1900';
  const lists = elements(root).filter(child => isS(child, 'sheets'));
  if (lists.length !== 1) invalid();
  const sheets: SheetEntry[] = [];
  for (const child of lists[0].children) {
    if (isBlank(child)) continue;
    if (!isS(child, 'sheet')) invalid();
    if (sheets.length >= SP.maxSheets) reject('resource_limit', 'sheet_limit_exceeded');
    const sheet = child as XElement;
    const name = attribute(sheet, '', 'name');
    const state = attribute(sheet, '', 'state') ?? 'visible';
    const relationshipId = attribute(sheet, R, 'id');
    if (name === null || name.length === 0 || name.length > L.structural.maxLabelChars || !printable(name)
      || relationshipId === null || !['visible', 'hidden', 'veryHidden'].includes(state)) {
      invalid();
    }
    sheets.push({ name: name!, hidden: state !== 'visible', relationshipId: relationshipId! });
  }
  // Built-in `_xlnm.` names (print area, filter database) are settings; any other name can hold a business constant or formula.
  const userNames = elements(root).some(child => isS(child, 'definedNames')
    && elements(child).some(name => !isS(name, 'definedName') || !(attribute(name, '', 'name') ?? '').startsWith('_xlnm.')));
  return { sheets, dateSystem, userNames };
}

/** The single workbook relationship of a type, or null; a duplicate or a missing target part is corrupt. */
function workbookPart(ooxml: OoxmlPackage, relationships: ReadonlyMap<string, Relationship>, type: string, detail: string): string | null {
  const matches = [...relationships.values()].filter(item => item.type === type);
  if (matches.length === 0) return null;
  if (matches.length > 1 || matches[0].target === null || !ooxml.has(matches[0].target)) reject('corrupt', detail);
  return matches[0].target;
}

async function readSharedStrings(ooxml: OoxmlPackage, part: string | null): Promise<RichString[] | null> {
  if (part === null) return null;
  const invalid = (): never => reject('corrupt', 'xlsx:shared_strings_invalid');
  const root = (await ooxml.parse(part))!;
  if (!isS(root, 'sst')) invalid();
  const strings: RichString[] = [];
  for (const child of root.children) {
    if (isBlank(child) || isS(child, 'extLst')) continue;
    if (!isS(child, 'si')) invalid();
    strings.push(richString(child as XElement, invalid));
  }
  return strings;
}

/**
 * Extract an XLSX from its bounded, preflighted parts (XML and relationship
 * parts only) and the names of every archive entry. Always returns an
 * extraction: the evidence, or zero evidence and the gap that explains why.
 */
export async function extractXlsxPackage(parts: ReadonlyMap<string, Uint8Array>, entryNames: readonly string[]): Promise<Extraction> {
  try {
    if (entryNames.some(isActiveEntry)) reject('unsupported_content', 'xlsx:active_content');
    const ooxml = new OoxmlPackage(parts, 'xlsx');
    await ooxml.readRelationships();
    const mainPart = ooxml.mainPart();
    await ooxml.checkContentTypes(mainPart, SPREADSHEET_MAIN_TYPES);

    const { sheets, dateSystem, userNames } = readWorkbook((await ooxml.parse(mainPart))!);
    const relationships = ooxml.relationshipsOf(mainPart);
    const strings = await readSharedStrings(ooxml, workbookPart(ooxml, relationships, REL_SHARED_STRINGS, 'xlsx:shared_strings_invalid'));
    const stylesPart = workbookPart(ooxml, relationships, REL_STYLES, 'xlsx:styles_invalid');
    const styles = readStyles(stylesPart === null ? null : await ooxml.parse(stylesPart));

    const cells: ExtractedCell[] = [];
    const passages: Passage[] = [];
    const gaps: ExtractionGap[] = userNames ? [{ code: 'unsupported_content', anchor: null, detail: 'xlsx:workbook:defined_names_not_read' }] : [];
    for (const [index, entry] of sheets.entries()) {
      const sheet = index + 1;
      if (entry.hidden) {
        gaps.push({ code: 'hidden_content_excluded', anchor: null, detail: `xlsx:sheet${sheet}:hidden_sheet_excluded` });
        continue;
      }
      const relationship = relationships.get(entry.relationshipId);
      if (!relationship || relationship.target === null || !ooxml.has(relationship.target)) reject('corrupt', 'xlsx:sheet_part_missing');
      if (relationship!.type === REL_CHARTSHEET || relationship!.type === REL_DIALOGSHEET) {
        const kind = relationship!.type === REL_CHARTSHEET ? 'chart' : 'dialog';
        gaps.push({ code: 'unsupported_content', anchor: null, detail: `xlsx:sheet${sheet}:${kind}_sheet_excluded` });
        continue;
      }
      if (relationship!.type !== REL_WORKSHEET) reject('corrupt', 'xlsx:sheet_part_missing');
      const root = (await ooxml.parse(relationship!.target!))!;
      const result = new SheetReader(sheet, root, ooxml.relationshipsOf(relationship!.target!), strings, styles, dateSystem, cells.length).read();
      if (passages.length + result.passages.length > L.structural.maxPassagesPerExtraction) reject('resource_limit', 'passage_limit_exceeded');
      cells.push(...result.cells);
      passages.push(...result.passages);
      gaps.push(...result.gaps);
      if (gaps.length > L.structural.maxGapsPerExtraction) reject('resource_limit', 'gap_limit_exceeded');
    }
    if (gaps.length > L.structural.maxGapsPerExtraction) reject('resource_limit', 'gap_limit_exceeded');

    // The same per-file charge the packet contract applies: every passage here is an exact quote of its cells.
    const surface = cells.reduce((sum, cell) => {
      const seen = new Set<string>();
      for (const value of [cell.rawValue, cell.text, cell.displayText, cell.formula, cell.cachedValue]) if (value !== null) seen.add(value);
      return sum + [...seen].reduce((total, value) => total + value.length, 0);
    }, 0);
    const passageChars = passages.reduce((sum, passage) => sum + passage.text.length, 0);
    if (Math.max(surface, passageChars) > L.text.maxCharsPerFile) reject('resource_limit', 'file_text_limit_exceeded');

    return {
      schemaVersion: 1,
      parserId: XLSX_PARSER_ID,
      parserVersion: XLSX_PARSER_POLICY,
      policyVersion: DISCOVERY_POLICY_VERSION,
      passages,
      cells,
      pdfRuns: [],
      gaps,
      inventory: { sheets: sheets.map(entry => entry.name), hiddenSheets: sheets.flatMap((entry, index) => (entry.hidden ? [index + 1] : [])), pages: null },
    };
  } catch (error) {
    if (error instanceof OoxmlRejection) return gapExtraction('xlsx', XLSX_PARSER_ID, XLSX_PARSER_POLICY, { code: error.code, detail: error.detail });
    throw error;
  }
}
