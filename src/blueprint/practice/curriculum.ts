// Guided-practice D: the static course catalog. Host-owned JSON content (modules, glossary, bundled source references and
// their provenance) is strictly parsed and validated against the scenario repository at startup; any invalid entry fails
// the launch. The public DTO carries lesson content and references only (answers and worked solutions stay in scenarios).
// Search is a literal, case-insensitive substring match over bundled text: no regex, no file or URL access.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Key } from './contracts';
import { OUTCOME_ID, isD2, type Scenario, type ScenarioRepository } from './scenario';
import { D2_LIMITS, D_PATHS, VERSION_POLICIES, dScenarioMode } from './versionPolicy';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { PACKAGE_ARTIFACTS } from '../engagement/packages/generate';
import { blueprintReferenceDetails } from './schemaReference';

/** `courseBytes` and `exampleBytes` bound complete serialized HTTP response bodies (envelope included) during curriculum validation. */
export const CURRICULUM_LIMITS = Object.freeze({ modules: 64, references: 256, glossary: 256, blockChars: 4000, searchResults: 32, queryChars: 120, courseBytes: 256 * 1024, examples: 16, exampleFiles: 8, exampleBytes: 64 * 1024 });
/** The approved specification's required rows (plan D §4); each is taught by exactly one practice module. */
export const REQUIRED_OUTCOMES = ['C1', 'C2', 'C3', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'T1', 'T2', 'T3', 'T4', 'T5', 'R1', 'K1', 'K2', 'K3'] as const;
/** Plan D Task 6: the optional activities and the maintainer appendix, each taught exactly once by its own module; they never feed core outcomes. */
export const OPTIONAL_OUTCOMES = ['optional-ai', 'optional-connectors', 'optional-reconciliation', 'optional-workflow', 'optional-customer', 'maintainer-v1'] as const;
/** A source-backed independent service is reference only; the course never claims it is connected, live or healthy (a negation such as "nothing is connected" is not a claim). */
export const OPERATIONAL_CLAIM = /(?<!\b(?:nothing|not|never|none)\s+)\b(?:is|are|now|stays?)\s+(?:connected|live|healthy)\b/i;
export const DEFAULT_CONTENT_DIR = path.join(__dirname, 'content');
export const DEFAULT_PROVENANCE_FILE = path.join(__dirname, 'assets', 'provenance.json');
export const DEFAULT_EXAMPLE_DIR = path.join(__dirname, 'assets', 'examples');
export const EXAMPLE_KINDS = ['package_internal', 'package_external', 'engagement_save', 'practice_save', 'raw_v1', 'verification_envelope', 'capability_card'] as const;

