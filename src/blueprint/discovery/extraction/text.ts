import type { Extraction, GapCode, Passage, SourceFormat } from '../contracts';
import { splitsSurrogatePair } from '../anchors';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';

/**
 * TXT/MD extraction (specification sections 4 and 5).
 *
 * - Fatal UTF-8 decoding; exactly one leading BOM is removed and every text
 *   anchor is a zero-based UTF-16 half-open offset into the text after that
 *   removal. Whether a BOM was removed is recorded in the parser version.
 * - The decoded text is kept as it is: CRLF, CR, combining marks and spacing
 *   are unchanged and nothing is NFC-normalized. Markdown is inert text.
 * - A passage is one paragraph: a maximal run of lines that are not blank
 *   (blank = empty or whitespace only), without its final line terminator.
 *   Its text is exactly the decoded slice its anchor names.
 * - A paragraph longer than the passage bound is split at a recorded boundary
 *   (the last line end, else the last whitespace, else the bound itself, never
 *   inside a surrogate pair); its pieces abut exactly and are `p<n>.<k>`.
 * - Over-limit input is an explicit resource_limit gap with zero passages,
 *   never a truncated success.
 */
const L = DISCOVERY_LIMITS;

export const TEXT_PARSER_ID = 'blueprint-text';
export const TEXT_PARSER_POLICY = '1.0.0';

export type DecodedText =
  | { ok: true; text: string; bomRemoved: boolean }
  | { ok: false };

/** Fatal UTF-8 decode that removes exactly one leading BOM. */
export function decodeSourceText(bytes: Uint8Array): DecodedText {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ok: false };
  }
  const bomRemoved = decoded.charCodeAt(0) === 0xfeff;
  return { ok: true, text: bomRemoved ? decoded.slice(1) : decoded, bomRemoved };
}

export const bomLabel = (bomRemoved: boolean) => (bomRemoved ? 'bom-removed' : 'no-bom');

/**
 * An extraction that carries no evidence, only the gap that explains why.
 * Inventory fields follow the format rules, so the result stays a valid
 * packet source of that format.
 */
export function gapExtraction(
  format: SourceFormat,
  parserId: string,
  parserVersion: string,
  gap: { code: GapCode; detail: string },
): Extraction {
  return {
    schemaVersion: 1,
    parserId,
    parserVersion,
    policyVersion: DISCOVERY_POLICY_VERSION,
    passages: [],
    cells: [],
    pdfRuns: [],
    gaps: [{ code: gap.code, anchor: null, detail: gap.detail }],
    inventory: { sheets: [], hiddenSheets: [], pages: format === 'pdf' ? 0 : null },
  };
}

interface Span {
  start: number;
  end: number;
}

/** Paragraph spans of `text`, in order. */
function paragraphs(text: string): Span[] {
  const spans: Span[] = [];
  let open: Span | null = null;
  let lineStart = 0;
  while (lineStart <= text.length) {
    let lineEnd = lineStart;
    while (lineEnd < text.length && text[lineEnd] !== '\n' && text[lineEnd] !== '\r') lineEnd += 1;
    const blank = text.slice(lineStart, lineEnd).trim() === '';
    if (blank) {
      if (open) spans.push(open);
      open = null;
    } else if (open) {
      open.end = lineEnd;
    } else {
      open = { start: lineStart, end: lineEnd };
    }
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + (text[lineEnd] === '\r' && text[lineEnd + 1] === '\n' ? 2 : 1);
  }
  if (open) spans.push(open);
  return spans;
}

const isLineEnd = (character: string) => character === '\n' || character === '\r';

/** A cut may not fall between the CR and LF of one line end, nor inside a surrogate pair. */
const canCut = (text: string, index: number) =>
  !(text[index - 1] === '\r' && text[index] === '\n') && !splitsSurrogatePair(text, index);

/** The last allowed cut in (start, limit] after a character matching `after`, or -1. */
function lastCut(text: string, start: number, limit: number, after: (character: string) => boolean): number {
  for (let index = limit; index > start; index -= 1) {
    if (after(text[index - 1]) && canCut(text, index)) return index;
  }
  return -1;
}

/** Split one paragraph span into pieces of at most `max` code units that abut exactly. */
export function splitSpan(text: string, span: Span, max: number): Span[] {
  const pieces: Span[] = [];
  let start = span.start;
  while (span.end - start > max) {
    const limit = start + max;
    let cut = lastCut(text, start, limit, isLineEnd);
    if (cut === -1) cut = lastCut(text, start, limit, character => /\s/.test(character));
    if (cut === -1) cut = lastCut(text, start, limit, () => true);
    pieces.push({ start, end: cut });
    start = cut;
  }
  pieces.push({ start, end: span.end });
  return pieces;
}

export function extractText(format: 'txt' | 'md', bytes: Uint8Array): Extraction {
  const decoded = decodeSourceText(bytes);
  if (decoded.ok === false) {
    return gapExtraction(format, TEXT_PARSER_ID, TEXT_PARSER_POLICY, { code: 'invalid_encoding', detail: 'utf8_decode_failed' });
  }
  const { text, bomRemoved } = decoded;
  const parserVersion = `${TEXT_PARSER_POLICY}+${bomLabel(bomRemoved)}`;
  const limit = (detail: string) => gapExtraction(format, TEXT_PARSER_ID, parserVersion, { code: 'resource_limit', detail });
  if (text.length > L.text.maxCharsPerFile) return limit('file_text_limit_exceeded');

  const passages: Passage[] = [];
  for (const [index, paragraph] of paragraphs(text).entries()) {
    const pieces = splitSpan(text, paragraph, L.text.maxPassageChars);
    if (passages.length + pieces.length > L.structural.maxPassagesPerExtraction) return limit('passage_limit_exceeded');
    pieces.forEach((piece, part) => passages.push({
      passageId: pieces.length === 1 ? `p${index + 1}` : `p${index + 1}.${part + 1}`,
      anchor: { kind: 'text', start: piece.start, end: piece.end },
      text: text.slice(piece.start, piece.end),
      contextPassageIds: [],
      eligibleForScreening: true,
    }));
  }
  return {
    schemaVersion: 1,
    parserId: TEXT_PARSER_ID,
    parserVersion,
    policyVersion: DISCOVERY_POLICY_VERSION,
    passages,
    cells: [],
    pdfRuns: [],
    gaps: [],
    inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
}
