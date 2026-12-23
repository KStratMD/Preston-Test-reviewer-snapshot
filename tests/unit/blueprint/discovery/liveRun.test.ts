import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import type { GatewayReply, ToolCall, Turn } from '../../../../src/blueprint/ai/turn';
import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import {
  createGeneratorScreen, startLiveRun, type LiveRunInput, type LiveRunPorts,
} from '../../../../src/blueprint/discovery/liveRun';
import { DiscoveryRunOwner, type AttemptContext, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import {
  SCREEN_LABELS, SCREEN_RUBRIC, validateScreenResponse, type ScreenInput,
} from '../../../../src/blueprint/discovery/screening';
import { createToolCapability, DiscoveryToolHost, discoveryToolDefinitions } from '../../../../src/blueprint/discovery/tools';

const clock: DiscoveryClock = {
  now: () => Date.now(),
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  },
};
const modelId = 'synthetic-discovery-generator';
const passage = 'Generated evidence confirms the export schedule.';
const usage = { inputTokens: 12, outputTokens: 3 };
const ok = (text = '', toolCalls: readonly ToolCall[] = []): Extract<GatewayReply, { kind: 'ok' }> =>
  ({ kind: 'ok', text, toolCalls, stopReason: toolCalls.length ? 'tool_calls' : 'stop', matchStatus: 'matched', usage });
const attemptContext = () => ({ signal: new AbortController().signal, attempt: 1 });

function liveInput(): LiveRunInput {
  const extraction: Extraction = {
    schemaVersion: 1, parserId: 'generated', parserVersion: '1', policyVersion: 1,
    passages: [{ passageId: 'passage-1', anchor: { kind: 'text', start: 0, end: passage.length },
      text: passage, contextPassageIds: [], eligibleForScreening: true }],
    cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
  const source: PacketSource = {
    sourceId: 's01', displayName: 'generated.txt', format: 'txt', originalSha256: sha256Hex(Buffer.from(passage)),
    originalBytes: Buffer.byteLength(passage), declared: { origin: 'generated', version: '1', date: null, environment: 'test' },
    extractionSha256: contentDigest(extraction), extraction,
  };
  const packet = parseDiscoveryPacket({
    format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'live-test', sources: [source], requiredTopics: [],
  });
  if (!packet.ok) throw new Error('Invalid synthetic packet for live discovery');
  const question = 'What is the export schedule?';
  const template: Turn = {
    system: 'Review the approved synthetic material.',
    messages: [{ role: 'user', blocks: [{ id: 'question-1', untrusted: true, text: question }] }],
    tools: discoveryToolDefinitions() as Turn['tools'],
    maxOutputTokens: 100,
  };
  return {
    runId: 'generated-live-run', manifestDigest: 'a'.repeat(64), packet: packet.packet,
    questions: [question], templates: [template], caps: A7_LIMITS.launch,
  };
}

function fixture() {
  const input = liveInput();
  const attempt = jest.fn<ReturnType<LiveRunPorts['attempt']>, Parameters<LiveRunPorts['attempt']>>().mockResolvedValue(ok());
  const screen = jest.fn<ReturnType<LiveRunPorts['screen']['screen']>, Parameters<LiveRunPorts['screen']['screen']>>()
    .mockResolvedValue({ kind: 'failure', code: 'adapter_error' });
  const scan = jest.fn<ReturnType<LiveRunPorts['scan']>, Parameters<LiveRunPorts['scan']>>().mockReturnValue({ action: 'allow' });
  const isCurrent = jest.fn(() => true);
  const ports: LiveRunPorts = { attempt, screen: { modelId, screen }, scan, isCurrent, now: () => Date.now() };
  const controller = new AbortController();
  return { input, ports, attempt, screen, scan, isCurrent, controller };
}

function startOwner(mode: 'replay' | 'live' = 'live') {
  const { packet, runId } = liveInput();
  const owner = DiscoveryRunOwner.create({
    clock, packetSha256: contentDigest(packet), ids: { nextRun: () => ({ runId, generation: 1 }) },
    ...(mode === 'live' ? { liveLimits: A7_LIMITS.discovery } : {}),
  });
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet }), {
    modelId,
    screen: async () => ({ kind: 'failure', code: 'adapter_error' }),
  }, mode);
  return { owner, host };
}

