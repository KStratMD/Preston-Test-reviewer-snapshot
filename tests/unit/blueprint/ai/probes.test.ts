import { createHash } from 'node:crypto';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActivityLog } from '../../../../src/blueprint/ai/activity';
import { createAuthorityStore, sameRoleBinding, type SessionBinding } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { createDispatchState, type SettledAttempt } from '../../../../src/blueprint/ai/dispatch';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createProbeController, getProbeRequest, type ProbeOutcome, type ProbePreview, type ProbeScope } from '../../../../src/blueprint/ai/probes';
import { createReceiptStore, type ReceiptBinding, type ReceiptStore } from '../../../../src/blueprint/ai/receipts';
import { createLedger, remainingSpend } from '../../../../src/blueprint/ai/spend';

const workbench = { app: 'workbench', launchId: 'fixture-launch' } as const;
const practice = { app: 'practice', sessionId: 'fixture-learner' } as const;
const learner: Extract<SessionBinding, { app: 'practice' }> = {
  ...practice, epoch: 0, taskId: 'fixture-task', evidenceGeneration: 0, inputDigest: 'a'.repeat(64),
};
const syntheticTool = 'blueprint_probe';
const exact = { marker: 'blueprint_probe_ok' };
const unsupportedSchema = {
  error: {
    code: 'unsupported_value', param: 'response_format',
    message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model.",
  },
};

type PeerMode = 'ok' | 'unsupported' | 'auth' | 'timeout' | 'malformed' | 'wrong' | 'wrong_tool' | 'wrong_name';
type RequestShape = { model: string; tools?: unknown[]; response_format?: { type: string } };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function setup(mode: PeerMode = 'ok') {
  const response: { mode: PeerMode; model?: string | null } = { mode };
  const calls: Buffer[] = [];
  const network = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push(body);
      const request: RequestShape = JSON.parse(body.toString('utf8'));
      const json = (status: number, value: object): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const current = response.mode;
      if (current === 'auth') { json(401, { error: { message: 'fixture denial' } }); return; }
      if (current === 'timeout') { res.write('{"waiting":'); return; }
      if (current === 'malformed') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('['); return; }
      if (current === 'unsupported' && request.response_format?.type === 'json_schema') { json(400, unsupportedSchema); return; }
      const marker = current === 'wrong' || (current === 'wrong_tool' && request.tools) ? { marker: 'incorrect' } : exact;
      const message = request.tools ? {
        role: 'assistant', content: null,
        tool_calls: [{
          id: 'fixture-call', type: 'function',
          function: { name: current === 'wrong_name' ? 'illegal_tool' : syntheticTool, arguments: JSON.stringify(marker) },
        }],
      } : { role: 'assistant', content: JSON.stringify(marker) };
      json(200, {
        model: response.model === undefined ? request.model : response.model ?? undefined,
        choices: [{ finish_reason: request.tools ? 'tool_calls' : 'stop', message }],
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    network.once('error', reject);
    network.listen(0, '127.0.0.1', resolve);
  });
  cleanup.push(async () => {
    network.closeAllConnections();
    await new Promise<void>(resolve => network.close(() => resolve()));
  });
  const address = network.address();
  if (!address || typeof address === 'string') throw new Error('fixture_address_missing');
  const registryDir = await fs.mkdtemp(join(tmpdir(), 'bp-probes-'));
  cleanup.push(async () => { await fs.rm(registryDir, { recursive: true, force: true }); });
  const endpoint = `http://127.0.0.1:${address.port}/v1`;
  let currentRole: RoleBinding = {
    role: 'generator', generation: 0,
    destination: canonicalDestination({ kind: 'openai_compatible', role: 'generator', requestedModel: 'fixture-model', canonicalBaseUrl: endpoint }),
  };
  const authority = createAuthorityStore();
  const launch = createLedger(A7_LIMITS.launch);
  const store = createReceiptStore(Date.now, launch, authority);
  const mints: ReceiptBinding[] = [];
  const receipts: ReceiptStore = Object.freeze({
    ...store,
    mint: (binding: ReceiptBinding, bytes: Buffer) => {
      mints.push(binding);
      return store.mint(binding, bytes);
    },
  });
  const registry = createSecretRegistry(old => { receipts.invalidateRole(old); authority.invalidateRole(old); });
  const activity = createActivityLog(registry);
  const observed: SettledAttempt[] = [];
  const current = (role: RoleBinding, scope: ProbeScope): boolean => sameRoleBinding(role, currentRole)
    && (scope.app === 'workbench' ? scope.launchId === workbench.launchId : scope.sessionId === practice.sessionId);
  const clock = { deadline: Date.now() + 12_000 };
  const state = createDispatchState({
    receipts, authority, activity, registry, now: Date.now, listeners: { registryDir },
    observeSettlement: attempt => { observed.push(attempt); },
    live: {
      current: binding => binding.kind === 'probe' && current(binding.role, binding.scope),
      rebuild: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.bytes ?? null : null,
      turn: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.turn ?? null : null,
      deadline: () => clock.deadline, disabled: () => false,
    },
    logContext: binding => ({
      scope: binding.scope.app === 'workbench'
        ? { kind: 'launch', ...workbench }
        : { kind: 'session', ...practice, launchId: 'fixture-practice-launch', lifetimeId: 'fixture-lifetime' },
      engagementHandle: null,
    }),
  });
  const access = { current, currentAck: authority.currentAck };
  const probes = createProbeController(state, receipts, access);
  function replace(model: string, base = endpoint): RoleBinding {
    const previous = currentRole;
    currentRole = {
      ...previous, generation: previous.generation + 1,
      destination: canonicalDestination({ ...previous.destination, canonicalBaseUrl: base, requestedModel: model }),
    };
    registry.revokeRole(previous);
    return currentRole;
  }
  return { probes, access, state, receipts, authority, launch, endpoint, calls, mints, clock, role: currentRole, response, observed, replace };
}

