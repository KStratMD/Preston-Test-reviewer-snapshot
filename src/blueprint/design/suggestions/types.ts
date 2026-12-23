import type { CatalogFieldType } from '../catalog';
import type { CatalogView } from '../binding';
import type { DeepReadonly } from '../../discovery/limits';
import type { EngagementDocument } from '../../engagement/document';
import type { FieldMapping } from '../../../domain/mapping/MappingContract';
import type { TechnicalCheckResult, ContractValidationResult } from '../../engagement/readiness';

export type FieldOption = { side: 'source' | 'target'; path: string; option: 'enum' | 'description' };

export interface RequestField {
  key: string;
  path: string;
  type: CatalogFieldType;
  required: boolean | null;
  isKey: boolean;
  readOnly: boolean | null;
  maxLength: number | null;
  enumValues?: string[];
  description?: string;
}

export interface SuggestionRequest {
  requestVersion: 1;
  task: 'field_mapping_suggestions';
  source: { objectKey: string; fields: RequestField[] };
  target: { objectKey: string; fields: RequestField[] };
  mappedTargetKeys: string[];
  allowedTransformations: ['direct', 'lookup'];
  optInKeys: string[];
}

/** Shape admitted by Task 10 response validation; adapter bodies remain unknown. */
export type Suggestion = {
  suggestionId: string;
  kind: 'field_mapping';
  sourceFieldKey: string;
  targetFieldKey: string;
  rationale: string;
} & (
  | { transformationType: 'direct'; lookup?: never }
  | { transformationType: 'lookup'; lookup: { entries: { from: string; to: string }[]; defaultValue?: string } }
);

export type SuggestionAttempt =
  | { kind: 'ok'; body: unknown }
  | { kind: 'unavailable'; reason: 'not_configured' | 'cancelled' | 'deadline' | 'adapter_failure' | 'replay_entry_missing' | 'replay_entry_reused' };

export type LiveDescriptor = Readonly<{
  adapterId: string;
  mode: 'live';
  egress: 'provider';
  provenance: 'live_model';
  dataUseRow: 'A5';
  destination: string;
  model: string;
  scriptId: null;
  scriptSha256: null;
}>;

export type SuggestionAdapterDescriptor = LiveDescriptor | Readonly<{
  adapterId: string;
  egress: 'none';
} & (
  | { mode: 'inert'; dataUseRow: 'A4'; provenance: 'none'; scriptId: null; scriptSha256: null }
  | { mode: 'replay'; dataUseRow: 'A5'; provenance: 'scripted_mock'; scriptId: string; scriptSha256: string }
)>;

export interface AttemptBinding {
  sessionId: string;
  sessionInstanceId: string;
  mutationEpoch: number;
  documentGeneration: number;
  revision: number;
  mappingId: string;
  mappingDesignDigest: string;
  catalogDigest: string;
  catalogGeneration: number;
  bindingsDigest: string;
  bindingsGeneration: number;
  requestDigest: string;
}
export interface SuggestionSnapshot { digest: string; generation: number }
export interface SuggestionContext { revision: number; snapshot: SuggestionSnapshot; mutationEpoch: number }
export interface SuggestionCommittedIdentity { documentDigest: string; snapshot: SuggestionSnapshot }
export interface HostFence { epoch: number; signal?: AbortSignal }
declare const opaqueSuggestionState: unique symbol;
/** Only pending.ts can create or inspect this session-local capability. Never serialize it. */
export interface SuggestionState { readonly [opaqueSuggestionState]: never }
/** Host-only preparation; install state atomically before nonthrowing cleanup. */
export interface SuggestionInvalidation {
  readonly state: SuggestionState;
  afterInstall(): void;
}
export interface SuggestionHostState {
  document: DeepReadonly<EngagementDocument>;
  documentDigest: string;
  sessionId: string;
  sessionInstanceId: string;
  mutationEpoch: number;
  documentGeneration: number;
  snapshot: SuggestionSnapshot;
  view: CatalogView | null;
  catalogDigest: string | null;
  catalogGeneration: number;
  bindingsDigest: string | null;
  bindingsGeneration: number;
  lifecycle: 'live' | 'closed' | 'expired';
  expiresAt: number;
  technicalChecks: DeepReadonly<Record<string, TechnicalCheckResult>>;
  contractValidation: DeepReadonly<ContractValidationResult> | undefined;
  suggestionState: SuggestionState;
}
export interface SuggestionTransition<T> {
  next: SuggestionHostState;
  value: T;
  /** Coordinator-only absolute DesignClock ms. Host refuses install when clock.now() >= commitDeadlineAt. */
  commitDeadlineAt?: number;
}
/** Internal host-to-coordinator refusal. It never contains receipt data. */
export class SuggestionCommitDeadlineError extends Error {}
/** Host queues/re-fetches the exact live instance, supplies a deeply immutable current
 * view, invokes transition synchronously once, rejects thenables and validates next.
 * After all callbacks it rechecks identity/epoch/liveness/expiry and the proposal
 * deadline on the same injected DesignClock LAST, then installs document + sidecar synchronously together. No partial
 * install or evidence override is permitted, including when validation throws.
 * Host-derived document identity and snapshot must use the same pure derivation
 * for current state, proposed installation and returned success context. They
 * depend on document/session/generation, never technical evidence, activity or
 * release bookkeeping: explicitly clearing checks leaves these tokens unchanged. */
