import isEqual from 'lodash/isEqual';
import { BlueprintSpecSchema, type BlueprintSpec } from './schema/blueprintSpec';
import { validateMappingSet } from '../domain/mapping/MappingContract';
import { TransformationKernel } from '../domain/mapping/TransformationKernel';
import { silentTransformationLogger, type TransformationLogger } from '../domain/mapping/TransformationLogger';
import { ApproverRegistrySchema, type ApproverRegistry, type Attestation } from './approvals';
import { isVerified } from './attestations';
import { contentHash } from './v1ContentHash';
export { contentHash } from './v1ContentHash';

export interface BlueprintValidation {
  ok: boolean; issues: string[]; executable: boolean; reasons: string[]; hash?: string;
}
export async function validateBlueprint(input: unknown, opts: {
  attestations?: unknown; registry?: ApproverRegistry;
  engine?: Pick<TransformationKernel, 'transformRecord'>; logger?: TransformationLogger;
} = {}): Promise<BlueprintValidation> {
  const parsed = BlueprintSpecSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`), executable: false, reasons: ['schema invalid'] };
  const spec = parsed.data; const issues: string[] = [];
  for (const collection of ['systems', 'objects', 'mappings', 'integrationPaths', 'goals', 'backlog', 'risks', 'blockers', 'outcomes', 'exceptions'] as const) {
    const ids = new Set<string>();
    for (const entry of spec[collection]) {
      if (ids.has(entry.id)) issues.push(`${collection}: duplicate id ${entry.id}`);
      ids.add(entry.id);
    }
  }
  const systemIds = new Set(spec.systems.map(s => s.id));
  const objectIds = new Set(spec.objects.map(o => o.id));
  const owned = new Set(spec.ownership.map(o => o.entity));
  for (const o of spec.objects) if (!systemIds.has(o.system)) issues.push(`object ${o.id} references unknown system ${o.system}`);
  for (const p of spec.integrationPaths) for (const s of [p.from, p.to]) if (!systemIds.has(s)) issues.push(`path ${p.id} references unknown system ${s}`);
  spec.ownership.forEach((o, i) => {
    if (!objectIds.has(o.entity)) issues.push(`ownership[${i}]: unknown object ${o.entity}`);
    for (const id of [o.owner, ...o.consumers, ...o.fieldOverrides.map(f => f.owner)]) {
      if (!systemIds.has(id)) issues.push(`ownership[${i}]: unknown system ${id}`);
    }
  });
  spec.adapterRequirements.forEach((a, i) => { if (!systemIds.has(a.system)) issues.push(`adapterRequirements[${i}]: unknown system ${a.system}`); });
  for (const m of spec.mappings) {
    for (const o of [m.sourceObject, m.targetObject]) if (!objectIds.has(o)) issues.push(`mapping ${m.id} references unknown object ${o}`);
    if (!owned.has(m.targetObject)) issues.push(`mapping ${m.id}: no ownership rule for target object ${m.targetObject}`);
    issues.push(...validateMappingSet(m.fieldMappings).issues.map(i => `mapping ${m.id}: ${i}`));
  }
  if (issues.length) return { ok: false, issues, executable: false, reasons: ['structural or contract issues'] };
  const hash = contentHash(spec); const reasons: string[] = [];
  if (spec.metadata.evidenceLevel === 'discovery') reasons.push('evidence level is discovery');
  for (const s of spec.systems) if (s.evidenceLevel < 2) reasons.push(`system ${s.id} evidence rung ${s.evidenceLevel} is below 2`);
  if (spec.blockers.length) reasons.push(`${spec.blockers.length} unresolved blocker(s)`);
  const registry = opts.registry ? ApproverRegistrySchema.parse(opts.registry) : { approvers: [] };
  const distinct = new Map<string, Attestation>();
  if (!isVerified(opts.attestations)) reasons.push('attestations not verified against GitHub');
  else for (const a of opts.attestations.items) {
    const entry = registry.approvers.find(p => p.id === a.approver && p.active);
    if (a.hash !== hash || !entry || !entry.roles.includes(a.role) || !spec.approvals.roles.includes(a.role)) continue;
    distinct.set(a.approver, a);
  }
  if (distinct.size < spec.approvals.requiredApprovers) reasons.push(`requires ${spec.approvals.requiredApprovers} distinct verified attestation(s), found ${distinct.size}`);
  const engine = opts.engine ?? new TransformationKernel(opts.logger ?? silentTransformationLogger);
  for (const m of spec.mappings) for (const g of m.goldenCases) {
    try {
      const out = await engine.transformRecord(g.input, m.fieldMappings, []);
      if ('error' in g.expected) reasons.push(`golden case ${m.id}/${g.name}: expected error ${g.expected.error} but transformation succeeded`);
      else if (!isEqual(out, g.expected.fields)) reasons.push(`golden case ${m.id}/${g.name}: output mismatch ${JSON.stringify(out)} != ${JSON.stringify(g.expected.fields)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!('error' in g.expected) || !msg.includes(g.expected.error)) reasons.push(`golden case ${m.id}/${g.name}: unexpected failure ${msg}`);
    }
  }
  return { ok: true, issues: [], executable: reasons.length === 0, reasons, hash };
}
