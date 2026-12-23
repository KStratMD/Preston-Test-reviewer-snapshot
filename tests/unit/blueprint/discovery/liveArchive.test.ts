import { once } from 'node:events';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import {
  createArchiveBudget, readLiveArchive, readLiveOoxml, type ArchiveOutcome, type MemberOutcome,
} from '../../../../src/blueprint/discovery/extraction/liveArchive';
import * as liveXml from '../../../../src/blueprint/discovery/extraction/xml';
import { readBoundedZip, readLiveParts } from '../../../../src/blueprint/discovery/extraction/zipBounds';
import { DISCOVERY_LIMITS } from '../../../../src/blueprint/discovery/limits';
import { fixtureZip, parserFixtures, repetitiveWorkbook } from './extraction/generatedParserFixtures';

const byteLimit = DISCOVERY_LIMITS.zip.maxArchiveExpandedBytes;

function original(format: 'docx' | 'pdf'): Buffer {
  const match = parserFixtures().find(([kind]) => kind === format);
  if (!match) throw new Error('Missing generated parser fixture');
  return match[1];
}

test.each(['declaredBytes', 'inflatedBytes'] as const)(
  'two individually valid OOXML members exhaust one shared %s ceiling',
  async counter => {
    const docx = original('docx');
    const standalone = await readLiveOoxml(docx, createArchiveBudget());
    expect(standalone.passages[0].text).toBe('Synthetic DOCX');
    const inner = await readBoundedZip(docx, () => true);
    if (!inner.ok) throw new Error('The generated standalone fixture must also be valid for the legacy reader');
    const archive = fixtureZip({ 'one.docx': docx, 'two.docx': docx });
    const combined = 2 * (docx.length + inner.expandedBytes);

    const exact = { ...createArchiveBudget(), [counter]: byteLimit - combined };
    const complete: MemberOutcome[] = [];
    expect(await readLiveArchive(archive, exact, row => complete.push(row))).toEqual({ ok: true });
    expect(complete).toHaveLength(2);
    expect(exact[counter]).toBe(byteLimit);
    expect(exact.outerEntries).toBe(2);
    expect(exact.totalEntries).toBe(2 + 2 * inner.entries.length);

    const tight = { ...createArchiveBudget(), [counter]: byteLimit - combined + 1 };
    const tentative: MemberOutcome[] = [];
    const outcome = await readLiveArchive(archive, tight, row => tentative.push(row));
    const installed = outcome.ok ? tentative : [];
    expect(outcome).toEqual({ ok: false, reason: 'archive_budget' });
    expect(tentative).toHaveLength(1);
    expect(installed).toEqual([]);
  },
);

test('a legitimately repetitive worksheet passes standalone and nested live OOXML', async () => {
  const workbook = repetitiveWorkbook();
  expect(await readBoundedZip(workbook, () => true)).toEqual({ ok: false, code: 'inflation_ratio' });
  const aloneBudget = createArchiveBudget();
  const standalone = await readLiveOoxml(workbook, aloneBudget);
  expect(standalone.gaps).toEqual([]);
  expect(standalone.cells).toHaveLength(40);
  const outerBudget = createArchiveBudget();
  const rows: MemberOutcome[] = [];
  expect(await readLiveArchive(fixtureZip({ 'workbook.bin': workbook }), outerBudget, row => rows.push(row))).toEqual({ ok: true });
  expect(rows).toMatchObject([{ path: 'workbook.bin', ok: true, format: 'xlsx', sha256: sha256Hex(workbook), extraction: standalone }]);
  expect(outerBudget.inflatedBytes).toBe(aloneBudget.inflatedBytes + workbook.length);
  expect(outerBudget.declaredBytes).toBe(aloneBudget.declaredBytes + workbook.length);
  expect(outerBudget.totalEntries).toBe(aloneBudget.totalEntries + 1);
});

