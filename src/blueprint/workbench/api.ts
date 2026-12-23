import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as types from 'node:util/types';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { DISCOVERY_LIMITS } from '../discovery/limits';
import { IntakeError, parseIntake, previewIntake } from './intakeGuide';
import { resumeSummary } from './resumeSummary';
import { audienceDigestFor, documentReadinessInputs, freshOpenDecisionKeys, INELIGIBLE_DATE_ERROR, INELIGIBLE_DATE_MESSAGE, readWorkingFile, serializeWorkingFile } from './privateWorkingFile';
import { AgendaDatesSchema, AgendaError, type AgendaDate, agendaFile, parseAgendaFile, isCurrentlyShared, privateTextIn, renderAgenda } from './agenda';
import { buildDecisionQueue } from '../engagement/decisionQueue';
import { createEngagement, applyEdit, newExternalAlias, revisionContentDigest, EngagementEditSchema, type AuthoringDeps } from '../engagement/authoring';
import { findRecord, isRecordType } from '../engagement/records';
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
import { EstimateFields, estimateMaterial, ImpactFields, impactMaterial, MaterialError, packMaterial } from './materials';
import { buildClientBrief } from '../engagement/packages/clientBrief';
import { verifyPackageForAcceptance } from '../engagement/packages/custody';
import starterExample from './starter-example.json';
import starterP2pExample from './starter-p2p-example.json';
import { type Audience } from '../engagement/packages/projection';
import { validateMappingSet } from '../../domain/mapping/MappingContract';
import { SESSION_CAP, SessionStore, type Session, type PendingImport } from './sessions';
import { ComputeError, INPUT_LIMIT, OUTPUT_LIMIT, type ComputeRunner } from './compute';
import type { WorkbenchApi } from './server';
import type { CheckFailure, WorkbenchAiHost } from './aiHost';
import type { Sink } from '../ai/credentials';
import { parseCatalogText } from '../design/catalog';
import { createCatalogView, validateBindings } from '../design/binding';
import { diagnoseMappings, DiagnosticLimitError } from '../design/diagnostics';
import { draftGoldenInputs, GoldenDraftLimitError, type GoldenDraftLimitCode } from '../design/goldenDrafts';
import { mappingTestReviewStatus, recordMappingTestReview } from '../design/testReview';
import { DESIGN_LIMITS } from '../design/limits';
import { measureDesignResponse } from './responseBounds';
import type { DeliveryAssessment } from '../engagement/deliveryAssessment';
import { assessDelivery, buildResponseReceipt, MAX_RECEIPT_BYTES, parseIssueReceipt, prepareIssue, serializeReceipt } from './deliveryReceipt';
import { createWorkbenchSuggestions } from './designSuggestions';
import { buildLegalLinkEdit, LINK_RELATIONS, rankLinkCandidatesLexical } from './linkRanker';
import type { DesignSuggestionAdapter } from '../design/suggestions/adapter';
import type { DesignClock } from '../design/limits';
import { boundedJson } from '../design/suggestions/json';
import { SUGGESTION_HTTP_STATUS } from '../design/suggestions/types';

