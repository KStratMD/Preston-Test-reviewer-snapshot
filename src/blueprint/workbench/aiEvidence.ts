import { posix } from 'node:path';
import { z } from 'zod';
import { FieldPathSchema } from '../../domain/mapping/MappingContract';
import type { ConsentRecord, FeatureConsent, RecipientConsent, WorkbenchFeature } from '../ai/authority';
import { canonicalDestination, type DecisionKind, type Destination, type GeneratorKind } from '../ai/destination';
import { summarizeModel } from '../ai/generator';
import type { MatchStatus } from '../ai/turn';
import type { FieldOption } from '../design/suggestions/types';
import { DESIGN_LIMITS } from '../design/limits';
import { AnchorSchema, SourceFormatSchema, SourceRefSchema, type Anchor } from '../discovery/contracts';
import { checkEntryName, MAX_ENTRY_NAME_CHARS } from '../discovery/extraction/zipBounds';
import { DISCOVERY_LIMITS } from '../discovery/limits';
import { PROPOSAL_KINDS } from '../discovery/proposals';
import { MAX_STRING_CHARS } from '../engagement/bounds';
import { digestCanonical } from '../engagement/canonical';
import { RecordSchemas, type EngagementDocument } from '../engagement/document';
import { findRecord, isRecordType, RECORD_TYPES, type RecordRef, type RecordType } from '../engagement/records';
import type { CitationRecipe } from './aiCitation';
import type { SentQuestionPassage } from './aiQuestions';
import type { ApprovedRun } from './aiManifest';
import type { SelectedItem } from './aiSelection';

export type EvidenceRecord = EngagementDocument['evidence'][number];
export type EvidenceDraft = Pick<EvidenceRecord, 'statement' | 'label' | 'limitations'> & { sourceRef: string };

export type MappingStatementV1 = Readonly<{
  version: 1;
  usedD3: false;
  requestDigest: string;
  reviewerRole: string;
  sourcePath: string;
  targetPath: string;
  options: readonly FieldOption[];
}>;

export type RecordedModel<K extends GeneratorKind | DecisionKind> = {
  kind: K;
  canonicalBaseUrl: string;
  requestedModel: string;
  match: MatchStatus | 'mixed';
};

export type LinkRankingStatementV1 = Readonly<{
  version: 1;
  usedD3: false;
  requestDigest: string;
  relation: 'response_question' | 'satisfied_by' | 'tested_by';
  sourceRef: RecordRef;
  targetRef: RecordRef;
  reviewerRole: string;
}>;

export type AttributionV1 = {
  feature: WorkbenchFeature;
  statementVersion: 1;
  usedD3: boolean;
  statement: string;
  label: 'inferred' | 'reported';
  target: RecordRef;
  acceptedDigest: string;
  generator: RecordedModel<GeneratorKind> | null;
  screener: RecordedModel<DecisionKind> | null;
  requestDigest: string;
  consentId: string;
};

export type SavedConsentV1 = Pick<ConsentRecord, 'id' | 'time' | 'authorizer' | 'basis' | 'features'> & {
  engagementId: string;
  configurationGeneration: number;
  replacementGeneration: number;
  optInsDigest: string;
  recipients: readonly RecipientConsent[];
};

export type ScreenerSlots = readonly [DecisionKind | '', string, string, MatchStatus | 'mixed' | ''];

export function screenAttribution(sent: number, replies: readonly MatchStatus[], destination: Destination | null): ScreenerSlots {
  if (!sent) return ['', '', '', ''];
  if (!destination || destination.role !== 'screener') return invalidEvidence();
  return [destination.kind as DecisionKind, destination.canonicalBaseUrl, destination.requestedModel, summarizeModel(sent, replies) ?? 'unavailable'];
}

export type InheritanceV1 = { target: RecordRef; source: RecordRef };
export type AiEvidenceKind = 'attribution' | 'consent' | 'inheritance' | 'unknown';
type EvidenceBody = Pick<EvidenceRecord, 'statement' | 'label' | 'sourceRef' | 'limitations'>;

const attributionPrefix = 'blueprint-ai-attribution:v1:';
const consentPrefix = 'blueprint-ai-consent:v1:';
const inheritancePrefix = 'blueprint-ai-d3-inherited:v1:';
const inheritanceStatement = 'D3 classification inherited from a source record';
const consentTitle = 'Blueprint AI consent v1';
const generatorKinds = ['anthropic', 'openai', 'gemini', 'openai_compatible'] as const;
const screenerKinds = ['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions'] as const;
const matchStatuses = ['matched', 'version_label', 'unrecognized', 'unavailable', 'mixed'] as const;
const features = ['mapping', 'discovery', 'verification', 'qa', 'link_ranking', 'contradiction_screening', 'external_sensitivity_triage'] as const;
const roles = ['generator', 'screener'] as const;
const recordId = /^[a-z]+_[a-f0-9]{8,32}$/;
const sha256 = /^[a-f0-9]{64}$/;
const citationRecipesPrefix = 'blueprint-ai-citation-recipes:v1:';
const shortestCitationRecipe: CitationRecipe = {
  version: 1, feature: 'qa', role: 'subject', ref: { type: 'risk', id: 'a_00000000' },
  visibility: 'withheld', fields: [], projectedDigest: null,
};
const encodedItem = encodeURIComponent(JSON.stringify(shortestCitationRecipe)).length;
const encodedBrackets = encodeURIComponent('[]').length;
const encodedComma = encodeURIComponent(',').length;
export const MAX_CITATION_RECIPES = Math.floor(
  (MAX_STRING_CHARS - citationRecipesPrefix.length - encodedBrackets + encodedComma) / (encodedItem + encodedComma),
);
const citationRecipeSchema = z.strictObject({
  version: z.literal(1),
  feature: z.enum(['verification', 'qa']),
  role: z.enum(['subject', 'evidence']),
  ref: z.strictObject({ type: z.enum(RECORD_TYPES), id: z.string().regex(recordId) }),
  visibility: z.enum(['visible', 'withheld']),
  fields: z.array(z.string().regex(/^[a-z][A-Za-z]*$/)),
  d3Fields: z.array(z.string().regex(/^[a-z][A-Za-z]*$/)).min(1).optional(),
  projectedDigest: z.string().regex(sha256).nullable(),
  quote: z.strictObject({
    attributionId: z.string().regex(recordId),
    quoteIndex: z.number().int().min(0).max(DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal - 1),
  }).optional(),
}).refine(recipe => {
  const d3Fields = recipe.d3Fields ?? [];
  if (recipe.ref.type === 'evidence' || recipe.projectedDigest === undefined || new Set(d3Fields).size !== d3Fields.length
    || d3Fields.some(field => !recipe.fields.includes(field))) return false;
  if (recipe.visibility === 'withheld') {
    return recipe.role === 'subject' && !recipe.fields.length && recipe.projectedDigest === null && !recipe.quote;
  }
  return recipe.projectedDigest !== null && (recipe.quote ? recipe.fields.length === 0 :
    recipe.fields.length > 0 && new Set(recipe.fields).size === recipe.fields.length
      && recipe.fields.every(field => Object.hasOwn(RecordSchemas[recipe.ref.type].shape, field)));
}).transform(({ projectedDigest, ...recipe }): CitationRecipe => ({ ...recipe, projectedDigest }));
const citationRecipesSchema = z.array(citationRecipeSchema).max(MAX_CITATION_RECIPES);