const Block = z.string().min(1).max(CURRICULUM_LIMITS.blockChars);
const Title = z.string().min(1).max(200);
/** Repository-relative source path; never absolute, never a parent traversal, never a URL. */
const RepoPath = z.string().max(200).regex(/^(src|docs)\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*\.(ts|js|md|json)$/).refine(p => !p.split('/').includes('..'));
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const OutcomeContent = z.object({
  outcomeId: z.string().regex(OUTCOME_ID), why: Block, example: z.object({ title: Title, body: Block }).strict(), variation: Block,
  taskIds: z.array(Key).min(1).max(D2_LIMITS.tasks),
}).strict();
const moduleFields = { id: Key, title: Title, path: z.enum(D_PATHS), summary: Block, availability: z.enum(['available', 'browse_only']), prerequisites: z.array(Key).max(8), sourceIds: z.array(Key).min(1).max(16) };
/** Mode-discriminated modules: practice and simulation name a scenario; reference-only and planned connections never do. */
const CourseModuleSchema = z.discriminatedUnion('mode', [
  z.object({ ...moduleFields, mode: z.literal('practice'), scenario: z.object({ id: Key, version: z.number().int().min(1) }).strict(), outcomes: z.array(OutcomeContent).max(REQUIRED_OUTCOMES.length) }).strict(),
  z.object({ ...moduleFields, mode: z.literal('simulation'), scenario: z.object({ id: Key, version: z.number().int().min(1) }).strict(), outcomes: z.array(OutcomeContent).max(REQUIRED_OUTCOMES.length) }).strict(),
  z.object({ ...moduleFields, mode: z.literal('reference_only') }).strict(),
  z.object({ ...moduleFields, mode: z.literal('planned_connection') }).strict(),
]);
export type CourseModule = z.infer<typeof CourseModuleSchema>;
export const CourseSchema = z.object({
  curriculumVersion: z.literal(VERSION_POLICIES.d2.curriculumVersion),
  paths: z.array(z.object({ id: z.enum(D_PATHS), title: Title, summary: Block }).strict()).min(1).max(D_PATHS.length),
  modules: z.array(CourseModuleSchema).min(1).max(CURRICULUM_LIMITS.modules),
  glossary: z.array(z.object({ id: Key, term: Title, definition: Block, sourceIds: z.array(Key).min(1).max(8) }).strict()).max(CURRICULUM_LIMITS.glossary),
  /** Read-only inspection samples: an allowlisted ID, its kind, the outcomes it serves and the SHA-256 of the reviewed asset bytes. */
  examples: z.array(z.object({ id: Key, title: Title, kind: z.enum(EXAMPLE_KINDS), outcomeIds: z.array(z.string().regex(OUTCOME_ID)).min(1).max(4), sha256: Sha256 }).strict()).max(CURRICULUM_LIMITS.examples),
}).strict();
/** One bundled example asset: static text files rendered later as text nodes; never executed, downloaded as a master or imported. */
export const ExampleAssetSchema = z.object({ id: Key, title: Title, kind: z.enum(EXAMPLE_KINDS), files: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/), mediaType: z.enum(['text/markdown', 'application/json']), text: z.string().min(1).max(CURRICULUM_LIMITS.exampleBytes) }).strict()).min(1).max(CURRICULUM_LIMITS.exampleFiles) }).strict();
export type ExampleAsset = z.infer<typeof ExampleAssetSchema>;
export const ReferencesSchema = z.object({ references: z.array(z.object({ id: Key, title: Title, repoPath: RepoPath, symbol: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,79}$/), provenanceId: Key, text: Block }).strict()).min(1).max(CURRICULUM_LIMITS.references) }).strict();
export const ProvenanceSchema = z.object({ entries: z.array(z.object({ id: Key, repoPath: RepoPath, revision: z.string().regex(/^[a-f0-9]{40}$/), approvedAnchor: z.string().regex(/^[a-f0-9]{40}$/), sourceSha256: Sha256, snapshotSha256: Sha256 }).strict()).min(1).max(CURRICULUM_LIMITS.references),
  fixtures: z.array(z.object({ asset: z.string().regex(/^(legacy|simulations|examples)\/[a-z0-9][a-z0-9.-]*\.json$/), synthetic: z.literal(true), origin: Block, revision: z.string().regex(/^[a-f0-9]{40}$/), sha256: Sha256 }).strict()).max(32),
}).strict();
export type Course = z.infer<typeof CourseSchema>;
export type References = z.infer<typeof ReferencesSchema>['references'];
export type Provenance = z.infer<typeof ProvenanceSchema>['entries'];
export interface Curriculum { readonly course: Course; readonly references: References; readonly provenance: Provenance; readonly examples: readonly ExampleAsset[] }

