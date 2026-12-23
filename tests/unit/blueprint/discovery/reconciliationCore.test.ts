import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { formatA1, parseA1, resolveAnchor } from '../../../../src/blueprint/discovery/anchors';
import * as canonical from '../../../../src/blueprint/discovery/canonical';
import { REPLAY_BILLING, RunBudget, UsageLedger } from '../../../../src/blueprint/discovery/budget';
import {
  AdmissionReportSchema, AnchorSchema, ExtractionSchema, checkDeclaredFormat,
  isValidatedDiscoveryPacket, parseDiscoveryPacket, resolveSourceRef,
  type Anchor, type DiscoveryPacket, type ExtractedCell, type Extraction, type PacketSource, type Passage,
  type SourceFormat, type ValidatedDiscoveryPacket,
} from '../../../../src/blueprint/discovery/contracts';
import { DISCOVERY_LIMITS, deepFreeze } from '../../../../src/blueprint/discovery/limits';
import { validateProposalBatch, type Proposal } from '../../../../src/blueprint/discovery/proposals';
import { enumeratePairs, lexicalTopicCoverage, overflowPassages, validateCandidates } from '../../../../src/blueprint/discovery/retrieval';
import { parseReplayScript, ReplayAdapter } from '../../../../src/blueprint/discovery/replay';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { validateScreenResponse } from '../../../../src/blueprint/discovery/screening';
import { createToolCapability, DiscoveryToolHost, type ToolCapability } from '../../../../src/blueprint/discovery/tools';

// Target-owned generated data only. No historical fixture/helper, parser, runner,
// provider, evaluator import, corpus, key file or operational entry is loaded.
const CORE = [
  'anchors', 'canonical', 'contracts', 'limits', 'budget', 'trace', 'runState',
  'proposals', 'retrieval', 'screening', 'tools', 'replay', 'evaluate',
] as const;
const ROOT = path.resolve(__dirname, '../../../../src/blueprint/discovery');
const { canonicalJson, canonicalJsonByteLength, contentDigest, sha256Hex } = canonical;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const blankExtraction = (): Extraction => ({
  schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
  passages: [], cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
});
function generatedCell(row: number, column: number, text: string | null, edits: Partial<ExtractedCell> = {}): ExtractedCell {
  return {
    sheet: 1, row, column, address: formatA1(row, column), rawType: 'string',
    rawValue: text, text, displayText: text, styleIndex: null, numberFormat: null,
    formula: null, formulaKind: 'none', formulaMaster: null, cachedValue: null,
    dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: text !== null, ...edits,
  };
}
function generatedSource(sourceId: string, format: SourceFormat, extraction: Extraction): PacketSource {
  const original = Buffer.from(`generated-original:${sourceId}:${format}`, 'utf8');
  return {
    sourceId, displayName: `generated-${sourceId}.${format}`, format,
    originalSha256: sha256Hex(original), originalBytes: original.length,
    declared: { origin: 'synthetic target test', version: '1', date: null, environment: 'test' },
    extractionSha256: contentDigest(extraction), extraction,
  };
}
function textSource(sourceId: string, text: string, ranges: [number, number][] = [[0, text.length]]): PacketSource {
  const extraction = blankExtraction();
  extraction.passages = ranges.map(([start, end], index): Passage => ({
    passageId: `fragment-${index + 1}`, anchor: { kind: 'text', start, end }, text: text.slice(start, end),
    contextPassageIds: [], eligibleForScreening: true,
  }));
  return generatedSource(sourceId, 'txt', extraction);
}
const packetInput = (sources: PacketSource[] = [textSource('s01', 'Inventory is reviewed weekly.')]): DiscoveryPacket => ({
  format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-generated', sources,
  requiredTopics: ['Inventory', 'absent topic'],
});
function accepted(input: unknown = packetInput()) {
  const result = parseDiscoveryPacket(input);
  if (result.ok === false) throw new Error(JSON.stringify(result.issues));
  return result;
}
function issues(input: unknown) {
  const result = parseDiscoveryPacket(input);
  if (result.ok === true) throw new Error('expected packet refusal');
  return result.issues;
}
function ref(packet: ValidatedDiscoveryPacket, anchor: Anchor = packet.sources[0].extraction.passages[0].anchor) {
  const source = packet.sources[0];
  return { sourceId: source.sourceId, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256, anchor };
}
function inertClock() {
  let now = 0;
  const pending = new Set<{ at: number; callback: () => void }>();
  const clock: DiscoveryClock = {
    now: () => now,
    schedule: (delay, callback) => {
      const entry = { at: now + delay, callback };
      pending.add(entry);
      return () => { pending.delete(entry); };
    },
  };
  return {
    clock, pending,
    advance: (ms: number) => {
      now += ms;
      for (const entry of [...pending]) if (entry.at <= now) { pending.delete(entry); entry.callback(); }
    },
  };
}
function newOwner(packetSha256: string, time = inertClock()) {
  const owner = DiscoveryRunOwner.create({ clock: time.clock, ids: { nextRun: () => ({ runId: 'd5-synthetic', generation: 1 }) }, packetSha256 });
  owner.begin();
  return { owner, time };
}
const sourceTexts = () => Object.fromEntries(CORE.map(name => [name, readFileSync(path.join(ROOT, `${name}.ts`), 'utf8')]));

/** Fail closed on static, re-export, import-type and dynamic edges, including
 * computed loaders. Only the exact selected source texts are ever read. */
function assertImportClosure(sources: Record<string, string>): void {
  const external = new Set(['zod', 'node:crypto', 'node:util/types', 'node:perf_hooks']);
  const edge = (owner: string, node: ts.Node) => {
    if (!ts.isStringLiteral(node)) throw new Error(`computed import in ${owner}`);
    const id = node.text;
    if (external.has(id)) return;
    if (!/^\.\/[A-Za-z]+$/.test(id) || !Object.hasOwn(sources, id.slice(2))) throw new Error(`forbidden edge: ${owner} -> ${id}`);
  };
  for (const [name, text] of Object.entries(sources)) {
    if (!(CORE as readonly string[]).includes(name)) throw new Error(`unselected module: ${name}`);
    const ast = ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) edge(name, node.moduleSpecifier);
      }
      if (ts.isImportEqualsDeclaration(node)) {
        if (!ts.isExternalModuleReference(node.moduleReference) || !node.moduleReference.expression) throw new Error('unsupported import alias');
        edge(name, node.moduleReference.expression);
      }
      if (ts.isImportTypeNode(node)) {
        if (!ts.isLiteralTypeNode(node.argument)) throw new Error('computed import type');
        edge(name, node.argument.literal);
      }
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        if (node.arguments.length !== 1) throw new Error('unsupported loader');
        edge(name, node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
}

