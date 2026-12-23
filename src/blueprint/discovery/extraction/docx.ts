import type { Anchor, Extraction, ExtractionGap, GapCode, Passage } from '../contracts';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';
import {
  attribute, descendants, elements, is, isActiveEntry, isBlank, OoxmlPackage, OoxmlRejection, R, reject,
  type NamedElement, type Relationship, type XElement, type XNode,
} from './ooxml';
import { gapExtraction, splitSpan } from './text';

/**
 * DOCX extraction (specification sections 3, 4 and 5), from the parts the
 * bounded ZIP reader retained after every one passed the SAX preflight.
 *
 * - Parts are read through the shared OOXML package layer (ooxml.ts): the
 *   validated tree from xml2js's ordered children and attribute objects,
 *   matched by namespace URI and local name, and its whole-file package
 *   rejections (macros or ActiveX, External relationships other than
 *   hyperlinks, escaping or scheme-bearing targets). Transitional
 *   WordprocessingML only: a strict-namespace package is an unsupported
 *   format, not an empty success.
 * - Blocks are the body's paragraphs and tables in document order, numbered
 *   1.. (the anchor `block`). Content controls (`w:sdt`) are transparent.
 *   Any other body-level element takes a block number, yields no text and
 *   gets an unsupported_content gap. A paragraph passage is `b<n>`; a table
 *   cell passage is `b<n>r<r>c<c>`, rows and cells counted 1.. by `w:tr` and
 *   `w:tc`. A cell's paragraphs join with a line break. Row 1 is header
 *   context only (ineligible); every other cell's context is the header cell
 *   over its grid column plus the other cells of its row, the nearest first
 *   (ties go left) up to the context bound. An empty paragraph or cell has
 *   no passage. Text over the passage bound splits into abutting pieces
 *   `<id>.<k>` that the block anchor quotes whole.
 * - Run text is `w:t` (split text nodes joined exactly), `w:tab`/`w:ptab`
 *   as a tab, `w:br`/`w:cr` as a line break and `w:noBreakHyphen` as
 *   U+2011; a soft hyphen is invisible and omitted. Hyperlink, field-result
 *   and content-control runs are read in place.
 * - Excluded material always gets a gap at its block or cell anchor (headers
 *   and footers at none). Material that makes the remaining text an
 *   unreliable reading also makes that anchor ineligible for screening:
 *   tracked revisions (both inserted and deleted text are excluded, and
 *   property changes count too), unknown elements and stray text.
 *   Material beside complete text leaves it eligible: footnote, endnote and
 *   comment references, textboxes, drawings, embedded objects, nested
 *   tables, field codes (their cached results are kept but not evaluated),
 *   list labels that are not rendered, directly hidden (`w:vanish`) text and
 *   hyperlink targets. A relationship ID that resolves to nothing is a
 *   corrupt gap at its anchor.
 * - Not detected: formatting that comes from styles (style-hidden text,
 *   style-numbered lists), and text drawn inside images.
 * - Over-limit text, passage or gap counts, and block, row or cell numbers
 *   beyond the anchor bound (empty ones count), end the file with a
 *   resource_limit gap and no partial evidence.
 */
const L = DISCOVERY_LIMITS;
const S = L.structural;

export const DOCX_PARSER_ID = 'blueprint-docx';
/** The locked xml2js and sax versions convert the XML, so they are part of the parser version (checked against the installed packages in tests). */
export const DOCX_PARSER_POLICY = '1.0.0+xml2js-0.6.2+sax-1.6.1';

const W ='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W_STRICT = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const O = 'urn:schemas-microsoft-com:office:office';
export const WORD_MAIN_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
]);

const isW = (node: XNode, local: string): node is NamedElement => is(node, W, local);

/** A WordprocessingML on/off property: present means on unless w:val is false, 0 or off. */
function isOn(element: XElement | undefined): boolean {
  if (!element) return false;
  const value = attribute(element, W, 'val');
  return value === null || !['false', '0', 'off'].includes(value);
}

// ---------------------------------------------------------------------------
// Body walk
// ---------------------------------------------------------------------------
type DocxAnchor = Extract<Anchor, { kind: 'docx' }>;

/** Text gathered for one anchor: a paragraph block, or a table cell (several paragraphs). */
class Collector {
  private readonly paragraphs: string[][] = [];
  ineligible = false;

  constructor(readonly anchor: DocxAnchor) {}

