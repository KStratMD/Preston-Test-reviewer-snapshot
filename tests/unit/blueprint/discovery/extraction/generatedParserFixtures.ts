import { crc32, deflateRawSync } from 'node:zlib';

function pdf(second?: string): Buffer {
  const stream = 'BT /F1 12 Tf 40 100 Td (Synthetic PDF) Tj'
    + (second ? ' 0 -25 Td (' + second + ') Tj' : '') + ' ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 160] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let bytes = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(bytes));
    bytes += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  });
  const xref = Buffer.byteLength(bytes);
  bytes += 'xref\n0 6\n0000000000 65535 f \n';
  bytes += offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(bytes + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

export function twoPassagePdf(): Buffer {
  return pdf('Second synthetic PDF passage');
}

export function fixtureZip(
  parts: Record<string, string | Buffer>,
  flags: { deflate?: ReadonlySet<string>; encrypted?: ReadonlySet<string>; symlinks?: ReadonlySet<string> } = {},
): Buffer {
  const bodies: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(parts)) {
    const entry = Buffer.from(name);
    const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
    const compression = flags.deflate?.has(name) ? 8 : 0;
    const packed = compression ? deflateRawSync(bytes) : bytes;
    const bitFlags = (flags.encrypted?.has(name) ? 1 : 0) | (entry.some(byte => byte > 0x7f) ? 0x0800 : 0);
    const symlink = flags.symlinks?.has(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt16LE(bitFlags, 6);
    local.writeUInt16LE(compression, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(entry.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(symlink ? (3 << 8) | 20 : 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(bytes), 16);
    central.writeUInt16LE(bitFlags, 8);
    central.writeUInt16LE(compression, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(entry.length, 28);
    central.writeUInt32LE(offset, 42);
    if (symlink) central.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    bodies.push(local, entry, packed);
    index.push(central, entry);
    offset += local.length + entry.length + packed.length;
  }
  const directory = Buffer.concat(index);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(index.length / 2, 8);
  footer.writeUInt16LE(index.length / 2, 10);
  footer.writeUInt32LE(directory.length, 12);
  footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, directory, footer]);
}

const ct = 'http://schemas.openxmlformats.org/package/2006/content-types';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const rd = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const doc = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rootLinks = (target: string) => '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd +
  '/officeDocument" Target="' + target + '"/></Relationships>';
const contentTypes = (part: string, type: string) => '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/' + part + '" ContentType="' + type + '"/></Types>';
const docx = fixtureZip({
  '[Content_Types].xml': contentTypes('word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'),
  '_rels/.rels': rootLinks('word/document.xml'),
  'word/document.xml': '<w:document xmlns:w="' + doc + '"><w:body><w:p><w:r><w:t>Synthetic DOCX</w:t></w:r></w:p></w:body></w:document>',
});
const xlsxParts = {
  '[Content_Types].xml': contentTypes('xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'),
  '_rels/.rels': rootLinks('xl/workbook.xml'),
  'xl/workbook.xml': '<workbook xmlns="' + sheet + '" xmlns:r="' + rd + '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + rd + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheet + '"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Synthetic XLSX</t></is></c></row></sheetData></worksheet>',
};
const xlsx = fixtureZip(xlsxParts);

export function fixtureWorkbook(sheetName: string, formula: string, cached: string): Buffer {
  return fixtureZip({
    ...xlsxParts,
    'xl/workbook.xml': xlsxParts['xl/workbook.xml'].replace('Sheet1', sheetName),
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheet + '"><sheetData><row r="1">'
      + '<c r="A1" t="str"><f>' + formula + '</f><v>' + cached + '</v></c></row></sheetData></worksheet>',
  });
}

export function repetitiveWorkbook(): Buffer {
  const worksheet = 'xl/worksheets/sheet1.xml';
  const text = 'Synthetic worksheet note '.repeat(130);
  const rows = Array.from({ length: 40 }, (_, index) => {
    const row = String(index + 1);
    return '<row r="' + row + '"><c r="A' + row + '" t="inlineStr"><is><t>' + text + '</t></is></c></row>';
  }).join('');
  return fixtureZip({ ...xlsxParts, [worksheet]: '<worksheet xmlns="' + sheet + '"><sheetData>' + rows
    + '</sheetData></worksheet>' }, { deflate: new Set([worksheet]) });
}

export const parserFixtures = () => [
  ['txt', Buffer.from('Synthetic TXT'), 'Synthetic TXT'],
  ['md', Buffer.from('Synthetic MD'), 'Synthetic MD'],
  ['csv', Buffer.from('Name\nSynthetic CSV\n'), 'Synthetic CSV'],
  ['docx', docx, 'Synthetic DOCX'],
  ['xlsx', xlsx, 'Synthetic XLSX'],
  ['pdf', pdf(), 'Synthetic PDF'],
] as const;
