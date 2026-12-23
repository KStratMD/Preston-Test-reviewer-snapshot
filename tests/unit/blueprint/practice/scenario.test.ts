import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngagementEditSchema } from '../../../../src/blueprint/engagement/authoring';
import { canonicalize } from '../../../../src/blueprint/engagement/canonical';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { AUTHORING_OPS, LIMITS } from '../../../../src/blueprint/practice/contracts';
import { DEFAULT_SCENARIO_DIR, SCENARIO_SUFFIX, loadScenarioRepository, parseScenario, publicTask, catalogEntry, validateScenarioInvariants, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { evaluateAnchors } from '../../../../src/blueprint/practice/grader';
import { buildStartDocument, T_FIXTURE } from './support';

const FILE = path.join(DEFAULT_SCENARIO_DIR, `order-to-cash-discovery${SCENARIO_SUFFIX}`);
const raw = () => JSON.parse(fs.readFileSync(FILE, 'utf8')) as Record<string, any>;
const reparse = (mutate: (s: Record<string, any>) => void) => { const s = raw(); mutate(s); return () => parseScenario(JSON.stringify(s)); };
let scenario: Scenario;
beforeAll(() => { scenario = loadScenarioRepository().get('order-to-cash-discovery', 1) as Scenario; });

describe('bundled order-to-cash discovery scenario', () => {
  it('loads by allowlisted ID and version only, never by caller path', () => {
    const repo = loadScenarioRepository();
    expect(repo.list().map(s => `${s.id}@${s.version}`)).toEqual(['order-to-cash-discovery@1']);
    expect(repo.get('order-to-cash-discovery', 1)).toBe(repo.latest('order-to-cash-discovery')); expect(Object.isFrozen(scenario.tasks[0].criteria[0])).toBe(true);
    for (const [id, version] of [['../order-to-cash-discovery', 1], ['order-to-cash-discovery', 2], [FILE, 1], ['order-to-cash-discovery', 1.5]] as const) expect(repo.get(id, version)).toBeUndefined();
    expect(scenario).toMatchObject({ scenarioSchemaVersion: 1, version: 1, curriculumVersion: 1, graderVersion: 1, path: 'discovery' });
  });
  it('commits the start document built by authoring with fixed aliases and no claimed parent', () => {
    const built = buildStartDocument().document;
    // Authoring assigns random aliases before this fixture fixes them, so its
    // parent digest is not reproducible and the bundled starting point claims no parent.
    expect(scenario.startDocument).toEqual({ ...built, revision: { ...built.revision, parentDigest: null } });
    const parsed = parseEngagementFile(serializeEngagement(built, T_FIXTURE));
    expect(parsed.ok).toBe(true);
    expect(scenario.startDocument.history).toEqual({ baselines: [], acceptances: [] }); expect(scenario.startDocument.attachments).toEqual([]);
    expect(Buffer.byteLength(serializeEngagement(scenario.startDocument, '2000-01-01T00:00:00.000Z'))).toBeLessThanOrEqual(LIMITS.documentBytes);
  });
  it('starts with exactly the three business-review findings the tasks supply, every anchor met and no invariant issue', () => {
    const codes = deriveReadiness(scenario.startDocument, {}).stages.business_review_ready.findings.map(f => f.code).sort();
    expect(codes).toEqual(['commercial_inputs_undispositioned', 'contradiction_open', 'purpose_missing']);
    expect(evaluateAnchors(scenario, scenario.startDocument).filter(a => a.status !== 'met')).toEqual([]);
    expect(validateScenarioInvariants(scenario, scenario.startDocument)).toEqual([]);
    const doc = scenario.startDocument;
    expect(doc.context).toMatchObject({ purpose: '', currentProcess: '', profile: 'integration_design' });
    expect(doc.delivery.commercialInputs.disposition).toBe('unknown'); expect(doc.discovery.contradictions[0].state).toBe('open');
  });
  it('offers discovery only: technical hidden, capability intentions shown, no acceptance, v1 projection, profile or technical-field operation', () => {
    expect(scenario.visible.sections).not.toContain('section-technical'); expect(scenario.visible.capabilityIntentions).toBe(true);
    expect([...scenario.visible.commands].sort()).toEqual(['baseline', 'edit', 'packages', 'questionBank']);
    expect([...scenario.allowedEdits].sort()).toEqual(['add_link', 'add_record', 'delete_record', 'mark_shareable', 'promote_response', 'remove_capability_intention', 'remove_link', 'resolve_contradiction', 'retire_record', 'set_capability_intention', 'set_context', 'set_delivery_fields', 'set_interview_notes', 'update_record']);
    expect(scenario.tasks.map(t => t.id)).toEqual(['record-purpose', 'capture-third-response', 'resolve-ownership', 'promote-and-link', 'commercial-disposition', 'baseline-and-export']);
  });
  it('pins the authoring-op tuple to exactly the EngagementEditSchema operations', () => {
    const schemaOps = EngagementEditSchema.options.map(o => o.shape.op.value).sort();
    expect([...AUTHORING_OPS].sort()).toEqual(schemaOps);
  });
  it('publishes lessons and catalog entries without answer keys, hints text or solutions', () => {
    const lessons = JSON.stringify([...scenario.tasks.map(publicTask), catalogEntry(scenario)]);
    expect(lessons).not.toMatch(/"(?:correctChoiceId|solution|hints)":/);
    for (const task of scenario.tasks) for (const text of [...task.hints, ...task.solution]) expect(lessons).not.toContain(text);
    expect(publicTask(scenario.tasks[0]).hintCount).toBe(3);
  });
});

describe('scenario validation rejects malformed content', () => {
  const cases: [string, (s: Record<string, any>) => void, RegExp][] = [
    ['unknown top-level key', s => { s.extra = 1; }, /schema/],
    ['unknown task key', s => { s.tasks[0].script = 'alert(1)'; }, /schema/],
    ['unknown anchor kind', s => { s.anchors[0].kind = 'anything'; }, /schema/],
    ['unknown record reference in an anchor', s => { s.anchors[1].record.id = 'q_ffffffff'; }, /missing question q_ffffffff/],
    ['unknown record reference in a criterion', s => { s.tasks[2].criteria[0].contradictionId = 'contra_ffffffff'; }, /missing contradiction/],
    ['invalid relaxAnchors', s => { s.tasks[0].relaxAnchors = ['no-such-anchor']; }, /relaxes unknown anchor/],
    ['orphan question answer', s => { s.tasks[0].questions[0].correctChoiceId = 'not-a-choice'; }, /answer is not one of its choices/],
    ['unknown prerequisite', s => { s.tasks[0].prerequisites = ['ghost-task']; }, /unknown prerequisite/],
    ['prerequisite cycle', s => { s.tasks[1].prerequisites = ['resolve-ownership']; }, /cycle/],
    ['duplicate task id', s => { s.tasks[1].id = s.tasks[0].id; }, /duplicate task/],
    ['duplicate choice id', s => { s.tasks[0].questions[0].choices[1].id = s.tasks[0].questions[0].choices[0].id; }, /duplicate choice/],
    ['too many hints', s => { s.tasks[0].hints.push('a fourth hint'); }, /schema/],
    ['technical section on the discovery path', s => { s.visible.sections.push('section-technical'); }, /cannot show section-technical/],
    ['profile edits on the discovery path', s => { s.allowedEdits.push('set_profile'); }, /profile or technical-field/],
    ['acceptance command', s => { s.visible.commands.push('acceptance'); }, /schema/],
    ['key outside the closed grammar', s => { s.tasks[0].id = 'Record Purpose!'; }, /schema/],
    ['start document with an attachment-like history', s => { s.startDocument.history.baselines = [{}]; }, /start document/],
    ['start document failing an immutable anchor', s => { s.anchors.find((a: any) => a.id === 'golden-easy').case.expected.fields.externalId = 'other'; }, /golden_canon_changed/],
    ['start document schema violation', s => { s.startDocument.context.profile = 'root'; }, /start document/],
    ['non-JSON text', () => undefined, /./],
  ];
  it.each(cases)('rejects %s', (_name, mutate, message) => {
    const run = _name === 'non-JSON text' ? () => parseScenario('{') : reparse(mutate);
    expect(run).toThrow(message);
  });
  it('loads only immediate *.scenario.json files and rejects a duplicate ID/version at startup', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-scenarios-'));
    try {
      fs.writeFileSync(path.join(dir, `a${SCENARIO_SUFFIX}`), fs.readFileSync(FILE));
      fs.writeFileSync(path.join(dir, 'ignored.json'), '{');
      fs.mkdirSync(path.join(dir, `nested${SCENARIO_SUFFIX}`)); fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', `b${SCENARIO_SUFFIX}`), '{');
      expect(loadScenarioRepository(dir).list()).toHaveLength(1);
      fs.writeFileSync(path.join(dir, `c${SCENARIO_SUFFIX}`), fs.readFileSync(FILE));
      expect(() => loadScenarioRepository(dir)).toThrow(/duplicate scenario order-to-cash-discovery@1/);
      fs.rmSync(path.join(dir, `c${SCENARIO_SUFFIX}`)); fs.writeFileSync(path.join(dir, `d${SCENARIO_SUFFIX}`), '{"scenarioSchemaVersion":1}');
      expect(() => loadScenarioRepository(dir)).toThrow(/schema/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('shared invariant validator', () => {
  const mutated = (mutate: (d: Scenario['startDocument']) => void) => { const d = structuredClone(scenario.startDocument); mutate(d); return validateScenarioInvariants(scenario, d); };
  it('accepts learner work that leaves fixture identity and pinned fields alone', () => {
    expect(mutated(d => { d.context.purpose = 'x'; d.discovery.responses.push({ ...structuredClone(d.discovery.responses[0]), id: 'resp_d0000001', text: 'new' }); })).toEqual([]);
  });
  it.each([
    ['identity', (d: any) => { d.engagementId = 'eng_ffffffff'; }, 'identity_changed', undefined],
    ['attachments', (d: any) => { d.attachments.push({}); }, 'attachments_present', undefined],
    ['deleted anchored deliverable', (d: any) => { d.delivery.deliverables = []; }, 'anchor_record_missing', 'active-deliverable'],
    ['original response text', (d: any) => { d.discovery.responses[0].text = 'rewritten'; }, 'immutable_field_changed', 'immutable-response-finance'],
    ['original response provenance removed (absence)', (d: any) => { delete d.discovery.responses[1].sourceRef; }, 'immutable_field_changed', 'immutable-response-ecommerce'],
    ['original response recordedAt', (d: any) => { d.discovery.responses[0].recordedAt = '2026-01-01T00:00:00.000Z'; }, 'immutable_field_changed', 'immutable-response-finance'],
    ['anchored question text', (d: any) => { d.discovery.questions[0].text = 'other'; }, 'immutable_field_changed', 'immutable-question'],
    ['mapping target', (d: any) => { d.technical.mappings[0].targetObjectId = d.technical.mappings[0].sourceObjectId; }, 'immutable_field_changed', 'immutable-mapping-difficult'],
    ['golden input', (d: any) => { d.technical.mappings[1].goldenCases[0].input.fields.name = '#2'; }, 'golden_canon_changed', 'golden-easy'],
  ])('reports %s', (_name, mutate, code, anchorId) => {
    const issues = mutated(mutate as (d: Scenario['startDocument']) => void);
    expect(issues).toContainEqual(anchorId ? { code, anchorId } : { code });
  });
});