  startParagraph() {
    this.paragraphs.push([]);
  }

  append(text: string) {
    if (this.paragraphs.length === 0) this.startParagraph();
    this.paragraphs[this.paragraphs.length - 1].push(text);
  }

  text(): string {
    return this.paragraphs.map(parts => parts.join('')).join('\n');
  }
}

/** Range markers and bookkeeping that carry no text, wherever they appear. */
const MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'proofErr', 'permStart', 'permEnd', 'commentRangeStart', 'commentRangeEnd',
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
]);
const REVISIONS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
const PROPERTY_REVISIONS = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'rPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'cellIns', 'cellDel', 'cellMerge']);
const isMarker = (node: XNode) => node.type === 'element' && node.uri === W && MARKERS.has(node.local);

interface CellRecord { cell: number; gridStart: number; gridSpan: number; collector: Collector }

/** A small non-negative integer w:val of a property element (w:gridBefore, w:gridSpan), else the fallback. */
function gridValue(properties: XElement | undefined, local: string, fallback: number): number {
  const element = properties ? elements(properties).find(child => isW(child, local)) : undefined;
  const value = element ? attribute(element, W, 'val') : null;
  return value !== null && /^\d{1,4}$/.test(value) ? Number(value) : fallback;
}

class DocxBuilder {
  readonly passages: Passage[] = [];
  readonly gaps: ExtractionGap[] = [];
  private readonly gapKeys = new Set<string>();
  private chars = 0;
  private block = 0;

  constructor(private readonly relationships: ReadonlyMap<string, Relationship>) {}

  private gap(code: GapCode, anchor: DocxAnchor | null, detail: string) {
    const key = `${code}|${detail}|${anchor ? `${anchor.block}:${anchor.row ?? ''}:${anchor.cell ?? ''}` : ''}`;
    if (this.gapKeys.has(key)) return;
    if (this.gaps.length >= S.maxGapsPerExtraction) reject('resource_limit', 'gap_limit_exceeded');
    this.gapKeys.add(key);
    this.gaps.push({ code, anchor, detail });
  }

  /** Excluded material that leaves the collected text a complete reading. */
  private excluded(collector: Collector, detail: string, code: GapCode = 'unsupported_content') {
    this.gap(code, collector.anchor, detail);
  }

  /** Excluded material that makes the collected text an unreliable reading. */
  private unreliable(collector: Collector, detail: string) {
    collector.ineligible = true;
    this.gap('unsupported_content', collector.anchor, detail);
  }

  private anchor(block: number, row: number | null = null, cell: number | null = null): DocxAnchor {
    return { kind: 'docx', block, row, cell };
  }

  private emit(id: string, collector: Collector, contextPassageIds: string[], eligible: boolean) {
    const text = collector.text();
    if (text === '') return;
    this.chars += text.length;
    if (this.chars > L.text.maxCharsPerFile) reject('resource_limit', 'file_text_limit_exceeded');
    const pieces = splitSpan(text, { start: 0, end: text.length }, L.text.maxPassageChars);
    if (this.passages.length + pieces.length > S.maxPassagesPerExtraction) reject('resource_limit', 'passage_limit_exceeded');
    pieces.forEach((piece, index) => this.passages.push({
      passageId: pieces.length === 1 ? id : `${id}.${index + 1}`,
      anchor: collector.anchor,
      text: text.slice(piece.start, piece.end),
      contextPassageIds,
      eligibleForScreening: eligible && !collector.ineligible,
    }));
  }

  /** The first passage ID a collector's text will get, or null when it has none. */
  private firstId(id: string, collector: Collector): string | null {
    const length = collector.text().length;
    if (length === 0) return null;
    return length > L.text.maxPassageChars ? `${id}.1` : id;
  }

  /** Body-level content: paragraphs and tables number blocks; content controls are transparent. */
  body(children: readonly XNode[]) {
    for (const node of children) {
      if (isBlank(node) || isMarker(node)) continue;
      if (node.type === 'text') {
        this.gap('unsupported_content', null, 'docx:unexpected_text');
        continue;
      }
      if (isW(node, 'sectPr')) {
        this.sectionProperties(node);
        continue;
      }
      if (isW(node, 'sdt')) {
        this.body(this.controlContent(node, null));
        continue;
      }
      if (this.block >= S.maxPassagesPerExtraction) reject('resource_limit', 'block_limit_exceeded');
      this.block += 1;
      if (isW(node, 'p')) {
        const collector = new Collector(this.anchor(this.block));
        this.paragraph(node, collector);
        this.emit(`b${this.block}`, collector, [], true);
      } else if (isW(node, 'tbl')) {
        this.table(node, this.block);
      } else if (node.uri === W && REVISIONS.has(node.local)) {
        this.gap('unsupported_content', this.anchor(this.block), 'docx:revision_excluded');
      } else {
        this.gap('unsupported_content', this.anchor(this.block), 'docx:unsupported_element');
      }
    }
  }

