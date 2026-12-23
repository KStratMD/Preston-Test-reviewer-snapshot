import type { Block } from './blocks';
const text = (value: string): string => value.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)
  .replace(/[\\`*\[\]|#~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, c => `&#${c.charCodeAt(0)};`).replace(/\r\n|\r|\n/g, '<br>')
  // GFM autolinks are recognized before entity decoding. Break their lexical
  // delimiters while preserving the original visible URL or email text.
  .replace(/(?:https?|ftp):/gi, scheme => scheme.replace(':', '&#58;'))
  .replace(/www\./gi, prefix => prefix.replace('.', '&#46;')).replace(/@/g, '&#64;');
const paragraph = (value: string): string => text(value).replace(/^([ \t]*)(~{3,}|-(?:[ \t]*-){2,}|={2,}|[-+](?=[ \t]|$)|\d+[.)](?=[ \t]|$))/, (_m, indent: string, marker: string) => indent + marker.replace(/[~\-+=.)]/, c => `&#${c.charCodeAt(0)};`))
  .replace(/^[ \t]+/, indent => indent.includes('\t') || indent.length >= 4 ? [...indent].map(c => `&#${c.charCodeAt(0)};`).join('') : indent);
const fence = (value: string): string => {
  let width = 3;
  for (const match of value.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
  const run = '`'.repeat(width);
  return `${run}text\n${value.replace(/\r\n|\r/g, '\n')}\n${run}`;
};
export function renderMarkdown(blocks: Block[]): string {
  const lines: string[] = [];
  for (const b of blocks) {
    switch (b.kind) {
      case 'heading': lines.push(`${'#'.repeat(b.level)} ${text(b.text)}`, ''); break;
      case 'paragraph': lines.push(paragraph(b.text), ''); break;
      case 'note': lines.push(`> ${paragraph(b.text)}`, ''); break;
      case 'list': for (const item of b.items) lines.push(`- ${paragraph(item)}`); lines.push(''); break;
      case 'table':
        lines.push(`| ${b.headers.map(text).join(' | ')} |`, `|${b.headers.map(() => '---').join('|')}|`);
        for (const row of b.rows) lines.push(`| ${row.map(text).join(' | ')} |`);
        lines.push(''); break;
      case 'code': lines.push(fence(b.text), ''); break;
    }
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}