export interface SuggestionSessionHost {
  /** Trusted synchronous pure host operation, never supplied by a wire command.
   * Derive using this session's existing snapshot semantics and owned generation.
   * Host independently re-derives/validates these values before final install. */
  committedIdentity(document: DeepReadonly<EngagementDocument>): SuggestionCommittedIdentity;
  transact<T>(fence: HostFence, transition: (current: DeepReadonly<SuggestionHostState>) => SuggestionTransition<T>): Promise<T>;
}
export type SuggestionError = 'invalid_request' | 'attempt_missing' | 'unknown_mapping' | 'stale_revision' | 'stale_snapshot' | 'mutation_epoch_changed' | 'stale_binding' | 'preview_missing' | 'preview_expired' | 'preview_mismatch' | 'in_flight' | 'not_ready' | 'already_accepted' | 'evidence_present' | 'request_too_large' | 'response_too_large' | 'unbound' | 'unknown_opt_in' | 'unknown_suggestion' | 'mapping_limit' | 'invalid_candidate' | 'commit_failed' | 'repair_original_too_large' | 'repair_measurement_unavailable' | 'repair_confirmation_required' | 'attempt_quota' | 'not_configured' | 'operation_failed';
export const SUGGESTION_HTTP_STATUS = Object.freeze({
  invalid_request: 400, attempt_missing: 404, unknown_mapping: 404,
  stale_revision: 409, stale_snapshot: 409, mutation_epoch_changed: 409, stale_binding: 409, preview_missing: 409, preview_expired: 409, preview_mismatch: 409, in_flight: 409, not_ready: 409, already_accepted: 409, evidence_present: 409,
  request_too_large: 413, response_too_large: 413, unbound: 422, unknown_opt_in: 422, unknown_suggestion: 422, mapping_limit: 422, invalid_candidate: 422, commit_failed: 422, repair_original_too_large: 422, repair_measurement_unavailable: 422, repair_confirmation_required: 422,
  attempt_quota: 429, not_configured: 503, operation_failed: 500,
} satisfies Record<SuggestionError, number>);
export type SuggestionFailure = { ok: false; error: SuggestionError };
/** The trusted host may use this closed error when refusing a fence before transition. */
export class SuggestionHostError extends Error {
  constructor(readonly code: 'mutation_epoch_changed' | 'stale_binding') { super(code); this.name = 'SuggestionHostError'; }
}
export type SuggestionResult<T> = T | SuggestionFailure;
interface Expected { expectedRevision: number; expectedSnapshot: SuggestionSnapshot }
export interface RequestPreviewCommand extends Expected { kind: 'request'; mappingId: string; optInKeys: string[] }
export interface DispatchCommand extends Expected { requestPreviewId: string; requestDigest: string }
export interface SelectionPreviewCommand extends Expected { kind: 'selection'; attemptId: string; suggestionIds: string[] }
export interface AcceptCommand extends Expected { attemptId: string; selectionPreviewId: string; selectionDigest: string; reviewerRole: string }
export interface StatusCommand { attemptId?: string }
export interface CancelCommand { attemptId: string }
export type PreviewCommand = RequestPreviewCommand | SelectionPreviewCommand;
export type AttemptIssue = { code: 'invalid_response' | 'invalid_candidate' | 'response_too_large'; suggestionIndex?: number };
export type AttemptStatus =
  | { state: 'running' }
  | { state: 'ready'; batchDigest: string; suggestions: DeepReadonly<Suggestion[]> }
  | { state: 'unavailable'; reason: Exclude<Extract<SuggestionAttempt, { kind: 'unavailable' }>['reason'], 'cancelled'> }
  | { state: 'rejected'; reason: AttemptIssue['code']; issues: AttemptIssue[]; issuesOmitted: number }
  | { state: 'stale'; reason: 'binding_changed' }
  | { state: 'cancelled'; reason: 'operator_cancelled' | 'adapter_cancelled' }
  | { state: 'accepted'; selectionDigest: string; revision: number };
export interface RequestPreviewResponse {
  ok: true; context: SuggestionContext; kind: 'request'; requestPreviewId: string; requestDigest: string; canonicalRequest: string;
  fields: { key: string; path: string; enumAvailable: boolean }[]; optInKeys: string[];
}
export interface DispatchResponse { ok: true; context: SuggestionContext; attemptId: string; state: 'running' }
export interface StatusResponse { ok: true; context: SuggestionContext; attemptId: string | null; result: AttemptStatus | null }
export interface SelectionProjection {
  attemptId: string; selectionPreviewId: string; selectionDigest: string; suggestionIds: readonly string[]; fieldMappings: DeepReadonly<FieldMapping[]>;
}
export type SelectionPreviewResponse<Presentation> = { ok: true; context: SuggestionContext; kind: 'selection'; diagnostics: Presentation } & SelectionProjection;
export interface AcceptResponse { ok: true; context: SuggestionContext; attemptId: string; result: Extract<AttemptStatus, { state: 'accepted' }> }
export interface SuggestionSession<Presentation> {
  /** Pure preparation. The host fences the exact input token at final installation. */
  prepareInvalidation(state: SuggestionState): SuggestionInvalidation;
  previewRequest(command: unknown, fence: HostFence): Promise<SuggestionResult<RequestPreviewResponse>>;
  request(command: unknown, fence: HostFence): Promise<SuggestionResult<DispatchResponse>>;
  status(attemptId: string | undefined, fence: HostFence): Promise<SuggestionResult<StatusResponse>>;
  cancel(attemptId: string, fence: HostFence): Promise<SuggestionResult<StatusResponse>>;
  previewSelection(command: unknown, fence: HostFence): Promise<SuggestionResult<SelectionPreviewResponse<Presentation>>>;
  acceptDesignSuggestions(command: unknown, fence: HostFence): Promise<SuggestionResult<AcceptResponse>>;
  /** Permanent full-session teardown; same-session replacement uses preparation. */
  destroy(): void;
}
