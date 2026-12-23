import { sha256Hex } from '../../../../../src/blueprint/discovery/canonical';
import { admitOriginals } from '../../../../../src/blueprint/discovery/extraction/admission';
import { extractPdf, PDFJS_PINNED_VERSION } from '../../../../../src/blueprint/discovery/extraction/pdf';
import { preflightXml } from '../../../../../src/blueprint/discovery/extraction/xmlBounds';
import { checkEntryName, readBoundedZip } from '../../../../../src/blueprint/discovery/extraction/zipBounds';
import { parserFixtures } from './generatedParserFixtures';

it('admits a fixed view of the allowlisted bytes and retains a private copy', () => {
  const view = Buffer.from('xsyntheticy').subarray(1, -1);
  const digest = sha256Hex(view);
  const result = admitOriginals('synthetic', [{ fileName: 'example.txt', bytes: view }], new Set([digest]));
  expect(result.admitted).toHaveLength(1);
  view.fill(0);
  result.admitted[0].bytes.fill(0);
  expect(Buffer.from(result.admitted[0].bytes).toString()).toBe('synthetic');
  expect(result.admitted[0].originalSha256).toBe(digest);
});

it('reads an original bytes getter once and copies the listed view', () => {
  const listed = Buffer.from('listed');
  const read = jest.fn(() => Buffer.from('different bytes')).mockReturnValueOnce(listed);
  const original = { fileName: 'example.txt', get bytes() { return read(); } };
  const result = admitOriginals('synthetic', [original], new Set([sha256Hex(listed)]));
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.admitted[0].originalBytes).toBe(listed.byteLength);
  expect(Buffer.from(result.admitted[0].bytes)).toEqual(listed);
});

it('refuses shared, resizable and detached original byte storage', () => {
  const shared = new Uint8Array(new SharedArrayBuffer(4));
  const resizable = new Uint8Array(Reflect.construct(ArrayBuffer, [4, { maxByteLength: 8 }]) as ArrayBuffer);
  const detached = new Uint8Array(4);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  for (const bytes of [shared, resizable, detached]) {
    Object.defineProperty(bytes, 'buffer', { value: new ArrayBuffer(4) });
    expect(() => admitOriginals('synthetic', [{ fileName: 'example.txt', bytes }], new Set()))
      .toThrow('admission requires fixed Uint8Array bytes');
  }
});

it('rechecks an empty view after listing later originals', () => {
  const bytes = new Uint8Array(0);
  const later = {
    fileName: 'later.txt',
    get bytes() {
      structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
      return Uint8Array.of(1);
    },
  };
  expect(() => admitOriginals('synthetic', [{ fileName: 'example.txt', bytes }, later], new Set()))
    .toThrow('admission requires fixed Uint8Array bytes');
});

it('refuses XML declarations and enforces tightened depth and byte limits', () => {
  expect(preflightXml(Buffer.from('<!DOCTYPE root><root/>'))).toEqual({ ok: false, code: 'dtd' });
  expect(preflightXml(Buffer.from('<root><child/></root>'), { maxDepth: 1 })).toEqual({
    ok: false, code: 'too_deep',
  });
  expect(preflightXml(Buffer.from('<root/>'), { maxPartBytes: 1 })).toEqual({ ok: false, code: 'too_large' });
});

it('rejects invalid XML limit options before parsing', () => {
  const bytes = Buffer.from('<root/>');
  expect(() => preflightXml(bytes, { maxDepth: NaN })).toThrow(TypeError);
  expect(() => preflightXml(bytes, { maxPartBytes: Infinity })).toThrow(TypeError);
});

it('rejects unsafe archive names and stops on the ZIP entry and expansion limits', async () => {
  expect(checkEntryName(Buffer.from('/absolute.xml'), false)).toEqual({ ok: false, code: 'unsafe_name' });
  const fixture = parserFixtures().find(([format]) => format === 'docx');
  if (fixture === undefined) throw new Error('Generated DOCX fixture is missing');
  await expect(readBoundedZip(fixture[1], () => true, { maxEntries: 1 })).resolves.toEqual({
    ok: false, code: 'too_many_entries',
  });
  await expect(readBoundedZip(fixture[1], () => true, { maxEntryExpandedBytes: 1 })).resolves.toEqual({
    ok: false, code: 'entry_too_large',
  });
});

it('rejects invalid ZIP limit options before opening a generated archive', async () => {
  const fixture = parserFixtures().find(([format]) => format === 'docx');
  if (fixture === undefined) throw new Error('Generated DOCX fixture is missing');
  const keep = jest.fn(() => false);
  for (const overrides of [
    { maxEntries: NaN },
    { maxEntryExpandedBytes: Infinity },
    { maxArchiveExpandedBytes: NaN },
    { maxInflationRatio: NaN },
  ]) {
    await expect(readBoundedZip(fixture[1], keep, overrides)).rejects.toThrow(TypeError);
  }
  expect(keep).not.toHaveBeenCalled();
});

it('supplies only the fixed local PDF options and a copy of the document bytes', async () => {
  const fixture = parserFixtures().find(([format]) => format === 'pdf');
  if (fixture === undefined) throw new Error('Generated PDF fixture is missing');
  const destroy = jest.fn(async () => undefined);
  const getDocument = jest.fn((_parameters: Record<string, unknown>) => ({
    promise: Promise.reject(new Error('generated load failure')),
    destroy,
  }));
  await extractPdf(fixture[1], { version: PDFJS_PINNED_VERSION, getDocument });
  expect(getDocument).toHaveBeenCalledTimes(1);
  const [parameters] = getDocument.mock.calls[0];
  expect(parameters).toEqual({
    data: Uint8Array.from(fixture[1]),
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
  });
  expect(parameters.data).not.toBe(fixture[1]);
  expect(destroy).toHaveBeenCalledTimes(1);
});