export class CurriculumError extends Error { constructor(message: string) { super(message); this.name = 'CurriculumError'; } }
export const snapshotSha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const snapshotSha256Bytes = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Every semantic issue of a parsed curriculum against the scenario repository (fixed text, content identifiers only). */
export function curriculumIssues(curriculum: Curriculum, repository: ScenarioRepository): string[] {
  const { course, references, provenance } = curriculum; const issues: string[] = [];
  const unique = (label: string, ids: string[]) => { const seen = new Set<string>(); for (const id of ids) { if (seen.has(id)) issues.push(`duplicate ${label} ${id}`); seen.add(id); } };
  unique('module', course.modules.map(m => m.id)); unique('glossary term', course.glossary.map(g => g.id)); unique('reference', references.map(r => r.id)); unique('provenance', provenance.map(p => p.id)); unique('path', course.paths.map(p => p.id));
  const referenceIds = new Set(references.map(r => r.id)); const provenanceById = new Map(provenance.map(p => [p.id, p]));
  const needSources = (where: string, ids: readonly string[]) => { for (const id of ids) if (!referenceIds.has(id)) issues.push(`${where} names unknown source ${id}`); };
  for (const r of references) {
    const p = provenanceById.get(r.provenanceId);
    if (!p) { issues.push(`reference ${r.id} has no provenance`); continue; }
    if (p.repoPath !== r.repoPath) issues.push(`reference ${r.id} provenance path differs`);
    if (p.snapshotSha256 !== snapshotSha256(r.text)) issues.push(`reference ${r.id} bundled snapshot hash differs from its provenance`);
  }
  for (const p of provenance) if (!references.some(r => r.provenanceId === p.id)) issues.push(`provenance ${p.id} is unused`);
  for (const g of course.glossary) needSources(`glossary term ${g.id}`, g.sourceIds);
  const pathIds = new Set(course.paths.map(p => p.id)); const moduleIds = new Set(course.modules.map(m => m.id));
  const taught = new Map<string, string>(); const scenarioOwners = new Map<string, string>();
  for (const m of course.modules) {
    const where = `module ${m.id}`;
    needSources(where, m.sourceIds);
    if (!pathIds.has(m.path)) issues.push(`${where} uses a path the course does not describe`);
    for (const p of m.prerequisites) if (!moduleIds.has(p) || p === m.id) issues.push(`${where} has unknown prerequisite ${p}`);
    // Modes are stated where a learner sees them: reference-only and planned entries say so, optional and maintainer simulations say they are simulations.
    if (m.mode === 'reference_only' && !/reference only/i.test(m.summary)) issues.push(`${where} does not state that it is reference only`);
    if (m.mode === 'planned_connection' && !/planned connection/i.test(m.summary)) issues.push(`${where} does not state that it is a planned connection`);
    if (m.mode === 'simulation' && !/simulation/i.test(m.summary)) issues.push(`${where} does not state that it is a simulation`);
    if ([m.title, m.summary, ...(m.mode === 'practice' || m.mode === 'simulation' ? m.outcomes.flatMap(o => [o.why, o.example.body, o.variation]) : [])].some(t => OPERATIONAL_CLAIM.test(t))) issues.push(`${where} claims an operational connection`);
    if (m.mode !== 'practice' && m.mode !== 'simulation') continue;
    const scenario: Scenario | undefined = repository.get(m.scenario.id, m.scenario.version);
    if (!scenario) { issues.push(`${where} names unknown scenario ${m.scenario.id}@${m.scenario.version}`); continue; }
    const mode = dScenarioMode(scenario.id, scenario.version, scenario.path);
    if (isD2(scenario) && mode === undefined && m.availability !== 'browse_only') issues.push(`${where} must remain browse only`);
    if (isD2(scenario) && mode !== undefined && m.mode !== mode) issues.push(`${where} mode differs from its closed scenario mode`);
    const key = `${scenario.id}@${scenario.version}`; const owner = scenarioOwners.get(key);
    if (owner) issues.push(`scenario ${key} is taught by both ${owner} and ${m.id}`); scenarioOwners.set(key, m.id);
    if (scenario.path !== m.path) issues.push(`${where} path differs from its scenario path`);
    const hasSimulation = scenario.tasks.some(t => (t.criteria as { kind: string }[]).some(c => c.kind === 'simulation_outcome'));
    if (m.mode === 'simulation' && !hasSimulation) issues.push(`${where} is a simulation without a simulation scenario`);
    const scenarioOutcomes = isD2(scenario) ? scenario.outcomeIds : [];
    if (isD2(scenario)) { needSources(`scenario ${key}`, scenario.sourceIds); if (m.outcomes.length !== scenarioOutcomes.length) issues.push(`${where} does not teach exactly its scenario outcomes`); }
    else if (m.outcomes.length) issues.push(`${where} teaches outcomes a c1 scenario does not assess`);
    for (const o of m.outcomes) {
      if (!scenarioOutcomes.includes(o.outcomeId)) issues.push(`${where} teaches ${o.outcomeId}, which its scenario does not assess`);
      const prior = taught.get(o.outcomeId); if (prior) issues.push(`outcome ${o.outcomeId} is taught by both ${prior} and ${m.id}`); taught.set(o.outcomeId, m.id);
      for (const t of o.taskIds) if (!scenario.tasks.some(x => x.id === t)) issues.push(`${where} outcome ${o.outcomeId} names unknown task ${t}`);
    }
  }
  for (const outcome of REQUIRED_OUTCOMES) if (!taught.has(outcome)) issues.push(`required outcome ${outcome} is not taught`);
  for (const outcome of OPTIONAL_OUTCOMES) if (repository.list().some(s => isD2(s) && s.outcomeIds.includes(outcome)) && !taught.has(outcome)) issues.push(`optional outcome ${outcome} is not taught`);
  unique('example', course.examples.map(e => e.id));
  for (const e of course.examples) {
    for (const o of e.outcomeIds) if (!taught.has(o)) issues.push(`example ${e.id} serves untaught outcome ${o}`);
    const asset = curriculum.examples.find(a => a.id === e.id);
    if (!asset) { issues.push(`example ${e.id} has no bundled asset`); continue; }
    if (asset.kind !== e.kind || asset.title !== e.title) issues.push(`example ${e.id} asset kind or title differs`);
  }
  for (const a of curriculum.examples) if (!course.examples.some(e => e.id === a.id)) issues.push(`example asset ${a.id} is not in the course`);
  const courseBytes = Buffer.byteLength(JSON.stringify(courseResponse(curriculum)), 'utf8');
  if (courseBytes > CURRICULUM_LIMITS.courseBytes) issues.push(`course response is ${courseBytes} bytes; the bound is ${CURRICULUM_LIMITS.courseBytes}`);
  for (const a of curriculum.examples) { const bytes = Buffer.byteLength(JSON.stringify(exampleResponse(a)), 'utf8'); if (bytes > CURRICULUM_LIMITS.exampleBytes) issues.push(`example ${a.id} response is ${bytes} bytes; the bound is ${CURRICULUM_LIMITS.exampleBytes}`); }
  for (const scenario of repository.list()) if (!scenarioOwners.has(`${scenario.id}@${scenario.version}`)) issues.push(`scenario ${scenario.id}@${scenario.version} is an orphan`);
  const color = new Map<string, number>(); const byId = new Map(course.modules.map(m => [m.id, m]));
  const visit = (id: string): boolean => { const c = color.get(id); if (c === 1) return false; if (c === 2) return true; color.set(id, 1); for (const p of byId.get(id)?.prerequisites ?? []) if (byId.has(p) && !visit(p)) return false; color.set(id, 2); return true; };
  for (const m of course.modules) if (!visit(m.id)) { issues.push('module prerequisites contain a cycle'); break; }
  return issues;
}