const Create = z.object({ title:z.string().max(MAX_STRING_CHARS), customerRef:z.string().max(MAX_STRING_CHARS), profile:z.enum(['business_only','integration_design']), responsibleStaffRole:z.string().max(MAX_STRING_CHARS) }).strict();
const CreateRequest = z.union([z.object({ create:Create }).strict(),z.object({fileBase64:z.string()}).strict(),z.object({example:z.enum(['northwind', 'purchase_to_pay'])}).strict()]);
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
const LinkId = z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/);
const LinkLexicalRequest = z.object({
  relation: z.enum(LINK_RELATIONS),
  sourceId: LinkId,
  expectedSnapshot: Snapshot,
}).strict();
const LinkApplyRequest = z.object({
  relation: z.enum(LINK_RELATIONS),
  sourceId: LinkId,
  targetId: LinkId,
  expectedSourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  expectedTargetDigest: z.string().regex(/^[a-f0-9]{64}$/),
  expectedRevision: Generation,
  expectedSnapshot: Snapshot,
}).strict();
const DRAFT_LIMIT_CODES = Object.freeze({ draft_array_index_limit:true, draft_array_property_conflict:true, draft_array_size_limit:true, draft_path_depth_limit:true } satisfies Record<GoldenDraftLimitCode,true>);
const PASSIVE_DESIGN_ROUTES = new Set(['/api/workbench/session/design/diagnostics', '/api/workbench/session/design/test-drafts']);
const MAPPING_TEST_ROUTE = '/api/workbench/session/test-mappings';
const KEEP_PRIVATE_ROUTE = '/api/workbench/session/external-sensitivity/keep-private';
const READINESS_DRY_RUN_ROUTE = /^\/api\/workbench\/sessions\/([a-f0-9]{64})\/readiness\/dry-run$/;
const SUGGESTION_BASE = '/api/workbench/session/design/suggest/';
const SUGGESTION_ROUTES = new Set(['preview','request','status','cancel','accept'].map(action => SUGGESTION_BASE + action));
for (const action of ['preview','request','status','cancel']) PASSIVE_DESIGN_ROUTES.add(SUGGESTION_BASE + action);
const EditRequest = z.object({ expectedRevision:z.number().int().nonnegative(), expectedSnapshot:z.unknown().optional(), expectedRelease:z.unknown().optional(), expectedEvidenceDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(), expectedDryRunDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(), edit:z.unknown(), confirmRepair:z.unknown().optional(), expectedOldValueDigest:z.unknown().optional() }).strict();
const ReadinessDryRunRequest = z.object({ expectedRevision:z.number().int().nonnegative(), expectedSnapshot:Snapshot, expectedReplacementGeneration:Generation, edit:z.unknown() }).strict();
const SaveRequest = z.union([z.object({expectedSnapshot:Snapshot,privateDates:AgendaDatesSchema.optional()}).strict(), z.object({expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/),confirm:z.object({revision:z.number().int().nonnegative(),digest:z.string().regex(/^[a-f0-9]{64}$/),saveId:z.string().regex(/^[a-f0-9]{64}$/)}).strict()}).strict(),z.object({expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/),cancel:z.literal(true),saveId:z.string().regex(/^[a-f0-9]{64}$/)}).strict()]);
const ReleaseRequest = z.union([z.object({expectedRelease:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),z.object({cleanupToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict()]);
const KeepWorkingRequest = z.object({expectedSnapshot:Snapshot}).strict();
const AnalyzeRequest = z.object({fileBase64:z.string(),expectedSnapshot:Snapshot,priorAnalysisId:z.string().regex(/^[a-f0-9]{64}$/).optional(),expectedRelease:z.string().regex(/^[a-f0-9]{64}$/).optional(),confirmReplaceAnalysis:z.literal(true).optional()}).strict();
const ApplyRequest = z.object({mode:z.enum(['cancel','new_session','replace']),confirmUnsaved:z.boolean().optional(),analysisId:z.string().regex(/^[a-f0-9]{64}$/),expectedSnapshot:Snapshot,expectedRelease:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const ComputeRequest = z.object({mappingIds:z.array(z.string()).min(1).max(2000),expectedSnapshot:Snapshot.optional(),expectedRelease:z.string().regex(/^[a-f0-9]{64}$/).optional(),confirmEvidenceOverwrite:z.literal(true).optional()}).strict();
const MappingEvidence = z.object({ok:z.boolean(),issues:z.array(z.string().max(200)).max(100),goldenPassed:z.number().int().nonnegative(),goldenTotal:z.number().int().min(0).max(10),coveredDesignDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const ContractEvidence = z.object({ok:z.boolean(),issues:z.array(z.string()),reasons:z.array(z.string())}).strict();
const RevisionRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot}).strict();
const PackageVerification = z.union([
  z.object({ kind:z.literal('zip'), zipBase64:z.string() }).strict(),
  z.object({ kind:z.literal('manifest'), manifestJson:z.string() }).strict(),
]);
const DeliveryEvidenceRequest = z.object({ issueReceipt:z.string().max(MAX_RECEIPT_BYTES), responseDate:z.string().max(10) }).strict();
const AcceptanceRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot,baselineId:z.string().max(64),audience:z.enum(['internal_full','external_review']),actorRole:z.string().max(MAX_STRING_CHARS),actorRef:z.string().max(MAX_STRING_CHARS),sourceRef:z.string().max(MAX_STRING_CHARS),disposition:z.enum(['accepted','accepted_with_conditions','rejected']),conditions:z.array(z.object({statement:z.string().max(MAX_STRING_CHARS)}).strict()).max(2000),supersedes:z.string().max(64).optional(),packageVerification:PackageVerification.optional(),deliveryEvidence:DeliveryEvidenceRequest.optional()}).strict()
  .refine(value => !value.deliveryEvidence || (value.packageVerification?.kind === 'zip' && value.audience === 'external_review'));
const DeliveryRequestBase = { expectedRevision:z.number().int().nonnegative(), expectedSnapshot:Snapshot };
const DeliveryIssueRequest = z.object({...DeliveryRequestBase,baselineId:z.string().max(64),zipBase64:z.string(),preparerRef:z.string().max(2000),reviewerRef:z.string().max(2000),reviewDate:z.string().max(10),deliveryRef:z.string().max(2000),previewReviewed:z.literal(true)}).strict();
const DeliveryEvidenceFields = {issueReceipt:z.string().max(MAX_RECEIPT_BYTES).optional(),responseReceipt:z.string().max(MAX_RECEIPT_BYTES).optional(),zipBase64:z.string().optional(),manifestJson:z.string().optional(),confirmedDeliveryRef:z.string().max(2000).optional()};
const DeliveryCheckRequest = z.object({...DeliveryRequestBase,...DeliveryEvidenceFields}).strict();
const ClientBriefRequest = z.object({...DeliveryRequestBase,...DeliveryEvidenceFields,baselineId:z.string().max(64)}).strict();
const WorkItemsRequest = ClientBriefRequest;
const ImpactRequest = z.object({...DeliveryRequestBase,...ImpactFields}).strict();
const EstimateRequest = z.object({...DeliveryRequestBase,...EstimateFields}).strict();
const DeliveryRebuildRequest = z.object({...DeliveryRequestBase,issueReceipt:z.string().max(MAX_RECEIPT_BYTES),zipBase64:z.string(),acceptanceId:z.string().max(64),responseDate:z.string().max(10),reviewerConfirmed:z.literal(true)}).strict();
const IntakePreviewRequest = z.object({...DeliveryRequestBase,intakeJson:z.string()}).strict();
const AgendaQueueRequest = z.object({...DeliveryRequestBase,agendaJson:z.string().optional()}).strict();
const AgendaSelectionRequest = z.object({key:z.string().max(200),recipient:z.string().max(200),reviewed:z.literal(true),wording:z.string().max(MAX_STRING_CHARS).optional(),sharedRef:z.object({type:z.string().max(40),id:z.string().max(64)}).strict().optional()}).strict().refine(row => (row.wording === undefined) !== (row.sharedRef === undefined));
const AgendaDraftRequest = z.object({...DeliveryRequestBase,dates:AgendaDatesSchema,selections:z.array(AgendaSelectionRequest).max(500)}).strict();
const PackageRequest = z.object({expectedRevision:z.number().int().nonnegative(),expectedSnapshot:Snapshot,baselineId:z.string().max(64),audience:z.enum(['internal_full','external_review'])}).strict();
const KeepPrivateRequest = z.object({
  expectedRevision: z.number().int().nonnegative(),
  expectedSnapshot: Snapshot,
  baselineId: z.string().min(1).max(64),
  audienceProjectionDigest: z.string().regex(/^[a-f0-9]{64}$/),
  externalAlias: z.string().regex(/^x-[a-f0-9]{12}$/),
}).strict();
type Request = Parameters<WorkbenchApi['handle']>[0];
type Response = Awaited<ReturnType<WorkbenchApi['handle']>>;
type PendingSave = { revision:number; digest:string; contentDigest:string; savedAt:string; saveId:string };
type PendingBase = { revision:number; digest:string; fullDigest:string; generation:number; analysisId:string };
type Admitted = {ok:true; privateDates?:AgendaDate[]; document:EngagementDocument; sourceFormat:'engagement'|'raw_v1'; nativeSourceBytes?:number; wholeFileDigest:string; byteDigest:string; report:{findings:string[]; warnings:string[]; executableValidation?:'not_run'}; dirty:boolean} | {ok:false; status:413|422; code:string};
const error = (status:number, code:string):Response => ({status,body:{ok:false,error:code}});
const materialRefusal = ({code,key}:MaterialError):Response => ({status:422,body:{ok:false,error:code,...(key === undefined ? {} : {key})}});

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
/**
 * `document` with one record's external alias replaced by a fresh one. Only that record and its ancestors are copied:
 * every other subtree keeps its identity, so frozen history and retained import originals stay frozen. The new alias
 * appears nowhere in the document, frozen baselines included.
 */
export function withRotatedExternalAlias(document: EngagementDocument, type: string, id: string): EngagementDocument {
  const target = findRecord(document, { type, id } as Parameters<typeof findRecord>[1]);
  if (!target) return document;
  const used = new Set<string>();
  const collect = (node: unknown): void => {
    if (typeof node === 'string') { if (EXTERNAL_ALIAS_SHAPE.test(node)) used.add(node); return; }
    if (Array.isArray(node)) { for (const item of node) collect(item); return; }
    if (node && typeof node === 'object') for (const item of Object.values(node)) collect(item);
  };
  collect(document);
  let alias = newExternalAlias();
  while (used.has(alias)) alias = newExternalAlias();
  const replacement = { ...target, externalAlias: alias };
  const rewrite = (node: unknown): unknown => {
    if (node === target) return replacement;
    if (Array.isArray(node)) {
      const items = node.map(rewrite);
      return items.some((item, index) => item !== node[index]) ? items : node;
    }
    if (node && typeof node === 'object') {
      const entries = Object.entries(node).map(([key, value]) => [key, rewrite(value)] as const);
      return entries.some(([key, value]) => value !== (node as Record<string, unknown>)[key]) ? Object.fromEntries(entries) : node;
    }
    return node;
  };
  return rewrite(document) as EngagementDocument;
}

const EXTERNAL_ALIAS_SHAPE = /^x-[0-9a-f]{12}$/;

export function createWorkbenchApi(deps: {onCheckFailure?:(reason:CheckFailure)=>void; store:SessionStore; runner:Pick<ComputeRunner,'run'|'terminateFor'> & Partial<Pick<ComputeRunner,'reserve'>>; authoring:AuthoringDeps; now():string; suggestionAdapter?:DesignSuggestionAdapter; suggestionSchedule?:DesignClock['schedule']; aiHost?:WorkbenchAiHost; lexicalLinkRankerEnabled?:boolean; aiLinkRankerEnabled?:boolean}): WorkbenchApi {
  const lexicalLinkRankerEnabled = deps.lexicalLinkRankerEnabled ?? (deps.aiHost?.lexicalLinkRankerEnabled === true);
  const aiLinkRankerEnabled = deps.aiLinkRankerEnabled ?? (deps.aiHost?.aiLinkRankerEnabled === true);
  const queues = new Map<string, Promise<unknown>>();
  const saves = new Map<string, PendingSave>();
  const sourceDigests = new Map<string,string>();
  const pendingBases = new Map<string,PendingBase>();
  const generations = new Map<string,number>();
  const releaseVersions = new Map<string,number>();
  const activeOperations = new Map<string,number>();
  const externalRefreezeBlocked = new Map<string, Set<string>>();

  const admittedMutations = new Map<string,number>();
  // Owned by the API, not by request data or the response envelope. Pending
  // imports retain their admission record until the guarded transition commits.
  const nativeAdmissions = new WeakMap<Session,number>();
  const pendingNativeAdmissions = new WeakMap<PendingImport,number>();
  const validNativeAdmission = (bytes:number|undefined):bytes is number => bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_DOCUMENT_BYTES;

  const cleanupTokens = new Map<string,string>();
  const responseStates = new WeakMap<object,string>();
  const sourceResponseStates = new WeakMap<object,string>();
  const createdPendingSaves = new WeakMap<object,{sessionId:string;saveId:string}>();
  const refuseCheck = (reason: CheckFailure) => deps.aiHost?.refuseCheck?.(reason) ?? false;
  const allows = (sink: Sink, content: unknown): boolean => {
    if (!deps.aiHost) return true;
    try {
      const json: unknown = JSON.parse(JSON.stringify(content));
      return deps.aiHost.allowsWorkbenchSink({ sink, content: json, direction: 'internal' });
    } catch { return refuseCheck('internal_check'); }
  };
  const responseSink = (req: Request, owner?: string): Sink => {
    if (owner !== undefined && req.path === '/api/workbench/sessions') return 'session_created';
    if (owner !== undefined && owner !== req.sessionId && req.path === '/api/workbench/session/import/apply') return 'session_imported';
    return 'browser_response';
  };
  const allowsResponse = (req: Request, response: Response, owner?: string): boolean => {
    if (!deps.aiHost) return true;
    const sink = responseSink(req, owner);
    try {
      const json: unknown = JSON.parse(JSON.stringify(response.body));
      return deps.aiHost.allowsWorkbenchSink({
        sink, direction: 'outbound', localOwner: owner, fieldPath: ['body'], content: json,
      });
    } catch { return refuseCheck('response_check'); }
  };
  const readinessInputs = (session:Session) => ({
    ...documentReadinessInputs(session.document),
    technicalChecks:session.technicalChecks,contractValidation:session.contractValidation,
  });
  // The opaque CAS digest binds both the document and its session without exposing credentials.
  const snapshotDigest = (session:Session) => digestCanonical({sessionId:session.id,document:session.document});
  const technicalEvidenceDigestFor = (session:Session) => digestCanonical({
    technicalChecks:session.technicalChecks,
    contractValidation:session.contractValidation ?? null,
  });
  const evidenceDigestFor = (session:Session) => digestCanonical({
    technicalChecks:session.technicalChecks,
    contractValidation:session.contractValidation ?? null,
    pendingImport:session.pendingImport ?? null,
    pendingImportAnalysisId:pendingBases.get(session.id)?.analysisId ?? null,
    pendingSave:saves.get(session.id) ?? null,
  });
  const dryRunDigestFor = (session:Session, gen:number, edit:unknown) => digestCanonical({
    mutationEpoch:session.mutationEpoch,
    snapshotDigest:snapshotDigest(session),
    replacementGeneration:gen,
    evidenceDigest:evidenceDigestFor(session),
    edit,
  });
  const indexReadinessFindings = (readiness:ReturnType<typeof deriveReadiness>) => {
    const entries: { key: string; finding: { stage: string; code: string; message: string; nextAction: string; records: unknown[]; occurrenceIndex: number } }[] = [];
    const seen = new Map<string, number>();
    for (const [stage, info] of Object.entries(readiness.stages)) {
      for (const item of info.findings) {
        const base = { stage, code: item.code, message: item.message, nextAction: item.nextAction, records: item.records.map(r => ({ ...r })) };
        const baseDigest = digestCanonical(base);
        const occurrenceIndex = seen.get(baseDigest) ?? 0;
        seen.set(baseDigest, occurrenceIndex + 1);
        entries.push({ key: `${baseDigest}:${occurrenceIndex}`, finding: { ...base, occurrenceIndex } });
      }
    }
    return entries;
  };
  const releaseState = (session:Session) => digestCanonical({sessionId:session.id,document:session.document,dirty:session.dirty,technicalChecks:session.technicalChecks,contractValidation:session.contractValidation ?? null,pendingImport:session.pendingImport ?? null,pendingBase:pendingBases.get(session.id) ?? null,save:saves.get(session.id) ?? null,sourceDigest:sourceDigests.get(session.id) ?? null,design:session.design ?? null,catalogGeneration:session.catalogGeneration,bindingsGeneration:session.bindingsGeneration});
  const releaseDigest = (session:Session) => digestCanonical({state:releaseState(session),version:releaseVersions.get(session.id) ?? 0});
  const blockedExternalBaselinesFor = (session: Session): string[] => {
    if (deps.aiHost?.localReleaseTriageEnabled !== true) return [];
    const merged = new Set<string>(externalRefreezeBlocked.get(session.id) ?? []);
    for (const baselineId of deps.aiHost.blockedExternalBaselines(session.document)) {
      merged.add(baselineId);
    }
    return [...merged];
  };
  const respond = (session:Session, extra:Record<string,unknown> = {}):Response => {
    let readiness:ReturnType<typeof deriveReadiness>|null = null;
    try { readiness = deriveReadiness(session.document,readinessInputs(session)); } catch { /* fail closed: never promote unavailable readiness */ }
    const blockedExternalBaselines = blockedExternalBaselinesFor(session);
    const response:Response = {status:200,body:{ok:true,session:deps.store.envelope(session),mutationEpoch:session.mutationEpoch,snapshot:{digest:snapshotDigest(session),generation:generations.get(session.id) ?? 0},evidenceDigest:evidenceDigestFor(session),technicalEvidenceDigest:technicalEvidenceDigestFor(session),catalogGeneration:session.catalogGeneration,bindingsGeneration:session.bindingsGeneration,designSuggestions:{configured:suggestions.configured},document:structuredClone(session.document),readiness,releaseReview:{technicalChecks:structuredClone(session.technicalChecks),contractValidation:structuredClone(session.contractValidation ?? null),pendingImport:session.pendingImport ? {analysisId:pendingBases.get(session.id)?.analysisId ?? null,...structuredClone(session.pendingImport)} : null,pendingSave:structuredClone(saves.get(session.id) ?? null)},...(sourceDigests.has(session.id) ? {wholeFileDigest:sourceDigests.get(session.id)} : {}),...(blockedExternalBaselines.length ? {externalReviewBlockedBaselines:blockedExternalBaselines} : {}),...structuredClone(extra)}};
    if (deps.aiHost && typeof response.body === 'object' && response.body !== null) {
      Object.assign(response.body, deps.aiHost.describeDraft(session.document));
    }
    responseStates.set(response,releaseState(session)); return response;
  };
  const withSession = <T>(id:string, operation:() => T|Promise<T>):Promise<T> => {
    const previous = queues.get(id) ?? Promise.resolve();
    const current = previous.catch((): undefined => undefined).then(operation);
    queues.set(id,current);
    return current.finally(() => { if (queues.get(id) === current) queues.delete(id); });
  };
  const suggestions = createWorkbenchSuggestions({
    store:deps.store,authoring:deps.authoring,generation:id=>generations.get(id) ?? 0,enqueue:withSession,
    adapter:deps.suggestionAdapter,schedule:deps.suggestionSchedule,commitCandidate:deps.aiHost?.commitOrdinaryCandidate,
    preflight:deps.aiHost && (value => allows('evidence',value)),
  });
  const installOrdinary = (session:Session, prepared:ReturnType<typeof suggestions.prepare>, patch:Partial<Pick<Session,'document'|'design'|'dirty'|'technicalChecks'|'contractValidation'|'catalogGeneration'|'bindingsGeneration'|'mutationEpoch'|'pendingImport'|'fenceReceipt'>>, signal?:AbortSignal, bookkeeping:{replacement?:{generation:number;sourceDigest:string;nativeAdmission?:number};clearSave?:boolean;recovery?:boolean}={}) => {
    const installed=deps.store.withLive(session,live=>{
      if (signal?.aborted || live.suggestionState!==prepared.token || live.document!==prepared.document || live.design!==prepared.design || live.mutationEpoch!==prepared.epoch || live.catalogGeneration!==prepared.catalogGeneration || live.bindingsGeneration!==prepared.bindingsGeneration || live.technicalChecks!==prepared.checks || live.contractValidation!==prepared.contract) return false;
      if (!allows('evidence', patch)) return false;
      // Plain trusted patches only: no callback separates document/catalog/epoch
      // installation from its exact opaque token after the final expiry sample.
      Object.assign(live,patch);
      if (prepared.invalidation) live.suggestionState=prepared.invalidation.state;
      if(bookkeeping.replacement){
        const replacement=bookkeeping.replacement;
        nativeAdmissions.delete(live);if(replacement.nativeAdmission!==undefined)nativeAdmissions.set(live,replacement.nativeAdmission);
        pendingBases.delete(live.id);saves.delete(live.id);externalRefreezeBlocked.delete(live.id);sourceDigests.set(live.id,replacement.sourceDigest);generations.set(live.id,replacement.generation);
        deps.aiHost?.replaceDocument(live);
      }
      if(bookkeeping.clearSave)saves.delete(live.id);
      if(bookkeeping.recovery){
        cleanupTokens.delete(live.id);releaseVersions.set(live.id,(releaseVersions.get(live.id) ?? 0)+1);
        deps.aiHost?.fenceSession(live);
      }
      return true;
    },false);
    if (!installed.ok || !installed.value) return false;
    prepared.invalidation?.afterInstall();
    return true;
  };
  const canInstallAiDraft = (session:Session) => !session.pendingImport && !saves.has(session.id);
  deps.aiHost?.bindSessionQueue(deps.store, withSession, id => generations.get(id) ?? 0, {
    authoring: deps.authoring,
    readinessInputs,
    canInstall: canInstallAiDraft,
    install(session, before, candidate, signal) {
      if (session.document !== before || !canInstallAiDraft(session)) return false;
      const prepared = suggestions.prepare(session);
      return installOrdinary(session, prepared, { document: candidate, dirty: true }, signal);
    },
  });
  const internalBlock = (document: EngagementDocument, baselineId: string): string | undefined => {
    const baseline = document.history.baselines.find(value => value.id === baselineId);
    if (!baseline) return undefined;
    snapshotDocument(document,baseline);
    return deps.aiHost?.baselineBlock(baseline);
  };
  const admit = async (encoded:string, allowWorkingFile = false):Promise<Admitted> => {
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
    // Only Open can restore private tracking dates. Never silently drop them during an import or comparison.
    if (allowWorkingFile && native.format === 'unknown') {
      const file = readWorkingFile(raw);
      if (file) return {
        ok: true, document: file.native.document, sourceFormat: 'engagement', nativeSourceBytes: file.nativeSourceBytes,
        wholeFileDigest: wholeFileDigest(raw), byteDigest, dirty: file.native.warnings.length > 0,
        report: { findings: [], warnings: file.native.warnings }, privateDates: file.privateDates,
      };
    }
    if (native.format !== 'raw_v1') return {ok:false,status:422,code:'import_rejected'};
    const imported = await importRawV1(raw,deps.authoring);
    if (imported.ok === false) return {ok:false,status:422,code:'import_rejected'};
    return {ok:true,document:imported.document,sourceFormat:'raw_v1',wholeFileDigest:wholeFileDigest(raw),byteDigest,dirty:true,report:imported.report};
  };
  const initialize = (session:Session, dirty:boolean, sourceDigest?:string, nativeSourceBytes?:number) => {
    session.onInvalidate = () => {
      deps.aiHost?.releaseSession(session);
      suggestions.destroy(session);
    };
    session.onReclaim = async () => { await deps.runner.terminateFor(session.id); saves.delete(session.id); sourceDigests.delete(session.id); pendingBases.delete(session.id); generations.delete(session.id); cleanupTokens.delete(session.id); releaseVersions.delete(session.id); externalRefreezeBlocked.delete(session.id); };
    session.document = freezeHistory(session.document); session.dirty = dirty; generations.set(session.id,0);
    const cleanupToken = randomBytes(32).toString('hex');
    cleanupTokens.set(session.id,cleanupToken);
    deps.aiHost?.registerSessionCredentials(session,cleanupToken);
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
        const exampleDoc = 'example' in input.data && input.data.example === 'purchase_to_pay' ? starterP2pExample : starterExample;
        const fileBase64 = 'fileBase64' in input.data
          ? input.data.fileBase64
          : Buffer.from(JSON.stringify(exampleDoc, null, 2) + '\n', 'utf8').toString('base64');
        const imported = await admit(fileBase64, true);
        if (cancelled()) return aborted();
        if (imported.ok === false) return error(imported.status,imported.code);
        doc = imported.document; dirty = imported.dirty; nativeSourceBytes = imported.nativeSourceBytes;
        if (imported.sourceFormat === 'engagement' && !validNativeAdmission(nativeSourceBytes)) return error(422,'repair_measurement_unavailable');
        importInfo = {sourceFormat:imported.sourceFormat,wholeFileDigest:imported.wholeFileDigest,report:imported.report};
        if (imported.privateDates) importInfo.privateDates = imported.privateDates;
      }
      if (!allows('evidence', { document:doc, info:importInfo })) return error(422,'secret_detected');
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
    if (req.path === '/api/workbench/session/link-rank/lexical' && !lexicalLinkRankerEnabled) return error(404, 'not_found');
    if (req.path === '/api/workbench/session/link-rank/apply' && !lexicalLinkRankerEnabled && !aiLinkRankerEnabled) return error(404, 'not_found');
    const readinessDryRunMatch = READINESS_DRY_RUN_ROUTE.exec(req.path);
    const keepPrivateAllowed = req.path === KEEP_PRIVATE_ROUTE && deps.aiHost?.localReleaseTriageEnabled === true;
    const allowed = req.path === base || !!readinessDryRunMatch || keepPrivateAllowed || SUGGESTION_ROUTES.has(req.path)
      || (lexicalLinkRankerEnabled && req.path === `${base}/link-rank/lexical`)
      || ((lexicalLinkRankerEnabled || aiLinkRankerEnabled) && req.path === `${base}/link-rank/apply`)
      || ['edit','keep-working','release','clear-evidence','save','test-mappings','import/analyze','import/apply','baseline','acceptance','packages','intake/preview','resume','agenda/queue','agenda/draft','delivery/issue','delivery/check','delivery/rebuild','delivery/client-brief','delivery/estimate','delivery/work-items','delivery/impact','catalog/import','catalog/clear','catalog/bind','design/diagnostics','design/test-drafts','design/test-review'].some(action => req.path === `${base}/${action}`);
    if (!allowed) return error(404,'unknown_route');
    if ((req.path === base && req.method !== 'GET') || (req.path !== base && req.method !== 'POST')) return error(405,'method_not_allowed');
    const id = req.sessionId;
    if (!id) return error(403,'session_required');
    if (!/^[a-f0-9]{64}$/.test(id)) return error(404,'unknown_session');
    if (readinessDryRunMatch && readinessDryRunMatch[1] !== id) return error(403,'session_required');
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
          if (!allows('trace', {technicalChecks,contractValidation})) return error(422,'secret_detected');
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
      if (readinessDryRunMatch) {
        const dryRun = checkedLive(session, current => {
          if (cancelled()) return aborted();
          const parsed = ReadinessDryRunRequest.safeParse(req.body);
          if (!parsed.success) return error(422, 'invalid_edit');
          const gen = generations.get(id) ?? 0;
          if (parsed.data.expectedSnapshot.generation !== gen || parsed.data.expectedSnapshot.digest !== snapshotDigest(current)
            || parsed.data.expectedReplacementGeneration !== gen) {
            return error(409, 'session_changed');
          }
          if (current.document.revision.number !== parsed.data.expectedRevision) return error(409, 'stale_revision');
          const measured = measureSavedBytes(current.document, '2000-01-01T00:00:00.000Z');
          if (measured.status === 'byte_limit_exceeded') return error(422, 'repair_original_too_large');
          if (measured.status !== 'ok') return error(422, 'repair_measurement_unavailable');
          if (measured.bytes > MAX_DOCUMENT_BYTES) return error(422, 'repair_confirmation_required');
          const copy = structuredClone(current.document);
          const existingIds = new Set<string>();
          const stack: unknown[] = [copy];
          while (stack.length) {
            const item = stack.pop();
            if (!item || typeof item !== 'object') continue;
            if (Array.isArray(item)) { for (const child of item) stack.push(child); continue; }
            for (const [k, v] of Object.entries(item)) {
              if (k === 'id' && typeof v === 'string') existingIds.add(v);
              else if (v && typeof v === 'object') stack.push(v);
            }
          }
          let drySerial = 0;
          const dryAuthoring: AuthoringDeps = {
            newId: prefix => {
              let candidate: string;
              do {
                candidate = `${prefix}_00000000${(++drySerial).toString(16).padStart(8, '0')}`;
              } while (existingIds.has(candidate));
              existingIds.add(candidate);
              return candidate;
            },
            now: deps.authoring.now,
          };
          const dryResult = deps.aiHost
            ? deps.aiHost.editDraft(copy, parsed.data.expectedRevision, parsed.data.edit, dryAuthoring)
            : applyEdit(copy, parsed.data.expectedRevision, parsed.data.edit, dryAuthoring, { mode: 'normal' });
          if (dryResult.ok === false) {
            const edit = EngagementEditSchema.safeParse(parsed.data.edit);
            const referencedEvidence = edit.success && edit.data.op === 'delete_record' && edit.data.type === 'evidence' && dryResult.message === `evidence ${edit.data.id} has ${dryResult.message.match(/has (\d+) live reference\(s\)/)?.[1]} live reference(s); retire it with a reason instead`;
            return error(dryResult.code === 'stale_revision' || dryResult.code === 'repair_field_changed' ? 409 : 422, referencedEvidence ? 'evidence_referenced' : dryResult.code);
          }
          let beforeReadiness: ReturnType<typeof deriveReadiness>;
          let afterReadiness: ReturnType<typeof deriveReadiness>;
          try {
            beforeReadiness = deriveReadiness(current.document, readinessInputs(current));
            afterReadiness = deriveReadiness(dryResult.document, {
              ...documentReadinessInputs(dryResult.document),
              technicalChecks: current.technicalChecks,
              contractValidation: current.contractValidation,
            });
          } catch {
            return error(422, 'readiness_unavailable');
          }
          const beforeEntries = indexReadinessFindings(beforeReadiness);
          const afterEntries = indexReadinessFindings(afterReadiness);
          const afterKeys = new Set(afterEntries.map(entry => entry.key));
          const beforeKeys = new Set(beforeEntries.map(entry => entry.key));
          const cleared = beforeEntries.filter(entry => !afterKeys.has(entry.key)).map(entry => entry.finding);
          const added = afterEntries.filter(entry => !beforeKeys.has(entry.key)).map(entry => entry.finding);
          const blockers: string[] = [];
          if (current.contractValidation || Object.keys(current.technicalChecks).length > 0) blockers.push('evidence_present');
          if (!designAfterEdit(current, dryResult.document)) blockers.push('session_changed');
          const evidenceDigest = evidenceDigestFor(current);
          const dryRunDigest = dryRunDigestFor(current, gen, parsed.data.edit);
          return {
            status: 200,
            body: {
              ok: true,
              mutationEpoch: current.mutationEpoch,
              snapshot: { digest: snapshotDigest(current), generation: gen },
              replacementGeneration: gen,
              evidenceDigest,
              dryRunDigest,
              beforeReadiness: structuredClone(beforeReadiness),
              afterReadiness: structuredClone(afterReadiness),
              afterDocument: structuredClone(dryResult.document),
              cleared,
              added,
              blockers,
              pendingSave: saves.has(id),
              pendingImport: !!current.pendingImport,
            },
          };
        }, false);
        return dryRun.ok ? dryRun.value : error(404, 'unknown_session');
      }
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
      if (req.path === `${base}/link-rank/lexical`) {
        if (!lexicalLinkRankerEnabled) return error(404, 'not_found');
        const input = LinkLexicalRequest.safeParse(req.body);
        if (!input.success) return error(422, 'invalid_link_rank_request');
        const ranked = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0)
            || input.data.expectedSnapshot.digest !== snapshotDigest(current)) {
            return error(409, 'session_changed');
          }
          try {
            const result = rankLinkCandidatesLexical(current.document, input.data.relation, input.data.sourceId);
            return {
              status: 200,
              body: {
                ok: true,
                ...result,
                revision: current.document.revision.number,
                snapshot: { digest: snapshotDigest(current), generation: generations.get(id) ?? 0 },
              },
            };
          } catch (cause) {
            const code = cause instanceof Error ? cause.message : 'link_rank_failed';
            return error(422, code);
          }
        }, false);
        return ranked.ok ? ranked.value : error(404, 'unknown_session');
      }
      if (req.path === `${base}/link-rank/apply`) {
        if (!lexicalLinkRankerEnabled && !aiLinkRankerEnabled) return error(404, 'not_found');
        const input = LinkApplyRequest.safeParse(req.body);
        if (!input.success) return error(422, 'invalid_link_apply');
        if (saves.has(id)) return error(409, 'save_pending');
        if (session.pendingImport) return error(409, 'import_pending');
        if (session.contractValidation || Object.keys(session.technicalChecks).length) return error(409, 'evidence_present');
        if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0)
          || input.data.expectedSnapshot.digest !== snapshotDigest(session)) {
          return error(409, 'session_changed');
        }
        if (session.document.revision.number !== input.data.expectedRevision) return error(409, 'stale_revision');
        const original = session.document;
        const measured = measureSavedBytes(original, '2000-01-01T00:00:00.000Z');
        if (measured.status === 'byte_limit_exceeded') return error(422, 'repair_original_too_large');
        if (measured.status !== 'ok') return error(422, 'repair_measurement_unavailable');
        if (measured.bytes > MAX_DOCUMENT_BYTES) return error(422, 'repair_confirmation_required');
        const gated = buildLegalLinkEdit(original, {
          relation: input.data.relation,
          sourceId: input.data.sourceId,
          targetId: input.data.targetId,
          expectedSourceDigest: input.data.expectedSourceDigest,
          expectedTargetDigest: input.data.expectedTargetDigest,
        });
        if (gated.ok === false) {
          const status = gated.code === 'stale_source' || gated.code === 'stale_target' || gated.code === 'already_linked' ? 409 : 422;
          return error(status, gated.code);
        }
        const result = deps.aiHost
          ? deps.aiHost.editDraft(original, input.data.expectedRevision, gated.edit, deps.authoring)
          : applyEdit(original, input.data.expectedRevision, gated.edit, deps.authoring, { mode: 'normal' });
        if (result.ok === false) {
          return error(result.code === 'stale_revision' ? 409 : 422, result.code);
        }
        const contentDigest = revisionContentDigest(original);
        const active = await deps.store.get(id, true);
        if (cancelled()) return aborted();
        if (active !== session) return error(409, 'session_changed');
        const prepared = suggestions.prepare(session);
        const applied = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== input.data.expectedRevision
            || revisionContentDigest(current.document) !== contentDigest) return error(409, 'session_changed');
          if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0)
            || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409, 'session_changed');
          if (current.contractValidation || Object.keys(current.technicalChecks).length) return error(409, 'evidence_present');
          const design = designAfterEdit(current, result.document);
          if (!design) return error(409, 'session_changed');
          if (!installOrdinary(current, prepared, {
            document: result.document,
            dirty: true,
            design: design.design,
            bindingsGeneration: design.bindingsGeneration,
            technicalChecks: {},
            contractValidation: undefined,
          }, req.signal)) return error(409, 'session_changed');
          return respond(current, { appliedLink: { relation: gated.relation, writePath: gated.writePath } });
        });
        return applied.ok ? applied.value : error(409, 'session_changed');
      }
      if (req.path === KEEP_PRIVATE_ROUTE) {
        if (!deps.aiHost?.localReleaseTriageEnabled) return error(404, 'unknown_route');
        const parsed = KeepPrivateRequest.safeParse(req.body);
        if (!parsed.success) return error(422, 'invalid_keep_private');
        const original = session.document;
        const measured = measureSavedBytes(original, '2000-01-01T00:00:00.000Z');
        if (cancelled()) return aborted();
        const stillOriginal = checkedLive(session, current => current.document === original);
        if (!stillOriginal.ok || !stillOriginal.value) return error(409, 'session_changed');
        if (measured.status === 'byte_limit_exceeded') return error(422, 'repair_original_too_large');
        if (measured.status !== 'ok') return error(422, 'repair_measurement_unavailable');
        if (measured.bytes > MAX_DOCUMENT_BYTES) return error(422, 'repair_confirmation_required');
        if (parsed.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || parsed.data.expectedSnapshot.digest !== snapshotDigest(session)) {
          return error(409, 'session_changed');
        }
        if (original.revision.number !== parsed.data.expectedRevision) return error(409, 'stale_revision');
        const resolved = deps.aiHost.resolveExternalSensitivityKeepPrivate(session, {
          sessionId: id,
          baselineId: parsed.data.baselineId,
          audienceProjectionDigest: parsed.data.audienceProjectionDigest,
          externalAlias: parsed.data.externalAlias,
        });
        if (resolved.ok === false) {
          return error(
            resolved.code === 'triage_finding_stale' || resolved.code === 'already_private'
              || resolved.code === 'projection_mismatch' || resolved.code === 'draft_content_changed' ? 409 : 422,
            resolved.code,
          );
        }
        const edit = { op: 'mark_shareable' as const, type: resolved.recordType, id: resolved.recordId, shareable: false };
        const editResult = deps.aiHost.editDraft(original, parsed.data.expectedRevision, edit, deps.authoring);
        if (editResult.ok === false) {
          return error(editResult.code === 'stale_revision' ? 409 : 422, editResult.code);
        }
        // Rotate the record's external alias with the sharing change. Ordinary edits never change an alias, so a
        // frozen baseline whose alias for this record differs stays blocked for External export after save and
        // reopen, even if the record is later reworded and shared again, until a new baseline is frozen.
        const keptPrivate = withRotatedExternalAlias(editResult.document, resolved.recordType, resolved.recordId);
        const contentDigest = revisionContentDigest(session.document);
        const active = await deps.store.get(id, true);
        if (cancelled()) return aborted();
        if (active !== session) return error(409, 'session_changed');
        const prepared = suggestions.prepare(session);
        const applied = checkedLive(session, current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== parsed.data.expectedRevision
            || revisionContentDigest(current.document) !== contentDigest
            || parsed.data.expectedSnapshot.generation !== (generations.get(id) ?? 0)
            || parsed.data.expectedSnapshot.digest !== snapshotDigest(current)) {
            return error(409, 'session_changed');
          }
          if (current.contractValidation || Object.keys(current.technicalChecks).length) return error(409, 'evidence_present');
          const design = designAfterEdit(current, keptPrivate);
          if (!design) return error(409, 'session_changed');
          if (!installOrdinary(current, prepared, {
            document: keptPrivate,
            dirty: true,
            design: design.design,
            bindingsGeneration: design.bindingsGeneration,
            technicalChecks: {},
            contractValidation: undefined,
          }, req.signal)) {
            return error(409, 'session_changed');
          }
          // Block external_review package generation for all pre-edit frozen baselines on this session
          // until a fresh post-edit baseline is frozen (existing frozen baselines stay immutable).
          const blocked = externalRefreezeBlocked.get(id) ?? new Set<string>();
          for (const baseline of current.document.history.baselines) blocked.add(baseline.id);
          externalRefreezeBlocked.set(id, blocked);
          return respond(current, {
            keepPrivate: {
              baselineId: parsed.data.baselineId,
              audienceProjectionDigest: parsed.data.audienceProjectionDigest,
              externalAlias: parsed.data.externalAlias,
              recordType: resolved.recordType,
              recordId: resolved.recordId,
              shareable: false,
              requiresNewBaseline: true,
              blockedBaselines: blockedExternalBaselinesFor(current),
            },
          });
        });
        return applied.ok ? applied.value : error(409, 'session_changed');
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
          if ((input.data.expectedEvidenceDigest !== undefined && input.data.expectedEvidenceDigest !== evidenceDigestFor(session))
            || (input.data.expectedDryRunDigest !== undefined && input.data.expectedDryRunDigest !== dryRunDigestFor(session, generations.get(id) ?? 0, input.data.edit))) {
            return error(409,'session_changed');
          }
          result = deps.aiHost
            ? deps.aiHost.editDraft(original,input.data.expectedRevision,input.data.edit,deps.authoring)
            : applyEdit(original,input.data.expectedRevision,input.data.edit,deps.authoring,{mode:'normal'});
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
          if ((input.data.expectedEvidenceDigest !== undefined && input.data.expectedEvidenceDigest !== evidenceDigestFor(current))
            || (input.data.expectedDryRunDigest !== undefined && input.data.expectedDryRunDigest !== dryRunDigestFor(current, generations.get(id) ?? 0, input.data.edit))) {
            return error(409,'session_changed');
          }
          if (current.contractValidation || Object.keys(current.technicalChecks).length) return error(409,'evidence_present');
          const design = designAfterEdit(current,result.document); if (!design) return error(409,'session_changed');
          if (!installOrdinary(current,prepared,{document:result.document,dirty:true,design:design.design,bindingsGeneration:design.bindingsGeneration,technicalChecks:{},contractValidation:undefined},req.signal)) return error(409,'session_changed');
          return respond(current);
        });
        return applied.ok ? applied.value : error(409,'session_changed');
      }
      if (req.path === `${base}/baseline`) {
        const input = RevisionRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const initial = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== input.data.expectedRevision) return error(409,'stale_revision');
          if (input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          const digest = revisionContentDigest(current.document);
          const blocked = deps.aiHost?.draftBlock(current.document);
          if (blocked) return error(422,blocked);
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
        });
        return initial.ok ? initial.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/acceptance`) {
        const acceptance = AcceptanceRequest.safeParse(req.body);
        if (!acceptance.success) return error(422,'invalid_request');
        const initial = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== acceptance.data.expectedRevision) return error(409,'stale_revision');
          if (acceptance.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || acceptance.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          if (acceptance.data.packageVerification && Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_too_large');
          return {document:structuredClone(current.document),digest:revisionContentDigest(current.document)};
        });
        if (!initial.ok) return error(404,'unknown_session');
        if ('status' in initial.value) return initial.value;
        const {document: capturedDoc, digest} = initial.value;
        const {expectedRevision: _expectedRevision, expectedSnapshot: _expectedSnapshot, packageVerification, deliveryEvidence, ...entry} = acceptance.data;
        let verificationFailure: { status: 422; body: { ok: false; error: 'package_audience_mismatch' | 'package_integrity_mismatch'; actualAudience?: Audience; message: string } } | null = null;
        let verificationSummary: Record<string, unknown> | null = null;
        if (packageVerification) {
          const verified = await verifyPackageForAcceptance(capturedDoc,entry.baselineId,entry.audience,packageVerification,{training:false});
          if (cancelled()) return aborted();
          if (verified.ok === false) {
            verificationFailure = {status:422,body:{ok:false,error:verified.code,...(verified.actualAudience ? {actualAudience:verified.actualAudience} : {}),message:verified.message}};
          } else {
            verificationSummary = {
              verified: true,
              audience: verified.manifest.audience,
              baselineRef: verified.manifest.baselineRef,
              audienceDigest: verified.audienceDigest,
              unverifiedManifestFields: verified.unverifiedManifestFields,
            };
          }
        }
        let issue: ReturnType<typeof parseIssueReceipt>;
        if (!verificationFailure && deliveryEvidence && packageVerification?.kind === 'zip') {
          const delivery = await assessDelivery(capturedDoc,{issueReceipt:deliveryEvidence.issueReceipt,zipBase64:packageVerification.zipBase64});
          if (cancelled()) return aborted();
          if (delivery.state !== 'zip_checked') return error(422,delivery.reasons[0] ?? 'delivery_check_failed');
          issue = parseIssueReceipt(deliveryEvidence.issueReceipt);
          if (!issue || issue.baselineId !== entry.baselineId) return error(422,'baseline_mismatch');
        }
        const committed = checkedLive(session,live => {
          if (cancelled()) return aborted();
          if (live.document.revision.number !== acceptance.data.expectedRevision || revisionContentDigest(live.document) !== digest || acceptance.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || acceptance.data.expectedSnapshot.digest !== snapshotDigest(live)) return error(409,'session_changed');
          if (verificationFailure) return verificationFailure;
          const audienceDigest = audienceDigestFor(live.document)(entry.baselineId,entry.audience);
          if (!audienceDigest) return error(422,'acceptance_failed');
          if (deps.aiHost && entry.audience === 'internal_full') {
            const blocked = internalBlock(live.document,entry.baselineId);
            if (blocked) return error(422,blocked);
          }
          // After a lost reply the person may submit again with fresh state. The receipt can be rebuilt from the saved row instead.
          if (issue && !entry.supersedes && live.document.history.acceptances.some(row => !row.revokedAt && !row.supersededById && row.baselineId === entry.baselineId && row.audience === entry.audience && row.audienceDigest === audienceDigest
            && row.actorRole === entry.actorRole && row.actorRef === entry.actorRef && row.sourceRef === entry.sourceRef && row.disposition === entry.disposition)) return error(422,'response_already_recorded');
          const result = recordAcceptance(live.document,{...entry,audienceDigest},deps.authoring);
          if (result.ok === false) return error(422,'acceptance_failed');
          // Built from the row about to be installed, so an unusable receipt refuses the whole action. Returned only after the install.
          const recorded = result.document.history.acceptances[result.document.history.acceptances.length - 1];
          const receipt = issue && deliveryEvidence ? buildResponseReceipt(result.document,issue,{acceptanceId:recorded.id,responseDate:deliveryEvidence.responseDate}) : undefined;
          if (receipt?.ok === false) return error(422,receipt.code);
          if (cancelled()) return aborted();
          const prepared = suggestions.prepare(live);
          if (!installOrdinary(live,prepared,{document:result.document,dirty:true},req.signal)) return error(409,'session_changed');
          return respond(live,{...(verificationSummary ? {packageVerification:verificationSummary} : {}),...(receipt?.ok ? {responseReceipt:serializeReceipt(receipt.receipt)} : {})});
        },true);
        return committed.ok ? committed.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/delivery/issue` || req.path === `${base}/delivery/check` || req.path === `${base}/delivery/rebuild` || req.path === `${base}/delivery/client-brief` || req.path === `${base}/delivery/work-items`) {
        const issueInput = req.path === `${base}/delivery/issue` ? DeliveryIssueRequest.safeParse(req.body) : undefined;
        const checkInput = req.path === `${base}/delivery/check` ? DeliveryCheckRequest.safeParse(req.body) : undefined;
        const rebuildInput = req.path === `${base}/delivery/rebuild` ? DeliveryRebuildRequest.safeParse(req.body) : undefined;
        const briefInput = req.path === `${base}/delivery/client-brief` ? ClientBriefRequest.safeParse(req.body) : undefined;
        const packInput = req.path === `${base}/delivery/work-items` ? WorkItemsRequest.safeParse(req.body) : undefined;
        const input = issueInput ?? checkInput ?? rebuildInput ?? briefInput ?? packInput;
        if (!input?.success) return error(422,'invalid_request');
        const {expectedRevision,expectedSnapshot} = input.data;
        const matches = (current:Session) => current.document.revision.number === expectedRevision
          && expectedSnapshot.generation === (generations.get(id) ?? 0) && expectedSnapshot.digest === snapshotDigest(current);
        const captured = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (!matches(current)) return error(409,'session_changed');
          if (Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_too_large');
          if (issueInput?.success && deps.aiHost?.draftBlock(current.document)) return error(422,'evidence_repairs_open');
          // Anything a client may read passes the same baseline checks as an External package.
          const outside = issueInput?.success ? issueInput.data : briefInput?.success ? briefInput.data : undefined;
          if (outside) {
            const baseline = current.document.history.baselines.find(value => value.id === outside.baselineId);
            if (!baseline) return error(422,'baseline_mismatch');
            if (blockedExternalBaselinesFor(current).includes(baseline.id) || deps.aiHost?.externalRefreezeRequired(current.document,baseline.id) === true) return error(409,'external_refreeze_required');
            if (deps.aiHost && !deps.aiHost.allowsExternalSnapshot(snapshotDocument(current.document,baseline))) return error(422,'package_failed');
          }
          if (!packInput?.success) return {document:structuredClone(current.document)};
          const {baselineId} = packInput.data;
          if (!current.document.history.baselines.some(value => value.id === baselineId)) return error(422,'baseline_mismatch');
          // The pack is private, so a baseline that a client may no longer get still makes a draft.
          const refreeze = blockedExternalBaselinesFor(current).includes(baselineId) || deps.aiHost?.externalRefreezeRequired(current.document,baselineId) === true;
          const inputs = readinessInputs(current);
          return {document:structuredClone(current.document),pack:{refreeze,checks:structuredClone(inputs.technicalChecks ?? {}),readiness:deriveReadiness(current.document,{...inputs,baselineId})}};
        });
        if (!captured.ok) return error(404,'unknown_session');
        if ('status' in captured.value) return captured.value;
        const {document} = captured.value; const packFacts = 'pack' in captured.value ? captured.value.pack : undefined;
        // These actions read the engagement and the supplied files. They never change the session, and nothing supplied here is kept or logged.
        const run = async ():Promise<Response> => {
          if (issueInput?.success) {
            const {expectedRevision:_revision,expectedSnapshot:_snapshot,...fields} = issueInput.data;
            const prepared = await prepareIssue(document,fields,new Date(deps.now()));
            if (prepared.ok === false) return error(422,prepared.code);
            const issueReceipt = serializeReceipt(prepared.receipt);
            return {status:200,body:{ok:true,issueReceipt,delivery:await assessDelivery(document,{issueReceipt,zipBase64:fields.zipBase64})}};
          }
          if (rebuildInput?.success) {
            const {issueReceipt,zipBase64,acceptanceId,responseDate} = rebuildInput.data;
            const delivery = await assessDelivery(document,{issueReceipt,zipBase64});
            const issue = parseIssueReceipt(issueReceipt);
            if (delivery.state !== 'zip_checked' || !issue) return error(422,delivery.reasons[0] ?? 'delivery_check_failed');
            const rebuilt = buildResponseReceipt(document,issue,{acceptanceId,responseDate});
            return rebuilt.ok === false ? error(422,rebuilt.code) : {status:200,body:{ok:true,responseReceipt:serializeReceipt(rebuilt.receipt)}};
          }
          if (briefInput?.success) {
            const {expectedRevision:_revision,expectedSnapshot:_snapshot,baselineId,...evidence} = briefInput.data;
            const delivery = await assessDelivery(document,evidence);
            const brief = buildClientBrief(document,baselineId,delivery);
            return allows('package',{brief}) ? {status:200,body:{ok:true,brief,delivery}} : error(422,'package_failed');
          }
          if (packInput?.success && packFacts) {
            const {expectedRevision:_revision,expectedSnapshot:_snapshot,baselineId,...evidence} = packInput.data;
            const checked = await assessDelivery(document,evidence);
            const delivery:DeliveryAssessment = packFacts.refreeze ? {state:'stale',reasons:['external_refreeze_required',...checked.reasons]} : checked;
            const {pack,files} = packMaterial(document,baselineId,delivery,packFacts.readiness,packFacts.checks);
            return allows('package',{files}) ? {status:200,body:{ok:true,pack,delivery}} : error(422,'secret_detected');
          }
          if (!checkInput?.success) return error(422,'invalid_request');
          const {expectedRevision:_revision,expectedSnapshot:_snapshot,...evidence} = checkInput.data;
          return {status:200,body:{ok:true,delivery:await assessDelivery(document,evidence)}};
        };
        let outcome:Response;
        try { outcome = await run(); } catch (cause) { outcome = cause instanceof MaterialError ? materialRefusal(cause) : error(422,'delivery_check_failed'); }
        const checked = checkedLive(session,current => cancelled() ? aborted() : matches(current) ? outcome : error(409,'session_changed'),true);
        return checked.ok ? checked.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/delivery/estimate`) {
        const input = EstimateRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const {expectedRevision,expectedSnapshot,...fields} = input.data;
        const prepared = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== expectedRevision || expectedSnapshot.generation !== (generations.get(id) ?? 0) || expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          if (Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_too_large');
          try {
            const estimate = estimateMaterial(current.document,fields);
            return allows('package',{estimate}) ? {status:200,body:{ok:true,estimate}} : error(422,'secret_detected');
          } catch (cause) {
            if (cause instanceof MaterialError) return materialRefusal(cause);
            throw cause;
          }
        },true);
        return prepared.ok ? prepared.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/delivery/impact`) {
        const input = ImpactRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const {expectedRevision,expectedSnapshot,...fields} = input.data;
        const compared = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== expectedRevision || expectedSnapshot.generation !== (generations.get(id) ?? 0) || expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          if (Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_too_large');
          try {
            const impact = impactMaterial(current.document,fields);
            return allows('package',{impact}) ? {status:200,body:{ok:true,impact}} : error(422,'secret_detected');
          } catch (cause) {
            if (cause instanceof MaterialError) return materialRefusal(cause);
            throw cause;
          }
        },true);
        return compared.ok ? compared.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/intake/preview`) {
        const input = IntakePreviewRequest.safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const {expectedRevision,expectedSnapshot,intakeJson} = input.data;
        // A preview only reads the engagement. Chosen rows go through the ordinary edit commands.
        const previewed = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== expectedRevision || expectedSnapshot.generation !== (generations.get(id) ?? 0) || expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          try {
            const intake = parseIntake(intakeJson);
            if (!allows('evidence',{intake})) return error(422,'secret_detected');
            const {packet} = DISCOVERY_LIMITS;
            return {status:200,body:{ok:true,preview:previewIntake(intake,current.document),limits:{files:packet.maxSources,bytesPerFile:packet.maxOriginalBytesPerSource,bytesPerRun:packet.maxOriginalBytesPerPacket}}};
          } catch (cause) {
            if (cause instanceof IntakeError) return error(cause.code === 'intake_too_large' ? 413 : 422,cause.code);
            throw cause;
          }
        },true);
        return previewed.ok ? previewed.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/resume`) {
        const input = z.object(DeliveryRequestBase).strict().safeParse(req.body);
        if (!input.success) return error(422,'invalid_request');
        const answered = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== input.data.expectedRevision || input.data.expectedSnapshot.generation !== (generations.get(id) ?? 0) || input.data.expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          const readiness = deriveReadiness(current.document,readinessInputs(current));
          const summary = resumeSummary(current.document,readiness,buildDecisionQueue(current.document,readiness));
          if (!allows('evidence',{summary})) return error(422,'secret_detected');
          return {status:200,body:{ok:true,summary}};
        },true);
        return answered.ok ? answered.value : error(404,'unknown_session');
      }
      if (req.path === `${base}/agenda/queue` || req.path === `${base}/agenda/draft`) {
        const queueInput = req.path === `${base}/agenda/queue` ? AgendaQueueRequest.safeParse(req.body) : undefined;
        const draftInput = req.path === `${base}/agenda/draft` ? AgendaDraftRequest.safeParse(req.body) : undefined;
        const input = queueInput ?? draftInput;
        if (!input?.success) return error(422,'invalid_request');
        const {expectedRevision,expectedSnapshot} = input.data;
        const answered = checkedLive(session,current => {
          if (cancelled()) return aborted();
          if (current.document.revision.number !== expectedRevision || expectedSnapshot.generation !== (generations.get(id) ?? 0) || expectedSnapshot.digest !== snapshotDigest(current)) return error(409,'session_changed');
          const doc = current.document;
          try {
            const items = buildDecisionQueue(doc,deriveReadiness(doc,readinessInputs(current)));
            const freshOpen = freshOpenDecisionKeys(doc);
            if (queueInput?.success) {
              const held = queueInput.data.agendaJson === undefined ? {dates:[],stale:false} : parseAgendaFile(queueInput.data.agendaJson,doc);
              const annotated = items.map(item => ({ ...item, sessionOnly: !freshOpen.has(item.key) }));
              if (!allows('evidence',{items:annotated,held})) return error(422,'secret_detected');
              return {status:200,body:{ok:true,items:annotated,...held}};
            }
            if (!draftInput?.success) return error(422,'invalid_request');
            const sessionOpen = new Set(items.map(item => item.key));
            if (draftInput.data.dates.some(date => !freshOpen.has(date.key) || !sessionOpen.has(date.key))) {
              return {status:422,body:{ok:false,error:INELIGIBLE_DATE_ERROR,message:INELIGIBLE_DATE_MESSAGE}};
            }
            const selections = draftInput.data.selections.map(({key,recipient,reviewed,wording,sharedRef}) => {
              if (wording !== undefined) {
                if (privateTextIn(doc,wording) || privateTextIn(doc,recipient,'recipient')) throw new AgendaError('private_text');
                return {key,recipient,reviewed,wording};
              }
              // A shared record's own text, read now, so a record that was made private again cannot be used.
              const record = sharedRef && isRecordType(sharedRef.type) ? findRecord(doc,{type:sharedRef.type,id:sharedRef.id}) as {statement?:string;title?:string}|undefined : undefined;
              if (!record || !isCurrentlyShared(record)) throw new AgendaError('not_shared');
              return {key,recipient,reviewed,wording:record.statement ?? record.title ?? ''};
            });
            const draft = renderAgenda(items,selections,draftInput.data.dates);
            if (!allows('evidence',{draft})) return error(422,'secret_detected');
            const file = agendaFile(doc,draftInput.data.dates);
            parseAgendaFile(file,doc);
            return {status:200,body:{ok:true,draft,agendaJson:file}};
          } catch (cause) {
            if (cause instanceof AgendaError) return error(cause.code === 'stale_selection' ? 409 : cause.code === 'agenda_too_large' ? 413 : 422,cause.code);
            throw cause;
          }
        },true);
        return answered.ok ? answered.value : error(404,'unknown_session');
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
          // The document-derived check ignores the pilot flag: reopening a kept-private save with the pilot off must not
          // export the old baseline's External package.
          if (input.data.audience === 'external_review' && (blockedExternalBaselinesFor(current).includes(input.data.baselineId)
            || deps.aiHost?.externalRefreezeRequired(current.document, input.data.baselineId) === true)) {
            return error(409, 'external_refreeze_required');
          }
          try {
            // Conservative execution cap bounds synchronous rendering before it
            // runs; the response is separately bounded after rendering.
            if (Buffer.byteLength(JSON.stringify(current.document),'utf8') > INPUT_LIMIT) return error(413,'package_failed');
            if (deps.aiHost) {
              const baseline = current.document.history.baselines.find(value => value.id === input.data.baselineId);
              if (!baseline) return error(422,'package_failed');
              const snapshot = snapshotDocument(current.document,baseline);
              if (input.data.audience === 'internal_full') {
                const blocked = deps.aiHost.baselineBlock(baseline);
                if (blocked) return error(422,blocked);
              } else if (!deps.aiHost.allowsExternalSnapshot(snapshot)) return error(422,'package_failed');
            }
            const pkg = generatePackage(current.document,input.data.baselineId,input.data.audience,{generatedAt:deps.now(),packageId:`pkg_${randomBytes(8).toString('hex')}`,technicalChecks:current.technicalChecks,contractValidation:current.contractValidation});
            const dto = {ok:true,artifacts:pkg.artifacts,manifest:pkg.manifest,audienceDigest:pkg.audienceDigest};
            if (!allows('package', dto)) return error(422,'package_failed');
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
        if (!allows('evidence', imported)) return error(422,'secret_detected');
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
          if (!allows('evidence', { imported, comparison })) return error(422,'secret_detected');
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
          const out = respond(created,{sourceFormat:pending.sourceFormat,report:pending.report,cleanupToken:cleanupTokens.get(created.id),sourceEvidenceDigest:evidenceDigestFor(current)});
          sourceResponseStates.set(out,releaseState(current));
          return out;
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
      const { privateDates } = input.data;
      let name = saveFileName(session.document);
      if (privateDates) {
        const freshOpen = freshOpenDecisionKeys(session.document);
        const openItems = buildDecisionQueue(session.document, deriveReadiness(session.document, readinessInputs(session)));
        const open = new Set(openItems.map(item => item.key));
        if (privateDates.some(date => !freshOpen.has(date.key) || !open.has(date.key))) {
          return {status:422,body:{ok:false,error:INELIGIBLE_DATE_ERROR,message:INELIGIBLE_DATE_MESSAGE}};
        }
        try { bytes = serializeWorkingFile(session.document, bytes, privateDates); }
        catch { return error(422,'invalid_agenda'); }
        name = name.replace('.squire-engagement.private.json', '.squire-workbench.private.json');
      }
      if (Buffer.byteLength(bytes,'utf8') > MAX_DOCUMENT_BYTES) return error(422,'save_too_large');
      const digest = createHash('sha256').update(bytes,'utf8').digest('hex');
      const active = await deps.store.get(id,true);
      if (cancelled()) return aborted();
      if (active !== session) return error(409,'session_changed');
      const saved = checkedLive(session, current => {
        if (cancelled()) return aborted();
        if (!saveSnapshotMatches(current) || saves.has(id) || current.document.revision.number !== revision || revisionContentDigest(current.document) !== contentDigest) return error(409,'session_changed');
        const saveId=randomBytes(32).toString('hex');
        const file = {name,bytes,digest,revision,saveId};
        if (!allows('save', {file,document:current.document,checks:current.technicalChecks,contract:current.contractValidation,pendingImport:current.pendingImport})) return error(422,'secret_detected');
        saves.set(id,{revision,digest,contentDigest,savedAt,saveId});
        try {
          const out = respond(current,{file});
          createdPendingSaves.set(out,{sessionId:id,saveId});
          return out;
        } catch (err) {
          if (saves.get(id)?.saveId === saveId) saves.delete(id);
          throw err;
        }
      });
      return saved.ok ? saved.value : error(409,'session_changed');
    });
  }
  const dispatchChecked = async (req: Request): Promise<Response> => {
    if (req.path.startsWith('/api/workbench/ai/') || /^\/api\/workbench\/sessions\/[^/]+\/ai\//.test(req.path)) {
      return error(403, 'ai_request_refused');
    }
    const id = req.sessionId;
    const release = req.path === '/api/workbench/session/release';
    let allowed;
    try { allowed = deps.aiHost?.allowsWorkbenchSink({
      sink: release ? 'session_release' : 'local_request', direction: 'inbound',
      localOwner: id, fieldPath: ['body'], content: req.body,
    }); } catch { allowed = refuseCheck('request_check'); }
    if (allowed === false) return error(422, 'secret_detected');
    if (req.path === '/api/workbench/session/link-rank/lexical' && !lexicalLinkRankerEnabled) return error(404, 'not_found');
    if (req.path === '/api/workbench/session/link-rank/apply' && !lexicalLinkRankerEnabled && !aiLinkRankerEnabled) return error(404, 'not_found');
    const readinessDryRunMatch = READINESS_DRY_RUN_ROUTE.exec(req.path);
    const isReadinessDryRun = req.method === 'POST' && !!readinessDryRunMatch;
    const isSessionPost = (req.method === 'POST' && req.path.startsWith('/api/workbench/session/')) || isReadinessDryRun;
    let admittedSession:Session|undefined;
    if (isSessionPost) {
      if (!id || !/^[a-f0-9]{64}$/.test(id)) return error(404,'unknown_session');
      if (readinessDryRunMatch && readinessDryRunMatch[1] !== id) return error(403,'session_required');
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
    let precheckEvidenceConflict = false;
    if (admittedSession && id && req.path === '/api/workbench/session/edit' && (activeOperations.get(id) ?? 0) === 0 && (admittedMutations.get(id) ?? 0) === 0) {
      const raw = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string,unknown> : {};
      if (!Object.hasOwn(raw, 'confirmRepair') && !Object.hasOwn(raw, 'expectedOldValueDigest')) {
        const parsedEdit = EditRequest.safeParse(req.body);
        const parsedSnapshot = parsedEdit.success ? Snapshot.safeParse(parsedEdit.data.expectedSnapshot) : undefined;
        if (parsedEdit.success && parsedSnapshot?.success && parsedEdit.data.expectedRevision === admittedSession.document.revision.number
          && parsedSnapshot.data.generation === (generations.get(id) ?? 0) && parsedSnapshot.data.digest === snapshotDigest(admittedSession)) {
          const liveEvidence = evidenceDigestFor(admittedSession);
          const expectedDryRun = dryRunDigestFor(admittedSession, generations.get(id) ?? 0, parsedEdit.data.edit);
          precheckEvidenceConflict = (parsedEdit.data.expectedEvidenceDigest !== undefined && parsedEdit.data.expectedEvidenceDigest !== liveEvidence)
            || (parsedEdit.data.expectedDryRunDigest !== undefined && parsedEdit.data.expectedDryRunDigest !== expectedDryRun);
        }
      }
    }
    let passive = PASSIVE_DESIGN_ROUTES.has(req.path) || req.path === '/api/workbench/session/link-rank/lexical' || isReadinessDryRun || precheckEvidenceConflict;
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
      const responseFingerprint = responseStates.get(response);
      if (responseFingerprint) body.releaseStateFingerprint = responseFingerprint;
      const session = await deps.store.get(sessionId,false);
      if (session && (activeOperations.get(sessionId) ?? 0) === 0 && responseFingerprint === releaseState(session)) { body.releaseGuard = releaseDigest(session); body.releaseStateFingerprint = releaseState(session); body.releaseGuardVersion = releaseVersions.get(sessionId) ?? 0; }
      if (id && id !== sessionId) {
        const sourceFingerprint = sourceResponseStates.get(response);
        if (sourceFingerprint) body.sourceReleaseStateFingerprint = sourceFingerprint;
        const source = await deps.store.get(id, false);
        if (source && (activeOperations.get(id) ?? 0) === 0 && sourceFingerprint === releaseState(source)) {
          body.sourceReleaseGuard = releaseDigest(source);
          body.sourceReleaseGuardVersion = releaseVersions.get(id) ?? 0;
        }
      }
    }
    if (req.path === SUGGESTION_BASE+'accept' && response.status === 200 && id) {
      const responseFingerprint = responseStates.get(response);
      if (responseFingerprint) body.releaseStateFingerprint = responseFingerprint;
      const session = deps.store.getLive(id);
      if (session && (activeOperations.get(id) ?? 0) === 0 && responseFingerprint === releaseState(session)) {body.releaseGuard=releaseDigest(session);body.releaseStateFingerprint=releaseState(session);body.releaseGuardVersion=releaseVersions.get(id) ?? 0;}
    }
    // Validation conflicts can still return the current guard without advancing it.
    const passiveConflict = (typeof mappingAdmission === 'number' || precheckEvidenceConflict) && response.status === 409 && body.error === 'session_changed';
    if ((tracked || passiveConflict) && id && response.status >= 400 && response.status < 500 && req.path !== '/api/workbench/session/packages' && !req.signal?.aborted) {
      const session=await deps.store.get(id,false);
      if (session && (activeOperations.get(id) ?? 0) === 0) {body.releaseGuard=releaseDigest(session);body.releaseStateFingerprint=releaseState(session);body.releaseGuardVersion=releaseVersions.get(id) ?? 0;}
    }
    if (allowsResponse(req,response,sessionId)) return response;
    const createdSave = createdPendingSaves.get(response);
    if (createdSave && saves.get(createdSave.sessionId)?.saveId === createdSave.saveId) {
      saves.delete(createdSave.sessionId);
    }
    if (response.status === 200 && sessionId && responseSink(req, sessionId) !== 'browser_response') {
      await deps.store.release(sessionId);
    }
    return { status: 422, body: { ok: false } };
  };
  return {handle: async req => {
    const scope: { reason?: CheckFailure } = {};
    const response = await (deps.aiHost?.withCheckScope
      ? deps.aiHost.withCheckScope(scope, () => dispatchChecked(req))
      : dispatchChecked(req));
    const { reason } = scope;
    if (!reason) return response;
    deps.onCheckFailure?.(reason);
    // The HTTP boundary still scans the fixed error, including registered keys.
    return error(422, 'credential_check_failed');
  }};
}
