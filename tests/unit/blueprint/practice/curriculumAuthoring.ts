// Test support for guided-practice D: the authoring kit the deterministic scenario builders use. A named-ID authoring
// session over real `applyEdit`/`createBaseline`/`recordAcceptance`, fixed external aliases, the d2 scenario JSON shape
// (anchor applicability expressed as relaxAnchors), and evidence produced by the real practice compute functions.
// Test code only; runtime modules never import it.
import { createEngagement, applyEdit, revisionContentDigest, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredDigest, createBaseline, recordAcceptance, type AcceptanceInput } from '../../../../src/blueprint/engagement/baselines';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import type { EngagementDocument, EngagementProfile } from '../../../../src/blueprint/engagement/document';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import type { Audience } from '../../../../src/blueprint/engagement/packages/projection';
import type { ContractValidationResult, TechnicalCheckResult } from '../../../../src/blueprint/engagement/readiness';
import { RECORD_TYPES, listRecords, type RecordType } from '../../../../src/blueprint/engagement/records';
import type { DAssessmentEvidence, TaskAnswers } from '../../../../src/blueprint/practice/contracts';
import { testMappings, validateContract } from './curriculumCompute';
import { technicalEvidenceDigest } from '../../../../src/blueprint/practice/curriculumCriteria';
import type { Scenario } from '../../../../src/blueprint/practice/scenario';
import { VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';

export type Json = Record<string, any>;
export const T_D = '2026-09-16T12:00:00.000Z';
export const T_L = '2026-09-16T13:00:00.000Z';
const last = <T>(list: T[]): T => list[list.length - 1];
export function deps(start: number, now: string): AuthoringDeps { let n = start; return { newId: prefix => `${prefix}_${(n++).toString(16).padStart(8, '0')}`, now: () => now }; }

/** Every identifiable item of a document, as `[category, id]` in document order (records by type, links, baselines, acceptances and their conditions). */
export function createdIds(doc: EngagementDocument): [string, string][] {
  return [...RECORD_TYPES.flatMap(t => listRecords(doc, t).map(r => [t, r.id] as [string, string])), ...doc.links.map(l => ['link', l.id] as [string, string]), ...doc.history.baselines.map(b => ['baseline', b.id] as [string, string]),
    ...doc.history.acceptances.flatMap(a => [['acceptance', a.id] as [string, string], ...a.conditions.map(c => ['condition', c.id] as [string, string])])];
}
const newIds = (before: [string, string][], doc: EngagementDocument): [string, string][] => { const seen = new Set(before.map(([c, id]) => `${c}:${id}`)); return createdIds(doc).filter(([c, id]) => !seen.has(`${c}:${id}`)); };
/** A named authoring session over one document; every change goes through the canonical authoring service. */
export class Author {
  /** Test support for browser replay: when set, every command this authoring session applies is appended (with the IDs it used). */
  static recorder: Json[] | undefined;
  readonly ids: Record<string, string> = {};
  readonly ops: string[] = [];
  previousDocument?: EngagementDocument;
  constructor(public doc: EngagementDocument, private readonly d: AuthoringDeps) {}
  static create(d: AuthoringDeps, init: { title: string; customerRef: string; profile: EngagementProfile; responsibleStaffRole: string }): Author { return new Author(createEngagement(d, init), d); }
  edit(command: Json): this {
    const r = applyEdit(this.doc, this.doc.revision.number, command, this.d);
    if (r.ok === false) throw new Error(`authoring edit ${command.op} rejected: ${r.message}`);
    const before = createdIds(this.doc); this.previousDocument = this.doc; this.doc = r.document; this.ops.push(command.op); Author.recorder?.push({ ...structuredClone(command), created: newIds(before, this.doc) }); return this;
  }
  add(type: RecordType, record: Json, name: string): this { this.edit({ op: 'add_record', type, record }); this.ids[name] = last(listRecords(this.doc, type)).id; return this; }
  update(type: RecordType, name: string, patch: Json): this { return this.edit({ op: 'update_record', type, id: this.id(name), patch }); }
  link(kind: string, from: [RecordType, string], to: [RecordType, string]): this { return this.edit({ op: 'add_link', kind, from: { type: from[0], id: this.id(from[1]) }, to: { type: to[0], id: this.id(to[1]) } }); }
  linkId(kind: string, from: [RecordType, string], to: [RecordType, string]): string { return this.doc.links.find(l => l.kind === kind && l.from.type === from[0] && l.from.id === this.id(from[1]) && l.to.type === to[0] && l.to.id === this.id(to[1]))?.id ?? ''; }
  name(name: string, id: string): this { this.ids[name] = id; return this; }
  id(name: string): string { const id = this.ids[name] ?? (/^[a-z]+_[a-f0-9]{8,32}$/.test(name) ? name : undefined); if (!id) throw new Error(`unknown name ${name}`); return id; }
  ref(type: RecordType, name: string) { return { type, id: this.id(name) }; }
  baseline(): string { const r = createBaseline(this.doc, this.d); if (r.ok === false) throw new Error(r.message); this.doc = r.document; this.ops.push('baseline'); Author.recorder?.push({ op: 'baseline', created: [['baseline', r.baseline.id]] }); return r.baseline.id; }
  accept(entry: Omit<AcceptanceInput, 'audienceDigest'> & { audienceDigest: string }): string { const r = recordAcceptance(this.doc, entry, this.d); if (r.ok === false) throw new Error(r.message); const before = createdIds(this.doc); this.doc = r.document; this.ops.push('acceptance'); Author.recorder?.push({ op: 'acceptance', entry: structuredClone(entry), created: newIds(before, this.doc) }); return last(this.doc.history.acceptances).id; }
}

/** Assigns fixed external aliases to every shareable record, in document order (authoring assigns random ones). */
function normalizedAliases(doc: EngagementDocument, prefix: string): EngagementDocument {
  if (!/^[a-f0-9]{6}$/.test(prefix)) throw new Error('alias prefix must be 6 hex digits');
  const copy = structuredClone(doc); let n = 0;
  for (const type of ['requirement', 'outcome', 'inclusion', 'exclusion', 'deliverable', 'milestone', 'acceptance_criterion', 'decision'] as RecordType[]) {
    for (const r of listRecords(copy, type) as { shareable?: boolean; externalAlias?: string }[]) if (r.externalAlias !== undefined) r.externalAlias = `x-${prefix}${(n++).toString(16).padStart(6, '0')}`;
  }
  return copy;
}

/** The parent digest must describe the normalized actual parent, not the random aliases it originally held. */
export function fixAliases(doc: EngagementDocument, prefix: string, parent?: EngagementDocument): EngagementDocument {
  const copy = normalizedAliases(doc, prefix);
  if (!parent && copy.revision.parentDigest !== null) throw new Error('a revised scenario document requires its actual parent');
  if (parent) copy.revision.parentDigest = revisionContentDigest(normalizedAliases(parent, prefix));
  return copy;
}

export interface TaskSpec {
  id: string; kind: 'artifact' | 'reasoning_only'; title: string; objective: string; section: string;
  instructions: string[]; criteria: Json[]; questions: Json[]; hints: [string, string, string]; solution: string[]; reflectionPrompt?: string;
  prerequisites?: string[]; anchors?: string[];
}
export interface ScenarioSpec {
  id: string; title: string; synopsis: string; path: string; outcomeGroup: string; outcomeIds: string[]; sourceIds: string[];
  disclosure?: string; originalPolicy?: Json;
  sections: string[]; commands: string[]; capabilityIntentions?: boolean; allowedEdits: string[]; privateValues?: string[];
  startDocument: EngagementDocument; anchors: Json[]; tasks: TaskSpec[];
}
/** A finite-choice question; the first choice listed is correct unless `correct` names another. */
export function question(id: string, kind: 'reason' | 'record' | 'next_safe_action', prompt: string, choices: [string, string][], correct = choices[0][0]): Json {
  return { id, kind, prompt, choices: choices.map(([cid, text]) => ({ id: cid, text })), correctChoiceId: correct };
}
/** The committed d2 scenario object: anchors apply only to the tasks that list them (relaxAnchors is the complement). */
export function scenarioObject(spec: ScenarioSpec): Json {
  const policy = VERSION_POLICIES.d2; const anchorIds = spec.anchors.map(a => a.id as string);
  return {
    scenarioSchemaVersion: policy.scenarioSchemaVersion, curriculumVersion: policy.curriculumVersion, graderVersion: policy.graderVersion,
    id: spec.id, version: 1, title: spec.title, synopsis: spec.synopsis, path: spec.path, outcomeGroup: spec.outcomeGroup, outcomeIds: spec.outcomeIds, sourceIds: spec.sourceIds,
    suppliedCheckpoint: spec.disclosure !== undefined, ...(spec.disclosure !== undefined ? { disclosure: spec.disclosure } : {}),
    originalPolicy: spec.originalPolicy ?? { kind: 'none' },
    visible: { sections: spec.sections, commands: spec.commands, capabilityIntentions: spec.capabilityIntentions ?? false },
    allowedEdits: spec.allowedEdits, privateValues: spec.privateValues ?? [], startDocument: spec.startDocument, anchors: spec.anchors,
    tasks: spec.tasks.map(t => ({
      id: t.id, kind: t.kind, title: t.title, objective: t.objective, instructions: t.instructions, prerequisites: t.prerequisites ?? [], section: t.section, criteria: t.criteria,
      questions: t.questions, hints: t.hints, solution: t.solution, reflectionPrompt: t.reflectionPrompt ?? 'Optional reflection (ungraded): what would you check first on a real engagement?',
      relaxAnchors: anchorIds.filter(a => !(t.anchors ?? []).includes(a)),
    })),
  };
}

// ---- evidence produced by the real practice compute functions (the worker runs the same functions) ----
export const emptyEvidence = (): DAssessmentEvidence => ({ packages: {}, technicalChecks: {}, restoredSession: false, simulations: {} });
export async function technicalEvidence(doc: EngagementDocument, mappingIds: string[], base: DAssessmentEvidence = emptyEvidence()): Promise<DAssessmentEvidence> {
  const subset = doc.technical.mappings.filter(m => mappingIds.includes(m.id)).map(m => ({ id: m.id, fieldMappings: m.fieldMappings, goldenCases: m.goldenCases }));
  const results = await testMappings({ mappings: subset }) as Record<string, TechnicalCheckResult>;
  const contract = projectTechnicalContract(doc); let validation: ContractValidationResult | undefined;
  if (contract.ok === true) validation = { coveredContractDigest: contract.digest, ...validateContract({ contract: contract.contract }) };
  return { ...base, technicalChecks: { ...base.technicalChecks, ...results }, ...(validation ? { contractValidation: validation } : {}) };
}
export function packageEvidence(doc: EngagementDocument, audiences: Audience[], base: DAssessmentEvidence = emptyEvidence()): DAssessmentEvidence {
  const baseline = last(doc.history.baselines); const packages = { ...base.packages };
  for (const audience of audiences) { const p = generatePackage(doc, baseline.id, audience, { generatedAt: T_L, packageId: 'pkg_d0000001', training: true, technicalChecks: base.technicalChecks, contractValidation: base.contractValidation }); packages[audience] = { baselineId: baseline.id, audience, audienceDigest: p.audienceDigest, technicalEvidenceDigest: technicalEvidenceDigest(base) }; }
  return { ...base, packages };
}
export function simulationEvidence(doc: EngagementDocument, activityId: string, events: [string, string][], base: DAssessmentEvidence = emptyEvidence()): DAssessmentEvidence {
  const simulations = { ...base.simulations };
  for (const [eventId, outcomeId] of events) simulations[`${activityId}:${eventId}`] = { activityId, eventId, outcomeId, revision: doc.revision.number, coveredDigest: coveredDigest(doc) };
  return { ...base, simulations };
}

export interface Solved { document: EngagementDocument; evidence: DAssessmentEvidence; ops: string[] }
export type TaskSolver = (scenario: Scenario, state: Solved) => Promise<Solved> | Solved;
export const correct = (scenario: Scenario, taskId: string): TaskAnswers => { const t = scenario.tasks.find(x => x.id === taskId); if (!t) throw new Error(taskId); return { choices: Object.fromEntries(t.questions.map(q => [q.id, q.correctChoiceId])) }; };