function checkedCitationRecipes(recipes: unknown): readonly CitationRecipe[] {
  if (!Array.isArray(recipes) || recipes.length > MAX_CITATION_RECIPES) return invalidEvidence();
  const parsed = citationRecipesSchema.safeParse(recipes);
  if (!parsed.success) return invalidEvidence();
  return parsed.data;
}

export function encodeCitationRecipes(recipes: readonly CitationRecipe[]): string {
  return composeSlots(citationRecipesPrefix, [JSON.stringify(checkedCitationRecipes(recipes))]);
}

export function decodeCitationRecipes(encoded: string): readonly CitationRecipe[] {
  try {
    const [payload] = readSlots(encoded, citationRecipesPrefix, [1]);
    return checkedCitationRecipes(JSON.parse(payload) as unknown);
  } catch {
    return invalidEvidence();
  }
}

export type VerificationStatementV1 = Readonly<{
  version: 1;
  usedD3: boolean;
  requestDigest: string;
  findingDigest: string;
  occurrence: number;
  snapshotDigest: string;
  reviewerRole: string;
  citations: readonly CitationRecipe[];
}>;

const verificationPrefix = 'blueprint-ai-verification:v1:';
const verificationStatementSchema = z.strictObject({
  version: z.literal(1), usedD3: z.boolean(), requestDigest: z.string().regex(sha256),
  findingDigest: z.string().regex(sha256), occurrence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  snapshotDigest: z.string().regex(sha256), reviewerRole: z.string().trim().min(1).max(200),
  citations: z.unknown(),
});

export type QuestionPassageIdentity = Readonly<Omit<SentQuestionPassage, 'handle' | 'text'>>;
export type QuestionStatementV1 = Readonly<{
  version: 1;
  usedD3: boolean;
  requestDigest: string;
  questionDigest: string;
  sufficiency: 'supported' | 'partial';
  citations: readonly CitationRecipe[];
  passages: readonly (QuestionPassageIdentity & Readonly<{ quote: string }>)[];
  context: readonly QuestionPassageIdentity[];
}>;

const questionStatementPrefix = 'blueprint-ai-qa:v1:';
const questionDigest = z.string().regex(sha256);
const questionSource = z.strictObject({
  occurrenceId: z.string().uuid(),
  name: z.string().max(MAX_ENTRY_NAME_CHARS).refine(text => !!text.trim() && !/[\/\\\p{Cc}\p{Cf}]/u.test(text)),
  format: SourceFormatSchema,
  originalSha256: questionDigest,
  extractionSha256: questionDigest,
  archiveSha256: questionDigest.optional(),
  memberPath: z.string().max(MAX_ENTRY_NAME_CHARS).optional(),
}).refine(source => {
  if (!source.memberPath) return source.memberPath === undefined && source.archiveSha256 === undefined;
  if (!source.archiveSha256) return false;
  const entry = checkEntryName(Buffer.from(source.memberPath, 'utf8'), true);
  return entry.ok && !entry.directory && entry.name === source.memberPath && posix.basename(entry.name) === source.name;
});
const questionPassageFields = {
  source: questionSource,
  passageId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  anchor: AnchorSchema,
  start: z.number().int().nonnegative().max(DISCOVERY_LIMITS.text.maxPassageChars),
  end: z.number().int().positive().max(DISCOVERY_LIMITS.text.maxPassageChars),
  xmlDisplayPath: z.string().min(1).max(DISCOVERY_LIMITS.xml.maxDisplayPathChars).optional(),
};
function validQuestionPassage(value: Omit<QuestionPassageIdentity, 'anchor'> & { anchor?: Anchor }): boolean {
  const { source, anchor, start, end, xmlDisplayPath } = value;
  const expected = source.format === 'txt' || source.format === 'md' ? 'text' : source.format;
  return end > start && anchor?.kind === expected && (xmlDisplayPath === undefined || anchor.kind === 'xml');
}

