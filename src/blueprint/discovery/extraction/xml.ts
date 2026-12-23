import type { Extraction, Passage, XmlAnchor } from '../contracts';
import { displayXmlPath, splitsSurrogatePair } from '../anchors';
import { DISCOVERY_LIMITS, DISCOVERY_POLICY_VERSION } from '../limits';
import { gapExtraction } from './text';
import { boundedLiveXmlLimits, inspectLiveXml, XML_FAILURE_GAPS, type LiveXmlLimits } from './xmlBounds';

const PARSER_ID = 'blueprint-xml';
const PARSER_VERSION = '1.0.0+sax-1.6.1';

interface ElementText {
  name: string;
  ordinal: number;
  parts: string[];
  length: number;
  spacePending: boolean;
}

export function extractXml(bytes: Uint8Array, overrides: LiveXmlLimits): Extraction {
  if (bytes.byteLength > DISCOVERY_LIMITS.packet.maxOriginalBytesPerSource) {
    return gapExtraction('xml', PARSER_ID, PARSER_VERSION, { code: 'resource_limit', detail: 'xml:too_large' });
  }
  const limits = boundedLiveXmlLimits(overrides);
  const elements: ElementText[] = [];
  const passages: (Passage & { anchor: XmlAnchor })[] = [];
  let ordinal = 0;
  let materialized = 0;
  const charge = (chars: number): boolean => {
    if (chars > limits.maxMaterializedChars - materialized) return false;
    materialized += chars;
    return true;
  };

  const result = inspectLiveXml(bytes, limits, {
    open(name) {
      elements.push({ name, ordinal: ++ordinal, parts: [], length: 0, spacePending: false });
    },
    text(raw) {
      const collapsed = raw.replace(/[ \t\r\n]+/g, ' ');
      const leadingSpace = collapsed.startsWith(' ');
      const trailingSpace = collapsed.endsWith(' ');
      const value = collapsed.slice(Number(leadingSpace), trailingSpace ? -1 : undefined);
      for (const element of elements) {
        if (!value.length) {
          if (collapsed.length && element.length) element.spacePending = true;
          continue;
        }
        const space = element.length > 0 && (leadingSpace || element.spacePending);
        const length = value.length + Number(space);
        if (!charge(length)) return false;
        if (space) element.parts.push(' ');
        element.parts.push(value);
        element.length += length;
        element.spacePending = trailingSpace;
      }
      return true;
    },
    close() {
      const element = elements.pop();
      if (!element) return false;
      if (!element.length) return true;
      const displayPath = displayXmlPath([...elements.map(parent => parent.name), element.name]);
      // Split checks visit increasing offsets, so one cursor can read the
      // original parts until the whole element has a passage reservation.
      let partIndex = 0;
      let partStart = 0;
      const segmentedText = {
        length: element.length,
        charCodeAt(index: number): number {
          while (index >= partStart + element.parts[partIndex].length) {
            partStart += element.parts[partIndex].length;
            partIndex += 1;
          }
          return element.parts[partIndex].charCodeAt(index - partStart);
        },
      };
      const passageEnds: number[] = [];
      for (let start = 0; start < element.length;) {
        let end = Math.min(start + limits.maxPassageChars, element.length);
        if (splitsSurrogatePair(segmentedText, end)) end -= 1;
        if (end === start || passages.length + passageEnds.length >= limits.maxPassages
          || !charge(end - start + displayPath.length)) return false;
        passageEnds.push(end);
        start = end;
      }
      const value = element.parts.join('');
      let start = 0;
      for (const end of passageEnds) {
        passages.push({
          passageId: 'p' + element.ordinal + '.' + start,
          anchor: { kind: 'xml', ordinal: element.ordinal, start, end },
          text: value.slice(start, end),
          contextPassageIds: [],
          eligibleForScreening: true,
          xmlDisplayPath: displayPath,
        });
        start = end;
      }
      return true;
    },
  });
  if (result.ok === false) {
    return gapExtraction('xml', PARSER_ID, PARSER_VERSION, { code: XML_FAILURE_GAPS[result.code], detail: 'xml:' + result.code });
  }
  passages.sort((left, right) => left.anchor.ordinal - right.anchor.ordinal || left.anchor.start - right.anchor.start);
  return {
    schemaVersion: 1,
    parserId: PARSER_ID,
    parserVersion: PARSER_VERSION,
    policyVersion: DISCOVERY_POLICY_VERSION,
    passages,
    cells: [],
    pdfRuns: [],
    gaps: [],
    inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
}
