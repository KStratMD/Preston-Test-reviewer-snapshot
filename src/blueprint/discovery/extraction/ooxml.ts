import type { GapCode } from '../contracts';
import { parseBoundedXml, XML_FAILURE_GAPS } from './xmlBounds';

/**
 * The OOXML package layer shared by the DOCX and XLSX adapters
 * (specification section 5). It works on the parts the bounded ZIP reader
 * retained after every one passed the SAX preflight.
 *
 * - Each part is converted by xml2js with the pinned options, then read into
 *   a validated tree from the ordered `$$` children, the `$` attribute
 *   objects' `value`/`uri`/`local` members and `$ns`, never from xml2js's
 *   grouped tag-name properties. Elements and attributes are matched by
 *   namespace URI and local name, so any prefix (or a default namespace)
 *   reads the same.
 * - Package checks reject the whole file with no evidence: macros, macro
 *   sheets or ActiveX (a VBA, macro-sheet or ActiveX part, content type or
 *   relationship); an External relationship of any type but hyperlink, in
 *   any part's relationships; a spreadsheet external-data relationship or
 *   content type (external workbook link, data connection, query table),
 *   internal or not; an internal relationship target that escapes the
 *   package, names a URI scheme or network path, or uses a backslash.
 *   Nothing is ever retrieved, and a hyperlink target is never resolved,
 *   followed or kept.
 * - Every rejection detail is `<prefix>:<reason>`, the prefix naming the
 *   format (`docx`, `xlsx`).
 */
export class OoxmlRejection extends Error {
  constructor(readonly code: GapCode, readonly detail: string) {
    super(detail);
  }
}
export const reject = (code: GapCode, detail: string): never => {
  throw new OoxmlRejection(code, detail);
};

// ---------------------------------------------------------------------------
// Validated XML tree
// ---------------------------------------------------------------------------
export interface XAttribute { uri: string; local: string; value: string }
export interface XElement { type: 'element'; uri: string; local: string; attributes: XAttribute[]; children: XNode[] }
export interface XText { type: 'text'; text: string }
export type XNode = XElement | XText;

const XMLNS = 'http://www.w3.org/2000/xmlns/';

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * One xml2js node as a validated tree node. Only own `$ns`, `$`, `$$`,
 * `#name` and `_` members are read; the grouped tag-name properties xml2js
 * also sets are ignored, so they cannot reorder or duplicate content.
 */
function toNode(raw: unknown, prefix: string): XNode {
  const invalid = (): never => reject('corrupt', `${prefix}:xml_shape_invalid`);
  const ownString = (value: Record<string, unknown>, key: string): string => {
    const member = own(value, key) ? value[key] : undefined;
    return typeof member === 'string' ? member : invalid();
  };
  if (!isRecord(raw)) return invalid();
  if (!own(raw, '$ns')) {
    if (ownString(raw, '#name') !== '__text__') invalid();
    return { type: 'text', text: ownString(raw, '_') };
  }
  const ns = raw.$ns;
  if (!isRecord(ns)) return invalid();
  const attributes: XAttribute[] = [];
  if (own(raw, '$')) {
    const list = raw.$;
    if (!isRecord(list)) return invalid();
    for (const key of Object.keys(list)) {
      const item = list[key];
      if (!isRecord(item)) return invalid();
      const uri = ownString(item, 'uri');
      if (uri !== XMLNS) attributes.push({ uri, local: ownString(item, 'local'), value: ownString(item, 'value') });
    }
  }
  const children: XNode[] = [];
  if (own(raw, '$$')) {
    const list = raw.$$;
    if (!Array.isArray(list)) return invalid();
    for (const child of list) children.push(toNode(child, prefix));
  }
  return { type: 'element', uri: ownString(ns, 'uri'), local: ownString(ns, 'local'), attributes, children };
}

export async function parsePart(bytes: Uint8Array, prefix: string): Promise<XElement> {
  const parsed = await parseBoundedXml(bytes);
  if (parsed.ok === false) return reject(XML_FAILURE_GAPS[parsed.code], `xml:${parsed.code}`);
  const document = parsed.document;
  if (!isRecord(document) || Object.keys(document).length !== 1) return reject('corrupt', `${prefix}:xml_shape_invalid`);
  const root = toNode(Object.values(document)[0], prefix);
  return root.type === 'element' ? root : reject('corrupt', `${prefix}:xml_shape_invalid`);
}

