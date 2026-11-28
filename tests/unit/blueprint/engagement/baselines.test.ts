import { coveredContent, coveredDigest, createBaseline, verifyBaseline, recordAcceptance, acceptanceState, ACCEPTANCE_LABEL, PACKAGE_GENERATION_VERSION } from '../../../../src/blueprint/engagement/baselines';
import { applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { countIdentified } from '../../../../src/blueprint/engagement/records';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { normalizeV1, importV1FindingsV1 } from '../../../../src/blueprint/engagement/contract';
import { deepFreeze, freezeHistory } from '../../../../src/blueprint/engagement/immutable';
import { contentHash } from '../../../../src/blueprint/validate';
import { syntheticEngagement, hex, T0 } from './fixtures';
import { freeze } from './freeze';
import { fixture } from '../helpers';

const deps = (): AuthoringDeps => { let n = 200; return { newId: prefix => `${prefix}_${hex(n++)}`, now: () => T0 }; };
const audienceDigest = 'a'.repeat(64);

it('freezes the mutable contents of an already-frozen attachment and array', () => {
  const detail = { title: 'retained original' };
  const items = Object.freeze([detail]);
  const attachment = Object.freeze({ items });
  const document = { history: { baselines: [] }, attachments: [attachment] };

  expect(freezeHistory(document)).toBe(document);
  expect(document.attachments[0]).toBe(attachment);
  expect(Object.isFrozen(detail)).toBe(true);
});

it('freezes shared descendants and terminates cycles through a pre-frozen baseline child', () => {
  const shared: { parent?: object } = {};
  const covered = Object.freeze({ first: shared, second: { shared } });
  shared.parent = covered;
  const baseline = { covered };
  const document = { history: { baselines: [baseline] }, attachments: [] };

  expect(freezeHistory(document)).toBe(document);
  expect(document.history.baselines[0]).toBe(baseline);
  expect(Object.isFrozen(baseline)).toBe(true);
  expect(Object.isFrozen(covered.second)).toBe(true);
  expect(Object.isFrozen(shared)).toBe(true);
  expect(covered.first).toBe(covered.second.shared);
  expect(shared.parent).toBe(covered);
});

it('keeps an ordinary cyclic object graph intact while freezing it', () => {
  const root: { child?: { root: object } } = {};
  const child = { root };
  root.child = child;

  expect(deepFreeze(root)).toBe(root);
  expect(Object.isFrozen(root)).toBe(true);
  expect(Object.isFrozen(child)).toBe(true);
  expect(root.child?.root).toBe(root);
});

it('excludes history, revision bookkeeping and attachment bodies from covered content', () => {
  const doc = syntheticEngagement();
  const covered = coveredContent(doc) as Record<string, unknown>;
  expect(Object.keys(covered).sort()).toEqual(['attachmentDigests', 'capabilities', 'context', 'decisions', 'delivery', 'discovery', 'engagementId', 'engagementSchemaVersion', 'evidence', 'format', 'links', 'scope', 'technical']);
  const before = coveredDigest(doc);
  doc.revision = { number: 9, parentDigest: 'f'.repeat(64), updatedAt: '2030-01-01T00:00:00.000Z', savedAt: '2030-01-01T00:00:00.000Z' };
  doc.history.acceptances.push({ id: 'acc_' + hex(1), baselineId: 'bl_' + hex(1), audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', recordedAt: T0, disposition: 'accepted', conditions: [], imported: false });
  expect(coveredDigest(doc)).toBe(before); // history-only edit does not change substantive content
  doc.technical.v1.metadata.createdAt = '2026-09-02';
  expect(coveredDigest(doc)).not.toBe(before); // explicit v1 creation metadata is substantive
});
it('freezes a deeply immutable baseline with a random external reference and reproducible digest', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  expect(baseline).toMatchObject({ id: 'bl_' + hex(200), createdAt: T0, profile: 'integration_design', packageGenerationVersion: PACKAGE_GENERATION_VERSION, canonicalizationVersion: 1 });
  expect(baseline.externalRef).toMatch(/^x-[a-f0-9]{12}$/); expect(baseline.externalRef).not.toContain(baseline.id);
  expect(baseline.digest).toBe(coveredDigest(document));
  expect(verifyBaseline(baseline)).toEqual({ ok: true, expected: baseline.digest, actual: baseline.digest });
  expect(document.history.baselines).toEqual([baseline]); expect(document.revision.number).toBe(2);
  expect(Object.isFrozen(document.history.baselines[0])).toBe(true);
  expect(() => { (document.history.baselines[0].coveredContent as { context: { title: string } }).context.title = 'nudged'; }).toThrow(/not extensible|read only/); // Codex R9: nested values are frozen too
  expect(() => { (document.history.baselines[0].coveredContent as { scope: { requirements: unknown[] } }).scope.requirements.push({}); }).toThrow(/not extensible/); // matched by message: under Jest the TypeError comes from another realm
  const tampered = structuredClone(baseline); (tampered.coveredContent as { context: { title: string } }).context.title = 'edited after freeze';
  expect(verifyBaseline(tampered)).toMatchObject({ ok: false, expected: baseline.digest });
  const stale = structuredClone(baseline); stale.canonicalizationVersion = 99;
  expect(verifyBaseline(stale)).toMatchObject({ ok: false });
});
it('rejects a nested sparse legacy declaration before freezing a baseline, while dense JSON survives save and reopen', () => {
  const sparse = syntheticEngagement(); sparse.technical.v1.transformations = [[1, , 3]];
  const before = sparse.revision.number;
  expect(createBaseline(sparse, deps())).toMatchObject({ ok: false, code: 'rejected', currentRevision: before });
  expect(sparse.history.baselines).toEqual([]);

  const dense = syntheticEngagement(); dense.technical.v1.transformations = [[1, null, 3]];
  const frozen = createBaseline(dense, deps()); if (frozen.ok === false) throw new Error(frozen.message);
  const reopened = parseEngagementFile(serializeEngagement(frozen.document, T0));
  if (reopened.ok === false) throw new Error(reopened.errors.join('; '));
  expect(verifyBaseline(reopened.document.history.baselines[0]).ok).toBe(true);
});
it('keeps every retained baseline and imported original deeply frozen across ordinary edits, later baselines, acceptance and import (Codex R9 round 2)', () => {
  const d = deps(); const spec = normalizeV1(fixture());
  let doc = syntheticEngagement(); doc.attachments = [{ id: 'att_' + hex(1), kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(spec), document: structuredClone(spec), findings: importV1FindingsV1(spec) }];
  const first = freeze(doc, d); doc = first.document;
  const edited = applyEdit(doc, doc.revision.number, { op: 'set_context', patch: { purpose: 'unrelated edit after freeze' } }, d); if (edited.ok === false) throw new Error(edited.message); doc = edited.document; // structuredClone path
  const second = freeze(doc, d); doc = second.document;
  const accepted = recordAcceptance(doc, { baselineId: second.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted', conditions: [] }, d); if (accepted.ok === false) throw new Error(accepted.message); doc = accepted.document;
  const reimported = parseEngagementFile(serializeEngagement(doc, T0)); if (reimported.ok === false) throw new Error(reimported.errors.join('; '));
  for (const [label, candidate] of [['after edit', edited.document], ['after second baseline', second.document], ['after acceptance', accepted.document], ['after import', reimported.document]] as const) {
    expect(candidate.history.baselines).toHaveLength(label === 'after edit' ? 1 : 2);
    for (const b of candidate.history.baselines) {
      expect(Object.isFrozen(b)).toBe(true);
      expect(() => { (b.coveredContent as { context: { title: string } }).context.title = 'nudged'; }).toThrow(/not extensible|read only/);
      expect(() => { (b.coveredContent as { scope: { requirements: unknown[] } }).scope.requirements.push({}); }).toThrow(/not extensible/); // matched by message: under Jest the TypeError comes from another realm
      expect(() => { (b as { digest: string }).digest = 'f'.repeat(64); }).toThrow(/not extensible|read only/);
    }
    for (const a of candidate.attachments) {
      expect(() => { (a.document as { metadata: { name: string } }).metadata.name = 'nudged'; }).toThrow(/not extensible|read only/);
      expect(() => { (a.document as { mappings: { fieldMappings: unknown[] }[] }).mappings[0].fieldMappings.push({}); }).toThrow(/not extensible|read only/);
      expect(() => { a.findings.push('injected'); }).toThrow(/not extensible|read only/);
    }
  }
  expect(doc.context.purpose).toBe('unrelated edit after freeze'); // the working sections stay editable; only history/originals are frozen
});
it('rejects the twenty-first embedded baseline and an acceptance beyond the record limit atomically (Codex R7)', () => {
  const d = deps(); let doc = syntheticEngagement();
  for (let i = 0; i < 20; i++) { const r = createBaseline(doc, d); if (r.ok === false) throw new Error(r.message); doc = r.document; }
  const before = JSON.stringify(doc);
  const twentyFirst = createBaseline(doc, d);
  expect(twentyFirst).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('embeds 21 baselines'), currentRevision: doc.revision.number });
  expect(JSON.stringify(doc)).toBe(before); expect(doc.history.baselines).toHaveLength(20);
  const full = syntheticEngagement(); const base = freeze(full, d); const capped = base.document;
  capped.scope.constraints = Array.from({ length: 2000 - countIdentified(capped) }, (_, i) => ({ id: `con_${hex(3000 + i)}`, status: 'active' as const, statement: 'c' }));
  expect(recordAcceptance(capped, { baselineId: base.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted', conditions: [] }, d)).toMatchObject({ ok: false, message: expect.stringContaining('2000') });
  expect(capped.history.acceptances).toEqual([]);
  const conditionBase = freeze(syntheticEngagement(), deps());
  const manyConditions = Array.from({ length: 2000 }, () => ({ statement: 'x' }));
  expect(recordAcceptance(conditionBase.document, { baselineId: conditionBase.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted_with_conditions', conditions: manyConditions }, deps())).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('2000') });
  expect(conditionBase.document.history.acceptances).toEqual([]);
});
it('records external acceptance as an unauthenticated operator assertion and tracks conditions, supersession and edits', () => {
  const d = deps(); const { document: withBaseline, baseline } = freeze(syntheticEngagement(), d);
  expect(recordAcceptance(syntheticEngagement(), { baselineId: 'bl_' + hex(1), audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted', conditions: [] }, d)).toMatchObject({ ok: false });
  const conditional = recordAcceptance(withBaseline, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  expect(ACCEPTANCE_LABEL).toBe('Recorded external acceptance — not authenticated by this application');
  expect(conditional.document.history.acceptances[0]).toMatchObject({ imported: false, disposition: 'accepted_with_conditions', conditions: [{ id: expect.stringMatching(/^cond_/), statement: 'Confirm tolerance' }] });
  const digests = () => audienceDigest;
  expect(acceptanceState(conditional.document, baseline.id, digests)).toMatchObject({ unconditional: false, current: false, reason: 'conditional' });
  const dispositioned = applyEdit(conditional.document, conditional.document.revision.number, { op: 'disposition_condition', acceptanceId: conditional.document.history.acceptances[0].id, conditionId: conditional.document.history.acceptances[0].conditions[0].id, statement: 'Tolerance confirmed at 0' }, d);
  expect(dispositioned.ok).toBe(true);
  if (dispositioned.ok === false) throw new Error(dispositioned.message);
  expect(acceptanceState(dispositioned.document, baseline.id, digests)).toMatchObject({ unconditional: false, reason: 'awaiting_reconfirmation' });
  const reconfirmed = recordAcceptance(dispositioned.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [], supersedes: conditional.document.history.acceptances[0].id }, d);
  if (reconfirmed.ok === false) throw new Error(reconfirmed.message);
  expect(acceptanceState(reconfirmed.document, baseline.id, digests)).toMatchObject({ unconditional: true, current: true });
  expect(acceptanceState(reconfirmed.document, baseline.id, () => 'b'.repeat(64))).toMatchObject({ current: false, reason: 'audience_digest_mismatch' });
  const edited = applyEdit(reconfirmed.document, reconfirmed.document.revision.number, { op: 'set_context', patch: { purpose: 'Broader purpose' } }, d);
  if (edited.ok === false) throw new Error(edited.message);
  expect(acceptanceState(edited.document, baseline.id, digests)).toMatchObject({ unconditional: true, current: false, reason: 'draft_changed_since_baseline' });
  expect(edited.document.history.acceptances).toHaveLength(2); // historical entries stay
});

it('refuses unconditional reconfirmation while an earlier condition on the same baseline lacks disposition', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const original = JSON.stringify(conditional.document);
  for (const supersedes of [undefined, conditional.document.history.acceptances[0].id]) {
    const result = recordAcceptance(conditional.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [], supersedes }, d);
    expect(result).toMatchObject({ ok: false, code: 'rejected' });
    expect(JSON.stringify(conditional.document)).toBe(original);
  }
  const revoked = applyEdit(conditional.document, conditional.document.revision.number, { op: 'revoke_acceptance', acceptanceId: conditional.document.history.acceptances[0].id, reason: 'Withdrawn' }, d);
  if (revoked.ok === false) throw new Error(revoked.message);
  expect(recordAcceptance(revoked.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-3', disposition: 'accepted', conditions: [] }, d)).toMatchObject({ ok: false, code: 'rejected' });
});

it('does not derive current unconditional acceptance past undispositioned historical conditions', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const priorId = conditional.document.history.acceptances[0].id;
  for (const variant of ['plain', 'superseded', 'revoked', 'blank_disposition'] as const) {
    const imported = structuredClone(conditional.document);
    const accepted = { ...imported.history.acceptances[0], id: 'acc_' + hex(999), disposition: 'accepted' as const, conditions: [], imported: true };
    if (variant === 'superseded') imported.history.acceptances[0].supersededById = accepted.id;
    if (variant === 'revoked') { imported.history.acceptances[0].revokedAt = T0; imported.history.acceptances[0].revokedReason = 'Withdrawn'; }
    if (variant === 'blank_disposition') imported.history.acceptances[0].conditions[0].disposition = { statement: ' ', decidedAt: T0 };
    imported.history.acceptances.push(accepted);
    expect(acceptanceState(imported, baseline.id, () => audienceDigest)).toMatchObject({ unconditional: false, current: false, reason: 'conditional', acceptanceId: priorId });
  }
});
it('repairs an imported blank condition disposition before explicit reconfirmation', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const imported = structuredClone(conditional.document);
  imported.history.acceptances[0].conditions[0].disposition = { statement: ' ', decidedAt: T0 };
  const parsed = parseEngagementFile(JSON.stringify(imported)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(acceptanceState(parsed.document, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'conditional' });
  const repaired = applyEdit(parsed.document, parsed.document.revision.number, { op: 'disposition_condition', acceptanceId: imported.history.acceptances[0].id, conditionId: imported.history.acceptances[0].conditions[0].id, statement: 'Confirmed at zero' }, d);
  if (repaired.ok === false) throw new Error(repaired.message);
  expect(acceptanceState(repaired.document, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'awaiting_reconfirmation' });
  expect(recordAcceptance(repaired.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [] }, d).ok).toBe(true);
});
it('does not activate an imported accepted row when earlier conditions are repaired later', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const imported = structuredClone(conditional.document);
  const prior = imported.history.acceptances[0]; const acceptedId = 'acc_' + hex(999);
  imported.history.acceptances.push({ ...prior, id: acceptedId, disposition: 'accepted', conditions: [], imported: true });
  const parsed = parseEngagementFile(JSON.stringify(imported)); if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(acceptanceState(parsed.document, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'conditional', acceptanceId: prior.id });
  const repaired = applyEdit(parsed.document, parsed.document.revision.number, { op: 'disposition_condition', acceptanceId: prior.id, conditionId: prior.conditions[0].id, statement: 'Confirmed at review' }, d);
  if (repaired.ok === false) throw new Error(repaired.message);
  expect(acceptanceState(repaired.document, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'awaiting_reconfirmation', acceptanceId: acceptedId });
  const forgedBlank = structuredClone(repaired.document); forgedBlank.history.acceptances[1].reconfirmedAt = ' ';
  expect(acceptanceState(forgedBlank, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'awaiting_reconfirmation', acceptanceId: acceptedId });
  const reconfirmed = recordAcceptance(repaired.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-3', disposition: 'accepted', conditions: [] }, d);
  if (reconfirmed.ok === false) throw new Error(reconfirmed.message);
  expect(acceptanceState(reconfirmed.document, baseline.id, () => audienceDigest)).toMatchObject({ current: true });
  const reopened = parseEngagementFile(serializeEngagement(reconfirmed.document, T0)); if (reopened.ok === false) throw new Error(reopened.errors.join('; '));
  expect(acceptanceState(reopened.document, baseline.id, () => audienceDigest)).toMatchObject({ current: true });
});
it('does not revive an older accepted row after a later conditional review is revoked', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const first = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm first term' }] }, d);
  if (first.ok === false) throw new Error(first.message);
  const disposedFirst = applyEdit(first.document, first.document.revision.number, { op: 'disposition_condition', acceptanceId: first.document.history.acceptances[0].id, conditionId: first.document.history.acceptances[0].conditions[0].id, statement: 'Confirmed' }, d);
  if (disposedFirst.ok === false) throw new Error(disposedFirst.message);
  const accepted = recordAcceptance(disposedFirst.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw new Error(accepted.message);
  expect(acceptanceState(accepted.document, baseline.id, () => audienceDigest)).toMatchObject({ current: true });
  const later = recordAcceptance(accepted.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-3', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm second term' }] }, d);
  if (later.ok === false) throw new Error(later.message);
  const conditional = later.document.history.acceptances.at(-1); if (!conditional) throw new Error('missing conditional review');
  const disposedLater = applyEdit(later.document, later.document.revision.number, { op: 'disposition_condition', acceptanceId: conditional.id, conditionId: conditional.conditions[0].id, statement: 'Confirmed' }, d);
  if (disposedLater.ok === false) throw new Error(disposedLater.message);
  const revoked = applyEdit(disposedLater.document, disposedLater.document.revision.number, { op: 'revoke_acceptance', acceptanceId: conditional.id, reason: 'Withdrawn' }, d);
  if (revoked.ok === false) throw new Error(revoked.message);
  expect(acceptanceState(revoked.document, baseline.id, () => audienceDigest)).toMatchObject({ current: false, reason: 'awaiting_reconfirmation', acceptanceId: accepted.document.history.acceptances.at(-1)?.id });
  const reconfirmed = recordAcceptance(revoked.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-4', disposition: 'accepted', conditions: [] }, d);
  if (reconfirmed.ok === false) throw new Error(reconfirmed.message);
  expect(acceptanceState(reconfirmed.document, baseline.id, () => audienceDigest)).toMatchObject({ current: true });
});
it('does not bypass older open conditions by accepting an identical new baseline', () => {
  const d = deps(); const first = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(first.document, { baselineId: first.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const second = createBaseline(conditional.document, d); if (second.ok === false) throw new Error(second.message);
  expect(second.baseline.digest).toBe(first.baseline.digest);
  expect(recordAcceptance(second.document, { baselineId: second.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [] }, d)).toMatchObject({ ok: false, code: 'rejected' });
  const imported = structuredClone(second.document);
  imported.history.acceptances.push({ ...imported.history.acceptances[0], id: 'acc_' + hex(999), baselineId: second.baseline.id, disposition: 'accepted', conditions: [], imported: true });
  expect(acceptanceState(imported, second.baseline.id, () => audienceDigest)).toMatchObject({ unconditional: false, current: false, reason: 'conditional', acceptanceId: conditional.document.history.acceptances[0].id });

  const acceptedFirst = recordAcceptance(first.document, { baselineId: first.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted', conditions: [] }, d);
  if (acceptedFirst.ok === false) throw new Error(acceptedFirst.message);
  const later = createBaseline(acceptedFirst.document, d); if (later.ok === false) throw new Error(later.message);
  const laterConditional = recordAcceptance(later.document, { baselineId: later.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm other terms' }] }, d);
  if (laterConditional.ok === false) throw new Error(laterConditional.message);
  expect(acceptanceState(laterConditional.document, first.baseline.id, () => audienceDigest)).toMatchObject({ unconditional: true, current: true });
});

it('treats a later recorded rejection as the current scope review result', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const accepted = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw new Error(accepted.message);
  expect(acceptanceState(accepted.document, baseline.id, () => audienceDigest)).toMatchObject({ current: true });
  const rejected = recordAcceptance(accepted.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'rejected', conditions: [] }, d);
  if (rejected.ok === false) throw new Error(rejected.message);
  expect(acceptanceState(rejected.document, baseline.id, () => audienceDigest)).toMatchObject({ unconditional: false, current: false, reason: 'rejected', acceptanceId: rejected.document.history.acceptances[1].id });
});

it('does not supersede an acceptance recorded against another baseline', () => {
  const d = deps(); const first = freeze(syntheticEngagement(), d); const second = freeze(first.document, d);
  const accepted = recordAcceptance(second.document, { baselineId: first.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-1', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw new Error(accepted.message);
  const before = JSON.stringify(accepted.document);
  expect(recordAcceptance(accepted.document, { baselineId: second.baseline.id, audience: 'external_review', audienceDigest, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email-2', disposition: 'accepted', conditions: [], supersedes: accepted.document.history.acceptances[0].id }, d)).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(accepted.document)).toBe(before);
});