  /** The children of a content control's `w:sdtContent`; its properties are ignored. */
  private controlContent(sdt: XElement, collector: Collector | null): XNode[] {
    const content: XNode[] = [];
    for (const child of sdt.children) {
      if (isBlank(child) || isW(child, 'sdtPr') || isW(child, 'sdtEndPr')) continue;
      if (isW(child, 'sdtContent')) content.push(...child.children);
      else if (collector) this.unreliable(collector, 'docx:unsupported_element');
      else this.gap('unsupported_content', null, 'docx:unsupported_element');
    }
    return content;
  }

  private sectionProperties(sectPr: XElement) {
    for (const child of elements(sectPr)) {
      const kind = isW(child, 'headerReference') ? 'header' : isW(child, 'footerReference') ? 'footer' : null;
      if (!kind) continue;
      const id = attribute(child, R, 'id');
      if (id === null || !this.relationships.has(id)) this.gap('corrupt', null, 'docx:relationship_missing');
      else this.gap('unsupported_content', null, `docx:${kind}_not_read`);
    }
  }

  private paragraph(p: XElement, collector: Collector) {
    collector.startParagraph();
    for (const child of p.children) {
      if (isW(child, 'pPr')) this.paragraphProperties(child, collector);
      else this.inline(child, collector);
    }
  }

  private paragraphProperties(pPr: XElement, collector: Collector) {
    for (const child of elements(pPr)) {
      if (isW(child, 'numPr')) this.excluded(collector, 'docx:list_label_not_rendered');
      if (isW(child, 'sectPr')) this.sectionProperties(child);
    }
    if ([...descendants(pPr)].some(node => node.uri === W && PROPERTY_REVISIONS.has(node.local))) this.unreliable(collector, 'docx:revision_excluded');
  }

  /** Paragraph content: runs and the inline containers that hold them. */
  private inline(node: XNode, collector: Collector) {
    if (isBlank(node) || isMarker(node)) return;
    if (node.type === 'text') return this.unreliable(collector, 'docx:unexpected_text');
    if (isW(node, 'r')) return this.run(node, collector);
    if (isW(node, 'hyperlink')) {
      const id = attribute(node, R, 'id');
      if (id !== null) {
        if (this.relationships.has(id)) this.excluded(collector, 'docx:hyperlink_target_not_followed');
        else this.excluded(collector, 'docx:relationship_missing', 'corrupt');
      }
      for (const child of node.children) this.inline(child, collector);
      return;
    }
    if (isW(node, 'fldSimple')) {
      this.excluded(collector, 'docx:field_result_not_evaluated');
      for (const child of node.children) this.inline(child, collector);
      return;
    }
    if (isW(node, 'sdt')) {
      for (const child of this.controlContent(node, collector)) this.inline(child, collector);
      return;
    }
    if (node.uri === W && REVISIONS.has(node.local)) return this.unreliable(collector, 'docx:revision_excluded');
    if (is(node, MC, 'AlternateContent')) return this.object(node, collector);
    this.unreliable(collector, 'docx:unsupported_element');
  }