test('stored ZIP size can exceed the per-source limit while each XML source fits', async () => {
  const sourceLimit = DISCOVERY_LIMITS.packet.maxOriginalBytesPerSource;
  const commentText = ' '.repeat(32 * 1024);
  const comments = ('<!--Generated document note' + commentText + '-->').repeat(128);
  const xml = '<doc>Generated text' + comments + '</doc>';
  const archive = fixtureZip({ 'first.xml': xml, 'second.xml': xml });
  expect(Buffer.byteLength(xml)).toBeLessThan(sourceLimit);
  expect(archive.length).toBeGreaterThan(sourceLimit);

  const rows: MemberOutcome[] = [];
  const budget = createArchiveBudget();
  expect(await readLiveArchive(archive, budget, row => rows.push(row))).toEqual({ ok: true });
  expect(rows).toMatchObject([
    { path: 'first.xml', ok: true, format: 'xml' },
    { path: 'second.xml', ok: true, format: 'xml' },
  ]);
  expect(budget.inflatedBytes).toBe(2 * Buffer.byteLength(xml));
});

test('inner parts omitted from the retained map still count toward actual inflation', async () => {
  const contentTypes = '<Types/>';
  const attachment = Buffer.from('Generated attachment');
  const archive = fixtureZip({
    '[Content_Types].xml': contentTypes, 'objects/attachment.bin': attachment, 'objects/': '',
  }, { deflate: new Set(['objects/attachment.bin']) });
  const size = Buffer.byteLength(contentTypes) + attachment.length;
  const budget = { ...createArchiveBudget(), inflatedBytes: byteLimit - size };
  const result = await readLiveParts(archive, budget, name => name.endsWith('.xml'));
  expect(result).toEqual({
    ok: true,
    parts: new Map([['[Content_Types].xml', Buffer.from(contentTypes)]]),
    entries: [
      { name: '[Content_Types].xml', expandedBytes: Buffer.byteLength(contentTypes), kept: true },
      { name: 'objects/attachment.bin', expandedBytes: attachment.length, kept: false },
      { name: 'objects/', expandedBytes: 0, kept: false },
    ],
    expandedBytes: size,
  });
  expect(budget.inflatedBytes).toBe(byteLimit);
});

test('member metadata accounts for refusals without opening encrypted entries and symlinks', async () => {
  const pdf = original('pdf');
  const rows: MemberOutcome[] = [];
  const input = fixtureZip({
    'notes.txt': 'Synthetic notes',
    'xml.xml': '<r>XML text</r>',
    'pdf.unknown': pdf,
    'nested.zip': fixtureZip({ 'ordinary.txt': 'Nested text' }),
    'lock.txt': 'Unreadable test member',
    'link.txt': 'Synthetic link metadata',
    'unsupported.bin': 'Unsupported suffix',
    'binary.txt': Buffer.from([0, 10]),
    'bad.xml': '<r><missing></r>',
  }, { encrypted: new Set(['lock.txt']), symlinks: new Set(['link.txt']) });
  expect(await readLiveArchive(input, createArchiveBudget(), row => rows.push(row))).toEqual({ ok: true });
  expect(rows).toMatchObject([
    { path: 'notes.txt', ok: true, format: 'txt', sha256: sha256Hex(Buffer.from('Synthetic notes')) },
    { path: 'xml.xml', ok: true, format: 'xml', extraction: { passages: [{ text: 'XML text' }] } },
    { path: 'pdf.unknown', ok: true, format: 'pdf', sha256: sha256Hex(pdf) },
    { path: 'nested.zip', ok: false, reason: 'nested_archive' },
    { path: 'lock.txt', ok: false, reason: 'encrypted' },
    { path: 'link.txt', ok: false, reason: 'symlink' },
    { path: 'unsupported.bin', ok: false, reason: 'unsupported_type' },
    { path: 'binary.txt', ok: false, reason: 'unsupported_type' },
    { path: 'bad.xml', ok: false, reason: 'invalid_source' },
  ]);
  for (const row of rows) if (!row.ok) expect(row).not.toHaveProperty('sha256');
  const refusedOnly = createArchiveBudget();
  expect(await readLiveArchive(fixtureZip({ 'link.txt': 'Synthetic link metadata', 'lock.txt': 'Unreadable test member' },
    { symlinks: new Set(['link.txt']), encrypted: new Set(['lock.txt']) }), refusedOnly, () => undefined)).toEqual({ ok: true });
  expect(refusedOnly.inflatedBytes).toBe(0);
});

test.each([
  ['/notes.txt', 'unsafe_name'],
  ['folder/../notes.txt', 'unsafe_name'],
  ['bad\u0001.txt', 'unsafe_name'],
  ['Résumé.txt', 'duplicate_name'],
] as const)('an unsafe or duplicate central name refuses the whole archive: %s', async (name, reason) => {
  const seen = jest.fn();
  const archive = fixtureZip({ 'résumé.txt': 'First file', [name]: 'Second file' });
  expect(await readLiveArchive(archive, createArchiveBudget(), seen)).toEqual({ ok: false, reason });
  expect(seen).not.toHaveBeenCalled();
});

