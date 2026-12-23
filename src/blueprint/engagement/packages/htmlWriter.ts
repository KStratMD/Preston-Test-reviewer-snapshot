import { createHash } from 'node:crypto';
import type { Block } from './blocks';

/** Fixed, content-independent stylesheet. Its hash is allowlisted by the workbench CSP (P2C) instead of unsafe-inline. */
export const PACKAGE_STYLESHEET = [
  'body{font:1rem/1.55 system-ui,sans-serif;margin:0 auto;padding:clamp(1rem,4vw,3rem);max-width:70rem;color:#182f43;overflow-wrap:anywhere}',
  'nav ul{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;list-style:none;padding:0;color:#17615c;font-weight:600}',
  'h1{border-top:3px solid #166963;padding-top:1rem}h2,h3,h4{break-after:avoid;line-height:1.25}',
  'table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem}',
  'th,td{border:1px solid #bacbd1;padding:.5rem .65rem;text-align:left;vertical-align:top}',
  'th{background:#eef5f5}tr{break-inside:avoid}blockquote{border-left:4px solid #986316;margin:.5rem 0;padding:.5rem 1rem;background:#fff6e6}',
  'blockquote p{margin:0}pre{background:#f4f4f4;padding:.75rem;white-space:pre-wrap}section{margin-bottom:3rem}',
  '@media screen{.table-wrap{overflow-x:auto}.references :is(th,td):last-child{white-space:nowrap}}',
  '@media screen and (max-width:42rem){th,td{min-width:7rem}td:first-child{min-width:10rem}}',
  'section+section{border-top:3px solid #166963;padding-top:1rem}time,td[data-label="Decided"]{white-space:nowrap}',
  '@media screen and (max-width:540px){',
  'table:has(th:nth-child(3)){display:block}',
  'table:has(th:nth-child(3)) thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}',
  'table:has(th:nth-child(3)) :is(tbody,tr,td){display:block;min-width:0}',
  'table:has(th:nth-child(3)) tr{margin-bottom:1rem;border:1px solid #bacbd1;border-radius:.5rem;overflow:hidden}',
  'table:has(th:nth-child(3)) td{border:0}td+td{border-top:1px solid #dae5e8}',
  'td[data-label]::before{content:attr(data-label);display:block;color:#166963;font-weight:600;font-size:.85rem}',
  '}',
  '@media print{body{padding:0;font-size:10pt}section+section{break-before:page}th,td{padding:.25rem}}',
].join('');
export const PACKAGE_STYLESHEET_CSP_HASH = `'sha256-${createHash('sha256').update(PACKAGE_STYLESHEET, 'utf8').digest('base64')}'`;
export const escapeHtml = (v: string): string => v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const el = (tag: string, body: string, attrs: Record<string, string> = {}): string => `<${tag}${Object.entries(attrs).map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('')}>${body}</${tag}>`;
const cell = (tag: string) => (v: string) => el(tag, escapeHtml(v));
function block(b: Block): string {
  switch (b.kind) {
    case 'heading': return el(`h${b.level + 1}`, escapeHtml(b.text)); // document title is h1
    case 'paragraph': return el('p', escapeHtml(b.text));
    case 'note': return el('blockquote', el('p', escapeHtml(b.text).replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\b/g, stamp => el('time', stamp))));
    case 'list': return el('ul', b.items.map(cell('li')).join(''));
    case 'table': return el('div', el('table', el('thead', el('tr', b.headers.map(cell('th')).join(''))) + el('tbody', b.rows.map(r => el('tr', r.map((value, i) => el('td', escapeHtml(value), b.headers.length >= 3 ? { 'data-label': b.headers[i] } : {})).join(''))).join(''))), {
      class: b.headers.at(-1) === 'Reference' ? 'table-wrap references' : 'table-wrap',
      tabindex: '0',
    });
    case 'code': return el('pre', el('code', escapeHtml(b.text)));
  }
}
export const renderBlocks = (blocks: Block[]): string => blocks.map(block).join('');
/** Direct HTML from the block model: no scripts, anchors, images, external resources or attribute-injected values. */
export function renderHtmlDocument(title: string, sections: { id: string; heading: string; blocks: Block[] }[]): string {
  const nav = el('nav', el('ul', sections.map(s => el('li', escapeHtml(s.heading))).join('')), { 'aria-label': 'Documents' });
  const body = sections.map(s => el('section', renderBlocks(s.blocks), { id: s.id.replace(/[^a-z0-9-]/gi, '') })).join('');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${PACKAGE_STYLESHEET_CSP_HASH}"><title>${escapeHtml(title)}</title><style>${PACKAGE_STYLESHEET}</style></head><body><h1>Engagement package</h1>${nav}${body}</body></html>\n`;
}
