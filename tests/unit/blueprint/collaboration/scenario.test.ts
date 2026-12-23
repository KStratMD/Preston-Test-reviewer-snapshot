import { createHash } from 'node:crypto';
import type { AuditEvent } from '../../../../src/blueprint/collaboration/audit';
import { verifyAuditChain } from '../../../../src/blueprint/collaboration/audit';
import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import type { VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { syntheticEngagement, T0 } from '../engagement/fixtures';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';
import { hmacHasher } from '../../../../src/blueprint/collaboration/ports';
import { runRehearsal, type ScenarioEvent, type ScenarioReport } from './scenario';

const ref = 'eng_aaaaaaaaaaaa';
const registration = 'reg_0000000000000002';
const staff = 'act_0000000000000007';
const reviewer = 'act_000000000000000a';
const contributor = 'act_000000000000000f';
const phaseNames = ['registration', 'contribution', 'acceptance', 'close_and_hold', 'retention', 'retirement'];

// Derived from the scenario contract and the fixed sequence's allocations.
function event(action: ScenarioEvent['action'], actorAlias: string, targetAlias: string, count: number | null = null,
  outcome: ScenarioEvent['outcome'] = 'allowed'): ScenarioEvent {
  return { action, actorAlias, targetAlias, outcome, count };
}

const expectedEvents = [
  [event('register_engagement', 'dpa_0000000000000004', registration),
    event('issue_invitation', staff, 'inv_0000000000000006'), event('invitation_redeemed', reviewer, 'inv_0000000000000006'),
    event('grant_created', reviewer, 'grt_0000000000000009'), event('issue_invitation', staff, 'inv_000000000000000c'),
    event('invitation_redeemed', contributor, 'inv_000000000000000c'), event('grant_created', contributor, 'grt_000000000000000e')],
  [event('publish', staff, 'pub_0000000000000010'), event('grant_publication', staff, 'grt_0000000000000009'),
    event('grant_publication', staff, 'grt_000000000000000e'), event('open_request', staff, 'req_0000000000000011'),
    event('submit_contribution', contributor, 'ctb_0000000000000012'), event('prepare_contribution_promotion', staff, 'ctb_0000000000000012'),
    event('promote_contribution', staff, 'ctb_0000000000000012')],
  [event('publish', staff, 'pub_0000000000000013'), event('grant_publication', staff, 'grt_0000000000000009'),
    event('record_acceptance', reviewer, 'cac_0000000000000015'), event('view_publication', staff, 'pub_0000000000000013')],
  [event('export_engagement', staff, ref), event('close_engagement', staff, registration), event('set_legal_hold', staff, registration, 1)],
  [event('set_legal_hold', staff, registration, 0), event('execute_retention', staff, registration, 3),
    event('export_participant', staff, reviewer)],
  [event('retention_checkpoint', 'dpa_0000000000000017', registration, 23),
    event('engagement_retired', 'dpa_0000000000000017', registration), event('read_audit', 'anonymous_retired', registration, null, 'refused')],
];

const expectedKinds = ['promotion_edit', 'candidate_pair', 'engagement_export', 'participant_export'];
const expectedReportDigest = '07cbe4bd65ce6a0be911ac5ed367576ca59e35ea85622e9a8923b36a70440f99';
const expectedCheckpoint = { registrationId: registration, count: 23,
  headDigest: 'f36fcfb8c267764872fdeddae6f33f01daff11e740cbdef316ca5c880d94d182',
  retiredAt: Date.parse('2032-09-16T12:00:00.000Z'), expiresAt: Date.parse('2032-09-16T12:00:00.000Z') + 2191 * 86_400_000 };
const forbidden = /PRIVATE-MARGIN-SENTINEL|bpinv_|prn_[a-f0-9]{16}|identifierDigest|tokenDigest|@example\.(test|invalid)/;

function expectLiteralPhases(report: ScenarioReport): void {
  expect(report.phases).toEqual(phaseNames.map((phase, index) => ({ phase, count: expectedEvents[index].length, events: expectedEvents[index] })));
}

function expectNoPrivateMaterial(value: unknown): void {
  expect(JSON.stringify(value)).not.toMatch(forbidden);
}

test('repeats every literal phase and checkpoint and keeps the four complete P2 envelopes', () => {
  const first = runRehearsal();
  const second = runRehearsal();
  expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  expect(first).toMatchObject({ policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true });
  expectLiteralPhases(first.payload);
  expect(first.payload.checkpoints).toEqual([expectedCheckpoint]);
  expect(first.payload.publicationDigests).toEqual([
    'bf136c727c69f45fb002bba2e98f7c141207cb2094c55957717c412d7425f0b5',
    '53bd93a05dcd624a5e3795b9881ecc0f84b7332f3aebea9efbb266abac0e6cfb',
  ]);
  expect(first.payload.reserves).toEqual({ global: 2, destination: 2, markers: 1 });
  expect(first.payload.heads).toMatchObject([
    { segmentId: 'dep_0000000000000001', count: 1 },
    { segmentId: 'dep_0000000000000002', count: 3 },
  ]);
  expect(first.payload.p2Outputs.map(output => output.kind)).toEqual(expectedKinds);
  for (const output of first.payload.p2Outputs) {
    expect(output.envelope).toMatchObject({ policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true, payload: expect.any(Object) });
  }
  expect(first.payload.p2Outputs.map(output => output.envelope.payload)).toMatchObject([
    { op: 'add_record', type: 'response', record: { sourceRef: 'collab:ctb_0000000000000012', evidenceLabel: 'reported',
      text: 'The synthetic order key is assigned in the storefront.' } },
    { mapping: { version: 1, baselines: { bl_000002be: { selectionVersion: 1, selectedDecisionId: 'cac_0000000000000015' } } } },
    { publications: [{ publicationId: 'pub_0000000000000010' }, { publicationId: 'pub_0000000000000013' }] },
    { publications: [{ publicationId: 'pub_0000000000000013' }], decisions: [{ acceptanceId: 'cac_0000000000000015',
      baselineExternalRef: 'x-bbbbbbbbbbbb', disposition: 'accepted' }] },
  ]);
  expect(first.payload.refusals).toEqual(expect.arrayContaining([
    { action: 'retention_during_hold', code: 'legal_hold' }, { action: 'read_after_retirement', code: 'not_found_or_forbidden' },
    { action: 'real_deletion_and_key_destruction', code: 'effect_unavailable_deletion' },
    { action: 'maintenance_recovery_issuance', code: 'effect_unavailable_recovery' },
  ]));
  expectNoPrivateMaterial(first);
  expect(createHash('sha256').update(JSON.stringify(first) + '\n').digest('hex')).toBe(expectedReportDigest);
});

function rechain(events: readonly ScenarioEvent[]): AuditEvent[] {
  let prevDigest = '0'.repeat(64);
  return events.map(({ actorAlias, action, targetAlias, outcome, count }, offset) => {
    const row = { actorRef: actorAlias, action, targetType: 'registration', targetRef: targetAlias, outcome, at: T0,
      seq: offset + 1, prevDigest, ...(count === null ? {} : { count }) } as const;
    const digest = digestCanonical(row);
    prevDigest = digest;
    return { ...row, digest };
  });
}

test('literal phase verification detects an omitted event even after rebuilding a valid chain', () => {
  const { payload } = runRehearsal();
  const phase = payload.phases[1];
  const events = phase.events.filter(row => row.action !== 'prepare_contribution_promotion');
  expect(events).toHaveLength(phase.events.length - 1);
  const repaired = rechain(events);
  expect(verifyAuditChain(repaired).consistent).toBe(true);
  expect(() => expectLiteralPhases({ ...payload, phases: [payload.phases[0], { ...phase, count: events.length, events }, ...payload.phases.slice(2)] })).toThrow();
});

test('chain verification independently detects a corrupted previous link', () => {
  const events = rechain(expectedEvents[1]);
  expect(verifyAuditChain(events).consistent).toBe(true);
  const corrupted = [events[0], { ...events[1], prevDigest: 'f'.repeat(64) }, ...events.slice(2)];
  expect(verifyAuditChain(corrupted)).toMatchObject({ consistent: false, firstBadSeq: 2 });
});

test('the publication guard refuses a private model and output inspection catches a nested sentinel', () => {
  const clock = fixedClock(Date.parse(T0));
  const hasher = hmacHasher(TEST_KEY);
  const identifier = 'admin@example.test';
  const principalId = 'prn_0000000000000001';
  const core = createCollaborationCore({ clock, random: counterRandom(), hasher, deploymentAdmins: [principalId] }, copyPolicy());
  expect(core.registerEngagement({ identifier, kind: 'internal', synthetic: true }, {
    engagementRef: ref, plannedClose: '2026-09-20', retentionClass: 'ordinary', requiredResidency: 'synthetic-region',
  }).ok).toBe(true);
  const actor: VerifiedPrincipal = { principalId, kind: 'internal', assurance: 'synthetic', identifierDigest: hasher.digest(identifier) };
  expect(core.publishProjection(actor, ref, { ...syntheticEngagement(), audience: 'internal_full' })).toEqual({ ok: false, code: 'internal_audience_refused' });
  const { payload } = runRehearsal();
  expect(() => expectNoPrivateMaterial({ ...payload, p2Outputs: [{ envelope: { payload: { nested: 'PRIVATE-MARGIN-SENTINEL' } } }] })).toThrow();
});