function bodyDigest(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

async function approve(context: Awaited<ReturnType<typeof setup>>, preview: ProbePreview, scope: ProbeScope = workbench) {
  return context.probes.runApprovedProbe(preview.handle, preview.sha256, scope);
}

test('approval of each displayed body is exact and reserves independent physical requests', async () => {
  const ctx = await setup();
  const [tool, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  expect(tool).toMatchObject({ probeKind: 'tool_call', destination: `${ctx.endpoint}/chat/completions` });
  expect(schema).toMatchObject({ probeKind: 'structured_output', destination: tool.destination });
  expect(JSON.parse(tool.body)).toMatchObject({ model: 'fixture-model', tools: [{ function: { name: syntheticTool } }] });
  expect(JSON.parse(schema.body)).toMatchObject({ response_format: { type: 'json_schema' } });
  for (const preview of [tool, schema]) expect(preview.sha256).toBe(bodyDigest(preview.body));
  expect(tool.sha256).not.toBe(schema.sha256);
  expect(ctx.calls).toHaveLength(0);
  expect(ctx.mints).toHaveLength(0);
  expect((await ctx.probes.runApprovedProbe(tool.handle, schema.sha256, workbench)).status).toBe('refused');
  await expect(ctx.probes.runApprovedProbe(tool.handle, tool.sha256, practice)).rejects.toThrow(/^probe_refused$/);
  expect(ctx.mints).toHaveLength(0);
  expect(ctx.calls).toHaveLength(0);

  expect((await approve(ctx, tool)).status).toBe('ok');
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(true);
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBeNull();
  expect((await approve(ctx, schema)).status).toBe('ok');
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_schema');
  expect(remainingSpend(ctx.launch).requests).toBe(A7_LIMITS.launch.requests - 2);
  expect(ctx.calls.map(call => call.toString('utf8'))).toEqual([tool.body, schema.body]);
  expect(ctx.mints.map(mint => mint.sha256)).toEqual([tool.sha256, schema.sha256]);
  await expect(approve(ctx, tool)).rejects.toThrow(/^probe_refused$/);
  expect(ctx.calls).toHaveLength(2);
});

test('one genuine unsupported response allows one new alternate preview and separate approval', async () => {
  const ctx = await setup('unsupported');
  const [tool, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  expect((await approve(ctx, tool)).status).toBe('ok');
  const unsupported = await approve(ctx, schema);
  expect(unsupported.status).toBe('unsupported_schema');
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBeNull();
  expect(ctx.calls).toHaveLength(2);
  expect(ctx.mints).toHaveLength(2);
  const alternate = ctx.probes.prepareAlternateSchemaProbe(ctx.role, unsupported, workbench);
  if (!alternate) throw new Error('alternate_preview_missing');
  expect(alternate.sha256).toBe(bodyDigest(alternate.body));
  expect(JSON.parse(alternate.body)).toMatchObject({ response_format: { type: 'json_object' } });
  expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, unsupported, workbench)).toBeNull();
  expect(ctx.calls).toHaveLength(2);
  expect(ctx.mints).toHaveLength(2);
  expect((await approve(ctx, alternate)).status).toBe('ok');
  expect(ctx.calls).toHaveLength(3);
  expect(ctx.calls[2]).toEqual(Buffer.from(alternate.body));
  expect(ctx.mints).toHaveLength(3);
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(true);
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_object');
});

test('rejects fabricated, foreign and earlier-generation unsupported outcomes', async () => {
  const ctx = await setup('unsupported');
  const sameLaunchOtherController = createProbeController(ctx.state, ctx.receipts, ctx.access);
  const [, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  const [, foreignSchema] = sameLaunchOtherController.prepareProbes(ctx.role, workbench);
  const own = await approve(ctx, schema);
  const foreign = await sameLaunchOtherController.runApprovedProbe(foreignSchema.handle, foreignSchema.sha256, workbench);
  const fabricated: ProbeOutcome = { ...own };
  expect(own.status).toBe('unsupported_schema');
  expect(foreign.status).toBe('unsupported_schema');
  expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, fabricated, workbench)).toBeNull();
  expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, foreign, workbench)).toBeNull();
  ctx.replace('different-model');
  const restored = ctx.replace(ctx.role.destination.requestedModel);
  expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, own, workbench)).toBeNull();
  expect(ctx.probes.prepareAlternateSchemaProbe(restored, own, workbench)).toBeNull();
  expect(ctx.calls).toHaveLength(2);
  expect(ctx.mints).toHaveLength(2);
});