const readJson = (file: string, label: string): unknown => {
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('content too large');
    const bytes = fs.readFileSync(file);
    if (bytes.length > 1024 * 1024) throw new Error('content too large');
    return JSON.parse(bytes.toString('utf8'));
  } catch { throw new CurriculumError(`${label} is not readable bounded JSON`); }
};
const parse = <T>(schema: z.ZodType<T>, value: unknown, label: string): T => { const r = schema.safeParse(value); if (!r.success) throw new CurriculumError(`${label} schema: ${r.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`); return r.data; };
/** Loads and validates the host-owned course content; throws on any issue so an invalid course never launches. */
export function loadCurriculum(directory: string = DEFAULT_CONTENT_DIR, repository: ScenarioRepository, provenanceFile: string = DEFAULT_PROVENANCE_FILE, exampleDir: string = DEFAULT_EXAMPLE_DIR): Curriculum {
  const course = parse(CourseSchema, readJson(path.join(directory, 'course.json'), 'course'), 'course');
  const examples = course.examples.map(e => { // allowlisted by the reviewed course: only its own IDs are read, from the host-owned directory
    let bytes: Buffer; try {
      const file = path.join(exampleDir, `${e.id}.json`);
      if (fs.statSync(file).size > CURRICULUM_LIMITS.exampleBytes) throw new Error('example too large');
      bytes = fs.readFileSync(file);
      if (bytes.length > CURRICULUM_LIMITS.exampleBytes) throw new Error('example too large');
    } catch { throw new CurriculumError(`example ${e.id} is not readable`); }
    if (snapshotSha256Bytes(bytes) !== e.sha256) throw new CurriculumError(`example ${e.id} bytes differ from their reviewed hash`);
    let json: unknown; try { json = JSON.parse(bytes.toString('utf8')); } catch { throw new CurriculumError(`example ${e.id} is not JSON`); }
    const asset = parse(ExampleAssetSchema, json, `example ${e.id}`);
    if (asset.id !== e.id) throw new CurriculumError(`example ${e.id} asset names another ID`);
    return asset;
  });
  const provenance = parse(ProvenanceSchema, readJson(provenanceFile, 'provenance'), 'provenance');
  const assets = new Set<string>();
  for (const fixture of provenance.fixtures) {
    if (assets.has(fixture.asset)) throw new CurriculumError('duplicate synthetic fixture provenance'); assets.add(fixture.asset);
    const file = path.join(path.dirname(provenanceFile), fixture.asset);
    if (fs.statSync(file).size > 96 * 1024) throw new CurriculumError('synthetic fixture exceeds its bound');
    const bytes = fs.readFileSync(file);
    if (bytes.length > 96 * 1024 || snapshotSha256Bytes(bytes) !== fixture.sha256) throw new CurriculumError(`synthetic fixture ${fixture.asset} differs from provenance`);
  }
  const expectedAssets = [...course.examples.map(e => `examples/${e.id}.json`), 'legacy/approvers.json', 'legacy/attribution.json', 'legacy/order-to-cash.v1.json',
    'simulations/ai-suggestion.json', 'simulations/connector-boundary.json', 'simulations/reconciliation-classify.json', 'simulations/workflow-sequence.json'];
  if (assets.size !== expectedAssets.length || expectedAssets.some(asset => !assets.has(asset))) throw new CurriculumError('synthetic fixture provenance is incomplete or unexpected');
  const curriculum: Curriculum = {
    course, examples,
    references: parse(ReferencesSchema, readJson(path.join(directory, 'references.json'), 'references'), 'references').references,
    provenance: provenance.entries,
  };
  const issues = curriculumIssues(curriculum, repository);
  if (issues.length) throw new CurriculumError(`curriculum: ${issues.slice(0, 10).join('; ')}`);
  return Object.freeze(curriculum);
}

