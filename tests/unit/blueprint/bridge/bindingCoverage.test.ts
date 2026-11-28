import { createBridgeCoordinator, createInertAdapter, verifyRunChain } from '../../../../src/blueprint/bridge';
import { BindingResultSchema } from '../../../../src/blueprint/bridge/ports';
import { deps } from './deps';
import { binder, released, setup, world } from './o2Fixture';
import { prepareInput, readyEngagement } from './readyEngagement';

it.each(['same-system', 'same-entity-name'])('keeps distinct resolved entities separate with %s', async kind => {
 const seed = world();
 const descriptor = structuredClone(setup().prepared.record.descriptor);
 if (kind === 'same-system') {
  seed.systems![0].entities.push(seed.systems![1].entities[0]);
  seed.systems!.pop();
  descriptor.targetSystemRef = descriptor.sourceSystemRef;
 } else {
  seed.systems![1].entities[0].ref = seed.systems![0].entities[0].ref;
  descriptor.targetEntity = descriptor.sourceEntity;
 }
 const result = await createInertAdapter(seed).resolveBinding({ tenantRef: 'synthetic-tenant', descriptor });
 expect(result).toMatchObject({ status: 'resolved', binding: { ownershipCoverage: [
  { operation: 'read_order', policyRef: 'policy-source' },
  { operation: 'write_salesorder', policyRef: 'policy-target' },
 ] } });
});

it.each([1, 100])('binds the same resolved entity once with %i operations', async count => {
 const fixture = readyEngagement('internal_full', doc => {
  doc.technical.objects[1].systemId = doc.technical.objects[0].systemId;
  doc.technical.objects[1].apiObject = doc.technical.objects[0].apiObject;
 });
 const seed = world();
 seed.systems![0].entities[0].operations = Array.from({ length: count }, (_, i) => `operation_${i}`);
 const adapter = createInertAdapter(seed);
 const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps(), killSwitch: released });
 const prepared = owner.prepare(prepareInput(fixture));
 if (prepared.status !== 'advanced') throw Error('prepare fixture');
 const result = await owner.bind({ runId: prepared.record.runId, expectedHead: prepared.current.headDigest, actor: binder, document: fixture.document });
 expect(result).toMatchObject({ status: 'advanced', record: { kind: 'bound' } });
 if (result.status !== 'advanced' || result.record.kind !== 'bound') throw Error('expected bound');
 expect(result.record.ownershipCoverage).toHaveLength(count);
 expect(new Set(result.record.ownershipCoverage.map(entry => entry.operation)).size).toBe(count);
 expect(verifyRunChain(result.current.records)).toMatchObject({ ok: true });
});

it.each([50, 51])('handles distinct entities with %i operations each within the binding contract', async count => {
 const seed = world();
 seed.systems!.forEach((system, index) => {
  system.entities[0].operations = Array.from({ length: count }, (_, i) => `operation_${index}_${i}`);
 });
 const fixture = setup({ seed });
 const resolution = await fixture.adapter.resolveBinding({ tenantRef: 'synthetic-tenant', descriptor: fixture.prepared.record.descriptor });
 expect(BindingResultSchema.safeParse(resolution).success).toBe(true);
 const result = await fixture.owner.bind(fixture.request);
 if (count === 50) {
  expect(result).toMatchObject({ status: 'advanced', record: { kind: 'bound' } });
  if (result.status !== 'advanced' || result.record.kind !== 'bound') throw Error('expected bound');
  expect(result.record.ownershipCoverage).toHaveLength(100);
  expect(verifyRunChain(result.current.records)).toMatchObject({ ok: true });
 } else {
  expect(resolution).toEqual({ status: 'unresolved' });
  expect(result).toMatchObject({ status: 'refused', code: 'binding_unresolved', current: { state: 'prepared' } });
 }
});
