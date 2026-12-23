import { z } from 'zod';
import { applyEdit, type AuthoringDeps, type EditResult } from '../engagement/authoring';
import { ACCEPTANCE_LABEL, recordAcceptance, verifyBaseline } from '../engagement/baselines';
import { digestCanonical } from '../engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument } from '../engagement/document';
import { projectBaseline } from '../engagement/packages/projection';
import {
  AuthorizedDecisionEventSchema, collaborationIds, EngagementRefSchema, type AuthorizedDecisionEvent,
  type RehearsalEnvelope, type Result,
} from './contracts';
import { validateExternalProjection } from './validateExternalProjection';

type BridgeReceipt = {
  inputDigest: string;
  eventIds: readonly string[];
  resultingDocumentRevision: number;
  resultingMappingVersion: number;
  resultingSelectionVersion: number;
  resultingSelectionDecisionId: string | null;
  resultingStream: string | null;
};
type BoundStream = {
  publicationId: string;
  participantAlias: string;
  projectionDigest: string;
  latestDecisionId: string | null;
  decisionVersion: number;
  events: readonly { eventId: string; eventDigest: string }[];
  receipts: Record<string, BridgeReceipt>;
  tailReceipt?: string;
  rows: Record<string, { acceptanceId: string; conditionIds: Record<string, string> }>;
  unmappedDecisionIds: string[];
};
type BaselineSelection = {
  selectionVersion: number;
  selectedStream: string | null;
  selectedDecisionId: string | null;
  selectedRowId: string | null;
  selectedAt: number | null;
  streams: Record<string, BoundStream>;
};
export type BridgeMapping = {
  version: number;
  acceptanceLabel: typeof ACCEPTANCE_LABEL;
  baselines: Record<string, BaselineSelection>;
};
export type LocalPair = { document: EngagementDocument; mapping: BridgeMapping };
export type BridgeSelectionInput = {
  baselineId: string;
  participantAlias: string;
  publicationId: string;
  expectedLatestDecisionId: string | null;
  expectedDecisionVersion: number;
  expectedSelectionVersion: number;
  expectedSelectedDecisionId: string | null;
  expectedDocumentRevision: number;
  expectedMappingVersion: number;
  events: readonly AuthorizedDecisionEvent[];
  selectionAction: 'select' | 'sync';
};

const invalid = Object.freeze({ ok: false, code: 'bridge_mapping_invalid' } as const);
const alias = z.string().regex(/^par_[a-f0-9]{16}$/);
const counter = z.int().nonnegative();
const acceptanceId = collaborationIds.acceptance;
const selectionSchema = z.strictObject({
  baselineId: EngagementRefSchema, participantAlias: alias, publicationId: collaborationIds.publication,
  expectedLatestDecisionId: acceptanceId.nullable(), expectedDecisionVersion: z.int().positive(),
  expectedSelectionVersion: counter, expectedSelectedDecisionId: acceptanceId.nullable(),
  expectedDocumentRevision: counter, expectedMappingVersion: counter, events: z.array(AuthorizedDecisionEventSchema).min(1),
  selectionAction: z.enum(['select', 'sync']),
});

type SelectionView = { latest: Extract<AuthorizedDecisionEvent, { kind: 'decision' }>; withdrawn: boolean };

