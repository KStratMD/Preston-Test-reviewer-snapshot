import { z } from 'zod';
import { MAX_STRING_CHARS } from '../engagement/bounds';
import { BaselineRecordSchema, PROFILES } from '../engagement/document';
import { audienceProjectionDigest, PROJECTION_VERSION, TEMPLATE_VERSION } from '../engagement/packages/projection';
import { snapshotProjection } from './projectionSnapshot';

const text = z.string().max(MAX_STRING_CHARS);
const ref = BaselineRecordSchema.shape.externalRef;
const statement = z.strictObject({ ref, statement: text });
const tolerance = z.strictObject({
  required: z.boolean(),
  value: text.refine(value => value.trim().length > 0).optional(),
});
const projection = z.strictObject({
  audience: z.literal('external_review'),
  profile: z.enum(PROFILES),
  baselineRef: ref,
  title: text,
  purpose: text,
  requirements: z.array(z.strictObject({ ref, statement: text, kind: z.enum(['business', 'integration']) })),
  outcomes: z.array(statement),
  inclusions: z.array(statement),
  exclusions: z.array(statement),
  deliverables: z.array(z.strictObject({ ref, title: text, responsibleRole: text })),
  milestones: z.array(z.strictObject({ ref, title: text })),
  acceptanceCriteria: z.array(z.strictObject({
    ref, statement: text, deliverableRefs: z.array(ref).min(1).optional(), tolerance,
  })),
  decisions: z.array(z.strictObject({ ref, statement: text, selectedValue: text.optional(), decidedAt: text })),
  links: z.array(z.strictObject({ kind: z.enum(['satisfied_by', 'delivers']), from: ref, to: ref })),
  gaps: z.array(text),
});
const maxFields = Object.keys(projection.shape).length;
type ExternalProjection = z.infer<typeof projection>;

function aliases(collection: readonly { ref: string }[]): Set<string> {
  const refs = new Set(collection.map(row => row.ref));
  if (refs.size !== collection.length) throw new Error('Invalid projection');
  return refs;
}

function hasValidRelations(value: ExternalProjection): boolean {
  const requirements = aliases(value.requirements);
  const inclusions = aliases(value.inclusions);
  const deliverables = aliases(value.deliverables);
  for (const collection of [value.outcomes, value.exclusions, value.milestones, value.acceptanceCriteria, value.decisions]) {
    aliases(collection);
  }
  for (const criterion of value.acceptanceCriteria) {
    let previous = '';
    for (const target of criterion.deliverableRefs ?? []) {
      if (!deliverables.has(target) || target <= previous) return false;
      previous = target;
    }
  }
  return value.links.every(link => {
    const from = link.kind === 'satisfied_by' ? requirements : inclusions;
    return from.has(link.from) && deliverables.has(link.to);
  });
}

type Result = { ok: true; value: ExternalProjection; digest: string } | { ok: false };
const refusal = Object.freeze({ ok: false } as const);

/**
 * Validates the structure of an already materialized, size- and width-bounded
 * same-realm plain JSON projection. Free text is unclassified. The P2 digest identifies
 * the detached value at return time.
 */
export function validateExternalProjection(input: unknown): Result {
  try {
    if (PROJECTION_VERSION !== 1 || TEMPLATE_VERSION !== 1) return refusal;
    const result = projection.safeParse(snapshotProjection(input, maxFields));
    if (!result.success || !hasValidRelations(result.data)) return refusal;
    return { ok: true, value: result.data, digest: audienceProjectionDigest(result.data) };
  } catch {
    return refusal;
  }
}