const questionStatementSchema = z.strictObject({
  version: z.literal(1),
  usedD3: z.boolean(),
  requestDigest: questionDigest,
  questionDigest,
  sufficiency: z.enum(['supported', 'partial']),
  citations: z.unknown(),
  context: z.array(z.strictObject(questionPassageFields).refine(validQuestionPassage)
    .transform(({ anchor, ...identity }): QuestionPassageIdentity => ({ ...identity, anchor }))).max(MAX_CITATION_RECIPES),
  passages: z.array(z.strictObject({
    ...questionPassageFields, quote: z.string().max(DISCOVERY_LIMITS.text.maxPassageChars).refine(text => !!text.trim()),
  }).refine(passage => validQuestionPassage(passage) && passage.quote.length === passage.end - passage.start)
    .transform(({ anchor, ...passage }): QuestionStatementV1['passages'][number] => ({ ...passage, anchor }))).max(MAX_CITATION_RECIPES),
});

export function encodeQuestionStatement(value: QuestionStatementV1): string {
  return tryEncodeQuestionStatement(value) ?? invalidEvidence();
}

export function tryEncodeQuestionStatement(value: QuestionStatementV1): string | undefined {
  if (value.citations.length + value.passages.length > MAX_CITATION_RECIPES
    || value.passages.length + value.context.length > MAX_CITATION_RECIPES) return undefined;
  const payload = JSON.stringify({ ...value, citations: checkedCitationRecipes(value.citations) });
  const encoded = tryComposeSlots(questionStatementPrefix + String(value.usedD3) + ':', [payload]);
  if (encoded === undefined) return undefined;
  decodeQuestionStatement(encoded);
  return encoded;
}

export function decodeQuestionStatement(encoded: string): QuestionStatementV1 {
  try {
    const usedD3 = encoded.startsWith(questionStatementPrefix + 'true:');
    const [payload] = readSlots(encoded, questionStatementPrefix + String(usedD3) + ':', [1]);
    const data = questionStatementSchema.parse(JSON.parse(payload) as unknown);
    const citations = checkedCitationRecipes(data.citations);
    if (data.usedD3 !== usedD3 || citations.length + data.passages.length === 0
      || citations.length + data.passages.length > MAX_CITATION_RECIPES
      || citations.some(citation => citation.feature !== 'qa' || citation.role !== 'evidence' || citation.visibility !== 'visible'
        || (!usedD3 && (citation.d3Fields?.length || citation.quote)))) return invalidEvidence();
    const inputs = [...data.passages, ...data.context];
    if ((inputs.length && !usedD3) || inputs.length > MAX_CITATION_RECIPES) return invalidEvidence();
    const locations = new Set<string>();
    const sources = new Map<string, string>();
    for (const { source, passageId, anchor, start, end } of inputs) {
      const id = source.occurrenceId;
      const fingerprint = digestCanonical(source);
      const previous = sources.get(id);
      const location = digestCanonical({ id, passageId, anchor, start, end });
      if ((previous !== undefined && previous !== fingerprint) || locations.has(location)) return invalidEvidence();
      sources.set(id, fingerprint);
      locations.add(location);
    }
    return { ...data, citations };
  } catch {
    return invalidEvidence();
  }
}

const linkRankingStatementPrefix = 'blueprint-ai-link_ranking:v1:false:';
const linkRankingStatementSchema = z.strictObject({
  version: z.literal(1),
  usedD3: z.literal(false),
  requestDigest: z.string().regex(sha256),
  relation: z.enum(['response_question', 'satisfied_by', 'tested_by']),
  sourceRef: z.strictObject({ type: z.enum(['response', 'requirement']), id: z.string().regex(recordId) }),
  targetRef: z.strictObject({ type: z.enum(['question', 'deliverable', 'mapping']), id: z.string().regex(recordId) }),
  reviewerRole: z.string().trim().min(1).max(200),
}).refine(value =>
  (value.relation === 'response_question' && value.sourceRef.type === 'response' && value.targetRef.type === 'question')
  || (value.relation === 'satisfied_by' && value.sourceRef.type === 'requirement' && value.targetRef.type === 'deliverable')
  || (value.relation === 'tested_by' && value.sourceRef.type === 'requirement' && value.targetRef.type === 'mapping'),
);

export function encodeLinkRankingStatement(statement: LinkRankingStatementV1): string {
  const checked = linkRankingStatementSchema.parse(statement);
  const encoded = composeSlots(linkRankingStatementPrefix, [JSON.stringify(checked)]);
  decodeLinkRankingStatement(encoded);
  return encoded;
}

export function decodeLinkRankingStatement(encoded: string): LinkRankingStatementV1 {
  try {
    const [payload] = readSlots(encoded, linkRankingStatementPrefix, [1]);
    return linkRankingStatementSchema.parse(JSON.parse(payload) as unknown);
  } catch {
    return invalidEvidence();
  }
}

export function encodeVerificationStatement(statement: VerificationStatementV1): string {
  const encoded = composeSlots(verificationPrefix + String(statement.usedD3) + ':',
    [JSON.stringify({ ...statement, citations: checkedCitationRecipes(statement.citations) })]);
  decodeVerificationStatement(encoded);
  return encoded;
}

export function decodeVerificationStatement(encoded: string): VerificationStatementV1 {
  try {
    const usedD3 = encoded.startsWith(verificationPrefix + 'true:');
    const [payload] = readSlots(encoded, verificationPrefix + String(usedD3) + ':', [1]);
    const data = verificationStatementSchema.parse(JSON.parse(payload) as unknown);
    const citations = checkedCitationRecipes(data.citations);
    if (data.usedD3 !== usedD3 || citations.some(citation => citation.feature !== 'verification'
      || (!usedD3 && (citation.d3Fields?.length || citation.quote)))) return invalidEvidence();
    return { ...data, citations };
  } catch {
    return invalidEvidence();
  }
}

