import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

const launchers = new Set(['package/bin/squire-blueprint-practice.cjs', 'package/bin/squire-blueprint-workbench.cjs']);
const invalid = reason => new Error(`Invalid npm tar archive: ${reason}`);
const zero = bytes => bytes.every(byte => byte === 0);
function octal(header, offset, width, label) {
  const text = header.subarray(offset, offset + width).toString('latin1');
  if (!/^ *[0-7]+[\0 ]*$/.test(text)) throw invalid(`invalid ${label} field`);
  return Number.parseInt(text, 8);
}
function checksum(header) {
  let sum = 8 * 0x20;
  for (let i = 0; i < 512; i++) if (i < 148 || i >= 156) sum += header[i];
  return sum;
}
const text = bytes => bytes.toString('utf8').replace(/\0.*$/s, '');

// Only for the build's trusted npm-pack output, never an extractor. npm/node-tar's
// Header uses mode[100:108], size[124:136], checksum[148:156] and type[156].
// Checksum is the sum of all 512 unsigned bytes, with its own field as spaces.
// Extended headers can override paths/sizes/modes, so refuse them rather than
// attempting to implement PAX/GNU formats in this narrowly scoped normalizer.
export function normalizeLauncherModes(tarball) {
  const tar = gunzipSync(fs.readFileSync(tarball));
  if (tar.length % 512 !== 0) throw invalid('truncated header or padding');
  const found = new Set(), changes = [];
  let offset = 0, ended = false;
  while (offset < tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (zero(header)) {
      if (tar.length - offset < 1024 || !zero(tar.subarray(offset))) throw invalid('incomplete end marker or trailing data');
      ended = true;
      break;
    }
    if (octal(header, 148, 8, 'checksum') !== checksum(header)) throw invalid('header checksum mismatch');
    if (header.subarray(257, 265).toString('latin1') !== 'ustar\x0000') throw invalid('unsupported header format');
    const type = header[156];
    if (![0, 48, 49, 50, 53].includes(type)) throw invalid('unsupported tar entry type or extension header');
    const prefix = text(header.subarray(345, header[475] === 0 ? 475 : 500));
    const name = (prefix ? prefix + '/' : '') + text(header.subarray(0, 100));
    const mode = octal(header, 100, 8, 'mode'), size = octal(header, 124, 12, 'size');
    const end = offset + 512 + Math.ceil(size / 512) * 512;
    if (end > tar.length) throw invalid(`truncated entry ${name}`);
    if (launchers.has(name)) {
      if (found.has(name)) throw invalid(`duplicate launcher ${name}`);
      if (type !== 0 && type !== 48) throw invalid(`launcher is not a regular file: ${name}`);
      found.add(name);
      if (mode !== 0o755) changes.push(offset);
    }
    offset = end;
  }
  if (!ended) throw invalid('missing end marker');
  for (const name of launchers) if (!found.has(name)) throw invalid(`missing launcher ${name}`);
  if (changes.length === 0) return false;
  // Finish validating the entire archive before modifying or writing any bytes.
  for (const position of changes) {
    const header = tar.subarray(position, position + 512);
    header.write('0000755\0', 100, 8, 'ascii');
    header.write(checksum(header).toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  }
  fs.writeFileSync(tarball, gzipSync(tar));
  return true;
}
