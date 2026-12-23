import { z } from 'zod';
import { splitsSurrogatePair } from '../anchors';
import type { Extraction, ExtractionGap, GapCode, Passage, PdfRun } from '../contracts';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';
import { copyBytes } from './bytes';
import { gapExtraction } from './text';

/**
 * PDF extraction (specification sections 3, 4 and 5).
 *
 * - The PDF.js engine is handed in by the caller. PDF.js is ESM, so the fixed
 *   worker entry (scripts/blueprint-discovery-parser.mjs) imports it natively
 *   and passes the module here; this compiled CommonJS module never imports
 *   it. The engine must report the pinned version, which is part of the
 *   parser version and so of the extraction digest.
 * - PDF.js gets a copy of the bytes and the fixed options below: no URL,
 *   password, CMap, standard-font, wasm or ICC location, eval disabled, no
 *   font faces, system fonts, worker fetch, wasm, XFA, streaming or range
 *   requests. Only text content is read: nothing is rendered, no operator
 *   list is built, no annotation or action runs, and there is no OCR.
 * - Whole-file failures are explicit gaps with no evidence: an encrypted
 *   document (a password is required, or an encryption dictionary is present
 *   even though the empty password opens it), a document PDF.js cannot load
 *   or whose pages or text content fail, more than 50 pages (checked before
 *   any page is read), or text/run/passage counts over their bounds. The
 *   ten-second wall time is enforced by the worker host, which terminates the
 *   worker and reports parser_timed_out.
 * - Runs are PDF.js text items in content order, numbered 1.. per page.
 *   Empty items are dropped; an empty item's line end moves to the run before
 *   it. PDF.js reports a wide horizontal gap as a whitespace item, which is
 *   kept as a run. An item longer than the passage bound is split into
 *   consecutive runs at that bound, never inside a surrogate pair. Transforms
 *   are kept as PDF.js reports them (negative zero written as zero).
 * - A passage is one line: the runs up to and including the next line end,
 *   without leading and trailing whitespace-only runs, so a statement whose
 *   words PDF.js reports as several items (a negation set in bold, say) stays
 *   one passage. A line over the passage bound splits at run boundaries.
 *   Passage `pg<page>r<run>` is named by its first run and its text is
 *   exactly the quote its anchor resolves to. A sentence wrapped across two
 *   lines is two passages; adjacent context comes from the read tools.
 * - A page with no non-whitespace text needs transcription (blank or image
 *   only; no OCR). A page whose text is rotated, skewed or mirrored, not
 *   left-to-right, has a gap wider than 1.5 em between items on one line, or
 *   whose lines move back up the page, may be in columns or a table: its
 *   reading order is uncertain, so it gets a layout_uncertain gap and none of
 *   its passages are eligible for screening. Text beside an image on a page
 *   that does have text is not detected; content drawn as an image there is
 *   not extracted and not flagged.
 */
const L = DISCOVERY_LIMITS;
const S = L.structural;

export const PDF_PARSER_ID = 'blueprint-pdf';
/** The exact pdfjs-dist version in package.json (checked against the installed package in tests). */
export const PDFJS_PINNED_VERSION = '6.5.438';
export const PDF_PARSER_POLICY = `1.0.0+pdfjs-dist-${PDFJS_PINNED_VERSION}`;

/** Every getDocument parameter this adapter passes, besides a copy of the bytes as `data`. */
export const PDF_LOAD_OPTIONS = Object.freeze({
  isEvalSupported: false,
  disableFontFace: true,
  useSystemFonts: false,
  useWorkerFetch: false,
  useWasm: false,
  enableXfa: false,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
  disableRange: true,
  disableStream: true,
  disableAutoFetch: true,
  stopAtErrors: true,
  pdfBug: false,
  verbosity: 0,
} as const);

/** getTextContent options: no marked-content items, and text exactly as the document maps it (no compatibility normalization). */
export const PDF_TEXT_OPTIONS = Object.freeze({ includeMarkedContent: false, disableNormalization: true } as const);

/** The part of the PDF.js module this adapter uses. Everything it returns is treated as unknown and validated. */
export interface PdfEngine {
  readonly version: unknown;
  getDocument(parameters: Record<string, unknown>): PdfLoadingTask;
}
export interface PdfLoadingTask {
  readonly promise: Promise<unknown>;
  destroy(): Promise<unknown>;
}
interface PdfDocument {
  numPages: unknown;
  getMetadata(): Promise<unknown>;
  getPermissions(): Promise<unknown>;
  getPage(pageNumber: number): Promise<{ getTextContent(options: typeof PDF_TEXT_OPTIONS): Promise<unknown> }>;
}

const finite = z.number().refine(Number.isFinite);
const TextItemSchema = z.object({
  str: z.string(),
  dir: z.string(),
  transform: z.array(z.unknown()).length(6).pipe(z.array(finite)),
  width: finite,
  hasEOL: z.boolean(),
});
type TextItem = z.infer<typeof TextItemSchema>;
const TextContentSchema = z.object({ items: z.array(z.unknown()) });

