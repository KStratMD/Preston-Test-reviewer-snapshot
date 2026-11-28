import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import * as types from 'node:util/types';
import { createCatalogView } from '../design/binding';
import { diagnoseMappings, DIAGNOSTIC_CODES } from '../design/diagnostics';
import { mappingTestReviewStatus } from '../design/testReview';
import { createDesignSuggestionAdapter, type DesignSuggestionAdapter } from '../design/suggestions/adapter';
import { boundedJson } from '../design/suggestions/json';
import { createSuggestionSession, createSuggestionState, normalizeDescriptor } from '../design/suggestions/pending';
import { SuggestionCommitDeadlineError, SuggestionHostError, type HostFence, type SuggestionHostState, type SuggestionSessionHost, type SuggestionInvalidation, type SuggestionAdapterDescriptor } from '../design/suggestions/types';
import { DESIGN_LIMITS, type DesignClock } from '../design/limits';
import { deepFreeze, type DeepReadonly } from '../discovery/limits';
import type { AuthoringDeps } from '../engagement/authoring';
import { canonicalize, digestCanonical } from '../engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument } from '../engagement/document';
import { checkDocumentBounds, measureSavedBytes, verifyDocumentAttachments } from '../engagement/documentBounds';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { validateReferences } from '../engagement/references';
import { IDLE_MS, type Session, type SessionStore } from './sessions';

