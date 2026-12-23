import { once } from 'node:events';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createAnchorResolver, displayXmlAnchor, displayXmlPath } from '../../../../src/blueprint/discovery/anchors';
import { AnchorSchema, ExtractionSchema, PassageSchema, SourceFormatSchema, type XmlAnchor } from '../../../../src/blueprint/discovery/contracts';
import { extractXml } from '../../../../src/blueprint/discovery/extraction/xml';
import { LIVE_XML_LIMITS, preflightLiveXml, type LiveXmlLimits } from '../../../../src/blueprint/discovery/extraction/xmlBounds';
import { DISCOVERY_LIMITS } from '../../../../src/blueprint/discovery/limits';
import { anchorsIntersect } from '../../../../src/blueprint/discovery/retrieval';

const bytes = (text: string) => Buffer.from(text, 'utf8');
const limits = (overrides: Partial<LiveXmlLimits> = {}): LiveXmlLimits => ({ ...LIVE_XML_LIMITS, ...overrides });

test('XML format and its compact four-field anchor are strict', () => {
  const anchor = { kind: 'xml', ordinal: 200_000, start: 0, end: 2 } as const;
  expect(SourceFormatSchema.parse('xml')).toBe('xml');
  expect(AnchorSchema.parse(anchor)).toEqual(anchor);
  expect(displayXmlAnchor(anchor)).toBe('x:200000:0-2');
  expect(AnchorSchema.safeParse({ ...anchor, ordinal: 0 }).success).toBe(false);
  expect(AnchorSchema.safeParse({ ...anchor, end: 0 }).success).toBe(false);
  expect(AnchorSchema.safeParse({ ...anchor, xmlDisplayPath: '/fixture' }).success).toBe(false);
  const passage = { passageId: 'p1', anchor, text: 'ab', contextPassageIds: [], eligibleForScreening: true };
  expect(PassageSchema.safeParse({ ...passage, xmlDisplayPath: '/fixture' }).success).toBe(true);
  expect(PassageSchema.safeParse({ ...passage, xmlDisplayPath: 'x'.repeat(513) }).success).toBe(false);
  expect(PassageSchema.safeParse({ ...passage, anchor: { kind: 'text', start: 0, end: 2 }, xmlDisplayPath: '/fixture' }).success).toBe(false);
});

test('64-deep namespace-qualified CDATA uses UTF-16 offsets and ignores the display path when resolving', () => {
  const names = Array.from({ length: 64 }, (_, index) => 'f:fixture' + String(index));
  const xml = '<' + names[0] + ' xmlns:f="urn:fixture">' + names.slice(1).map(name => '<' + name + '>').join('')
    + '  hello <![CDATA[🍐   world]]>' + names.slice().reverse().map(name => '</' + name + '>').join('');
  const result = ExtractionSchema.parse(extractXml(bytes(xml), limits()));
  const anchor: XmlAnchor = { kind: 'xml', ordinal: 64, start: 6, end: 8 };
  const leaf = result.passages.find(passage => passage.anchor.kind === 'xml' && passage.anchor.ordinal === 64);
  expect(leaf).toMatchObject({ anchor: { ...anchor, start: 0, end: 14 }, text: 'hello 🍐 world', xmlDisplayPath: displayXmlPath(names) });
  expect(leaf?.xmlDisplayPath).toHaveLength(512);
  expect(leaf?.xmlDisplayPath?.endsWith('…')).toBe(true);
  const resolve = createAnchorResolver('xml', result);
  expect(resolve(anchor)).toEqual({ ok: true, quote: '🍐', headerContext: null });
  expect(resolve({ ...anchor, start: 7 })).toEqual({ ok: false, reason: 'surrogate_boundary' });
  expect(resolve({ ...anchor, end: 15 })).toEqual({ ok: false, reason: 'anchor_out_of_bounds' });
  const changedPath = { ...result, passages: result.passages.map(passage => ({ ...passage, xmlDisplayPath: '/different/display' })) };
  expect(createAnchorResolver('xml', changedPath)(anchor)).toEqual(resolve(anchor));
});

test('display truncation preserves a whole UTF-16 code point at its cut', () => {
  const clipped = displayXmlPath(['a'.repeat(508), '🍐x'.repeat(3)]);
  expect(clipped).toHaveLength(511);
  expect(clipped.endsWith('/…')).toBe(true);
  expect(clipped).not.toContain('\ud83c');
});