const isDocument = (value: unknown): value is PdfDocument => {
  const candidate = value as Partial<Record<keyof PdfDocument, unknown>> | null;
  return typeof candidate === 'object' && candidate !== null
    && typeof candidate.getMetadata === 'function'
    && typeof candidate.getPermissions === 'function'
    && typeof candidate.getPage === 'function';
};

type Failure = { code: GapCode; detail: string };
const failure = (code: GapCode, detail: string): Failure => ({ code, detail });

/** A load error as a gap, by its PDF.js exception name only: messages may quote the document. */
function loadFailure(error: unknown): Failure {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'PasswordException') return failure('encrypted', 'pdf_password_required');
  if (name === 'InvalidPDFException') return failure('corrupt', 'pdf_invalid_structure');
  return failure('corrupt', 'pdf_load_failed');
}

/** True when the opened document still carries an encryption dictionary. */
async function isEncrypted(document: PdfDocument): Promise<boolean> {
  const [metadata, permissions] = await Promise.all([document.getMetadata(), document.getPermissions()]);
  const filter = (metadata as { info?: { EncryptFilterName?: unknown } } | null)?.info?.EncryptFilterName;
  return (filter !== null && filter !== undefined) || (permissions !== null && permissions !== undefined);
}

const isBlank = (text: string) => text.trim() === '';
const EPSILON = 1e-6;
/** Vertical scale of a text matrix: the font size in user space for upright text. */
const fontSize = (item: TextItem) => Math.hypot(item.transform[2], item.transform[3]);

/**
 * Reasons the reading order of a page cannot be trusted, from the items
 * PDF.js returned (empty items already dropped). Empty when none apply.
 */
export function layoutUncertainty(items: readonly TextItem[]): string[] {
  const reasons = new Set<string>();
  for (const item of items) {
    if (isBlank(item.str)) continue;
    const [a, b, c, d] = item.transform;
    if (Math.abs(b) > EPSILON || Math.abs(c) > EPSILON || a <= 0 || d <= 0) reasons.add('rotated_or_skewed_text');
    if (item.dir !== 'ltr') reasons.add('not_left_to_right');
  }
  let previousBaseline: number | null = null;
  let line: TextItem[] = [];
  const closeLine = () => {
    const words = line.filter(item => !isBlank(item.str));
    line = [];
    for (let index = 1; index < words.length; index += 1) {
      const before = words[index - 1];
      const after = words[index];
      const size = Math.max(fontSize(before), fontSize(after));
      const gap = after.transform[4] - (before.transform[4] + before.width);
      if (gap > 1.5 * size) reasons.add('column_or_table_gap');
      else if (gap < -0.5 * size) reasons.add('reading_order');
    }
    if (words.length === 0) return;
    const baseline = words[0].transform[5];
    if (previousBaseline !== null && baseline > previousBaseline + 0.5 * fontSize(words[0])) reasons.add('reading_order');
    previousBaseline = baseline;
  };
  for (const item of items) {
    line.push(item);
    if (item.hasEOL) closeLine();
  }
  closeLine();
  return [...reasons];
}

/** Pieces of at most `max` code units that abut exactly, never splitting a surrogate pair. */
function splitText(text: string, max: number): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > max) {
    let cut = start + max;
    if (splitsSurrogatePair(text, cut)) cut -= 1;
    pieces.push(text.slice(start, cut));
    start = cut;
  }
  pieces.push(text.slice(start));
  return pieces;
}

/** Exactly what resolveAnchor quotes for runs first..last on one page. */
const quoteOf = (runs: readonly PdfRun[]) =>
  runs.map((run, index) => run.text + (index < runs.length - 1 && run.hasEOL ? '\n' : '')).join('');

class PdfExtractionBuilder {
  readonly runs: PdfRun[] = [];
  readonly passages: Passage[] = [];
  readonly gaps: ExtractionGap[] = [];
  private chars = 0;