function verifyEvents(input: BridgeSelectionInput, projectionDigest: string): SelectionView | undefined {
  const eventIds = new Set<string>();
  const decisions = new Map<string, Extract<AuthorizedDecisionEvent, { kind: 'decision' }>>();
  const withdrawn = new Set<string>();
  const disposed = new Set<string>();
  const conditionIds = new Set<string>();
  let latest: SelectionView['latest'] | undefined;
  for (const [index, event] of input.events.entries()) {
    const { eventDigest, currentLatestDecisionId, currentDecisionVersion, ...payload } = event;
    if (eventIds.has(event.eventId) || digestCanonical(payload) !== eventDigest ||
      event.publicationId !== input.publicationId || event.participantAlias !== input.participantAlias ||
      event.projectionDigest !== projectionDigest || currentLatestDecisionId !== input.expectedLatestDecisionId ||
      currentDecisionVersion !== input.expectedDecisionVersion || event.previousDecisionId !== (latest?.decision.acceptanceId ?? null) ||
      event.previousVersion !== index || event.decisionVersion !== index + 1) return undefined;
    eventIds.add(event.eventId);
    if (event.kind === 'decision') {
      if (decisions.has(event.decision.acceptanceId) ||
        (event.decision.disposition === 'accepted_with_conditions') !== (event.decision.conditions.length > 0)) return undefined;
      for (const condition of event.decision.conditions) {
        if (conditionIds.has(condition.conditionId)) return undefined;
        conditionIds.add(condition.conditionId);
      }
      if (event.decision.disposition === 'accepted' && [...conditionIds].some(id => !disposed.has(id))) return undefined;
      decisions.set(event.decision.acceptanceId, event);
      latest = event;
    } else if (event.kind === 'withdrawal') {
      if (event.acceptanceId !== latest?.decision.acceptanceId || withdrawn.has(event.acceptanceId)) return undefined;
      withdrawn.add(event.acceptanceId);
    } else {
      const decision = decisions.get(event.acceptanceId);
      if (!decision?.decision.conditions.some(condition => condition.conditionId === event.conditionId) ||
        disposed.has(event.conditionId)) return undefined;
      disposed.add(event.conditionId);
    }
    if (event.latestDecisionId !== latest?.decision.acceptanceId) return undefined;
  }
  if (!latest || latest.decision.acceptanceId !== input.expectedLatestDecisionId ||
    input.events.length !== input.expectedDecisionVersion) return undefined;
  return { latest, withdrawn: withdrawn.has(latest.decision.acceptanceId) };
}

function matchesLocalFences(local: LocalPair, selection: BaselineSelection, input: BridgeSelectionInput): boolean {
  return local.document.revision.number === input.expectedDocumentRevision &&
    local.mapping.version === input.expectedMappingVersion &&
    selection.selectionVersion === input.expectedSelectionVersion &&
    selection.selectedDecisionId === input.expectedSelectedDecisionId;
}

function matchesReceipt(
  receipt: BridgeReceipt | undefined, local: LocalPair, selection: BaselineSelection, inputDigest: string,
): boolean {
  return receipt?.inputDigest === inputDigest &&
    receipt.resultingDocumentRevision === local.document.revision.number && receipt.resultingMappingVersion === local.mapping.version &&
    receipt.resultingSelectionVersion === selection.selectionVersion && receipt.resultingSelectionDecisionId === selection.selectedDecisionId &&
    receipt.resultingStream === selection.selectedStream;
}

function validSelection(document: EngagementDocument, selection: BaselineSelection, baselineId: string): boolean {
  const live = document.history.acceptances.filter(row => row.baselineId === baselineId && !row.revokedAt && !row.supersededById);
  if (selection.selectedRowId === null) return live.length === 0 && selection.selectedDecisionId === null;
  if (!selection.selectedStream || !selection.selectedDecisionId || live.length !== 1 || live[0].id !== selection.selectedRowId) return false;
  const retained = selection.streams[selection.selectedStream];
  const row = retained?.rows[selection.selectedDecisionId];
  return row?.acceptanceId === live[0].id && retained?.participantAlias === live[0].actorRef &&
    retained?.projectionDigest === live[0].audienceDigest && live[0].audience === 'external_review' &&
    live[0].sourceRef === 'collab:' + selection.selectedDecisionId;
}

