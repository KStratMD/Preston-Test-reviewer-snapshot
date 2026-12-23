import { createHash, randomUUID } from 'node:crypto';
import { sameRoleBinding, snapshotRoleBinding } from './authority';
import type { AuthorityStore } from './authority';
import { SCREEN_RUBRIC, type ScreenInput } from '../discovery/screening';
import { decisionContract, serializeDecision } from './decisionClients';
import type { DecisionBinding, DecisionContract } from './decisionDistribution';
import { requestTarget, type DecisionKind, type RoleBinding } from './destination';
import { createDecisionDispatchState, dispatch, dispatchTime, type DispatchState } from './dispatch';
import { serializeTurn } from './generator';
import { A7_LIMITS } from './limits';
import type { PreviewHandle, ProbeKind, ProbeReceipt, ReceiptStore } from './receipts';
import type { GatewayReply, JsonObject, SchemaMode, Turn } from './turn';

export type ProbeScope = Readonly<{ app: 'workbench'; launchId: string } | { app: 'practice'; sessionId: string }>;
export type ProbeAccess = Readonly<{
  current(role: RoleBinding, scope: ProbeScope): boolean;
  currentAck: AuthorityStore['currentAck'];
}>;
export type ProbeOutcome = Readonly<{
  scope: ProbeScope;
  probeKind: ProbeKind;
  role: RoleBinding;
  status: 'ok' | 'unsupported_schema' | 'refused' | 'failed';
}>;
export type ProbePreview = PreviewHandle & Readonly<{ destination: string; probeKind: ProbeKind }>;
type GeneratorRequest = Readonly<{ turn: Turn; bytes: Buffer }>;
type DecisionRequest = Readonly<{ turn: null; bytes: Buffer; contract: DecisionContract; expected: DecisionBinding }>;
export type ProbeRequest = GeneratorRequest | DecisionRequest;
export interface ProbeController {
  prepareProbes(role: RoleBinding, scope: ProbeScope): readonly ProbePreview[];
  prepareAlternateSchemaProbe(role: RoleBinding, unsupported: ProbeOutcome, scope: ProbeScope): ProbePreview | null;
  runApprovedProbe(handle: string, digest: string, scope: ProbeScope): Promise<ProbeOutcome>;
  capabilityFor(role: RoleBinding, scope: ProbeScope): SchemaMode | null;
  toolReady(role: RoleBinding, scope: ProbeScope): boolean;
}

type GeneratorProbeKind = Exclude<ProbeKind, 'decision_choice'>;
type ProbeAuthority = Readonly<{ role: RoleBinding; scope: ProbeScope; acknowledgementId: string | null }>;
type PendingFields = ProbeAuthority & Readonly<{ preview: ProbePreview; expiresAt: number }>;
type PendingGenerator = PendingFields & Readonly<{ probeKind: GeneratorProbeKind; mode: SchemaMode; request: GeneratorRequest }>;
type PendingDecision = PendingFields & Readonly<{ probeKind: 'decision_choice'; request: DecisionRequest }>;
type Pending = PendingGenerator | PendingDecision;
type Verified = ProbeAuthority & { tool: boolean; mode: SchemaMode | null };

const TOOL_NAME = 'blueprint_probe';
const MARKER = 'blueprint_probe_ok';

