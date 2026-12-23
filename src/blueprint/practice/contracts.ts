// Guided-practice C: the single definition site for practice limits, closed identifiers, structured answers, attempts,
// progress, evidence and session DTO types. No runtime dependency on other practice modules, so Task 1/2 modules never
// import a later task's module. Browser code mirrors only the command/section tuples it needs.
import { z } from 'zod';
import type { EngagementDocument } from '../engagement/document';
import type { ContractValidationResult, Readiness, TechnicalCheckResult } from '../engagement/readiness';
import type { Audience } from '../engagement/packages/projection';
import { D2_COMMANDS, D_PATHS } from './versionPolicy';
import type { LegacyExportMarker } from './legacyExports';

export const SCENARIO_SCHEMA_VERSION = 1 as const;
export const CURRICULUM_VERSION = 1 as const;
export const GRADER_VERSION = 1 as const;
export const PRACTICE_FORMAT = 'squire-practice' as const;
export const PRACTICE_SCHEMA_VERSION = 1 as const;
export const PRACTICE_SUFFIX = '.squire-practice.json';
export const REPORT_FORMAT = 'squire-learning-report' as const;
export const REPORT_SCHEMA_VERSION = 1 as const;
export const REPORT_SUFFIX = '.squire-learning-report.json';
export const REPORT_STATEMENT = 'local learning evidence — not identity verification, customer acceptance or execution permission';

const KiB = 1024; const MiB = 1024 * KiB;
/** Plan C §3 fixed conservative limits. Intentionally stricter than P2's 5 MiB document bound; widening needs owner/reviewer approval. */
export const LIMITS = Object.freeze({
  bodyBytes: MiB, inFlight: 8, connections: 20, requestTimeoutMs: 30_000, headersTimeoutMs: 10_000,
  sessions: 4, idleMs: 30 * 60_000, warnMs: 25 * 60_000, sweepMs: 30_000,
  practiceFileBytes: 256 * KiB, documentBytes: 96 * KiB, progressBytes: 60 * KiB, headerReserveBytes: 4 * KiB,
  tasks: 12, anchors: 64, attemptsPerTask: 5, questionsPerTask: 5, choicesPerQuestion: 6, hints: 3, reflectionChars: 500, keyChars: 64,
  counter: 1_000_000,
  workerInputBytes: MiB, workerOutputBytes: MiB, workerDeadlineMs: 5_000,
});
/** Fixed-width probe so the measured size equals the eventual save size (as P2 documentBounds does). */
export const SAVED_AT_PROBE = '2000-01-01T00:00:00.000Z';

/** Closed identifier grammar for task, anchor, criterion, question and choice keys. */
export const KEY_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
export const Key = z.string().regex(KEY_PATTERN);
export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const Counter = z.number().int().min(0).max(LIMITS.counter);
/** Canonical UTC timestamp exactly as `Date#toISOString` writes it, and a real calendar instant. Restored history can therefore carry no free text in a timestamp field. */
export const Timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => { const time = Date.parse(value); return Number.isFinite(time) && new Date(time).toISOString() === value; });

export const SECTION_IDS = ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-technical', 'section-readiness', 'section-packages'] as const;
export type SectionId = typeof SECTION_IDS[number];
export const CONTEXT_FIELDS = ['context.purpose', 'context.currentProcess', 'context.deliveryProcess', 'context.responsibleStaffRole'] as const;
export type ContextField = typeof CONTEXT_FIELDS[number];
/** The closed practice command table. B's `acceptance` and `v1Projection` never enter it. */
export const PRACTICE_COMMANDS = ['edit', 'questionBank', 'baseline', 'packages', 'testMappings'] as const;
export type PracticeCommand = typeof D2_COMMANDS[number];
/** Every authoring operation of `EngagementEditSchema`, spelled out (a test pins set equality with the schema). */
export const AUTHORING_OPS = ['set_context', 'set_profile', 'set_delivery_fields', 'set_technical_fields', 'set_interview_notes', 'add_record', 'update_record', 'retire_record', 'delete_record', 'add_link', 'remove_link', 'mark_shareable', 'promote_response', 'resolve_contradiction', 'supersede_decision', 'set_capability_intention', 'remove_capability_intention', 'disposition_condition', 'revoke_acceptance', 'disposition_import_findings'] as const;
export type AuthoringOp = typeof AUTHORING_OPS[number];
export const PRACTICE_PATHS = ['discovery'] as const;
export type PracticePath = typeof D_PATHS[number];
export const PRACTICE_OPERATIONS = ['assess', 'assess_all', 'parse_practice_file', 'generate_package', 'verify_package_acceptance', 'test_mappings', 'validate_contract', 'v1_projection', 'legacy_exports', 'simulation'] as const;
export type PracticeOperation = typeof PRACTICE_OPERATIONS[number];

