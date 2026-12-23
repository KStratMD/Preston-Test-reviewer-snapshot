import { z } from 'zod';
import {
  collaborationIds, decodePrincipal, EngagementRefSchema, roleKind, ROLES, snapshotOwnData,
  type Action, type Grant, type Result, type Role, type VerifiedPrincipal,
} from './contracts';

type Permission = 'any' | 'own' | 'customer_roles' | 'customer_grants' | 'granted_publications';
const none = Object.freeze({});
const admin = Object.freeze({ internal_admin: 'any' } as const);
const authors = Object.freeze({ ...admin, internal_author: 'any' } as const);
const staff = Object.freeze({ ...authors, internal_reviewer: 'any' } as const);
const customers = Object.freeze({ customer_contributor: 'own', customer_reviewer: 'own' } as const);
const invitation = Object.freeze({ ...admin, internal_author: 'customer_roles' } as const);

export const PERMISSIONS: Readonly<Record<Action, Readonly<Partial<Record<Role, Permission>>>>> = Object.freeze({
  register_engagement: none,
  close_engagement: admin,
  set_retention: admin,
  set_legal_hold: admin,
  publish: authors,
  withdraw_publication: authors,
  view_publication: Object.freeze({ ...staff, customer_contributor: 'granted_publications', customer_reviewer: 'granted_publications' }),
  grant_publication: authors,
  open_request: authors,
  close_request: authors,
  submit_contribution: customers,
  withdraw_contribution: customers,
  view_contributions: Object.freeze({ ...staff, ...customers }),
  promote_contribution: authors,
  decline_contribution: authors,
  record_acceptance: Object.freeze({ customer_reviewer: 'own' }),
  withdraw_acceptance: Object.freeze({ customer_reviewer: 'own' }),
  disposition_condition: authors,
  issue_invitation: invitation,
  revoke_invitation: invitation,
  end_grant: Object.freeze({ ...admin, ...customers, internal_author: 'customer_grants' }),
  execute_retention: admin,
  erase_participant: admin,
  read_audit: Object.freeze({ ...authors, ...customers }),
  export_engagement: admin,
  export_own: customers,
  export_participant: none,
  expire_deployment_segment: none,
});

const engagement = z.strictObject({
  kind: z.literal('engagement'),
  engagementRef: EngagementRefSchema,
  registrationId: collaborationIds.registration,
  closed: z.boolean(),
  finalExpiry: z.int().nonnegative().nullable(),
  publicationId: collaborationIds.publication.optional(),
  participantId: collaborationIds.principal.optional(),
  targetGrantId: collaborationIds.grant.optional(),
  ownerPrincipalId: collaborationIds.principal.optional(),
  invitationRole: z.enum(ROLES).optional(),
});
const resourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('registration'), engagementRef: EngagementRefSchema }),
  z.strictObject({ kind: z.literal('deployment_segment'), segmentId: z.string().regex(/^dep_[a-f0-9]{8,32}$/) }),
  engagement,
]);
type EngagementResource = z.infer<typeof engagement>;
export type AuthorizationResource = z.infer<typeof resourceSchema>;
export type Authorization =
  | { kind: 'active' | 'maintenance'; grant: Grant }
  | { kind: 'deployment'; principalId: string };

type TrustedAuthority = Readonly<{ deploymentAdmins: readonly string[] }>;
const deny = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const uncovered = Object.freeze({ ok: false, code: 'grant_does_not_cover_evidence' } as const);
const closedActions = new Set<Action>([
  'set_legal_hold', 'execute_retention', 'erase_participant', 'read_audit', 'export_engagement', 'export_participant', 'end_grant',
]);
const publicationActions = new Set<Action>([
  'view_publication', 'withdraw_publication', 'grant_publication', 'record_acceptance', 'withdraw_acceptance',
]);
const participantActions = new Set<Action>(['erase_participant', 'export_participant']);
const acceptanceActions = new Set<Action>(['record_acceptance', 'withdraw_acceptance']);
const invitationActions = new Set<Action>(['issue_invitation', 'revoke_invitation']);

function decodeResource(raw: unknown): AuthorizationResource | undefined {
  const parsed = resourceSchema.safeParse(snapshotOwnData(raw));
  return parsed.success ? parsed.data : undefined;
}

