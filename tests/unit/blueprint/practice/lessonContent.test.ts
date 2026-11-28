import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadCurriculum, curriculumIssues, snapshotSha256 } from '../../../../src/blueprint/practice/curriculum';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { BlueprintSpecSchema } from '../../../../src/blueprint/schema/blueprintSpec';
import { validateBlueprint } from '../../../../src/blueprint/validate';
import { FieldMappingSchema, EXECUTABLE_TRANSFORMATIONS, DECLARED_ONLY_TRANSFORMATIONS } from '../../../../src/domain/mapping/MappingContract';
import { fixture } from '../helpers';

// Working-Branch commit afa279bf3a: these sources were reviewed at an unpublished S4b commit and are byte-identical
// here, so the provenance gate re-pins them to this fetchable commit with unchanged hashes.
const PIN = 'afa279bf3af9f9ae5b5fb52d27d9e1263783c4bb';
const repository = loadScenarioRepository(undefined, { includeD2: true });
const read = () => loadCurriculum(undefined, repository);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const affected: Record<string, string> = { 'd-orientation': 'C1', 'd-discovery': 'D1', 'd-mappings': 'T2', 'd-handoff': 'T3', 'd-maintainer-v1': 'maintainer-v1' };
function labeledList(text: string, label: string): string[] {
  const match = text.match(new RegExp(`${label}: ([^.]+)\\.`));
  expect(match).not.toBeNull();
  return match ? match[1].split(', ') : [];
}