test('outer and nested entry ceilings are checked before member streams are opened', async () => {
  const emit = jest.fn();
  expect(await readLiveArchive(fixtureZip({ 'note.txt': 'One' }), { ...createArchiveBudget(), outerEntries: 256 }, emit))
    .toEqual({ ok: false, reason: 'archive_budget' });
  expect(emit).not.toHaveBeenCalled();
  const keep = jest.fn(() => true);
  expect(await readLiveParts(original('docx'), { ...createArchiveBudget(), totalEntries: 2_048 }, keep))
    .toEqual({ ok: false, code: 'too_many_entries' });
  expect(keep).not.toHaveBeenCalled();
});

type ArchiveMessage =
  | { type: 'member'; generation: number; row: MemberOutcome }
  | { type: 'archive_end'; generation: number; outcome: ArchiveOutcome };

test('the live archive worker emits tentative rows and one terminal outcome', async () => {
  const generation = 13;
  const worker = new Worker(path.resolve('scripts/blueprint-discovery-parser.mjs'), {
    workerData: { protocol: 1, generation }, env: {}, execArgv: [],
    resourceLimits: {
      maxOldGenerationSizeMb: DISCOVERY_LIMITS.parser.maxOldGenerationSizeMb,
      maxYoungGenerationSizeMb: DISCOVERY_LIMITS.parser.maxYoungGenerationSizeMb,
    },
  });
  try {
    const [ready] = await once(worker, 'message');
    expect(ready).toEqual({ type: 'ready', protocol: 1, generation });
    const received: ArchiveMessage[] = [];
    const terminal = new Promise<void>((resolve, reject) => {
      worker.once('error', reject);
      worker.on('message', (event: ArchiveMessage) => {
        received.push(event);
        if (event.type === 'archive_end') resolve();
      });
    });
    worker.postMessage({
      type: 'job', protocol: 1, generation, action: 'live_archive',
      bytes: fixtureZip({ 'first.txt': 'Synthetic text', 'second.xml': '<x>XML</x>' }),
    });
    await terminal;
    expect(received).toMatchObject([
      { type: 'member', generation, row: { path: 'first.txt', ok: true, format: 'txt' } },
      { type: 'member', generation, row: { path: 'second.xml', ok: true, format: 'xml' } },
      { type: 'archive_end', generation, outcome: { ok: true } },
    ]);
  } finally {
    await worker.terminate();
  }
});

test('an ordinary member parser failure preserves separate valid members', async () => {
  const parser = jest.spyOn(liveXml, 'extractXml').mockImplementationOnce(() => { throw new Error('Generated parser failure'); });
  try {
    const rows: MemberOutcome[] = [];
    const archive = fixtureZip({ 'one.txt': 'First', 'two.xml': '<x>Unexpected local failure</x>', 'three.txt': 'Last' });
    expect(await readLiveArchive(archive, createArchiveBudget(), row => rows.push(row))).toEqual({ ok: true });
    expect(rows).toMatchObject([
      { path: 'one.txt', ok: true, format: 'txt' },
      { path: 'two.xml', ok: false, reason: 'invalid_source' },
      { path: 'three.txt', ok: true, format: 'txt' },
    ]);
  } finally {
    parser.mockRestore();
  }
});

test('inner OOXML metadata refuses before any part stream opens', async () => {
  const fakeOffice = fixtureZip({ '[Content_Types].xml': '<Types/>', 'lock.xml': '<locked/>' }, { encrypted: new Set(['lock.xml']) });
  const budget = createArchiveBudget();
  const keep = jest.fn(() => true);
  expect(await readLiveParts(fakeOffice, budget, keep)).toEqual({ ok: false, code: 'encrypted' });
  expect(keep).not.toHaveBeenCalled();
  expect(budget.inflatedBytes).toBe(0);
  const rows: MemberOutcome[] = [];
  expect(await readLiveArchive(fixtureZip({ 'book.docx': fakeOffice }), createArchiveBudget(), row => rows.push(row))).toEqual({ ok: true });
  expect(rows).toMatchObject([{ path: 'book.docx', ok: false, reason: 'encrypted' }]);
});
