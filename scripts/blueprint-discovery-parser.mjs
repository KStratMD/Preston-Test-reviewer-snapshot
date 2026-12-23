/**
 * Fixed ESM entry for Blueprint discovery parser workers (specification
 * section 5). The host (src/blueprint/discovery/extraction/workerHost.ts)
 * starts only this file; a job carries a format and bytes, never a path.
 *
 * It imports the compiled CommonJS extraction modules from dist/, so run
 * `npm run build` first; a missing build fails before the ready handshake and
 * the host reports startup_failed. Native ESM imports live here, not in a
 * TypeScript dynamic import that the CommonJS build would rewrite to require.
 * The pinned PDF.js legacy build is imported natively here, only when a PDF
 * job arrives, and handed to the compiled PDF adapter, which fixes every
 * PDF.js option (bytes only, eval disabled, no URLs). The specifier is fixed
 * code; no job field can name a module.
 *
 * Protocol v1: post { type: 'ready', protocol, generation } once loaded;
 * accept exactly one { type: 'job', generation, format, bytes } whose
 * generation matches workerData; reply once with 'result' or 'failure'
 * carrying that generation. The worker does no file writes or network
 * retrieval, and never logs document content.
 */
import { parentPort, workerData } from 'node:worker_threads';
import limits from '../dist/blueprint/discovery/limits.js';
import workerJob from '../dist/blueprint/discovery/extraction/workerJob.js';
import heapPolicy from '../dist/blueprint/runtime/workerHeapPolicy.js';

heapPolicy.assertWorkerHeapBudget(limits.DISCOVERY_LIMITS.parser.maxCombinedHeapBytes);

const PROTOCOL = 1;
const loadPdfEngine = () => import('pdfjs-dist/legacy/build/pdf.mjs');
const generation = workerData?.generation;
let accepted = false;

parentPort.on('message', async message => {
  if (accepted || message?.type !== 'job' || message.protocol !== PROTOCOL || message.generation !== generation) return;
  accepted = true;
  if (message.action === 'live_archive') {
    let outcome;
    try {
      outcome = await workerJob.runLiveArchiveJob(message.bytes, row => parentPort.postMessage({ type: 'member', generation, row }));
    } catch {
      outcome = { ok: false, reason: 'corrupt' };
    }
    parentPort.postMessage({ type: 'archive_end', generation, outcome });
    return;
  }
  let reply;
  try {
    switch (message.action) {
      case undefined:
        reply = await workerJob.runParserJob(message.format, message.bytes, { loadPdfEngine });
        break;
      case 'live_xml':
        reply = await workerJob.runLiveXmlJob(message.bytes);
        break;
      case 'live_ooxml':
        reply = await workerJob.runLiveOoxmlJob(message.bytes);
        break;
      default:
        reply = { type: 'failure', gap: { code: 'unsupported_format', detail: 'parser_action_unsupported' } };
    }
  } catch {
    reply = { type: 'failure', gap: { code: 'corrupt', detail: 'parser_internal_error' } };
  }
  parentPort.postMessage({ ...reply, generation });
});

parentPort.postMessage({ type: 'ready', protocol: PROTOCOL, generation });
