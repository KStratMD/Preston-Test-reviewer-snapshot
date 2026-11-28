import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as types from 'node:util/types';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { createEngagement, applyEdit, revisionContentDigest, EngagementEditSchema, type AuthoringDeps } from '../engagement/authoring';
import { MAX_DOCUMENT_BYTES, MAX_STRING_CHARS, checkJsonBoundsBounded } from '../engagement/bounds';
import { saveFileName, serializeEngagement } from '../engagement/serialize';
import { parseEngagementFile, wholeFileDigest, compareEngagements } from '../engagement/persistence';
import { canonicalize, digestCanonical } from '../engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument } from '../engagement/document';
import { checkDocumentBounds, measureSavedBytes, verifyDocumentAttachments } from '../engagement/documentBounds';
import { validateReferences } from '../engagement/references';
import { importRawV1 } from '../engagement/interchange/v1Import';
import { freezeHistory } from '../engagement/immutable';
import { projectTechnicalContract } from '../engagement/contract';
import { deriveReadiness, mappingDesignDigest, type TechnicalCheckResult } from '../engagement/readiness';
import { createBaseline, recordAcceptance, verifyBaseline } from '../engagement/baselines';
import { generatePackage, snapshotDocument } from '../engagement/packages/generate';
import { projectBaseline, audienceProjectionDigest, type Audience } from '../engagement/packages/projection';
import { validateMappingSet } from '../../domain/mapping/MappingContract';
import { SESSION_CAP, SessionStore, type Session, type PendingImport } from './sessions';
import { ComputeError, INPUT_LIMIT, OUTPUT_LIMIT, type ComputeRunner } from './compute';
import type { WorkbenchApi } from './server';
import { parseCatalogText } from '../design/catalog';
import { createCatalogView, validateBindings } from '../design/binding';
import { diagnoseMappings, DiagnosticLimitError } from '../design/diagnostics';
import { draftGoldenInputs, GoldenDraftLimitError, type GoldenDraftLimitCode } from '../design/goldenDrafts';
import { mappingTestReviewStatus, recordMappingTestReview } from '../design/testReview';
import { DESIGN_LIMITS } from '../design/limits';
import { measureDesignResponse } from './responseBounds';
import { createWorkbenchSuggestions } from './designSuggestions';
import type { DesignSuggestionAdapter } from '../design/suggestions/adapter';
import type { DesignClock } from '../design/limits';
import { boundedJson } from '../design/suggestions/json';
import { SUGGESTION_HTTP_STATUS } from '../design/suggestions/types';

