import { createHash } from 'node:crypto';
import type { Block } from './blocks';
import { escapeHtml, renderBlocks } from './htmlWriter';
import { renderMarkdown } from './markdownWriter';

const STYLESHEET = 'body{font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111;background:#fff}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:1.75rem}.notice{border:1px solid #555;padding:.5rem .75rem;font-weight:600}table{border-collapse:collapse;width:100%}th,td{border:1px solid #777;padding:.35rem .5rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}blockquote{margin:1rem 0;border-left:4px solid #777;padding:.1rem .75rem}.print-notice{display:none}@media print{body{margin:0;max-width:none}h2{break-after:avoid}tr,li{break-inside:avoid}.print-notice{display:block;position:fixed;bottom:0;left:0;right:0;font-size:.75rem;text-align:center;background:#fff}@page{margin:18mm 16mm 22mm}}';
const STYLE_HASH = `'sha256-${createHash('sha256').update(STYLESHEET, 'utf8').digest('base64')}'`;

/** One page outside the five package files: `html` without scripts or links for reading and printing, and the same content as Markdown for a preview. The banner repeats on every printed page. */
export function printablePage({ title, banner, notice, reference, blocks }: { title: string; banner: string; notice: string; reference: string; blocks: Block[] }): { html: string; text: string } {
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${STYLE_HASH}"><title>${escapeHtml(title)}</title><style>${STYLESHEET}</style></head><body><main><h1>${escapeHtml(title)}</h1><p class="notice">${escapeHtml(banner)}</p><p><strong>${escapeHtml(notice)}</strong></p><p>${escapeHtml(reference)}</p>${renderBlocks(blocks)}</main><p class="print-notice" aria-hidden="true">${escapeHtml(banner)}</p></body></html>\n`;
  const text = renderMarkdown([{ kind: 'heading', level: 1, text: title }, { kind: 'note', text: banner }, { kind: 'paragraph', text: notice }, { kind: 'paragraph', text: reference }, ...blocks.map((block): Block => block.kind === 'heading' ? { ...block, level: 2 } : block)]);
  return { html, text };
}
