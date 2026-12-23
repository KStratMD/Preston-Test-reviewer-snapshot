import { randomBytes } from 'node:crypto';
import type { WorkbenchBinding } from '../ai/authority';
import type { RoleBinding } from '../ai/destination';
import type { MatchStatus } from '../ai/turn';
import type { EngagementDocument } from '../engagement/document';
import type { TechnicalCheckResult, ContractValidationResult } from '../engagement/readiness';
import type { Comparison } from '../engagement/persistence';
import type { Catalog } from '../design/catalog';
import type { CatalogBindings } from '../design/binding';
import type { DeepReadonly } from '../discovery/limits';
import type { SuggestionState } from '../design/suggestions/types';
import type { IntakeManifestState } from './aiManifest';
import type { AnswerReview, QuestionProjection, QuestionRequest } from './aiQuestions';
import { discardStage } from './aiUpload';

export const SESSION_CAP = 8;
export const IDLE_MS = 30 * 60 * 1000;
export const WARN_MS = 25 * 60 * 1000;
export interface PendingImport { sourceFormat: 'engagement' | 'raw_v1'; document: EngagementDocument; wholeFileDigest: string; report: { findings: string[]; warnings: string[]; executableValidation?: 'not_run'; validator?: { ok: boolean; issues: string[]; reasons: string[] } }; comparison: Comparison | null }
export interface SessionDesign { catalog: DeepReadonly<Catalog>; catalogDigest: string; bindings: CatalogBindings; bindingsDigest: string }
export interface Session { id: string; document: EngagementDocument; dirty: boolean; lastActivity: number; mutationEpoch:number; fenceReceipt?:{id:string;previous:number;epoch:number}; technicalChecks: Record<string, TechnicalCheckResult>; contractValidation?: ContractValidationResult; pendingImport?: PendingImport; design?: SessionDesign; suggestionState?: SuggestionState; intakeManifest?: IntakeManifestState; catalogGeneration: number; bindingsGeneration: number; onInvalidate?: () => void; onReclaim?: () => Promise<void> }
export interface SessionEnvelope { sessionId: string; revision: number; dirty: boolean; warnAt: string; expiresAt: string; serverNow: string; warnInMs: number; expiresInMs: number }

export type StoredAnswer = Readonly<{
  answerId: string;
  binding: WorkbenchBinding;
  original: EngagementDocument;
  command: QuestionRequest;
  fingerprint: string;
  projection: QuestionProjection;
  consentId: string;
  role: RoleBinding;
  review: AnswerReview;
  canSave: boolean;
  raw: unknown;
  requestDigest: string;
  matchStatus: Extract<MatchStatus, 'matched' | 'version_label'>;
}> & { kept: boolean };

export const questionAnswers = new WeakMap<Session, Map<string, StoredAnswer>>();

/** In-memory launch-local capacity; reclamation must succeed before reuse. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly reclaiming = new Map<string, Promise<void>>();
  private readonly inaccessible = new Set<string>();
  constructor(private readonly clock: () => number = Date.now) {}
  /** Read-only shared clock; authoring timestamps never define session deadlines. */
  nowMillis(): number { return this.clock(); }
  get size(): number { return this.sessions.size; }
  /** Synchronous admission check; no unknown or expired identity owns state. */
  isLive(id: string): boolean {
    const session=this.sessions.get(id);
    if (!session || this.inaccessible.has(id)) return false;
    if (this.clock()-session.lastActivity >= IDLE_MS) { void this.reclaim(id,session).catch((): undefined => undefined); return false; }
    return true;
  }
  getLive(id:string):Session|undefined {return this.isLive(id) ? this.sessions.get(id) : undefined;}

  /** Check liveness and run a synchronous action without an intervening await. */
  withLive<T>(session: Session, action: (current: Session, now: number) => T, activity = false): {ok:true; value:T} | {ok:false} {
    if (this.sessions.get(session.id) !== session || this.inaccessible.has(session.id)) return {ok:false};
    const now = this.clock();
    if (now - session.lastActivity >= IDLE_MS) {
      void this.reclaim(session.id,session).catch((): undefined => undefined);
      return {ok:false};
    }
    if (activity) session.lastActivity = now;
    return {ok:true,value:action(session,now)};
  }

  private async reclaim(id: string, session: Session): Promise<void> {
    const pending = this.reclaiming.get(id);
    if (pending) return pending;
    this.inaccessible.add(id);
    const work = Promise.resolve().then(async () => {
      await session.onReclaim?.();
      this.sessions.delete(id);
      this.inaccessible.delete(id);
    });
    this.reclaiming.set(id, work);
    // Register reclamation and make authority inaccessible BEFORE callbacks can
    // re-enter. Session-local data and launches disappear without awaiting a worker.
    session.design = undefined;
    delete session.suggestionState;
    delete session.intakeManifest;
    discardStage(session);
    questionAnswers.delete(session);
    try { session.onInvalidate?.(); } catch { /* A cleanup hook cannot strand reclamation. */ }
    try { await work; } finally { this.reclaiming.delete(id); }
  }

  async sweep(): Promise<string[]> {
    const now = this.clock();
    const expired = [...this.sessions].filter(([id, s]) => this.inaccessible.has(id) || now - s.lastActivity >= IDLE_MS);
    const results = await Promise.allSettled(expired.map(([id, s]) => this.reclaim(id, s)));
    return expired.filter((_, index) => results[index].status === 'fulfilled').map(([id]) => id);
  }
  async create(document: EngagementDocument): Promise<Session | undefined> {
    const sweep = this.sweep();
    if (this.sessions.size >= SESSION_CAP) await sweep;
    if (this.sessions.size >= SESSION_CAP) return undefined;
    let id: string;
    do { id = randomBytes(32).toString('hex'); } while (this.sessions.has(id));
    const session: Session = { id, document: structuredClone(document), dirty: true, lastActivity: this.clock(), mutationEpoch:0, technicalChecks: {}, catalogGeneration:0, bindingsGeneration:0 };
    this.sessions.set(id, session);
    return session;
  }
  async get(id: string, activity: boolean): Promise<Session | undefined> {
    const session = this.sessions.get(id);
    if (!session || this.inaccessible.has(id)) return undefined;
    if (this.clock() - session.lastActivity >= IDLE_MS) {
      try { await this.reclaim(id, session); } catch { /* Retain the inaccessible slot for retry. */ }
      return undefined;
    }
    if (activity) session.lastActivity = this.clock();
    return session;
  }
  async release(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session || this.reclaiming.has(id)) return false;
    await this.reclaim(id, session);
    return true;
  }
  /** Compare and make inaccessible in the same synchronous turn. */
  async releaseIf(session: Session, predicate: (current: Session) => boolean): Promise<'released'|'changed'|'missing'> {
    if (this.sessions.get(session.id) !== session || this.inaccessible.has(session.id)) return 'missing';
    if (this.clock() - session.lastActivity >= IDLE_MS) { void this.reclaim(session.id,session).catch((): undefined => undefined); return 'missing'; }
    if (!predicate(session)) return 'changed';
    await this.reclaim(session.id,session);
    return 'released';
  }
  envelope(session: Session): SessionEnvelope {
    const now = this.clock();
    return { sessionId: session.id, revision: session.document.revision.number, dirty: session.dirty, warnAt: new Date(session.lastActivity + WARN_MS).toISOString(), expiresAt: new Date(session.lastActivity + IDLE_MS).toISOString(), serverNow: new Date(now).toISOString(), warnInMs: Math.max(0, session.lastActivity + WARN_MS - now), expiresInMs: Math.max(0, session.lastActivity + IDLE_MS - now) };
  }
}
