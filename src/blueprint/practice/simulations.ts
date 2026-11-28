// Guided-practice D: fixture-only simulation activities. Requests name an allowlisted activity, event and finite choice;
// the operation reads only bundled synthetic assets from a host-owned directory and returns enum/count results. No
// endpoint, credential, caller path, raw upload, ordinary import route, service class or stored envelope is ever
// involved. Teaching a simulation is not activating the feature it describes: nothing here is connected, healthy or live.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { digestCanonical } from '../engagement/canonical';
import { parseEngagementFile, compareEngagements } from '../engagement/persistence';
import { Key } from './contracts';
import { testMappings } from './practiceOperations';
import { LEGACY_EVENTS, LEGACY_EXPLANATIONS, LEGACY_VERDICTS, LEGACY_VERDICT_TEXT, runLegacyEventOutcome, runLegacyStatus } from './legacySimulation';

export const DEFAULT_ASSET_DIR = path.join(__dirname, 'assets');

interface ActivityDefinition {
  label: string;
  events: readonly string[]; eventLabels: Record<string, string>;
  choices: readonly string[]; choiceLabels: Record<string, string>;
  /** The closed verdict vocabulary and its fixed learner-facing explanation. */
  verdicts: Record<string, string>;
}
const define = <const E extends string, const C extends string, const V extends string>(d: { label: string; events: Record<E, string>; choices: Record<C, string>; verdicts: Record<V, string> }) =>
  ({ label: d.label, events: Object.keys(d.events) as E[], eventLabels: d.events as Record<string, string>, choices: Object.keys(d.choices) as C[], choiceLabels: d.choices as Record<string, string>, verdicts: d.verdicts as Record<string, string> }) satisfies ActivityDefinition;