  private run(r: XElement, collector: Collector) {
    const properties = elements(r).find(child => isW(child, 'rPr'));
    if (properties) {
      if (isOn(elements(properties).find(child => isW(child, 'vanish')))) {
        this.excluded(collector, 'docx:hidden_text_excluded', 'hidden_content_excluded');
        return;
      }
      if ([...descendants(properties)].some(node => node.uri === W && PROPERTY_REVISIONS.has(node.local))) {
        this.unreliable(collector, 'docx:revision_excluded');
      }
    }
    for (const child of r.children) {
      if (isBlank(child) || isMarker(child) || child === properties) continue;
      if (child.type === 'text') {
        this.unreliable(collector, 'docx:unexpected_text');
        continue;
      }
      if (child.uri === W) {
        switch (child.local) {
          case 't':
            collector.append(this.text(child, collector));
            continue;
          case 'tab':
          case 'ptab':
            collector.append('\t');
            continue;
          case 'br':
          case 'cr':
            collector.append('\n');
            continue;
          case 'noBreakHyphen':
            collector.append('‑');
            continue;
          case 'softHyphen':
          case 'lastRenderedPageBreak':
          case 'fldChar':
            continue;
          case 'instrText':
            this.excluded(collector, 'docx:field_result_not_evaluated');
            continue;
          case 'delText':
          case 'delInstrText':
            this.unreliable(collector, 'docx:revision_excluded');
            continue;
          case 'footnoteReference':
            this.excluded(collector, 'docx:footnote_excluded');
            continue;
          case 'endnoteReference':
            this.excluded(collector, 'docx:endnote_excluded');
            continue;
          case 'commentReference':
            this.excluded(collector, 'docx:comment_excluded');
            continue;
          case 'drawing':
          case 'pict':
          case 'object':
            this.object(child, collector);
            continue;
        }
      }
      if (is(child, MC, 'AlternateContent')) {
        this.object(child, collector);
        continue;
      }
      this.unreliable(collector, 'docx:unsupported_element');
    }
  }

  /** The characters of one `w:t`: its text nodes joined exactly as split at entity and CDATA boundaries. */
  private text(t: XElement, collector: Collector): string {
    let text = '';
    for (const child of t.children) {
      if (child.type === 'text') text += child.text;
      else this.unreliable(collector, 'docx:unsupported_element');
    }
    return text;
  }

  /**
   * A drawing, VML picture, OLE object or alternate-content group: nothing
   * inside is read as text. ActiveX rejects the file; every relationship ID
   * it names must resolve.
   */
  private object(node: XElement, collector: Collector) {
    const inner = [node, ...descendants(node)];
    if (inner.some(element => isW(element, 'control'))) reject('unsupported_content', 'docx:active_content');
    for (const element of inner) {
      for (const item of element.attributes) {
        if (item.uri === R && !this.relationships.has(item.value)) this.excluded(collector, 'docx:relationship_missing', 'corrupt');
      }
    }
    if (inner.some(element => isW(element, 'txbxContent'))) this.excluded(collector, 'docx:textbox_excluded');
    else if (inner.some(element => isW(element, 'object') || is(element, O, 'OLEObject'))) this.excluded(collector, 'docx:embedded_object_excluded');
    else this.excluded(collector, 'docx:drawing_excluded');
  }

  private table(tbl: XElement, block: number) {
    const rows: CellRecord[][] = [];
    for (const child of tbl.children) {
      if (isBlank(child) || isMarker(child) || isW(child, 'tblPr') || isW(child, 'tblGrid')) continue;
      if (isW(child, 'tr')) {
        if (rows.length >= S.maxPassagesPerExtraction) reject('resource_limit', 'table_limit_exceeded');
        rows.push(this.row(child, block, rows.length + 1));
      }
      else this.gap('unsupported_content', this.anchor(block), child.type === 'text' ? 'docx:unexpected_text' : 'docx:unsupported_element');
    }

    const id = (row: number, cell: number) => `b${block}r${row}c${cell}`;
    const header = rows[0] ?? [];
    rows.forEach((cells, rowIndex) => {
      const rowNumber = rowIndex + 1;
      for (const record of cells) {
        let context: string[] = [];
        if (rowNumber > 1) {
          const over = header.find(item => item.gridStart <= record.gridStart && record.gridStart < item.gridStart + item.gridSpan);
          const headerId = over ? this.firstId(id(1, over.cell), over.collector) : null;
          const siblings = cells
            .filter(item => item !== record)
            .map(item => ({ cell: item.cell, passage: this.firstId(id(rowNumber, item.cell), item.collector) }))
            .filter((item): item is { cell: number; passage: string } => item.passage !== null);
          const slots = S.maxContextPassages - (headerId ? 1 : 0);
          const nearest = [...siblings]
            .sort((left, right) => Math.abs(left.cell - record.cell) - Math.abs(right.cell - record.cell) || left.cell - right.cell)
            .slice(0, slots)
            .sort((left, right) => left.cell - right.cell);
          context = [...(headerId ? [headerId] : []), ...nearest.map(item => item.passage)];
        }
        this.emit(id(rowNumber, record.cell), record.collector, context, rowNumber > 1);
      }
    });
  }

