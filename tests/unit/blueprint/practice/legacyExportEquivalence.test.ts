import { createHash } from 'node:crypto';
import { revisionContentDigest } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { projectToV1 } from '../../../../src/blueprint/engagement/interchange/v1Projection';
import { exportBlueprint } from '../../../../src/blueprint/export/exportBlueprint';
import { BlueprintExportSchema } from '../../../../src/blueprint/export/exportSchema';
import { BlueprintSpecSchema } from '../../../../src/blueprint/schema/blueprintSpec';
import { validateBlueprint } from '../../../../src/blueprint/validate';
import { contentHash } from '../../../../src/blueprint/v1ContentHash';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { Author, correct, deps, emptyEvidence, T_L } from './curriculumAuthoring';
import { importOriginalV1, solveDScenario } from './curriculumFixtures';

jest.setTimeout(60000);

const lessons = ['d-scope-delivery', 'd-import', 'd-capstone-discovery', 'd-capstone-technical', 'd-capstone-combined'] as const;
const names = ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md'] as const;
type Artifact = typeof names[number];
type Doc = EngagementDocument;
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const alias = (record: { id: string; legacy?: { alias: string } }) => record.legacy?.alias ?? record.id;
const plain = (value: string) => value.replace(/&#(\d+);/g, (_entity, code: string) => String.fromCodePoint(Number(code)));

/** An explicit test-authored continuation, NOT an automatic conversion of business records.
 * The D business lessons omit technical design; K2/K3 intentionally omit v1 metadata.
 * Use ordinary authoring to declare the missing v1 data consciously, as Q2 permits.
 * Supplemental controls, units, fixture names and day estimates are synthetic declarations,
 * not inferred facts, tested outcomes, runtime lesson steps or execution authorization.
 */
function declareLegacyRoute(final: Doc): Doc {
  const a = new Author(structuredClone(final), deps(0xec000001, T_L));
  const original = importOriginalV1();
  if (!a.doc.technical.systems.length) {
    for (const system of original.systems) a.add('system', {
      role: system.role, vendor: system.vendor, authModel: system.authModel, evidenceRung: system.evidenceLevel,
    }, system.id);
  }
  const v1 = structuredClone(a.doc.technical.v1);
  const active = <T extends { status: string }>(records: T[]) => records.filter(r => r.status === 'active');
  const acceptance = active(final.delivery.acceptanceCriteria).map(c => c.statement);
  v1.metadata = { ...original.metadata, id: `legacy-${final.engagementId}`, name: final.context.title };
  v1.goals = active(final.scope.outcomes).map(o => ({ id: o.id, statement: o.statement, successCriteria: acceptance.length ? acceptance : original.goals[0].successCriteria, measurable: true }));
  if (!v1.goals.length) v1.goals = original.goals;
  v1.approvals = { separationOfDuties: true, requiredApprovers: 2, roles: ['finance_lead', 'integration_architect'] };
  v1.dlp = { posture: 'autoRedact', allowPII: false, sensitiveFields: ['synthetic.customer.email'] };
  v1.testPlan = {
    fixtureSets: ['synthetic-legacy-export-fixtures'],
    goldenRecords: active(final.technical.mappings).flatMap(m => m.goldenCases.map(g => `${alias(m)}/${g.name}`)),
    acceptance: acceptance.length ? acceptance : original.testPlan.acceptance,
    tolerances: { amountMinorUnits: 1 }, // explicit synthetic declaration, never a guessed business tolerance
  };
  if (!v1.testPlan.goldenRecords.length) v1.testPlan.goldenRecords = ['synthetic-scope-review-canon'];
  v1.backlog = active(final.delivery.deliverables).map(d => ({ id: d.id, title: d.title, phase: 'discovery', estimateDays: 2 }));
  if (!v1.backlog.length) v1.backlog = [{ id: 'synthetic-import-review', title: 'Review repaired import and its golden canon', phase: 'discovery', estimateDays: 2 }];
  v1.outcomes = v1.goals.map(g => ({ id: g.id, unit: g.statement, verification: 'Synthetic fixture review by finance lead', attributionRule: 'Design evidence only; no executed correction attributed' }));
  v1.exclusions = active(final.scope.exclusions).map(e => e.statement);
  v1.openQuestions = ['Which reviewer will confirm the synthetic evidence?'];
  v1.proposalInputs = { phases: ['discovery', 'prototype'], pricingPlaceholder: 'Deferred pending scope review', sowSections: ['scope', 'gates', 'exclusions'] };
  a.edit({ op: 'set_technical_fields', patch: {
    v1,
    architecture: final.technical.architecture.summary ? final.technical.architecture : { summary: 'Synthetic legacy export review only', diagramText: 'graph LR; review-->proposal' },
  } });
  return a.doc;
}

function changeV1(doc: Doc, change: (v1: Doc['technical']['v1']) => void): Doc {
  const v1 = structuredClone(doc.technical.v1); change(v1);
  const a = new Author(doc, deps(0xed000001, T_L));
  a.edit({ op: 'set_technical_fields', patch: { v1 } });
  return a.doc;
}

async function exportDocument(doc: Doc) {
  const projection = projectToV1(doc);
  if (!projection.ok) throw new Error(JSON.stringify(projection.unsupported));
  // Same real validation, empty attestations and local verification shape as exportBlueprint.test.ts.
  const validation = await validateBlueprint(projection.spec);
  expect(validation.ok).toBe(true);
  expect(validation.executable).toBe(false);
  expect(validation.hash).toBe(projection.hash);
  const verification = { contentHash: projection.hash, headSha: 'local', reviewStateHash: null, registryHash: sha('{}'), derivedAt: T_L };
  const artifacts = exportBlueprint(projection.spec, validation, [], verification, null, { exportedAt: T_L });
  return { projection, artifacts, envelope: BlueprintExportSchema.parse(JSON.parse(artifacts['blueprint.export.json'])) };
}

function inspect(name: Artifact, out: Awaited<ReturnType<typeof exportDocument>>, doc: Doc) {
  const { envelope, artifacts, projection } = out; const spec = projection.spec;
  // Compare semantic text even when Markdown metacharacters in record IDs are escaped.
  const text = plain(artifacts[name]);
  const v1 = doc.technical.v1;
  switch (name) {
    case 'blueprint.export.json':
      expect(BlueprintSpecSchema.parse(envelope.spec)).toEqual(spec);
      expect(Object.keys(envelope.spec).sort()).toEqual(Object.keys(BlueprintSpecSchema.shape).sort());
      expect(envelope).toMatchObject({ exportSchemaVersion: 1, exportedAt: T_L, source: null, attestations: [], validation: { executable: false, hash: contentHash(spec) }, verification: { contentHash: contentHash(spec), reviewStateHash: null } });
      expect(spec).toMatchObject({ metadata: v1.metadata, goals: v1.goals, backlog: v1.backlog, outcomes: v1.outcomes, approvals: v1.approvals, dlp: v1.dlp, testPlan: v1.testPlan, proposalInputs: v1.proposalInputs });
      for (const system of doc.technical.systems.filter(s => s.status === 'active')) {
        expect(spec.systems).toContainEqual(expect.objectContaining({ id: alias(system), role: system.role, vendor: system.vendor, authModel: system.authModel, evidenceLevel: system.evidenceRung }));
      }
      for (const transport of doc.technical.transports.filter(t => t.status === 'active')) {
        expect(spec.integrationPaths).toContainEqual(expect.objectContaining({ id: alias(transport), owner: transport.owner, squireRole: transport.squireRole }));
      }
      for (const mapping of doc.technical.mappings.filter(m => m.status === 'active')) {
        expect(spec.mappings).toContainEqual(expect.objectContaining({ id: alias(mapping), fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }));
      }
      break;
    case 'proposal.md':
      for (const goal of v1.goals) {
        expect(text).toContain(goal.statement);
        for (const criterion of goal.successCriteria) expect(text).toContain(criterion);
      }
      for (const outcome of v1.outcomes) for (const value of [outcome.unit, outcome.verification, outcome.attributionRule]) expect(text).toContain(value);
      for (const value of [...v1.proposalInputs!.phases, v1.proposalInputs!.pricingPlaceholder, ...v1.exclusions, ...v1.openQuestions, doc.technical.architecture.summary]) expect(text).toContain(value);
      for (const risk of doc.scope.risks.filter(r => r.status === 'active')) for (const value of [risk.statement, risk.severity, risk.mitigation!]) expect(text).toContain(value);
      for (const system of spec.systems) expect(text).toContain(`| ${system.id} | ${system.role} | ${system.vendor} |`);
      for (const transport of spec.integrationPaths) expect(text).toContain(`| ${transport.id} | ${transport.from} | ${transport.to} | ${transport.owner} | ${transport.squireRole} |`);
      for (const owner of spec.ownership) expect(text).toContain(`| ${owner.entity} | ${owner.owner} | ${owner.consumers.join(', ')} | ${owner.conflictPolicy} |`);
      for (const exception of spec.exceptions) expect(text).toContain(`| ${exception.type} | ${exception.severity} | ${exception.disposition} | ${exception.description} |`);
      expect(text).toContain(doc.technical.architecture.diagramText);
      expect(text).toContain('Required distinct approvers: 2. Roles: finance_lead, integration_architect. Separation of duties: true.');
      expect(text).toContain('## Executable: no');
      break;
    case 'backlog.md':
      expect(v1.backlog.length).toBeGreaterThan(0);
      for (const item of v1.backlog) expect(text).toContain(`| ${item.id} | ${item.phase} | ${item.title} | ${item.estimateDays} |`);
      break;
    case 'control-matrix.md':
      expect(text).toContain('| Separation of duties | true |');
      expect(text).toContain('| Required approvers | 2 |');
      expect(text).toContain('| Approver roles | finance_lead, integration_architect |');
      expect(text).toContain('| DLP posture | autoRedact |');
      expect(text).toContain('| Allow PII | false |');
      expect(text).toContain('| Sensitive fields | synthetic.customer.email |');
      // Evidence review/attribution responsibilities remain in the companion proposal/envelope.
      expect(artifacts['proposal.md']).toContain('Synthetic fixture review by finance lead');
      expect(envelope.spec.approvals).toEqual(v1.approvals);
      break;
    case 'test-plan.md':
      for (const value of [...v1.testPlan.fixtureSets, ...v1.testPlan.goldenRecords, ...v1.testPlan.acceptance]) expect(text).toContain(value);
      expect(text).toContain('Amount tolerance (minor units): 1');
      expect(envelope.spec.testPlan).toEqual(v1.testPlan);
      break;
  }
}

describe.each(lessons)('legacy v1 continuation of solved %s', id => {
  let final: Doc; let document: Doc;
  beforeAll(async () => { final = (await solveDScenario(id)).final.document; document = declareLegacyRoute(final); });

  it.each(names)('P: %s preserves its source declarations', async name => {
    const before = structuredClone(document); const out = await exportDocument(document);
    inspect(name, out, document);
    expect(document).toEqual(before); // export never accepts, approves or edits the engagement
    expect(document.history).toEqual(final.history);
  });

  it.each(names)('N: %s cannot invent missing source declarations', async name => {
    const complete = await exportDocument(document);
    const missing = changeV1(document, v1 => {
      switch (name) {
        case 'blueprint.export.json': delete v1.metadata.id; break;
        case 'proposal.md': v1.outcomes = []; break;
        case 'backlog.md': v1.backlog = []; break;
        case 'control-matrix.md': delete v1.approvals; break;
        case 'test-plan.md': v1.testPlan.fixtureSets = []; v1.testPlan.goldenRecords = []; break;
      }
    });
    if (name === 'blueprint.export.json' || name === 'control-matrix.md') {
      expect(projectToV1(missing)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: name === 'blueprint.export.json' ? 'metadata.id' : 'approvals' })]) });
      expect(projectToV1(missing)).not.toHaveProperty('spec');
    } else {
      const out = await exportDocument(missing);
      expect(out.artifacts[name]).not.toBe(complete.artifacts[name]);
      if (name === 'proposal.md') {
        expect(out.envelope.spec.outcomes).toEqual([]);
        expect(out.artifacts[name]).not.toContain(document.technical.v1.outcomes[0].verification);
      } else if (name === 'backlog.md') {
        expect(out.envelope.spec.backlog).toEqual([]);
        for (const item of document.technical.v1.backlog) expect(plain(out.artifacts[name])).not.toContain(item.title);
      } else {
        expect(out.envelope.spec.testPlan).toMatchObject({ fixtureSets: [], goldenRecords: [] });
        for (const value of [...document.technical.v1.testPlan.fixtureSets, ...document.technical.v1.testPlan.goldenRecords]) expect(plain(out.artifacts[name])).not.toContain(value);
      }
    }
  });

  it.each(names)('N: %s stale bytes differ from the current digest and revision', async name => {
    const old = await exportDocument(document); const revision = document.revision.number; const digest = revisionContentDigest(document);
    const changed = changeV1(document, v1 => {
      switch (name) {
        case 'blueprint.export.json': v1.metadata.version = '2.0.0'; break;
        case 'proposal.md': v1.outcomes[0].verification = 'Changed evidence review responsibility'; break;
        case 'backlog.md': v1.backlog[0].title = 'Changed delivery work item'; break;
        case 'control-matrix.md': v1.approvals!.requiredApprovers = 3; break;
        case 'test-plan.md': v1.testPlan.acceptance.push('Changed acceptance declaration'); break;
      }
    });
    const current = await exportDocument(changed);
    expect(changed.revision.number).toBeGreaterThan(revision);
    expect(revisionContentDigest(changed)).not.toBe(digest);
    expect(current.projection.hash).not.toBe(old.envelope.validation.hash);
    expect(current.projection.hash).not.toBe(old.envelope.verification.contentHash);
    expect(current.artifacts[name]).not.toBe(old.artifacts[name]);
    expect(sha(current.artifacts[name])).not.toBe(sha(old.artifacts[name]));
    // Business-only edits are outside v1: the document revision/digest must ALSO be checked.
    const a = new Author(document, deps(0xee000001, T_L));
    a.edit({ op: 'set_context', patch: { purpose: 'Changed after export' } });
    expect(projectToV1(a.doc)).toMatchObject({ ok: true, hash: old.projection.hash });
    expect(a.doc.revision.number).toBeGreaterThan(revision);
    expect(revisionContentDigest(a.doc)).not.toBe(digest);
    // This is comparison evidence, not a new production freshness gate for downloaded Markdown.
  });

  it('L-exports: produces and inspects exactly five inert artifacts without granting lesson credit or execution', async () => {
    const out = await exportDocument(document);
    expect(Object.keys(out.artifacts).sort()).toEqual([...names].sort());
    for (const name of names) { expect(out.artifacts[name].length).toBeGreaterThan(0); inspect(name, out, document); }
    expect(out.envelope.validation.reasons).toContain('attestations not verified against GitHub');
    const forged = structuredClone(out.envelope); forged.validation.executable = true;
    expect(BlueprintExportSchema.safeParse(forged).success).toBe(false);
    const { scenario } = await solveDScenario(id);
    const task = scenario.tasks.find(t => t.kind === 'artifact');
    if (!task) throw new Error('expected an artifact task');
    expect((await assessTask(scenario, scenario.startDocument, task.id, correct(scenario, task.id), emptyEvidence())).passed).toBe(false);
  });
});

it.each(lessons)('unextended %s final document honestly exposes its v1 export boundary', async id => {
  const { final } = await solveDScenario(id); const projection = projectToV1(final.document);
  if (id === 'd-import') {
    if (!projection.ok) throw new Error(JSON.stringify(projection.unsupported));
    const out = await exportDocument(final.document);
    expect(out.envelope.spec.backlog).toEqual([]);
    expect(out.envelope.spec.outcomes).toEqual([]);
  } else {
    expect(projection).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'metadata.id' })]) });
  }
});