const maxConsentText = 4000;
const discoveryStatementPrefix = 'blueprint-ai-discovery:v1:true:';
const discoveryDigest = z.string().regex(sha256);
const discoveryText = z.string().min(1).max(MAX_STRING_CHARS).refine(value => value.trim().length > 0);
const discoverySource = z.strictObject({
  id: z.string().regex(/^s\d{2}$/), occurrenceId: z.string().uuid(), name: discoveryText,
  format: z.string().min(1).max(16), originalSha256: discoveryDigest, extractionSha256: discoveryDigest,
  archiveSha256: discoveryDigest.optional(), memberPath: discoveryText.optional(),
}).refine(source => !!source.archiveSha256 === !!source.memberPath);
const discoveryCitation = z.strictObject({
  sourceIndex: z.number().int().nonnegative(), ref: SourceRefSchema, quote: discoveryText, xmlDisplayPath: discoveryText.optional(),
}).refine(citation => citation.xmlDisplayPath === undefined || citation.ref.anchor.kind === 'xml');
const savedResponse = z.strictObject({
  type: z.literal('response'), id: z.string().regex(/^resp_[a-f0-9]{16}$/), digest: discoveryDigest,
});
const discoveryStatementSchema = z.strictObject({
  version: z.literal(1), usedD3: z.literal(true), manifestDigest: discoveryDigest,
  kind: z.enum(PROPOSAL_KINDS), proposalId: z.string().regex(/^p(0[1-9]|1[0-9]|2[0-4])$/),
  reviewerRole: discoveryText.max(200), edited: z.boolean(),
  sources: z.array(discoverySource).max(DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal),
  citations: z.array(discoveryCitation).max(DISCOVERY_LIMITS.proposals.maxSourceRefsPerProposal),
  contradiction: z.strictObject({
    explanation: discoveryText, responses: z.tuple([savedResponse, savedResponse]),
  }).optional(),
}).refine(value => {
  const required = value.kind === 'response' || value.kind === 'business_requirement';
  if ((required && !value.citations.length)
    || (value.kind === 'open_contradiction') !== !!value.contradiction
    || (value.contradiction && value.contradiction.responses[0].id === value.contradiction.responses[1].id)) return false;
  const indexes = new Set(value.citations.map(citation => citation.sourceIndex));
  if (indexes.size !== value.sources.length || new Set(value.sources.map(source => source.id)).size !== value.sources.length
    || new Set(value.sources.map(source => source.occurrenceId)).size !== value.sources.length) return false;
  return value.citations.every(({ sourceIndex, ref }) => {
    const source = value.sources[sourceIndex];
    return !!source && ref.sourceId === source.id && ref.originalSha256 === source.originalSha256
      && ref.extractionSha256 === source.extractionSha256 && ref.anchor.kind === (source.format === 'txt' || source.format === 'md' ? 'text' : source.format);
  });
});

export type DiscoveryStatementV1 = z.infer<typeof discoveryStatementSchema>;

export function decodeDiscoveryStatement(statement: string): DiscoveryStatementV1 {
  try {
    const [payload] = readSlots(statement, discoveryStatementPrefix, [1]);
    return discoveryStatementSchema.parse(JSON.parse(payload) as unknown);
  } catch {
    return invalidEvidence();
  }
}

export function encodeDiscoveryStatement(statement: DiscoveryStatementV1): string {
  const encoded = composeSlots(discoveryStatementPrefix, [JSON.stringify(statement)]);
  decodeDiscoveryStatement(encoded);
  return encoded;
}

export function discoveryStatement(
  item: SelectedItem, run: ApprovedRun, contradiction?: DiscoveryStatementV1['contradiction'],
): DiscoveryStatementV1 {
  const sources: DiscoveryStatementV1['sources'] = [];
  const citations = item.citations.map(({ ref, quote, xmlDisplayPath }) => {
    let sourceIndex = sources.findIndex(source => source.id === ref.sourceId);
    if (sourceIndex === -1) {
      const source = run.occurrences.find(occurrence => occurrence.id === ref.sourceId);
      if (!source) return invalidEvidence();
      const { id, occurrenceId, name, format, originalSha256, extractionSha256, archiveSha256, memberPath } = source;
      sourceIndex = sources.push({ id, occurrenceId, name, format, originalSha256, extractionSha256,
        ...(archiveSha256 && memberPath ? { archiveSha256, memberPath } : {}) }) - 1;
    }
    return { sourceIndex, ref, quote, ...(xmlDisplayPath ? { xmlDisplayPath } : {}) };
  });
  return { version: 1, usedD3: true, manifestDigest: run.manifestDigest, kind: item.kind, proposalId: item.proposalId,
    reviewerRole: item.reviewerRole, edited: item.edited, sources, citations, ...(contradiction ? { contradiction } : {}) };
}
const mappingStatementPrefix = 'blueprint-ai-mapping:v1:false:';
const mappingPath = z.string().max(DESIGN_LIMITS.catalog.maxPathChars).pipe(FieldPathSchema);
const mappingStatementSchema = z.strictObject({
  version: z.literal(1),
  usedD3: z.literal(false),
  requestDigest: z.string().regex(sha256),
  reviewerRole: z.string().min(1).max(200).refine(value => value.trim() === value),
  sourcePath: mappingPath,
  targetPath: mappingPath,
  options: z.array(z.strictObject({
    side: z.enum(['source', 'target']),
    path: mappingPath,
    option: z.enum(['enum', 'description']),
  })).max(2 * DESIGN_LIMITS.suggestions.maxKeys),
}).refine(value => new Set(value.options.map(({ side, path, option }) =>
  JSON.stringify([side, path, option]))).size === value.options.length);

export function decodeMappingStatement(statement: string): MappingStatementV1 {
  try {
    const [payload] = readSlots(statement, mappingStatementPrefix, [1]);
    const result = mappingStatementSchema.parse(JSON.parse(payload) as unknown);
    return result as MappingStatementV1;
  } catch {
    return invalidEvidence();
  }
}

