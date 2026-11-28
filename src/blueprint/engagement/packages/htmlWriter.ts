import { createHash } from 'node:crypto';
import type { Block } from './blocks';

/** Fixed, content-independent stylesheet. Its hash is allowlisted by the workbench CSP (P2C) instead of unsafe-inline. */
export const PACKAGE_STYLESHEET = 'body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.45;color:#111}nav ul{display:flex;gap:1rem;list-style:none;padding:0}table{border-collapse:collapse;margin:.5rem 0 1rem}th,td{border:1px solid #999;padding:.3rem .5rem;text-align:left;vertical-align:top}blockquote{border-left:4px solid #999;margin:0;padding:.25rem .75rem;background:#f4f4f4}pre{background:#f4f4f4;padding:.75rem;overflow:auto}section{margin-bottom:3rem}';
export const PACKAGE_STYLESHEET_CSP_HASH = `'sha256-${createHash('sha256').update(PACKAGE_STYLESHEET, 'utf8').digest('base64')}'`;
const escape = (v: string): string => v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const el = (tag: string, body: string, attrs: Record<string, string> = {}): string => `<${tag}${Object.entries(attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join('')}>${body}</${tag}>`;
const cell = (tag: string) => (v: string) => el(tag, escape(v));
function block(b: Block): string {
  switch (b.kind) {
    case 'heading': return el(`h${b.level + 1}`, escape(b.text)); // document title is h1
    case 'paragraph': return el('p', escape(b.text));
    case 'note': return el('blockquote', el('p', escape(b.text)));
    case 'list': return el('ul', b.items.map(cell('li')).join(''));
    case 'table': return el('table', el('thead', el('tr', b.headers.map(cell('th')).join(''))) + el('tbody', b.rows.map(r => el('tr', r.map(cell('td')).join(''))).join('')));
    case 'code': return el('pre', el('code', escape(b.text)));
  }
}
/** Direct HTML from the block model: no scripts, anchors, images, external resources or attribute-injected values. */
export function renderHtmlDocument(title: string, sections: { id: string; heading: string; blocks: Block[] }[]): string {
  const nav = el('nav', el('ul', sections.map(s => el('li', escape(s.heading))).join('')), { 'aria-label': 'Documents' });
  const body = sections.map(s => el('section', el('h1', escape(s.heading)) + s.blocks.map(block).join(''), { id: s.id.replace(/[^a-z0-9-]/gi, '') })).join('');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${PACKAGE_STYLESHEET_CSP_HASH}"><title>${escape(title)}</title><style>${PACKAGE_STYLESHEET}</style></head><body>${nav}${body}</body></html>\n`;
}