function applyEvent(
  local: LocalPair, selection: BaselineSelection, stream: BoundStream, event: AuthorizedDecisionEvent,
  baselineId: string, deps: AuthoringDeps,
): boolean {
  if (event.kind === 'decision') {
    const decision = event.decision;
    if (stream.rows[decision.acceptanceId]) return false;
    const changed = recordAcceptance(local.document, {
      baselineId, audience: 'external_review', audienceDigest: stream.projectionDigest, actorRole: decision.role,
      actorRef: stream.participantAlias, sourceRef: 'collab:' + decision.acceptanceId,
      disposition: decision.disposition, conditions: decision.conditions.map(condition => ({ statement: condition.text })),
      ...(selection.selectedRowId === null ? {} : { supersedes: selection.selectedRowId }),
    }, deps);
    if (changed.ok === false) return false;
    const row = changed.document.history.acceptances.at(-1);
    if (!row || row.conditions.length !== decision.conditions.length) return false;
    stream.rows[decision.acceptanceId] = {
      acceptanceId: row.id,
      conditionIds: Object.fromEntries(decision.conditions.map((condition, index) => [condition.conditionId, row.conditions[index].id])),
    };
    selection.selectedDecisionId = decision.acceptanceId;
    selection.selectedRowId = row.id;
    local.document = changed.document;
    return true;
  }

  const row = stream.rows[event.acceptanceId];
  let changed: EditResult;
  if (event.kind === 'disposition') {
    // Earlier unselected decisions contributed the version prefix without a P2 row.
    if (!row) return stream.unmappedDecisionIds.includes(event.acceptanceId);
    const target = local.document.history.acceptances.find(record => record.id === row.acceptanceId);
    if (!target || target.baselineId !== baselineId || target.actorRef !== stream.participantAlias ||
      target.sourceRef !== 'collab:' + event.acceptanceId) return false;
    const conditionId = row.conditionIds[event.conditionId];
    if (!conditionId) return false;
    changed = applyEdit(local.document, local.document.revision.number, {
      op: 'disposition_condition', acceptanceId: row.acceptanceId, conditionId, statement: event.statement,
    }, deps);
  } else {
    if (!row || selection.selectedDecisionId !== event.acceptanceId || selection.selectedRowId !== row.acceptanceId) return false;
    changed = applyEdit(local.document, local.document.revision.number, {
      op: 'revoke_acceptance', acceptanceId: row.acceptanceId, reason: 'External participant withdrew the synthetic decision',
    }, deps);
    selection.selectedDecisionId = null;
    selection.selectedRowId = null;
  }
  if (changed.ok === false) return false;
  local.document = changed.document;
  return true;
}

function envelope(payload: LocalPair): Result<RehearsalEnvelope<LocalPair>> {
  return { ok: true, value: { policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true, payload } };
}