  private row(tr: XElement, block: number, row: number): CellRecord[] {
    const cells: CellRecord[] = [];
    const properties = elements(tr).find(child => isW(child, 'trPr'));
    let grid = gridValue(properties, 'gridBefore', 0);
    const rowRevised = properties !== undefined && [...descendants(properties)].some(node => node.uri === W && PROPERTY_REVISIONS.has(node.local));
    for (const child of tr.children) {
      if (isBlank(child) || isMarker(child) || child === properties) continue;
      if (child.type === 'text') {
        this.gap('unsupported_content', this.anchor(block), 'docx:unexpected_text');
        continue;
      }
      if (child.uri === W && child.local === 'tblPrEx') continue;
      if (child.uri !== W || child.local !== 'tc') {
        this.gap('unsupported_content', this.anchor(block), 'docx:unsupported_element');
        continue;
      }
      if (cells.length >= S.maxPassagesPerExtraction) reject('resource_limit', 'table_limit_exceeded');
      const collector = new Collector(this.anchor(block, row, cells.length + 1));
      const cellProperties = elements(child).find(item => isW(item, 'tcPr'));
      const gridSpan = Math.max(1, gridValue(cellProperties, 'gridSpan', 1));
      if (rowRevised || (cellProperties && [...descendants(cellProperties)].some(node => node.uri === W && PROPERTY_REVISIONS.has(node.local)))) {
        this.unreliable(collector, 'docx:revision_excluded');
      }
      this.cellContent(child.children.filter(item => item !== cellProperties), collector);
      cells.push({ cell: cells.length + 1, gridStart: grid, gridSpan, collector });
      grid += gridSpan;
    }
    return cells;
  }

  /** Block-level content inside a cell: its paragraphs join with line breaks; a nested table is excluded. */
  private cellContent(children: readonly XNode[], collector: Collector) {
    for (const child of children) {
      if (isBlank(child) || isMarker(child)) continue;
      if (child.type === 'text') {
        this.unreliable(collector, 'docx:unexpected_text');
        continue;
      }
      const local = child.uri === W ? child.local : null;
      if (local === 'p') this.paragraph(child, collector);
      else if (local === 'tbl') this.excluded(collector, 'docx:nested_table_excluded');
      else if (local === 'sdt') this.cellContent(this.controlContent(child, collector), collector);
      else if (local !== null && REVISIONS.has(local)) this.unreliable(collector, 'docx:revision_excluded');
      else this.unreliable(collector, 'docx:unsupported_element');
    }
  }
}

/**
 * Extract a DOCX from its bounded, preflighted parts (XML and relationship
 * parts only) and the names of every archive entry. Always returns an
 * extraction: the evidence, or zero evidence and the gap that explains why.
 */
export async function extractDocxPackage(parts: ReadonlyMap<string, Uint8Array>, entryNames: readonly string[]): Promise<Extraction> {
  try {
    if (entryNames.some(isActiveEntry)) reject('unsupported_content', 'docx:active_content');
    const ooxml = new OoxmlPackage(parts, 'docx');
    await ooxml.readRelationships();
    const mainPart = ooxml.mainPart();
    await ooxml.checkContentTypes(mainPart, WORD_MAIN_TYPES);

    const root = (await ooxml.parse(mainPart))!;
    if (root.uri === W_STRICT) reject('unsupported_format', 'docx:strict_ooxml_unsupported');
    const bodies = elements(root).filter(child => isW(child, 'body'));
    if (!isW(root, 'document') || bodies.length !== 1) reject('corrupt', 'docx:main_part_invalid');

    const builder = new DocxBuilder(ooxml.relationshipsOf(mainPart));
    builder.body(bodies[0].children);
    return {
      schemaVersion: 1,
      parserId: DOCX_PARSER_ID,
      parserVersion: DOCX_PARSER_POLICY,
      policyVersion: DISCOVERY_POLICY_VERSION,
      passages: builder.passages,
      cells: [],
      pdfRuns: [],
      gaps: builder.gaps,
      inventory: { sheets: [], hiddenSheets: [], pages: null },
    };
  } catch (error) {
    if (error instanceof OoxmlRejection) return gapExtraction('docx', DOCX_PARSER_ID, DOCX_PARSER_POLICY, { code: error.code, detail: error.detail });
    throw error;
  }
}