// The child preloads its tooling/dependencies, then imports transpiled selected
// source from memory under a closed require function. No evaluator is loaded.
// This is an import-side-effect regression guard, not an OS security sandbox.
const IMPORT_CHILD = String.raw`
  const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const vm = require('node:vm');
  const nativeProcess = process;
  const write = nativeProcess.stdout.write.bind(nativeProcess.stdout);
  const externals = new Map(['zod', 'node:crypto', 'node:util/types', 'node:perf_hooks'].map(id => [id, require(id)]));
  const attempts = [];
  const deny = name => { attempts.push(name); throw new Error('D5 denied: ' + name); };
  const cache = new Map();
  const load = name => {
    if (name === 'evaluate') return deny('evaluator runtime import');
    if (!Object.hasOwn(input.sources, name)) return deny('module:' + name);
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} };
    cache.set(name, module);
    const wrapper = vm.runInThisContext('(function(require,module,exports){' + input.sources[name] + '\n})', { filename: 'd5-' + name + '.cjs' });
    wrapper(guardedRequire, module, module.exports);
    return module.exports;
  };
  const guardedRequire = id => {
    if (externals.has(id)) return externals.get(id);
    if (/^\.\/[A-Za-z]+$/.test(id)) return load(id.slice(2));
    return deny('module:' + id);
  };
  globalThis.require = guardedRequire;
  globalThis.process = new Proxy({}, { get: (_target, key) => deny('process.' + String(key)) });
  for (const name of ['fetch', 'WebSocket', 'XMLHttpRequest', 'setTimeout', 'setInterval', 'setImmediate']) {
    globalThis[name] = () => deny(name);
  }
  let error = null;
  try {
    for (const name of Object.keys(input.sources)) load(name);
  } catch (caught) { error = caught.message; }
  globalThis.process = nativeProcess;
  write(JSON.stringify({ error, attempts, loaded: [...cache.keys()] }));
`;
function guardedFreshImport(injection = ''): { error: string | null; attempts: string[]; loaded: string[] } {
  const sources = Object.fromEntries(Object.entries(sourceTexts()).filter(([name]) => name !== 'evaluate').map(([name, text]) => [name,
    ts.transpileModule(text + (name === 'limits' ? injection : ''), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText,
  ]));
  const child = spawnSync(process.execPath, ['-e', IMPORT_CHILD], {
    cwd: path.resolve(ROOT, '../../..'), env: {}, input: JSON.stringify({ sources }), encoding: 'utf8',
    timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
  });
  if (child.error) throw child.error;
  expect(child.status).toBe(0);
  expect(child.stderr).toBe('');
  return JSON.parse(child.stdout);
}

describe('D5 reconciled synthetic core', () => {
  it('B1370-Core: pure core import and synthetic contract boundary', async () => {
    const input = packetInput([textSource('s02', 'Inventory has a monthly review.'), textSource('s01', 'Inventory has a weekly review.')]);
    const before = canonicalJson(input);
    const { packet, packetSha256 } = accepted(input);
    expect(packetSha256).toBe(contentDigest(input));
    expect(isValidatedDiscoveryPacket(input)).toBe(false);
    expect(Object.isFrozen(packet.sources[0].extraction.passages[0].anchor)).toBe(true);
    expect(packet.sources[0].declared).toEqual(input.sources[0].declared);
    expect(AnchorSchema.safeParse({ kind: 'text', start: 4, end: 3 }).success).toBe(false);
    expect(resolveSourceRef(packet, { ...ref(packet), quote: 'invented' })).toEqual({ status: 'quote_not_located', reason: 'invalid_source_ref' });
    expect(resolveSourceRef(packet, { ...ref(packet), originalSha256: '0'.repeat(64) })).toEqual({ status: 'quote_not_located', reason: 'original_digest_mismatch' });
    const candidatesInput = [{ candidateId: 'c01', text: 'Inventory review cadence', sourceRefs: [ref(packet)] }];
    const candidates = validateCandidates(packet, candidatesInput);
    if (candidates.ok === false) throw new Error(JSON.stringify(candidates.issues));
    const pairs = enumeratePairs(packet, candidates.candidates);
    expect(pairs.screenable.map(item => [item.sourceId, item.cited])).toEqual([['s01', false], ['s02', true]]);
    expect(enumeratePairs(packet, candidates.candidates)).toEqual(pairs);
    const draft: Proposal[] = [{ proposalId: 'p01', kind: 'response', text: 'Ask about cadence.', questionProposalId: null, sourceRefs: [ref(packet)] }];
    const valid = validateProposalBatch(packet, draft);
    if (valid.ok === false) throw new Error(JSON.stringify(valid.issues));
    expect(valid.evidence.get('p01')?.[0]).toMatchObject({ status: 'located', quote: input.sources[0].extraction.passages[0].text });
    expect(Object.isFrozen(valid.proposals[0].sourceRefs)).toBe(true);
    expect(validateProposalBatch(packet, [{ ...draft[0], approved: true }]).ok).toBe(false);
    expect(validateProposalBatch(packet, [{ ...draft[0], questionProposalId: 'p24' }]).ok).toBe(false);
    expect(canonicalJson(input)).toBe(before);
    await replayTwice();
  });

  it('B1370-Transport: no operational transport selected', () => {
    const sources = sourceTexts();
    expect(() => assertImportClosure(sources)).not.toThrow();
    for (const edge of ['./providers/fake', './session', './spendLedger', './campaign', './runner', 'node:fs', 'node:https']) {
      expect(() => assertImportClosure({ ...sources, limits: sources.limits + `\nimport '${edge}';` })).toThrow('forbidden edge');
    }
    expect(() => assertImportClosure({ ...sources, limits: sources.limits + '\nimport(variableName);' })).toThrow('computed import');
    const missing = { ...sources };
    delete missing.canonical;
    expect(() => assertImportClosure(missing)).toThrow('forbidden edge');
  });

  it('core_import_denies_network_and_ambient_capabilities', () => {
    const result = guardedFreshImport();
    expect(result.error).toBeNull();
    expect(result.attempts).toEqual([]);
    expect(result.loaded.sort()).toEqual(CORE.filter(name => name !== 'evaluate').sort());
  });

  it('network_guard_rejects_injected_attempt', () => {
    const result = guardedFreshImport('\nglobalThis.fetch("https://d5.invalid/synthetic");');
    expect(result.error).toBe('D5 denied: fetch');
    expect(result.attempts).toEqual(['fetch']);
  });

  it.each([
    ['filesystem', '\nrequire("node:fs");', 'module:node:fs'],
    ['ambient credentials', '\nprocess.env;', 'process.env'],
    ['process launch', '\nrequire("node:child_process");', 'module:node:child_process'],
    ['background work', '\nsetTimeout(() => {}, 1);', 'setTimeout'],
  ])('import guard rejects injected %s access', (_label, injection, denied) => {
    const result = guardedFreshImport(injection);
    expect(result.error).toBe(`D5 denied: ${denied}`);
    expect(result.attempts).toEqual([denied]);
  });

  it('missing_injected_capability_refuses_before_io', () => {
    const { packet, packetSha256 } = accepted();
    const { owner, time } = newOwner(packetSha256);
    const screen = jest.fn().mockRejectedValue(new Error('injected transport must stay unused'));
    try {
      const before = owner.snapshot();
      for (const forged of [undefined, null, {}, { runId: owner.runId }]) {
        expect(() => new DiscoveryToolHost(forged as ToolCapability, { modelId: 'synthetic', screen })).toThrow('invalid tool capability');
      }
      expect(() => createToolCapability({ owner, packet: copy(packet) as ValidatedDiscoveryPacket })).toThrow('requires a packet');
      expect(owner.snapshot()).toEqual(before);
      expect(screen).not.toHaveBeenCalled();
    } finally { owner.cancel(); }
    expect(time.pending.size).toBe(0);
  });

  it('unsupported_tool_operation_refuses_before_io', async () => {
    const { packet, packetSha256 } = accepted();
    const { owner, time } = newOwner(packetSha256);
    const screen = jest.fn().mockRejectedValue(new Error('injected transport must stay unused'));
    const host = new DiscoveryToolHost(createToolCapability({ owner, packet }), { modelId: 'synthetic', screen });
    const bundleBefore = host.assembleBundle('tool_loop');
    const rejectionResponses = [
      { status: 'rejected', tool: null, error: 'unknown_tool', issues: [] },
      { status: 'rejected', tool: 'inventory', error: 'invalid_arguments', issues: [{ path: '', code: 'unrecognized_keys' }] },
    ];
    const expectedObservations = [
      { observationId: 'o01', kind: 'packet', sha256: packetSha256 },
      ...rejectionResponses.map((response, index) => ({
        observationId: `o0${index + 2}`, kind: 'tool_result', sha256: contentDigest(response),
      })),
    ];
    const before = owner.snapshot();
    try {
      for (const tool of ['fetch', 'read_file', 'exec', 'approve', 'launch_campaign']) {
        expect(await host.dispatch({ tool, arguments: {} })).toEqual({ status: 'rejected', tool: null, code: 'unknown_tool', issues: [] });
      }
      for (const extra of [{ url: 'https://d5.invalid' }, { path: 'synthetic-path' }, { command: 'synthetic-command' }]) {
        expect(await host.dispatch({ tool: 'inventory', arguments: extra })).toEqual({
          status: 'rejected', tool: 'inventory', code: 'invalid_arguments', issues: [{ path: '', code: 'unrecognized_keys' }],
        });
      }
      // Rejections are observed, with identical responses deduplicated; they
      // neither change discovery data nor reserve a tool call.
      expect(host.observations()).toEqual(expectedObservations);
      rejectionResponses.forEach(response => {
        expect(host.observedValue(contentDigest(response))).toEqual(response);
      });
      expect(host.assembleBundle('tool_loop')).toEqual({ ...bundleBefore, observedInputs: expectedObservations });
      expect(host.stateDigest()).toBe(contentDigest({
        observations: expectedObservations.map(observation => observation.sha256),
        proposals: null, screens: 0, retrieved: false,
      }));
      expect(owner.snapshot()).toEqual(before);
      expect(screen).not.toHaveBeenCalled();
      // Positive control: the same capability admits a read of generated evidence.
      expect(await host.dispatch({ tool: 'inventory', arguments: {} })).toMatchObject({ status: 'ok' });
      expect(owner.snapshot().budget.used.toolCalls).toBe(1);
      expect(screen).not.toHaveBeenCalled();
    } finally { owner.cancel(); }
    expect(time.pending.size).toBe(0);
  });

  it('synthetic_replay_is_deterministic_and_preserves_inputs', replayTwice);

  it('retrieval includes uncited evidence and accounts for every overflow pair', () => {
    const { packet } = accepted(packetInput([textSource('s02', 'Second'), textSource('s01', 'First')]));
    const candidates = validateCandidates(packet, [
      { candidateId: 'c02', text: 'Two', sourceRefs: [] }, { candidateId: 'c01', text: 'One', sourceRefs: [] },
    ]);
    if (candidates.ok === false) throw new Error('candidate rejected');
    const inventory = enumeratePairs(packet, candidates.candidates, 1);
    expect(inventory).toMatchObject({ eligiblePairs: 4, screenable: [{ pairId: 'pair-001', candidateId: 'c01', sourceId: 's01', cited: false }] });
    expect(inventory.overflow.map(item => overflowPassages(packet, item).length)).toEqual([1, 2]);
    expect(() => overflowPassages(packet, { ...inventory.overflow[0], pairs: 99 })).toThrow('does not reconcile');
    expect(validateCandidates(packet, [{ candidateId: 'c01', text: 'One', sourceRefs: [{ ...ref(packet), extractionSha256: '0'.repeat(64) }] }]).ok).toBe(false);
    expect(lexicalTopicCoverage(packet, new Set())).toEqual({ lexicallyLocatedTopics: [], unlocatedTopics: packet.requiredTopics });
  });

  it('proposal relationships and strict advisory fields cannot grant authority', () => {
    const { packet } = accepted();
    const question: Proposal = { proposalId: 'p01', kind: 'question', text: 'Which cadence?', sourceRefs: [] };
    const response = { proposalId: 'p02', kind: 'response', text: 'Weekly', sourceRefs: [ref(packet)], questionProposalId: 'p01' };
    expect(validateProposalBatch(packet, [question, response]).ok).toBe(true);
    for (const batch of [
      [question, question], [question, { ...response, questionProposalId: 'p02' }],
      [question, { ...response, sourceRefs: [] }], [question, { ...response, sourceRefs: [ref(packet), ref(packet)] }],
      [{ ...question, owner: 'synthetic' }], [{ ...question, command: 'synthetic' }],
    ]) expect(validateProposalBatch(packet, batch).ok).toBe(false);
  });

  it('screen validation refuses incomplete or mislabeled synthetic results as a whole', () => {
    const request = { pairIds: ['pair-001', 'pair-002'], modelId: 'synthetic-screen' };
    const response = request.pairIds.map(pairId => ({ pairId, availability: 'available', label: 'supports_text', modelId: request.modelId }));
    expect(validateScreenResponse(request, response).every(item => item.reason === null)).toBe(true);
    for (const bad of [response.slice(0, 1), [response[0], response[0]], response.map(item => ({ ...item, modelId: 'other' })), response.map(item => ({ ...item, label: 'approved' }))]) {
      const result = validateScreenResponse(request, bad);
      expect(result).toHaveLength(2);
      expect(result.every(item => item.availability === 'invalid' && item.label === null)).toBe(true);
    }
  });

  it('generated column profiles retain lexical ambiguity and withhold hidden values', async () => {
    const extraction = blankExtraction(); extraction.inventory.sheets = ['Generated'];
    extraction.cells = [
      generatedCell(1, 1, 'Code'), generatedCell(1, 2, 'Code'),
      generatedCell(2, 1, '0008'), generatedCell(2, 2, '01/02/2026'),
      generatedCell(3, 1, ''), generatedCell(3, 2, '2', { formula: '1+1', formulaKind: 'plain', cachedValue: '2' }),
      generatedCell(4, 2, 'withheld-generated', { hidden: true, eligibleForScreening: false }), generatedCell(4, 3, 'visible row'),
    ];
    const { packet, packetSha256 } = accepted(packetInput([generatedSource('s01', 'xlsx', extraction)]));
    const { owner } = newOwner(packetSha256);
    const screen = jest.fn().mockRejectedValue(new Error('screen must remain unused'));
    const host = new DiscoveryToolHost(createToolCapability({ owner, packet }), { modelId: 'synthetic', screen });
    try {
      const result = await host.dispatch({ tool: 'profile_columns', arguments: { sourceId: 's01', sheet: 1, columns: [1, 2] } });
      if (result.status !== 'ok') throw new Error(JSON.stringify(result));
      expect(result.page.header).toMatchObject({ dataRows: 3 });
      expect(result.page.items[0]).toMatchObject({ column: 1, nonempty: 1, empty: 1, missing: 1, withheld: 0, distinct: 1,
        ambiguity: ['leading_zero_identifiers', 'duplicate_header'] });
      expect(result.page.items[1]).toMatchObject({ column: 2, nonempty: 2, withheld: 1, formulaCells: 1,
        ambiguity: ['day_month_order_unknown', 'mixed_lexical_types', 'formula_cache_unverified', 'duplicate_header'] });
      expect(JSON.stringify(result.page)).not.toContain('withheld-generated');
      expect(screen).not.toHaveBeenCalled();
    } finally { owner.cancel(); }
  });
});

async function replayTwice(): Promise<void> {
  const script = {
    format: 'blueprint-discovery-replay', schemaVersion: 1, scriptId: 'd5-generated', provenance: 'scripted_mock',
    entries: [{ channel: 'model', requestKey: 'generated-turn', attempt: 1, delayMs: 0, ignoreAbort: false,
      outcome: { kind: 'response', body: { items: ['synthetic'], authority: 'none' } } }],
  };
  const before = canonicalJson(script);
  const parsed = parseReplayScript(script);
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const time = inertClock();
  const left = new ReplayAdapter(parsed, time.clock);
  const right = new ReplayAdapter(parsed, time.clock);
  const context = { attempt: 1, signal: new AbortController().signal };
  const a = await left.respond('model', 'generated-turn', context);
  expect(await right.respond('model', 'generated-turn', context)).toEqual(a);
  expect(a).toEqual({ kind: 'ok', value: { items: ['synthetic'], authority: 'none' } });
  if (a.kind === 'ok') expect(Object.isFrozen(a.value)).toBe(true);
  expect(await left.respond('model', 'generated-turn', context)).toEqual({ kind: 'failure', code: 'replay_entry_reused' });
  expect(await right.respond('model', 'not-scripted', context)).toEqual({ kind: 'failure', code: 'replay_entry_missing' });
  expect(left.provenance).toEqual({ mode: 'replay', provenance: 'scripted_mock', scriptId: script.scriptId, scriptSha256: contentDigest(script) });
  expect(left.billing).toEqual({ billingMode: 'replay', actualCost: null });
  expect(parseReplayScript({ ...script, entries: [script.entries[0], script.entries[0]] }).ok).toBe(false);
  expect(canonicalJson(script)).toBe(before);
  expect(time.pending.size).toBe(0);
}

describe('historical pure assertions reconstructed from generated inputs', () => {
  it('canonical identities preserve exact strings, array order and byte limits', () => {
    expect(contentDigest({ z: 3, a: { y: 2, b: 1 } })).toBe(contentDigest({ a: { b: 1, y: 2 }, z: 3 }));
    expect(contentDigest([1, 2])).not.toBe(contentDigest([2, 1]));
    expect(contentDigest('a\r\nb')).not.toBe(contentDigest('a\nb'));
    expect(contentDigest('e\u0301')).not.toBe(contentDigest('\u00e9'));
    expect(canonicalJson(-0)).toBe('0');
    const value = { '\uffff': 1, '\ud83d\ude00': 2, Z: '\u0001\ud800' };
    expect(Object.keys(JSON.parse(canonicalJson(value)))).toEqual(['Z', '\ud83d\ude00', '\uffff']);
    const bytes = Buffer.byteLength(canonicalJson(value));
    expect(canonicalJsonByteLength(value, bytes)).toBe(bytes);
    expect(() => canonicalJsonByteLength(value, bytes - 1)).toThrow('too_large');
    expect(sha256Hex(Buffer.from('\ufeffgenerated\r\n'))).not.toBe(sha256Hex(Buffer.from('generated\n')));
  });

  it('canonical validation rejects non-data without invoking accessors or proxies', () => {
    const getter = jest.fn(() => 'must not execute');
    const accessor = Object.defineProperty({}, 'value', { enumerable: true, get: getter });
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const proxyGet = jest.fn();
    for (const value of [undefined, { value: undefined }, () => 1, Symbol('generated'), BigInt(3), NaN, Infinity,
      new Array(2), cycle, new Date(0), Object.create(null), accessor, new Proxy({}, { get: proxyGet }),
      Object.defineProperty({}, 'hidden', { value: 1 }), { [Symbol('key')]: 1 }, runInNewContext('({ synthetic: 1 })')]) {
      expect(() => canonicalJson(value)).toThrow(canonical.CanonicalJsonError);
      expect(() => canonicalJsonByteLength(value)).toThrow(canonical.CanonicalJsonError);
    }
    expect(getter).not.toHaveBeenCalled();
    expect(proxyGet).not.toHaveBeenCalled();
    const shared = { n: 1 };
    expect(canonicalJson([shared, shared])).toBe('[{"n":1},{"n":1}]');
    let deep: unknown = 1;
    for (let index = 0; index < 32; index++) deep = { deep };
    expect(() => canonicalJson(deep)).not.toThrow();
    expect(() => canonicalJson({ deep })).toThrow('too_deep');
    const chunk = 'x'.repeat(4 * 1024 * 1024);
    expect(() => canonicalJson(Array(9).fill(chunk))).toThrow('too_large');
  });

  it('text anchors retain UTF-16 boundaries, gaps and digest provenance', () => {
    const { packet } = accepted(packetInput([textSource('s01', 'x\ud83d\ude00\r\ne\u0301z', [[0, 5], [5, 8]])]));
    expect(resolveSourceRef(packet, ref(packet, { kind: 'text', start: 1, end: 3 }))).toMatchObject({ status: 'located', quote: '\ud83d\ude00' });
    expect(resolveSourceRef(packet, ref(packet, { kind: 'text', start: 3, end: 7 }))).toMatchObject({ status: 'located', quote: '\r\ne\u0301' });
    expect(resolveSourceRef(packet, ref(packet, { kind: 'text', start: 2, end: 3 }))).toMatchObject({ reason: 'surrogate_boundary' });
    expect(resolveSourceRef(packet, ref(packet, { kind: 'text', start: 7, end: 9 }))).toMatchObject({ reason: 'anchor_out_of_bounds' });
    const gapped = accepted(packetInput([textSource('s01', 'ab--cd', [[0, 2], [4, 6]])])).packet;
    expect(resolveSourceRef(gapped, ref(gapped, { kind: 'text', start: 1, end: 5 }))).toMatchObject({ reason: 'anchor_out_of_bounds' });
    expect(resolveSourceRef(packet, { ...ref(packet), extractionSha256: 'f'.repeat(64) })).toMatchObject({ reason: 'extraction_digest_mismatch' });
    expect(resolveSourceRef(packet, { ...ref(packet), sourceId: 's12' })).toMatchObject({ reason: 'unknown_source' });
    expect(resolveSourceRef(packet, ref(packet, { kind: 'pdf', page: 1, firstRun: 1, lastRun: 1 }))).toMatchObject({ reason: 'anchor_kind_mismatch' });
    expect(() => resolveSourceRef(copy(packet) as ValidatedDiscoveryPacket, ref(packet))).toThrow(TypeError);
  });

  it('A1 and anchor schemas reject malformed coordinates without relocation', () => {
    for (let column = 1; column <= 128; column++) expect(parseA1(formatA1(5000, column))).toEqual({ row: 5000, column });
    for (const address of ['a1', 'A0', 'A01', 'A5001', 'DY1', '$A$1']) expect(parseA1(address)).toBeNull();
    const malformed: unknown[] = [
      { kind: 'text', start: 1, end: 1 }, { kind: 'text', start: -1, end: 2 },
      { kind: 'pdf', page: 0, firstRun: 1, lastRun: 1 },
      { kind: 'docx', block: 1, row: 1, cell: null },
      { kind: 'csv', row: 1, firstColumn: 2, lastColumn: 1 },
      { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'A1' },
    ];
    for (const anchor of malformed) expect(AnchorSchema.safeParse(anchor).success).toBe(false);
  });

  it('PDF and DOCX anchors use exact runs and block coordinates', () => {
    const pdf = blankExtraction();
    pdf.inventory.pages = 2;
    pdf.pdfRuns = ['Alpha', 'Beta', 'Gamma'].map((text, index) => ({ page: 1, run: index + 1, text, transform: [1, 0, 0, 1, 0, 0], hasEOL: index === 0 }));
    expect(resolveAnchor('pdf', pdf, { kind: 'pdf', page: 1, firstRun: 1, lastRun: 3 })).toMatchObject({ quote: 'Alpha\nBetaGamma' });
    expect(resolveAnchor('pdf', pdf, { kind: 'pdf', page: 2, firstRun: 1, lastRun: 1 })).toMatchObject({ reason: 'anchor_out_of_bounds' });
    const docx = blankExtraction();
    docx.passages = [{ passageId: 'block', text: 'Generated paragraph', anchor: { kind: 'docx', block: 1, row: null, cell: null }, contextPassageIds: [], eligibleForScreening: true }];
    expect(resolveAnchor('docx', docx, { kind: 'docx', block: 1, row: null, cell: null })).toMatchObject({ quote: 'Generated paragraph' });
    expect(resolveAnchor('docx', docx, { kind: 'docx', block: 1, row: 1, cell: 1 })).toMatchObject({ reason: 'anchor_out_of_bounds' });
  });

  it('spreadsheet anchors preserve positional headers, zeros, hidden and merged content policy', () => {
    const csv = blankExtraction();
    csv.cells = [[1, 1, 'dup'], [1, 2, 'dup'], [2, 1, '0009'], [2, 2, '']].map(([row, column, text]) =>
      generatedCell(Number(row), Number(column), String(text), { address: `R${row}C${column}` }));
    const anchor: Anchor = { kind: 'csv', row: 2, firstColumn: 1, lastColumn: 2 };
    expect(resolveAnchor('csv', csv, anchor)).toEqual({ ok: true, quote: '0009\t', headerContext: [{ column: 1, text: 'dup' }, { column: 2, text: 'dup' }] });
    csv.cells[0].hidden = true;
    expect(resolveAnchor('csv', csv, anchor)).toMatchObject({ headerContext: [{ column: 1, text: null }, { column: 2, text: 'dup' }] });
    const book = blankExtraction();
    book.inventory.sheets = ['Generated', 'Hidden']; book.inventory.hiddenSheets = [2];
    book.cells = [generatedCell(1, 1, 'title'), generatedCell(1, 2, null, { mergedMaster: 'A1' }), generatedCell(2, 1, null), generatedCell(2, 2, 'hidden', { hidden: true, eligibleForScreening: false })];
    const at = (firstCell: string, lastCell = firstCell, sheet = 1) => resolveAnchor('xlsx', book, { kind: 'xlsx', sheet, firstCell, lastCell });
    expect(at('A1', 'B1')).toMatchObject({ quote: 'title\t' });
    expect(at('B1')).toMatchObject({ reason: 'merged_master_outside_range' });
    expect(at('A2')).toMatchObject({ reason: 'cell_unavailable' });
    expect(at('B2')).toMatchObject({ reason: 'hidden_content_excluded' });
    expect(at('A1', 'A1', 2)).toMatchObject({ reason: 'hidden_content_excluded' });
    expect(at('C1')).toMatchObject({ reason: 'anchor_out_of_bounds' });
  });

  it('packet schemas reject unknown fields, versions, IDs, stale digests and oversized arrays before element work', () => {
    const input = packetInput();
    expect(issues({ ...input, schemaVersion: 2 }).length).toBeGreaterThan(0);
    expect(issues({ ...input, executable: true }).map(item => item.code)).toContain('unrecognized_keys');
    expect(issues({ ...input, sources: Array(13).fill({ invalid: true }) })).toEqual([{ path: 'sources', code: 'too_big' }]);
    expect(issues({ ...input, sources: [input.sources[0], input.sources[0]] }).map(item => item.code)).toContain('duplicate_source_id');
    const stale = copy(input); stale.sources[0].extraction.parserVersion = 'changed';
    expect(issues(stale).map(item => item.code)).toContain('extraction_digest_mismatch');
    for (const value of ['s00', 's13', 'S01']) expect(parseDiscoveryPacket({ ...input, sources: [{ ...input.sources[0], sourceId: value }] }).ok).toBe(false);
    expect(parseDiscoveryPacket({ ...input, sources: [{ ...input.sources[0], originalBytes: 8 * 1024 * 1024 }] }).ok).toBe(true);
    expect(parseDiscoveryPacket({ ...input, sources: [{ ...input.sources[0], originalBytes: 8 * 1024 * 1024 + 1 }] }).ok).toBe(false);
    expect(issues({ ...input, requiredTopics: Array(65).fill('generated') }).map(item => item.code)).toContain('too_big');
    const oversized = { ...blankExtraction(), cells: Array(50_001).fill({ invalid: true }) };
    const result = ExtractionSchema.safeParse(oversized);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(1);
  });

  it('packet text and context structure reject malformed extracted evidence', () => {
    const codes = (extraction: Extraction) => issues(packetInput([generatedSource('s01', 'txt', extraction)])).map(item => item.code);
    const extraction = textSource('s01', 'abcdef', [[0, 3], [3, 6]]).extraction;
    const badLength = copy(extraction); badLength.passages[0].text = 'x';
    expect(codes(badLength)).toContain('text_anchor_length_mismatch');
    const duplicate = copy(extraction); duplicate.passages[1].passageId = duplicate.passages[0].passageId;
    expect(codes(duplicate)).toContain('duplicate_passage_id');
    for (const ids of [['missing'], [extraction.passages[0].passageId]]) {
      const badContext = copy(extraction); badContext.passages[0].contextPassageIds = ids;
      expect(codes(badContext)).toContain('invalid_context_passage');
    }
    expect(codes(textSource('s01', 'abcdef', [[0, 4], [3, 6]]).extraction)).toContain('text_passages_out_of_order');
    expect(codes(textSource('s01', 'a\ud83d\ude00b', [[0, 2], [2, 4]]).extraction)).toContain('surrogate_boundary');
    expect(parseDiscoveryPacket(packetInput([textSource('s01', 'x'.repeat(8000))])).ok).toBe(true);
    expect(parseDiscoveryPacket(packetInput([textSource('s01', 'x'.repeat(8001))])).ok).toBe(false);
    const many = copy(extraction); many.passages = Array.from({ length: 100 }, () => ({ ...extraction.passages[0], passageId: 'invalid id' }));
    expect(codes(many).length).toBeLessThanOrEqual(DISCOVERY_LIMITS.structural.maxReportedIssues);
  });

  it('budgets reserve atomically, do not refund attempts and keep unknown usage and cost null', () => {
    const budget = new RunBudget();
    expect(budget.remaining()).toEqual({ modelTurns: 12, toolCalls: 40, screens: 120 });
    expect(budget.reserve('model_turn', 11)).toBe(true);
    expect(budget.reserve('model_turn', 2)).toBe(false);
    expect(budget.reserve('model_turn')).toBe(true);
    expect(budget.reserve('model_turn')).toBe(false);
    expect(budget.reserveUpTo('screen', 119)).toBe(119);
    expect(budget.reserveUpTo('screen', 4)).toBe(1);
    expect(budget.reserveUpTo('screen', 1)).toBe(0);
    expect(budget.reserveReplacement()).toBe(true); expect(budget.reserveReplacement()).toBe(false);
    for (const count of [0, -1, 0.5, NaN, Infinity]) expect(() => budget.reserve('tool_call', count)).toThrow(RangeError);
    const usage = new UsageLedger();
    expect(usage.summary()).toMatchObject({ attempts: 0, inputTokens: null, outputTokens: null });
    usage.record({ inputTokens: 8, outputTokens: 2 }); usage.record({ inputTokens: 3, outputTokens: 1 });
    expect(usage.summary()).toMatchObject({ reportedAttempts: 2, inputTokens: 11, outputTokens: 3 });
    usage.record({ inputTokens: 1, outputTokens: 1, inventedCost: 0 });
    expect(usage.summary()).toMatchObject({ unknownAttempts: 1, inputTokens: null, outputTokens: null });
    expect(REPLAY_BILLING).toEqual({ billingMode: 'replay', actualCost: null });
    expect(Object.isFrozen(deepFreeze({ nested: { x: 1 } }).nested)).toBe(true);
    expect(Object.isFrozen(DISCOVERY_LIMITS.packet)).toBe(true);
  });

  it('six generated formats retain strict nested vocabulary and format applicability', () => {
    const make = (format: SourceFormat, id: string): PacketSource => {
      if (format === 'txt' || format === 'md') return { ...textSource(id, 'Generated'), format };
      const extraction = blankExtraction();
      if (format === 'pdf') {
        extraction.inventory.pages = 1;
        extraction.pdfRuns = [{ page: 1, run: 1, text: 'Generated', transform: [1, 0, 0, 1, 0, 0], hasEOL: false }];
      }
      if (format === 'docx') extraction.passages = [{ passageId: 'block', anchor: { kind: 'docx', block: 1, row: 1, cell: 1 }, text: 'Generated', contextPassageIds: [], eligibleForScreening: true }];
      if (format === 'csv' || format === 'xlsx') {
        extraction.cells = [generatedCell(1, 1, 'Generated', { address: format === 'csv' ? 'R1C1' : 'A1' })];
        if (format === 'xlsx') extraction.inventory.sheets = ['Generated'];
      }
      return generatedSource(id, format, extraction);
    };
    const formats: SourceFormat[] = ['txt', 'md', 'csv', 'pdf', 'docx', 'xlsx'];
    const sources = formats.map((format, index) => make(format, `s0${index + 1}`));
    const input = packetInput(sources);
    const result = accepted(input);
    expect(result.packet.sources.map(source => source.format)).toEqual(formats);
    expect(result.packet).not.toBe(input);
    // Shape rejection occurs before stale-digest verification; no new authority fields.
    const locations = [input, input.sources[0], input.sources[0].declared, input.sources[0].extraction,
      input.sources[0].extraction.inventory, input.sources[0].extraction.passages[0], input.sources[0].extraction.passages[0].anchor,
      input.sources[2].extraction.cells[0], input.sources[3].extraction.pdfRuns[0]];
    for (const location of locations) {
      Object.assign(location, { unselectedAuthority: true });
      expect(issues(input).map(issue => issue.code)).toContain('unrecognized_keys');
      delete (location as unknown as Record<string, unknown>).unselectedAuthority;
    }
    const nonApplicable = copy(sources[0].extraction);
    nonApplicable.cells = [generatedCell(1, 1, 'x')];
    expect(issues(packetInput([generatedSource('s01', 'txt', nonApplicable)])).map(issue => issue.code)).toContain('cells_not_applicable');
    const missingRun = copy(sources[3].extraction); missingRun.pdfRuns[0].run = 2;
    expect(ExtractionSchema.safeParse(missingRun).success).toBe(false);
    const missingAnchor = copy(sources[4].extraction); missingAnchor.passages[0].anchor = { kind: 'pdf', page: 1, firstRun: 1, lastRun: 1 };
    expect(issues(packetInput([generatedSource('s01', 'docx', missingAnchor)])).map(issue => issue.code)).toContain('anchor_kind_mismatch');
    const foreign = runInNewContext('(' + JSON.stringify(input) + ')');
    expect(() => contentDigest(foreign)).toThrow('not_plain');
    expect(accepted(foreign).packetSha256).toBe(result.packetSha256);
  });

  it('cell, workbook and PDF field bounds refuse malformed metadata and unresolved anchors', () => {
    const book = blankExtraction(); book.inventory.sheets = ['Generated'];
    book.cells = [generatedCell(1, 1, 'Value')];
    const edits: Partial<ExtractedCell>[] = [
      { rawValue: 'a'.repeat(4001) }, { text: 'a'.repeat(4001) }, { displayText: 'a'.repeat(4001) },
      { cachedValue: 'a'.repeat(4001) }, { formula: 'a'.repeat(4001), formulaKind: 'plain' },
      { numberFormat: 'f'.repeat(513) }, { row: 5001 }, { column: 129 }, { sheet: 13 },
      { address: 'a1' }, { hidden: true }, { formulaKind: 'plain' }, { mergedMaster: 'A1' },
    ];
    for (const edit of edits) {
      const bad = copy(book); bad.cells[0] = { ...bad.cells[0], ...edit };
      expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'xlsx', bad)])).ok).toBe(false);
    }
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'xlsx', book)])).ok).toBe(true);
    for (const inventory of [
      { ...book.inventory, sheets: Array(13).fill('Generated') }, { ...book.inventory, hiddenSheets: [2] },
    ]) expect(ExtractionSchema.safeParse({ ...book, inventory }).success).toBe(false);
    const unresolved = copy(book);
    unresolved.passages = [{ passageId: 'missing', text: 'Missing', anchor: { kind: 'xlsx', sheet: 1, firstCell: 'B1', lastCell: 'B1' }, contextPassageIds: [], eligibleForScreening: true }];
    expect(issues(packetInput([generatedSource('s01', 'xlsx', unresolved)])).map(issue => issue.code)).toContain('passage_anchor_unresolved');
    const pdf = blankExtraction(); pdf.inventory.pages = 1;
    for (const transform of [[1, 0, 0, 1, 0], [1, 0, 0, 1, 0, 0, 0], [1, 0, 0, 1, 0, Infinity]]) {
      expect(ExtractionSchema.safeParse({ ...pdf, pdfRuns: [{ page: 1, run: 1, text: 'Generated', transform, hasEOL: false }] }).success).toBe(false);
    }
    expect(ExtractionSchema.safeParse({ ...pdf, inventory: { ...pdf.inventory, pages: 51 } }).success).toBe(false);
  });

  it('text charges include cells, distinct fields, runs and repeated passages without double charging exact views', () => {
    const column = (rows: number, width: number, sourceId = 's01', displayWidth = 0): PacketSource => {
      const extraction = blankExtraction(); extraction.inventory.sheets = ['Generated'];
      extraction.cells = Array.from({ length: rows }, (_, index) => generatedCell(index + 1, 1, 'a'.repeat(width), displayWidth ? { displayText: 'b'.repeat(displayWidth) } : {}));
      return generatedSource(sourceId, 'xlsx', extraction);
    };
    expect(parseDiscoveryPacket(packetInput([column(125, 4000)])).ok).toBe(true);
    expect(issues(packetInput([column(126, 4000)])).map(issue => issue.code)).toContain('file_text_limit_exceeded');
    expect(parseDiscoveryPacket(packetInput([column(100, 4000, 's01', 1000)])).ok).toBe(true);
    expect(parseDiscoveryPacket(packetInput([column(100, 4000, 's01', 1001)])).ok).toBe(false);
    const exactView = column(100, 4000).extraction;
    exactView.passages = exactView.cells.map((cell, index): Passage => ({ passageId: `view-${index}`, text: cell.text ?? '',
      anchor: { kind: 'xlsx', sheet: 1, firstCell: cell.address, lastCell: cell.address }, contextPassageIds: [], eligibleForScreening: true }));
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'xlsx', exactView)])).ok).toBe(true);
    const newText = copy(exactView); newText.passages.forEach(item => { item.text = 'b'.repeat(2500); });
    expect(issues(packetInput([generatedSource('s01', 'xlsx', newText)])).map(issue => issue.code)).toContain('file_text_limit_exceeded');
    const repeated = column(1, 4000).extraction;
    repeated.passages = Array.from({ length: 126 }, (_, index): Passage => ({ passageId: `repeat-${index}`, text: 'a'.repeat(4000),
      anchor: { kind: 'xlsx', sheet: 1, firstCell: 'A1', lastCell: 'A1' }, contextPassageIds: [], eligibleForScreening: true }));
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'xlsx', repeated)])).ok).toBe(false);
    repeated.passages.pop();
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'xlsx', repeated)])).ok).toBe(true);
    const pdf = blankExtraction(); pdf.inventory.pages = 1;
    pdf.pdfRuns = Array.from({ length: 63 }, (_, index) => ({ page: 1, run: index + 1, text: 'p'.repeat(8000), transform: [1, 0, 0, 1, 0, 0], hasEOL: false }));
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'pdf', pdf)])).ok).toBe(false);
    pdf.pdfRuns.pop();
    expect(parseDiscoveryPacket(packetInput([generatedSource('s01', 'pdf', pdf)])).ok).toBe(true);
    const full = ['s01', 's02', 's03'].map(id => column(125, 4000, id));
    expect(parseDiscoveryPacket(packetInput(full)).ok).toBe(true);
    expect(issues(packetInput([...full, textSource('s04', 'overflow')])).map(issue => issue.code)).toContain('packet_text_limit_exceeded');
    expect(issues(packetInput(['s01', 's02', 's03', 's04'].map(id => ({ ...textSource(id, 'small'), originalBytes: 8 * 1024 * 1024 })))).map(issue => issue.code)).toContain('packet_original_bytes_exceeded');
  });

  it('counts XML display paths toward the aggregate packet text limit', () => {
    const { maxCharsPerFile, maxPassageChars } = DISCOVERY_LIMITS.text;
    const xmlDisplayPath = '/doc';
    const textChars = maxCharsPerFile - xmlDisplayPath.length;
    const full = ['s01', 's02', 's03'].map(id => {
      const extraction = blankExtraction();
      extraction.passages = Array.from({ length: Math.ceil(textChars / maxPassageChars) }, (_, index): Passage => {
        const length = Math.min(maxPassageChars, textChars - index * maxPassageChars);
        return {
          passageId: 'xml-' + (index + 1), text: 'x'.repeat(length),
          anchor: { kind: 'xml', ordinal: index + 1, start: 0, end: length },
          contextPassageIds: [], eligibleForScreening: true,
          ...(index === 0 ? { xmlDisplayPath } : {}),
        };
      });
      return generatedSource(id, 'xml', extraction);
    });
    expect(parseDiscoveryPacket(packetInput(full)).ok).toBe(true);
    expect(issues(packetInput([...full, textSource('s04', 'x')]))).toContainEqual({
      path: 'sources', code: 'packet_text_limit_exceeded',
    });
  });

  it('serialized packet cap stops hashing before allocating an oversized canonical packet', () => {
    const escaped = '\u0002'.repeat(4000);
    const books = ['s01', 's02', 's03'].map(id => {
      const extraction = blankExtraction(); extraction.inventory.sheets = ['Generated'];
      extraction.cells = Array.from({ length: 125 }, (_, index) => generatedCell(index + 1, 1, escaped, { formula: escaped, formulaKind: 'plain', cachedValue: escaped }));
      return generatedSource(id, 'xlsx', extraction);
    });
    const digest = jest.spyOn(canonical, 'contentDigest');
    try {
      expect(issues(packetInput(books))).toEqual([{ path: '', code: 'packet_serialized_bytes_exceeded' }]);
      expect(digest).not.toHaveBeenCalled();
      expect(parseDiscoveryPacket(packetInput(books.slice(0, 2))).ok).toBe(true);
      expect(digest).toHaveBeenCalledTimes(2);
    } finally { digest.mockRestore(); }
  });

  it('maximum-cell generated workbook remains bounded and uses indexed anchor resolution', () => {
    jest.useRealTimers();
    const extraction = blankExtraction(); extraction.inventory.sheets = ['Generated'];
    for (let row = 1; row <= 5000; row++) {
      for (let column = 1; column <= 10; column++) extraction.cells.push(generatedCell(row, column, `${row}:${column}`));
      extraction.passages.push({ passageId: `row-${row}`, text: 'Generated row', anchor: { kind: 'xlsx', sheet: 1, firstCell: `A${row}`, lastCell: `J${row}` }, contextPassageIds: [], eligibleForScreening: true });
    }
    const input = packetInput([generatedSource('s01', 'xlsx', extraction)]);
    const start = process.hrtime.bigint();
    expect(parseDiscoveryPacket(input).ok).toBe(true);
    expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(15_000);
  }, 25_000);

  it('run cancellation fences a late injected callback and closes its digest-only trace', async () => {
    const { owner, time } = newOwner(accepted().packetSha256);
    let settle: ((value: { kind: 'ok'; value: { synthetic: boolean } }) => void) | undefined;
    const pending = owner.dispatch<{ synthetic: boolean }>({ resource: 'model_turn', toolName: null, input: { generated: true } }, () => new Promise(resolve => { settle = resolve; }));
    await Promise.resolve();
    expect(owner.snapshot().budget.used.modelTurns).toBe(1);
    owner.cancel();
    expect(await pending).toMatchObject({ status: 'fenced' });
    if (!settle) throw new Error('injected callback was not reached');
    settle({ kind: 'ok', value: { synthetic: true } });
    await Promise.resolve(); await Promise.resolve();
    expect(owner.trace().closed).toBe(true);
    expect(owner.trace().events.filter(event => event.event === 'terminal')).toHaveLength(1);
    expect(owner.trace().bytes).toBe(Buffer.byteLength(owner.trace().serialize()));
    expect(owner.trace().serialize()).not.toContain('generated');
    expect(time.pending.size).toBe(0);
  });

  it('format and admission validation cannot admit arbitrary paths, bytes or rejected originals as packets', () => {
    const text = Buffer.from('generated text');
    for (const name of ['generated.xlsx', 'generated.docx', 'generated.pdf']) expect(checkDeclaredFormat(name, text).consistent).toBe(false);
    expect(checkDeclaredFormat('generated.XLSX', Buffer.from([80, 75, 3, 4]))).toMatchObject({ consistent: true, format: 'xlsx' });
    expect(checkDeclaredFormat('generated.pdf', Buffer.from('%PDF-1.7')).consistent).toBe(true);
    expect(checkDeclaredFormat('generated.csv', Buffer.from([0])).consistent).toBe(false);
    expect(checkDeclaredFormat('generated.exe', text).consistent).toBe(false);
    const report = { format: 'blueprint-discovery-admission', schemaVersion: 1, fixtureId: 'd5-generated', packetRejection: null as string | null,
      entries: [{ status: 'rejected', displayName: 'generated.txt', originalExtension: 'txt', originalBytes: 9, originalSha256: sha256Hex(text), reason: 'not_allowlisted' }], unlistedEntries: 0 };
    expect(AdmissionReportSchema.safeParse(report).success).toBe(true);
    expect(parseDiscoveryPacket(report).ok).toBe(false);
    expect(AdmissionReportSchema.safeParse({ ...report, entries: [{ ...report.entries[0], originalSha256: null }] }).success).toBe(false);
    const over = { ...report.entries[0], originalBytes: 8 * 1024 * 1024 + 1, originalSha256: null as string | null, reason: 'original_too_large' };
    expect(AdmissionReportSchema.safeParse({ ...report, entries: [over] }).success).toBe(true);
    expect(AdmissionReportSchema.safeParse({ ...report, entries: [{ ...over, originalSha256: sha256Hex(text) }] }).success).toBe(false);
    const crowded = { ...report, packetRejection: 'too_many_sources', unlistedEntries: 1,
      entries: Array(12).fill({ ...report.entries[0], reason: 'packet_limit_exceeded', originalSha256: null }) };
    expect(AdmissionReportSchema.safeParse(crowded).success).toBe(true);
    expect(AdmissionReportSchema.safeParse({ ...crowded, unlistedEntries: 0 }).success).toBe(false);
  });
});
