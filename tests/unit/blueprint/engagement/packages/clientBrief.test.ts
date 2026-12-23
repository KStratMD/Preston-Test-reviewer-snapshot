import { createHash } from 'node:crypto';
import { buildClientBrief, CLIENT_BRIEF_TEMPLATE } from '../../../../../src/blueprint/engagement/packages/clientBrief';
import { generatePackage, verifyPackage } from '../../../../../src/blueprint/engagement/packages/generate';
import { audienceProjectionDigest, projectBaseline } from '../../../../../src/blueprint/engagement/packages/projection';
import type { DeliveryAssessment } from '../../../../../src/blueprint/engagement/deliveryAssessment';
import type { EngagementDocument } from '../../../../../src/blueprint/engagement/document';
import { hex, T0 } from '../fixtures';
import { freeze } from '../freeze';
import { SENTINELS, sentinelEngagement } from './sentinels';

const PRIVATE_ROLE = 'PRIVATE-ROLE-SENTINEL';
function frozen(change: (doc: EngagementDocument) => void = () => undefined) {
  const doc = sentinelEngagement();
  doc.scope.exclusions.push({ id: 'exc_' + hex(70), status: 'active', shareable: true, externalAlias: 'x-0000000000f1', statement: 'Warehouse robotics <b>stay out</b>' });
  doc.delivery.milestones.push({ id: 'ms_' + hex(71), status: 'active', shareable: true, externalAlias: 'x-0000000000f2', title: 'First sample order posted', target: 'PRIVATE-TARGET-SENTINEL' });
  doc.delivery.deliverables[0].responsibleRole = 'engagement_lead';
  doc.delivery.deliverables[0].description = 'PRIVATE-DESCRIPTION-SENTINEL';
  doc.decisions[0].selectedValue = 'ERP wins';
  change(doc);
  const { document, baseline } = freeze(doc, { newId: p => `${p}_${hex(500)}`, now: () => T0 });
  return { doc: document, baselineId: baseline.id, baseline };
}
const issued = (baselineId: string, projectionDigest: string, over: Partial<DeliveryAssessment> = {}): DeliveryAssessment =>
  ({ state: 'zip_checked', reasons: ['response_receipt_missing'], issued: { baselineId, projectionDigest, packageId: 'pkg_0000abcd' }, ...over });

it('shows the approved scope and none of the private records', () => {
  const { doc, baselineId } = frozen();
  const { html, text } = buildClientBrief(doc, baselineId);
  for (const requirement of doc.scope.requirements.filter(r => r.shareable)) expect(html).toContain(requirement.statement);
  expect(html).toContain('Warehouse robotics &lt;b&gt;stay out&lt;/b&gt;');
  expect(html).toContain('First sample order posted');
  expect(html).toContain('ERP owns the customer record');
  expect(html).toContain('ERP wins');
  expect(html).toContain('Engagement lead');
  for (const output of [html, text]) {
    for (const marker of [...Object.values(SENTINELS), 'PRIVATE', doc.engagementId, baselineId, ...doc.decisions.map(d => d.id)]) expect(output).not.toContain(marker);
    // Record aliases are for cross-checking the package. The only reference here is the baseline's own.
    expect([...new Set(output.match(/x-[a-f0-9]{12}/g))]).toEqual([doc.history.baselines[0].externalRef]);
  }
});