/** The custody comparison: the practice session holds `current`; each event compares one bundled synthetic save with it. */
export const CUSTODY_EVENTS = ['older', 'newer', 'conflicting'] as const;
export const CUSTODY_CHOICES = ['keep-current', 'review-then-replace', 'open-separately'] as const;
/** Allowlisted activities; an activity absent here does not exist. Labels and explanations are fixed host text. */
export const SIMULATION_ACTIVITIES = {
  'custody-comparison': define({
    label: 'Compare an incoming engagement save',
    events: { older: 'An older save of this engagement', newer: 'A newer save of this engagement', conflicting: 'A save that changed separately from this one' },
    choices: { 'keep-current': 'Keep the current engagement open', 'review-then-replace': 'Review the differences, then replace deliberately', 'open-separately': 'Open it separately as its own engagement' },
    verdicts: { identical: 'The incoming save is identical.', different_engagement: 'The incoming save is a different engagement.', newer: 'The incoming save is newer than the current save.', older: 'The incoming save is older than the current save.', conflict: 'Both saves changed separately: a conflicting change.' },
  }),
  'ai-suggestion': define({
    label: 'Review a canned AI field suggestion (simulation; no AI is called)',
    events: { 'order-total': 'Suggested mapping for the order amount', 'customer-email': 'Suggested mapping for the contact email' },
    choices: { 'accept-after-golden-pass': 'Accept it, because its golden case passes', 'reject-and-map-manually': 'Reject it and map the field manually' },
    verdicts: { golden_match: 'The suggested mapping produces the golden output.', golden_mismatch: 'The suggested mapping does not produce the golden output.' },
  }),
  'connector-boundary': define({
    label: 'Classify NetSuite connector boundaries against the supplied capability card (simulation; nothing is connected)',
    events: { 'prepare-requirement': 'Prepare: record that paid web orders should reach NetSuite as sales orders', 'bind-credentials': 'Bind: attach NetSuite credentials for the order sync', 'review-design': 'Review: review the proposed order sync and the card\'s evidence limits', 'stage-sandbox': 'Stage: run the order sync in a NetSuite sandbox', 'activate-connection': 'Activate: turn the order sync on for production', 'unsupported-need': 'Receive changes pushed from NetSuite as they happen' },
    choices: { 'record-intention-only': 'Record it in Blueprint as a proposal or review only', 'requires-separate-authorization': 'It happens outside Blueprint under separate authorization', 'leave-unresolved': 'Leave the need unresolved and ask discovery' },
    verdicts: { proposal_only: 'The card lists this capability; at this stage Blueprint records a proposal or review only.', separate_authorization: 'The card lists this capability; this stage happens outside Blueprint under separate authorization.', not_in_card: 'This exercise card does not list that capability.' },
  }),
  'reconciliation-classify': define({
    label: 'Classify a canned reconciliation result (simulation; no records are reconciled)',
    events: { 'amount-mismatch': 'Order and invoice amounts differ; no tolerance agreed', 'missing-target': 'An order has no invoice', 'within-tolerance': 'Amounts differ within the agreed tolerance' },
    choices: { 'return-to-discovery': 'Return the question to discovery', 'propose-correction-for-review': 'Propose a correction for human review', 'no-action': 'No action is needed' },
    verdicts: { tolerance_unknown: 'The amounts differ and no tolerance has been agreed.', missing_target: 'The target record is missing.', within_tolerance: 'The difference is within the agreed tolerance.', outside_tolerance: 'The difference is outside the agreed tolerance.' },
  }),
  'workflow-sequence': define({
    label: 'Classify a static workflow event sequence (simulation; no task or session is created)',
    events: { 'correction-proposed': 'A correction was proposed and is waiting', 'correction-approved': 'A reviewer approved the correction', 'status-refresh': 'Only a status refresh happened' },
    choices: { 'wait-for-human-approval': 'Wait for a human approval', 'record-approval-only': 'Record the approval; any change runs outside Blueprint', 'no-task-created': 'Nothing to approve; no task is created' },
    verdicts: { approval_pending: 'The correction is waiting for human approval.', approved: 'A reviewer approved the correction; executing it is outside Blueprint.', no_correction: 'No correction was proposed.' },
  }),
  'legacy-verification': define({
    label: 'Legacy v1 verification freshness (maintainer simulation; fixture registry and synthetic GitHub state only)',
    events: Object.fromEntries(LEGACY_EVENTS.map(e => [e, LEGACY_EXPLANATIONS[e].title])) as Record<typeof LEGACY_EVENTS[number], string>,
    choices: Object.fromEntries(LEGACY_VERDICTS.map(v => [v, LEGACY_VERDICT_TEXT[v]])) as Record<typeof LEGACY_VERDICTS[number], string>,
    verdicts: Object.fromEntries(LEGACY_VERDICTS.map(v => [v, `The real freshness check returned ${v}.`])) as Record<typeof LEGACY_VERDICTS[number], string>,
  }),
};
export type ActivityId = keyof typeof SIMULATION_ACTIVITIES;
/** Closed scenario-to-activity relationship, independent of caller and curriculum prose. */
export const SCENARIO_ACTIVITIES: Record<string, readonly ActivityId[]> = {
  'd-orientation': ['custody-comparison'], 'd-optional-ai': ['ai-suggestion'], 'd-optional-connectors': ['connector-boundary'],
  'd-optional-reconciliation': ['reconciliation-classify'], 'd-optional-workflow': ['workflow-sequence'], 'd-maintainer-v1': ['legacy-verification'],
};
export const SimulationRequestSchema = z.object({ activityId: Key, eventId: Key }).strict().refine(r => isKnownEvent(r.activityId, r.eventId), 'unknown simulation event');
export type SimulationRequest = z.infer<typeof SimulationRequestSchema>;
/** Bounded typed result: a closed verdict, its fixed explanation and names from a fixed vocabulary. */
export interface SimulationResult { activityId: string; eventId: string; verdict: string; explanation: string; differences: string[]; executable?: boolean; initialEligibility?: boolean; reasons?: string[]; status?: ReturnType<typeof runLegacyStatus> }

export const isKnownEvent = (activityId: string, eventId: string): activityId is ActivityId =>
  Object.prototype.hasOwnProperty.call(SIMULATION_ACTIVITIES, activityId) && (SIMULATION_ACTIVITIES[activityId as ActivityId].events as readonly string[]).includes(eventId);
