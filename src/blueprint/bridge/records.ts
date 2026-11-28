import { CanonicalizationError, digestCanonical } from '../engagement/canonical';
import type { AuthoringDeps } from '../engagement/authoring';
import { RecordSchema, AnchorSchema, TRANSITIONS, type BridgeRecord, type Anchor, type RunState } from './contracts';
export function sealRecord(content: unknown, prev: BridgeRecord | null, deps: AuthoringDeps): BridgeRecord {
 if (!content || typeof content !== 'object' || Array.isArray(content)) throw Error('bounds_exceeded');
 const body = { ...content, schemaVersion: 1, recordId: deps.newId('record'), seq: prev ? prev.seq + 1 : 0, prevDigest: prev?.digest ?? null, at: deps.now() };
 try { return RecordSchema.parse({ ...body, digest: digestCanonical(body) }); } catch { throw Error('bounds_exceeded'); }
}
export interface ChainResult { ok: boolean; scope: 'internal' | 'anchored'; errors: string[] }
/** Internal consistency cannot authenticate a tail or replacement without a trusted anchor. */
export function verifyRunChain(input: readonly unknown[], anchor?: Anchor): ChainResult {
 try { return verifyRunChainInternal(input, anchor); }
 catch (error) { if (error instanceof CanonicalizationError) return { ok: false, scope: anchor ? 'anchored' : 'internal', errors: ['canonicalization'] }; throw error; }
}
function verifyRunChainInternal(input: readonly unknown[], anchor?: Anchor): ChainResult {
 const errors = new Set<string>(); const fail = (code: string) => errors.add(code);
 const scope = anchor ? 'anchored' : 'internal';
 const records: BridgeRecord[] = [];
 for (const value of input) { const p = RecordSchema.safeParse(value); if (!p.success) fail('schema'); else records.push(p.data); }
 if (records.length !== input.length || !records.length) return { ok: false, scope, errors: [...errors, ...(!records.length ? ['empty'] : [])] };
 const first = records[0]; const seen = new Map<string, BridgeRecord>(); const ids = new Set<string>(); const grants = new Set<string>(); const operationKeys = new Set<string>();
 let state: RunState = 'prepared'; let prepared: Extract<BridgeRecord, { kind: 'prepared' }> | undefined; let bound: Extract<BridgeRecord, { kind: 'bound' }> | undefined;
 let pending: Extract<BridgeRecord, { kind: 'attempt' }> | undefined;
 let stagedResourceDigest: string | undefined;
 const revoked = new Map<string, Extract<BridgeRecord, { kind: 'attempt_outcome' }>>();
 const noEffects = new Map<string, Extract<BridgeRecord, { kind: 'reconciled' }>>();
 // A confirmed outcome may still be followed by its matching kind record.
 // Null means that record or a conclusive reconciliation already closed it.
 const resolved = new Map<string, 'staged' | 'activated' | 'deactivated' | null>();
 let latestAttemptDigest: string | undefined;
 const reference = (digest: string, kind: BridgeRecord['kind']) => { const r = seen.get(digest); if (!r || r.kind !== kind) { fail('reference'); return undefined; } return r; };
 for (const [i, r] of records.entries()) {
  const { digest, ...body } = r;
  if (digestCanonical(body) !== digest) fail('digest');
  if (r.seq !== i || r.prevDigest !== (i ? records[i - 1].digest : null) || ids.has(r.recordId) || seen.has(r.digest)) fail('links');
  if (r.runId !== first.runId || digestCanonical(r.adapter) !== digestCanonical(first.adapter)) fail('identity'); // semantic identity guard
  if (r.adapter.kind !== 'inert' || r.evidenceClass !== 'synthetic' || r.actor.authentication !== 'operator_recorded') fail('evidence_class'); // offline evidence guard
  if (i === 0 && r.kind !== 'prepared') fail('transition');
  switch (r.kind) {
   case 'prepared':
    if (i !== 0) fail('transition');
    if (digestCanonical(r.descriptor) !== r.descriptorDigest || r.baselineDigest !== r.coveredDigest) fail('reference');
    prepared = r; state = 'prepared'; break;
   case 'bound': {
    if (state !== 'prepared') fail('transition'); // semantic transition guard
    reference(r.preparedDigest, 'prepared');
    if (!prepared || r.tenantRef !== prepared.tenantRef || r.sourceSystemRef !== prepared.descriptor.sourceSystemRef || r.targetSystemRef !== prepared.descriptor.targetSystemRef || r.sourceEntity !== prepared.descriptor.sourceEntity || r.targetEntity !== prepared.descriptor.targetEntity) fail('identity');
    const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage, existingConfigurationRef } = r;
    const binding = { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage, ...(existingConfigurationRef !== undefined ? { existingConfigurationRef } : {}) };
    if (digestCanonical(binding) !== r.bindingDigest) fail('reference');
    bound = r; state = 'bound'; break;
   }
   case 'reviewed':
    if (state !== 'bound') fail('transition'); // semantic transition guard
    reference(r.preparedDigest, 'prepared'); reference(r.boundDigest, 'bound');
    if (!prepared || r.acceptanceId !== prepared.acceptanceId) fail('reference');
    if (r.actor.ref === prepared?.actor.ref || r.actor.ref === bound?.actor.ref) fail('self_review');
    state = 'reviewed'; break;
   case 'attempt': {
    if (TRANSITIONS[r.command]?.[state] !== 'advance' || (pending && !resolved.get(pending.digest))) fail('transition'); // a confirmed outcome frees the slot; its kind record is then late
    if (operationKeys.has(r.operationKey)) fail('reference'); else operationKeys.add(r.operationKey);
    if (r.command !== 'stage' && (!stagedResourceDigest || digestCanonical(r.resource) !== stagedResourceDigest)) fail('reference');
    if (r.expectedHead !== r.prevDigest || r.priorState !== state) fail('reference');
    if (r.command === 'deactivate' ? r.grant !== null : r.grant === null) fail('grant');
    const operations = r.intent.admittedOperations;
    if (r.command !== 'deactivate' && r.intent.reason !== undefined) fail('reason');
    if (r.command === 'activate') {
     if (!operations || new Set(operations).size !== operations.length || !bound || operations.some(operation => bound?.ownershipCoverage.filter(coverage => coverage.operation === operation).length !== 1)) fail('ownership');
    } else if (operations !== undefined) fail('ownership');
    if (r.grant) { if (grants.has(r.grant.id) || grants.has(r.grant.digest)) fail('grant'); grants.add(r.grant.id); grants.add(r.grant.digest); }
    pending = r; latestAttemptDigest = r.digest; state = r.command === 'stage' ? 'staging_pending' : r.command === 'activate' ? 'activation_pending' : 'deactivation_pending'; break;
   }
   case 'attempt_outcome': {
    const attempt = reference(r.attemptDigest, 'attempt');
    if (!attempt || attempt.kind !== 'attempt' || attempt.operationKey !== r.operationKey || attempt.fenceRef !== r.fenceRef) fail('reference');
    // A label is not inspection evidence. Only the explicit revoked→reconciled path
    // can restore prior state; a later no-effect annotation never changes state.
    if (r.class === 'no_effect') {
     const recovery = noEffects.get(r.attemptDigest);
     if (!revoked.has(r.attemptDigest) || !recovery || recovery.operationKey !== r.operationKey || recovery.fenceRef !== r.fenceRef || !r.inspectionRef || r.dispatchStatus !== 'completed' || pending || latestAttemptDigest !== r.attemptDigest || attempt?.kind !== 'attempt' || state !== attempt.priorState) fail('fence');
     if (attempt?.kind === 'attempt' && r.resultingState !== attempt.priorState) fail('transition');
     break;
    }
    if (resolved.has(r.attemptDigest)) { fail('fence'); break; }
    if (pending?.digest !== r.attemptDigest) fail('reference');
    if (revoked.has(r.attemptDigest)) fail('fence');
    if (r.dispatchStatus === 'revoked') { if (r.class !== 'unknown') fail('fence'); revoked.set(r.attemptDigest, r); }
    if (r.class === 'confirmed' && r.dispatchStatus !== 'completed') fail('fence');
    if (r.class === 'unknown' && r.resultingState !== 'indeterminate') fail('transition');
    if (attempt?.kind === 'attempt' && r.class === 'confirmed' && r.resultingState !== (attempt.command === 'stage' ? 'staged' : attempt.command === 'activate' ? 'active' : 'deactivated')) fail('transition');
    if (r.class === 'confirmed' && attempt?.kind === 'attempt' && attempt.command === 'stage') stagedResourceDigest = digestCanonical(attempt.resource);
    state = r.resultingState;
    // Keep pending only to pair the matching kind record, never another outcome.
    if (r.class === 'confirmed' && attempt?.kind === 'attempt') resolved.set(r.attemptDigest, attempt.command === 'stage' ? 'staged' : attempt.command === 'activate' ? 'activated' : 'deactivated');
    break;
   }
   case 'staged': case 'activated': case 'deactivated': {
    const attempt = reference(r.attemptDigest, 'attempt'); const action = r.kind === 'staged' ? 'stage' : r.kind === 'activated' ? 'activate' : 'deactivate';
    if (resolved.has(r.attemptDigest) && resolved.get(r.attemptDigest) !== r.kind) { fail('fence'); break; }
    if (!attempt || attempt.kind !== 'attempt' || pending?.digest !== attempt.digest || attempt.command !== action || r.operationKey !== attempt.operationKey || digestCanonical(r.resource) !== digestCanonical(attempt.resource)) fail('reference');
    if (attempt?.kind === 'attempt' && r.kind !== 'deactivated' && digestCanonical(r.grant) !== digestCanonical(attempt.grant)) fail('grant');
    if (r.kind === 'deactivated' && attempt?.kind === 'attempt' && attempt.intent.reason !== undefined && r.reason !== attempt.intent.reason) fail('reason');
    // Preserve the exact sealed intent sequence in the result, including operation order.
    if (r.kind === 'activated' && (!attempt || attempt.kind !== 'attempt' || !attempt.intent.admittedOperations || digestCanonical(r.admittedOperations) !== digestCanonical(attempt.intent.admittedOperations) || !bound || r.admittedOperations.some(operation => bound?.ownershipCoverage.filter(coverage => coverage.operation === operation).length !== 1))) fail('ownership');
    const target = r.kind === 'staged' ? 'staged' : r.kind === 'activated' ? 'active' : 'deactivated';
    const waiting = r.kind === 'staged' ? 'staging_pending' : r.kind === 'activated' ? 'activation_pending' : 'deactivation_pending';
    if (state !== waiting && state !== target) fail('transition');
    if (revoked.has(r.attemptDigest)) fail('fence');
    if (r.kind === 'staged') stagedResourceDigest = digestCanonical(r.resource);
    state = target; pending = undefined; resolved.set(r.attemptDigest, null); break;
   }
   case 'observed':
    if (TRANSITIONS.observe[state] !== 'evidence' || r.lifecycleStatus !== state) fail('transition');
    if (r.runRef !== r.runId) fail('reference');
    if ((!r.configurationVersionRef && !r.coverageGaps.includes('configuration_version_unknown')) || (Object.values(r.counts).every(n => n === 0) && !r.coverageGaps.includes('zero_observations')) || (['activation_pending', 'deactivation_pending', 'indeterminate'].includes(state) && !r.coverageGaps.includes('uncertain_outcome'))) fail('coverage');
    break;
   case 'reconciled': {
    const attempt = reference(r.attemptDigest, 'attempt'); const outcome = reference(r.outcomeDigest, 'attempt_outcome');
    if (resolved.has(r.attemptDigest)) { fail('fence'); break; }
    if (TRANSITIONS.reconcile[state] !== 'resolve') fail('transition');
    if (!attempt || attempt.kind !== 'attempt' || !outcome || outcome.kind !== 'attempt_outcome' || pending?.digest !== attempt.digest || outcome.attemptDigest !== attempt.digest || outcome.dispatchStatus !== 'revoked' || outcome.fenceRef !== r.fenceRef || attempt.fenceRef !== r.fenceRef || attempt.operationKey !== r.operationKey || revoked.get(attempt.digest)?.digest !== outcome.digest) fail('fence');
    if (attempt?.kind === 'attempt') { const target = r.inspection === 'unknown' ? 'indeterminate' : r.inspection === 'no_effect' ? attempt.priorState : attempt.command === 'stage' ? 'staged' : attempt.command === 'activate' ? 'active' : 'deactivated'; if (r.resultingState !== target) fail('transition'); }
    if (r.inspection === 'effect' && attempt?.kind === 'attempt' && attempt.command === 'stage') stagedResourceDigest = digestCanonical(attempt.resource);
    state = r.resultingState; if (r.inspection !== 'unknown') { pending = undefined; resolved.set(r.attemptDigest, null); }
    if (r.inspection === 'no_effect') noEffects.set(r.attemptDigest, r);
    break;
   }
   case 'withdrawn': if (TRANSITIONS.withdraw[state] !== 'advance' || pending) fail('transition'); state = 'withdrawn'; break;
   case 'refused': if (r.state !== state) fail('transition'); break;
  }
  seen.set(r.digest, r); ids.add(r.recordId);
 }
 if (anchor && (!AnchorSchema.safeParse(anchor).success || anchor.runId !== first.runId || anchor.count !== records.length || anchor.headDigest !== records[records.length - 1].digest)) fail('anchor');
 return { ok: errors.size === 0, scope, errors: [...errors] };
}