/**
 * A name match narrows to this branded element type, so a failed match leaves
 * the node's type unchanged instead of ruling out every element.
 */
declare const nameMatched: unique symbol;
export type NamedElement = XElement & { readonly [nameMatched]: true };
export const is = (node: XNode, uri: string, local: string): node is NamedElement => node.type === 'element' && node.uri === uri && node.local === local;
export const attribute = (element: XElement, uri: string, local: string) =>
  element.attributes.find(item => item.uri === uri && item.local === local)?.value ?? null;
export const elements = (element: XElement) => element.children.filter((child): child is XElement => child.type === 'element');
export const isBlank = (node: XNode) => node.type === 'text' && node.text.trim() === '';

export function* descendants(element: XElement): Generator<XElement> {
  for (const child of elements(element)) {
    yield child;
    yield* descendants(child);
  }
}

// ---------------------------------------------------------------------------
// Package: parts, content types and relationships
// ---------------------------------------------------------------------------
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const OFFICE_DOCUMENT = `${R}/officeDocument`;
const OFFICE_DOCUMENT_STRICT = 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument';
export const HYPERLINK = `${R}/hyperlink`;

/** OPC part names compare ASCII case-insensitively. */
export const partKey = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase());

export interface Relationship { type: string; external: boolean; target: string | null }

const RELS_PART = /^(.*\/)?_rels\/([^/]*)\.rels$/i;
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ACTIVE_RELATIONSHIP = /\/(vbaProject|wordVbaData|control|activeXControlBinary|xlMacrosheet|xlIntlMacrosheet)$/;
const EXTERNAL_DATA_RELATIONSHIP = /\/(externalLink|externalLinkPath|connections|queryTable)$/;

/**
 * An internal relationship target as a package part name, or null when it
 * would leave the package or is not a plain relative/absolute part path.
 */
