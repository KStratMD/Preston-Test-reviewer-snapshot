import sax from 'sax';
import { Parser as Xml2jsParser } from 'xml2js';
import type { GapCode } from '../contracts';
import { DISCOVERY_LIMITS, deepFreeze, tightenParserLimit } from '../limits';

/**
 * Bounded XML for OOXML parts (specification sections 3 and 5). A strict,
 * namespace-aware SAX pass with strictEntities runs first and aborts on the
 * first DTD or SGML declaration, parse error, depth above 64, non-UTF-8 text
 * or declaration, or part above 16 MiB. The failed parse is never resumed.
 * Only a part that passes is converted by xml2js, with the pinned options
 * below, so object construction never sees a DTD, an entity declaration or
 * excessive depth. A failure reports only a fixed code, never document text.
 */
export const XML_FAILURE_CODES = ['too_large', 'invalid_encoding', 'unsupported_encoding', 'dtd', 'too_deep', 'parse_error'] as const;
export type XmlFailureCode = typeof XML_FAILURE_CODES[number];

/** The visible extraction gap for each XML failure. */
export const XML_FAILURE_GAPS: Readonly<Record<XmlFailureCode, GapCode>> = Object.freeze({
  too_large: 'resource_limit',
  too_deep: 'resource_limit',
  invalid_encoding: 'invalid_encoding',
  unsupported_encoding: 'invalid_encoding',
  dtd: 'unsupported_content',
  parse_error: 'corrupt',
});

/** Section 5: ordered children, characters as children, namespace-aware attributes, no trimming or normalization. */
export const XML2JS_OPTIONS = deepFreeze({
  explicitChildren: true,
  preserveChildrenOrder: true,
  charsAsChildren: true,
  includeWhiteChars: true,
  explicitArray: true,
  xmlns: true,
  trim: false,
  normalize: false,
});

export interface XmlLimits {
  maxDepth: number;
  maxPartBytes: number;
}

export type XmlPreflightResult = { ok: true; text: string } | { ok: false; code: XmlFailureCode };
export type XmlParseResult = { ok: true; document: unknown } | { ok: false; code: XmlFailureCode };

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

class XmlRejection extends Error {
  constructor(readonly code: XmlFailureCode) {
    super(code);
  }
}

/** Tests may tighten a limit; nothing can loosen the policy. */
function effectiveLimits(overrides: Partial<XmlLimits>): XmlLimits {
  const policy = DISCOVERY_LIMITS.xml;
  return {
    maxDepth: tightenParserLimit(overrides.maxDepth, policy.maxDepth),
    maxPartBytes: tightenParserLimit(overrides.maxPartBytes, policy.maxPartBytes),
  };
}