test('XML ranges intersect only within the same element and with actual half-open overlap', () => {
  const left: XmlAnchor = { kind: 'xml', ordinal: 2, start: 1, end: 4 };
  for (const [right, intersects] of [
    [{ ...left, start: 3, end: 6 }, true],
    [{ ...left, start: 0, end: 2 }, true],
    [{ ...left, start: 4, end: 6 }, false],
    [{ ...left, ordinal: 3 }, false],
  ] as const) {
    expect(anchorsIntersect(left, right)).toBe(intersects);
    expect(anchorsIntersect(right, left)).toBe(intersects);
  }
});

const preflightCases: { xml: string; bound: keyof LiveXmlLimits; count: number }[] = [
  { xml: '<a><b>x</b></a>', bound: 'maxDepth', count: 2 },
  { xml: '<a><b>x</b><!--c--><?p q?></a>', bound: 'maxNodes', count: 5 },
  { xml: '<a x="1" y="2">t</a>', bound: 'maxAttributes', count: 2 },
  { xml: '<a abcd="1">t</a>', bound: 'maxNameChars', count: 4 },
  { xml: '<a><!--éé-->t</a>', bound: 'maxCommentPiBytes', count: 4 },
  { xml: '<a>ab</a>', bound: 'maxDecodedTextChars', count: 2 },
  { xml: '<a>x</a>', bound: 'maxPartBytes', count: 8 },
];

test.each(preflightCases)('live preflight honors $bound at equality and refuses one above', ({ xml, bound, count }) => {
  expect(preflightLiveXml(bytes(xml), limits({ [bound]: count })).ok).toBe(true);
  expect(preflightLiveXml(bytes(xml), limits({ [bound]: count - 1 })).ok).toBe(false);
});

test.each([
  '<!DOCTYPE r><r/>',
  '<r>&other;</r>',
  '<r>&AMP;</r>',
  '<r>&#0;</r>',
  '<?xml garbage?><r>ok</r>',
  '<r xmlns:a="urn:fixture" xmlns:b="urn:fixture" a:v="1" b:v="2">ok</r>',
  '<r>ok]]>text</r>',
  '<r><s></r>',
  '<r/><s/>',
  '<r><n:include xmlns:n="http://www.w3.org/2001/XInclude"/></r>',
])('unsupported or malformed XML yields a fixed gap: %s', xml => {
  const result = extractXml(bytes(xml), limits());
  expect(result.passages).toEqual([]);
  expect(result.gaps).toHaveLength(1);
  expect(result.gaps[0].code).toMatch(/^(corrupt|unsupported_content)$/);
});

test('predefined and numeric references are decoded, and invalid UTF-8 yields a gap', () => {
  const valid = extractXml(bytes('<x>&amp;&lt;&gt;&apos;&quot;&#32;&#x1F350;</x>'), limits());
  expect(valid.passages[0].text).toBe('&<>\'" 🍐');
  const invalid = extractXml(Buffer.from([0xc3, 0x28]), limits());
  expect(invalid).toMatchObject({ passages: [], gaps: [{ code: 'invalid_encoding' }] });
});

test('one cumulative materialization budget charges descendants, ancestors and emitted text', () => {
  const xml = bytes('<a><b>ab</b></a>');
  expect(extractXml(xml, limits({ maxMaterializedChars: 14 })).passages.map(passage => passage.text)).toEqual(['ab', 'ab']);
  expect(extractXml(xml, limits({ maxMaterializedChars: 13 }))).toMatchObject({ passages: [], gaps: [{ code: 'resource_limit' }] });
  expect(extractXml(xml, limits({ maxPassages: 2 })).passages).toHaveLength(2);
  expect(extractXml(xml, limits({ maxPassages: 1 }))).toMatchObject({ passages: [], gaps: [{ code: 'resource_limit' }] });
});

test('each emitted passage charges its display metadata to the materialization budget', () => {
  const xml = bytes('<abcde>abcdef</abcde>');
  const equal = extractXml(xml, limits({ maxPassageChars: 2, maxMaterializedChars: 30 }));
  expect(equal.passages.map(passage => passage.xmlDisplayPath)).toEqual(['/abcde', '/abcde', '/abcde']);
  expect(extractXml(xml, limits({ maxPassageChars: 2, maxMaterializedChars: 29 })))
    .toMatchObject({ passages: [], gaps: [{ code: 'resource_limit' }] });
});