export function resolveTarget(sourcePart: string, target: string): string | null {
  if (target === '' || target.includes('\\') || target.startsWith('//') || URI_SCHEME.test(target) || /[?#]/.test(target)) return null;
  const absolute = target.startsWith('/');
  const segments = absolute ? [] : sourcePart.split('/').slice(0, -1);
  for (const raw of (absolute ? target.slice(1) : target).split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === '' || segment.includes('/') || segment.includes('\\')) return null;
    if (segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? null : segments.join('/');
}

export function isActiveEntry(name: string): boolean {
  const segments = partKey(name).split('/');
  const base = segments[segments.length - 1];
  return base === 'vbaproject.bin' || base === 'vbadata.xml' || base === 'vbaprojectsignature.bin'
    || segments.includes('activex') || segments.includes('macrosheets');
}

function isActiveContentType(type: string): boolean {
  const lower = type.toLowerCase();
  return lower.includes('macroenabled') || lower.includes('vbaproject') || lower.includes('vbadata') || lower.includes('activex') || lower.includes('macrosheet');
}

function isExternalDataContentType(type: string): boolean {
  const lower = type.toLowerCase();
  return lower.includes('spreadsheetml.externallink') || lower.includes('spreadsheetml.connections') || lower.includes('spreadsheetml.querytable');
}

export class OoxmlPackage {
  private readonly names = new Map<string, string>();
  /** Relationships by source part key ('' for the package itself). */
  readonly relationships = new Map<string, Map<string, Relationship>>();

  constructor(readonly parts: ReadonlyMap<string, Uint8Array>, readonly prefix: string) {
    for (const name of parts.keys()) this.names.set(partKey(name), name);
  }

  has(name: string): boolean {
    return this.names.has(partKey(name));
  }

  async parse(name: string): Promise<XElement | null> {
    const actual = this.names.get(partKey(name));
    return actual === undefined ? null : parsePart(this.parts.get(actual)!, this.prefix);
  }

  /** Reads every relationship part, rejecting active, external or escaping relationships anywhere in the package. */
  async readRelationships(): Promise<void> {
    const invalid = (): never => reject('corrupt', `${this.prefix}:relationships_invalid`);
    for (const name of this.parts.keys()) {
      const match = RELS_PART.exec(name);
      if (!match) continue;
      const source = `${match[1] ?? ''}${match[2]}`;
      const root = await parsePart(this.parts.get(name)!, this.prefix);
      if (!is(root, PKG_REL, 'Relationships')) invalid();
      const byId = new Map<string, Relationship>();
      for (const child of root.children) {
        if (isBlank(child)) continue;
        if (!is(child, PKG_REL, 'Relationship')) return invalid();
        const id = attribute(child, '', 'Id');
        const type = attribute(child, '', 'Type');
        const target = attribute(child, '', 'Target');
        const mode = attribute(child, '', 'TargetMode') ?? 'Internal';
        if (id === null || type === null || target === null || byId.has(id) || (mode !== 'Internal' && mode !== 'External')) {
          return invalid();
        }
        if (ACTIVE_RELATIONSHIP.test(type)) reject('unsupported_content', `${this.prefix}:active_content`);
        if (EXTERNAL_DATA_RELATIONSHIP.test(type)) reject('unsupported_content', `${this.prefix}:external_connection`);
        const external = mode === 'External';
        if (external && type !== HYPERLINK) reject('unsupported_content', `${this.prefix}:external_relationship`);
        // A hyperlink target is opaque: never resolved, followed or kept.
        const resolved = type === HYPERLINK ? null : resolveTarget(source, target);
        if (type !== HYPERLINK && resolved === null) reject('corrupt', `${this.prefix}:relationship_target_invalid`);
        byId.set(id, { type, external, target: resolved });
      }
      this.relationships.set(partKey(source), byId);
    }
  }

  relationshipsOf(part: string): ReadonlyMap<string, Relationship> {
    return this.relationships.get(partKey(part)) ?? new Map();
  }

  /** The main part named by the package's officeDocument relationship. */
  mainPart(): string {
    const root = this.relationships.get('');
    if (!root) return reject('corrupt', `${this.prefix}:package_relationships_missing`);
    const main = [...root.values()].filter(item => item.type === OFFICE_DOCUMENT);
    if (main.length === 0 && [...root.values()].some(item => item.type === OFFICE_DOCUMENT_STRICT)) {
      reject('unsupported_format', `${this.prefix}:strict_ooxml_unsupported`);
    }
    if (main.length !== 1 || main[0].target === null || !this.has(main[0].target)) reject('corrupt', `${this.prefix}:main_part_missing`);
    return main[0].target!;
  }

  /** Rejects active and external-data content types before returning the main part type. */
  async mainContentType(mainPart: string): Promise<string | undefined> {
    const root = await this.parse('[Content_Types].xml');
    if (!root || !is(root, CT, 'Types')) return reject('corrupt', `${this.prefix}:content_types_invalid`);
    const overrides = new Map<string, string>();
    const defaults = new Map<string, string>();
    for (const child of elements(root)) {
      const type = attribute(child, '', 'ContentType');
      if (type === null) continue;
      if (isActiveContentType(type)) reject('unsupported_content', `${this.prefix}:active_content`);
      if (isExternalDataContentType(type)) reject('unsupported_content', `${this.prefix}:external_connection`);
      const partName = attribute(child, '', 'PartName');
      const extension = attribute(child, '', 'Extension');
      if (is(child, CT, 'Override') && partName !== null) overrides.set(partKey(partName.replace(/^\//, '')), type);
      if (is(child, CT, 'Default') && extension !== null) defaults.set(partKey(extension), type);
    }
    const extension = partKey(mainPart.slice(mainPart.lastIndexOf('.') + 1));
    return overrides.get(partKey(mainPart)) ?? defaults.get(extension);
  }

  async checkContentTypes(mainPart: string, mainTypes: ReadonlySet<string>): Promise<void> {
    const type = await this.mainContentType(mainPart);
    if (type === undefined || !mainTypes.has(type)) reject('unsupported_format', `${this.prefix}:main_content_type_unsupported`);
  }
}