type Current = DeepReadonly<SuggestionHostState>;
const Diagnostic = z.object({code:z.enum(DIAGNOSTIC_CODES),severity:z.enum(['attention','advisory']),mappingId:z.string().min(1).max(64),fieldMappingIndex:z.number().int().nonnegative().optional(),message:z.string(),nextAction:z.string(),basis:z.object({mappingDesignDigest:z.string().regex(/^[a-f0-9]{64}$/),catalogDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),bindingsDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable()}).strict()}).strict();
const DiagnosticResult = z.object({diagnostics:z.array(Diagnostic).max(DESIGN_LIMITS.diagnostics.maxDiagnostics),omitted:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).strict();
function validatedDiagnostics(result:unknown) { return DiagnosticResult.parse(boundedJson(result,DESIGN_LIMITS.suggestions.maxHttpResponseBytes)); }

function dataRecord(value:object, allowed:readonly string[]):boolean {
  if (![null,Object.prototype].includes(Object.getPrototypeOf(value))) return false;
  return Reflect.ownKeys(value).every(key=>{
    if(typeof key!=='string'||!allowed.includes(key))return false;
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    return !!descriptor && 'value' in descriptor;
  });
}
const protectedKeys = ['sessionId', 'sessionInstanceId', 'mutationEpoch', 'documentGeneration', 'view', 'catalogDigest', 'catalogGeneration', 'bindingsDigest', 'bindingsGeneration', 'lifecycle', 'expiresAt', 'technicalChecks', 'contractValidation'] as const;
/** Session-local capability adapter. Neither HTTP payloads nor serialized documents own it. */
export function createWorkbenchSuggestions(deps: {
  store: SessionStore; authoring: AuthoringDeps; generation(id: string): number;
  enqueue<T>(id: string, action: () => T | Promise<T>): Promise<T>;
  adapter?: DesignSuggestionAdapter; schedule?: DesignClock['schedule'];
}) {
  const clock: DesignClock = { now: () => deps.store.nowMillis(), schedule: deps.schedule ?? ((ms, run) => { const timer = setTimeout(run, ms); timer.unref(); return () => clearTimeout(timer); }) };
  const sourceAdapter = deps.adapter ?? createDesignSuggestionAdapter({ mode: 'inert' });
  // Descriptor members are scalar/readonly; this narrows the legacy
  // DeepReadonly null typing under the repository non-strict compiler.
  const descriptor = normalizeDescriptor(sourceAdapter) as SuggestionAdapterDescriptor;
  const adapter: DesignSuggestionAdapter = {descriptor,suggest:sourceAdapter.suggest.bind(sourceAdapter)};
  const entries = new WeakMap<Session, ReturnType<typeof construct>>();
  const identity = (session: Session, document: DeepReadonly<EngagementDocument>) => ({ documentDigest: digestCanonical(document), snapshot: { digest: digestCanonical({ sessionId: session.id, document }), generation: deps.generation(session.id) } });
  function construct(session: Session) {
    const instance = randomBytes(32).toString('hex');
    let cached: { raw: EngagementDocument; document: DeepReadonly<EngagementDocument> } | undefined;
    session.suggestionState ??= createSuggestionState();
    let owned: Session | undefined = session;
    const owner = () => { if (!owned) throw new SuggestionHostError('stale_binding'); return owned; };
    const requireFence = (fence: HostFence) => {
      const session = owner();
      if (deps.store.getLive(session.id) !== session || fence.signal?.aborted) throw new SuggestionHostError('stale_binding');
      if (session.mutationEpoch !== fence.epoch) throw new SuggestionHostError('mutation_epoch_changed');
    };
    const host: SuggestionSessionHost = {
      committedIdentity: document => identity(owner(), document),
      transact: async (fence, transition) => deps.enqueue(owner().id, () => {
        const session = owner();
        requireFence(fence);
        const raw = session.document, state = session.suggestionState, design = session.design;
        const designDigest = digestCanonical(design ?? null);
        if (!state) throw new SuggestionHostError('stale_binding');
        const initial = identity(session, raw);
        if (!cached || cached.raw !== raw || digestCanonical(cached.document) !== initial.documentDigest) cached = { raw, document: deepFreeze(structuredClone(raw)) };
        const evidenceDigest = digestCanonical({ checks: session.technicalChecks, contract: session.contractValidation ?? null });
        const checks = session.technicalChecks, contract = session.contractValidation;
        const current: Current = Object.freeze({
          document: cached.document, ...initial, snapshot:Object.freeze(initial.snapshot), sessionId: session.id, sessionInstanceId: instance,
          mutationEpoch: session.mutationEpoch, documentGeneration: deps.generation(session.id),
          view: design ? createCatalogView(raw, design.catalog, design.catalogDigest, design.bindings) : null,
          catalogDigest: design?.catalogDigest ?? null, catalogGeneration: session.catalogGeneration,
          bindingsDigest: design?.bindingsDigest ?? null, bindingsGeneration: session.bindingsGeneration,
          lifecycle: 'live', expiresAt: session.lastActivity + IDLE_MS,
          technicalChecks: deepFreeze(structuredClone(checks)), contractValidation: contract === undefined ? undefined : deepFreeze(structuredClone(contract)), suggestionState: state,
        });
        const proposal = transition(current);
        if (!proposal || types.isProxy(proposal) || types.isPromise(proposal) || !dataRecord(proposal,['next','value','commitDeadlineAt']) || 'then' in proposal) throw Error('invalid transition');
        const next = proposal.next;
        if (!next || types.isProxy(next) || !dataRecord(next,Object.keys(current)) || Reflect.ownKeys(next).length !== Object.keys(current).length) throw Error('invalid next state');
        for (const key of protectedKeys) if (next[key] !== current[key]) throw Error('host state override');
        const deadline = proposal.commitDeadlineAt;
        if (deadline !== undefined && (typeof deadline !== 'number' || !Number.isFinite(deadline))) throw Error('invalid deadline');
        // This pure operation validates the opaque token's coordinator ownership.
        coordinator.prepareInvalidation(next.suggestionState);
        const changed = next.document !== current.document;
        let document = raw;
        const derived = identity(session, next.document);
        if (next.documentDigest !== derived.documentDigest || next.snapshot.digest !== derived.snapshot.digest || next.snapshot.generation !== derived.snapshot.generation) throw Error('identity mismatch');
        if (changed) {
          if (Object.keys(checks).length || contract !== undefined) throw Error('evidence override');
          const parsed = EngagementDocumentSchema.safeParse(next.document);
          if (!parsed.success || checkDocumentBounds(parsed.data).length || validateReferences(parsed.data).length) throw Error('invalid document');
          const measured = measureSavedBytes(parsed.data, '2000-01-01T00:00:00.000Z');
          const attachments = verifyDocumentAttachments(parsed.data);
          if (measured.status !== 'ok' || measured.bytes > MAX_DOCUMENT_BYTES || !attachments.ok || attachments.attachmentErrors.some(e => e.length) || attachments.baselineErrors.some(e => e.length)) throw Error('invalid custody');
          if (parsed.data.revision.number !== current.document.revision.number + 1 || parsed.data.engagementId !== current.document.engagementId || canonicalize(parsed.data.history) !== canonicalize(current.document.history) || canonicalize(parsed.data.attachments) !== canonicalize(current.document.attachments) || canonicalize(parsed.data) !== canonicalize(next.document)) throw Error('invalid document transition');
          document = deepFreeze(parsed.data) as EngagementDocument;
        }
        const value = boundedJson(proposal.value, DESIGN_LIMITS.suggestions.maxHttpResponseBytes);
        // Finish all derivation before the final clock/liveness check. Raw identity
        // and evidence are re-derived to catch mutation during trusted callbacks.
        if (digestCanonical(design ?? null) !== designDigest || digestCanonical(raw) !== initial.documentDigest || digestCanonical({ checks: session.technicalChecks, contract: session.contractValidation ?? null }) !== evidenceDigest) throw new SuggestionHostError('stale_binding');
        const installed = deps.store.withLive(session, (live, now) => {
          if (fence.signal?.aborted || live.document !== raw || live.suggestionState !== state || live.design !== design || live.technicalChecks !== checks || live.contractValidation !== contract || live.catalogGeneration !== current.catalogGeneration || live.bindingsGeneration !== current.bindingsGeneration || deps.generation(live.id) !== current.documentGeneration || live.lastActivity + IDLE_MS !== current.expiresAt) throw new SuggestionHostError('stale_binding');
          if (live.mutationEpoch !== fence.epoch) throw new SuggestionHostError('mutation_epoch_changed');
          if (deadline !== undefined && now >= deadline) throw new SuggestionCommitDeadlineError();
          live.document = document;
          live.suggestionState = next.suggestionState;
          if (changed) { live.dirty = true; live.lastActivity = now; cached = { raw: document, document }; }
          return value;
        }, false);
        if (!installed.ok) throw new SuggestionHostError('stale_binding');
        return installed.value;
      }),
    };
    const coordinator = createSuggestionSession(host, {
      adapter, clock, newId: () => randomBytes(32).toString('hex'), authoring: deps.authoring,
      presentSelection: (current, projection, mappingId) => {
        const overlay = structuredClone(current.document) as EngagementDocument;
        const mapping = overlay.technical.mappings.find(m => m.id === mappingId);
        if (!mapping) throw Error('missing mapping');
        mapping.fieldMappings = structuredClone(projection.fieldMappings) as typeof mapping.fieldMappings;
        const before = validatedDiagnostics(diagnoseMappings(current.document as EngagementDocument, current.view as SuggestionHostState['view'], mappingTestReviewStatus));
        const after = validatedDiagnostics(diagnoseMappings(overlay, current.view as SuggestionHostState['view'], mappingTestReviewStatus));
        return { before: before.diagnostics, beforeOmitted: before.omitted, after: after.diagnostics, afterOmitted: after.omitted };
      },
    });
    return { coordinator, host, clearCache:()=>{cached=undefined;}, destroy:()=>{owned=undefined;cached=undefined;coordinator.destroy();} };
  }
  return {
    configured: descriptor.mode === 'replay',
    forSession(session: Session) { let entry = entries.get(session); if (!entry) { entry = construct(session); entries.set(session, entry); } return entry; },
    prepare(session: Session) {
      const entry = entries.get(session), token = session.suggestionState;
      const pin={token,document:session.document,design:session.design,epoch:session.mutationEpoch,catalogGeneration:session.catalogGeneration,bindingsGeneration:session.bindingsGeneration,checks:session.technicalChecks,contract:session.contractValidation};
      if (!entry || !token) return {...pin,invalidation:undefined as SuggestionInvalidation|undefined};
      const prepared=entry.coordinator.prepareInvalidation(token);let consumed=false;
      return {...pin,invalidation:{state:prepared.state,afterInstall(){
        if(consumed)return;consumed=true;
        if(session.suggestionState!==prepared.state)return;
        entry.clearCache();prepared.afterInstall();
      }}};
    },
    destroy(session: Session) { const entry=entries.get(session); entries.delete(session); entry?.destroy(); },
  };
}
