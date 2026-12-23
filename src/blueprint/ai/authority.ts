import { randomUUID } from 'node:crypto';
import { canonicalDestination, type RoleBinding } from './destination';

export type SessionBinding = Readonly<
  | { app: 'workbench'; sessionId: string; engagementId: string; epoch: number; replacementGeneration: number; revision: number }
  | { app: 'practice'; sessionId: string; epoch: number; taskId: string; evidenceGeneration: number; inputDigest: string }
>;
export type WorkbenchBinding = Extract<SessionBinding, { app: 'workbench' }>;
type PracticeBinding = Extract<SessionBinding, { app: 'practice' }>;
type Role = RoleBinding['role'];

export type WorkbenchFeature = 'mapping' | 'discovery' | 'verification' | 'qa' | 'link_ranking' | 'contradiction_screening'
  | 'external_sensitivity_triage';
export type PracticeFeature = 'coach' | 'practice_mistake_classifier';
export type ConsentClass = 'D1' | 'D2' | 'D3';
export type ConsentOptIn = 'mappingEnums' | 'fieldDescriptions' | 'commercialFields' | 'acceptedQuotes' | 'sourcePassages';
export type TransferDetermination = 'no restriction' | 'restricted' | 'not yet determined';
export type FeatureConsent = Readonly<{
  feature: WorkbenchFeature;
  roles: readonly Role[];
  dataClasses: readonly ConsentClass[];
  optIns: readonly ConsentOptIn[];
}>;
export type RecipientConsent = Readonly<{
  binding: Readonly<RoleBinding>;
  restrictions: Readonly<{ processing: TransferDetermination; provider: TransferDetermination; onwardTransfer: TransferDetermination }>;
  terms?: Readonly<{ operator: string; retention: string; training: string }>;
  nonForwardingConfirmed?: boolean;
}>;
export type ConsentInput = Readonly<{
  authorizer: string;
  basis: string;
  features: readonly FeatureConsent[];
  recipients: readonly RecipientConsent[];
}>;
export type ConsentRecord = ConsentInput & Readonly<{ id: string; time: string; scope: WorkbenchBinding }>;
export type Acknowledgement = Readonly<{
  id: string;
  sessionId: string;
  role: Readonly<RoleBinding>;
  feature?: PracticeFeature;
}>;

export interface AuthorityStore {
  authorize(input: ConsentInput, state: WorkbenchBinding): ConsentRecord;
  requireConsent(id: string, role: RoleBinding, state: WorkbenchBinding): ConsentRecord;
  revokeConsent(state: SessionBinding): void;
  subscribe(listener: (scope: SessionBinding) => void): () => void;
  invalidateRole(old: RoleBinding): void;
  invalidateDiscovery(): void;
  acknowledge(session: PracticeBinding, role: RoleBinding, feature?: PracticeFeature): Acknowledgement;
  currentAck(sessionId: string, role: RoleBinding, feature?: PracticeFeature): Acknowledgement | null;
}

const featurePolicy: Readonly<Record<WorkbenchFeature, {
  dataClasses: readonly ConsentClass[];
  optIns: readonly ConsentOptIn[];
}>> = {
  mapping: { dataClasses: ['D1', 'D2'], optIns: ['mappingEnums', 'fieldDescriptions'] },
  discovery: { dataClasses: ['D2', 'D3'], optIns: [] },
  verification: { dataClasses: ['D1', 'D2', 'D3'], optIns: ['commercialFields', 'acceptedQuotes'] },
  qa: { dataClasses: ['D2', 'D3'], optIns: ['commercialFields', 'acceptedQuotes', 'sourcePassages'] },
  link_ranking: { dataClasses: ['D2'], optIns: [] },
  contradiction_screening: { dataClasses: ['D2', 'D3'], optIns: [] },
  external_sensitivity_triage: { dataClasses: ['D2', 'D3'], optIns: [] },
};

function unavailable(): never {
  throw new Error('consent_unavailable');
}

function requiredText(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return unavailable();
  return value.trim();
}

