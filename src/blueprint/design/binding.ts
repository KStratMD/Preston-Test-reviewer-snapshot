import { z } from 'zod';
import { FieldPathSchema } from '../../domain/mapping/MappingContract';
import { expressionIdentifiers } from '../../utils/safeExprEval';
import { deepFreeze, type DeepReadonly } from '../discovery/limits';
import { digestCanonical } from '../engagement/canonical';
import type { EngagementDocument } from '../engagement/document';
import { fieldPathSlot, type Catalog, type CatalogObject, type CatalogField } from './catalog';
import { DESIGN_LIMITS } from './limits';

export type CatalogObjectRef = { systemKey: string; objectKey: string };
export type CatalogBindings = Readonly<Record<string, CatalogObjectRef>>;

function resolve(catalog: DeepReadonly<Catalog>, ref: CatalogObjectRef): DeepReadonly<CatalogObject> | undefined {
  return catalog.systems.find(system => system.systemKey === ref.systemKey)?.objects.find(object => object.objectKey === ref.objectKey);
}

export function proposeBindings(doc: EngagementDocument, catalog: DeepReadonly<Catalog>): { objectId: string; candidates: CatalogObjectRef[] }[] {
  return doc.technical.objects.filter(object => object.status === 'active').map(object => ({
    objectId: object.id,
    candidates: object.apiObject?.trim() ? catalog.systems.flatMap(system => system.objects
      .filter(candidate => candidate.apiObject.trim() && candidate.apiObject === object.apiObject)
      .map(candidate => ({ systemKey: system.systemKey, objectKey: candidate.objectKey }))) : [],
  }));
}

const BindingsSchema = z.record(z.string(), z.strictObject({ systemKey: z.string(), objectKey: z.string() }));
export function validateBindings(doc: EngagementDocument, catalog: DeepReadonly<Catalog>, bindings: unknown):
  { ok: true; bindings: CatalogBindings; digest: string } | { ok: false; issues: string[] } {
  // A valid binding can only name a distinct object in this document. Refuse
  // an overfull record before Zod reads its values or builds a second copy.
  if (bindings !== null && typeof bindings === 'object' && !Array.isArray(bindings)) {
    const keys = Object.keys(bindings);
    if (keys.length > doc.technical.objects.length || keys.includes('__proto__')) return { ok: false, issues: ['invalid_bindings'] };
  }
  const parsed = BindingsSchema.safeParse(bindings);
  if (!parsed.success) return { ok: false, issues: ['invalid_bindings'] };
  const objects = new Map(doc.technical.objects.map(object => [object.id, object]));
  const catalogObjects = new Map(catalog.systems.map(system => [system.systemKey, new Set(system.objects.map(object => object.objectKey))]));
  const entries: [string, CatalogObjectRef][] = [];
  const issues: string[] = [];
  for (const [id, ref] of Object.entries(parsed.data)) {
    const object = objects.get(id);
    if (!object) issues.push('unknown_engagement_object');
    else if (object.status === 'retired') continue;
    else if (!catalogObjects.get(ref.systemKey)?.has(ref.objectKey)) issues.push('unknown_catalog_object');
    else entries.push([id, ref]);
  }
  if (issues.length) return { ok: false, issues };
  const clean = deepFreeze(Object.fromEntries(entries));
  return { ok: true, bindings: clean, digest: digestCanonical(clean) };
}

export interface CatalogView {
  catalogDigest: string;
  bindingsDigest: string;
  objectFor(objectId: string): DeepReadonly<CatalogObject> | undefined;
  fieldOf(objectId: string, path: string): DeepReadonly<CatalogField> | undefined;
}

export function createCatalogView(doc: EngagementDocument, catalog: DeepReadonly<Catalog>, catalogDigest: string, bindings: CatalogBindings): CatalogView {
  if (digestCanonical(catalog) !== catalogDigest) throw new Error('catalog_digest_mismatch');
  const checked = validateBindings(doc, catalog, bindings);
  if (!checked.ok) throw new Error('invalid_catalog_bindings');
  const objects = new Map<string, DeepReadonly<CatalogObject>>();
  const fields = new Map<string, Map<string, DeepReadonly<CatalogField>>>();
  for (const [id, ref] of Object.entries(checked.bindings)) {
    const object = resolve(catalog, ref);
    if (!object) continue;
    objects.set(id, object);
    fields.set(id, new Map(object.fields.map(field => [fieldPathSlot(field.path), field])));
  }
  return Object.freeze({
    catalogDigest, bindingsDigest: checked.digest,
    objectFor: (id: string) => objects.get(id),
    fieldOf: (id: string, path: string) => path.length <= DESIGN_LIMITS.catalog.maxPathChars && FieldPathSchema.safeParse(path).success ? fields.get(id)?.get(fieldPathSlot(path)) : undefined,
  });
}

export function fieldHints(doc: EngagementDocument, mappingId: string, view: CatalogView): {
  catalogDigest: string; bindingsDigest: string;
  unmappedSource: string[]; unmappedTarget: string[]; nameCandidates: { source: string; target: string }[];
} {
  const digestBasis = { catalogDigest: view.catalogDigest, bindingsDigest: view.bindingsDigest };
  const empty: ReturnType<typeof fieldHints> = { ...digestBasis, unmappedSource: [], unmappedTarget: [], nameCandidates: [] };
  const mapping = doc.technical.mappings.find(row => row.id === mappingId && row.status === 'active');
  if (!mapping?.sourceObjectId || !mapping.targetObjectId) return empty;
  const source = view.objectFor(mapping.sourceObjectId);
  const target = view.objectFor(mapping.targetObjectId);
  if (!source || !target) return empty;
  const calculationInputs = (expression: string): string[] => {
    // Match the kernel's dedicated parseInt(field) path before generic parsing:
    // its field name may consist entirely of digits.
    const shortcut = expression.match(/^\s*parseInt\(\s*([A-Za-z0-9_]+)\s*\)\s*$/);
    return shortcut ? [shortcut[1]] : expressionIdentifiers(expression);
  };
  const mappedSource = new Set(mapping.fieldMappings.flatMap(row =>
    [row.sourceField, ...(row.transformationType === 'concatenation' ? row.transformationConfig?.fields ?? [] : []),
      ...(row.transformationType === 'calculation' && row.transformationConfig?.expression ? calculationInputs(row.transformationConfig.expression).filter(name => name !== 'VALUE') : [])].map(fieldPathSlot)));
  const mappedTarget = new Set(mapping.fieldMappings.map(row => fieldPathSlot(row.targetField)));
  const unmappedSource = source.fields.filter(field => !mappedSource.has(fieldPathSlot(field.path))).map(field => field.path);
  const unmappedTarget = target.fields.filter(field => !mappedTarget.has(fieldPathSlot(field.path))).map(field => field.path);
  const normalize = (path: string) => path.toLowerCase().replace(/[_\- ]/g, '');
  const targetNames = new Map<string, string[]>();
  for (const target of unmappedTarget) {
    const key = normalize(target), bucket = targetNames.get(key) ?? [];
    bucket.push(target); targetNames.set(key, bucket);
  }
  return { ...digestBasis, unmappedSource, unmappedTarget, nameCandidates: unmappedSource.flatMap(source =>
    (targetNames.get(normalize(source)) ?? []).map(target => ({ source, target }))) };
}