function exact(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1
    && Object.hasOwn(value, 'marker') && (value as Record<string, unknown>).marker === MARKER;
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function createRequest(role: RoleBinding, kind: GeneratorProbeKind, mode: SchemaMode): GeneratorRequest {
  const schema: JsonObject = {
    type: 'object', properties: { marker: { type: 'string', enum: [MARKER] } },
    required: ['marker'], additionalProperties: false,
  };
  const call = kind === 'tool_call';
  const turn: Turn = {
    system: call ? `Call the ${TOOL_NAME} tool exactly once with marker "${MARKER}".`
      : `Reply only with a JSON object containing marker "${MARKER}".`,
    messages: [{ role: 'user', blocks: [{ id: 'connection-test', untrusted: true, text: 'Synthetic Blueprint connection test.' }] }],
    maxOutputTokens: 256,
    ...(call
      ? { tools: [{ name: TOOL_NAME, description: 'Confirm the synthetic connection marker.', inputSchema: schema, validateArguments: exact }] }
      : { responseSchema: { name: 'blueprint_probe_result', schema, validate: exact } }),
  };
  return { turn, bytes: serializeTurn(role.destination, turn, mode) };
}

const probeText = 'The synthetic connection test shows a blue button.';
const decisionProbe: ScreenInput = {
  pairId: 'blueprint-probe', claim: 'This fixture shows a blue button.',
  excerpt: { sourceId: 'synthetic', passageId: 'synthetic', anchor: { kind: 'text', start: 0, end: probeText.length }, text: probeText },
  context: [], gaps: [], gapsOmitted: 0, rubric: SCREEN_RUBRIC,
};

function createDecisionRequest(role: RoleBinding): DecisionRequest | null {
  if (role.role !== 'screener') return null;
  const { destination } = role;
  const contract = decisionContract(destination.kind as DecisionKind);
  if (!contract) return null;
  return {
    bytes: serializeDecision(destination, decisionProbe, contract), turn: null, contract,
    expected: { pairId: decisionProbe.pairId, requestedModel: destination.requestedModel, versionLabel: destination.versionLabel },
  };
}

// Hosts rebuild both the wire body and the reply validator from the same fixed templates.
export function getProbeRequest(binding: ProbeReceipt): ProbeRequest | null {
  const { role, probeKind, sha256, maxOutputTokens } = binding;
  if (probeKind === 'decision_choice') {
    const request = createDecisionRequest(role);
    return request && maxOutputTokens === 0 && digest(request.bytes) === sha256 ? request : null;
  }
  if (role.role !== 'generator') return null;
  const modes: readonly SchemaMode[] = probeKind === 'tool_call' ? ['json_schema'] : ['json_schema', 'json_object'];
  for (const mode of modes) {
    const request = createRequest(role, probeKind, mode);
    if (request.turn.maxOutputTokens === maxOutputTokens && digest(request.bytes) === sha256) return request;
  }
  return null;
}

function key(scope: ProbeScope): string {
  return scope.app === 'workbench' ? JSON.stringify([scope.app, scope.launchId]) : JSON.stringify([scope.app, scope.sessionId]);
}

function captureScope(scope: ProbeScope): ProbeScope | null {
  if (scope?.app === 'workbench' && typeof scope.launchId === 'string' && scope.launchId !== '') {
    return Object.freeze({ app: scope.app, launchId: scope.launchId });
  }
  if (scope?.app === 'practice' && typeof scope.sessionId === 'string' && scope.sessionId !== '') {
    return Object.freeze({ app: scope.app, sessionId: scope.sessionId });
  }
  return null;
}

function equalAuthority(a: ProbeAuthority, b: ProbeAuthority): boolean {
  return a.acknowledgementId === b.acknowledgementId && key(a.scope) === key(b.scope) && sameRoleBinding(a.role, b.role);
}

function outcome(pending: Pending, status: ProbeOutcome['status']): ProbeOutcome {
  return Object.freeze({ probeKind: pending.probeKind, scope: pending.scope, role: pending.role, status });
}

function verifiedReply(kind: GeneratorProbeKind, reply: GatewayReply): boolean {
  if (reply.kind !== 'ok') return false;
  if (kind === 'tool_call') {
    return reply.stopReason === 'tool_calls' && reply.toolCalls.length === 1
      && reply.toolCalls[0].name === TOOL_NAME && exact(reply.toolCalls[0].arguments);
  }
  if (reply.stopReason !== 'stop' || reply.toolCalls.length !== 0) return false;
  try {
    return exact(JSON.parse(reply.text));
  } catch {
    return false;
  }
}

export function createProbeController(state: DispatchState, receipts: ReceiptStore, access: ProbeAccess): ProbeController {
  const pending = new Map<string, Pending>();
  const verified = new Map<string, Verified>();
  const fallback = new WeakMap<ProbeOutcome, PendingGenerator>();
  const live = Object.freeze({ ...access });

  function authority(role: RoleBinding, scope: ProbeScope): ProbeAuthority | null {
    try {
      const heldScope = captureScope(scope);
      const heldRole = snapshotRoleBinding(role);
      if (!heldScope || !live.current(heldRole, heldScope)) return null;
      if (heldScope.app === 'workbench') return { role: heldRole, scope: heldScope, acknowledgementId: null };
      if (heldRole.role !== 'generator') return null;
      const ack = live.currentAck(heldScope.sessionId, heldRole);
      if (!ack || !sameRoleBinding(ack.role, heldRole) || ack.sessionId !== heldScope.sessionId) return null;
      return { role: heldRole, scope: heldScope, acknowledgementId: ack.id };
    } catch {
      return null;
    }
  }

  function isCurrent(held: ProbeAuthority): boolean {
    const current = authority(held.role, held.scope);
    return current !== null && equalAuthority(held, current);
  }

  function preview(role: RoleBinding, kind: ProbeKind, bytes: Buffer): ProbePreview {
    return Object.freeze({
      handle: randomUUID(), body: bytes.toString('utf8'), sha256: digest(bytes),
      destination: requestTarget(role.destination).href, probeKind: kind,
    });
  }

  function prepare(held: ProbeAuthority, kind: GeneratorProbeKind, mode: SchemaMode, expiry: number): PendingGenerator {
    const request = createRequest(held.role, kind, mode);
    return { ...held, request, preview: preview(held.role, kind, request.bytes), expiresAt: expiry, mode, probeKind: kind };
  }

  function prepareDecision(held: ProbeAuthority, expiry: number): readonly PendingDecision[] {
    const request = createDecisionRequest(held.role);
    if (!request) return [];
    return [{ ...held, request, expiresAt: expiry, probeKind: 'decision_choice',
      preview: preview(held.role, 'decision_choice', request.bytes) }];
  }

  async function runDecision(entry: PendingDecision): Promise<ProbeOutcome> {
    if (entry.scope.app !== 'workbench') return outcome(entry, 'refused');
    const { role, request, expiresAt } = entry;
    try {
      const receipt = receipts.mint({
        kind: 'probe', probeKind: 'decision_choice', scope: entry.scope, role,
        expiresAt, sha256: entry.preview.sha256, maxOutputTokens: 0,
      }, request.bytes);
      const bound = createDecisionDispatchState(state, request.contract, request.expected, request.bytes);
      const result = await dispatch(receipt.handle, bound);
      if (!isCurrent(entry) || (result.ok === false && result.reason === 'receipt_refused')) return outcome(entry, 'refused');
      return outcome(entry, result.ok ? 'ok' : 'failed');
    } catch {
      return outcome(entry, 'refused');
    }
  }

  function matchingProof(role: RoleBinding, scope: ProbeScope): Verified | null {
    const held = authority(role, scope);
    const proof = held && verified.get(key(held.scope));
    return held && proof && equalAuthority(held, proof) ? proof : null;
  }

  return Object.freeze<ProbeController>({
    prepareProbes(role, scope) {
      const held = authority(role, scope);
      const time = dispatchTime(state, receipts);
      if (!held || !Number.isFinite(time)) return [];
      const expiry = time + A7_LIMITS.request.wallTimeMs;
      const entries = held.role.role === 'generator'
        ? [prepare(held, 'tool_call', 'json_schema', expiry), prepare(held, 'structured_output', 'json_schema', expiry)]
        : prepareDecision(held, expiry);
      if (!isCurrent(held)) return [];
      for (const [handle, entry] of pending) {
        if (entry.expiresAt <= time || (entry.role.role === held.role.role && key(entry.scope) === key(held.scope))) pending.delete(handle);
      }
      for (const entry of entries) pending.set(entry.preview.handle, entry);
      return Object.freeze(entries.map(entry => entry.preview));
    },
    prepareAlternateSchemaProbe(role, unsupported, scope) {
      const prior = fallback.get(unsupported);
      const held = authority(role, scope);
      const time = dispatchTime(state, receipts);
      if (!prior || !held || !equalAuthority(prior, held) || !(time < prior.expiresAt)
        || matchingProof(role, scope)?.mode === 'json_schema') return null;
      const alternate = prepare(held, 'structured_output', 'json_object', time + A7_LIMITS.request.wallTimeMs);
      if (!isCurrent(held)) return null;
      fallback.delete(unsupported);
      pending.set(alternate.preview.handle, alternate);
      return alternate.preview;
    },
    async runApprovedProbe(handle, approvedDigest, scope) {
      const entry = pending.get(handle);
      const requested = captureScope(scope);
      if (!entry || !requested || key(entry.scope) !== key(requested)) throw new Error('probe_refused');
      if (entry.preview.sha256 !== approvedDigest) return outcome(entry, 'refused');
      pending.delete(handle);
      if (!isCurrent(entry) || !(dispatchTime(state, receipts) < entry.expiresAt)) return outcome(entry, 'refused');
      if (entry.probeKind === 'decision_choice') return runDecision(entry);
      if (entry.mode === 'json_object' && matchingProof(entry.role, entry.scope)?.mode === 'json_schema') {
        return outcome(entry, 'refused');
      }

      const { role, expiresAt, probeKind, request } = entry;
      const common = {
        kind: 'probe' as const, probeKind, role, expiresAt, sha256: entry.preview.sha256, maxOutputTokens: request.turn.maxOutputTokens,
      };
      let binding: ProbeReceipt;
      if (entry.scope.app === 'workbench') {
        binding = { ...common, scope: entry.scope };
      } else {
        const { acknowledgementId } = entry;
        if (acknowledgementId === null) return outcome(entry, 'refused');
        binding = { ...common, scope: entry.scope, acknowledgementId };
      }
      let reply: GatewayReply;
      try {
        const receipt = receipts.mint(binding, request.bytes);
        reply = await dispatch(receipt.handle, state);
      } catch {
        return outcome(entry, 'refused');
      }
      if (!isCurrent(entry) || !(dispatchTime(state, receipts) < expiresAt)) return outcome(entry, 'refused');
      if (verifiedReply(probeKind, reply)) {
        const scopeId = key(entry.scope);
        const previous = matchingProof(role, entry.scope);
        const mode = probeKind === 'structured_output' && previous?.mode !== 'json_schema' ? entry.mode : previous?.mode ?? null;
        verified.set(scopeId, {
          scope: entry.scope, role, acknowledgementId: entry.acknowledgementId,
          tool: probeKind === 'tool_call' || previous?.tool === true,
          mode,
        });
        return outcome(entry, 'ok');
      }
      if (probeKind === 'structured_output' && entry.mode === 'json_schema'
        && reply.kind !== 'ok' && reply.code === 'unsupported_schema') {
        const result = outcome(entry, 'unsupported_schema');
        fallback.set(result, entry);
        return result;
      }
      return outcome(entry, reply.kind === 'refused' ? 'refused' : 'failed');
    },
    capabilityFor(role, scope) { return matchingProof(role, scope)?.mode ?? null; },
    toolReady(role, scope) { return matchingProof(role, scope)?.tool === true; },
  });
}
