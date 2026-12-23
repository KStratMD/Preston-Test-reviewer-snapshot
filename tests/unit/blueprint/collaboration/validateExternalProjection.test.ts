import { runInNewContext } from 'node:vm';
import { validateExternalProjection } from '../../../../src/blueprint/collaboration/validateExternalProjection';
import { snapshotProjection } from '../../../../src/blueprint/collaboration/projectionSnapshot';
import * as p2 from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { sentinelEngagement, SENTINELS } from '../engagement/packages/sentinels';

const alias = (id: number) => 'x-' + id.toString(16).padStart(12, '0');

function project(doc = emptyEngagement()) {
  const { baseline } = freeze(doc, { newId: prefix => prefix + '_' + hex(1900), now: () => T0 });
  return p2.projectBaseline({ ...baseline, externalRef: alias(50000) }, 'external_review');
}

function review() {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance.value = '  0.01 \t';
  doc.decisions[0].selectedValue = 'Keep these synthetic terms';
  doc.decisions[0].decidedAt = 'bounded text date';
  doc.delivery.milestones.push({
    id: 'mil_' + hex(1), status: 'active', shareable: true, externalAlias: alias(40), title: 'Review',
  });
  return project(doc);
}

function expectAdmitted(model: p2.ProjectedPackageModel) {
  const result = validateExternalProjection(model);
  if (!result.ok) throw new Error('Expected admission');
  expect(result.value).toEqual(model);
  expect(result.digest).toBe(p2.audienceProjectionDigest(model));
  return result;
}

const refusal = { ok: false };