const Create = z.object({ title:z.string().max(MAX_STRING_CHARS), customerRef:z.string().max(MAX_STRING_CHARS), profile:z.enum(['business_only','integration_design']), responsibleStaffRole:z.string().max(MAX_STRING_CHARS) }).strict();
const CreateRequest = z.union([z.object({ create:Create }).strict(),z.object({fileBase64:z.string()}).strict()]);
const Snapshot = z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),generation:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).strict();
const Generation = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const CatalogTokens = { expectedSnapshot:Snapshot, expectedCatalogGeneration:Generation, expectedBindingsGeneration:Generation };
const CatalogImportRequest = z.object({ ...CatalogTokens, fileBase64:z.string() }).strict();
const CatalogClearRequest = z.object(CatalogTokens).strict();
const CatalogBindRequest = z.object({ ...CatalogTokens, bindings:z.unknown() }).strict().refine(value => Object.hasOwn(value,'bindings'));
const DiagnosticsRequest = z.object({ expectedSnapshot:Snapshot }).strict();
const MappingId = z.string().max(64).refine(value => value.trim().length > 0);
const DraftsRequest = z.object({ mappingId:MappingId, expectedSnapshot:Snapshot }).strict();
const TestReviewRequest = z.object({ mappingId:MappingId, reviewerRole:z.string().max(MAX_STRING_CHARS), statement:z.string().max(MAX_STRING_CHARS), expectedRevision:Generation, expectedSnapshot:Snapshot }).strict();
const DRAFT_LIMIT_CODES = Object.freeze({ draft_array_index_limit:true, draft_array_property_conflict:true, draft_array_size_limit:true, draft_path_depth_limit:true } satisfies Record<GoldenDraftLimitCode,true>);
const PASSIVE_DESIGN_ROUTES = new Set(['/api/workbench/session/design/diagnostics', '/api/workbench/session/design/test-drafts']);
const MAPPING_TEST_ROUTE = '/api/workbench/session/test-mappings';
const SUGGESTION_BASE = '/api/workbench/session/design/suggest/';
const SUGGESTION_ROUTES = new Set(['preview','request','status','cancel','accept'].map(action => SUGGESTION_BASE + action));
for (const action of ['preview','request','status','cancel']) PASSIVE_DESIGN_ROUTES.add(SUGGESTION_BASE + action);
const EditRequest = z.object({ expectedRevision:z.number().int().nonnegative(), expectedSnapshot:z.unknown().optional(), expectedRelease:z.unknown().optional(), edit:z.unknown(), confirmRepair:z.unknown().optional(), expectedOldValueDigest:z.unknown().optional() }).strict();
const SaveRequest = z.union([z.object({expectedSnapshot:Snapshot}).strict(), z.object({expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/),confirm:z.object({revision:z.number().int().nonnegative(),digest:z.string().regex(/^[a-f0-9]{64}$/),saveId:z.string().regex(/^[a-f0-9]{64}$/)}).strict()}).strict(),z.object({expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/),cancel:z.literal(true),saveId:z.string().regex(/^[a-f0-9]{64}$/)}).strict()]);
const ReleaseRequest = z.union([z.object({expectedRelease:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),z.object({cleanupToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict()]);
const KeepWorkingRequest = z.object({expectedSnapshot:Snapshot}).strict();
const AnalyzeRequest = z.object({fileBase64:z.string(),expectedSnapshot:Snapshot,priorAnalysisId:z.string().regex(/^[a-f0-9]{64}$/).optional(),expectedRelease:z.string().regex(/^[a-f0-9]{64}$/).optional(),confirmReplaceAnalysis:z.literal(true).optional()}).strict();
const ApplyRequest = z.object({mode:z.enum(['cancel','new_session','replace']),confirmUnsaved:z.boolean().optional(),analysisId:z.string().regex(/^[a-f0-9]{64}$/),expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const ComputeRequest = z.object({mappingIds:z.array(z.string()).min(1).max(2000),expectedSnapshot:Snapshot.optional(),expectedRelease:z.string().regex(/^[a-f0-9]{64}$/).optional(),confirmEvidenceOverwrite:z.literal(true).optional()}).strict();
const MappingEvidence = z.object({ok:z.boolean(),issues:z.array(z.string().max(200)).max(100),goldenPassed:z.number().int().nonnegative(),goldenTotal:z.number().int().min(0).max(10),coveredDesignDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const ContractEvidence = z.object({ok:z.boolean(),issues:z.array(z.string()),reasons:z.array(z.string())}).strict();
const RevisionRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot}).strict();
const AcceptanceRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot,baselineId:z.string().max(64),audience:z.enum(['internal_full','external_review']),actorRole:z.string().max(MAX_STRING_CHARS),actorRef:z.string().max(MAX_STRING_CHARS),sourceRef:z.string().max(MAX_STRING_CHARS),disposition:z.enum(['accepted','accepted_with_conditions','rejected']),conditions:z.array(z.object({statement:z.string().max(MAX_STRING_CHARS)}).strict()).max(2000),supersedes:z.string().max(64).optional()}).strict();
const PackageRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot,baselineId:z.string().max(64),audience:z.enum(['internal_full','external_review'])}).strict();
type Request = Parameters<WorkbenchApi['handle']>[0];
type Response = Awaited<ReturnType<WorkbenchApi['handle']>>;
type PendingSave = { revision:number; digest:string; contentDigest:string; savedAt:string; saveId:string };
type PendingBase = { revision:number; digest:string; fullDigest:string; generation:number; analysisId:string };
type Admitted = {ok:true; document:EngagementDocument; sourceFormat:'engagement'|'raw_v1'; nativeSourceBytes?:number; wholeFileDigest:string; byteDigest:string; report:{findings:string[]; warnings:string[]; executableValidation?:'not_run'}; dirty:boolean} | {ok:false; status:413|422; code:string};
const error = (status:number, code:string):Response => ({status,body:{ok:false,error:code}});

// Normalize already-admitted state without applying the raw source-byte limit.
function normalizeEngagementForComparison(document:EngagementDocument, savedAt:string): {ok:true; document:EngagementDocument} | {ok:false} {
  try {
    const value = {...document,revision:{...document.revision,savedAt}};
    if (checkJsonBoundsBounded(value).length) return {ok:false};
    canonicalize(value);
    const parsed = EngagementDocumentSchema.safeParse(value);
    if (!parsed.success) return {ok:false};
    const normalized = parsed.data;
    if (checkDocumentBounds(normalized,2 * MAX_DOCUMENT_BYTES).length || validateReferences(normalized).length) return {ok:false};
    const attachments = verifyDocumentAttachments(normalized);
    if (!attachments.ok || attachments.attachmentErrors.some(errors => errors.length) || attachments.baselineErrors.some(errors => errors.length)) return {ok:false};
    if (normalized.history.baselines.some(b => !verifyBaseline(b).ok)) return {ok:false};
    for (const acceptance of normalized.history.acceptances) acceptance.imported = true;
    return {ok:true,document:freezeHistory(normalized)};
  } catch { return {ok:false}; }
}

function compareWorkbenchEngagements(current:EngagementDocument, incoming:EngagementDocument) {
  const currentDigest = digestCanonical(current); const incomingDigest = digestCanonical(incoming);
  const comparison = compareEngagements(current,incoming,currentDigest,incomingDigest);
  if (comparison.verdict === 'identical' || comparison.verdict === 'different_engagement') return comparison;
  const differences = comparison.differences.filter(difference => difference !== 'content_digest');
  for (const field of ['parentDigest','updatedAt','savedAt'] as const) if (current.revision[field] !== incoming.revision[field]) differences.push(`revision.${field}`);
  if (!differences.length) differences.push('content_digest');
  return {...comparison,differences:differences.sort()};
}

/** Current-authoring workbench API; external package delivery remains fail closed. */
export function createWorkbenchApi(deps: {store:SessionStore; runner:Pick<ComputeRunner,'run'|'terminateFor'> & Partial<Pick<ComputeRunner,'reserve'>>; authoring:AuthoringDeps; now():string; suggestionAdapter?:DesignSuggestionAdapter; suggestionSchedule?:DesignClock['schedule']}): WorkbenchApi {
  const queues = new Map<string, Promise<unknown>>();
  const saves = new Map<string, PendingSave>();
  const sourceDigests = new Map<string,string>();
  const pendingBases = new Map<string,PendingBase>();
  const generations = new Map<string,number>();
  const releaseVersions = new Map<string,number>();
  const activeOperations = new Map<string,number>();

  const admittedMutations = new Map<string,number>();
  // Owned by the API, not by request data or the response envelope. Pending
  // imports retain their admission record until the guarded transition commits.
  const nativeAdmissions = new WeakMap<Session,number>();
  const pendingNativeAdmissions = new WeakMap<PendingImport,number>();
  const validNativeAdmission = (bytes:number|undefined):bytes is number => bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_DOCUMENT_BYTES;

  const cleanupTokens = new Map<string,string>();
  const responseStates = new WeakMap<object,string>();
  const audienceDigestFor = (document:EngagementDocument) => (baselineId:string,audience:Audience):string|undefined => {
    try { const baseline = document.history.baselines.find(b => b.id === baselineId); if (!baseline) return undefined; snapshotDocument(document,baseline); return audienceProjectionDigest(projectBaseline(baseline,audience)); } catch { return undefined; }
  };
  // The opaque CAS digest binds both the document and its session without exposing credentials.
  const snapshotDigest = (session:Session) => digestCanonical({sessionId:session.id,document:session.document});
  const releaseState = (session:Session) => digestCanonical({sessionId:session.id,document:session.document,dirty:session.dirty,technicalChecks:session.technicalChecks,contractValidation:session.contractValidation ?? null,pendingImport:session.pendingImport ?? null,pendingBase:pendingBases.get(session.id) ?? null,save:saves.get(session.id) ?? null,sourceDigest:sourceDigests.get(session.id) ?? null,design:session.design ?? null,catalogGeneration:session.catalogGeneration,bindingsGeneration:session.bindingsGeneration});
  const releaseDigest = (session:Session) => digestCanonical({state:releaseState(session),version:releaseVersions.get(session.id) ?? 0});
  const respond = (session:Session, extra:Record<string,unknown> = {}):Response => {
    let readiness:ReturnType<typeof deriveReadiness>|null = null;
    try { readiness = deriveReadiness(session.document,{technicalChecks:session.technicalChecks,contractValidation:session.contractValidation,audienceDigestFor:audienceDigestFor(session.document)}); } catch { /* fail closed: never promote unavailable readiness */ }
    const response:Response = {status:200,body:{ok:true,session:deps.store.envelope(session),mutationEpoch:session.mutationEpoch,snapshot:{digest:snapshotDigest(session),generation:generations.get(session.id) ?? 0},catalogGeneration:session.catalogGeneration,bindingsGeneration:session.bindingsGeneration,designSuggestions:{configured:suggestions.configured},document:structuredClone(session.document),readiness,releaseReview:{technicalChecks:structuredClone(session.technicalChecks),contractValidation:structuredClone(session.contractValidation ?? null),pendingImport:session.pendingImport ? {analysisId:pendingBases.get(session.id)?.analysisId ?? null,...structuredClone(session.pendingImport)} : null,pendingSave:structuredClone(saves.get(session.id) ?? null)},...(sourceDigests.has(session.id) ? {wholeFileDigest:sourceDigests.get(session.id)} : {}),...structuredClone(extra)}};
    responseStates.set(response,releaseState(session)); return response;
  };
  const withSession = <T>(id:string, operation:() => T|Promise<T>):Promise<T> => {
    const previous = queues.get(id) ?? Promise.resolve();
    const current = previous.catch((): undefined => undefined).then(operation);
    queues.set(id,current);
    return current.finally(() => { if (queues.get(id) === current) queues.delete(id); });
  };
  const suggestions = createWorkbenchSuggestions({store:deps.store,authoring:deps.authoring,generation:id=>generations.get(id) ?? 0,enqueue:withSession,adapter:deps.suggestionAdapter,schedule:deps.suggestionSchedule});
  const installOrdinary = (session:Session, prepared:ReturnType<typeof suggestions.prepare>, patch:Partial<Pick<Session,'document'|'design'|'dirty'|'technicalChecks'|'contractValidation'|'catalogGeneration'|'bindingsGeneration'|'mutationEpoch'|'pendingImport'|'fenceReceipt'>>, signal?:AbortSignal, bookkeeping:{replacement?:{generation:number;sourceDigest:string;nativeAdmission?:number};clearSave?:boolean;recovery?:boolean}={}) => {
    const installed=deps.store.withLive(session,live=>{
      if (signal?.aborted || live.suggestionState!==prepared.token || live.document!==prepared.document || live.design!==prepared.design || live.mutationEpoch!==prepared.epoch || live.catalogGeneration!==prepared.catalogGeneration || live.bindingsGeneration!==prepared.bindingsGeneration || live.technicalChecks!==prepared.checks || live.contractValidation!==prepared.contract) return false;
      // Plain trusted patches only: no callback separates document/catalog/epoch
      // installation from its exact opaque token after the final expiry sample.
      Object.assign(live,patch);
      if (prepared.invalidation) live.suggestionState=prepared.invalidation.state;
      if(bookkeeping.replacement){
        const replacement=bookkeeping.replacement;
        nativeAdmissions.delete(live);if(replacement.nativeAdmission!==undefined)nativeAdmissions.set(live,replacement.nativeAdmission);
        pendingBases.delete(live.id);saves.delete(live.id);sourceDigests.set(live.id,replacement.sourceDigest);generations.set(live.id,replacement.generation);
      }
      if(bookkeeping.clearSave)saves.delete(live.id);
      if(bookkeeping.recovery){cleanupTokens.delete(live.id);releaseVersions.set(live.id,(releaseVersions.get(live.id) ?? 0)+1);}
      return true;
    },false);
    if (!installed.ok || !installed.value) return false;
    prepared.invalidation?.afterInstall();
    return true;
  };
  const admit = async (encoded:string):Promise<Admitted> => {
    if (encoded.length > 4 * Math.ceil(MAX_DOCUMENT_BYTES / 3)) return {ok:false,status:413,code:'import_too_large'};
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return {ok:false,status:422,code:'invalid_file_encoding'};
    const bytes = Buffer.from(encoded,'base64');
    if (bytes.length > MAX_DOCUMENT_BYTES) return {ok:false,status:413,code:'import_too_large'};
    if (bytes.toString('base64') !== encoded || (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)) return {ok:false,status:422,code:'invalid_file_encoding'};
    let raw:string;
    try { raw = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { return {ok:false,status:422,code:'invalid_file_encoding'}; }
    const byteDigest = createHash('sha256').update(bytes).digest('hex');
    const native = parseEngagementFile(raw,{mode:'p2c'});
    if (native.ok === true) return {ok:true,document:native.document,sourceFormat:'engagement',nativeSourceBytes:bytes.length,wholeFileDigest:native.wholeFileDigest,byteDigest,dirty:native.warnings.length > 0,report:{findings:[],warnings:native.warnings}};
    if (native.format !== 'raw_v1') return {ok:false,status:422,code:'import_rejected'};
    const imported = await importRawV1(raw,deps.authoring);
    if (imported.ok === false) return {ok:false,status:422,code:'import_rejected'};
    return {ok:true,document:imported.document,sourceFormat:'raw_v1',wholeFileDigest:wholeFileDigest(raw),byteDigest,dirty:true,report:imported.report};
  };
  const initialize = (session:Session, dirty:boolean, sourceDigest?:string, nativeSourceBytes?:number) => {
    session.onInvalidate = () => suggestions.destroy(session);
    session.onReclaim = async () => { await deps.runner.terminateFor(session.id); saves.delete(session.id); sourceDigests.delete(session.id); pendingBases.delete(session.id); generations.delete(session.id); cleanupTokens.delete(session.id); releaseVersions.delete(session.id); };
    session.document = freezeHistory(session.document); session.dirty = dirty; generations.set(session.id,0);
    cleanupTokens.set(session.id,randomBytes(32).toString('hex'));
    if (sourceDigest) sourceDigests.set(session.id,sourceDigest);
    if (validNativeAdmission(nativeSourceBytes)) nativeAdmissions.set(session,nativeSourceBytes);
  };
  const designAfterEdit = (session:Session, document:EngagementDocument) => {
    if (!session.design) return { design:undefined, bindingsGeneration:session.bindingsGeneration };
    const active = new Set(document.technical.objects.filter(object => object.status === 'active').map(object => object.id));
    const entries = Object.entries(session.design.bindings).filter(([id]) => active.has(id));
    if (entries.length === Object.keys(session.design.bindings).length) return { design:session.design, bindingsGeneration:session.bindingsGeneration };
    // Refuse exhaustion before an ordinary edit rather than wrap a comparison token.
    if (session.bindingsGeneration === Number.MAX_SAFE_INTEGER) return undefined;
    const bindings = Object.freeze(Object.fromEntries(entries));
    return { design:{ ...session.design, bindings, bindingsDigest:digestCanonical(bindings) }, bindingsGeneration:session.bindingsGeneration+1 };
  };
  async function handle(req:Request, admittedSession?:Session, mappingAdmission?:ReturnType<ComputeRunner['reserve']>):Promise<Response> {
    if (req.path === '/api/workbench/question-bank') {
      return req.method === 'GET' ? {status:200,body:{ok:true,questions:QUESTIONNAIRE.map(question => ({...question}))}} : error(405,'method_not_allowed');
    }
    const cancelled = () => req.signal?.aborted === true;
    const aborted = () => error(499,'request_aborted');
    // Session transitions recheck the admitted epoch after every await. The
    // fence also refuses to advance while an admitted mutation is active.
    const checkedLive = <T>(session:Session, action:(current:Session)=>T, activity=false):{ok:true;value:T}|{ok:false} => {
      if (admittedSession && session.id === req.sessionId && admittedSession !== session) return {ok:false};
      if(req.method==='POST' && session.id===req.sessionId && session.mutationEpoch!==req.mutationEpoch)return {ok:false};
      return deps.store.withLive(session,action,activity);
    };
    if (cancelled()) return aborted();
    if (req.path === '/api/workbench/sessions' && req.method === 'POST') {
      const input = CreateRequest.safeParse(req.body);
      if (!input.success) return error(422,'invalid_create');
      let doc; let dirty = true; let nativeSourceBytes:number|undefined; let importInfo:Record<string,unknown> = {};
      if ('create' in input.data) {
        try { doc = createEngagement(deps.authoring,input.data.create); } catch { return error(422,'invalid_create'); }
      } else {
        const imported = await admit(input.data.fileBase64);
        if (cancelled()) return aborted();
        if (imported.ok === false) return error(imported.status,imported.code);
        doc = imported.document; dirty = imported.dirty; nativeSourceBytes = imported.nativeSourceBytes;
        if (imported.sourceFormat === 'engagement' && !validNativeAdmission(nativeSourceBytes)) return error(422,'repair_measurement_unavailable');
        importInfo = {sourceFormat:imported.sourceFormat,wholeFileDigest:imported.wholeFileDigest,report:imported.report};
      }
      // At capacity, wait for reclaim before allocation, then recheck the
      // request. Below capacity SessionStore.create allocates synchronously.
      if (deps.store.size >= SESSION_CAP) { await deps.store.sweep(); if (cancelled()) return aborted(); }
      if (deps.store.size >= SESSION_CAP) return error(429,'session_cap');
      const session = await deps.store.create(doc);
      if (cancelled()) { if (session) await deps.store.release(session.id); return aborted(); }
      if (!session) return error(429,'session_cap');
      const created = checkedLive(session,current => {
        if (cancelled()) return aborted();
        initialize(current,dirty,typeof importInfo.wholeFileDigest === 'string' ? importInfo.wholeFileDigest : undefined,nativeSourceBytes);
        return respond(current,{...importInfo,cleanupToken:cleanupTokens.get(current.id)});
      });
      if (cancelled()) { await deps.store.release(session.id); return aborted(); }
      return created.ok ? created.value : error(404,'unknown_session');
    }
    const base = '/api/workbench/session';
    const allowed = req.path === base || SUGGESTION_ROUTES.has(req.path) || ['edit','keep-working','release','clear-evidence','save','test-mappings','import/analyze','import/apply','baseline','acceptance','packages','catalog/import','catalog/clear','catalog/bind','design/diagnostics','design/test-drafts','design/test-review'].some(action => req.path === `${base}/${action}`);
    if (!allowed) return error(404,'unknown_route');
    if ((req.path === base && req.method !== 'GET') || (req.path !== base && req.method !== 'POST')) return error(405,'method_not_allowed');
    const id = req.sessionId;
    if (!id) return error(403,'session_required');
    if (!/^[a-f0-9]{64}$/.test(id)) return error(404,'unknown_session');
    if (req.path === MAPPING_TEST_ROUTE) {
      const input = ComputeRequest.safeParse(req.body);
      if (!input.success || new Set(input.data.mappingIds).size !== input.data.mappingIds.length) return error(422,'invalid_mapping_selection');
      const expectedSnapshot = input.data.expectedSnapshot;
      if (!expectedSnapshot) return error(422,'snapshot_required');
      const session = await deps.store.get(id,false);
      if (cancelled()) return aborted();
      if (!session) return error(404,'unknown_session');
      // Only an admitted compute contributed an active operation and a release version.
      const ownOperationCount = typeof mappingAdmission === 'number' ? 0 : 1;
      const snapshot = checkedLive(session, current => ({
        document: structuredClone(current.document),
        revision: current.document.revision.number,
        digest: revisionContentDigest(current.document),
        generation: generations.get(id) ?? 0,
        fullDigest: snapshotDigest(current),
        evidenceDigest: digestCanonical({ technicalChecks: current.technicalChecks, contractValidation: current.contractValidation ?? null }),
        overwriting: !!current.contractValidation || input.data.mappingIds.some(key => Object.hasOwn(current.technicalChecks, key)),
        priorRelease: digestCanonical({ state: releaseState(current), version: (releaseVersions.get(id) ?? 0) - ownOperationCount }),
      }), ownOperationCount === 1);
      if (snapshot.ok === false) return error(404,'unknown_session');
      const {document,revision,digest,generation,fullDigest,evidenceDigest,overwriting,priorRelease} = snapshot.value;
      if (expectedSnapshot.generation !== generation || expectedSnapshot.digest !== fullDigest) return error(409,'session_changed');
      if (overwriting && (input.data.confirmEvidenceOverwrite !== true || input.data.expectedRelease !== priorRelease || (activeOperations.get(id) ?? 0) !== ownOperationCount)) return error(409,'session_changed');
      const selected = input.data.mappingIds.map(mappingId => document.technical.mappings.find(m => m.id === mappingId));
      if (selected.some(m => !m)) return error(422,'invalid_mapping_selection');
      const mappings = selected.map(m => { if (!m) throw new Error('Missing selected mapping'); return {id:m.id,fieldMappings:m.fieldMappings,goldenCases:m.goldenCases}; });
      const projection = projectTechnicalContract(document);
      if (projection.ok === false) return error(422,'contract_validation_unavailable');
      if (typeof mappingAdmission === 'number') return error(mappingAdmission,'compute_failed');
      const run = (operation: string, payload: unknown) => mappingAdmission
        ? mappingAdmission.run(operation,payload)
        : deps.runner.run(id,operation,payload);
      const current = () => checkedLive(session, s => (generations.get(id) ?? 0) === generation && s.document.revision.number === revision && revisionContentDigest(s.document) === digest && snapshotDigest(s) === fullDigest && digestCanonical({technicalChecks:s.technicalChecks,contractValidation:s.contractValidation ?? null}) === evidenceDigest);
      const staged:Record<string,TechnicalCheckResult> = {};
      let stagedBytes = 2;
      let contractPhase = false;
      try {
        for (let offset = 0; offset < mappings.length; offset += 10) {
          const batch = mappings.slice(offset,offset + 10);
          const raw = await run('test_mappings',{mappings:batch});
          if (cancelled()) return aborted();
          const live = current(); if (live.ok === false) return error(404,'unknown_session'); if (!live.value) return error(409,'session_changed');
          const parsed = z.record(z.string(),MappingEvidence).safeParse(raw);
          if (!parsed.success || Object.keys(parsed.data).length !== batch.length) return error(422,'invalid_compute_result');
          for (const mapping of batch) {
            const evidence = parsed.data[mapping.id]; const validated = validateMappingSet(mapping.fieldMappings);
            const expectedDigest = mappingDesignDigest({...mapping,fieldMappings:validated.ok ? validated.mappings : mapping.fieldMappings} as never);
            if (!evidence || evidence.coveredDesignDigest !== expectedDigest || evidence.goldenTotal !== mapping.goldenCases.length || evidence.goldenPassed > evidence.goldenTotal || (evidence.ok && evidence.goldenPassed !== evidence.goldenTotal) || evidence.ok !== (evidence.issues.length === 0)) return error(422,'invalid_compute_result');
            stagedBytes += Buffer.byteLength(JSON.stringify(mapping.id),'utf8') + Buffer.byteLength(JSON.stringify(evidence),'utf8') + 2;
            if (stagedBytes > OUTPUT_LIMIT) return error(413,'mapping_evidence_too_large');
            staged[mapping.id] = evidence;
          }
        }
        contractPhase = true;
        const rawContract = await run('validate_contract',{contract:projection.contract});
        if (cancelled()) return aborted();
        const live = current(); if (live.ok === false) return error(404,'unknown_session'); if (!live.value) return error(409,'session_changed');
        const validated = ContractEvidence.safeParse(rawContract);
        if (!validated.success || validated.data.ok !== (validated.data.issues.length === 0)) return error(422,'invalid_compute_result');
        const committed = checkedLive(session, currentSession => {
          if (cancelled()) return aborted();
          if ((generations.get(id) ?? 0) !== generation || currentSession.document.revision.number !== revision || revisionContentDigest(currentSession.document) !== digest || snapshotDigest(currentSession) !== fullDigest) return error(409,'session_changed');
          if (digestCanonical({technicalChecks:currentSession.technicalChecks,contractValidation:currentSession.contractValidation ?? null}) !== evidenceDigest) return error(409,'session_changed');
          const technicalChecks = {...currentSession.technicalChecks,...staged};
          const contractValidation = {coveredContractDigest:projection.digest,...validated.data};
          if (Buffer.byteLength(JSON.stringify({technicalChecks,contractValidation}),'utf8') > OUTPUT_LIMIT) return error(413,'mapping_evidence_too_large');
          currentSession.technicalChecks = technicalChecks;
          currentSession.contractValidation = contractValidation;
          return respond(currentSession,{results:staged,contractValidation:currentSession.contractValidation});
        });
        return committed.ok ? committed.value : error(404,'unknown_session');
      } catch (cause) {
        if (cancelled()) return aborted();
        const live = current(); if (live.ok === false) return error(404,'unknown_session'); if (!live.value) return error(409,'session_changed');
        if (cause instanceof ComputeError) return error(cause.status,cause.status === 413 && contractPhase ? 'contract_validation_unavailable_too_large' : 'compute_failed');
        return error(422,'compute_failed');
      }
    }
    if (SUGGESTION_ROUTES.has(req.path)) {
      const session = deps.store.getLive(id);
      if (!session || admittedSession && admittedSession !== session) return error(404,'unknown_session');
      let input:unknown;
      try { input = boundedJson(req.body,DESIGN_LIMITS.suggestions.maxHttpRequestBytes); } catch { return error(400,'invalid_request'); }
      const action = req.path.slice(SUGGESTION_BASE.length);
      try {
      const coordinator = suggestions.forSession(session).coordinator;
      if (typeof req.mutationEpoch !== 'number') return error(422,'mutation_epoch_required');
      const fence = {epoch:req.mutationEpoch,signal:req.signal};
      let result;
      if (action === 'preview') {
        const kind = input && typeof input === 'object' && 'kind' in input ? input.kind : undefined;
        if (kind !== 'request' && kind !== 'selection') return error(400,'invalid_request');
        result = kind === 'request' ? await coordinator.previewRequest(input,fence) : await coordinator.previewSelection(input,fence);
      } else if (action === 'request') result = await coordinator.request(input,fence);
      else if (action === 'accept') result = await coordinator.acceptDesignSuggestions(input,fence);
      else {
        const digest = z.string().regex(/^[a-f0-9]{64}$/);
        const parsed = (action === 'status' ? z.object({attemptId:digest.optional()}).strict() : z.object({attemptId:digest}).strict()).safeParse(input);
        if (!parsed.success) return error(400,'invalid_request');
        if (action === 'status') result = await coordinator.status(parsed.data.attemptId,fence);
        else if (parsed.data.attemptId) result = await coordinator.cancel(parsed.data.attemptId,fence);
        else return error(400,'invalid_request');
      }
      const response = {status:result.ok === false ? SUGGESTION_HTTP_STATUS[result.error] : action === 'request' ? 202 : 200,body:result};
      if (action === 'accept' && result.ok) responseStates.set(response,releaseState(session));
      return response;
      } catch { return error(action === 'accept' ? 422 : 500,action === 'accept' ? 'commit_failed' : 'operation_failed'); }
    }
    return withSession(id, async ():Promise<Response> => {
      if (cancelled()) return aborted();
      const session = await deps.store.get(id,false);
      if (cancelled()) return aborted();
      if (!session) return error(404,'unknown_session');
      if (admittedSession && admittedSession !== session) return error(404,'unknown_session');
      if (req.path === base) {
        const current = await deps.store.get(id,false);
        if (cancelled()) return aborted();
        if (current !== session) return error(404,'unknown_session');
        const read = checkedLive(session, respond);
        return read.ok ? read.value : error(404,'unknown_session');
      }
      if (PASSIVE_DESIGN_ROUTES.has(req.path)) {
        const passive = checkedLive(session, current => {
          if (cancelled()) return aborted();
          const input = req.path === `${base}/design/diagnostics` ? DiagnosticsRequest.safeParse(req.body) : DraftsRequest.safeParse(req.body);
          if (!input.success) return error(400,'invalid_request');
          const mappingId = 'mappingId' in input.data ? input.data.mappingId : undefined;
          const mapping = mappingId !== undefined ? current.document.technical.mappings.find(mapping => mapping.id === mappingId && mapping.status === 'active') : undefined;
          if ('mappingId' in input.data && !mapping) return error(404,'unknown_mapping');
          const snapshot = { digest:snapshotDigest(current), generation:generations.get(id) ?? 0 };
          if (input.data.expectedSnapshot.digest !== snapshot.digest || input.data.expectedSnapshot.generation !== snapshot.generation) return error(409,'stale_snapshot');
          // Only resolution, pure computation, envelope construction and measurement
          // are caught here. Admission/store/queue failures retain their contracts.
          try {
            const view = current.design ? createCatalogView(current.document,current.design.catalog,current.design.catalogDigest,current.design.bindings) : null;
            let body:Record<string,unknown> = { ok:true, snapshot, catalogGeneration:current.catalogGeneration, bindingsGeneration:current.bindingsGeneration };
            if (mapping) {
              const drafts = draftGoldenInputs(mapping,mapping.sourceObjectId ? view?.objectFor(mapping.sourceObjectId) ?? null : null);
              if (!Array.isArray(drafts)) throw Error('invalid_design_result');
              body = { ...body, drafts };
            } else {
              const result = diagnoseMappings(current.document,view,mappingTestReviewStatus);
              if (types.isProxy(result)) throw Error('invalid_design_result');
              const diagnostics = Object.getOwnPropertyDescriptor(result,'diagnostics');
              const omitted = Object.getOwnPropertyDescriptor(result,'omitted');
              if (!diagnostics || !('value' in diagnostics) || !omitted || !('value' in omitted) || !Array.isArray(diagnostics.value) || !Number.isSafeInteger(omitted.value) || omitted.value < 0) throw Error('invalid_design_result');
              body = { ...body, diagnostics:diagnostics.value, omitted:omitted.value };
            }
            const measured = measureDesignResponse(body);
            return measured.ok === true ? {status:200,body} : {status:422,body:{ok:false,code:measured.code}};
          } catch (failure) {
              const code = failure instanceof DiagnosticLimitError ? 'design_diagnostic_work_limit' : failure instanceof GoldenDraftLimitError && Object.hasOwn(DRAFT_LIMIT_CODES,failure.code) ? failure.code : 'design_result_unavailable';
            return {status:422,body:{ok:false,code}};
          }
        },false);
        return passive.ok ? passive.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/catalog/import` || req.path === `${base}/catalog/clear` || req.path === `${base}/catalog/bind`) {
        const result = checkedLive(session, current => {
          if (cancelled()) return aborted();
          const input = req.path === `${base}/catalog/import` ? CatalogImportRequest.safeParse(req.body) : req.path === `${base}/catalog/bind` ? CatalogBindRequest.safeParse(req.body) : CatalogClearRequest.safeParse(req.body);
          if (!input.success) return error(400,'invalid_request');
          const { expectedSnapshot, expectedCatalogGeneration, expectedBindingsGeneration } = input.data;
          const original = current.document;
          const matches = () => current.document === original && expectedSnapshot.generation === (generations.get(id) ?? 0) && expectedSnapshot.digest === snapshotDigest(current) && expectedCatalogGeneration === current.catalogGeneration && expectedBindingsGeneration === current.bindingsGeneration;
          if (expectedSnapshot.generation !== (generations.get(id) ?? 0) || expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'stale_snapshot');
          if (expectedCatalogGeneration !== current.catalogGeneration) return error(409,'stale_catalog');
          if (expectedBindingsGeneration !== current.bindingsGeneration) return error(409,'stale_bindings');
          if (current.bindingsGeneration === Number.MAX_SAFE_INTEGER || req.path !== `${base}/catalog/bind` && current.catalogGeneration === Number.MAX_SAFE_INTEGER) return error(409,'session_changed');
          let design:Session['design'];
          if ('fileBase64' in input.data) {
            const encoded = input.data.fileBase64; const max = DESIGN_LIMITS.catalog.maxTextBytes;
            if (typeof encoded !== 'string') return error(400,'invalid_request');
            if (encoded.length > 4 * Math.ceil(max / 3)) return error(413,'catalog_too_large');
            if (encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return error(422,'invalid_catalog');
            const bytes = Buffer.from(encoded,'base64');
            if (bytes.length > max) return error(413,'catalog_too_large');
            if (bytes.toString('base64') !== encoded) return error(422,'invalid_catalog');
            let text:string; try { text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes); } catch { return error(422,'invalid_catalog'); }
            const parsed = parseCatalogText(text); if (!parsed.ok) return error(422,'invalid_catalog');
            design = { catalog:parsed.catalog, catalogDigest:parsed.digest, bindings:Object.freeze({}), bindingsDigest:digestCanonical({}) };
          } else if ('bindings' in input.data) {
            if (!current.design) return error(422,'invalid_bindings');
            const validated = validateBindings(current.document,current.design.catalog,input.data.bindings);
            if (!validated.ok) return error(422,'invalid_bindings');
            design = { ...current.design, bindings:validated.bindings, bindingsDigest:validated.digest };
          }
          const prepared = suggestions.prepare(current);
          const installed = checkedLive(session, live => {
            if (cancelled()) return aborted();
            if (live !== current || !matches()) return error(409,'session_changed');
            if (!installOrdinary(live,prepared,{design,bindingsGeneration:live.bindingsGeneration+1,catalogGeneration:live.catalogGeneration+('bindings' in input.data ? 0 : 1)},req.signal)) return error(409,'session_changed');
            return respond(live);
          },true);
          return installed.ok ? installed.value : error(409,'session_changed');
        });
        return result.ok ? result.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/design/test-review`) {
        const reviewed = checkedLive(session, current => {
          if (cancelled()) return aborted();
          const input = TestReviewRequest.safeParse(req.body);
          if (!input.success) return error(400,'invalid_request');
          const mapping = current.document.technical.mappings.find(mapping => mapping.id === input.data.mappingId && mapping.status === 'active');
          if (!mapping) return error(404,'unknown_mapping');
          if (current.document.revision.number !== input.data.expectedRevision) return error(409,'stale_revision');
          const snapshot = input.data.expectedSnapshot; const original = current.document;
          const matches = (live:Session) => live.document === original && live.document.revision.number === input.data.expectedRevision && snapshot.generation === (generations.get(id) ?? 0) && snapshot.digest === snapshotDigest(live);
          if (!matches(current)) return error(409,'stale_snapshot');
          const check = Object.hasOwn(current.technicalChecks,mapping.id) ? current.technicalChecks[mapping.id] : undefined;
          if (!check) return error(409,'check_missing');
          if (check.coveredDesignDigest !== mappingDesignDigest(mapping)) return error(409,'stale_check');
          if (!check.ok || check.goldenPassed !== mapping.goldenCases.length || check.goldenTotal !== mapping.goldenCases.length || !mapping.goldenCases.length || mapping.testsApplicability !== 'applicable' || !input.data.reviewerRole.trim() || !input.data.statement.trim()) return error(422,'review_ineligible');
          const measured = measureSavedBytes(original,'2000-01-01T00:00:00.000Z');
          if (measured.status === 'byte_limit_exceeded') return error(422,'repair_original_too_large');
          if (measured.status !== 'ok') return error(422,'repair_measurement_unavailable');
          if (measured.bytes > MAX_DOCUMENT_BYTES) return error(422,'repair_confirmation_required');
          let candidate:ReturnType<typeof recordMappingTestReview>;
          try { candidate = recordMappingTestReview(original,input.data.expectedRevision,input.data,check,deps.authoring); }
          catch { return error(422,'commit_failed'); }
          if (!candidate.ok) return error(422,'commit_failed');
          const bounded = measureSavedBytes(candidate.document,'2000-01-01T00:00:00.000Z');
          if (bounded.status !== 'ok' || bounded.bytes > MAX_DOCUMENT_BYTES || checkDocumentBounds(candidate.document).length) return error(422,'commit_failed');
          const prepared = suggestions.prepare(current);
          const installed = checkedLive(session, live => {
            if (cancelled()) return aborted();
            if (!matches(live) || live.technicalChecks[mapping.id] !== check) return error(409,'session_changed');
            if (!installOrdinary(live,prepared,{document:candidate.document,dirty:true},req.signal)) return error(409,'session_changed');
            return respond(live);
          },true);
          return installed.ok ? installed.value : error(409,'session_changed');
        });
        return reviewed.ok ? reviewed.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/release`) {
        const input = ReleaseRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const released = await deps.store.releaseIf(session,current => !cancelled() && current.mutationEpoch===req.mutationEpoch && (activeOperations.get(id) ?? 0) === 0 && ('cleanupToken' in input.data ? cleanupTokens.get(id) === input.data.cleanupToken : !current.pendingImport && !saves.has(id) && !current.contractValidation && Object.keys(current.technicalChecks).length === 0 && releaseDigest(current) === input.data.expectedRelease));
        return cancelled() ? aborted() : released === 'released' ? {status:200,body:{ok:true,released:true}} : error(released === 'changed' ? 409 : 404,released === 'changed' ? 'session_changed' : 'unknown_session');
      }
      if (req.path === `${base}/clear-evidence`) {
        const input = z.object({expectedRelease:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const cleared = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if ((activeOperations.get(id) ?? 0) !== 0 || releaseDigest(current) !== input.data.expectedRelease) return error(409,'session_changed');
          current.technicalChecks = {}; current.contractValidation = undefined;
          releaseVersions.set(id,(releaseVersions.get(id) ?? 0)+1);
          return respond(current);
        },true);
        return cleared.ok ? cleared.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/keep-working`) {
        const input = KeepWorkingRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const matches = (current:Session) => input.data.expectedSnapshot.generation === (generations.get(id) ?? 0) && input.data.expectedSnapshot.digest === snapshotDigest(current);
        const reviewed = checkedLive(session,matches);
        if (!reviewed.ok) return error(404,'unknown_session');
        if (!reviewed.value) return error(409,'session_changed');
        const active = await deps.store.get(id,true);
        if (cancelled()) return aborted();
        if (active !== session) return error(404,'unknown_session');
        const read = checkedLive(session, current => matches(current) ? respond(current) : error(409,'session_changed'));
        return read.ok ? read.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/edit`) {
        const original = session.document;
        const measured = measureSavedBytes(original,'2000-01-01T00:00:00.000Z');
        if (cancelled()) return aborted();
        const stillOriginal = checkedLive(session,current => current.document === original);
        if (!stillOriginal.ok || !stillOriginal.value) return error(409,'session_changed');
        if (measured.status === 'byte_limit_exceeded') return error(422,'repair_original_too_large');
        if (measured.status !== 'ok') return error(422,'repair_measurement_unavailable');
        const raw = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string,unknown> : {};
        const repair = Object.hasOwn(raw,'confirmRepair') || Object.hasOwn(raw,'expectedOldValueDigest');
        if (!repair && measured.bytes > MAX_DOCUMENT_BYTES) return error(422,'repair_confirmation_required');
        const input = EditRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_edit');
        let repairGuard:((current:Session)=>Response|undefined)|undefined;
        let result:ReturnType<typeof applyEdit>;
        const parsedSnapshot = Snapshot.safeParse(input.data.expectedSnapshot);
        if (repair) {
          const edit = input.data.edit && typeof input.data.edit === 'object' && !Array.isArray(input.data.edit) ? input.data.edit as Record<string,unknown> : null;
          if (!edit || typeof edit.op !== 'string') return error(422,'invalid_edit');
          let section:string; let field:string; let proposed:unknown;
          if (edit.op === 'set_context' || edit.op === 'set_technical_fields') {
            const patch = edit.patch && typeof edit.patch === 'object' && !Array.isArray(edit.patch) ? edit.patch as Record<string,unknown> : null;
            if (!patch || Object.keys(edit).some(k => k !== 'op' && k !== 'patch')) return error(422,'invalid_edit');
            const keys = Object.keys(patch);
            const allowed = edit.op === 'set_context' ? ['customerRef','title','purpose','responsibleStaffRole','deliveryProcess','currentProcess'] : ['operatingNotes'];
            if (keys.length !== 1 || !allowed.includes(keys[0])) return error(422,'repair_operation_not_allowed');
            section = edit.op === 'set_context' ? 'context' : 'technical'; field = keys[0]; proposed = patch[field];
          } else if (edit.op === 'set_interview_notes') {
            if (!Object.hasOwn(edit,'text') || Object.keys(edit).some(k => k !== 'op' && k !== 'text')) return error(422,'invalid_edit');
            section = 'discovery'; field = 'interviewNotes'; proposed = edit.text;
          } else return error(422,EngagementEditSchema.safeParse(edit).success ? 'repair_operation_not_allowed' : 'invalid_edit');
          if (typeof proposed !== 'string') return error(422,'invalid_edit');
          if (proposed.length > MAX_STRING_CHARS) return error(422,'repair_field_too_long');
          if (!EngagementEditSchema.safeParse(edit).success || !parsedSnapshot.success || typeof input.data.expectedRelease !== 'string' || !/^[a-f0-9]{64}$/.test(input.data.expectedRelease)) return error(422,'invalid_edit');
          if (typeof input.data.confirmRepair !== 'boolean' || typeof input.data.expectedOldValueDigest !== 'string') return error(422,'invalid_edit');
          if (!input.data.confirmRepair) return error(422,'repair_confirmation_required');
          if (!/^[a-f0-9]{64}$/.test(input.data.expectedOldValueDigest)) return error(422,'repair_digest_required');
          // Dynamic: a static import would load node:http into the API module (see the import-isolation test).
          const transport = await import('./server');
          const containsCredential = transport.repairCredentialPredicate(req);
          if (!containsCredential) return error(403,'repair_guarded_transport_required');
          const snapshot = parsedSnapshot.data; const expectedRelease = input.data.expectedRelease;
          repairGuard = current => {
            if (snapshot.generation !== (generations.get(id) ?? 0) || snapshot.digest !== snapshotDigest(current) || expectedRelease !== digestCanonical({state:releaseState(current),version:(releaseVersions.get(id) ?? 0)-1}) || current.document !== original) return error(409,'session_changed');
            if ((activeOperations.get(id) ?? 0) !== 1 || (admittedMutations.get(id) ?? 0) !== 1) return error(409,'repair_in_flight');
            if (current.pendingImport || saves.has(id)) return error(409,'repair_blocker_present');
            if (current.contractValidation || Object.keys(current.technicalChecks).length) return error(409,'repair_blocker_present');
            if (measured.bytes > MAX_DOCUMENT_BYTES && !validNativeAdmission(nativeAdmissions.get(current))) return error(422,'repair_measurement_unavailable');
            return undefined;
          };
          // Check state and concurrency before inspecting the selected value.
          if (snapshot.generation !== (generations.get(id) ?? 0) || snapshot.digest !== snapshotDigest(session) || expectedRelease !== digestCanonical({state:releaseState(session),version:(releaseVersions.get(id) ?? 0)-1})) return error(409,'session_changed');
          if ((activeOperations.get(id) ?? 0) !== 1 || (admittedMutations.get(id) ?? 0) !== 1) return error(409,'repair_in_flight');
          const old = (original as unknown as Record<string,Record<string,unknown>>)[section]?.[field];
          if (typeof old !== 'string') return error(422,'repair_original_field_invalid');
          if (containsCredential(old) || containsCredential(proposed) || old.includes(id) || proposed.includes(id)) return error(422,'repair_credential_literal');
          if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(old) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(proposed)) return error(422,'repair_lone_surrogate');
          if (digestCanonical({path:`${section}.${field}`,value:old}) !== input.data.expectedOldValueDigest) return error(409,'repair_field_changed');
          const blocked = repairGuard(session); if (blocked) return blocked;
          result = applyEdit(original,input.data.expectedRevision,input.data.edit,deps.authoring,{mode:'repair',confirmRepair:input.data.confirmRepair,expectedOldValueDigest:input.data.expectedOldValueDigest});
        } else {
          if (!input.data.expectedSnapshot) return error(422,'snapshot_required');
          if (!parsedSnapshot.success) return error(422,'invalid_edit');
          if (parsedSnapshot.data.generation !== (generations.get(id) ?? 0) || parsedSnapshot.data.digest !== snapshotDigest(session)) return error(409,'session_changed');
          result = applyEdit(original,input.data.expectedRevision,input.data.edit,deps.authoring,{mode:'normal'});
        }
        if (result.ok === false) {
          const edit = EngagementEditSchema.safeParse(input.data.edit);
          const referencedEvidence = edit.success && edit.data.op === 'delete_record' && edit.data.type === 'evidence' && result.message === `evidence ${edit.data.id} has ${result.message.match(/has (\d+) live reference\(s\)/)?.[1]} live reference(s); retire it with a reason instead`;
          return error(result.code === 'stale_revision' || result.code === 'repair_field_changed' ? 409 : 422,referencedEvidence ? 'evidence_referenced' : result.code);
        }
        const contentDigest = revisionContentDigest(session.document);
        const active = await deps.store.get(id,true);
        if (cancelled()) return aborted();
        if (active !== session) return error(409,'session_changed');
        const prepared = suggestions.prepare(session);
        const applied = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (repairGuard) { const failure = repairGuard(current); if (failure) return failure; }
          if (current.document.revision.number !== input.data.expectedRevision || revisionContentDigest(current.document) !== contentDigest) return error(409,'session_changed');
          if (parsedSnapshot.success && (parsedSnapshot.data.generation !== (generations.get(id) ?? 0) || parsedSnapshot.data.digest !== snapshotDigest(current))) return error(409,'session_changed');
          if (current.contractValidation || Object.keys(current.technicalChecks).length) return error(409,'evidence_present');
          const design = designAfterEdit(current,result.document); if (!design) return error(409,'session_changed');
          if (!installOrdinary(current,prepared,{document:result.document,dirty:true,design:design.design,bindingsGeneration:design.bindingsGeneration,technicalChecks:{},contractValidation:undefined},req.signal)) return error(409,'session_changed');
          return respond(current);
        });
        return applied.ok ? applied.value : error(409,'session_changed');
      }
      if (req.path === `${base}/baseline` || req.path === `${base}/acceptance`) {
        const input = req.path === `${base}/baseline` ? RevisionRequest.safeParse(req.body) : AcceptanceRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const initial = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== input.data.expectedRevision) return error(409,'stale_revision');
          if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          const digest = revisionContentDigest(current.document);
          if (req.path === `${base}/baseline`) {
            const result = createBaseline(current.document,deps.authoring);
            if (result.ok === false) return error(422,'baseline_failed');
            const prepared = suggestions.prepare(current);
            const applied = checkedLive(session,live => {
              if (cancelled()) return aborted();
              if (live.document.revision.number !== input.data.expectedRevision || revisionContentDigest(live.document) !== digest || input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(live)) return error(409,'session_changed');
              if (!installOrdinary(live,prepared,{document:result.document,dirty:true},req.signal)) return error(409,'session_changed');
              return respond(live,{baseline:result.baseline});
            },true);
            return applied.ok ? applied.value : error(409,'session_changed');
          }
          const acceptance = AcceptanceRequest.safeParse(req.body);
          if (!acceptance.success) return error(422,'invalid_request');
          const {expectedRevision: _expectedRevision,expectedSnapshot: _expectedSnapshot,...entry} = acceptance.data;
          const audienceDigest = audienceDigestFor(current.document)(entry.baselineId,entry.audience);
          if (!audienceDigest) return error(422,'acceptance_failed');
          const result = recordAcceptance(current.document,{...entry,audienceDigest},deps.authoring);
          if (result.ok === false) return error(422,'acceptance_failed');
          const prepared = suggestions.prepare(current);
          const applied = checkedLive(session,live => {
            if (cancelled()) return aborted();
            if (live.document.revision.number !== input.data.expectedRevision || revisionContentDigest(live.document) !== digest || input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(live)) return error(409,'session_changed');
            if (!installOrdinary(live,prepared,{document:result.document,dirty:true},req.signal)) return error(409,'session_changed');
            return respond(live);
          },true);
          return applied.ok ? applied.value : error(409,'session_changed');
        });
        return initial.ok ? initial.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/packages`) {
        const input = PackageRequest.safeParse(req.body);
        if (!input.success) return error(422,'package_failed');
        let transport:typeof import('./server') | undefined;
        if (input.data.audience === 'external_review') {
          try { transport = await import('./server'); } catch { return error(503,'package_unavailable'); }
        }
        if (cancelled()) return aborted();
        const result = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== input.data.expectedRevision || input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'package_failed');
          // Only the server's authenticated request path can supply this
          // identity; direct callers cannot opt out of its response guard.
          if (input.data.audience === 'external_review' && !transport?.hasGuardedWorkbenchTransport(req)) return error(503,'package_unavailable');
          try {
            // Conservative execution cap bounds synchronous rendering before it
            // runs; the response is separately bounded after rendering.
            if (Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_failed');
            const pkg = generatePackage(current.document,input.data.baselineId,input.data.audience,{generatedAt:deps.now(),packageId:`pkg_${randomBytes(8).toString('hex')}`,technicalChecks:current.technicalChecks,contractValidation:current.contractValidation});
            const dto = {ok:true,artifacts:pkg.artifacts,manifest:pkg.manifest,audienceDigest:pkg.audienceDigest};
            const serialized = JSON.stringify(dto);
            if (cancelled()) return aborted();
            if (input.data.audience === 'external_review' && !transport?.isGuardedPackagePayload(req,serialized)) return error(422,'package_failed');
            if (Buffer.byteLength(serialized,'utf8') > MAX_DOCUMENT_BYTES) return error(413,'package_failed');
            if (checkedLive(session,() => true).ok === false) return error(404,'package_failed');
            return {status:200,body:dto};
          } catch { return error(422,'package_failed'); }
        },true);
        return result.ok ? result.value : error(404,'package_failed');
      }
      if (req.path === `${base}/import/analyze`) {
        const input = AnalyzeRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_import');
        if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(session)) return error(409,'session_changed');
        const snapshot = checkedLive(session, current => {
          const prior=current.pendingImport; const priorBase=pendingBases.get(id);
          if (prior && (input.data.confirmReplaceAnalysis !== true || input.data.priorAnalysisId !== priorBase?.analysisId || input.data.expectedRelease !== digestCanonical({state:releaseState(current),version:(releaseVersions.get(id) ?? 0)-1}) || (activeOperations.get(id) ?? 0) !== 1)) return null;
          return {document:structuredClone(current.document),revision:current.document.revision.number,digest:revisionContentDigest(current.document),fullDigest:digestCanonical(current.document),generation:generations.get(id) ?? 0,prior,priorBase,fullState:releaseState(current),save:saves.get(id)};
        },true);
        if (snapshot.ok === false) return error(404,'unknown_session');
        if (!snapshot.value) return error(409,'analysis_pending');
        const baseState=snapshot.value;
        const imported = await admit(input.data.fileBase64);
        if (cancelled()) return aborted();
        const live = checkedLive(session, current => current.document.revision.number === baseState.revision && revisionContentDigest(current.document) === baseState.digest && digestCanonical(current.document) === baseState.fullDigest && generations.get(id) === baseState.generation && current.pendingImport === baseState.prior && pendingBases.get(id) === baseState.priorBase && (!baseState.prior || releaseState(current) === baseState.fullState));
        if (live.ok === false) return error(404,'unknown_session');
        if (!live.value) return error(409,'session_changed');
        if (imported.ok === false) return error(imported.status,imported.code);
        let comparison:PendingImport['comparison'] = null;
        if (imported.sourceFormat === 'engagement') {
          // Normalize both sides with deterministic save stamps. A still-pending
          // save uses its own stamp only for those exact previously offered bytes.
          const pendingSave = baseState.save;
          const isOwnSave = pendingSave && pendingSave.digest === imported.byteDigest && pendingSave.revision === baseState.revision && pendingSave.contentDigest === baseState.digest;
          const currentStamp = isOwnSave ? pendingSave.savedAt : baseState.document.revision.savedAt ?? baseState.document.revision.updatedAt;
          const incomingStamp = imported.document.revision.savedAt ?? imported.document.revision.updatedAt;
          const currentParsed = normalizeEngagementForComparison(baseState.document,currentStamp);
          const incomingParsed = normalizeEngagementForComparison(imported.document,incomingStamp);
          if (currentParsed.ok === false || incomingParsed.ok === false) return error(422,'comparison_unavailable');
          comparison = compareWorkbenchEngagements(currentParsed.document,incomingParsed.document);
        }
        const staged = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== baseState.revision || revisionContentDigest(current.document) !== baseState.digest || digestCanonical(current.document) !== baseState.fullDigest || generations.get(id) !== baseState.generation || current.pendingImport !== baseState.prior || pendingBases.get(id) !== baseState.priorBase || (baseState.prior && ((activeOperations.get(id) ?? 0) !== 1 || releaseState(current) !== baseState.fullState))) return error(409,'session_changed');
          if (imported.sourceFormat === 'engagement' && !validNativeAdmission(imported.nativeSourceBytes)) return error(422,'repair_measurement_unavailable');
          current.pendingImport = {sourceFormat:imported.sourceFormat,document:imported.document,wholeFileDigest:imported.wholeFileDigest,report:imported.report,comparison};
          if (validNativeAdmission(imported.nativeSourceBytes)) pendingNativeAdmissions.set(current.pendingImport,imported.nativeSourceBytes);
          const analysisId=randomBytes(32).toString('hex');pendingBases.set(id,{revision:baseState.revision,digest:baseState.digest,fullDigest:baseState.fullDigest,generation:baseState.generation,analysisId});
          return respond(current,{analysisId,sourceFormat:imported.sourceFormat,report:imported.report,comparison,wholeFileDigest:imported.wholeFileDigest,...(sourceDigests.has(id) ? {currentSourceWholeFileDigest:sourceDigests.get(id)} : {}),summary:{engagementId:imported.document.engagementId,revision:imported.document.revision.number,wholeFileDigest:imported.wholeFileDigest}});
        });
        return staged.ok ? staged.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/import/apply`) {
        const input = ApplyRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_import_action');
        const decision = checkedLive(session, current => {
          if (cancelled()) return {response:aborted()};
          const pending = current.pendingImport; const baseState = pendingBases.get(id);
          if (!pending || !baseState) return {response:error(422,'nothing_analyzed')};
          if (input.data.analysisId !== baseState.analysisId || input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return {response:error(409,'analysis_stale')};
          if ((activeOperations.get(id) ?? 0)!==1 || input.data.expectedRelease!==digestCanonical({state:releaseState(current),version:(releaseVersions.get(id) ?? 0)-1})) return {response:error(409,'session_changed')};
          if (input.data.mode === 'cancel') { current.pendingImport = undefined; pendingBases.delete(id); return {response:respond(current)}; }
          const nativeSourceBytes = pendingNativeAdmissions.get(pending);
          if (pending.sourceFormat === 'engagement' && !validNativeAdmission(nativeSourceBytes)) return {response:error(422,'repair_measurement_unavailable')};
          if (baseState.revision !== current.document.revision.number || baseState.digest !== revisionContentDigest(current.document) || baseState.fullDigest !== digestCanonical(current.document) || baseState.generation !== generations.get(id)) return {response:error(409,'analysis_stale')};
          if (input.data.mode === 'replace') {
            if (saves.has(id) || (current.dirty && input.data.confirmUnsaved !== true)) return {response:error(409,'unsaved_changes')};
            if (current.contractValidation || Object.keys(current.technicalChecks).length) return {response:error(409,'evidence_present')};
            if (baseState.generation === Number.MAX_SAFE_INTEGER || current.design && (current.catalogGeneration === Number.MAX_SAFE_INTEGER || current.bindingsGeneration === Number.MAX_SAFE_INTEGER)) return {response:error(409,'session_changed')};
            const prepared = suggestions.prepare(current);
            const replacement = freezeHistory(structuredClone(pending.document));
            if (current.suggestionState !== prepared.token) return {response:error(409,'session_changed')};
            if (!installOrdinary(current,prepared,{document:replacement,dirty:true,design:undefined,catalogGeneration:current.catalogGeneration+(current.design ? 1 : 0),bindingsGeneration:current.bindingsGeneration+(current.design ? 1 : 0),technicalChecks:{},contractValidation:undefined,pendingImport:undefined},req.signal,{replacement:{generation:baseState.generation+1,sourceDigest:pending.wholeFileDigest,nativeAdmission:validNativeAdmission(nativeSourceBytes)?nativeSourceBytes:undefined}})) return {response:error(409,'session_changed')};
            return {response:respond(current,{replaced:true})};
          }
          return {pending,baseState,fullState:releaseState(current)};
        },true);
        if (decision.ok === false) return error(404,'unknown_session');
        if ('response' in decision.value) return decision.value.response ?? error(409,'session_changed');
        const {pending,baseState,fullState} = decision.value;
        if (deps.store.size >= SESSION_CAP) { await deps.store.sweep(); if (cancelled()) return aborted(); }
        if (deps.store.size >= SESSION_CAP) return error(429,'session_cap');
        const stillCurrent = checkedLive(session,current => current.pendingImport === pending && current.document.revision.number === baseState.revision && digestCanonical(current.document) === baseState.fullDigest && generations.get(id) === baseState.generation && (activeOperations.get(id) ?? 0)===1 && releaseState(current)===fullState);
        if (stillCurrent.ok === false) return error(404,'unknown_session');
        if (!stillCurrent.value) return error(409,'analysis_stale');
        if (cancelled()) return aborted();
        const created = await deps.store.create(pending.document);
        if (cancelled()) { if (created) await deps.store.release(created.id); return aborted(); }
        if (!created) return error(429,'session_cap');
        if (checkedLive(session,()=>true).ok === false) {await deps.store.release(created.id);return error(404,'unknown_session');}
        const newSession = checkedLive(created, current => { initialize(current,pending.sourceFormat === 'raw_v1' || pending.report.warnings.length > 0,pending.wholeFileDigest,pendingNativeAdmissions.get(pending)); return current; });
        if (newSession.ok === false) return error(404,'unknown_session');
        const committed = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (current.pendingImport !== pending || current.document.revision.number !== baseState.revision || revisionContentDigest(current.document) !== baseState.digest || digestCanonical(current.document) !== baseState.fullDigest || generations.get(id) !== baseState.generation || (activeOperations.get(id) ?? 0)!==1 || releaseState(current)!==fullState) return error(409,'analysis_stale');
          current.pendingImport = undefined; pendingBases.delete(id);
          return respond(created,{sourceFormat:pending.sourceFormat,report:pending.report,cleanupToken:cleanupTokens.get(created.id)});
        });
        if (committed.ok === false || committed.value.status !== 200) {
          await deps.store.release(created.id);
          return committed.ok ? committed.value : error(404,'unknown_session');
        }
        return committed.value;
      }
      const input = SaveRequest.safeParse(req.body ?? {});
      if (!input.success) return error(422,'invalid_save');
      const saveSnapshotMatches = (current:Session) => input.data.expectedSnapshot.generation === (generations.get(id) ?? 0) && input.data.expectedSnapshot.digest === snapshotDigest(current);
      if (!saveSnapshotMatches(session)) return error(409,'session_changed');
      const fullState=releaseState(session);
      if ('expectedRelease' in input.data && ((activeOperations.get(id) ?? 0)!==1 || input.data.expectedRelease!==digestCanonical({state:fullState,version:(releaseVersions.get(id) ?? 0)-1}))) return error(409,'session_changed');
      if ('cancel' in input.data) { const saveId=input.data.saveId; const result = checkedLive(session,current => {if (cancelled()) return aborted(); if (!saveSnapshotMatches(current) || saves.get(id)?.saveId !== saveId || (activeOperations.get(id) ?? 0)!==1 || releaseState(current)!==fullState) return error(409,'stale_save'); saves.delete(id); return respond(current,{saveCancelled:true});},true); return result.ok ? result.value : error(404,'unknown_session'); }
      if ('confirm' in input.data) {
        const pending = saves.get(id);
        if (!pending || pending.revision !== input.data.confirm.revision || pending.digest !== input.data.confirm.digest || pending.saveId !== input.data.confirm.saveId || session.document.revision.number !== pending.revision || revisionContentDigest(session.document) !== pending.contentDigest) return error(409,'stale_save');
        const active = await deps.store.get(id,true);
        if (cancelled()) return aborted();
        if (active !== session) return error(409,'session_changed');
        const prepared = suggestions.prepare(session);
        const savedDocument = {...session.document,revision:{...session.document.revision,savedAt:pending.savedAt}};
        const confirmed = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (!saveSnapshotMatches(current) || saves.get(id) !== pending || current.document.revision.number !== pending.revision || revisionContentDigest(current.document) !== pending.contentDigest || (activeOperations.get(id) ?? 0)!==1 || releaseState(current)!==fullState || current.suggestionState !== prepared.token) return error(409,'session_changed');
          if (!installOrdinary(current,prepared,{document:savedDocument,dirty:false},req.signal,{clearSave:true})) return error(409,'session_changed');
          return respond(current);
        });
        return confirmed.ok ? confirmed.value : error(409,'session_changed');
      }
      if (saves.has(id)) return error(409,'save_pending');
      const savedAt = deps.now();
      if (cancelled()) return aborted();
      const revision = session.document.revision.number;
      const contentDigest = revisionContentDigest(session.document);
      let bytes:string;
      try { bytes = serializeEngagement(session.document,savedAt); } catch { return error(422,'save_failed'); }
      if (Buffer.byteLength(bytes,'utf8') > MAX_DOCUMENT_BYTES) return error(422,'save_too_large');
      const digest = createHash('sha256').update(bytes,'utf8').digest('hex');
      const active = await deps.store.get(id,true);
      if (cancelled()) return aborted();
      if (active !== session) return error(409,'session_changed');
      const saved = checkedLive(session, current => {
        if (cancelled()) return aborted();
        if (!saveSnapshotMatches(current) || saves.has(id) || current.document.revision.number !== revision || revisionContentDigest(current.document) !== contentDigest) return error(409,'session_changed');
        const saveId=randomBytes(32).toString('hex');saves.set(id,{revision,digest,contentDigest,savedAt,saveId});
        return respond(current,{file:{name:saveFileName(current.document),bytes,digest,revision,saveId}});
      });
      return saved.ok ? saved.value : error(409,'session_changed');
    });
  }
  return {handle: async req => {
    const id = req.sessionId;
    const isSessionPost=req.method==='POST' && req.path.startsWith('/api/workbench/session/');
    let admittedSession:Session|undefined;
    if (isSessionPost) {
      if (!id || !/^[a-f0-9]{64}$/.test(id)) return error(404,'unknown_session');
      admittedSession=deps.store.getLive(id);if(!admittedSession)return error(404,'unknown_session');
      if (req.signal?.aborted) return error(499,'request_aborted');
      const epoch=admittedSession.mutationEpoch;
      if (epoch===undefined || typeof req.mutationEpoch!=='number' || !Number.isSafeInteger(req.mutationEpoch) || req.mutationEpoch<0) return error(422,'mutation_epoch_required');
      if (req.path==='/api/workbench/session/recovery-fence') {
        const input=z.object({fenceId:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const receipt=admittedSession.fenceReceipt;
        if (receipt && receipt.id===input.data.fenceId && receipt.previous===req.mutationEpoch && receipt.epoch===epoch) return {status:200,body:{ok:true,mutationEpoch:epoch}};
        if (req.mutationEpoch!==epoch) return error(409,'mutation_epoch_changed');
        if ((admittedMutations.get(id) ?? 0)!==0 || (activeOperations.get(id) ?? 0)!==0 || epoch===Number.MAX_SAFE_INTEGER) return error(409,'mutation_in_flight');
        const prepared=suggestions.prepare(admittedSession);const next=epoch+1;if(!installOrdinary(admittedSession,prepared,{mutationEpoch:next,fenceReceipt:{id:input.data.fenceId,previous:epoch,epoch:next}},req.signal,{recovery:true}))return error(409,'session_changed');
        return {status:200,body:{ok:true,mutationEpoch:next}};
      }
      if (req.mutationEpoch!==epoch) return error(409,'mutation_epoch_changed');
    }
    let mappingAdmission:ReturnType<ComputeRunner['reserve']>|undefined;
    let passive = PASSIVE_DESIGN_ROUTES.has(req.path);
    let isMutation = false;
    let tracked = false;
    let response:Response;
    try {
      if (admittedSession && req.path === MAPPING_TEST_ROUTE) mappingAdmission = deps.runner.reserve?.(admittedSession.id);
      // A refused mapping check still gets route validation without activity or release bookkeeping.
      passive ||= typeof mappingAdmission === 'number';
      isMutation = isSessionPost && !passive;
      if (isMutation && id) admittedMutations.set(id,(admittedMutations.get(id) ?? 0)+1);
      tracked = !passive && !!id && /^[a-f0-9]{64}$/.test(id) && req.path.startsWith('/api/workbench/session') && req.path !== '/api/workbench/session/release' && req.path !== '/api/workbench/session/clear-evidence' && deps.store.isLive(id);
      if (id && req.path === '/api/workbench/session/clear-evidence') cleanupTokens.delete(id);
      if (tracked && id) { cleanupTokens.delete(id); activeOperations.set(id,(activeOperations.get(id) ?? 0)+1); releaseVersions.set(id,(releaseVersions.get(id) ?? 0)+1); }
      response = await handle(req,admittedSession,mappingAdmission);
    } finally {
      if (typeof mappingAdmission === 'object') mappingAdmission.release();
      if (tracked && id) { const remaining=(activeOperations.get(id) ?? 1)-1; if (remaining > 0) activeOperations.set(id,remaining); else activeOperations.delete(id); if (deps.store.isLive(id)) releaseVersions.set(id,(releaseVersions.get(id) ?? 0)+1); else if (remaining <= 0) releaseVersions.delete(id); }
      if(isMutation && id){const remaining=(admittedMutations.get(id) ?? 1)-1;if(remaining>0)admittedMutations.set(id,remaining);else admittedMutations.delete(id);}
    }
    const body = response.body as Record<string,unknown>;
    const sessionId = (body.session as {sessionId?:string} | undefined)?.sessionId;
    if (!passive && response.status === 200 && sessionId) {
      const session = await deps.store.get(sessionId,false);
      if (session && (activeOperations.get(sessionId) ?? 0) === 0 && responseStates.get(response) === releaseState(session)) { body.releaseGuard = releaseDigest(session); body.releaseStateFingerprint = releaseState(session); }
    }
    if (req.path === SUGGESTION_BASE+'accept' && response.status === 200 && id) {
      const session = deps.store.getLive(id);
      if (session && (activeOperations.get(id) ?? 0) === 0 && responseStates.get(response) === releaseState(session)) {body.releaseGuard=releaseDigest(session);body.releaseStateFingerprint=releaseState(session);}
    }
    // Validation conflicts can still return the current guard without advancing it.
    const passiveConflict = typeof mappingAdmission === 'number' && response.status === 409 && body.error === 'session_changed';
    if ((tracked || passiveConflict) && id && response.status >= 400 && response.status < 500 && req.path !== '/api/workbench/session/packages' && !req.signal?.aborted) {
      const session=await deps.store.get(id,false);
      if (session && (activeOperations.get(id) ?? 0) === 0) {body.releaseGuard=releaseDigest(session);body.releaseStateFingerprint=releaseState(session);}
    }
    return response;
  }};
}