function generation(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function snapshotPracticeBinding(scope: PracticeBinding): PracticeBinding {
  if (scope?.app !== 'practice') return unavailable();
  const { app, sessionId, epoch, taskId, evidenceGeneration, inputDigest } = scope;
  requiredText(sessionId);
  requiredText(taskId);
  if (!generation(epoch) || !generation(evidenceGeneration)
    || typeof inputDigest !== 'string' || !/^[a-f0-9]{64}$/.test(inputDigest)) return unavailable();
  return Object.freeze({ app, sessionId, epoch, taskId, evidenceGeneration, inputDigest });
}

export function sameRoleBinding(a: Readonly<RoleBinding>, b: Readonly<RoleBinding>): boolean {
  if (!a?.destination || !b?.destination) return false;
  const left = a.destination;
  const right = b.destination;
  return a.role === b.role && a.generation === b.generation
    && left.kind === right.kind && left.role === right.role
    && left.canonicalBaseUrl === right.canonicalBaseUrl && left.requestedModel === right.requestedModel
    && left.versionLabel === right.versionLabel && left.destinationClass === right.destinationClass;
}

export function snapshotRoleBinding(binding: Readonly<RoleBinding>): Readonly<RoleBinding> {
  if (!binding?.destination || !generation(binding.generation)) return unavailable();
  let destination: RoleBinding['destination'];
  try {
    destination = canonicalDestination(binding.destination);
  } catch {
    return unavailable();
  }
  const snapshot = { role: destination.role, generation: binding.generation, destination };
  if (!sameRoleBinding(binding, snapshot)) return unavailable();
  return Object.freeze(snapshot);
}

function sameWorkbenchScope(a: WorkbenchBinding, b: WorkbenchBinding): boolean {
  return a.sessionId === b.sessionId && a.engagementId === b.engagementId
    && a.epoch === b.epoch && a.replacementGeneration === b.replacementGeneration;
}

function isSubset<T>(items: readonly T[], allowed: readonly T[]): boolean {
  return Array.isArray(items) && new Set(items).size === items.length && items.every(item => allowed.includes(item));
}

function captureFeature(input: FeatureConsent): FeatureConsent {
  if (!input || !Object.hasOwn(featurePolicy, input.feature)) return unavailable();
  const policy = featurePolicy[input.feature];
  const roles: readonly Role[] = (input.feature === 'discovery' || input.feature === 'contradiction_screening'
    || input.feature === 'link_ranking') ? ['generator', 'screener'] : ['generator'];
  const roleOk = input.feature === 'link_ranking'
    ? input.roles.length > 0
    : input.roles.includes('generator');
  if (!isSubset(input.roles, roles) || !roleOk
    || !isSubset(input.dataClasses, policy.dataClasses) || input.dataClasses.length === 0
    || !isSubset(input.optIns, policy.optIns)) return unavailable();
  return Object.freeze({
    feature: input.feature,
    roles: Object.freeze([...input.roles]),
    dataClasses: Object.freeze([...input.dataClasses]),
    optIns: Object.freeze([...input.optIns]),
  });
}

function captureRecipient(input: RecipientConsent): RecipientConsent {
  const binding = snapshotRoleBinding(input.binding);
  const restrictions = input.restrictions;
  const determinations = [restrictions?.processing, restrictions?.provider, restrictions?.onwardTransfer];
  if (determinations.some(value => value !== 'no restriction' && value !== 'restricted' && value !== 'not yet determined')) {
    return unavailable();
  }
  if (determinations.some(value => value !== 'no restriction')) throw new Error('consent_restricted');
  const metadata = {
    binding,
    restrictions: Object.freeze({
      processing: restrictions.processing, provider: restrictions.provider, onwardTransfer: restrictions.onwardTransfer,
    }),
  };
  switch (binding.destination.destinationClass) {
    case 'custom_remote':
      return Object.freeze({ ...metadata, terms: Object.freeze({
        operator: requiredText(input.terms?.operator), retention: requiredText(input.terms?.retention),
        training: requiredText(input.terms?.training),
      }) });
    case 'local':
      if (input.nonForwardingConfirmed !== true) return unavailable();
      return Object.freeze({ ...metadata, nonForwardingConfirmed: true });
    case 'hosted':
      return Object.freeze(metadata);
  }
}

type LearnerAuthority = { scope: PracticeBinding; roles: Map<string, Acknowledgement> };

function practiceAckKey(role: Role, feature: PracticeFeature = 'coach'): string {
  if (feature !== 'coach' && feature !== 'practice_mistake_classifier') return unavailable();
  return `${role}:${feature}`;
}

const liveGrants = new WeakSet<ConsentRecord>();

export function isLiveConsent(record: ConsentRecord): boolean {
  return liveGrants.has(record);
}

export function createAuthorityStore(): AuthorityStore {
  const grants = new Map<string, ConsentRecord>();
  const learners = new Map<string, LearnerAuthority>();
  const listeners = new Set<(scope: SessionBinding) => void>();

  function notify(scope: SessionBinding): void {
    for (const listener of [...listeners]) listener(scope);
  }

  return Object.freeze<AuthorityStore>({
    authorize(input, state) {
      if (state?.app !== 'workbench' || !generation(state.epoch) || !generation(state.replacementGeneration)
        || !generation(state.revision) || !Array.isArray(input?.features) || !Array.isArray(input?.recipients)) return unavailable();
      requiredText(state.sessionId);
      requiredText(state.engagementId);
      const authorizer = requiredText(input.authorizer);
      const basis = requiredText(input.basis);
      const features = input.features.map(captureFeature);
      if (features.length === 0 || new Set(features.map(feature => feature.feature)).size !== features.length) return unavailable();
      const usedRoles = new Set(features.flatMap(feature => feature.roles));
      const recipients = [...usedRoles].map(role => {
        const matches = input.recipients.filter(recipient => recipient?.binding?.role === role);
        if (matches.length !== 1) return unavailable();
        return captureRecipient(matches[0]);
      });
      if (features.some(feature => feature.feature === 'external_sensitivity_triage')) {
        // Local-only enforcement: nonForwardingConfirmed is an operator attestation, not proof of zero forwarding.
        const generator = recipients.find(recipient => recipient.binding.role === 'generator');
        if (!generator || generator.binding.destination.destinationClass !== 'local' || generator.nonForwardingConfirmed !== true) {
          return unavailable();
        }
      }
      const scope = Object.freeze({ ...state });
      const record = Object.freeze({
        id: randomUUID(), time: new Date().toISOString(), scope, authorizer, basis,
        features: Object.freeze(features), recipients: Object.freeze(recipients),
      });
      const previous = grants.get(scope.sessionId);
      grants.set(scope.sessionId, record);
      liveGrants.add(record);
      if (previous) {
        liveGrants.delete(previous);
        notify(previous.scope);
      }
      return record;
    },
    requireConsent(id, role, state) {
      const record = state?.app === 'workbench' && grants.get(state.sessionId);
      if (!record || record.id !== id || !sameWorkbenchScope(record.scope, state)
        || !record.recipients.some(recipient => sameRoleBinding(recipient.binding, role))) return unavailable();
      return record;
    },
    revokeConsent(state) {
      if (state.app === 'practice') {
        if (learners.delete(state.sessionId)) notify(state);
        return;
      }
      const record = grants.get(state.sessionId);
      if (!record || !sameWorkbenchScope(record.scope, state)) return;
      grants.delete(state.sessionId);
      liveGrants.delete(record);
      notify(state);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    invalidateRole(old) {
      const affected: SessionBinding[] = [];
      for (const [sessionId, record] of grants) {
        if (!record.recipients.some(recipient => sameRoleBinding(recipient.binding, old))) continue;
        grants.delete(sessionId);
        liveGrants.delete(record);
        affected.push(record.scope);
      }
      for (const [sessionId, learner] of learners) {
        let removed = false;
        for (const [key, ack] of [...learner.roles]) {
          if (!sameRoleBinding(ack.role, old)) continue;
          learner.roles.delete(key);
          removed = true;
        }
        if (!removed) continue;
        if (!learner.roles.size) learners.delete(sessionId);
        affected.push(learner.scope);
      }
      for (const scope of affected) notify(scope);
    },
    invalidateDiscovery() {
      for (const record of [...grants.values()]) {
        if (record.features.some(feature => feature.feature === 'discovery')) {
          grants.delete(record.scope.sessionId);
          liveGrants.delete(record);
          notify(record.scope);
        }
      }
    },
    acknowledge(session, role, feature = 'coach') {
      const scope = snapshotPracticeBinding(session);
      const binding = snapshotRoleBinding(role);
      const key = practiceAckKey(binding.role, feature);
      const learner = learners.get(scope.sessionId) ?? { scope, roles: new Map<string, Acknowledgement>() };
      const previous = learner.roles.get(key);
      learner.scope = scope;
      if (previous && sameRoleBinding(previous.role, binding)) return previous;
      const ack: Acknowledgement = Object.freeze(feature === 'coach'
        ? { id: randomUUID(), sessionId: scope.sessionId, role: binding }
        : { id: randomUUID(), sessionId: scope.sessionId, role: binding, feature });
      learner.roles.set(key, ack);
      learners.set(scope.sessionId, learner);
      if (previous) notify(scope);
      return ack;
    },
    currentAck(sessionId, role, feature = 'coach') {
      if (!role?.role || (feature !== 'coach' && feature !== 'practice_mistake_classifier')) return null;
      const ack = learners.get(sessionId)?.roles.get(`${role.role}:${feature}`);
      return ack && sameRoleBinding(ack.role, role) ? ack : null;
    },
  });
}
