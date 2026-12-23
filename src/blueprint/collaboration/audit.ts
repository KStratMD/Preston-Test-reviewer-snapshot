import { z } from 'zod';
import { digestCanonical } from '../engagement/canonical';
import { ACTIONS, REFUSALS, ROLES, collaborationIds, EngagementRefSchema, snapshotOwnData, type Result } from './contracts';
import type { CollaborationPolicy } from './policy';
import type { RandomSource } from './ports';
import type { StoreDelta } from './store';

const genesis = '0'.repeat(64);
const actorAlias = /^(?:act|dpa)_[a-f0-9]{16}$/;
const noGlobalPrincipal = (value: string): boolean => !value.startsWith('prn_');
const reference = z.string().regex(/^(?:[a-z]+_[a-f0-9]{8,32}|x-[a-f0-9]{12})$/).refine(noGlobalPrincipal);
const deploymentRef = /^dep_[a-f0-9]{8,32}$/;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const action = z.enum([
  ...ACTIONS, 'grant_created', 'invitation_redeemed', 'acceptance_superseded', 'prepare_contribution_promotion',
  'retention_checkpoint', 'engagement_retired', 'deployment_segment_retired',
]);
const target = z.enum([
  'registration', 'engagement', 'deployment_segment', 'publication',
  'grant', 'invitation', 'request', 'contribution', 'acceptance', 'condition', 'participant',
]);
const reason = z.enum([
  'unknown', 'expired', 'revoked', 'identity_mismatch', 'role_kind_mismatch', 'engagement_closed', 'residency_refused',
]);

const AuditInputSchema = z.strictObject({
  actorRef: z.union([z.string().regex(actorAlias), z.enum(['anonymous_unverified', 'anonymous_retired'])]),
  role: z.enum(ROLES).optional(),
  action,
  outcome: z.enum(['allowed', 'refused']),
  refusalCode: z.enum(REFUSALS).optional(),
  engagementRef: EngagementRefSchema.refine(noGlobalPrincipal).optional(),
  targetType: target,
  targetRef: reference,
  correlationRef: reference.optional(),
  reason: reason.optional(),
  count: z.int().nonnegative().optional(),
  sourceHeadDigest: digest.optional(),
});
const AuditEventSchema = AuditInputSchema.extend({
  seq: z.int().positive(),
  prevDigest: digest,
  at: z.iso.datetime({ precision: 3 }),
  digest,
});
export type AuditAction = z.infer<typeof action>;
export type AuditTarget = z.infer<typeof target>;
export type AuditInvitationReason = z.infer<typeof reason>;
export type AuditEventInput = z.infer<typeof AuditInputSchema>;
export type AuditEvent = Readonly<z.infer<typeof AuditEventSchema>>;
export type AuditView = readonly { action: AuditAction; outcome: AuditEventInput['outcome']; targetAlias: string; at: string }[];

export interface ChainVerification {
  consistent: boolean;
  firstBadSeq: number | null;
  headDigest: string;
  matchesExpectedHead: boolean | null;
}

export interface DeploymentSegment {
  id: string;
  openedAt: number | null;
  closedAt: number | null;
}

export interface AuditLog {
  readonly maxEvents: number;
  readonly openDeployment: string;
  append(segment: string, event: AuditEventInput, at: number): Result<AuditEvent>;
  appendReserved(segment: string, event: AuditEventInput, at: number): Result<AuditEvent>;
  deploymentSegments(): readonly DeploymentSegment[];
  reserveUse(segment: string): { global: number; destination: number };
  rollDeployment(now: number, ordinary: boolean): string;
  readSegment(id: string): readonly AuditEvent[];
  assignAlias(segment: string, principalId: string): string;
  lookupAlias(segment: string, principalId: string): string | undefined;
  removeActorAliases(principalId: string): { engagementAliases: number; deploymentAliases: number };
  expireSegment(segment: string): void;
  checkpoint(segment: string): { count: number; headDigest: string };
  isPreservedIn(next: AuditLog): boolean;
  clone(): AuditLog;
}

const unavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const firstDeployment = 'dep_0000000000000001';
const dayMs = 86_400_000;