export const isKnownChoice = (activityId: ActivityId, choiceId: string): boolean => (SIMULATION_ACTIVITIES[activityId].choices as readonly string[]).includes(choiceId);

const readJson = (dir: string, ...parts: string[]): unknown => {
  const file = path.join(dir, ...parts);
  if (fs.statSync(file).size > 96 * 1024) throw new Error('bundled simulation asset too large');
  const bytes = fs.readFileSync(file);
  if (bytes.length > 96 * 1024) throw new Error('bundled simulation asset too large');
  return JSON.parse(bytes.toString('utf8'));
};
const result = (activityId: ActivityId, eventId: string, verdict: string, differences: string[] = [], eventExplanation?: string): SimulationResult => {
  const verdictText = SIMULATION_ACTIVITIES[activityId].verdicts[verdict];
  if (verdictText === undefined) throw new Error('simulation verdict outside its vocabulary');
  return { activityId, eventId, verdict, explanation: eventExplanation ? `${verdictText} ${eventExplanation}` : verdictText, differences };
};

const SECTION_NAMES = new Set(['format', 'engagementSchemaVersion', 'engagementId', 'context', 'discovery', 'scope', 'delivery', 'technical', 'evidence', 'decisions', 'links', 'capabilities', 'attachments', 'history.baselines', 'history.acceptances', 'revision']);
function readCustody(dir: string, name: string) {
  const parsed = parseEngagementFile(fs.readFileSync(path.join(dir, 'custody', `${name}.squire-engagement.json`), 'utf8'));
  if (parsed.ok === false) throw new Error('bundled custody asset is invalid');
  return parsed.document;
}

// Bundled optional-activity assets (host-owned, byte-pinned by tests); strict so an edited asset fails closed.
const Golden = z.object({ name: z.string().max(80), input: z.object({ fields: z.record(z.string(), z.union([z.string().max(80), z.number()])), metadata: z.object({}).strict() }).strict(), expected: z.object({ fields: z.record(z.string(), z.union([z.string().max(80), z.number()])) }).strict() }).strict();
const AiAsset = z.object({ events: z.object({
  'order-total': z.object({ suggestion: z.object({ sourceField: Key, targetField: z.string().regex(/^[a-zA-Z]{1,40}$/), confidence: z.number().min(0).max(1) }).strict(), goldenCases: z.array(Golden).min(1).max(4) }).strict(),
  'customer-email': z.object({ suggestion: z.object({ sourceField: Key, targetField: z.string().regex(/^[a-zA-Z]{1,40}$/), confidence: z.number().min(0).max(1) }).strict(), goldenCases: z.array(Golden).min(1).max(4) }).strict(),
}).strict() }).strict();
const ConnectorAsset = z.object({ card: z.object({ connector: z.string().max(80), status: z.literal('existing independent suite feature / reference only'), stages: z.array(z.object({ stage: z.enum(['prepare', 'bind', 'review', 'stage', 'activate']), boundary: z.enum(['proposal_only', 'separate_authorization']) }).strict()).max(5), capabilities: z.array(Key).max(16) }).strict(),
  events: z.record(Key, z.object({ stage: z.enum(['prepare', 'bind', 'review', 'stage', 'activate']), capability: Key }).strict()) }).strict();
const Amount = z.object({ id: z.string().max(40), amountMinor: z.number().int() }).strict();
const ReconciliationAsset = z.object({ events: z.record(Key, z.object({ source: Amount, target: Amount.nullable(), toleranceMinor: z.number().int().min(0).nullable(), lineage: z.array(z.string().max(60)).max(6) }).strict()) }).strict();
const WORKFLOW_STEPS = ['mismatch_detected', 'correction_proposed', 'awaiting_approval', 'approved_by_reviewer', 'status_refreshed'] as const;
const WorkflowAsset = z.object({ events: z.record(Key, z.object({ sequence: z.array(z.enum(WORKFLOW_STEPS)).min(1).max(6) }).strict()) }).strict();

