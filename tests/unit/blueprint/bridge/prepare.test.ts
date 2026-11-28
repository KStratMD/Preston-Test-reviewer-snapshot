import { createBridgeCoordinator, createInertAdapter, prepareRun } from '../../../../src/blueprint/bridge';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { coveredDigest } from '../../../../src/blueprint/engagement/baselines';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { readyEngagement, prepareInput, CANARY, PASSTHROUGH } from './readyEngagement';
import { deps } from './deps';
const make = (adapter: unknown = createInertAdapter({})) => createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps() });
it('rejects oversized sparse arrays before document assessment', () => {
 const input = prepareInput(); input.document.technical.objects = new Array(2001);
 expect(make().prepare(input)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
});
it.each([new Map([['value', 'synthetic']]), new Set(['synthetic']), new ArrayBuffer(16)])('rejects non-JSON containers before cloning', value => {
 const input = prepareInput(); (input.document as unknown as Record<string, unknown>).extra = value;
 expect(make().prepare(input)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
});
it.each(['missing', 'pending'])('refuses a %s acceptance disposition', disposition => {
 const input = prepareInput(); const accepted = input.document.history.acceptances[0] as unknown as Record<string, unknown>;
 if (disposition === 'missing') delete accepted.disposition; else accepted.disposition = disposition;
 expect(make().prepare(input)).toEqual({ status: 'refused', code: 'acceptance_not_current' });
});
it('refuses duplicate acceptance IDs with conflicting dispositions', () => {
 const input = prepareInput(); const duplicate = structuredClone(input.document.history.acceptances[0]);
 (duplicate as unknown as Record<string, unknown>).disposition = 'pending';
 input.document.history.acceptances.push(duplicate);
 expect(make().prepare(input)).toEqual({ status: 'refused', code: 'acceptance_not_current' });
});
it('refuses an accessor-backed document without reading or registering it', () => {
 const input = prepareInput(); let reads = 0;
 Object.defineProperty(input, 'document', { enumerable: true, get() { reads++; return {}; } });
 const owner = make();
 expect(owner.prepare(input)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
 expect(reads).toBe(0);
 expect(owner.current('run_fixed')).toBeUndefined();
});
it('refuses a nested accessor before reading it', () => {
 const input = prepareInput(); let reads = 0;
 Object.defineProperty(input.document, 'technical', { enumerable: true, get() { reads++; return {}; } });
 expect(make().prepare(input)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
 expect(reads).toBe(0);
});
it('refuses a proxy-backed document without registering a run', () => {
 const input = prepareInput(); input.document = new Proxy(input.document, {});
 const owner = make();
 expect(owner.prepare(input)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
 expect(owner.current('run_fixed')).toBeUndefined();
});
it.each(['missing_golden', 'stale_check', 'declared_only', 'malformed_lookup'])('retains earlier P2 refusal for %s', variant => {
 const f = readyEngagement(); const m = f.document.technical.mappings[0];
 if (variant === 'missing_golden') m.goldenCases = [];
 if (variant === 'stale_check') f.inputs.technicalChecks![m.id].coveredDesignDigest = '0'.repeat(64);
 if (variant === 'declared_only') m.fieldMappings[0].transformationType = 'expression';
 if (variant === 'malformed_lookup') Object.assign(m.fieldMappings[0], { transformationType: 'lookup', transformationConfig: { lookupTable: '{"A":"B"}' } });
 expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: ['missing_golden', 'malformed_lookup'].includes(variant) ? 'contract_projection_failed' : 'technical_handoff_not_met' });
});
it.each([[], {}])('P2-admitted nonscalar default %j reaches unsupported coverage', defaultValue => {
 const f = readyEngagement('internal_full', doc => { doc.technical.mappings[0].fieldMappings[0].defaultValue = defaultValue; });
 expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: 'unsupported_coverage' });
});
it('checks bounds then trusted brand before malformed document contract', () => {
 const method = jest.fn(); const adapter = { describe: method }; const owner = make(adapter);
 expect(owner.prepare({ ...prepareInput(), document: {} })).toEqual({ status: 'refused', code: 'live_adapter_not_admitted' });
 expect(owner.prepare({ ...prepareInput(), actor: { role: 'x', ref: 'x'.repeat(257), authentication: 'operator_recorded' } })).toEqual({ status: 'refused', code: 'bounds_exceeded' });
 expect(method).not.toHaveBeenCalled();
});
it.each(['internal_full', 'external_review'] as const)('prepares provisional offline %s acceptance with independently recomputed digests', audience => { const f = readyEngagement(audience); const adapter = createInertAdapter({}); const owner = make(adapter); const result = prepareRun(prepareInput(f), adapter, owner); expect(result.status).toBe('advanced'); if (result.status !== 'advanced' || result.record.kind !== 'prepared') throw Error('prepare'); const r = result.record; const contract = projectTechnicalContract(f.document); expect(r).toMatchObject({ coveredDigest: coveredDigest(f.document), baselineDigest: f.document.history.baselines[0].digest, contractDigest: contract.ok ? contract.digest : '', mappingDesignDigest: mappingDesignDigest(f.document.technical.mappings[0]), descriptorDigest: digestCanonical(r.descriptor), acceptanceAudience: audience, acceptanceLabel: 'Recorded acceptance — not authenticated by this application', evidenceClass: 'synthetic', descriptor: { active: false, syncMode: 'manual' } }); expect(JSON.stringify(r)).not.toContain(CANARY); expect(JSON.stringify(r)).not.toContain(PASSTHROUGH); });
it('refuses a self-described inert spy before every adapter method and registration', () => { const method = jest.fn(() => { throw Error('ADAPTER-ERROR-CANARY'); }); const adapter = { describe: method, resolveBinding: method, inspect: method, stageInactive: method, activate: method, deactivate: method, collectObservations: method }; const o = make(adapter); let result: unknown; expect(() => { result = o.prepare(prepareInput()); }).not.toThrow(); expect(result).toEqual({ status: 'refused', code: 'live_adapter_not_admitted' }); expect(method).not.toHaveBeenCalled(); });
it.each(['bounds_exceeded', 'contract_projection_failed', 'technical_handoff_not_met', 'baseline_unverified', 'acceptance_not_current', 'mapping_not_eligible'])('reaches isolated prepare refusal %s without writes', code => { const f = readyEngagement(); const input = prepareInput(f); if (code === 'bounds_exceeded') input.actor = { ...input.actor, ref: 'x'.repeat(257) }; if (code === 'contract_projection_failed') f.document.technical.objects[1].keyFields = []; if (code === 'technical_handoff_not_met') f.document.scope.risks[0].disposition = ''; if (code === 'baseline_unverified') f.document.history.baselines[0].digest = '0'.repeat(64); if (code === 'acceptance_not_current') f.document.history.acceptances[0].audienceDigest = '0'.repeat(64); if (code === 'mapping_not_eligible') input.mappingId = 'missing'; const o = make(); expect(o.prepare(input)).toEqual({ status: 'refused', code }); });
it.each(['conditional', 'rejected', 'awaiting_reconfirmation', 'draft_changed', 'digest_mismatch'])('refuses noncurrent acceptance %s', reason => { const f = readyEngagement(); const a = f.document.history.acceptances[0]; if (reason === 'rejected') a.disposition = 'rejected'; if (reason === 'conditional' || reason === 'awaiting_reconfirmation') { a.disposition = 'accepted_with_conditions'; a.conditions = [{ id: 'cond_00000001', statement: 'follow up', ...(reason === 'awaiting_reconfirmation' ? { disposition: { statement: 'done', decidedAt: '2026-09-15T12:00:00.000Z' } } : {}) }]; } if (reason === 'draft_changed') f.document.context.title += ' changed'; if (reason === 'digest_mismatch') a.audienceDigest = '0'.repeat(64); expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: 'acceptance_not_current' }); });
it('catches unavailable external audience projection without uncaught text', () => { const f = readyEngagement('external_review'); delete f.document.scope.requirements[0].externalAlias; const b = f.document.history.baselines[0]; const covered = b.coveredContent as { scope: typeof f.document.scope }; delete covered.scope.requirements[0].externalAlias; b.digest = digestCanonical(b.coveredContent); expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: 'acceptance_not_current' }); });
it.each(['calculation', 'cardinality'])('P2-admitted %s reaches unsupported coverage', variant => { const f = readyEngagement('internal_full', doc => { const field = doc.technical.mappings[0].fieldMappings[0]; if (variant === 'calculation') Object.assign(field, { transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: '1' } }); else Object.assign(field, { cardinality: { resolution: 'aggregate', operator: 'count' } }); }); expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: 'unsupported_coverage' }); });
it('lookup/default approved literals remain only inside descriptor', () => { const f = readyEngagement('internal_full', doc => { Object.assign(doc.technical.mappings[0].fieldMappings[0], { transformationType: 'lookup', defaultValue: 'APPROVED-OUTER-DEFAULT', transformationConfig: { type: 'lookup', lookupTable: '{"A":"APPROVED-LOOKUP-VALUE"}', defaultValue: 'APPROVED-LOOKUP-DEFAULT', required: true } }); }); const r = make().prepare(prepareInput(f)); if (r.status !== 'advanced' || r.record.kind !== 'prepared') throw Error(JSON.stringify(r)); const { descriptor, ...rest } = r.record; for (const literal of ['APPROVED-OUTER-DEFAULT', 'APPROVED-LOOKUP-VALUE', 'APPROVED-LOOKUP-DEFAULT']) { expect(JSON.stringify(descriptor)).toContain(literal); expect(JSON.stringify(rest)).not.toContain(literal); } });

it('bounds oversized unmapped payload before admission', () => {
 const f = readyEngagement(); f.document.technical.mappings[0].goldenCases[0].input.fields.extra = 'x'.repeat(16385);
 expect(make().prepare(prepareInput(f))).toEqual({ status: 'refused', code: 'bounds_exceeded' });
});