export function encodeMappingStatement(statement: MappingStatementV1): string {
  const encoded = composeSlots(mappingStatementPrefix, [JSON.stringify(statement)]);
  decodeMappingStatement(encoded);
  return encoded;
}

const contradictionStatementPrefix = 'blueprint-ai-contradiction_screening:v1:';
const savedQuestion = z.strictObject({
  type: z.literal('question'),
  id: z.string().regex(/^q_[a-f0-9]{8,32}$/),
  digest: discoveryDigest,
});
const screenedResponse = z.strictObject({
  type: z.literal('response'),
  id: z.string().regex(/^resp_[a-f0-9]{16}$/),
  digest: discoveryDigest,
  recordedDate: z.string().min(1).max(64).nullable().optional(),
});
const contradictionStatementSchema = z.strictObject({
  version: z.literal(1),
  usedD3: z.boolean(),
  requestDigest: discoveryDigest,
  pairId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  rubricVersion: z.literal(1),
  rubricDigest: discoveryDigest,
  label: z.literal('conflicting'),
  reviewerRole: discoveryText.max(200),
  explanation: discoveryText,
  question: savedQuestion.optional(),
  questionId: z.string().regex(/^q_[a-f0-9]{8,32}$/).optional(),
  responses: z.tuple([screenedResponse, screenedResponse]),
}).refine(
  value => value.responses[0].id !== value.responses[1].id
    && !(value.question !== undefined && value.questionId !== undefined),
);

export type ContradictionStatementResponseV1 = Readonly<{
  type: 'response';
  id: string;
  digest: string;
  recordedDate?: string | null;
}>;

export type ContradictionStatementV1 = Readonly<{
  version: 1;
  usedD3: boolean;
  requestDigest: string;
  pairId: string;
  rubricVersion: 1;
  rubricDigest: string;
  label: 'conflicting';
  reviewerRole: string;
  explanation: string;
  question?: Readonly<{ type: 'question'; id: string; digest: string }>;
  questionId?: string;
  responses: readonly [ContradictionStatementResponseV1, ContradictionStatementResponseV1];
}>;

export function decodeContradictionStatement(encoded: string): ContradictionStatementV1 {
  try {
    const usedD3 = encoded.startsWith(contradictionStatementPrefix + 'true:');
    const [payload] = readSlots(encoded, contradictionStatementPrefix + String(usedD3) + ':', [1]);
    const parsed = contradictionStatementSchema.parse(JSON.parse(payload) as unknown);
    if (parsed.usedD3 !== usedD3) return invalidEvidence();
    const [first, second] = parsed.responses;
    if (!first || !second) return invalidEvidence();
    const toResponse = (entry: typeof first): ContradictionStatementResponseV1 => ({
      type: entry.type,
      id: entry.id,
      digest: entry.digest,
      ...(entry.recordedDate !== undefined ? { recordedDate: entry.recordedDate } : {}),
    });
    return {
      version: parsed.version,
      usedD3: parsed.usedD3,
      requestDigest: parsed.requestDigest,
      pairId: parsed.pairId,
      rubricVersion: parsed.rubricVersion,
      rubricDigest: parsed.rubricDigest,
      label: parsed.label,
      reviewerRole: parsed.reviewerRole,
      explanation: parsed.explanation,
      ...(parsed.question ? {
        question: {
          type: parsed.question.type,
          id: parsed.question.id,
          digest: parsed.question.digest,
        },
      } : {}),
      ...(parsed.questionId ? { questionId: parsed.questionId } : {}),
      responses: [toResponse(first), toResponse(second)],
    };
  } catch {
    return invalidEvidence();
  }
}

export function encodeContradictionStatement(statement: ContradictionStatementV1): string {
  const encoded = composeSlots(contradictionStatementPrefix + String(statement.usedD3) + ':', [JSON.stringify(statement)]);
  decodeContradictionStatement(encoded);
  return encoded;
}

function invalidEvidence(): never {
  throw new Error('invalid_evidence');
}

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || value.trim() === '') return invalidEvidence();
  return value;
}

function evidenceText(value: string | undefined): string {
  return boundedText(value, MAX_STRING_CHARS);
}

function stableId(value: string): string {
  if (value !== value.trim() || !recordId.test(value)) return invalidEvidence();
  return value;
}

function consentId(value: string): string {
  if (value !== value.trim()) return invalidEvidence();
  return boundedText(value, 128);
}

function digest(value: string): string {
  if (value.length !== 64 || !sha256.test(value)) return invalidEvidence();
  return value;
}

function encodeSlot(value: string): string {
  if (typeof value !== 'string' || value.length > MAX_STRING_CHARS) return invalidEvidence();
  try {
    return encodeURIComponent(value);
  } catch {
    return invalidEvidence();
  }
}

function decodeSlot(field: string): string {
  try {
    const decoded = decodeURIComponent(field);
    if (encodeSlot(decoded) !== field) return invalidEvidence();
    return decoded;
  } catch {
    return invalidEvidence();
  }
}

function readSlots(sourceRef: string | undefined, prefix: string, lengths: readonly number[]): string[] {
  const text = evidenceText(sourceRef);
  if (!text.startsWith(prefix)) return invalidEvidence();
  const parts = text.slice(prefix.length).split(':');
  if (!lengths.includes(parts.length)) return invalidEvidence();
  return parts.map(decodeSlot);
}

function composeSlots(prefix: string, values: readonly string[]): string {
  return tryComposeSlots(prefix, values) ?? invalidEvidence();
}

function tryComposeSlots(prefix: string, values: readonly string[]): string | undefined {
  if (values.some(value => typeof value === 'string' && value.length > MAX_STRING_CHARS)) return undefined;
  const encoded = prefix + values.map(encodeSlot).join(':');
  return encoded.length > MAX_STRING_CHARS ? undefined : evidenceText(encoded);
}