it('is one printable page without scripts, links or outside files', () => {
  const { doc, baselineId } = frozen(d => { d.scope.outcomes.push({ id: 'out_' + hex(72), status: 'active', shareable: true, externalAlias: 'x-0000000000f3', statement: 'See https://internal.example/page and <script>alert(1)</script>' }); });
  const { html } = buildClientBrief(doc, baselineId);
  expect(html).not.toMatch(/<(script|a|img|link|iframe|form|object)\b/i);
  expect(html).not.toMatch(/\son[a-z]+=|url\(|@import/i);
  expect(html).toContain("default-src 'none'");
  expect(html).toContain('@media print');
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  expect(html).toContain(`sha256-${createHash('sha256').update(style, 'utf8').digest('base64')}`);
  expect(html.match(/Companion summary · review the referenced package/g)?.length).toBeGreaterThanOrEqual(1);
});

it.each([
  ['engagement_lead', 'Engagement lead'],
  ['Finance Lead', 'Finance lead'],
  [PRIVATE_ROLE, 'Role to confirm'],
  ['constructor', 'Role to confirm'],
  ['', 'Role to confirm'],
])('shows the role %j as %j', (role, label) => {
  const { doc, baselineId } = frozen(d => { d.delivery.deliverables[0].responsibleRole = role; });
  const { html } = buildClientBrief(doc, baselineId);
  expect(html.replace(/<td data-label="[^"<>]*">/g, '<td>')).toContain(`<td>${label}</td>`);
  expect(html).not.toContain(PRIVATE_ROLE);
});

it('says what is missing and never calls discovery complete', () => {
  const { doc, baselineId } = frozen(d => {
    for (const list of [d.scope.requirements, d.scope.outcomes, d.scope.inclusions, d.scope.exclusions, d.delivery.deliverables, d.delivery.milestones, d.delivery.acceptanceCriteria, d.decisions]) for (const record of list) record.shareable = false;
  });
  const { html } = buildClientBrief(doc, baselineId);
  for (const line of ['No outcome is recorded in the shared scope.', 'No included work is recorded in the shared scope.', 'No excluded work is recorded in the shared scope.', 'No decision is recorded in the shared scope.', 'No milestone is recorded in the shared scope.', 'No deliverable is recorded in the shared scope.', 'No acceptance criterion is recorded in the shared scope.']) expect(html).toContain(line);
  expect(html).toContain('It does not show that discovery is complete.');
});

it('shows a required tolerance that has no value as missing', () => {
  const { doc, baselineId } = frozen(d => { d.delivery.acceptanceCriteria[0].tolerance = { required: true }; });
  expect(buildClientBrief(doc, baselineId).html).toContain('Tolerance needed, not stated yet');
  const stated = frozen(d => { d.delivery.acceptanceCriteria[0].tolerance = { required: true, value: 'within 1 cent' }; });
  expect(buildClientBrief(stated.doc, stated.baselineId).html).toContain('within 1 cent');
});

describe('issue status', () => {
  const draft = 'Discussion draft. Not issued for a formal response.';
  it('reports an issued package only for the verified ZIP of this baseline', () => {
    const { doc, baselineId, baseline } = frozen();
    const digest = audienceProjectionDigest(projectBaseline(baseline, 'external_review'));
    const brief = buildClientBrief(doc, baselineId, issued(baselineId, digest));
    expect(brief.status).toBe('issued');
    expect(brief.projectionDigest).toBe(digest);
    expect(brief.html).toContain('pkg_0000abcd');
    expect(brief.html).not.toContain(draft);
  });
  it.each<[string, (baselineId: string, digest: string) => DeliveryAssessment | undefined]>([
    ['no evidence', () => undefined],
    ['an unverified package', () => ({ state: 'unverified', reasons: ['zip_missing'] })],
    ['a manifest without its ZIP', (b, d) => issued(b, d, { state: 'manifest_only', reasons: ['zip_missing'] })],
    ['stale evidence', (b, d) => issued(b, d, { state: 'stale', reasons: ['newer_baseline'] })],
    ['a state without its package', () => ({ state: 'current_external', reasons: [] })],
    ['another baseline', (_b, d) => issued('bl_' + hex(999), d)],
    ['another projection', b => issued(b, '0'.repeat(64))],
    ['a response that belongs elsewhere', (b, d) => issued(b, d, { reasons: ['response_mismatch'] })],
    ['a recorded response without a verified package', (b, d) => ({ ...issued(b, d, { state: 'response_recorded', reasons: ['conditions_open'] }), issued: undefined })],
    ['a rejected package', (b, d) => issued(b, d, { state: 'response_recorded', reasons: ['response_rejected'] })],
  ])('stays a discussion draft with %s', (_label, assessment) => {
    const { doc, baselineId, baseline } = frozen();
    const brief = buildClientBrief(doc, baselineId, assessment(baselineId, audienceProjectionDigest(projectBaseline(baseline, 'external_review'))));
    expect(brief.status).toBe('discussion_draft');
    expect(brief.html).toContain(draft);
  });
  it('stays a discussion draft when a rejection is recorded but its receipt was not chosen', () => {
    const { doc, baselineId, baseline } = frozen();
    const digest = audienceProjectionDigest(projectBaseline(baseline, 'external_review'));
    const checked = issued(baselineId, digest, { state: 'zip_checked', reasons: ['response_receipt_missing'] });
    const row = { id: 'acc_' + hex(90), baselineId, audience: 'external_review' as const, audienceDigest: digest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', recordedAt: baseline.createdAt, disposition: 'rejected' as const, conditions: [], imported: false };
    const briefWith = (...rows: object[]) => { const copy = structuredClone(doc); copy.history.acceptances.push(...rows as typeof copy.history.acceptances); return buildClientBrief(copy, baselineId, checked); };
    expect(briefWith()).toMatchObject({ status: 'issued' });
    expect(briefWith(row)).toMatchObject({ status: 'discussion_draft', rejected: true });
    expect(briefWith({ ...row, revokedAt: baseline.createdAt }).status).toBe('issued');
    const later = { ...row, id: 'acc_' + hex(91), disposition: 'accepted' };
    expect(briefWith({ ...row, supersededById: later.id }, later).status).toBe('issued');
    // A rejection of the earlier baseline does not hold back a new one.
    const copy = structuredClone(doc); copy.history.acceptances.push(row);
    const next = freeze(copy, { newId: p => `${p}_${hex(501)}`, now: () => T0 });
    const nextDigest = audienceProjectionDigest(projectBaseline(next.baseline, 'external_review'));
    expect(buildClientBrief(next.document, next.baseline.id, issued(next.baseline.id, nextDigest)).status).toBe('issued');
    expect(briefWith({ ...row, audience: 'internal_full' }).status).toBe('issued');
  });
  it('stays a discussion draft once the engagement has changed', () => {
    const { doc, baselineId, baseline } = frozen();
    const digest = audienceProjectionDigest(projectBaseline(baseline, 'external_review'));
    doc.context.purpose += ' changed';
    expect(buildClientBrief(doc, baselineId, issued(baselineId, digest)).status).toBe('discussion_draft');
  });
});

it('hashes its own bytes and leaves the five package files alone', () => {
  const { doc, baselineId } = frozen();
  const options = { generatedAt: T0, packageId: 'pkg_0000abcd' };
  const before = generatePackage(doc, baselineId, 'external_review', options);
  const brief = buildClientBrief(doc, baselineId);
  const pkg = generatePackage(doc, baselineId, 'external_review', options);
  expect(Object.keys(pkg.artifacts)).toHaveLength(5);
  expect(pkg.artifacts).toEqual(before.artifacts);
  expect(verifyPackage(pkg.artifacts, 'external_review').ok).toBe(true);
  expect(brief.sha256).toBe(createHash('sha256').update(brief.html, 'utf8').digest('hex'));
  expect(brief).toMatchObject({ templateVersion: CLIENT_BRIEF_TEMPLATE, baselineRef: doc.history.baselines[0].externalRef });
  expect(buildClientBrief(doc, baselineId).html).toBe(brief.html);
});

it('refuses an unknown or damaged baseline without naming private content', () => {
  const { doc, baselineId } = frozen();
  expect(() => buildClientBrief(doc, 'bl_' + hex(998))).toThrow('The client brief cannot be made from this baseline.');
  const damaged = structuredClone(doc);
  (damaged.history.baselines[0].coveredContent as { context: { purpose: string } }).context.purpose = SENTINELS.notes;
  expect(() => buildClientBrief(damaged, baselineId)).toThrow('The client brief cannot be made from this baseline.');
});
