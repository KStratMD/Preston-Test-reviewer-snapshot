import type { EngagementDocument } from '../../engagement/document';
import type { ContractValidationResult, Readiness, TechnicalCheckResult } from '../../engagement/readiness';
import type { AttemptStatus, RequestPreviewResponse, SelectionPreviewResponse } from '../../design/suggestions/types';
import type { Diagnostic } from '../../design/diagnostics';

export interface SuggestionReviewState {
  configured: boolean;
  mappingId: string | null;
  requestPreview: RequestPreviewResponse | null;
  dispatchReady: boolean;
  attemptId: string | null;
  attemptRequestDigest: string | null;
  result: AttemptStatus | null;
  selectionPreview: SelectionPreviewResponse<{ before: Diagnostic[]; beforeOmitted: number; after: Diagnostic[]; afterOmitted: number }> | null;
  working: boolean;
  acceptBlocked: boolean;
  recoveryPending: boolean;
}

export type Blocked = 'recovery_required' | 'conflict' | 'uncertain' | null;
export interface Snapshot {
  document: EngagementDocument | null;
  readiness: Readiness | null;
  technicalChecks: Readonly<Record<string, TechnicalCheckResult>> | null;
  contractValidation: ContractValidationResult | null;
  revision: number | null;
  dirty: boolean;
  pending: Readonly<Record<string, string>>;
  pendingVersion: number;
  busy: boolean;
  blocked: Blocked;
  editUncertain: boolean;
  editConflict: boolean;
  message: string;
  suggestions?: Readonly<SuggestionReviewState> | null;
}
export type AuthoringOutcome = { ok: boolean; status?: number; stale?: boolean;
  duplicate?: boolean; evidencePresent?: boolean; error?: string; message?: string;
  documentTooLarge?: boolean; repairRequired?: boolean; needsFullReview?: boolean };
export type PackageVerificationInput =
  | { kind: 'zip'; zipBase64: string }
  | { kind: 'manifest'; manifestJson: string };
export interface SharedAdapter {
  snapshot(): Readonly<Snapshot>;
  subscribe(listener: (snapshot: Readonly<Snapshot>) => void): () => void;
  dispose(): void;
  setPending(key: string, value: string): boolean;
  discardPending(): boolean;
  editContext(): Promise<AuthoringOutcome>;
  applySection(section: string): Promise<AuthoringOutcome>;
  removeEvidence(id: string): Promise<AuthoringOutcome>;
  removeIntention(id: string): Promise<AuthoringOutcome>;
  addBankQuestion(entry: { path: string; question: string }): Promise<AuthoringOutcome>;
  recordAcceptance(verification?: PackageVerificationInput): Promise<AuthoringOutcome>;
  createBaseline(): Promise<AuthoringOutcome>;
  previewDesignSuggestions?(mappingId: string, optInKeys: string[]): Promise<AuthoringOutcome>;
  requestDesignSuggestions?(): Promise<AuthoringOutcome>;
  pollDesignSuggestions?(): Promise<AuthoringOutcome>;
  cancelDesignSuggestions?(): Promise<AuthoringOutcome>;
  previewDesignSuggestionSelection?(suggestionIds: string[]): Promise<AuthoringOutcome>;
  acceptDesignSuggestions?(reviewerRole: string): Promise<AuthoringOutcome>;
  discardDesignSuggestions?(): Promise<void>;
  invalidateDesignSuggestionSelection?(): Promise<void>;
}