export function bridgeSelectionBatch(
  local: Readonly<LocalPair>, input: BridgeSelectionInput, deps: AuthoringDeps,
): Result<RehearsalEnvelope<LocalPair>> {
  try {
    const request = structuredClone(input);
    const candidate = structuredClone(local);
    if (!selectionSchema.safeParse(request).success || !EngagementDocumentSchema.safeParse(candidate.document).success ||
      candidate.mapping.acceptanceLabel !== ACCEPTANCE_LABEL || !counter.safeParse(candidate.mapping.version).success) return invalid;
    const baseline = candidate.document.history.baselines.find(item => item.id === request.baselineId);
    if (!baseline || !verifyBaseline(baseline).ok) return invalid;
    const projected = validateExternalProjection(projectBaseline(baseline, 'external_review'));
    if (!projected.ok) return invalid;
    const verified = verifyEvents(request, projected.digest);
    if (!verified) return invalid;
    for (const [baselineId, binding] of Object.entries(candidate.mapping.baselines)) {
      if (baselineId !== request.baselineId && Object.values(binding.streams).some(stream => stream.publicationId === request.publicationId)) return invalid;
    }

    const key = request.publicationId + ':' + request.participantAlias;
    const selection: BaselineSelection = candidate.mapping.baselines[request.baselineId] ?? {
      selectionVersion: 0, selectedStream: null, selectedDecisionId: null, selectedRowId: null, selectedAt: null, streams: {},
    };
    if (!counter.safeParse(selection.selectionVersion).success || !validSelection(candidate.document, selection, request.baselineId)) return invalid;
    const previous = selection.streams[key];
    const stream: BoundStream = previous ?? {
      publicationId: request.publicationId, participantAlias: request.participantAlias, projectionDigest: projected.digest,
      latestDecisionId: null, decisionVersion: 0, events: [], receipts: {}, rows: {}, unmappedDecisionIds: [],
    };
    const prefix = stream.events.length;
    if (stream.publicationId !== request.publicationId || stream.participantAlias !== request.participantAlias ||
      stream.projectionDigest !== projected.digest || stream.decisionVersion !== prefix || prefix > request.events.length ||
      stream.latestDecisionId !== (prefix === 0 ? null : request.events[prefix - 1].latestDecisionId) ||
      !stream.events.every((event, index) => event.eventDigest === request.events[index].eventDigest &&
        event.eventId === request.events[index].eventId)) return invalid;

    const { events, ...command } = request;
    const inputDigest = digestCanonical({ ...command, eventDigests: events.map(event => event.eventDigest) });
    const suffix = events.slice(prefix);
    if (suffix.length === 0 && matchesReceipt(
      stream.tailReceipt ? stream.receipts[stream.tailReceipt] : undefined, candidate, selection, inputDigest,
    )) return envelope(candidate);
    if (!matchesLocalFences(candidate, selection, request)) return invalid;

    const selecting = selection.selectedStream !== key;
    if (selecting && request.selectionAction === 'sync') return envelope(candidate);
    if (!suffix.length) return invalid;
    const now = deps.now();
    const selectedAt = Date.parse(now);
    if (!Number.isSafeInteger(selectedAt) || selectedAt < 0) return invalid;
    const stableDeps: AuthoringDeps = { newId: prefix => deps.newId(prefix), now: () => now };
    if (selecting) {
      if (verified.withdrawn || (previous && (selection.selectedAt === null ||
        verified.latest.decision.recordedAt <= selection.selectedAt ||
        verified.latest.decisionVersion <= prefix))) return invalid;
      const selectedDecision = verified.latest.decision.acceptanceId;
      const unmapped = new Set(stream.unmappedDecisionIds);
      for (const event of events) {
        if (event.kind === 'decision' && event.decision.acceptanceId !== selectedDecision && !stream.rows[event.decision.acceptanceId]) {
          unmapped.add(event.decision.acceptanceId);
        }
      }
      stream.unmappedDecisionIds = [...unmapped];
      const dispositionsForMappedRows = suffix.filter(event =>
        event.kind === 'disposition' && stream.rows[event.acceptanceId] !== undefined);
      const dispositionsForSelection = events.filter(event =>
        event.kind === 'disposition' && event.acceptanceId === selectedDecision && event.decisionVersion > verified.latest.decisionVersion);
      const transfer = [...dispositionsForMappedRows, verified.latest, ...dispositionsForSelection];
      for (const event of transfer) if (!applyEvent(candidate, selection, stream, event, request.baselineId, stableDeps)) return invalid;
      selection.selectedAt = selectedAt;
      selection.selectedStream = key;
    } else {
      for (const event of suffix) if (!applyEvent(candidate, selection, stream, event, request.baselineId, stableDeps)) return invalid;
    }

    selection.selectionVersion++;
    candidate.mapping.version++;
    if (!Number.isSafeInteger(selection.selectionVersion) || !Number.isSafeInteger(candidate.mapping.version)) return invalid;
    stream.latestDecisionId = request.expectedLatestDecisionId;
    stream.decisionVersion = request.expectedDecisionVersion;
    stream.events = events.map(({ eventId, eventDigest }) => ({ eventId, eventDigest }));
    const eventIds = suffix.map(event => event.eventId);
    const receiptKey = eventIds.join(':');
    stream.receipts[receiptKey] = {
      inputDigest, eventIds, resultingDocumentRevision: candidate.document.revision.number,
      resultingMappingVersion: candidate.mapping.version, resultingSelectionVersion: selection.selectionVersion,
      resultingSelectionDecisionId: selection.selectedDecisionId, resultingStream: selection.selectedStream,
    };
    stream.tailReceipt = receiptKey;
    selection.streams[key] = stream;
    candidate.mapping.baselines[request.baselineId] = selection;
    return validSelection(candidate.document, selection, request.baselineId) ? envelope(candidate) : invalid;
  } catch {
    return invalid;
  }
}