function typedRef(type: string, id: string): RecordRef {
  if (!isRecordType(type)) return invalidEvidence();
  return { type, id: stableId(id) };
}

export function aiEvidenceKind(row: Pick<EvidenceRecord, 'sourceRef'>): AiEvidenceKind | null {
  const marker = row.sourceRef;
  if (!marker?.startsWith('blueprint-ai-')) return null;
  if (marker.startsWith('blueprint-ai-attribution:')) return 'attribution';
  if (marker.startsWith('blueprint-ai-consent:')) return 'consent';
  if (marker.startsWith('blueprint-ai-d3-inherited:')) return 'inheritance';
  return 'unknown';
}

type EvidenceIdentity = {
  target: RecordRef | null;
  source: RecordRef | null;
  consentId: string | null;
  engagementId: string | null;
};

function tryIdentityRef(parts: readonly string[], offset: number): RecordRef | null {
  try {
    return typedRef(decodeSlot(parts[offset]), decodeSlot(parts[offset + 1]));
  } catch {
    return null;
  }
}

/** Identify a damaged row only from fields with a defined layout and strict encoding. */
export function evidenceIdentity(row: EvidenceRecord): EvidenceIdentity {
  const sourceRef = row.sourceRef;
  const unreadable: EvidenceIdentity = { target: null, source: null, consentId: null, engagementId: null };
  if (!sourceRef || sourceRef.length > MAX_STRING_CHARS) return unreadable;
  const attribution = sourceRef.startsWith(attributionPrefix);
  const inheritance = sourceRef.startsWith(inheritancePrefix);
  const consent = sourceRef.startsWith(consentPrefix);
  if (!attribution && !inheritance && !consent) return unreadable;
  const prefix = attribution ? attributionPrefix : inheritance ? inheritancePrefix : consentPrefix;
  const parts = sourceRef.slice(prefix.length).split(':');
  const target = attribution ? tryIdentityRef(parts, 1) : inheritance ? tryIdentityRef(parts, 0) : null;
  const source = inheritance ? tryIdentityRef(parts, 2) : null;
  let id: string | null = null;
  let engagementId: string | null = null;
  if (consent || (attribution && parts.length === 14)) {
    try {
      id = consentId(decodeSlot(parts[attribution ? 13 : 0]));
    } catch {
      // A malformed or ambiguous slot must not select a consent.
    }
  }
  if (consent) {
    try {
      engagementId = stableId(decodeSlot(parts[1]));
    } catch {
      // Consent integrity reports an unreadable field against the identifiable consent ID.
    }
  }
  return { target, source, consentId: id, engagementId };
}

function destination(role: 'generator' | 'screener', kind: string, canonicalBaseUrl: string, requestedModel: string, versionLabel?: string | null) {
  try {
    const parsed = canonicalDestination({ role, kind, canonicalBaseUrl, requestedModel, versionLabel });
    if (parsed.canonicalBaseUrl !== canonicalBaseUrl) return invalidEvidence();
    return parsed;
  } catch {
    return invalidEvidence();
  }
}

function recordedModel<K extends GeneratorKind | DecisionKind>(
  role: 'generator' | 'screener',
  kinds: readonly K[],
  [kindSlot, canonicalBaseUrl, requestedModel, status]: readonly string[],
): RecordedModel<K> {
  const kind = kinds.find(value => value === kindSlot);
  const match = matchStatuses.find(value => value === status);
  if (!kind || !match) return invalidEvidence();
  destination(role, kind, canonicalBaseUrl, requestedModel);
  return { kind, canonicalBaseUrl, requestedModel, match };
}

function matchSlots(binding: RecordedModel<GeneratorKind | DecisionKind>): string[] {
  return [binding.kind, binding.canonicalBaseUrl, binding.requestedModel, binding.match];
}

function checkStatement(statement: string, feature: WorkbenchFeature): boolean {
  evidenceText(statement);
  const prefix = `blueprint-ai-${feature}:v1:`;
  if (!statement.startsWith(prefix)) return invalidEvidence();
  const [flag, ...payload] = statement.slice(prefix.length).split(':');
  if ((flag !== 'true' && flag !== 'false') || !payload.length) return invalidEvidence();
  const usedD3 = flag === 'true';
  if (((feature === 'mapping' || feature === 'link_ranking') && usedD3) || (feature === 'discovery' && !usedD3)) return invalidEvidence();
  // Writer-specific decoders apply field rules and exact arity to the remaining slots.
  payload.forEach(decodeSlot);
  return usedD3;
}

function readAttribution(row: EvidenceBody): AttributionV1 {
  const slots = readSlots(row.sourceRef, attributionPrefix, [14]);
  const feature = features.find(value => value === slots[0]);
  const label = row.label;
  if (!feature || (label !== 'inferred' && label !== 'reported')) return invalidEvidence();
  if (row.limitations !== undefined && row.limitations.length > MAX_STRING_CHARS) return invalidEvidence();
  const target = typedRef(slots[1], slots[2]);
  if (target.type === 'evidence' || (label === 'reported' && (feature !== 'discovery' || target.type !== 'response'))) {
    return invalidEvidence();
  }
  const gen = slots.slice(4, 8);
  const generator = gen.every(slot => slot === '') ? null : recordedModel('generator', generatorKinds, gen);
  const screen = slots.slice(8, 12);
  const screener = screen.every(slot => slot === '') ? null : recordedModel('screener', screenerKinds, screen);
  if (feature === 'link_ranking') {
    if ((generator === null) === (screener === null)) return invalidEvidence();
    if (generator?.match === 'mixed' || screener?.match === 'mixed') return invalidEvidence();
  } else {
    if (!generator) return invalidEvidence();
    if (feature !== 'discovery' && feature !== 'contradiction_screening'
      && (generator.match === 'mixed' || screener !== null)) return invalidEvidence();
  }
  return {
    feature, statementVersion: 1, usedD3: checkStatement(row.statement, feature), statement: row.statement, label,
    target, acceptedDigest: digest(slots[3]), generator, screener, requestDigest: digest(slots[12]), consentId: consentId(slots[13]),
  };
}

