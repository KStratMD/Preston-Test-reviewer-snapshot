import type { GapCode, SourceFormat } from '../contracts';
import { extractCsv } from './csv';
import { extractPdf, type PdfEngine } from './pdf';
import { extractText } from './text';
import type { WorkerResult } from './workerHost';
import { extractDocxPackage } from './docx';
import { extractXlsxPackage } from './xlsx';
import { extractXml } from './xml';
import { createArchiveBudget, readLiveArchive, readLiveOoxml, type ArchiveOutcome, type MemberOutcome } from './liveArchive';
import { LIVE_XML_LIMITS, preflightXml, XML_FAILURE_GAPS } from './xmlBounds';
import { readBoundedZip, type ZipFailureCode } from './zipBounds';

/**
 * Worker-side job, run inside the parser worker by
 * scripts/blueprint-discovery-parser.mjs from the compiled CommonJS build.
 *
 * TXT, MD and CSV originals are extracted by their adapters. A DOCX/XLSX
 * original is read through the bounded ZIP reader and every retained
 * XML/relationship part must pass the SAX preflight before anything is
 * converted; the DOCX or XLSX adapter then extracts it from those bounded
 * parts. A PDF is extracted with the PDF.js engine the
 * ESM entry loads natively and passes in; without an engine (for example in
 * process, under Jest) PDF reports an explicit unsupported_format gap rather
 * than success-shaped empty evidence.
 */
export type WorkerReply =
  | { type: 'result'; result: WorkerResult }
  | { type: 'failure'; gap: { code: GapCode; detail: string } };

const ZIP_GAPS: Readonly<Record<ZipFailureCode, GapCode>> = {
  too_many_entries: 'resource_limit',
  entry_too_large: 'resource_limit',
  archive_too_large: 'resource_limit',
  inflation_ratio: 'resource_limit',
  encrypted: 'encrypted',
  unsupported_compression: 'unsupported_content',
  invalid_size: 'corrupt',
  unsafe_name: 'corrupt',
  duplicate_name: 'corrupt',
  symlink: 'corrupt',
  corrupt: 'corrupt',
};

/** Retained and preflighted: every XML and relationship part, whatever the case of its extension (OPC names are case-insensitive). */
const isPackagePart = (name: string) => /\.(xml|rels)$/i.test(name);

/** Engines only the ESM entry can load. The loader is fixed code in that entry, never named by a job. */
export interface ParserEngines {
  loadPdfEngine?: () => Promise<PdfEngine>;
}

async function pdfJob(bytes: Uint8Array, engines: ParserEngines): Promise<WorkerReply> {
  if (!engines.loadPdfEngine) return { type: 'failure', gap: { code: 'unsupported_format', detail: 'pdf_engine_unavailable' } };
  let engine: PdfEngine;
  try {
    engine = await engines.loadPdfEngine();
  } catch {
    return { type: 'failure', gap: { code: 'unsupported_format', detail: 'pdf_engine_load_failed' } };
  }
  if (typeof engine?.getDocument !== 'function') return { type: 'failure', gap: { code: 'unsupported_format', detail: 'pdf_engine_load_failed' } };
  return { type: 'result', result: { kind: 'extraction', extraction: await extractPdf(bytes, engine) } };
}

export async function runParserJob(format: SourceFormat, bytes: Uint8Array, engines: ParserEngines = {}): Promise<WorkerReply> {
  if (format === 'txt' || format === 'md') return { type: 'result', result: { kind: 'extraction', extraction: extractText(format, bytes) } };
  if (format === 'csv') return { type: 'result', result: { kind: 'extraction', extraction: extractCsv(bytes) } };
  if (format === 'pdf') return pdfJob(bytes, engines);
  if (format !== 'docx' && format !== 'xlsx') {
    return { type: 'failure', gap: { code: 'unsupported_format', detail: `adapter_not_implemented:${format}` } };
  }
  const zip = await readBoundedZip(bytes, isPackagePart);
  if (zip.ok === false) return { type: 'failure', gap: { code: ZIP_GAPS[zip.code], detail: `zip:${zip.code}` } };
  for (const part of zip.parts.values()) {
    const preflight = preflightXml(part);
    if (preflight.ok === false) return { type: 'failure', gap: { code: XML_FAILURE_GAPS[preflight.code], detail: `xml:${preflight.code}` } };
  }
  const extract = format === 'docx' ? extractDocxPackage : extractXlsxPackage;
  return { type: 'result', result: { kind: 'extraction', extraction: await extract(zip.parts, zip.entries.map(entry => entry.name)) } };
}

export async function runLiveXmlJob(bytes: Uint8Array): Promise<WorkerReply> {
  return { type: 'result', result: { kind: 'extraction', extraction: extractXml(bytes, LIVE_XML_LIMITS) } };
}

export async function runLiveArchiveJob(bytes: Uint8Array, emit: (row: MemberOutcome) => void): Promise<ArchiveOutcome> {
  return readLiveArchive(bytes, createArchiveBudget(), emit);
}

export async function runLiveOoxmlJob(bytes: Uint8Array): Promise<WorkerReply> {
  return { type: 'result', result: { kind: 'extraction', extraction: await readLiveOoxml(bytes, createArchiveBudget()) } };
}