/** The public course: modules with lesson content, glossary and reference text. Scenario answers, hints and solutions are never part of it; provenance hashes stay internal. */
export function publicCurriculum(curriculum: Curriculum) {
  const { course, references } = curriculum;
  return {
    curriculumVersion: course.curriculumVersion,
    paths: course.paths.map(p => ({ ...p })),
    modules: course.modules.map(m => ({ id: m.id, title: m.title, path: m.path, mode: m.mode, availability: m.availability, summary: m.summary, prerequisites: [...m.prerequisites], sourceIds: [...m.sourceIds],
      ...(m.mode === 'practice' || m.mode === 'simulation' ? { scenario: { ...m.scenario }, outcomes: m.outcomes.map(o => ({ outcomeId: o.outcomeId, why: o.why, example: { ...o.example }, variation: o.variation, taskIds: [...o.taskIds] })) } : {}) })),
    glossary: course.glossary.map(g => ({ ...g, sourceIds: [...g.sourceIds] })),
    references: references.map(r => ({ id: r.id, title: r.title, repoPath: r.repoPath, symbol: r.symbol, text: r.text })),
    referenceDetails: referenceDetails(),
    examples: course.examples.map(e => ({ id: e.id, title: e.title, kind: e.kind, outcomeIds: [...e.outcomeIds] })), // listed here; each body is served by its own bounded route
  };
}
/** The complete course and example response bodies whose serialized sizes are bounded. */
export const courseResponse = (curriculum: Curriculum) => ({ ok: true as const, course: publicCurriculum(curriculum) });
export const exampleResponse = (asset: ExampleAsset) => ({ ok: true as const, example: { id: asset.id, title: asset.title, kind: asset.kind, files: asset.files.map(f => ({ ...f })) } });

