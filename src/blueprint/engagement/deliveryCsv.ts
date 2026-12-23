/** A cell that a spreadsheet could run as a formula, or that it would not keep as written. */
export class CsvCellError extends Error {
  constructor(readonly file: string, readonly row: number, readonly column: string, readonly problem: 'formula' | 'control_character' | 'too_long') {
    super(`${file}, row ${row}, column ${column}: ${problem}`); this.name = 'CsvCellError';
  }
}
/** The longest text that a spreadsheet cell holds. */
const MAX_CELL = 32767;
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const PLAIN_NUMBER = /^[+-]?\d+(?:\.\d+)?$/;
// Invisible characters in front do not stop every spreadsheet from seeing a formula, and some read the full-width forms too.
const FORMULA = /^[\s\p{Cf}]*[=+\-@\uff1d\uff0b\uff0d\uff20]/u;

function problemIn(value: string): CsvCellError['problem'] | undefined {
  if (value.length > MAX_CELL) return 'too_long';
  // Tabs and line breaks are fine inside a quoted cell. Other control characters and half of a surrogate pair are not.
  if (/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\t\n\r]/g, ''))) return 'control_character';
  return FORMULA.test(value) && !PLAIN_NUMBER.test(value) ? 'formula' : undefined;
}
/** Wording such as "- Post daily" or "@Finance" is fine in a record, so it gets a label in front instead of being refused. */
export const CELL_LABEL = 'Text: ';
export const labelled = (value: string): string => problemIn(value) === 'formula' ? `${CELL_LABEL}${value}` : value;
/** RFC 4180 with every cell quoted and a byte-order mark, so spreadsheets read it as UTF-8. Row numbers in errors count the heading as row 1. */
export function toCsv(file: string, headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[], index: number) => cells.map((cell, i) => {
    const problem = problemIn(cell);
    if (problem) throw new CsvCellError(file, index + 1, headers[i], problem);
    return `"${cell.replace(/"/g, '""')}"`;
  }).join(',');
  return `${BYTE_ORDER_MARK}${[headers, ...rows].map(line).join('\r\n')}\r\n`;
}
/** Reads what `toCsv` writes. */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  return rows;
}