// Structured answers: finite choices per question plus an optional ungraded reflection.
export const TaskAnswersSchema = z.object({ choices: z.record(Key, Key), reflection: z.string().max(LIMITS.reflectionChars).optional() }).strict();
export type TaskAnswers = z.infer<typeof TaskAnswersSchema>;
export const EMPTY_ANSWERS: TaskAnswers = Object.freeze({ choices: Object.freeze({}) }) as TaskAnswers;

export const CriterionStatus = z.enum(['met', 'not_met']);
export const QuestionStatus = z.enum(['correct', 'incorrect', 'unanswered']);
/** Learning history only: no explanatory prose, response text or mapping payload. Restored attempts are never current. */
export const AttemptSchema = z.object({
  taskId: Key, attempt: z.number().int().min(1).max(LIMITS.counter), at: Timestamp,
  scenarioVersion: z.number().int().min(1), curriculumVersion: z.number().int().min(1), graderVersion: z.number().int().min(1),
  revision: z.number().int().min(1).max(LIMITS.counter), coveredDigest: Sha256, epoch: Counter, evidenceGen: Counter,
  outcome: z.enum(['passed', 'not_met']),
  criteria: z.array(z.object({ id: Key, status: CriterionStatus }).strict()).max(32),
  failedAnchors: z.array(Key).max(LIMITS.anchors),
  questions: z.array(z.object({ id: Key, status: QuestionStatus }).strict()).max(LIMITS.questionsPerTask),
  selectedChoices: z.record(Key, Key),
  assisted: z.boolean(), hintsUsed: z.number().int().min(0).max(LIMITS.hints), restored: z.boolean(),
}).strict();
export type Attempt = z.infer<typeof AttemptSchema>;
export const TaskProgressSchema = z.object({
  answers: TaskAnswersSchema, hintsUsed: z.number().int().min(0).max(LIMITS.hints), assisted: z.boolean(),
  attempts: z.array(AttemptSchema).max(LIMITS.attemptsPerTask), totalAttempts: Counter,
}).strict();
export type TaskProgress = z.infer<typeof TaskProgressSchema>;
export const ProgressSchema = z.object({ currentTaskId: Key, tasks: z.record(Key, TaskProgressSchema) }).strict();
export type Progress = z.infer<typeof ProgressSchema>;

export interface LastPackage { baselineId: string; audience: Audience; audienceDigest: string; technicalEvidenceDigest?: string }
/**
 * Ephemeral server evidence (plan D §3.2); never file authority and never imported from progress. c1 assessment reads
 * only `lastPackage`; d2 assessment reads the D fields, each defaulting to empty when absent.
 * - `packages`: at most one marker per audience, from an actual successful generation.
 * - `technicalChecks` / `contractValidation`: server results bound to their design/contract digests.
 * - `restoredSession`: set on successful restore adoption; proves valid reopening only.
 * - `simulations`: finite fixture-only outcomes keyed `activityId:eventId`, bound to the document revision and covered digest.
 */
export interface SimulationMarker { activityId: string; eventId: string; outcomeId: string; revision: number; coveredDigest: string }
export interface DAssessmentEvidence {
  legacyExport?: LegacyExportMarker;
  packages: Partial<Record<Audience, LastPackage>>;
  technicalChecks: Record<string, TechnicalCheckResult>;
  contractValidation?: ContractValidationResult;
  restoredSession: boolean;
  simulations: Partial<Record<string, SimulationMarker>>;
}
export interface PracticeEvidence extends Partial<DAssessmentEvidence> { lastPackage?: LastPackage }
/** d2 evidence with every absent field at its empty default. */
export const dEvidence = (evidence: PracticeEvidence): DAssessmentEvidence => ({ ...(evidence.legacyExport ? { legacyExport: evidence.legacyExport } : {}), packages: evidence.packages ?? {}, technicalChecks: evidence.technicalChecks ?? {}, ...(evidence.contractValidation ? { contractValidation: evidence.contractValidation } : {}), restoredSession: evidence.restoredSession === true, simulations: evidence.simulations ?? {} });

// Assessment output. Feedback is typed data (enums, counts, booleans), never echoed free text.
export type CriterionFeedback =
  | { kind: 'count'; actual: number; required: number }
  | { kind: 'findings'; codes: string[] }
  | { kind: 'reason'; reason: 'missing' | 'empty' | 'unexpected_value' | 'not_resolved' | 'decision_invalid' | 'provenance_missing' | 'link_missing' | 'no_baseline' | 'baseline_stale' | 'package_missing' | 'package_wrong_baseline' | 'package_wrong_audience' | 'package_digest_mismatch' | 'private_value_exposed' | 'package_unavailable' | 'canon_mismatch' | 'mapping_invalid' | DReason };
