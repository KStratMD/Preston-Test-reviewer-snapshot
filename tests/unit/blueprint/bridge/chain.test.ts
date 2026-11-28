import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { verifyRunChain } from '../../../../src/blueprint/bridge/records';
import { chain, rehash, H } from './recordFixtures';
import { sealRecord } from '../../../../src/blueprint/bridge/records';
import { deps } from './deps';
function lifecycle() {
 const records = chain(); const d = deps(); let n = 0;
 const append = (fields: object) => { const last = records[records.length - 1]; const record = sealRecord({ runId: last.runId, actor: last.actor, adapter: last.adapter, evidenceClass: 'synthetic', ...fields }, last, { ...d, newId: () => 'lifecycle_' + ++n }); records.push(record); return record; };
 const resource = { identity: 'cfg', version: '1' };
 const attempt = (command: 'stage' | 'activate' | 'deactivate', priorState: 'reviewed' | 'staged' | 'active') => append({ kind: 'attempt', command, priorState, operationKey: String(n + 1).repeat(64).slice(0, 64), requestDigest: H, expectedHead: records[records.length - 1].digest, resource, fenceRef: 'fence-' + n, grant: command === 'deactivate' ? null : { id: 'grant-' + n, digest: (n + 1).toString(16).padStart(64, '0') }, intent: command === 'activate' ? { mode: 'manual_single_run', admittedOperations: ['create'] } : { mode: 'manual_single_run' } });
 const first = attempt('stage', 'reviewed'); if (first.kind !== 'attempt') throw Error('attempt');
 const revoked = append({ kind: 'attempt_outcome', operationKey: first.operationKey, attemptDigest: first.digest, fenceRef: first.fenceRef, class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
 append({ kind: 'reconciled', operationKey: first.operationKey, attemptDigest: first.digest, outcomeDigest: revoked.digest, fenceRef: first.fenceRef, inspection: 'no_effect', resultingState: 'reviewed' });
 const stage = attempt('stage', 'reviewed'); if (stage.kind !== 'attempt') throw Error('attempt');
 append({ kind: 'staged', attemptDigest: stage.digest, operationKey: stage.operationKey, resource, grant: stage.grant, active: false });
 const activation = attempt('activate', 'staged'); if (activation.kind !== 'attempt') throw Error('attempt');
 append({ kind: 'activated', attemptDigest: activation.digest, operationKey: activation.operationKey, resource, grant: activation.grant, revalidation: { ok: true }, admittedOperations: ['create'], mode: 'manual_single_run' });
 const observe = (lifecycleStatus: 'active' | 'deactivated') => append({ kind: 'observed', runRef: first.runId, environmentLabel: 'synthetic', configurationVersionRef: '1', counts: { succeeded: 1, failed: 0, unknown: 0 }, coverageGaps: [], lifecycleStatus, stale: false, payloadPolicy: 'refs_only' });
 observe('active'); const stop = attempt('deactivate', 'active'); if (stop.kind !== 'attempt') throw Error('attempt');
 append({ kind: 'deactivated', attemptDigest: stop.digest, operationKey: stop.operationKey, resource, active: false, reason: 'offline stop' }); observe('deactivated');
 return records;
}
it('checks a legal all-kind effect/recovery chain and evidence after deactivation', () => { expect(verifyRunChain(lifecycle())).toMatchObject({ ok: true }); });
it.each([
 { admittedOperations: ['update'] },
 { admittedOperations: ['create', 'update'] },
])('rejects a fully rehashed activated result that differs from its attempt $admittedOperations', ({ admittedOperations }) => {
 const records = lifecycle();
 const activatedIndex = records.findIndex(r => r.kind === 'activated');
 if (activatedIndex < 0) throw Error('fixture');
 records.splice(activatedIndex + 1);
 expect(verifyRunChain(rehash(records))).toMatchObject({ ok: true, errors: [] }); // The bound fixture covers create.
 const activated = records[activatedIndex];
 if (!activated || activated.kind !== 'activated') throw Error('fixture');
 activated.admittedOperations = admittedOperations;
 expect(verifyRunChain(rehash(records)).errors).toEqual(['ownership']);
});
it.each(['activate', 'deactivate'] as const)('rejects a rehashed %s targeting a different staged resource', command => {
 const records = lifecycle();
 const attempt = records.find(r => r.kind === 'attempt' && r.command === command);
 const result = records.find(r => r.kind === (command === 'activate' ? 'activated' : 'deactivated'));
 if (!attempt || attempt.kind !== 'attempt' || !result || (result.kind !== 'activated' && result.kind !== 'deactivated')) throw Error('fixture');
 attempt.resource = { identity: 'other-config', version: '1' }; result.resource = { ...attempt.resource };
 expect(verifyRunChain(rehash(records)).ok).toBe(false);
});
it.each(['fence', 'grant', 'coverage'])('checks fully rehashed lifecycle %s semantics', semantic => {
 const records = lifecycle();
 if (semantic === 'fence' && records[5].kind === 'reconciled') records[5].fenceRef = 'unmatched';
 if (semantic === 'grant' && records[6].kind === 'attempt' && records[8].kind === 'attempt') records[8].grant = records[6].grant;
 if (semantic === 'coverage' && records[10].kind === 'observed') { records[10].counts.succeeded = 0; }
 expect(verifyRunChain(rehash(records)).errors).toContain(semantic);
});
const predecessors = ['stage', 'activate', 'deactivate_active', 'deactivate_staged'] as const;
function outcomePrefix(predecessor: typeof predecessors[number]) {
 const records = lifecycle(); const command = predecessor.startsWith('deactivate') ? 'deactivate' : predecessor;
 if (predecessor === 'deactivate_staged') {
  records.splice(8); const last = records[records.length - 1];
  records.push(sealRecord({ kind: 'attempt', runId: last.runId, actor: last.actor, adapter: last.adapter, evidenceClass: 'synthetic', command, operationKey: H, requestDigest: H, expectedHead: last.digest, resource: { identity: 'cfg', version: '1' }, fenceRef: 'staged-stop', grant: null, priorState: 'staged', intent: { mode: 'manual_single_run' } }, last, { ...deps(), newId: () => 'matrix_attempt' }));
 } else { records.splice(records.findIndex(r => r.kind === 'attempt' && r.command === command) + 1); }
 const attempt = records[records.length - 1]; if (attempt.kind !== 'attempt') throw Error('attempt');
 const append = (fields: object) => { const last = records[records.length - 1]; const record = sealRecord({ runId: attempt.runId, actor: attempt.actor, adapter: attempt.adapter, evidenceClass: 'synthetic', ...fields }, last, { ...deps(), newId: () => 'matrix_' + records.length }); records.push(record); return record; };
 const outcome = (fields: object) => append({ kind: 'attempt_outcome', operationKey: attempt.operationKey, attemptDigest: attempt.digest, fenceRef: attempt.fenceRef, ...fields });
 const target = attempt.command === 'stage' ? 'staged' : attempt.command === 'activate' ? 'active' : 'deactivated';
 return { records, attempt, append, outcome, target };
}
it.each(['confirmed', 'reconciled'] as const)('checks ownership at activation intent before %s effect', path => {
 const c = outcomePrefix('activate');
 if (path === 'confirmed') c.outcome({ class: 'confirmed', resultingState: 'active', dispatchStatus: 'completed' });
 else { const revoked = c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' }); c.append({ kind: 'reconciled', operationKey: c.attempt.operationKey, attemptDigest: c.attempt.digest, outcomeDigest: revoked.digest, fenceRef: c.attempt.fenceRef, inspection: 'effect', resultingState: 'active' }); }
 expect(verifyRunChain(c.records).ok).toBe(true);
 (c.attempt.intent as { mode: 'manual_single_run'; admittedOperations?: string[] }).admittedOperations = ['update'];
 expect(verifyRunChain(rehash(c.records)).errors).toContain('ownership');
});
it('requires activation operations in the attempt', () => {
 const missing = outcomePrefix('activate');
 delete (missing.attempt.intent as { admittedOperations?: string[] }).admittedOperations;
 expect(verifyRunChain(rehash(missing.records)).errors).toContain('ownership');
});
it.each(['stage', 'deactivate_active', 'deactivate_staged'] as const)('rejects operations on a %s attempt', predecessor => {
 const misplaced = outcomePrefix(predecessor);
 expect(verifyRunChain(misplaced.records)).toMatchObject({ ok: true, errors: [] });
 misplaced.attempt.intent.admittedOperations = ['create'];
 expect(verifyRunChain(rehash(misplaced.records)).errors).toEqual(['ownership']);
});
it('rejects conflicting duplicate coverage for an admitted operation', () => {
 const c = outcomePrefix('activate'); const bound = c.records.find(r => r.kind === 'bound');
 if (!bound || bound.kind !== 'bound') throw Error('fixture');
 bound.ownershipCoverage.push({ operation: 'create', policyRef: 'conflicting-policy' });
 const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage } = bound;
 bound.bindingDigest = digestCanonical({ tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage });
 expect(verifyRunChain(rehash(c.records)).errors).toContain('ownership');
});
it('rejects duplicate operations in an activation intent', () => {
 const c = outcomePrefix('activate');
 (c.attempt.intent as { admittedOperations?: string[] }).admittedOperations = ['create', 'create'];
 expect(verifyRunChain(rehash(c.records)).errors).toContain('ownership');
});
it('accepts two uniquely covered operations and requires result order to match the sealed intent', () => {
 const records = lifecycle(); const bound = records.find(r => r.kind === 'bound');
 const attempt = records.find(r => r.kind === 'attempt' && r.command === 'activate');
 const activated = records.find(r => r.kind === 'activated');
 if (!bound || bound.kind !== 'bound' || !attempt || attempt.kind !== 'attempt' || !activated || activated.kind !== 'activated') throw Error('fixture');
 bound.ownershipCoverage.push({ operation: 'update', policyRef: 'own-update' });
 const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage } = bound;
 bound.bindingDigest = digestCanonical({ tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage });
 attempt.intent.admittedOperations = ['create', 'update']; activated.admittedOperations = ['create', 'update'];
 expect(verifyRunChain(rehash(records))).toMatchObject({ ok: true, errors: [] });
 const rehashedActivated = records.find(r => r.kind === 'activated'); if (!rehashedActivated || rehashedActivated.kind !== 'activated') throw Error('fixture');
 rehashedActivated.admittedOperations = ['update', 'create'];
 expect(verifyRunChain(rehash(records)).errors).toEqual(['ownership']);
});
it('rejects an activated result that changes its covered activation intent', () => {
 const records = lifecycle(); const bound = records.find(r => r.kind === 'bound');
 const activated = records.find(r => r.kind === 'activated');
 if (!bound || bound.kind !== 'bound' || !activated || activated.kind !== 'activated') throw Error('fixture');
 bound.ownershipCoverage.push({ operation: 'update', policyRef: 'own-update' });
 const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage } = bound;
 bound.bindingDigest = digestCanonical({ tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage });
 activated.admittedOperations = ['update'];
 expect(verifyRunChain(rehash(records)).errors).toContain('ownership');
});
it('rejects an operation key reused after revoked no-effect recovery', () => {
 const c = outcomePrefix('stage'); const revoked = c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
 c.append({ kind: 'reconciled', operationKey: c.attempt.operationKey, attemptDigest: c.attempt.digest, outcomeDigest: revoked.digest, fenceRef: c.attempt.fenceRef, inspection: 'no_effect', resultingState: 'reviewed' });
 c.append({ kind: 'attempt', command: 'stage', priorState: 'reviewed', operationKey: c.attempt.operationKey, requestDigest: H, expectedHead: c.records[c.records.length - 1].digest, resource: c.attempt.resource, fenceRef: 'new-fence', grant: { id: 'new-grant', digest: 'e'.repeat(64) }, intent: { mode: 'manual_single_run' } });
 expect(verifyRunChain(c.records).ok).toBe(false);
});
it('returns an invalid result rather than throwing for noncanonical optional fields', () => {
 const records = chain(); const first = records[0]; if (first.kind !== 'prepared') throw Error('fixture');
 (first.descriptor.fieldMappings[0].transform as unknown as Record<string, unknown>).configType = undefined;
 expect(() => verifyRunChain(records)).not.toThrow();
 expect(verifyRunChain(records).ok).toBe(false);
});
it('permits activation of the resource established by reconciled stage effect', () => {
 const c = outcomePrefix('stage');
 const revoked = c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
 c.append({ kind: 'reconciled', operationKey: c.attempt.operationKey, attemptDigest: c.attempt.digest, outcomeDigest: revoked.digest, fenceRef: c.attempt.fenceRef, inspection: 'effect', resultingState: 'staged' });
 c.append({ kind: 'attempt', command: 'activate', priorState: 'staged', operationKey: 'f'.repeat(64), requestDigest: H, expectedHead: c.records[c.records.length - 1].digest, resource: c.attempt.resource, fenceRef: 'activation-fence', grant: { id: 'activation-grant', digest: 'e'.repeat(64) }, intent: { mode: 'manual_single_run', admittedOperations: ['create'] } });
 expect(verifyRunChain(c.records).ok).toBe(true);
});
it('rejects a staged result that changes the confirmed attempt resource', () => {
 const c = outcomePrefix('stage');
 c.outcome({ class: 'confirmed', resultingState: 'staged', dispatchStatus: 'completed' });
 c.append({ kind: 'staged', attemptDigest: c.attempt.digest, operationKey: c.attempt.operationKey, resource: { identity: 'different', version: '1' }, grant: c.attempt.grant, active: false });
 expect(verifyRunChain(c.records).errors).toContain('reference');
});
it.each(predecessors)('%s no_effect outcome cannot jump state or replace recorded reconciliation', predecessor => {
 for (const resultingState of ['active', 'indeterminate', 'reviewed', 'staged', 'deactivated'] as const) {
  const c = outcomePrefix(predecessor); expect(verifyRunChain(c.records).ok).toBe(true);
  c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
  c.outcome({ class: 'no_effect', resultingState, dispatchStatus: 'completed', inspectionRef: 'caller-claimed-inspection' });
  expect(verifyRunChain(rehash(c.records)).errors).toContain('fence');
  if (resultingState !== c.attempt.priorState) expect(verifyRunChain(c.records).errors).toContain('transition');
 }
});
it.each(predecessors)('%s validates outcome state and dispatch combinations', predecessor => {
 for (const dispatchStatus of ['pending', 'completed', 'revoked'] as const) {
  const unknown = outcomePrefix(predecessor); unknown.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus }); expect(verifyRunChain(unknown.records).ok).toBe(true);
  const badUnknown = outcomePrefix(predecessor); badUnknown.outcome({ class: 'unknown', resultingState: badUnknown.target, dispatchStatus }); expect(verifyRunChain(badUnknown.records).errors).toContain('transition');
  const confirmed = outcomePrefix(predecessor); confirmed.outcome({ class: 'confirmed', resultingState: confirmed.target, dispatchStatus });
  expect(verifyRunChain(confirmed.records).ok).toBe(dispatchStatus === 'completed');
  const badConfirmed = outcomePrefix(predecessor); badConfirmed.outcome({ class: 'confirmed', resultingState: badConfirmed.attempt.priorState, dispatchStatus }); expect(verifyRunChain(badConfirmed.records).errors).toContain('transition');
 }
 const late = outcomePrefix(predecessor); late.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' }); late.outcome({ class: 'confirmed', resultingState: late.target, dispatchStatus: 'completed' }); expect(verifyRunChain(late.records).errors).toContain('fence');
});
it.each(predecessors)('%s preserves explicit post-fence recovery and repeated unknown inspection', predecessor => {
 for (const inspection of ['unknown', 'effect', 'no_effect'] as const) {
  const c = outcomePrefix(predecessor); const revoked = c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
  const fields = { kind: 'reconciled', operationKey: c.attempt.operationKey, attemptDigest: c.attempt.digest, outcomeDigest: revoked.digest, fenceRef: c.attempt.fenceRef, inspection, resultingState: inspection === 'unknown' ? 'indeterminate' : inspection === 'effect' ? c.target : c.attempt.priorState };
  c.append(fields); if (inspection === 'unknown') c.append(fields);
  expect(verifyRunChain(c.records)).toMatchObject({ ok: true });
 }
});
it.each(predecessors)('%s permits no_effect annotation only after matching recovery without rewinding later work', predecessor => {
 const c = outcomePrefix(predecessor); const revoked = c.outcome({ class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' });
 c.append({ kind: 'reconciled', operationKey: c.attempt.operationKey, attemptDigest: c.attempt.digest, outcomeDigest: revoked.digest, fenceRef: c.attempt.fenceRef, inspection: 'no_effect', resultingState: c.attempt.priorState });
 const recovery = structuredClone(c.records);
 const annotation = { class: 'no_effect', resultingState: c.attempt.priorState, dispatchStatus: 'completed', inspectionRef: 'bounded-inspection-reference' };
 c.outcome(annotation); expect(verifyRunChain(c.records).ok).toBe(true);
 for (const patch of [{ dispatchStatus: 'pending' }, { dispatchStatus: 'revoked' }, { inspectionRef: undefined as string | undefined }, { resultingState: c.target }]) {
  c.records.splice(0, c.records.length, ...structuredClone(recovery)); const fields = { ...annotation, ...patch }; if (fields.inspectionRef === undefined) delete fields.inspectionRef;
  c.outcome(fields); expect(verifyRunChain(c.records).ok).toBe(false);
 }
 c.records.splice(0, c.records.length, ...structuredClone(recovery));
 c.append({ kind: 'attempt', command: c.attempt.command, priorState: c.attempt.priorState, operationKey: 'f'.repeat(64), requestDigest: H, expectedHead: c.records[c.records.length - 1].digest, resource: c.attempt.resource, fenceRef: 'successor-fence', grant: c.attempt.command === 'deactivate' ? null : { id: 'successor-grant', digest: 'e'.repeat(64) }, intent: c.attempt.intent });
 expect(verifyRunChain(c.records).ok).toBe(true);
 c.outcome(annotation); expect(verifyRunChain(c.records).errors).toContain('fence');
});
it('verifies internal and independently anchored scope', () => { const c = chain(); expect(verifyRunChain(c)).toEqual({ ok: true, scope: 'internal', errors: [] }); expect(verifyRunChain(c, { runId: c[0].runId, headDigest: c[2].digest, count: 3 }).ok).toBe(true); });
it.each(['altered', 'reorder', 'middle_drop', 'duplicate'])('rejects structural %s', mutation => { const c = chain(); if (mutation === 'altered') c[0].actor.ref = 'altered'; if (mutation === 'reorder') c.reverse(); if (mutation === 'middle_drop') c.splice(1, 1); if (mutation === 'duplicate') c.push(c[2]); expect(verifyRunChain(c)).toMatchObject({ ok: false, scope: 'internal' }); });
it.each(['identity', 'transition', 'reference', 'evidence_class', 'self_review'])('rejects fully rehashed semantic %s', semantic => { const c = chain(); if (semantic === 'identity') c[1].runId = 'run-other'; if (semantic === 'transition') { c.splice(1, 1); } if (semantic === 'reference' && c[2].kind === 'reviewed') c[2].boundDigest = H; if (semantic === 'evidence_class') c[1].evidenceClass = 'observed'; if (semantic === 'self_review') c[2].actor.ref = c[0].actor.ref; const forged = rehash(c); expect(verifyRunChain(forged).errors).toContain(semantic); });
it('detects tail truncation and fully recomputed replacement only with trusted anchor', () => { const c = chain(); const anchor = { runId: c[0].runId, headDigest: c[2].digest, count: 3 }; expect(verifyRunChain(c.slice(0, 2)).ok).toBe(true); expect(verifyRunChain(c.slice(0, 2), anchor).errors).toContain('anchor'); const replacement = structuredClone(c); replacement[0].actor.ref = 'different-preparer'; const forged = rehash(replacement); expect(verifyRunChain(forged).ok).toBe(true); expect(verifyRunChain(forged, anchor).errors).toContain('anchor'); });

it('permits the next attempt after a confirmed stage outcome without a staged record, and still rejects its late result', () => {
 const c = outcomePrefix('stage'); c.outcome({ class: 'confirmed', resultingState: 'staged', dispatchStatus: 'completed' });
 const staged = { kind: 'staged', attemptDigest: c.attempt.digest, operationKey: c.attempt.operationKey, resource: c.attempt.resource, grant: c.attempt.grant, active: false };
 const records = [...c.records];
 c.append({ kind: 'attempt', command: 'activate', priorState: 'staged', operationKey: 'f'.repeat(64), requestDigest: H, expectedHead: c.records[c.records.length - 1].digest, resource: c.attempt.resource, fenceRef: 'activation-fence', grant: { id: 'activation-grant', digest: 'e'.repeat(64) }, intent: { mode: 'manual_single_run', admittedOperations: ['create'] } });
 expect(verifyRunChain(records)).toMatchObject({ ok: true });
 expect(verifyRunChain(c.records)).toMatchObject({ ok: true, errors: [] });
 c.append(staged);
 expect(verifyRunChain(c.records).ok).toBe(false);
});
it('permits deactivation after a confirmed activation outcome without an activated record, and still rejects its late result', () => {
 const c = outcomePrefix('activate'); c.outcome({ class: 'confirmed', resultingState: 'active', dispatchStatus: 'completed' });
 c.append({ kind: 'attempt', command: 'deactivate', priorState: 'active', operationKey: 'd'.repeat(64), requestDigest: H, expectedHead: c.records[c.records.length - 1].digest, resource: c.attempt.resource, fenceRef: 'stop-fence', grant: null, intent: { mode: 'manual_single_run' } });
 expect(verifyRunChain(c.records)).toMatchObject({ ok: true, errors: [] });
 c.append({ kind: 'activated', attemptDigest: c.attempt.digest, operationKey: c.attempt.operationKey, resource: c.attempt.resource, grant: c.attempt.grant, revalidation: { ok: true }, admittedOperations: ['create'], mode: 'manual_single_run' });
 expect(verifyRunChain(c.records).ok).toBe(false);
});