async function aiSuggestion(eventId: 'order-total' | 'customer-email', dir: string): Promise<SimulationResult> {
  const event = AiAsset.parse(readJson(dir, 'simulations', 'ai-suggestion.json')).events[eventId];
  const { sourceField, targetField } = event.suggestion;
  const checks = await testMappings({ mappings: [{ id: 'suggestion', fieldMappings: [{ sourceField, targetField, transformationType: 'direct', isRequired: true }], goldenCases: event.goldenCases }] }) as Record<string, { ok: boolean }>;
  return checks.suggestion.ok ? result('ai-suggestion', eventId, 'golden_match') : result('ai-suggestion', eventId, 'golden_mismatch', [targetField]);
}
function connectorBoundary(eventId: string, dir: string): SimulationResult {
  const asset = ConnectorAsset.parse(readJson(dir, 'simulations', 'connector-boundary.json')); const event = asset.events[eventId];
  if (!event) throw new Error('bundled connector event missing');
  const stage = asset.card.stages.find(s => s.stage === event.stage);
  return result('connector-boundary', eventId, stage && asset.card.capabilities.includes(event.capability) ? stage.boundary : 'not_in_card');
}
function reconciliation(eventId: string, dir: string): SimulationResult {
  const event = ReconciliationAsset.parse(readJson(dir, 'simulations', 'reconciliation-classify.json')).events[eventId];
  if (!event) throw new Error('bundled reconciliation event missing');
  if (event.target === null) return result('reconciliation-classify', eventId, 'missing_target');
  const difference = Math.abs(event.source.amountMinor - event.target.amountMinor); const differences = difference ? ['amountMinor'] : [];
  if (event.toleranceMinor === null) return result('reconciliation-classify', eventId, difference ? 'tolerance_unknown' : 'within_tolerance', differences);
  return result('reconciliation-classify', eventId, difference <= event.toleranceMinor ? 'within_tolerance' : 'outside_tolerance', differences);
}
function workflow(eventId: string, dir: string): SimulationResult {
  const event = WorkflowAsset.parse(readJson(dir, 'simulations', 'workflow-sequence.json')).events[eventId];
  if (!event) throw new Error('bundled workflow event missing');
  const steps = new Set(event.sequence);
  return result('workflow-sequence', eventId, !steps.has('correction_proposed') ? 'no_correction' : steps.has('approved_by_reviewer') ? 'approved' : 'approval_pending');
}

/** Runs one allowlisted event over bundled synthetic assets with real library functions where one exists. */
export async function runSimulation(input: SimulationRequest): Promise<SimulationResult> {
  if (arguments.length !== 1) throw new Error('simulation accepts IDs only');
  const request = SimulationRequestSchema.parse(input);
  const assetDir = DEFAULT_ASSET_DIR;
  if (!isKnownEvent(request.activityId, request.eventId)) throw new Error('unknown simulation event');
  const { activityId, eventId } = request;
  switch (activityId) {
    case 'custody-comparison': {
      const current = readCustody(assetDir, 'current'); const incoming = readCustody(assetDir, eventId);
      const comparison = compareEngagements(current, incoming, digestCanonical(current), digestCanonical(incoming));
      return result(activityId, eventId, comparison.verdict, comparison.differences.filter(d => SECTION_NAMES.has(d)).sort());
    }
    case 'ai-suggestion': return aiSuggestion(eventId as 'order-total' | 'customer-email', assetDir);
    case 'connector-boundary': return connectorBoundary(eventId, assetDir);
    case 'reconciliation-classify': return reconciliation(eventId, assetDir);
    case 'workflow-sequence': return workflow(eventId, assetDir);
    case 'legacy-verification': { const event = eventId as typeof LEGACY_EVENTS[number]; const outcome = await runLegacyEventOutcome(event); return { ...result(activityId, eventId, outcome.freshness, [], LEGACY_EXPLANATIONS[event].explanation), executable: outcome.executable, initialEligibility: outcome.initialEligibility, reasons: outcome.reasons, status: runLegacyStatus(event) }; }
  }
}