export function encodeAttribution(a: AttributionV1): EvidenceDraft {
  const sourceRef = composeSlots(attributionPrefix, [
    a.feature, a.target.type, a.target.id, a.acceptedDigest,
    ...(a.generator ? matchSlots(a.generator) : ['', '', '', '']),
    ...(a.screener ? matchSlots(a.screener) : ['', '', '', '']),
    a.requestDigest, a.consentId,
  ]);
  const draft = { sourceRef, statement: a.statement, label: a.label };
  const checked = readAttribution(draft);
  if (a.statementVersion !== checked.statementVersion || a.usedD3 !== checked.usedD3) return invalidEvidence();
  return draft;
}

export function decodeAttribution(row: EvidenceRecord): AttributionV1 {
  return readAttribution(row);
}

const featureSchema = z.object({
  feature: z.enum(features),
  roles: z.array(z.enum(roles)).min(1).max(2),
  dataClasses: z.array(z.enum(['D1', 'D2', 'D3'])).min(1).max(3),
  optIns: z.array(z.enum(['mappingEnums', 'fieldDescriptions', 'commercialFields', 'acceptedQuotes', 'sourcePassages'])).max(5),
}).strict();
const consentPolicy: Record<WorkbenchFeature, { dataClasses: readonly string[]; optIns: readonly string[] }> = {
  mapping: { dataClasses: ['D1', 'D2'], optIns: ['mappingEnums', 'fieldDescriptions'] },
  discovery: { dataClasses: ['D2', 'D3'], optIns: [] },
  verification: { dataClasses: ['D1', 'D2', 'D3'], optIns: ['commercialFields', 'acceptedQuotes'] },
  qa: { dataClasses: ['D2', 'D3'], optIns: ['commercialFields', 'acceptedQuotes', 'sourcePassages'] },
  link_ranking: { dataClasses: ['D2'], optIns: [] },
  contradiction_screening: { dataClasses: ['D2', 'D3'], optIns: [] },
  external_sensitivity_triage: { dataClasses: ['D2', 'D3'], optIns: [] },
};
const recipientSchema = z.object({
  generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  model: z.string().min(1).max(128),
  versionLabel: z.string().min(1).max(128).nullable(),
  operator: z.string().min(1).max(maxConsentText),
  restrictions: z.object({
    processing: z.literal('no restriction'), provider: z.literal('no restriction'), onwardTransfer: z.literal('no restriction'),
  }).strict(),
  retention: z.string().min(1).max(maxConsentText).optional(),
  training: z.string().min(1).max(maxConsentText).optional(),
  nonForwardingConfirmed: z.literal(true).optional(),
}).strict();

function parseLine(line: string | undefined, label: string): unknown {
  if (!line?.startsWith(label + ' ')) return invalidEvidence();
  try {
    const encoded = line.slice(label.length + 1);
    const parsed: unknown = JSON.parse(encoded);
    if (JSON.stringify(parsed) !== encoded) return invalidEvidence();
    return parsed;
  } catch {
    return invalidEvidence();
  }
}

function containsOnly(values: readonly string[], allowed: readonly string[]): boolean {
  return new Set(values).size === values.length && values.every(value => allowed.includes(value));
}

function parseFeature(raw: unknown): FeatureConsent {
  const parsed = featureSchema.safeParse(raw);
  if (!parsed.success) return invalidEvidence();
  const value = parsed.data;
  const policy = consentPolicy[value.feature];
  const allowedRoles = value.feature === 'discovery' || value.feature === 'contradiction_screening'
    || value.feature === 'link_ranking' ? roles : ['generator'];
  const hasRequiredRole = value.feature === 'link_ranking'
    ? value.roles.length > 0
    : value.roles.includes('generator');
  if (!hasRequiredRole
      || !containsOnly(value.roles, allowedRoles)
      || !containsOnly(value.dataClasses, policy.dataClasses)
      || !containsOnly(value.optIns, policy.optIns)) return invalidEvidence();
  return value;
}

function configuredGeneration(raw: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || String(value) !== raw) return invalidEvidence();
  return value;
}

function timeStamp(raw: string): string {
  const value = new Date(raw);
  if (!Number.isFinite(value.valueOf()) || value.toISOString() !== raw) return invalidEvidence();
  return raw;
}

function parseRecipient(group: readonly string[], role: 'generator' | 'screener', line: string | undefined): RecipientConsent {
  const [savedRole, kind, base, model] = group;
  if (savedRole !== role) return invalidEvidence();
  const label = role === 'generator' ? 'Generator' : 'Screener';
  const parsed = recipientSchema.safeParse(parseLine(line, label));
  if (!parsed.success || parsed.data.model !== model) return invalidEvidence();
  const value = parsed.data;
  const bound = destination(role, kind, base, model, value.versionLabel);
  const recipient: RecipientConsent = { binding: { role, destination: bound, generation: value.generation }, restrictions: value.restrictions };
  if (bound.destinationClass === 'custom_remote') {
    if (value.nonForwardingConfirmed !== undefined) return invalidEvidence();
    return { ...recipient, terms: {
      operator: boundedText(value.operator, maxConsentText), retention: boundedText(value.retention, maxConsentText),
      training: boundedText(value.training, maxConsentText),
    } };
  }
  if (value.retention !== undefined || value.training !== undefined) return invalidEvidence();
  if (bound.destinationClass === 'local') {
    if (value.operator !== 'local endpoint' || value.nonForwardingConfirmed !== true) return invalidEvidence();
    return { ...recipient, nonForwardingConfirmed: true };
  }
  if (value.operator !== bound.kind || value.nonForwardingConfirmed !== undefined) return invalidEvidence();
  return recipient;
}