const DECLARED_ENCODING = /\bencoding\s*=\s*(["'])([^"']*)\1/;

export function preflightXml(bytes: Uint8Array, overrides: Partial<XmlLimits> = {}): XmlPreflightResult {
  return inspectXml(bytes, effectiveLimits(overrides));
}

interface XmlVisitor {
  open(name: string): void;
  text(text: string): boolean;
  close(): boolean;
}

function inspectXml(
  bytes: Uint8Array, limits: XmlLimits, live?: { limits: LiveXmlLimits; visitor?: XmlVisitor },
): XmlPreflightResult {
  if (bytes.byteLength > limits.maxPartBytes) return { ok: false, code: 'too_large' };
  let text: string;
  try {
    text = utf8Decoder.decode(bytes);
  } catch {
    return { ok: false, code: 'invalid_encoding' };
  }

  // strictEntities is a sax 1.6 option missing from @types/sax 1.2.7; without it sax would expand HTML entities such as &nbsp;.
  const options: sax.SAXOptions & { strictEntities: boolean } = { xmlns: true, strictEntities: true };
  const parser = sax.parser(true, options);
  let depth = 0;
  let sawRoot = false;
  let closedRoot = false;
  const abort = (code: XmlFailureCode): never => {
    throw new XmlRejection(code);
  };
  let nodes = 0;
  let decodedChars = 0;
  const countNode = () => {
    if (live && ++nodes > live.limits.maxNodes) abort('too_large');
  };
  const decodedText = (value: string) => {
    if (!live || depth === 0) return;
    decodedChars += value.length;
    if (decodedChars > live.limits.maxDecodedTextChars || live.visitor?.text(value) === false) abort('too_large');
  };
  if (live) {
    parser.ontext = value => { countNode(); decodedText(value); };
    parser.onopencdata = countNode;
    parser.oncdata = decodedText;
    parser.oncomment = countNode;
  }
  parser.onerror = () => abort('parse_error');
  parser.ondoctype = () => abort('dtd');
  parser.onsgmldeclaration = () => abort('dtd');
  parser.onprocessinginstruction = instruction => {
    countNode();
    if (instruction.name !== 'xml') return;
    const encoding = DECLARED_ENCODING.exec(instruction.body)?.[2];
    if (encoding !== undefined && !/^utf-8$/i.test(encoding)) abort('unsupported_encoding');
  };
  parser.onopentag = tag => {
    if (closedRoot) abort('parse_error');
    sawRoot = true;
    depth += 1;
    if (depth > limits.maxDepth) abort('too_deep');
    if (live && 'uri' in tag) {
      if (tag.uri === 'http://www.w3.org/2001/XInclude') abort('dtd');
      if (hasRepeatedAttribute(tag)) abort('parse_error');
    }
    countNode();
    live?.visitor?.open(tag.name);
  };
  parser.onclosetag = () => {
    if (live?.visitor?.close() === false) abort('too_large');
    depth -= 1;
    if (depth === 0) closedRoot = true;
  };
  try {
    if (live) checkLiveMarkup(text, live.limits, abort);
    parser.write(text).close();
  } catch (error) {
    return { ok: false, code: error instanceof XmlRejection ? error.code : 'parse_error' };
  }
  if (!sawRoot || !closedRoot) return { ok: false, code: 'parse_error' };
  return { ok: true, text };
}

/** Preflight, then xml2js with the pinned options. xml2js never runs on a part that failed preflight. */
export async function parseBoundedXml(bytes: Uint8Array, overrides: Partial<XmlLimits> = {}): Promise<XmlParseResult> {
  const preflight = preflightXml(bytes, overrides);
  if (preflight.ok === false) return { ok: false, code: preflight.code };
  try {
    const document: unknown = await new Xml2jsParser({ ...XML2JS_OPTIONS }).parseStringPromise(preflight.text);
    return { ok: true, document };
  } catch {
    return { ok: false, code: 'parse_error' };
  }
}

export interface LiveXmlLimits extends XmlLimits {
  maxNodes: number;
  maxAttributes: number;
  maxNameChars: number;
  maxCommentPiBytes: number;
  maxDecodedTextChars: number;
  maxMaterializedChars: number;
  maxPassages: number;
  maxPassageChars: number;
}

export const LIVE_XML_LIMITS: Readonly<LiveXmlLimits> = Object.freeze({
  maxDepth: DISCOVERY_LIMITS.xml.maxDepth,
  maxPartBytes: DISCOVERY_LIMITS.xml.maxPartBytes,
  maxNodes: DISCOVERY_LIMITS.xml.maxNodes,
  maxAttributes: DISCOVERY_LIMITS.xml.maxAttributes,
  maxNameChars: DISCOVERY_LIMITS.xml.maxNameChars,
  maxCommentPiBytes: DISCOVERY_LIMITS.xml.maxCommentPiBytes,
  maxDecodedTextChars: DISCOVERY_LIMITS.text.maxCharsPerFile,
  maxMaterializedChars: DISCOVERY_LIMITS.text.maxCharsPerFile,
  maxPassages: DISCOVERY_LIMITS.structural.maxPassagesPerExtraction,
  maxPassageChars: DISCOVERY_LIMITS.text.maxPassageChars,
});

export function boundedLiveXmlLimits(limits: LiveXmlLimits): LiveXmlLimits {
  const policy = LIVE_XML_LIMITS;
  return {
    ...effectiveLimits(limits),
    maxNodes: tightenParserLimit(limits.maxNodes, policy.maxNodes),
    maxAttributes: tightenParserLimit(limits.maxAttributes, policy.maxAttributes),
    maxNameChars: tightenParserLimit(limits.maxNameChars, policy.maxNameChars),
    maxCommentPiBytes: tightenParserLimit(limits.maxCommentPiBytes, policy.maxCommentPiBytes),
    maxDecodedTextChars: tightenParserLimit(limits.maxDecodedTextChars, policy.maxDecodedTextChars),
    maxMaterializedChars: tightenParserLimit(limits.maxMaterializedChars, policy.maxMaterializedChars),
    maxPassages: tightenParserLimit(limits.maxPassages, policy.maxPassages),
    maxPassageChars: tightenParserLimit(limits.maxPassageChars, policy.maxPassageChars),
  };
}

export function preflightLiveXml(bytes: Uint8Array, limits: LiveXmlLimits): XmlPreflightResult {
  return inspectLiveXml(bytes, limits);
}

export function inspectLiveXml(bytes: Uint8Array, limits: LiveXmlLimits, visitor?: XmlVisitor): XmlPreflightResult {
  const effective = boundedLiveXmlLimits(limits);
  return inspectXml(bytes, effective, { limits: effective, visitor });
}

function hasRepeatedAttribute(tag: sax.QualifiedTag): boolean {
  const namesByNamespace = new Map<string, Set<string>>();
  for (const { uri, local } of Object.values(tag.attributes)) {
    const names = namesByNamespace.get(uri) ?? new Set<string>();
    if (names.has(local)) return true;
    names.add(local);
    namesByNamespace.set(uri, names);
  }
  return false;
}

type AbortXml = (code: XmlFailureCode) => never;
const MARKUP_NAME = /[^ \t\r\n/<>=&?"']+/y;
const XML_SPACE = /[ \t\r\n]*/y;
const XML_REFERENCE = /&(?:amp|lt|gt|apos|quot|#([0-9]+)|#x([0-9a-fA-F]+));/y;

function referenceEnd(text: string, start: number, abort: AbortXml): number {
  XML_REFERENCE.lastIndex = start;
  const reference = XML_REFERENCE.exec(text);
  if (!reference) return abort('parse_error');
  if (reference[1] !== undefined || reference[2] !== undefined) {
    const codePoint = reference[1] === undefined ? Number.parseInt(reference[2] ?? '', 16) : Number.parseInt(reference[1], 10);
    if (!(codePoint === 9 || codePoint === 10 || codePoint === 13
      || codePoint >= 0x20 && codePoint <= 0xd7ff || codePoint >= 0xe000 && codePoint <= 0xfffd
      || codePoint >= 0x10000 && codePoint <= 0x10ffff)) return abort('parse_error');
  }
  return XML_REFERENCE.lastIndex;
}

function readName(text: string, start: number, limits: LiveXmlLimits, abort: AbortXml): string {
  MARKUP_NAME.lastIndex = start;
  const name = MARKUP_NAME.exec(text)?.[0];
  if (!name) return abort('parse_error');
  if (name.length > limits.maxNameChars) return abort('too_large');
  return name;
}

function skipSpace(text: string, start: number): number {
  XML_SPACE.lastIndex = start;
  XML_SPACE.exec(text);
  return XML_SPACE.lastIndex;
}

const DOUBLE_QUOTED_TEXT = /[^"<&]*/y;
const SINGLE_QUOTED_TEXT = /[^'<&]*/y;

function attributeEnd(text: string, start: number, quote: string, abort: AbortXml): number {
  const plain = quote === '"' ? DOUBLE_QUOTED_TEXT : SINGLE_QUOTED_TEXT;
  let after = start;
  while (after < text.length) {
    plain.lastIndex = after;
    plain.exec(text);
    after = plain.lastIndex;
    if (text[after] === quote) return after + 1;
    if (text[after] !== '&') return abort('parse_error');
    after = referenceEnd(text, after, abort);
  }
  return abort('parse_error');
}

/** Count attributes before the namespace-aware SAX pass retains them. */
function openTagEnd(text: string, start: number, limits: LiveXmlLimits, abort: AbortXml): number {
  let after = start + readName(text, start, limits, abort).length;
  const names = new Set<string>();
  while (after < text.length) {
    const next = skipSpace(text, after);
    if (text[next] === '>') return next + 1;
    if (text.startsWith('/>', next)) return next + 2;
    if (next === after) return abort('parse_error');
    if (names.size === limits.maxAttributes) return abort('too_large');
    const name = readName(text, next, limits, abort);
    if (names.has(name)) return abort('parse_error');
    names.add(name);
    const equals = skipSpace(text, next + name.length);
    if (text[equals] !== '=') return abort('parse_error');
    const quoteAt = skipSpace(text, equals + 1);
    const quote = text[quoteAt];
    if (quote !== '"' && quote !== "'") return abort('parse_error');
    after = attributeEnd(text, quoteAt + 1, quote, abort);
  }
  return abort('parse_error');
}

const XML_DECLARATION = /^xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])[A-Za-z][A-Za-z0-9._-]*\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(["'])(?:yes|no)\3)?[ \t\r\n]*$/;

/** Validate literal references and bounded lexical fields that SAX normalizes or buffers. */
function checkLiveMarkup(text: string, limits: LiveXmlLimits, abort: AbortXml): void {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code >= 0xfffe) abort('parse_error');
  }
  const marker = /[<&]|\]\]>/g;
  for (let match = marker.exec(text); match; match = marker.exec(text)) {
    const at = match.index;
    if (match[0] === ']]>') abort('parse_error');
    if (match[0] === '&') {
      marker.lastIndex = referenceEnd(text, at, abort);
      continue;
    }
    if (text.startsWith('</', at)) {
      const name = readName(text, at + 2, limits, abort);
      const end = skipSpace(text, at + 2 + name.length);
      if (text[end] !== '>') abort('parse_error');
      marker.lastIndex = end + 1;
      continue;
    }
    const comment = text.startsWith('<!--', at);
    const processing = text.startsWith('<?', at);
    const cdata = text.startsWith('<![CDATA[', at);
    if (comment || processing || cdata) {
      const contentStart = at + (comment ? 4 : processing ? 2 : 9);
      const terminator = comment ? '-->' : processing ? '?>' : ']]>';
      const end = text.indexOf(terminator, contentStart);
      if (end < 0) abort('parse_error');
      if (!cdata && (end - contentStart > limits.maxCommentPiBytes
        || Buffer.byteLength(text.slice(contentStart, end), 'utf8') > limits.maxCommentPiBytes)) abort('too_large');
      if (processing) {
        const target = readName(text, contentStart, limits, abort);
        if (target.toLowerCase() === 'xml' && (at !== 0 || !XML_DECLARATION.test(text.slice(contentStart, end)))) {
          abort('parse_error');
        }
      }
      marker.lastIndex = end + terminator.length;
      continue;
    }
    if (text.startsWith('<!', at)) abort('dtd');
    marker.lastIndex = openTagEnd(text, at + 1, limits, abort);
  }
}