export interface ReferenceField { name: string; optional: boolean; children: ReferenceField[] }
/** A child is optional whenever any ancestor is optional. */
export function flattenReferenceFields(fields: ReferenceField[]): { path: string; optional: boolean }[] {
  const walk = (nodes: ReferenceField[], prefix: string, inherited: boolean): { path: string; optional: boolean }[] => nodes.flatMap(node => {
    const fieldPath = prefix ? `${prefix}.${node.name}` : node.name;
    const optional = inherited || node.optional;
    return [{ path: fieldPath, optional }, ...walk(node.children, fieldPath, optional)];
  });
  return walk(fields, '', false);
}
/** Static, bounded metadata derived from named source contracts; no request controls the sources. */
export function referenceDetails() {
  return [
    blueprintReferenceDetails(),
    { id: 'package-artifacts', title: 'Package export types', exports: [...PACKAGE_ARTIFACTS] },
    { id: 'question-bank', title: 'Discovery questions', questions: QUESTIONNAIRE.map(q => ({ ...q })) },
  ];
}

export type SearchQueryResult = { ok: true; results: { kind: 'module' | 'glossary' | 'reference'; id: string; title: string }[]; truncated: boolean } | { ok: false; code: 'invalid_query' };
/** Literal, case-insensitive substring search over bundled course text; at most 32 results, a query of 1–120 characters. */
export function searchCurriculum(curriculum: Curriculum, query: unknown): SearchQueryResult {
  if (typeof query !== 'string') return { ok: false, code: 'invalid_query' };
  const needle = query.trim().toLowerCase();
  if (!needle.length || query.length > CURRICULUM_LIMITS.queryChars) return { ok: false, code: 'invalid_query' };
  const hit = (...texts: string[]) => texts.some(t => t.toLowerCase().includes(needle));
  const all: { kind: 'module' | 'glossary' | 'reference'; id: string; title: string }[] = [];
  for (const m of curriculum.course.modules) if (hit(m.title, m.summary, ...(m.mode === 'practice' || m.mode === 'simulation' ? m.outcomes.flatMap(o => [o.why, o.example.title, o.example.body, o.variation]) : []))) all.push({ kind: 'module', id: m.id, title: m.title });
  for (const g of curriculum.course.glossary) if (hit(g.term, g.definition)) all.push({ kind: 'glossary', id: g.id, title: g.term });
  for (const r of curriculum.references) if (hit(r.title, r.text, r.symbol, r.repoPath)) all.push({ kind: 'reference', id: r.id, title: r.title });
  for (const d of referenceDetails()) if (JSON.stringify(d).toLowerCase().includes(needle) && !all.some(r => r.kind === 'reference' && r.id === d.id)) all.push({ kind: 'reference', id: d.id, title: d.title });
  return { ok: true, results: all.slice(0, CURRICULUM_LIMITS.searchResults), truncated: all.length > CURRICULUM_LIMITS.searchResults };
}