const modelRequest = { resource: 'model_turn' as const, toolName: null as null, input: {} };
const screenInput: ScreenInput = {
  pairId: 'pair-001', claim: passage,
  excerpt: { sourceId: 's01', passageId: 'passage-1', anchor: { kind: 'text', start: 0, end: passage.length }, text: passage },
  context: [], gaps: [], gapsOmitted: 0, rubric: SCREEN_RUBRIC,
};

beforeEach(() => { jest.useFakeTimers({ now: 0 }); });
afterEach(() => { jest.useRealTimers(); });

test('the live owner allows 30 model turns and denies 31 while the replay default stays at 12 turns', async () => {
  for (const [mode, limit] of [['live', 30], ['replay', 12]] as const) {
    const { owner } = startOwner(mode);
    const operation = jest.fn(async () => ({ kind: 'ok' as const, value: null as null, usage }));
    try {
      for (let count = 0; count < limit; count++) expect((await owner.dispatch(modelRequest, operation)).status).toBe('ok');
      expect(await owner.dispatch(modelRequest, operation)).toMatchObject({ status: 'denied', reason: 'budget_exhausted' });
      expect(operation).toHaveBeenCalledTimes(limit);
      expect(owner.snapshot().billing.billingMode).toBe(mode);
      expect(owner.snapshot().usage).toMatchObject({ attempts: limit, inputTokens: limit * usage.inputTokens });
    } finally { owner.cancel(); }
  }
});

test('the live tool host charges malformed requests and a valid call once each before denying the 81st', async () => {
  const { owner, host } = startOwner();
  try {
    for (const request of [null, { tool: 1 }, { tool: 'inventory', arguments: { extra: true } }]) {
      expect((await host.dispatch(request)).status).toBe('rejected');
    }
    for (let index = 0; index < 76; index++) {
      expect(await host.dispatch({ tool: 'unavailable-' + index, arguments: {} })).toMatchObject({ status: 'rejected', code: 'unknown_tool' });
    }
    expect(owner.snapshot().budget.used.toolCalls).toBe(79);
    expect(await host.dispatch({ tool: 'inventory', arguments: {} })).toMatchObject({ status: 'ok' });
    expect(owner.snapshot().budget.used.toolCalls).toBe(80);
    expect(await host.dispatch({ tool: 'inventory', arguments: {} })).toMatchObject({ status: 'fenced' });
    expect(owner.snapshot().reason).toBe('budget_exhausted');
    expect(owner.snapshot().budget.used.toolCalls).toBe(80);
  } finally { owner.cancel(); }
});

test('a live owner permits 120 screen attempts and returns the 121st pair unscreened', async () => {
  const { owner } = startOwner();
  try {
    const ids = Array.from({ length: 120 }, (_, index) => 'pair-' + (index + 1));
    const reservation = owner.reserveScreens(ids);
    expect(reservation.granted).toHaveLength(120);
    const perform = jest.fn(async () => ({ kind: 'ok' as const, value: 'synthetic', usage }));
    for (const grant of reservation.granted) {
      expect((await owner.dispatchScreen(grant, grant.pairId, perform)).status).toBe('ok');
    }
    expect(perform).toHaveBeenCalledTimes(120);
    expect(owner.reserveScreens(['pair-121'])).toEqual({
      granted: [], unscreened: [{ pairId: 'pair-121', reason: 'screen_budget_exhausted' }],
    });
  } finally { owner.cancel(); }
});