test.each([false, true])('an older unsupported outcome cannot downgrade confirmed schema support (queued=%s)', async queued => {
  const ctx = await setup('unsupported');
  const [, first] = ctx.probes.prepareProbes(ctx.role, workbench);
  const unsupported = await approve(ctx, first);
  expect(unsupported.status).toBe('unsupported_schema');
  ctx.response.mode = 'ok';
  const [, newer] = ctx.probes.prepareProbes(ctx.role, workbench);
  const alternate = queued ? ctx.probes.prepareAlternateSchemaProbe(ctx.role, unsupported, workbench) : null;
  expect((await approve(ctx, newer)).status).toBe('ok');
  if (queued) {
    if (!alternate) throw new Error('alternate_preview_missing');
    expect((await approve(ctx, alternate)).status).toBe('refused');
  } else {
    expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, unsupported, workbench)).toBeNull();
  }
  expect(ctx.mints).toHaveLength(2);
  expect(ctx.calls).toHaveLength(2);
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_schema');
});

test('changing model and destination away and back cannot recover old handles or verified flags', async () => {
  const ctx = await setup();
  const [tool, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  await approve(ctx, tool);
  await approve(ctx, schema);
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(true);
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_schema');
  const [pending] = ctx.probes.prepareProbes(ctx.role, workbench);
  ctx.replace('different-model', `${ctx.endpoint}/other`);
  const restored = ctx.replace(ctx.role.destination.requestedModel);
  // The controller has observed neither intervening generation.
  expect(restored.destination).toEqual(ctx.role.destination);
  expect(restored.generation).toBeGreaterThan(ctx.role.generation);
  expect((await approve(ctx, pending)).status).toBe('refused');
  expect(ctx.probes.prepareProbes(ctx.role, workbench)).toEqual([]);
  for (const role of [ctx.role, restored]) {
    expect(ctx.probes.toolReady(role, workbench)).toBe(false);
    expect(ctx.probes.capabilityFor(role, workbench)).toBeNull();
  }
  expect(ctx.calls).toHaveLength(2);
  expect(ctx.mints).toHaveLength(2);
});

test('requires Practice acknowledgement and separates learner results and pending approvals from the launch', async () => {
  const ctx = await setup();
  expect(ctx.probes.prepareProbes(ctx.role, practice)).toEqual([]);
  expect(ctx.probes.prepareProbes(ctx.role, { ...workbench, launchId: 'second-launch' })).toEqual([]);
  const ack = ctx.authority.acknowledge(learner, ctx.role);
  const [tool, schema] = ctx.probes.prepareProbes(ctx.role, practice);
  await expect(approve(ctx, tool)).rejects.toThrow(/^probe_refused$/);
  expect((await approve(ctx, tool, practice)).status).toBe('ok');
  expect(ctx.probes.toolReady(ctx.role, practice)).toBe(true);
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(false);
  expect(ctx.mints[0]).toMatchObject({ kind: 'probe', acknowledgementId: ack.id });
  ctx.authority.revokeConsent(learner);
  const replacement = ctx.authority.acknowledge(learner, ctx.role);
  expect(replacement.id).not.toBe(ack.id);
  expect(ctx.probes.toolReady(ctx.role, practice)).toBe(false);
  expect((await approve(ctx, schema, practice)).status).toBe('refused');
  expect(ctx.probes.capabilityFor(ctx.role, practice)).toBeNull();
  expect(ctx.calls).toHaveLength(1);
  expect(ctx.mints).toHaveLength(1);
});

test.each(['auth', 'timeout', 'malformed', 'wrong'] as const)('does not confirm capability or negotiate after %s', async mode => {
  const ctx = await setup(mode);
  const [, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  if (mode === 'timeout') ctx.clock.deadline = Date.now() + 650;
  const outcome = await approve(ctx, schema);
  expect(outcome.status).toBe(mode === 'auth' ? 'refused' : 'failed');
  expect(ctx.probes.prepareAlternateSchemaProbe(ctx.role, outcome, workbench)).toBeNull();
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBeNull();
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(false);
  expect(ctx.calls).toHaveLength(1);
  expect(ctx.mints).toHaveLength(1);
});

test.each(['wrong_tool', 'wrong_name'] as const)('invalid tool output %s leaves structured capability independent', async mode => {
  const ctx = await setup(mode);
  const [tool, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  expect((await approve(ctx, tool)).status).toBe('failed');
  expect((await approve(ctx, schema)).status).toBe('ok');
  expect(ctx.probes.toolReady(ctx.role, workbench)).toBe(false);
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_schema');
  expect(ctx.calls).toHaveLength(2);
});

test.each([
  ['fixture-provider-version', 'unrecognized'],
  [null, 'unavailable'],
] as const)('keeps the functional probe and the recorded identity result separate (%s)', async (model, matchStatus) => {
  const ctx = await setup();
  ctx.response.model = model;
  const [, schema] = ctx.probes.prepareProbes(ctx.role, workbench);
  expect((await approve(ctx, schema)).status).toBe('ok');
  expect(ctx.probes.capabilityFor(ctx.role, workbench)).toBe('json_schema');
  expect(ctx.observed).toMatchObject([{ model: ctx.role.destination.requestedModel, matchStatus }]);
});
