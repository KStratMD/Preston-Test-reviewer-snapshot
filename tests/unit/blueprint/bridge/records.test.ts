import { RecordSchema, RefusalResponseSchema, REFUSAL_CODES } from '../../../../src/blueprint/bridge/contracts';
import { sealRecord } from '../../../../src/blueprint/bridge/records';
import { preparedContent, H, chain } from './recordFixtures';
import { deps } from './deps';
const resource = { identity: 'cfg', version: '1' }; const grant = { id: 'grant-1', digest: H };
it('keeps identity refusals byte-fixed and requires a head only for admitted conflicts', () => {
 for (const code of ['run_not_admitted', 'live_adapter_not_admitted', 'bounds_exceeded']) {
  expect(RefusalResponseSchema.safeParse({ status: 'refused', code }).success).toBe(true);
  expect(RefusalResponseSchema.safeParse({ status: 'refused', code, headDigest: H }).success).toBe(false);
 }
 expect(RefusalResponseSchema.safeParse({ status: 'refused', code: 'head_conflict' }).success).toBe(false);
 expect(RefusalResponseSchema.safeParse({ status: 'refused', code: 'head_conflict', headDigest: H }).success).toBe(true);
});
it('strictly seals prepared, bound and reviewed with deterministic common fields', () => { for (const r of chain()) expect(RecordSchema.parse(JSON.parse(JSON.stringify(r)))).toEqual(r); });
it('bounds optional cleanup intent reason without rewriting original records', () => {
 const prepared = chain()[0];
 const fields = { kind: 'attempt', command: 'deactivate', runId: prepared.runId, actor: prepared.actor, adapter: prepared.adapter,
  evidenceClass: 'synthetic', operationKey: H, requestDigest: H, expectedHead: H, resource, fenceRef: 'fence',
  grant: null as null, priorState: 'staged', intent: { mode: 'manual_single_run', reason: 'Synthetic cleanup' } };
 expect(RecordSchema.parse(sealRecord(fields, prepared, deps()))).toMatchObject({ intent: { reason: 'Synthetic cleanup' } });
 expect(() => sealRecord({ ...fields, intent: { ...fields.intent, reason: 'x'.repeat(257) } }, prepared, deps())).toThrow('bounds_exceeded');
});
it.each([
 { kind: 'attempt', command: 'stage', operationKey: H, requestDigest: H, expectedHead: H, resource, fenceRef: 'fence', grant, priorState: 'reviewed', intent: { mode: 'manual_single_run' } },
 { kind: 'attempt_outcome', operationKey: H, attemptDigest: H, fenceRef: 'fence', class: 'unknown', resultingState: 'indeterminate', dispatchStatus: 'revoked' },
 { kind: 'staged', attemptDigest: H, operationKey: H, grant, resource, active: false },
 { kind: 'activated', attemptDigest: H, operationKey: H, grant, resource, revalidation: { ok: true }, admittedOperations: ['create'], mode: 'manual_single_run' },
 { kind: 'observed', runRef: 'run_00000001', environmentLabel: 'synthetic', configurationVersionRef: '1', counts: { succeeded: 0, failed: 0, unknown: 0 }, coverageGaps: ['zero_observations'], lifecycleStatus: 'active', stale: false, payloadPolicy: 'refs_only' },
 { kind: 'reconciled', operationKey: H, attemptDigest: H, outcomeDigest: H, fenceRef: 'fence', inspection: 'unknown', resultingState: 'indeterminate' },
 { kind: 'deactivated', attemptDigest: H, operationKey: H, resource, active: false, reason: 'offline stop' },
 { kind: 'withdrawn', reason: 'offline stop' },
 { kind: 'refused', command: 'review', code: 'invalid_transition', details: ['prepared'], state: 'prepared' },
])('round trips strict $kind record', fields => { const { kind: _kind, ...common } = preparedContent(); const record = sealRecord({ runId: common.runId, actor: common.actor, adapter: common.adapter, evidenceClass: common.evidenceClass, ...fields }, chain()[0], deps()); expect(RecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(record); });
it.each([{ extra: true }, { tenantRef: 'x'.repeat(257) }, { descriptor: { ...preparedContent().descriptor, fieldMappings: Array(101).fill(preparedContent().descriptor.fieldMappings[0]) } }])('rejects unknown fields and bounds %j', patch => { expect(() => sealRecord({ ...preparedContent(), ...patch }, null, deps())).toThrow('bounds_exceeded'); });
it('pins complete refusal vocabulary and forbids response-only chained refusals', () => { expect(REFUSAL_CODES).toContain('head_conflict'); const p = chain()[0]; for (const code of ['head_conflict', 'run_not_admitted', 'live_adapter_not_admitted', 'bounds_exceeded']) expect(() => sealRecord({ runId: p.runId, actor: p.actor, adapter: p.adapter, evidenceClass: 'synthetic', kind: 'refused', command: 'review', code, state: 'prepared', details: [] }, p, deps())).toThrow(); });