  /** Adds one page; returns a resource-limit detail when a bound is exceeded. */
  addPage(page: number, items: readonly TextItem[]): string | null {
    const kept: TextItem[] = [];
    for (const item of items) {
      if (item.str !== '') kept.push({ ...item });
      else if (item.hasEOL && kept.length > 0) kept[kept.length - 1].hasEOL = true;
    }

    const pageRuns: PdfRun[] = [];
    for (const item of kept) {
      const pieces = splitText(item.str, L.text.maxPassageChars);
      if (this.runs.length + pageRuns.length + pieces.length > S.maxPdfRunsPerExtraction) return 'run_limit_exceeded';
      this.chars += item.str.length;
      if (this.chars > L.text.maxCharsPerFile) return 'file_text_limit_exceeded';
      pieces.forEach((text, index) => pageRuns.push({
        page,
        run: pageRuns.length + 1,
        text,
        transform: item.transform.map(value => value + 0),
        hasEOL: index === pieces.length - 1 ? item.hasEOL : false,
      }));
    }
    this.runs.push(...pageRuns);

    if (!kept.some(item => !isBlank(item.str))) {
      this.gaps.push({ code: 'needs_transcription', anchor: null, detail: `page_${page}:no_text_layer` });
      return null;
    }
    const reasons = layoutUncertainty(kept);
    if (reasons.length > 0) {
      this.gaps.push({
        code: 'layout_uncertain',
        anchor: { kind: 'pdf', page, firstRun: 1, lastRun: pageRuns.length },
        detail: `page_${page}:${reasons.join(',')}`,
      });
    }

    let line: PdfRun[] = [];
    const closeLine = (): string | null => {
      const first = line.findIndex(run => !isBlank(run.text));
      const last = line.length - 1 - [...line].reverse().findIndex(run => !isBlank(run.text));
      const content = first === -1 ? [] : line.slice(first, last + 1);
      line = [];
      let group: PdfRun[] = [];
      let groupChars = 0;
      const emit = (): string | null => {
        if (group.length === 0) return null;
        if (this.passages.length >= S.maxPassagesPerExtraction) return 'passage_limit_exceeded';
        const firstRun = group[0].run;
        this.passages.push({
          passageId: `pg${page}r${firstRun}`,
          anchor: { kind: 'pdf', page, firstRun, lastRun: group[group.length - 1].run },
          text: quoteOf(group),
          contextPassageIds: [],
          eligibleForScreening: reasons.length === 0,
        });
        group = [];
        groupChars = 0;
        return null;
      };
      for (const run of content) {
        if (groupChars + run.text.length > L.text.maxPassageChars) {
          const exceeded = emit();
          if (exceeded) return exceeded;
        }
        group.push(run);
        groupChars += run.text.length;
      }
      return emit();
    };
    for (const run of pageRuns) {
      line.push(run);
      if (run.hasEOL) {
        const exceeded = closeLine();
        if (exceeded) return exceeded;
      }
    }
    return closeLine();
  }
}

/**
 * Extract a PDF with the given PDF.js engine. Always returns an extraction:
 * the evidence, or zero evidence and the gap that explains why.
 */
export async function extractPdf(bytes: Uint8Array, engine: PdfEngine): Promise<Extraction> {
  const unavailable = (gap: Failure) => gapExtraction('pdf', PDF_PARSER_ID, PDF_PARSER_POLICY, gap);
  if (engine.version !== PDFJS_PINNED_VERSION) return unavailable(failure('unsupported_format', 'pdf_engine_version_mismatch'));

  let task: PdfLoadingTask;
  try {
    // PDF.js may transfer (detach) the buffer it is given, so it gets its own copy, which no species constructor chooses.
    task = engine.getDocument({ ...PDF_LOAD_OPTIONS, data: copyBytes(bytes) });
  } catch (error) {
    return unavailable(loadFailure(error));
  }
  try {
    let loaded: unknown;
    try {
      loaded = await task.promise;
    } catch (error) {
      return unavailable(loadFailure(error));
    }
    if (!isDocument(loaded)) return unavailable(failure('corrupt', 'pdf_load_failed'));
    const document = loaded;

    try {
      if (await isEncrypted(document)) return unavailable(failure('encrypted', 'pdf_encrypted'));
    } catch {
      return unavailable(failure('corrupt', 'pdf_security_check_failed'));
    }
    const pages = document.numPages;
    if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 1) return unavailable(failure('corrupt', 'pdf_without_pages'));
    if (pages > L.pdf.maxPages) return unavailable(failure('resource_limit', 'pdf_page_limit_exceeded'));

    const builder = new PdfExtractionBuilder();
    for (let page = 1; page <= pages; page += 1) {
      let content: unknown;
      try {
        content = await (await document.getPage(page)).getTextContent(PDF_TEXT_OPTIONS);
      } catch {
        return unavailable(failure('corrupt', 'pdf_page_failed'));
      }
      const parsed = TextContentSchema.safeParse(content);
      if (!parsed.success) return unavailable(failure('corrupt', 'pdf_text_content_invalid'));
      if (builder.runs.length + parsed.data.items.length > S.maxPdfRunsPerExtraction) {
        return unavailable(failure('resource_limit', 'run_limit_exceeded'));
      }
      const items: TextItem[] = [];
      for (const raw of parsed.data.items) {
        const item = TextItemSchema.safeParse(raw);
        if (!item.success) return unavailable(failure('corrupt', 'pdf_text_content_invalid'));
        items.push(item.data);
      }
      const exceeded = builder.addPage(page, items);
      if (exceeded) return unavailable(failure('resource_limit', exceeded));
    }
    return {
      schemaVersion: 1,
      parserId: PDF_PARSER_ID,
      parserVersion: PDF_PARSER_POLICY,
      policyVersion: DISCOVERY_POLICY_VERSION,
      passages: builder.passages,
      cells: [],
      pdfRuns: builder.runs,
      gaps: builder.gaps,
      inventory: { sheets: [], hiddenSheets: [], pages },
    };
  } finally {
    try {
      await task.destroy();
    } catch {
      // Teardown failure changes nothing already decided.
    }
  }
}