describe('S4b lesson teaching and portable provenance', () => {
  it.each([
    ['d-orientation', ['schemaVersion is the number 1', 'Local validate returns 0', '1 for invalid content', '2 for usage errors', 'Exit 0 does not prove']],
    ['d-discovery', ['measurable true is a declaration', 'records, interval and acceptable result', 'unit, verification method and attribution rule', 'zero missing synthetic invoices at daily close']],
    ['d-mappings', ['source defaultValue', 'transformationConfig.defaultValue', 'a.b and a[b]', 'aggregate', 'select_one', 'does not resolve cardinality']],
    ['d-handoff', ['Exception types:', 'Severities:', 'Dispositions:', 'empty rules array', 'not a write']],
    ['d-maintainer-v1', ['docs/blueprints/**', 'recorded base', 'head as data', 'no consumable envelope', 'stale recorded envelope cannot authorize execution']],
  ] as const)('%s teaches its bounded legacy reference facts', (id, clauses) => {
    const module = read().course.modules.find(entry => entry.id === id);
    if (!module || !('outcomes' in module)) throw new Error(`missing module ${id}`);
    const outcome = module.outcomes.find(entry => entry.outcomeId === affected[id]);
    expect(outcome).toBeDefined();
    const text = outcome ? [outcome.why, outcome.example.body, outcome.variation].join('\n') : '';
    for (const clause of clauses) expect(text).toContain(clause);
  });

  it('teaches and checks the minimum legacy system evidence rung', async () => {
    const minimumRung = 2;
    const orientation = read().course.modules.find(module => module.id === 'd-orientation');
    if (!orientation || !('outcomes' in orientation)) throw new Error('missing orientation lesson');
    const example = orientation.outcomes.find(outcome => outcome.outcomeId === 'C1')?.example.body;
    expect(example).toContain(`every legacy v1 system needs evidence rung ${minimumRung} or higher`);
    expect(example).toContain('valid schema input but blocks execution eligibility');
    expect(example).toContain('Execution permission is decided outside Blueprint');

    const atMinimum = BlueprintSpecSchema.parse(fixture());
    for (const system of atMinimum.systems) system.evidenceLevel = minimumRung;
    const belowMinimum = structuredClone(atMinimum);
    const system = belowMinimum.systems[1];
    system.evidenceLevel = minimumRung - 1;
    const belowResult = await validateBlueprint(belowMinimum);
    expect(belowResult).toMatchObject({ ok: true, issues: [], executable: false });
    expect(belowResult.reasons.filter(reason => reason.includes('evidence rung'))).toEqual([
      `system ${system.id} evidence rung ${system.evidenceLevel} is below ${minimumRung}`,
    ]);
    const minimumResult = await validateBlueprint(atMinimum);
    expect(minimumResult).toMatchObject({ ok: true, issues: [], executable: false });
    expect(minimumResult.reasons).toContain('attestations not verified against GitHub');
    expect(minimumResult.reasons.filter(reason => reason.includes('evidence rung'))).toEqual([]);
  });

  it('teaches exact exception enums and mapping metadata lists from the current public schemas', () => {
    const curriculum = read();
    const schema = curriculum.references.find(reference => reference.id === 'legacy-blueprint-schema');
    expect(schema).toBeDefined();
    const text = schema?.text ?? '';
    const exception = BlueprintSpecSchema.shape.exceptions.element.shape;
    expect(labeledList(text, 'Exception types')).toEqual(exception.type.options);
    expect(labeledList(text, 'Severities')).toEqual(exception.severity.options);
    expect(labeledList(text, 'Dispositions')).toEqual(exception.disposition.options);
    const mapping = curriculum.references.find(reference => reference.id === 'mapping-contract')?.text ?? '';
    expect(labeledList(mapping, 'Executable types')).toEqual([...EXECUTABLE_TRANSFORMATIONS]);
    expect(labeledList(mapping, 'Declared-only types')).toEqual([...DECLARED_ONLY_TRANSFORMATIONS]);
    const cardinality = FieldMappingSchema.shape.cardinality.unwrap();
    expect(labeledList(mapping, 'Aggregate operators')).toEqual(cardinality.options[0].shape.operator.options);
    expect(labeledList(mapping, 'Directions')).toEqual(cardinality.options[1].shape.orderBy.element.shape.direction.options);
  });

  it('links three permitted new references with pinned snapshot and current shipped-source hashes, without history', () => {
    const curriculum = read();
    const paths: Record<string, string> = {
      'legacy-blueprint-schema': 'src/blueprint/schema/blueprintSpec.ts',
      'legacy-blueprint-cli': 'src/cli/blueprint.ts',
      'legacy-blueprint-export': 'src/blueprint/export/exportBlueprint.ts',
      'mapping-contract': 'src/domain/mapping/MappingContract.ts',
      'transformation-kernel': 'src/domain/mapping/TransformationKernel.ts',
      'legacy-freshness': 'src/blueprint/freshness.ts',
      'legacy-review-api': 'src/blueprint/githubReviews.ts',
    };
    for (const [id, repoPath] of Object.entries(paths)) {
      const reference = curriculum.references.find(entry => entry.id === id);
      expect(reference).toMatchObject({ repoPath, provenanceId: id });
      const provenance = curriculum.provenance.find(entry => entry.id === id);
      expect(provenance).toMatchObject({ repoPath, revision: PIN, snapshotSha256: snapshotSha256(reference?.text ?? '') });
      expect(provenance?.sourceSha256).toBe(createHash('sha256').update(readFileSync(repoPath)).digest('hex'));
    }
    expect(curriculum.references.some(reference => reference.id === 'legacy-verifier-workflow')).toBe(false);
    const sources = (id: string) => curriculum.course.modules.find(module => module.id === id)?.sourceIds ?? [];
    expect(sources('d-orientation')).toEqual(expect.arrayContaining(['legacy-blueprint-schema', 'legacy-blueprint-cli']));
    expect(sources('d-discovery')).toEqual(expect.arrayContaining(['legacy-blueprint-schema', 'legacy-blueprint-export']));
    expect(sources('d-handoff')).toEqual(expect.arrayContaining(['legacy-blueprint-schema', 'legacy-blueprint-export']));
    expect(sources('d-maintainer-v1')).toContain('legacy-blueprint-cli');
    expect(curriculumIssues(curriculum, repository)).toEqual([]);
  });

  it('preserves course structure, fixture inventory, versions and every three-hint task', () => {
    const course = JSON.parse(readFileSync('src/blueprint/practice/content/course.json', 'utf8'));
    for (const module of course.modules) {
      if (!affected[module.id]) continue;
      delete module.sourceIds;
      for (const outcome of module.outcomes) {
        if (outcome.outcomeId !== affected[module.id]) continue;
        delete outcome.why; delete outcome.example;
        if (module.id !== 'd-discovery') delete outcome.variation;
      }
    }
    expect(digest(course)).toBe('d07bbc97bad29d703f041772007361c7fa27ccb96b99d3e02126628073a907c7');
    const provenance = JSON.parse(readFileSync('src/blueprint/practice/assets/provenance.json', 'utf8'));
    expect(digest(provenance.fixtures)).toBe('7114615d6d8414b317b2dc4686c0050c7d354deafb9d239d8e38108b1bec1fe3');
    for (const scenario of repository.list().filter(entry => entry.scenarioSchemaVersion === 2)) {
      expect(scenario).toMatchObject({ version: 1, curriculumVersion: 2, graderVersion: 2 });
      for (const task of scenario.tasks) expect(task.hints).toHaveLength(3);
    }
  });
});