test('reserves the full passage charge before joining element text', () => {
  const xml = bytes('<r>A<![CDATA[B]]></r>');
  const join = Array.prototype.join;
  let elementJoins = 0;
  const spy = jest.spyOn(Array.prototype, 'join').mockImplementation(function (this: unknown[], separator?: string) {
    if (separator === '' && this.length === 2 && this[0] === 'A' && this[1] === 'B') elementJoins += 1;
    return join.call(this, separator);
  });
  let rejected: ReturnType<typeof extractXml>;
  try {
    rejected = extractXml(xml, limits({ maxMaterializedChars: 5 }));
  } finally {
    spy.mockRestore();
  }
  expect(rejected).toMatchObject({ passages: [], gaps: [{ code: 'resource_limit' }] });
  expect(elementJoins).toBe(0);
  expect(extractXml(xml, limits({ maxMaterializedChars: 6 })).passages.map(passage => passage.text)).toEqual(['AB']);
});

test('normalizes XML whitespace and preserves nonbreaking text spaces', () => {
  const original = '<r>  first\u00a0second \t\n third\u3000fourth  </r>';
  const result = extractXml(bytes(original), limits());
  expect(result.passages.map(passage => passage.text)).toEqual(['first\u00a0second third\u3000fourth']);
});

test.each(['<x>a🍐b</x>', '<x>a<![CDATA[🍐]]>b</x>'])(
  'passage splits preserve element coordinates and whole UTF-16 code points for %s', document => {
    const xml = bytes(document);
    const extraction = ExtractionSchema.parse(extractXml(xml, limits({ maxPassageChars: 2 })));
    expect(extraction.passages.map(passage => passage.text)).toEqual(['a', '🍐', 'b']);
    expect(createAnchorResolver('xml', extraction)({ kind: 'xml', ordinal: 1, start: 0, end: 4 }))
      .toEqual({ ok: true, quote: 'a🍐b', headerContext: null });
    expect(extractXml(xml, limits({ maxPassageChars: 1 }))).toMatchObject({ passages: [], gaps: [{ code: 'resource_limit' }] });
  },
);

async function parserReply(job: { bytes: Uint8Array; action?: 'live_xml' | 'unknown'; format?: string }): Promise<unknown> {
  const generation = 7;
  const worker = new Worker(path.resolve('scripts/blueprint-discovery-parser.mjs'), {
    workerData: { protocol: 1, generation },
    env: {}, execArgv: [],
    resourceLimits: {
      maxOldGenerationSizeMb: DISCOVERY_LIMITS.parser.maxOldGenerationSizeMb,
      maxYoungGenerationSizeMb: DISCOVERY_LIMITS.parser.maxYoungGenerationSizeMb,
    },
  });
  try {
    const [ready] = await once(worker, 'message');
    expect(ready).toEqual({ type: 'ready', protocol: 1, generation });
    const reply = once(worker, 'message');
    worker.postMessage({ type: 'job', protocol: 1, generation, ...job });
    return (await reply)[0] as unknown;
  } finally {
    await worker.terminate();
  }
}

test('the ESM worker handles an explicit live XML job and preserves the unmarked protocol', async () => {
  expect(await parserReply({ action: 'live_xml', bytes: bytes('<x>live XML</x>') })).toMatchObject({
    type: 'result', generation: 7,
    result: { kind: 'extraction', extraction: { passages: [{ text: 'live XML', anchor: { kind: 'xml', ordinal: 1, start: 0, end: 8 } }] } },
  });
  expect(await parserReply({ format: 'txt', bytes: bytes('legacy') })).toMatchObject({
    type: 'result', generation: 7,
    result: { kind: 'extraction', extraction: { passages: [{ text: 'legacy', anchor: { kind: 'text', start: 0, end: 6 } }] } },
  });
  expect(await parserReply({ format: 'xml', bytes: bytes('<x>unmarked</x>') })).toMatchObject({
    type: 'failure', generation: 7, gap: { code: 'unsupported_format' },
  });
  expect(await parserReply({ action: 'unknown', format: 'txt', bytes: bytes('unmarked only') })).toMatchObject({
    type: 'failure', generation: 7, gap: { code: 'unsupported_format', detail: 'parser_action_unsupported' },
  });
});