test('the aggregate live guards allow 230 distinct steps and 111 observations before halting independently', () => {
  const steps = startOwner().owner;
  const counts = startOwner();
  try {
    for (let index = 0; index < 230; index++) expect(steps.noteStep({ index })).toBe('continue');
    expect(steps.noteStep({ index: 230 })).toBe('not_running');
    expect(steps.snapshot()).toMatchObject({ reason: 'budget_exhausted', budget: { used: { modelTurns: 0, toolCalls: 0, screens: 0 } } });
    expect(counts.host.observations()).toHaveLength(1);
    for (let index = 0; index < 110; index++) expect(counts.host.observe('model_input', { index })).toBe(true);
    expect(counts.host.observations()).toHaveLength(111);
    expect(counts.host.observe('model_input', { index: 110 })).toBe(false);
    expect(counts.owner.snapshot()).toMatchObject({ reason: 'budget_exhausted', budget: { used: { modelTurns: 0, toolCalls: 0, screens: 0 } } });
  } finally { steps.cancel(); counts.owner.cancel(); }
});

test('repeated steps still halt for no_progress independently of the live aggregate cap', () => {
  const { owner } = startOwner();
  try {
    expect(owner.noteStep({ identical: true })).toBe('continue');
    expect(owner.noteStep({ identical: true })).toBe('no_progress');
    expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'no_progress' });
  } finally { owner.cancel(); }
});

test('live model and run deadlines expire at 120 seconds and 15 minutes respectively', async () => {
  const { owner } = startOwner();
  let context: AttemptContext | undefined;
  const never = (value: AttemptContext) => {
    context = value;
    return new Promise<never>(() => undefined);
  };
  try {
    const result = owner.dispatch(modelRequest, never);
    await jest.advanceTimersByTimeAsync(119_999);
    expect(context?.signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ status: 'failed', code: 'timeout', attempts: 1 });
    expect(context?.signal.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(779_999);
    expect(owner.snapshot().status).toBe('running');
    await jest.advanceTimersByTimeAsync(1);
    expect(owner.snapshot()).toMatchObject({ status: 'expired', reason: 'deadline' });
  } finally { owner.cancel(); }
});

test('an explicit transient retries once and passes the attempt context and unchanged authorized turn', async () => {
  const { input, ports, attempt, controller } = fixture();
  attempt.mockResolvedValueOnce({ kind: 'transient', code: 'transient_http', matchStatus: null, usage }).mockResolvedValueOnce(ok());
  const bundle = await startLiveRun(input, ports, controller.signal);
  expect(bundle).toMatchObject({ runId: input.runId, billingMode: 'live', mode: 'tool_loop' });
  expect(attempt.mock.calls.map(([, context]) => context.attempt)).toEqual([1, 2]);
  expect(attempt.mock.calls.map(([turn]) => turn)).toEqual([input.templates[0], input.templates[0]]);
});

test.each([null, usage])('live run usage counts both physical attempts with reported usage %j', async reported => {
  const { input, ports, attempt, controller } = fixture();
  const create = jest.spyOn(DiscoveryRunOwner, 'create');
  try {
    attempt.mockResolvedValueOnce({ kind: 'transient', code: 'transient_http', matchStatus: null, usage })
      .mockResolvedValueOnce({ ...ok(), usage: reported });
    await startLiveRun(input, ports, controller.signal);
    expect(create.mock.results[0].value.snapshot().usage).toMatchObject({
      attempts: 2, inputTokens: reported ? usage.inputTokens + reported.inputTokens : null,
      outputTokens: reported ? usage.outputTokens + reported.outputTokens : null,
    });
  } finally { create.mockRestore(); }
});