function validActorScope(segment: string, ref: string): boolean {
  if (ref === 'anonymous_unverified' || ref === 'anonymous_retired') return true;
  return deploymentRef.test(segment) ? ref.startsWith('dpa_') : ref.startsWith('act_');
}

function validCheckpointFields(event: AuditEventInput): boolean {
  return event.action === 'retention_checkpoint'
    ? event.count !== undefined && event.sourceHeadDigest !== undefined
    : event.sourceHeadDigest === undefined;
}

class MemoryAuditLog implements AuditLog {
  #segments = new Map<string, AuditEvent[]>();
  #aliases = new Map<string, Map<string, string>>();
  #issuedAliases = new Map<string, Set<string>>();
  #eventCount = 0;
  #globalUsed = 0;
  #activeReserved = 0;
  #reservedBySegment = new Map<string, number>();
  #deploymentGeneration = 1;
  #openDeployment = firstDeployment;
  #deployment = new Map<string, DeploymentSegment>([[firstDeployment, Object.freeze({ id: firstDeployment, openedAt: null, closedAt: null })]]);

  constructor(private readonly limits: Readonly<{ maxEvents: number; eventsPerSegment: number; segmentDays: number;
    global: number; destination: number }>, private readonly random: RandomSource) {}

  get maxEvents(): number { return this.limits.maxEvents; }
  get openDeployment(): string { return this.#openDeployment; }

  deploymentSegments(): readonly DeploymentSegment[] { return Array.from(this.#deployment.values()); }

  reserveUse(segment: string): { global: number; destination: number } {
    return { global: this.#globalUsed, destination: deploymentRef.test(segment) ? this.#reservedBySegment.get(segment) ?? 0 : 0 };
  }

  rollDeployment(now: number, ordinary: boolean): string {
    const current = this.#deployment.get(this.#openDeployment);
    if (!current || current.closedAt !== null || !Number.isSafeInteger(now) || now < 0) throw new Error('invalid deployment rollover');
    if (current.openedAt === null) {
      this.#deployment.set(current.id, Object.freeze({ ...current, openedAt: now }));
      return current.id;
    }
    const ageLimit = current.openedAt + this.limits.segmentDays * dayMs;
    const events = this.#segments.get(current.id) ?? [];
    const ordinaryCount = events.length - (this.#reservedBySegment.get(current.id) ?? 0);
    const sizeDue = events.length >= this.limits.eventsPerSegment ||
      (ordinary && ordinaryCount >= this.limits.eventsPerSegment - this.limits.destination);
    if (!sizeDue && now < ageLimit) return current.id;
    const latestEventAt = events.reduce((latest, event) => Math.max(latest, Date.parse(event.at)), current.openedAt);
    const closeAt = sizeDue ? latestEventAt : Math.max(ageLimit, latestEventAt);
    if (now < closeAt) return current.id;
    const next = this.#deploymentGeneration + 1;
    if (!Number.isSafeInteger(next)) throw new Error('deployment generation exhausted');
    this.#deployment.set(current.id, Object.freeze({ ...current, closedAt: closeAt }));
    this.#deploymentGeneration = next;
    this.#openDeployment = `dep_${next.toString(16).padStart(16, '0')}`;
    this.#deployment.set(this.#openDeployment, Object.freeze({ id: this.#openDeployment, openedAt: now, closedAt: null }));
    return this.#openDeployment;
  }

  append(segment: string, input: AuditEventInput, at: number): Result<AuditEvent> {
    return this.#append(segment, input, at, false);
  }

  appendReserved(segment: string, input: AuditEventInput, at: number): Result<AuditEvent> {
    return this.#append(segment, input, at, true);
  }

  #append(segment: string, input: AuditEventInput, at: number, reserved: boolean): Result<AuditEvent> {
    if (!Number.isSafeInteger(at) || at < 0 ||
      !EngagementRefSchema.safeParse(segment).success) return unavailable;
    try {
      const parsed = AuditInputSchema.safeParse(snapshotOwnData(input));
      if (!parsed.success || !validActorScope(segment, parsed.data.actorRef) || !validCheckpointFields(parsed.data)) return unavailable;
      const deployment = deploymentRef.test(segment);
      const metadata = this.#deployment.get(segment);
      const { global, destination } = this.reserveUse(segment);
      const chain = this.#segments.get(segment) ?? [];
      if (metadata && metadata.closedAt !== null) return unavailable;
      if (reserved) {
        const action = parsed.data.action;
        const eligible = deployment
          ? segment === this.#openDeployment && (action === 'retention_checkpoint' || action === 'engagement_retired' || action === 'deployment_segment_retired')
          : action === 'set_legal_hold' && parsed.data.count === 0 && !this.#reservedBySegment.has(segment);
        if (!eligible || global >= this.limits.global || this.#eventCount >= this.maxEvents ||
          (deployment && (destination >= this.limits.destination || chain.length >= this.limits.eventsPerSegment))) return unavailable;
      } else if (this.#eventCount - this.#activeReserved >= this.maxEvents - this.limits.global ||
        (deployment && chain.length >= this.limits.eventsPerSegment - (this.limits.destination - destination))) return unavailable;
      const event = {
        ...parsed.data,
        seq: chain.length + 1,
        prevDigest: chain.at(-1)?.digest ?? genesis,
        at: new Date(at).toISOString(),
      };
      const complete = Object.freeze({ ...event, digest: digestCanonical(event) });
      chain.push(complete);
      this.#segments.set(segment, chain);
      this.#eventCount++;
      if (metadata && metadata.openedAt === null) this.#deployment.set(segment, Object.freeze({ ...metadata, openedAt: at }));
      if (reserved) {
        this.#globalUsed++;
        this.#activeReserved++;
        this.#reservedBySegment.set(segment, (this.#reservedBySegment.get(segment) ?? 0) + 1);
      }
      return { ok: true, value: complete };
    } catch {
      return unavailable;
    }
  }

  readSegment(id: string): readonly AuditEvent[] {
    return Object.freeze([...(this.#segments.get(id) ?? [])]);
  }

  assignAlias(segment: string, principalId: string): string {
    if (!EngagementRefSchema.safeParse(segment).success || !collaborationIds.principal.safeParse(principalId).success) {
      throw new Error('invalid_audit_alias');
    }
    const current = this.#aliases.get(segment) ?? new Map<string, string>();
    const previous = current.get(principalId);
    if (previous) return previous;
    const prefix = deploymentRef.test(segment) ? 'dpa_' : 'act_';
    const value = prefix + this.random.bytes(8).toString('hex');
    const issued = this.#issuedAliases.get(segment) ?? new Set<string>();
    if (!actorAlias.test(value) || issued.has(value)) throw new Error('invalid_audit_alias');
    current.set(principalId, value);
    issued.add(value);
    this.#aliases.set(segment, current);
    this.#issuedAliases.set(segment, issued);
    return value;
  }

  lookupAlias(segment: string, principalId: string): string | undefined {
    return this.#aliases.get(segment)?.get(principalId);
  }

  removeActorAliases(principalId: string): { engagementAliases: number; deploymentAliases: number } {
    let engagementAliases = 0;
    let deploymentAliases = 0;
    for (const [segment, aliases] of this.#aliases) {
      if (!aliases.delete(principalId)) continue;
      if (deploymentRef.test(segment)) deploymentAliases++;
      else engagementAliases++;
      if (aliases.size === 0) this.#aliases.delete(segment);
    }
    return { engagementAliases, deploymentAliases };
  }

  expireSegment(segment: string): void {
    this.#eventCount -= this.#segments.get(segment)?.length ?? 0;
    this.#segments.delete(segment);
    this.#aliases.delete(segment);
    this.#issuedAliases.delete(segment);
    if (segment !== this.#openDeployment) this.#deployment.delete(segment);
    this.#activeReserved -= this.#reservedBySegment.get(segment) ?? 0;
    this.#reservedBySegment.delete(segment);
  }

  checkpoint(segment: string): { count: number; headDigest: string } {
    const chain = this.#segments.get(segment);
    return { count: chain?.length ?? 0, headDigest: chain?.at(-1)?.digest ?? genesis };
  }

  isPreservedIn(next: AuditLog): boolean {
    if (!(next instanceof MemoryAuditLog) || next.#deploymentGeneration < this.#deploymentGeneration || next.#globalUsed < this.#globalUsed) return false;
    for (const [id, segment] of this.#deployment) {
      const after = next.#deployment.get(id);
      if (!after || (segment.closedAt !== null && after !== segment) ||
        (segment.openedAt !== null && segment.openedAt !== after.openedAt)) return false;
    }
    for (const [id, used] of this.#reservedBySegment) {
      if ((next.#reservedBySegment.get(id) ?? 0) < used) return false;
    }
    for (const [segment, events] of this.#segments) {
      // Clones share frozen events. A matching prior head proves the prefix survived.
      if (next.#segments.get(segment)?.[events.length - 1] !== events.at(-1)) return false;
    }
    for (const [segment, aliases] of this.#aliases) {
      const nextAliases = next.#aliases.get(segment);
      for (const [principalId, alias] of aliases) {
        if (nextAliases?.get(principalId) !== alias) return false;
      }
    }
    for (const [segment, issued] of this.#issuedAliases) {
      const nextIssued = next.#issuedAliases.get(segment);
      if (!nextIssued || Array.from(issued).some(alias => !nextIssued.has(alias))) return false;
    }
    return true;
  }

  clone(): AuditLog {
    const clone = new MemoryAuditLog(this.limits, this.random);
    for (const [segment, events] of this.#segments) clone.#segments.set(segment, [...events]);
    for (const [segment, aliases] of this.#aliases) clone.#aliases.set(segment, new Map(aliases));
    for (const [segment, issued] of this.#issuedAliases) clone.#issuedAliases.set(segment, new Set(issued));
    clone.#eventCount = this.#eventCount;
    clone.#globalUsed = this.#globalUsed;
    clone.#activeReserved = this.#activeReserved;
    clone.#reservedBySegment = new Map(this.#reservedBySegment);
    clone.#deployment = new Map(this.#deployment);
    clone.#deploymentGeneration = this.#deploymentGeneration;
    clone.#openDeployment = this.#openDeployment;
    return clone;
  }
}

export function createAuditLog(policy: Readonly<CollaborationPolicy>, random: RandomSource): AuditLog {
  const maxEvents = policy.audit.maxEvents;
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) throw new Error('invalid_policy');
  return new MemoryAuditLog(Object.freeze({ maxEvents, eventsPerSegment: policy.audit.segmentMaxEvents,
    segmentDays: policy.audit.segmentMaxDays, global: policy.reserves.global, destination: policy.reserves.destination }), random);
}

export function rollDeploymentIfDue(draft: StoreDelta, now: number, policy: CollaborationPolicy, ordinary = false): void {
  if (draft.audit.maxEvents !== policy.audit.maxEvents) throw new Error('audit policy mismatch');
  draft.deploymentSegment = draft.audit.rollDeployment(now, ordinary);
}

function verifiedLinkDigest(event: unknown, seq: number, previous: string): string | undefined {
  try {
    const parsed = AuditEventSchema.safeParse(snapshotOwnData(event));
    if (!parsed.success || parsed.data.seq !== seq || parsed.data.prevDigest !== previous || !validCheckpointFields(parsed.data)) return undefined;
    const { digest: claimed, ...body } = parsed.data;
    return claimed === digestCanonical(body) ? claimed : undefined;
  } catch {
    return undefined;
  }
}

export function verifyAuditChain(events: readonly AuditEvent[], expectedHead?: string): ChainVerification {
  let headDigest = genesis;
  for (let index = 0; index < events.length; index++) {
    const next = verifiedLinkDigest(events[index], index + 1, headDigest);
    if (next === undefined) {
      return { consistent: false, firstBadSeq: index + 1, headDigest, matchesExpectedHead: expectedHead === undefined ? null : false };
    }
    headDigest = next;
  }
  return {
    consistent: true, firstBadSeq: null, headDigest,
    matchesExpectedHead: expectedHead === undefined ? null : headDigest === expectedHead,
  };
}

const ownActions = new Set<AuditAction>([
  'view_publication', 'submit_contribution', 'withdraw_contribution', 'view_contributions',
  'record_acceptance', 'withdraw_acceptance',
]);

export function projectActor(events: readonly AuditEvent[], alias: string): AuditView {
  if (!actorAlias.test(alias)) return [];
  return events.filter(event => event.actorRef === alias && event.outcome === 'allowed' && ownActions.has(event.action))
    .map(event => ({ action: event.action, outcome: event.outcome, targetAlias: event.targetRef, at: event.at }));
}