describe('external review projection intake', () => {
  it('validates both real P2 profiles and hashes the same detached value it returns', () => {
    const model = review();
    const blank = project();
    expect(blank.profile).toBe('business_only');
    expect(model.profile).toBe('integration_design');
    expect(expectAdmitted(blank).digest).toBe('5efe5b1218a072713bc6de0b72a85387b460dc4e18193214ec01c19b2565d4ed');
    const digest = jest.spyOn(p2, 'audienceProjectionDigest');
    try {
      const result = validateExternalProjection(model);
      if (!result.ok) throw new Error('Expected external fixture admission');
      expect(digest).toHaveBeenCalledTimes(1);
      expect(digest.mock.calls[0][0]).toBe(result.value);
      expect(result.digest).toBe(p2.audienceProjectionDigest(model));
      expect(result.digest).toBe('d23e4d9d38ff187c9532232de00599967f7c48f3787ecb62f21617a9071ed88c');
      expect(result.value).toEqual(model);
      for (const marker of Object.values(SENTINELS)) expect(JSON.stringify(result.value)).not.toContain(marker);
      model.acceptanceCriteria[0].tolerance.value = 'changed after admission';
      expect(result.value.acceptanceCriteria[0].tolerance.value).toBe('  0.01 \t');
      expect(result.value.decisions[0].decidedAt).toBe('bounded text date');
    } finally {
      digest.mockRestore();
    }
  });

  it('converts a digest failure to the fixed refusal', () => {
    const input = review();
    const digest = jest.spyOn(p2, 'audienceProjectionDigest').mockImplementationOnce(() => {
      throw new Error('synthetic diagnostic');
    });
    try {
      expect(validateExternalProjection(input)).toStrictEqual(refusal);
      expect(digest).toHaveBeenCalledTimes(1);
    } finally {
      digest.mockRestore();
    }
  });

  it('admits null-prototype records at the root and within a real P2 projection', () => {
    const model = review();
    Object.setPrototypeOf(model, null);
    Object.setPrototypeOf(model.acceptanceCriteria[0].tolerance, null);
    expectAdmitted(model);
  });

  it('refuses foreign-realm records and arrays even when their serialized model is identical', () => {
    const local = review();
    const foreign: p2.ProjectedPackageModel = runInNewContext('JSON.parse(serialized)', { serialized: JSON.stringify(local) });
    expect(JSON.stringify(foreign)).toBe(JSON.stringify(local));
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
    expect(Object.getPrototypeOf(foreign.gaps)).not.toBe(Array.prototype);
    expect(validateExternalProjection(foreign)).toStrictEqual(refusal);
    expect(validateExternalProjection({ ...local, gaps: foreign.gaps })).toStrictEqual(refusal);
    expectAdmitted(local);
  });

  it.each(['PROJECTION_VERSION', 'TEMPLATE_VERSION'] as const)('refuses drift in P2 %s before computing a digest', key => {
    const model = review();
    const versions: Record<typeof key, number> = p2;
    const version = jest.replaceProperty(versions, key, 2);
    const digest = jest.spyOn(p2, 'audienceProjectionDigest');
    try {
      expect(validateExternalProjection(model)).toStrictEqual(refusal);
      expect(digest).not.toHaveBeenCalled();
    } finally {
      digest.mockRestore();
      version.restore();
    }
    expectAdmitted(model);
  });

  const invalidChanges: [string, (model: p2.ProjectedPackageModel) => void][] = [
    ['extra root field', m => { Object.assign(m, { projectionVersion: 1 }); }],
    ['internal audience', m => { m.audience = 'internal_full'; }],
    ['unknown profile', m => { Object.assign(m, { profile: 'unknown' }); }],
    ['internal baseline ID', m => { m.baselineRef = 'bl_00000001'; }],
    ['missing baseline alias', m => { Reflect.deleteProperty(m, 'baselineRef'); }],
    ['missing outcome alias', m => { Reflect.deleteProperty(m.outcomes[0], 'ref'); }],
    ['missing link source', m => { Reflect.deleteProperty(m.links[0], 'from'); }],
    ['missing link destination', m => { Reflect.deleteProperty(m.links[0], 'to'); }],
    ['extra milestone field', m => { Object.assign(m.milestones[0], { target: 'synthetic' }); }],
    ['extra tolerance field', m => { Object.assign(m.acceptanceCriteria[0].tolerance, { note: 'synthetic' }); }],
    ['blank tolerance value', m => { m.acceptanceCriteria[0].tolerance.value = ' \t '; }],
    ['missing required tolerance flag', m => { Reflect.deleteProperty(m.acceptanceCriteria[0].tolerance, 'required'); }],
    ['unknown requirement kind', m => { Object.assign(m.requirements[0], { kind: 'unknown' }); }],
    ['wrong link kind', m => { Object.assign(m.links[0], { kind: 'tested_by' }); }],
    ['missing criterion target', m => { m.acceptanceCriteria[0].deliverableRefs = [alias(90000)]; }],
    ['empty criterion references', m => { m.acceptanceCriteria[0].deliverableRefs = []; }],
    ['duplicate criterion references', m => { m.acceptanceCriteria[0].deliverableRefs = Array(2).fill(m.deliverables[0].ref); }],
  ];
  it.each(invalidChanges)('refuses %s without changing the model', (_name, edit) => {
    const model = review();
    edit(model);
    const before = JSON.stringify(model);
    // P2's digest can identify these documents even though intake must refuse them.
    expect(p2.audienceProjectionDigest(model)).toMatch(/^[a-f0-9]{64}$/);
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
    expect(JSON.stringify(model)).toBe(before);
  });

  it.each(['requirements', 'outcomes', 'inclusions', 'exclusions', 'deliverables',
    'milestones', 'acceptanceCriteria', 'decisions'] as const)('refuses duplicate aliases in %s', collection => {
    const model = review();
    const rows: { ref: string }[] = model[collection];
    expect(rows).toHaveLength(1);
    rows.push({ ...rows[0] });
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
  });

  it.each(['satisfied_by', 'delivers'] as const)('requires typed, existing endpoints on %s', kind => {
    const model = review();
    expect(model.links.map(link => link.kind).sort()).toEqual(['delivers', 'satisfied_by']);
    const link = model.links.find(row => row.kind === kind);
    if (!link) throw new Error('Missing P2 fixture link');
    const wrongSource = kind === 'satisfied_by' ? model.inclusions[0].ref : model.requirements[0].ref;
    for (const replacement of [
      { ...link, from: wrongSource }, { ...link, to: model.outcomes[0].ref },
      { ...link, from: alias(90000) }, { ...link, to: alias(90000) },
    ]) {
      const changed = { ...model, links: model.links.map(row => row === link ? replacement : row) };
      expect(validateExternalProjection(changed)).toStrictEqual(refusal);
    }
  });

  it('preserves omission of optional fields from a real P2 review', () => {
    const doc = sentinelEngagement();
    delete doc.delivery.acceptanceCriteria[0].deliverableId;
    const model = project(doc);
    const result = expectAdmitted(model);
    for (const projected of [model, result.value]) {
      expect(Object.hasOwn(projected.decisions[0], 'selectedValue')).toBe(false);
      expect(Object.hasOwn(projected.acceptanceCriteria[0], 'deliverableRefs')).toBe(false);
    }
  });

  it('admits P2 multi-target alias order and refuses to reorder an unsorted review', () => {
    const doc = sentinelEngagement();
    const first = doc.delivery.deliverables[0];
    first.externalAlias = alias(80);
    const second = { ...first, id: 'del_' + hex(2), externalAlias: alias(50) };
    doc.delivery.deliverables.push(second);
    const criterion = doc.delivery.acceptanceCriteria[0];
    expect(criterion.deliverableId).toBe(first.id);
    doc.links.push({ id: 'link_' + hex(99), kind: 'accepts',
      from: { type: 'acceptance_criterion', id: criterion.id }, to: { type: 'deliverable', id: second.id } });
    // P2 projectVerifiedBaseline in src/blueprint/engagement/packages/projection.ts
    // combines the direct ID with accepts-link IDs, deduplicates the aliases and sorts them.
    const model = project(doc);
    const targets = model.acceptanceCriteria[0].deliverableRefs;
    expect(targets).toEqual([alias(50), alias(80)]);
    expectAdmitted(model);
    model.acceptanceCriteria[0].deliverableRefs = [alias(80), alias(50)];
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
    expect(model.acceptanceCriteria[0].deliverableRefs).toEqual([alias(80), alias(50)]);
  });

  it.each([undefined, 0, -0, 1, NaN, Infinity, 1n, null, () => 0, new Date(T0), Symbol('synthetic')])(
    'refuses a non-text title (%p)', title => {
      expect(validateExternalProjection({ ...project(), title })).toStrictEqual(refusal);
    },
  );

  it('refuses sparse arrays, non-plain prototypes, hidden and symbol fields, cycles, and over-depth input', () => {
    const model = review();
    const tolerance = model.acceptanceCriteria[0].tolerance;
    const cyclic = { ...model };
    Object.assign(cyclic, { title: cyclic });
    let deep: unknown = model.title;
    for (let i = 0; i < 33; i++) deep = { child: deep };
    for (const input of [
      { ...model, gaps: new Array(1) }, Object.assign(Object.create({ custom: true }), model),
      { ...model, title: deep }, cyclic,
    ]) expect(validateExternalProjection(input)).toStrictEqual(refusal);
    for (const key of ['hidden', Symbol('extra')]) {
      Object.defineProperty(tolerance, key, { value: 'private', configurable: true, enumerable: typeof key === 'symbol' });
      const before = Object.getOwnPropertyDescriptor(tolerance, key);
      expect(validateExternalProjection(model)).toStrictEqual(refusal);
      expect(Object.getOwnPropertyDescriptor(tolerance, key)).toEqual(before);
      Reflect.deleteProperty(tolerance, key);
    }
  });

  it('refuses object and array accessors and proxies without invoking fixture callbacks', () => {
    const getter = jest.fn(() => 'synthetic');
    const model = review();
    Object.defineProperty(model.acceptanceCriteria[0].tolerance, 'value', { get: getter, enumerable: true });
    const gaps = ['synthetic'];
    Object.defineProperty(gaps, 0, { get: getter, enumerable: true });
    const ownKeys = jest.fn(() => []);
    const getPrototypeOf = jest.fn(() => null);
    for (const input of [model, { ...project(), gaps }, { ...project(), gaps: new Proxy([], { ownKeys, getPrototypeOf }) }]) {
      expect(validateExternalProjection(input)).toStrictEqual(refusal);
    }
    expect(getter).not.toHaveBeenCalled();
    expect(ownKeys).not.toHaveBeenCalled();
    expect(getPrototypeOf).not.toHaveBeenCalled();
  });
});