test('only host-projected tool results and scanned prior prose extend the approved template', async () => {
  const { input, ports, attempt, screen, controller } = fixture();
  attempt.mockResolvedValueOnce(ok('Reading the approved material.', [
    { name: 'inventory', arguments: {} },
    { name: 'read_passage', arguments: { sourceId: 's01', passageId: 'passage-1', adjacentContext: 0 } },
  ]));
  const bundle = await startLiveRun(input, ports, controller.signal);
  expect(attempt).toHaveBeenCalledTimes(2);
  const [followUp] = attempt.mock.calls[1];
  expect(followUp.system).toBe(input.templates[0].system);
  expect(followUp.messages.slice(0, 1)).toEqual(input.templates[0].messages);
  expect(followUp.messages.slice(1).map(message => message.role)).toEqual(['assistant', 'user', 'user']);
  const result = followUp.messages[3].blocks[0];
  expect(result.untrusted).toBe(true);
  expect(result.text).toContain(passage);
  expect(result.text).not.toContain(input.manifestDigest);
  expect(bundle.observedInputs.map(entry => entry.kind)).toEqual(['packet', 'model_input', 'tool_result', 'tool_result', 'model_input']);
  expect(screen).not.toHaveBeenCalled();
});

test.each(['scan', 'spend'] as const)('a changed %s guard denies a transient retry before a second port call', async guard => {
  const { input, ports, attempt, scan, controller } = fixture();
  if (guard === 'spend') input.caps = { ...input.caps, requests: 1 };
  attempt.mockImplementationOnce(async () => {
    if (guard === 'scan') scan.mockReturnValue({ action: 'confirm', matches: [] });
    return { kind: 'transient', code: 'transient_http', matchStatus: 'matched', usage };
  });
  await expect(startLiveRun(input, ports, controller.signal)).rejects.toThrow(guard === 'scan' ? 'invalid_output' : 'budget_exhausted');
  expect(attempt).toHaveBeenCalledTimes(1);
});

test('non-transient provider errors and thrown adapters do not retry', async () => {
  for (const outcome of ['failed', 'thrown'] as const) {
    const { input, ports, attempt, controller } = fixture();
    if (outcome === 'thrown') attempt.mockRejectedValueOnce(new Error('internal synthetic failure'));
    else attempt.mockResolvedValueOnce({ kind: 'failed', code: 'invalid_reply', matchStatus: 'matched', usage });
    await expect(startLiveRun(input, ports, controller.signal)).rejects.toThrow('provider_failure');
    expect(attempt).toHaveBeenCalledTimes(1);
  }
});

test('an aborted or stale run and a pre-dispatch non-allow decision do not call a provider', async () => {
  for (const why of ['aborted', 'stale', 'scan', 'budget'] as const) {
    const setup = fixture();
    if (why === 'aborted') setup.controller.abort();
    if (why === 'stale') setup.isCurrent.mockReturnValue(false);
    if (why === 'scan') setup.scan.mockReturnValue({ action: 'confirm', matches: [] });
    if (why === 'budget') setup.input.caps = { ...setup.input.caps, requests: 0 };
    const reason = { aborted: 'cancelled', stale: 'cancelled', scan: 'invalid_output', budget: 'budget_exhausted' }[why];
    await expect(startLiveRun(setup.input, setup.ports, setup.controller.signal)).rejects.toThrow('live_discovery:' + reason);
    expect(setup.attempt).not.toHaveBeenCalled();
    expect(setup.screen).not.toHaveBeenCalled();
  }
});

test('revocation during an attempt aborts the port signal and fences the late reply', async () => {
  const { input, ports, attempt, controller } = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<GatewayReply>();
  attempt.mockImplementation((_turn, context) => {
    started.resolve(context.signal);
    return late.promise;
  });
  const run = startLiveRun(input, ports, controller.signal);
  // The stub can fail before ever entering the port.
  const signal = await Promise.race([started.promise, run.then((): undefined => undefined, (): undefined => undefined)]);
  controller.abort();
  if (!signal) throw new Error('Expected a live port signal');
  expect(signal.aborted).toBe(true);
  late.resolve(ok());
  await expect(run).rejects.toThrow('cancelled');
  expect(attempt).toHaveBeenCalledTimes(1);
});