function scopeDigest(scopes: readonly FeatureConsent[]): string {
  // Bind the roles and data classes alongside the opt-ins in the fixed v1 slot.
  return digestCanonical(scopes);
}

function readConsent(row: EvidenceBody): SavedConsentV1 {
  if (row.label !== 'reported') return invalidEvidence();
  const slots = readSlots(row.sourceRef, consentPrefix, [10, 14]);
  const lines = evidenceText(row.statement).split('\n');
  if (lines[0] !== consentTitle) return invalidEvidence();
  const authorizer = boundedText(parseLine(lines[1], 'Authorizer'), maxConsentText);
  const basis = boundedText(parseLine(lines[2], 'Basis'), maxConsentText);
  const recipientCount = (slots.length - 6) / 4;
  const recipientOffset = lines.length - recipientCount;
  const scope = lines.slice(3, recipientOffset).map(line => parseFeature(parseLine(line, 'Feature')));
  const needsGenerator = scope.some(item => item.roles.includes('generator'));
  const needsScreener = scope.some(item => item.roles.includes('screener'));
  const expectedRoles: ('generator' | 'screener')[] = [
    ...(needsGenerator ? ['generator' as const] : []),
    ...(needsScreener ? ['screener' as const] : []),
  ];
  if (!scope.length || new Set(scope.map(item => item.feature)).size !== scope.length
      || expectedRoles.length !== recipientCount) return invalidEvidence();
  const groups = expectedRoles.map((role, index) =>
    parseRecipient(slots.slice(2 + index * 4, 6 + index * 4), role, lines[recipientOffset + index]));
  const [optInsDigest, config, replacement, time] = slots.slice(-4);
  if (scopeDigest(scope) !== optInsDigest) return invalidEvidence();
  return {
    id: consentId(slots[0]), engagementId: stableId(slots[1]), authorizer, basis,
    features: scope, recipients: groups, optInsDigest, configurationGeneration: configuredGeneration(config),
    replacementGeneration: configuredGeneration(replacement), time: timeStamp(time),
  };
}

function describeRecipient({ binding, restrictions, terms, nonForwardingConfirmed }: RecipientConsent): string {
  const { destination: bound } = binding;
  const operator = terms
    ? boundedText(terms.operator, maxConsentText)
    : bound.destinationClass === 'local' ? 'local endpoint' : bound.kind;
  return (binding.role === 'generator' ? 'Generator ' : 'Screener ') + JSON.stringify({
    generation: binding.generation, model: bound.requestedModel, versionLabel: bound.versionLabel,
    operator, restrictions,
    ...(terms ? { retention: boundedText(terms.retention, maxConsentText), training: boundedText(terms.training, maxConsentText) } : {}),
    ...(nonForwardingConfirmed === undefined ? {} : { nonForwardingConfirmed }),
  });
}

export function encodeConsent(c: ConsentRecord): EvidenceDraft {
  const scope = c.features.map(parseFeature);
  const recipients = [...c.recipients].sort((a, b) => roles.indexOf(a.binding.role) - roles.indexOf(b.binding.role));
  // The v1 configuration slot records the Workbench epoch. The statement keeps each recipient's own generation.
  const slots = [c.id, c.scope.engagementId, ...recipients.flatMap(({ binding }) => [
    binding.role, binding.destination.kind, binding.destination.canonicalBaseUrl, binding.destination.requestedModel,
  ]), scopeDigest(scope), String(c.scope.epoch), String(c.scope.replacementGeneration), c.time];
  const statement = [
    consentTitle,
    'Authorizer ' + JSON.stringify(boundedText(c.authorizer, maxConsentText)),
    'Basis ' + JSON.stringify(boundedText(c.basis, maxConsentText)),
    ...scope.map(feature => 'Feature ' + JSON.stringify(feature)), ...recipients.map(describeRecipient),
  ].join('\n');
  const draft = { sourceRef: composeSlots(consentPrefix, slots), statement, label: 'reported' as const };
  readConsent(draft);
  return draft;
}

export function decodeConsent(row: EvidenceRecord): SavedConsentV1 {
  return readConsent(row);
}

export function encodeInheritance(m: InheritanceV1): EvidenceDraft {
  const target = typedRef(m.target.type, m.target.id);
  const source = typedRef(m.source.type, m.source.id);
  return {
    sourceRef: composeSlots(inheritancePrefix, [target.type, target.id, source.type, source.id]),
    statement: inheritanceStatement,
    label: 'inferred',
  };
}

export function decodeInheritance(row: EvidenceRecord): InheritanceV1 {
  if (row.label !== 'inferred' || row.statement !== inheritanceStatement) return invalidEvidence();
  const [targetType, targetId, sourceType, sourceId] = readSlots(row.sourceRef, inheritancePrefix, [4]);
  return { target: typedRef(targetType, targetId), source: typedRef(sourceType, sourceId) };
}

const commonMetadata = new Set(['id', 'status', 'retiredReason', 'shareable', 'externalAlias', 'legacy']);
const lifecycleFields: Partial<Record<RecordType, readonly string[]>> = {
  response: ['recordedAt'],
  evidence: ['observedAt'],
  decision: ['decidedAt', 'supersededById', 'revokedReason'],
};

export function substantiveDigest(doc: EngagementDocument, target: RecordRef): string | null {
  const record = findRecord(doc, target);
  if (!record) return null;
  const data: Record<string, unknown> = record;
  const projected: Record<string, unknown> = {};
  for (const field of Object.keys(RecordSchemas[target.type].shape)) {
    if (!commonMetadata.has(field) && !lifecycleFields[target.type]?.includes(field) && data[field] !== undefined) {
      projected[field] = data[field];
    }
  }
  return digestCanonical(projected);
}