export type DReason = 'no_match' | 'ambiguous' | 'obligation_unmet' | 'overwritten' | 'old_link_retained' | 'contract_invalid' | 'validation_missing' | 'validation_stale' | 'check_missing' | 'check_stale' | 'check_failed' | 'not_repaired' | 'not_dispositioned' | 'history_missing' | 'profile_mismatch' | 'reason_missing' | 'projection_unexpected' | 'evidence_missing' | 'evidence_stale' | 'not_integration_ready' | 'package_evidence_stale';
export interface CriterionTarget { section: SectionId; recordType?: string; recordId?: string; fields?: ContextField[] }
export interface CriterionResult { id: string; kind: string; status: 'met' | 'not_met'; feedback?: CriterionFeedback; target?: CriterionTarget }
export interface AnchorResult { id: string; kind: string; status: 'met' | 'not_met' }
export interface QuestionResult { id: string; status: 'correct' | 'incorrect' | 'unanswered' }
export interface TaskAssessment {
  taskId: string; passed: boolean; revision: number; coveredDigest: string;
  criteria: CriterionResult[]; anchors: AnchorResult[]; failedAnchors: string[]; questions: QuestionResult[];
}

/** The persisted part of a session: exactly what a practice save carries besides its fixed header. */
export interface PracticeState { document: EngagementDocument; checkpoint: EngagementDocument; progress: Progress; epoch: number; mode?: 'playground' }

// Worker payload shapes (Task 3 runner). Scenarios are named by allowlisted ID/version, never copied or located by path.
export interface ScenarioRef { scenarioId: string; scenarioVersion: number }
export interface AssessRequest extends ScenarioRef { document: EngagementDocument; taskId: string; answers: TaskAnswers; evidence: PracticeEvidence }
export interface AssessAllRequest extends ScenarioRef { document: EngagementDocument; answers: Record<string, TaskAnswers>; evidence: PracticeEvidence }
export interface ParsePracticeRequest { raw: string }
export type ParsePracticeResponse = { ok: true; scenarioId: string; scenarioVersion: number; state: PracticeState } | { ok: false; code: PracticeFileErrorCode; message: string };
export interface GeneratePackageRequest extends ScenarioRef { document: EngagementDocument; baselineId: string; audience: Audience; generatedAt: string; packageId: string }
export interface GeneratePackageResponse { artifacts: Record<string, string>; manifest: unknown; audienceDigest: string }
export type PracticeFileErrorCode = 'too_large' | 'invalid_json' | 'too_deep' | 'wrong_format' | 'unsupported_version' | 'invalid_structure' | 'invalid_document' | 'scenario_mismatch' | 'invalid_progress' | 'budget_exceeded';

// Session DTOs (Task 3 API / Task 4 adapter). Server-relative timing offsets only.
export interface PracticeEnvelope {
  mode?: 'playground'; scenarioSchemaVersion?: number; practiceSchemaVersion?: number; curriculumVersion?: number; graderVersion?: number;
  sessionId: string; scenarioId: string; scenarioVersion: number; path: PracticePath;
  revision: number; epoch: number; evidenceGen: number; coachEvidenceGen?: number; dirty: boolean; restored: boolean;
  warnAt: string; expiresAt: string; serverNow: string; warnInMs: number; expiresInMs: number;
}
export interface LessonQuestionDTO { id: string; kind: string; prompt: string; choices: { id: string; text: string }[] }
export interface LessonTaskDTO { id: string; conceptOnly?: boolean; title: string; objective: string; instructions: string[]; prerequisites: string[]; section: SectionId; questions: LessonQuestionDTO[]; hintCount: number; reflectionPrompt: string; classifierSupported?: boolean }
export interface TaskStateDTO { taskId: string; answers: TaskAnswers; hintsUsed: number; hints: string[]; assisted: boolean; totalAttempts: number; attempts: Attempt[]; current: 'passed' | 'not_met' | 'stale' | 'none' }
/** Presentation hints only; the API independently gates every command. */
export interface VisibleDTO { sections: SectionId[]; commands: PracticeCommand[]; capabilityIntentions: boolean }
export interface LessonActivityDTO { activityId: string; label: string; events: { id: string; label: string }[]; choices: { id: string; label: string }[]; tasks: { taskId: string; eventIds: string[] }[] }
export interface LessonDTO { scenarioId: string; scenarioVersion: number; title: string; synopsis: string; path: PracticePath; currentTaskId: string; tasks: LessonTaskDTO[]; progress: TaskStateDTO[]; hasPackage: boolean; visible: VisibleDTO; mode?: 'practice' | 'simulation'; activities?: LessonActivityDTO[]; unaidedEvaluation?: true }
export interface PracticeSessionDTO { ok: true; session: PracticeEnvelope; document: EngagementDocument; readiness: Readiness; lesson: LessonDTO }