test('a repeated credential pattern in new model prose halts before another send or a tool invocation', async () => {
  const { input, ports, attempt, screen, scan, controller } = fixture();
  const marker = 'Synthetic marker repeated in model prose';
  scan.mockImplementation(fields => fields.some(field => field.text.includes(marker))
    ? { action: 'confirm', matches: [] } : { action: 'allow' });
  attempt.mockResolvedValueOnce(ok(marker, [{ name: 'inventory', arguments: {} }]));
  await expect(startLiveRun(input, ports, controller.signal)).rejects.toThrow('live_discovery:invalid_output');
  expect(attempt).toHaveBeenCalledTimes(1);
  expect(screen).not.toHaveBeenCalled();
  expect(scan.mock.calls.some(([fields]) => fields.some(field => field.text.includes(marker)))).toBe(true);
});

test('assistant identity must match before executing tools', async () => {
  const { input, ports, attempt, scan, controller } = fixture();
  attempt.mockResolvedValueOnce({ ...ok('', [{ name: 'inventory', arguments: {} }]), matchStatus: 'unrecognized' });
  await expect(startLiveRun(input, ports, controller.signal)).rejects.toThrow('live_discovery:provider_failure');
  expect(attempt).toHaveBeenCalledTimes(1);
  expect(scan.mock.calls.every(([fields]) => fields.every(field => !field.origin.startsWith('tool-result/')))).toBe(true);
});

test.each([false, true])('an approved host passage keeps its scan origin on retry and a model echo is fenced (%s)', async echo => {
  const { input, ports, attempt, scan, controller } = fixture();
  scan.mockImplementation(fields => fields.some(field => field.text.includes(passage) && !field.origin.startsWith('tool-result/'))
    ? { action: 'confirm', matches: [] } : { action: 'allow' });
  attempt.mockResolvedValueOnce(ok(echo ? passage : '', [{ name: 'read_passage', arguments: {
    sourceId: 's01', passageId: 'passage-1', adjacentContext: 0,
  } }])).mockResolvedValueOnce({ kind: 'transient', code: 'transient_http', matchStatus: null, usage });
  const result = startLiveRun(input, ports, controller.signal);
  if (echo) {
    await expect(result).rejects.toThrow('live_discovery:invalid_output');
    expect(attempt).toHaveBeenCalledTimes(1);
    const echoed = scan.mock.calls.find(([fields]) => fields.some(field => field.text === passage));
    expect(echoed?.[1]).toMatchObject({ kind: 'model' });
    expect(echoed?.[0].find(field => field.text === passage)?.scope).toBe(input.manifestDigest + ':model');
  } else {
    const pending = result.then(bundle => ({ bundle }), (error: unknown) => ({ error }));
    await jest.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ bundle: { billingMode: 'live' } });
    expect(attempt).toHaveBeenCalledTimes(3);
    const observed = scan.mock.calls.flatMap(([fields]) => fields.filter(field => field.text === passage));
    expect(observed.length).toBeGreaterThanOrEqual(3);
    expect(new Set(observed.map(field => field.origin)).size).toBe(1);
    expect(new Set(observed.map(field => field.scope))).toEqual(new Set([input.manifestDigest]));
    expect(scan.mock.calls.filter(([fields]) => fields.some(field => field.text === passage))
      .every(([, subject]) => subject.kind === 'tool')).toBe(true);
  }
});

test('screening through the live tool host includes the exact pair and records its available choice', async () => {
  const { input, ports, attempt, screen, controller } = fixture();
  attempt.mockResolvedValueOnce(ok('', [{ name: 'retrieve_pairs',
    arguments: { candidates: [{ candidateId: 'c01', text: passage, sourceRefs: [] }] } }]));
  attempt.mockResolvedValueOnce(ok('', [{ name: 'screen_pairs', arguments: { pairIds: ['pair-001'] } }]));
  screen.mockResolvedValueOnce({ kind: 'ok', usage, value: [{
    pairId: 'pair-001', modelId, label: 'supports_text', availability: 'available',
  }] });
  const bundle = await startLiveRun(input, ports, controller.signal);
  expect(attempt).toHaveBeenCalledTimes(3);
  expect(screen).toHaveBeenCalledWith(expect.objectContaining({ pairId: 'pair-001',
    excerpt: expect.objectContaining({ sourceId: 's01', text: passage }) }), expect.objectContaining({ attempt: 1 }));
  expect(bundle.screens).toMatchObject([{ pairId: 'pair-001', label: 'supports_text', availability: 'available' }]);
});