function permits(
  permission: Permission | undefined, grant: Grant, action: Action,
  resource: EngagementResource, target: Grant | undefined,
): boolean {
  if (!permission) return false;
  if (action === 'grant_publication') return Boolean(target && roleKind(target.role) === 'customer');
  if (permission === 'customer_grants') return Boolean(target && roleKind(target.role) === 'customer');
  if (permission === 'granted_publications' || acceptanceActions.has(action)) {
    if (!resource.publicationId || !grant.publicationIds.includes(resource.publicationId)) return false;
  }
  if (permission !== 'own') return true;
  const owner = action === 'end_grant' ? target?.principalId : resource.ownerPrincipalId;
  return owner === grant.principalId;
}

function authorizeMaintenance(
  actor: VerifiedPrincipal, grants: Grant[], action: Action, resource: EngagementResource,
  target: Grant | undefined, now: number,
): Result<Authorization> {
  const expiry = resource.finalExpiry;
  if (actor.kind !== 'internal' || expiry === null || !closedActions.has(action)) return deny;
  const candidates = grants.filter(grant => grant.mode === 'maintenance' && grant.role === 'internal_admin');
  const acting = candidates.find(grant => grant.principalId === actor.principalId);
  if (!acting || (action === 'export_participant' && now >= expiry)) return deny;
  if (action === 'end_grant') {
    if (!target || target.principalId === actor.principalId || !candidates.includes(target)) return deny;
    if (!candidates.some(grant => grant.grantId !== target.grantId && grant.endsAt > expiry)) return uncovered;
  }
  return { ok: true, value: { kind: 'maintenance', grant: acting } };
}

export function authorize(
  principal: VerifiedPrincipal, grants: Grant[], action: Action, resource: AuthorizationResource,
  now: number, trustedAuthority: TrustedAuthority,
): Result<Authorization> {
  if (!Number.isSafeInteger(now) || now < 0 || !Object.hasOwn(PERMISSIONS, action)) return deny;
  const candidate = decodePrincipal(principal);
  const target = decodeResource(resource);
  if (!candidate || !target) return deny;

  if (target.kind !== 'engagement') {
    const expectedAction = target.kind === 'registration' ? 'register_engagement' : 'expire_deployment_segment';
    if (action !== expectedAction || candidate.kind !== 'internal' ||
      !trustedAuthority.deploymentAdmins.includes(candidate.principalId)) return deny;
    return { ok: true, value: { kind: 'deployment', principalId: candidate.principalId } };
  }
  if (action === 'register_engagement' || action === 'expire_deployment_segment' ||
    (publicationActions.has(action) && !target.publicationId) ||
    (participantActions.has(action) && !target.participantId) ||
    invitationActions.has(action) !== (target.invitationRole !== undefined)) return deny;

  const live = grants.filter(grant => grant.engagementRef === target.engagementRef &&
    grant.registrationId === target.registrationId && grant.endedAt === undefined &&
    grant.createdAt <= now && now < grant.endsAt);
  const targetGrant = live.find(grant => grant.grantId === target.targetGrantId);
  if ((action === 'end_grant' || action === 'grant_publication') && !targetGrant) return deny;
  if (target.closed) return authorizeMaintenance(candidate, live, action, target, targetGrant, now);

  let kindMismatch = false;
  let roleNotGrantable = false;
  for (const grant of live) {
    if (grant.principalId !== candidate.principalId || grant.mode !== 'active') continue;
    if (roleKind(grant.role) !== candidate.kind) {
      kindMismatch = true;
      continue;
    }
    const permission = PERMISSIONS[action][grant.role];
    if (permission === 'customer_roles' && (!target.invitationRole || roleKind(target.invitationRole) !== 'customer')) {
      roleNotGrantable = true;
      continue;
    }
    if (permits(permission, grant, action, target, targetGrant)) {
      return { ok: true, value: { kind: 'active', grant } };
    }
  }
  if (roleNotGrantable) return { ok: false, code: 'role_not_grantable' };
  return kindMismatch ? { ok: false, code: 'principal_kind_mismatch' } : deny;
}
