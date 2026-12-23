'use strict';

const assert = require('node:assert/strict');
const { on, once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire, globalPaths } = require('node:module');
const { Worker } = require('node:worker_threads');

const name = 'blueprint-discovery-parser-proof';
const packageRoot = fs.realpathSync(path.join(__dirname, 'node_modules', name));
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const entry = path.join(packageRoot, 'scripts/blueprint-discovery-parser.mjs');
const mode = process.argv[2];
const expectedSource = process.argv[3];
assert.deepEqual(globalPaths, [], 'Global module lookup must be disabled for the package proof');
assert.match(expectedSource, /^[a-f0-9]{40}$/);
assert.equal(manifest.blueprintProofSource, expectedSource);
assert.equal(manifest.private, true);
assert.equal(manifest.bin, undefined);

async function verifyWorkerRefusal(resourceLimits, checkError) {
  const worker = new Worker(entry, { env: {}, execArgv: [], workerData: { generation: 1 }, resourceLimits });
  const errors = [];
  const messages = [];
  worker.on('error', error => errors.push(error));
  worker.on('message', message => {
    messages.push(message);
    void worker.terminate();
  });
  const exitCode = await new Promise(resolve => worker.once('exit', resolve));
  assert.equal(exitCode, 1);
  assert.deepEqual(messages, []);
  assert.equal(errors.length, 1);
  checkError(errors[0]);
}

async function verifyMissingWorker() {
  await verifyWorkerRefusal(undefined, error => assert.equal(error.code, 'ERR_MODULE_NOT_FOUND'));
  process.stdout.write('Missing compiled worker refused before readiness\n');
}

async function liveMessages(job, terminal) {
  const { DISCOVERY_LIMITS } = require(path.join(packageRoot, 'dist/blueprint/discovery/limits.js'));
  const { maxOldGenerationSizeMb, maxYoungGenerationSizeMb } = DISCOVERY_LIMITS.parser;
  const generation = 2;
  const worker = new Worker(entry, {
    env: {}, execArgv: [], workerData: { generation },
    resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb },
  });
  try {
    const [ready] = await once(worker, 'message');
    assert.deepEqual(ready, { type: 'ready', protocol: 1, generation });
    const stream = on(worker, 'message', { signal: AbortSignal.timeout(DISCOVERY_LIMITS.parser.wallTimeMs) });
    worker.postMessage({ type: 'job', protocol: 1, generation, ...job });
    const messages = [];
    for await (const [message] of stream) {
      assert.equal(message.generation, generation);
      messages.push(message);
      if (message.type === terminal || message.type === 'failure') return messages;
    }
    throw new Error('Missing terminal live worker message');
  } finally {
    await worker.terminate();
  }
}

async function verifyLiveXml() {
  const [reply] = await liveMessages({
    action: 'live_xml', bytes: Buffer.from('<fixture><![CDATA[Sample pear 🍐]]></fixture>', 'utf8'),
  }, 'result');
  assert.equal(reply.type, 'result');
  assert.equal(reply.result.kind, 'extraction');
  const [passage] = reply.result.extraction.passages;
  assert.equal(passage.text, 'Sample pear 🍐');
  assert.deepEqual(passage.anchor, { kind: 'xml', ordinal: 1, start: 0, end: 14 });
  process.stdout.write('xml: explicit live job extracted a bounded passage and worker exited\n');
}

async function verifyLiveArchive(fixtureZip, repetitiveWorkbook) {
  const workbook = repetitiveWorkbook();
  const [standalone] = await liveMessages({ action: 'live_ooxml', bytes: workbook }, 'result');
  assert.equal(standalone.type, 'result');
  assert.equal(standalone.result.kind, 'extraction');
  assert.equal(standalone.result.extraction.cells.length, 40);
  assert.deepEqual(standalone.result.extraction.gaps, []);

  const messages = await liveMessages({
    action: 'live_archive', bytes: fixtureZip({ 'book.xlsx': workbook, 'note.txt': 'Synthetic text' }),
  }, 'archive_end');
  assert.deepEqual(messages.map(message => message.type), ['member', 'member', 'archive_end']);
  assert.equal(messages[0].row.format, 'xlsx');
  assert.deepEqual(messages[0].row.extraction, standalone.result.extraction);
  assert.equal(messages[1].row.format, 'txt');
  assert.deepEqual(messages[2].outcome, { ok: true });
  process.stdout.write('zip and OOXML: installed worker streamed bounded members and a terminal outcome\n');
}

async function verifyInstalledWorker() {
  const { fixtureZip, parserFixtures, repetitiveWorkbook } = require('./generated-fixtures.cjs');
  const { ParserWorkerHost, PARSER_WORKER_SCRIPT } = require(name);
  assert.equal(fs.realpathSync(PARSER_WORKER_SCRIPT), fs.realpathSync(entry));

  const fromEntry = createRequire(entry);
  const localModules = fs.realpathSync(path.join(__dirname, 'node_modules')) + path.sep;
  const compiledWorker = fromEntry.resolve('../dist/blueprint/discovery/extraction/workerJob.js');
  const pdfEntry = fromEntry.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfWorker = createRequire(pdfEntry).resolve('./pdf.worker.mjs');
  const dependencies = Object.keys(manifest.dependencies).filter(dependency => dependency !== 'pdfjs-dist');
  for (const file of [compiledWorker, pdfEntry, pdfWorker, ...dependencies.map(dependency => fromEntry.resolve(dependency))]) {
    const resolved = fs.realpathSync(file);
    assert.ok(resolved.startsWith(localModules), 'A worker asset escaped consumer node_modules');
    process.stdout.write(`${path.relative(localModules, resolved)}\n`);
  }
  assert.throws(() => createRequire(pdfEntry).resolve('@napi-rs/canvas'), { code: 'MODULE_NOT_FOUND' });

  const host = new ParserWorkerHost();
  const fixtures = parserFixtures();
  for (const [format, bytes, expected] of fixtures) {
    const result = await host.run({ format, bytes });
    assert.equal(result.status, 'succeeded', `Cannot parse generated ${format}`);
    assert.equal(result.result.kind, 'extraction');
    const extracted = result.result.extraction;
    const text = [...extracted.passages, ...extracted.cells].map(item => item.text).join(' ');
    assert.ok(text.includes(expected), `Expected generated text is missing from ${format}`);
    assert.equal(host.diagnostics().active, 0);
    process.stdout.write(`${format}: generated text extracted and worker exited\n`);
  }

  assert.equal(host.diagnostics().spawned, fixtures.length);
  const legacy = await host.run({ format: 'xlsx', bytes: repetitiveWorkbook() });
  assert.equal(legacy.status, 'unavailable');
  assert.deepEqual(legacy.gap, { code: 'resource_limit', detail: 'zip:inflation_ratio' });
  assert.equal(host.diagnostics().spawned, fixtures.length + 1);
  assert.equal(host.diagnostics().spawned, host.diagnostics().exited);
  process.stdout.write('private parser: legacy ZIP compression refusal and worker exit verified\n');
  await verifyLiveXml();
  await verifyLiveArchive(fixtureZip, repetitiveWorkbook);
  await verifyWorkerRefusal({ maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32 }, error =>
    assert.equal(error.message, 'Worker heap budget unsupported'));
  process.stdout.write('Worker above the effective heap ceiling refused before readiness\n');
}

assert.ok(mode === 'installed' || mode === 'missing');
const verify = mode === 'installed' ? verifyInstalledWorker : verifyMissingWorker;
verify().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