test('the screener gets no call when its decoded projection fails the scan', async () => {
  const { input, ports, attempt, screen, scan, controller } = fixture();
  attempt.mockResolvedValueOnce(ok('', [{ name: 'retrieve_pairs',
    arguments: { candidates: [{ candidateId: 'c01', text: passage, sourceRefs: [] }] } }]));
  attempt.mockResolvedValueOnce(ok('', [{ name: 'screen_pairs', arguments: { pairIds: ['pair-001'] } }]));
  scan.mockImplementation(fields => fields.some(field => field.origin.startsWith('screen/'))
    ? { action: 'confirm', matches: [] } : { action: 'allow' });
  await expect(startLiveRun(input, ports, controller.signal)).rejects.toThrow('live_discovery:invalid_output');
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(screen).not.toHaveBeenCalled();
  expect(scan.mock.calls.some(([fields]) => fields.some(field => field.origin.startsWith('screen/')))).toBe(true);
});

test.each(SCREEN_LABELS)('the generator screener accepts the exact %s choice and normalized usage', async label => {
  const attempt = jest.fn(async () => ok(JSON.stringify({ pairId: screenInput.pairId, label })));
  const screen = createGeneratorScreen(attempt, modelId);
  const result = await screen.screen(screenInput, attemptContext());
  if (result.kind !== 'ok') throw new Error('Expected a valid generator screen');
  expect(validateScreenResponse({ pairIds: [screenInput.pairId], modelId }, result.value)).toMatchObject([{ label, availability: 'available' }]);
  expect(result.usage).toEqual(usage);
  expect(attempt).toHaveBeenCalledTimes(1);
});

test.each([
  'invalid json',
  '{"pairId":"pair-002","label":"supports_text"}',
  '{"pairId":"pair-001","label":"unknown"}',
  '{"pairId":"pair-001","label":"supports_text","extra":true}',
  '{"pairId":"pair-001","label":"unrelated","label":"supports_text"}',
  '[{"pairId":"pair-001","label":"supports_text"}]',
])('the generator screener refuses malformed, mismatched or extra choices (%s)', async reply => {
  const attempt = jest.fn(async () => ok(reply));
  const screen = createGeneratorScreen(attempt, modelId);
  expect(await screen.screen(screenInput, attemptContext())).toMatchObject({ kind: 'failure', usage });
  expect(attempt).toHaveBeenCalledTimes(1);
});

test('the generator screener preserves billed failures and gives an oversized projection no physical attempt', async () => {
  const failed: GatewayReply = { kind: 'failed', code: 'provider_error', matchStatus: null, usage };
  const attempt = jest.fn(async (): Promise<GatewayReply> => failed);
  const screen = createGeneratorScreen(attempt, modelId);
  expect(await screen.screen(screenInput, attemptContext())).toMatchObject({ kind: 'failure', code: 'adapter_error', usage });
  expect(await screen.screen({ ...screenInput, claim: 'x'.repeat(4_097) }, attemptContext())).toMatchObject({ kind: 'failure' });
  expect(attempt).toHaveBeenCalledTimes(1);
});

test('the generator screener refuses a choice from an unrecognized model despite billed usage', async () => {
  const reply = { ...ok(JSON.stringify({ pairId: screenInput.pairId, label: 'supports_text' })), matchStatus: 'unrecognized' as const };
  const screen = createGeneratorScreen(async () => reply, modelId);
  expect(await screen.screen(screenInput, attemptContext())).toMatchObject({ kind: 'failure', code: 'schema', usage });
});