function manyCriteria(count: number, addOutcome: boolean) {
  const doc = emptyEngagement();
  const deliverableId = 'del_' + hex(4200);
  doc.delivery.deliverables.push({
    id: deliverableId, status: 'active', shareable: true, externalAlias: alias(20000), title: 'Target', responsibleRole: 'reviewer',
  });
  for (let i = 0; i < count; i++) {
    doc.delivery.acceptanceCriteria.push({
      id: 'ac_' + hex(4400 + i), status: 'active', shareable: true, externalAlias: alias(5000 + i),
      statement: 'Synthetic criterion', deliverableId, tolerance: { required: false },
    });
  }
  if (addOutcome) doc.scope.outcomes.push({
    id: 'out_' + hex(29), status: 'active', shareable: true, externalAlias: alias(29), statement: 'Synthetic outcome',
  });
  return project(doc);
}

describe('external review projection resource bounds', () => {
  it('charges the full byte cost of a reused subtree during the snapshot', () => {
    const group = Array(50).fill('€'.repeat(19000));
    expect(snapshotProjection([group], 15)).toEqual([group]);
    expect(() => snapshotProjection([group, group], 15)).toThrow();
  });

  it('charges the height of a previously visited object at its new depth', () => {
    const shared = { leaf: 'end' };
    let chain: object = shared;
    for (let depth = 0; depth < 30; depth++) chain = { child: chain };
    const at32 = { shallow: shared, deep: chain };
    expect(snapshotProjection(at32, 15)).toEqual(at32);
    expect(() => snapshotProjection({ shallow: shared, deep: { child: chain } }, 15)).toThrow();
  });

  it('counts every occurrence of shared references alongside root entries and gaps', () => {
    // 999 criteria + 999 references + 1 deliverable + 1 outcome.
    const model = manyCriteria(999, true);
    expectAdmitted(model);
    const shared = [model.deliverables[0].ref];
    for (const criterion of model.acceptanceCriteria) criterion.deliverableRefs = shared;
    expectAdmitted(model);
    model.gaps.push('one extra entry');
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
    expect(model.acceptanceCriteria.every(criterion => criterion.deliverableRefs === shared)).toBe(true);
  });

  it('refuses a real P2 model with 2,001 aggregate entries', () => {
    const over = manyCriteria(1000, false);
    const before = JSON.stringify(over);
    expect(validateExternalProjection(over)).toStrictEqual(refusal);
    expect(JSON.stringify(over)).toBe(before);
  });

  it('enforces the per-array bound at 2,000 entries', () => {
    const model = project();
    model.gaps = Array(2000).fill('gap');
    expectAdmitted(model);
    model.gaps.push('gap');
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
  });

  it('measures string length in UTF-16 code units', () => {
    const model = project();
    model.title = '🟦'.repeat(10000);
    expectAdmitted(model);
    model.title += 'a';
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
  });

  it('measures compact UTF-8 including punctuation and escaped unpaired surrogates at the 5 MiB boundary', () => {
    const model = project();
    model.title = 'quoted " line\nbreak and an unpaired surrogate \ud800';
    const limit = 5 * 1024 * 1024;
    const chunk = '€'.repeat(19000);
    let remaining = limit - Buffer.byteLength(JSON.stringify(model));
    while (remaining > 59000) {
      remaining -= Buffer.byteLength(JSON.stringify(chunk)) + (model.gaps.length ? 1 : 0);
      model.gaps.push(chunk);
    }
    remaining -= 3; // Two quotes and the comma before the final gap.
    model.gaps.push('€'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3));
    expect(Buffer.byteLength(JSON.stringify(model))).toBe(limit);
    expectAdmitted(model);
    model.gaps[model.gaps.length - 1] += 'a';
    expect(Buffer.byteLength(JSON.stringify(model))).toBe(limit + 1);
    expect(validateExternalProjection(model)).toStrictEqual(refusal);
  });
});
