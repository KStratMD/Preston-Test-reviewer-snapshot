import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import type { AuthorizedDecisionEvent, DecisionInput } from '../../../../src/blueprint/collaboration/acceptance';
import { bridgeSelectionBatch, type BridgeSelectionInput, type LocalPair } from '../../../../src/blueprint/collaboration/bridgeCandidate';
import type { Publication, Result, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { hmacHasher } from '../../../../src/blueprint/collaboration/ports';
import { applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { acceptanceState, ACCEPTANCE_LABEL, deepFreeze, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { hex, syntheticEngagement, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const engagementRef = 'eng_aaaaaaaaaaaa';
const initialAdmin = 'prn_0000000000000001';
const staffAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const invalid = { ok: false, code: 'bridge_mapping_invalid' };

function ok<T>(value: Result<T>): T {
  if (value.ok === false) throw new Error('expected success, got ' + value.code);
  return value.value;
}

function setup() {
  const clock = fixedClock(Date.parse(T0));
  const random = counterRandom();
  const hasher = hmacHasher(TEST_KEY);
  const core = createCollaborationCore({ clock, random, hasher, deploymentAdmins: [initialAdmin] }, copyPolicy());
  ok(core.registerEngagement(staffAssertion, {
    engagementRef, retentionClass: 'ordinary', requiredResidency: 'synthetic-region', plannedClose: '2026-09-15',
  }));
  const staff: VerifiedPrincipal = {
    principalId: initialAdmin, identifierDigest: hasher.digest(staffAssertion.identifier), kind: 'internal', assurance: 'synthetic',
  };
  let nextId = 100;
  const deps: AuthoringDeps = { newId: prefix => prefix + '_' + hex(nextId++), now: () => new Date(clock.now()).toISOString() };
  const first = freeze(syntheticEngagement(), deps);
  const second = freeze(first.document, deps);
  const document = structuredClone(second.document);
  document.history.baselines[0].externalRef = 'x-aaaaaaaaaaaa';
  document.history.baselines[1].externalRef = 'x-bbbbbbbbbbbb';
  const [baseline, alternate] = document.history.baselines;
  const pair: LocalPair = { document, mapping: { version: 0, acceptanceLabel: ACCEPTANCE_LABEL, baselines: {} } };
  const publication = ok(core.publishProjection(staff, engagementRef, projectBaseline(baseline, 'external_review')));
  const parallel = ok(core.publishProjection(staff, engagementRef, projectBaseline(alternate, 'external_review')));
  function reviewer(label: string) {
    const assertion = { synthetic: true, kind: 'customer', identifier: label + '@example.test' } as const;
    const issued = ok(core.issueInvitation(staff, { engagementRef, role: 'customer_reviewer', identifier: assertion.identifier }));
    const grant = ok(core.redeemInvitation(issued.token, assertion));
    ok(core.addPublicationToGrant(staff, grant.grantId, publication.publicationId));
    ok(core.addPublicationToGrant(staff, grant.grantId, parallel.publicationId));
    return { principalId: grant.principalId, identifierDigest: hasher.digest(assertion.identifier), kind: 'customer', assurance: 'synthetic' } as const;
  }
  const a = reviewer('first');
  const b = reviewer('second');
  let commands = 1;
  function snapshot(actor: VerifiedPrincipal, from = publication) {
    return ok(core.snapshotBridgeEvents(staff, from.publicationId, actor.principalId));
  }
  const fence = (actor: VerifiedPrincipal, from: Publication) => {
    const status = ok(core.collabAcceptanceStatus(actor, from.publicationId, actor.principalId));
    return { commandId: 'cmd_' + hex(commands++).padStart(16, '0'),
      expectedLatestDecisionId: status.latestDecisionId, expectedDecisionVersion: status.decisionVersion };
  };
  function record(actor = a, disposition: DecisionInput['disposition'] = 'accepted', conditions: string[] = [], from = publication) {
    clock.advance(1);
    return ok(core.recordCollabAcceptance(actor, {
      publicationId: from.publicationId, audienceDigest: from.audienceDigest, disposition, conditions, statementVersion: 1,
      ...fence(actor, from),
    }));
  }
  function disposition(actor: VerifiedPrincipal, acceptanceId: string, conditionId: string) {
    clock.advance(1);
    ok(core.dispositionCollabCondition(staff, {
      publicationId: publication.publicationId, participantId: actor.principalId, acceptanceId, conditionId,
      statement: 'Verified in rehearsal', ...fence(actor, publication),
    }));
  }
  function withdraw(actor: VerifiedPrincipal, acceptanceId: string) {
    clock.advance(1);
    ok(core.withdrawCollabAcceptance(actor, { publicationId: publication.publicationId, acceptanceId, ...fence(actor, publication) }));
  }
  function command(local: LocalPair, actor = a, selectionAction: BridgeSelectionInput['selectionAction'] = 'select',
    target = baseline.id, from = publication): BridgeSelectionInput {
    const events = snapshot(actor, from);
    const current = events.at(-1);
    if (!current) throw new Error('expected complete event stream');
    const selection = local.mapping.baselines[target];
    return {
      baselineId: target, participantAlias: current.participantAlias, publicationId: from.publicationId,
      expectedLatestDecisionId: current.currentLatestDecisionId, expectedDecisionVersion: current.currentDecisionVersion,
      expectedSelectionVersion: selection?.selectionVersion ?? 0, expectedSelectedDecisionId: selection?.selectedDecisionId ?? null,
      expectedDocumentRevision: local.document.revision.number, expectedMappingVersion: local.mapping.version,
      events, selectionAction,
    };
  }
  return { core, clock, deps, pair, baseline, alternate, publication, parallel, a, b, record, disposition, withdraw, command, snapshot };
}

function live(pair: LocalPair, baselineId: string) {
  return pair.document.history.acceptances.filter(row => row.baselineId === baselineId && !row.revokedAt && !row.supersededById);
}

function rehash(event: AuthorizedDecisionEvent): AuthorizedDecisionEvent {
  const { eventDigest: _digest, currentLatestDecisionId, currentDecisionVersion, ...payload } = event;
  return { ...payload, currentLatestDecisionId, currentDecisionVersion, eventDigest: digestCanonical(payload) };
}

test('builds a detached rehearsal candidate and refuses a first bridge with a live H0 row', () => {
  const f = setup();
  f.record();
  deepFreeze(f.pair);
  const before = structuredClone(f.pair);
  const input = f.command(f.pair);
  const result = ok(bridgeSelectionBatch(f.pair, input, f.deps));
  expect(result).toMatchObject({ policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true });
  expect(result.payload.mapping.acceptanceLabel).toBe(ACCEPTANCE_LABEL);
  expect(result.payload.document).not.toBe(f.pair.document);
  expect(result.payload.mapping).not.toBe(f.pair.mapping);
  expect(live(result.payload, f.baseline.id)).toHaveLength(1);
  expect(f.pair).toEqual(before);

  const manual = recordAcceptance(f.pair.document, {
    baselineId: f.baseline.id, audience: 'external_review', audienceDigest: f.publication.audienceDigest,
    actorRole: 'manual_reporter', actorRef: 'manual', sourceRef: 'synthetic-file', disposition: 'accepted', conditions: [],
  }, f.deps);
  if (!manual.ok) throw new Error('expected manual acceptance fixture');
  const local = { ...f.pair, document: manual.document };
  const saved = structuredClone(local);
  expect(bridgeSelectionBatch(local, f.command(local), f.deps)).toEqual(invalid);
  expect(local).toEqual(saved);
});

test('only the exact retry at its resultant document and mapping versions returns new unchanged clones', () => {
  const f = setup();
  f.record();
  const input = f.command(f.pair);
  const first = ok(bridgeSelectionBatch(f.pair, input, f.deps)).payload;
  deepFreeze(first);
  const retry = ok(bridgeSelectionBatch(first, input, f.deps)).payload;
  expect(retry).toEqual(first);
  expect(retry.document).not.toBe(first.document);
  expect(retry.mapping).not.toBe(first.mapping);
  expect(bridgeSelectionBatch(first, { ...input, selectionAction: 'sync' }, f.deps)).toEqual(invalid);
  const changed = { ...first, document: { ...first.document, revision: { ...first.document.revision, number: first.document.revision.number + 1 } } };
  expect(bridgeSelectionBatch(changed, input, f.deps)).toEqual(invalid);
  f.record(f.a, 'rejected');
  expect(bridgeSelectionBatch(first, { ...input, events: f.snapshot(f.a) }, f.deps)).toEqual(invalid);
  const advance = ok(bridgeSelectionBatch(first, f.command(first, f.a, 'sync'), f.deps)).payload;
  expect(bridgeSelectionBatch(advance, input, f.deps)).toEqual(invalid);
});

test('true no-op unselected sync leaves fences unchanged so an explicit select can use that snapshot', () => {
  const f = setup();
  f.record(f.a);
  const a = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  const rejected = f.record(f.b, 'rejected');
  const cmd = f.command(a, f.b, 'sync');
  const sync = ok(bridgeSelectionBatch(a, cmd, f.deps)).payload;
  expect(sync).toEqual(a);
  expect(sync.mapping).not.toBe(a.mapping);
  expect(sync.document).not.toBe(a.document);
  const selected = ok(bridgeSelectionBatch(sync, { ...cmd, selectionAction: 'select' }, f.deps)).payload;
  expect(live(selected, f.baseline.id)).toMatchObject([{ disposition: 'rejected' }]);
  expect(selected.document.history.acceptances[0].supersededById).toBe(live(selected, f.baseline.id)[0].id);
  f.withdraw(f.b, rejected.acceptanceId);
  const none = ok(bridgeSelectionBatch(selected, f.command(selected, f.b, 'sync'), f.deps)).payload;
  expect(live(none, f.baseline.id)).toEqual([]);
  expect(bridgeSelectionBatch(none, f.command(none, f.a, 'select'), f.deps)).toEqual(invalid);
  f.record(f.a);
  const fresh = ok(bridgeSelectionBatch(none, f.command(none, f.a, 'select'), f.deps)).payload;
  expect(live(fresh, f.baseline.id)).toMatchObject([{ disposition: 'accepted' }]);
});

test('an unselected rejection and withdrawal leave the selected row unchanged', () => {
  const f = setup();
  f.record();
  const selected = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  const rejected = f.record(f.b, 'rejected');
  const afterRejection = ok(bridgeSelectionBatch(selected, f.command(selected, f.b, 'sync'), f.deps)).payload;
  f.withdraw(f.b, rejected.acceptanceId);
  const afterWithdrawal = ok(bridgeSelectionBatch(afterRejection, f.command(afterRejection, f.b, 'sync'), f.deps)).payload;
  expect(afterRejection).toEqual(selected);
  expect(afterWithdrawal).toEqual(selected);
  expect(bridgeSelectionBatch(afterWithdrawal, f.command(afterWithdrawal, f.b, 'select'), f.deps)).toEqual(invalid);
});

test('applies exactly each unseen conditional, disposition, reconfirmation and withdrawal once', () => {
  const f = setup();
  const reported = f.record(f.a, 'accepted_with_conditions', ['Confirm the dependency']);
  const first = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  const condition = live(first, f.baseline.id)[0];
  expect(condition.conditions).toMatchObject([{ statement: 'Confirm the dependency' }]);
  const original = structuredClone(first);
  f.disposition(f.a, reported.acceptanceId, reported.conditions[0].conditionId);
  const second = ok(bridgeSelectionBatch(first, f.command(first, f.a, 'sync'), f.deps)).payload;
  expect(live(second, f.baseline.id)[0]).toMatchObject({
    id: condition.id, conditions: [{ disposition: { statement: 'Verified in rehearsal' } }],
  });
  expect(first).toEqual(original);
  const accepted = f.record(f.a);
  const third = ok(bridgeSelectionBatch(second, f.command(second, f.a, 'sync'), f.deps)).payload;
  const resulting = live(third, f.baseline.id)[0];
  expect(resulting).toMatchObject({ disposition: 'accepted' });
  expect(third.document.history.acceptances[0].supersededById).toBe(resulting.id);
  expect(acceptanceState(third.document, f.baseline.id, () => f.publication.audienceDigest).current).toBe(true);

  const edited = applyEdit(third.document, third.document.revision.number, { op: 'set_context', patch: { purpose: 'Changed after review' } }, f.deps);
  if (!edited.ok) throw new Error('expected local edit');
  expect(acceptanceState(edited.document, f.baseline.id, () => f.publication.audienceDigest)).toMatchObject({ current: false });
  f.withdraw(f.a, accepted.acceptanceId);
  const tail = f.command(third, f.a, 'sync');
  const fourth = ok(bridgeSelectionBatch(third, tail, f.deps)).payload;
  expect(fourth.document.history.acceptances.find(row => row.id === resulting.id)?.revokedAt).toBeDefined();
  expect(live(fourth, f.baseline.id)).toEqual([]);
  expect(ok(bridgeSelectionBatch(fourth, tail, f.deps)).payload).toEqual(fourth);
  const oldEvent = tail.events[0];
  if (oldEvent.kind !== 'decision') throw new Error('expected the first accepted decision');
  const rewritten = rehash({ ...oldEvent, decision: { ...oldEvent.decision, recordedAt: oldEvent.decision.recordedAt + 1 } });
  expect(bridgeSelectionBatch(fourth, { ...tail, events: [rewritten, ...tail.events.slice(1)] }, f.deps)).toEqual(invalid);
  expect(bridgeSelectionBatch(fourth, { ...tail, events: tail.events.slice(1) }, f.deps)).toEqual(invalid);
  expect(fourth.mapping.version).toBe(4);
  expect(fourth.document.revision.number - f.pair.document.revision.number).toBe(4);
});

test.each(['rejected', 'accepted_with_conditions', 'withdrawn'] as const)(
  'a disposition on an older mapped condition can unblock the selected stream after %s',
  later => {
    const f = setup();
    const earlier = f.record(f.a, 'accepted_with_conditions', ['Earlier obligation']);
    const first = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
    if (later === 'withdrawn') f.withdraw(f.a, earlier.acceptanceId);
    else {
      const next = f.record(f.a, later, later === 'accepted_with_conditions' ? ['New obligation'] : []);
      if (later === 'accepted_with_conditions') {
        f.disposition(f.a, next.acceptanceId, next.conditions[0].conditionId);
        expect(ok(f.core.collabAcceptanceStatus(f.a, f.publication.publicationId, f.a.principalId)))
          .toMatchObject({ status: 'accepted_with_conditions', current: false });
      }
    }
    const laterPair = ok(bridgeSelectionBatch(first, f.command(first, f.a, 'sync'), f.deps)).payload;
    const before = structuredClone(laterPair);
    f.disposition(f.a, earlier.acceptanceId, earlier.conditions[0].conditionId);
    f.record(f.a);
    const result = ok(bridgeSelectionBatch(laterPair, f.command(laterPair, f.a, 'sync'), f.deps)).payload;
    expect(result.document.history.acceptances[0].conditions[0].disposition?.statement).toBe('Verified in rehearsal');
    expect(live(result, f.baseline.id)).toMatchObject([{ disposition: 'accepted' }]);
    expect(laterPair).toEqual(before);
  },
);

test('an older decision that was never selected supplies continuity without a P2 row', () => {
  const f = setup();
  const older = f.record(f.a, 'accepted_with_conditions', ['Earlier unsynced obligation']);
  f.record(f.a, 'rejected');
  const selected = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  expect(selected.document.history.acceptances).toHaveLength(1);
  f.disposition(f.a, older.acceptanceId, older.conditions[0].conditionId);
  const acknowledgement = f.command(selected, f.a, 'sync');
  const recorded = ok(bridgeSelectionBatch(selected, acknowledgement, f.deps)).payload;
  expect(recorded.document).toEqual(selected.document);
  expect(recorded.mapping.version).toBe(selected.mapping.version + 1);
  expect(ok(bridgeSelectionBatch(recorded, acknowledgement, f.deps)).payload).toEqual(recorded);
  f.record(f.a);
  const result = ok(bridgeSelectionBatch(recorded, f.command(recorded, f.a, 'sync'), f.deps)).payload;
  expect(result.document.history.acceptances).toHaveLength(2);
  expect(live(result, f.baseline.id)).toMatchObject([{ disposition: 'accepted' }]);
});

test('a previously selected participant needs an explicit reselection to apply old mapped dispositions', () => {
  const f = setup();
  const earlier = f.record(f.a, 'accepted_with_conditions', ['Resolve before returning']);
  const first = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  f.record(f.b, 'rejected');
  const switched = ok(bridgeSelectionBatch(first, f.command(first, f.b, 'select'), f.deps)).payload;
  f.disposition(f.a, earlier.acceptanceId, earlier.conditions[0].conditionId);
  const before = structuredClone(switched);
  expect(ok(bridgeSelectionBatch(switched, f.command(switched, f.a, 'sync'), f.deps)).payload).toEqual(before);
  f.record(f.a);
  const returned = ok(bridgeSelectionBatch(switched, f.command(switched, f.a, 'select'), f.deps)).payload;
  expect(returned.document.history.acceptances[0].conditions[0].disposition?.statement).toBe('Verified in rehearsal');
  expect(live(returned, f.baseline.id)).toMatchObject([{ disposition: 'accepted' }]);
  expect(switched).toEqual(before);
});

test('rejects malformed fences, foreign bindings, partial chains and rewritten accepted prefixes atomically', () => {
  const f = setup();
  f.record();
  const first = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  f.record(f.a, 'rejected');
  const command = f.command(first, f.a, 'sync');
  const [one, two] = command.events;
  if (one.kind !== 'decision') throw new Error('expected initial decision');
  const before = structuredClone(first);
  const changes: Partial<BridgeSelectionInput>[] = [
    { events: [] }, { events: [two] }, { events: [two, one] }, { events: [one, { ...two, eventId: one.eventId }] },
    { events: [one, { ...two, currentDecisionVersion: 1 }] },
    { events: [one, rehash({ ...two, previousDecisionId: null })] },
    { events: [rehash({ ...one, decision: { ...one.decision, recordedAt: one.decision.recordedAt + 1 } }), two] },
    { participantAlias: 'par_aaaaaaaaaaaaaaaa' }, { publicationId: f.parallel.publicationId },
    { baselineId: f.alternate.id }, { expectedLatestDecisionId: one.latestDecisionId },
    { expectedDecisionVersion: 1 }, { expectedSelectionVersion: command.expectedSelectionVersion - 1 },
    { expectedSelectedDecisionId: null }, { expectedDocumentRevision: command.expectedDocumentRevision - 1 },
    { expectedMappingVersion: command.expectedMappingVersion - 1 },
  ];
  for (const change of changes) expect(bridgeSelectionBatch(first, { ...command, ...change }, f.deps)).toEqual(invalid);
  expect(first).toEqual(before);
  expect(ok(bridgeSelectionBatch(first, command, f.deps)).payload.mapping.version).toBe(2);
});

test('keeps independent baseline selections and preserves unrelated unresolved conditions', () => {
  const f = setup();
  f.record(f.a);
  const first = ok(bridgeSelectionBatch(f.pair, f.command(f.pair), f.deps)).payload;
  f.record(f.b, 'rejected', [], f.parallel);
  const second = ok(bridgeSelectionBatch(first, f.command(first, f.b, 'select', f.alternate.id, f.parallel), f.deps)).payload;
  expect(live(second, f.baseline.id)).toEqual(live(first, f.baseline.id));
  expect(live(second, f.alternate.id)).toMatchObject([{ disposition: 'rejected' }]);
  const manual = recordAcceptance(f.pair.document, {
    baselineId: f.alternate.id, audience: 'external_review', audienceDigest: f.parallel.audienceDigest,
    actorRole: 'manual', actorRef: 'manual-reviewer', sourceRef: 'offline-file',
    disposition: 'accepted_with_conditions', conditions: [{ statement: 'Keep this unrelated condition' }],
  }, f.deps);
  if (!manual.ok) throw new Error('expected conditional review fixture');
  const pair = { ...f.pair, document: manual.document };
  const before = structuredClone(pair);
  expect(bridgeSelectionBatch(pair, f.command(pair), f.deps)).toEqual(invalid);
  expect(pair).toEqual(before);
});

test('the bridge source does not resolve a store import and the store stays independent of P2 acceptance', () => {
  function graph(entry: string) {
    const files = new Set<string>();
    const baselineImports: { source: string; names: string[] }[] = [];
    const pending = [resolve('src/blueprint/collaboration', entry)];
    while (pending.length) {
      const file = pending.pop();
      if (!file) break;
      const canonical = file.replace(/\\/g, '/');
      if (files.has(canonical)) continue;
      files.add(canonical);
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
      for (const node of source.statements) {
        const specifier = ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly ? node.moduleSpecifier
          : ts.isExportDeclaration(node) && !node.isTypeOnly ? node.moduleSpecifier : undefined;
        if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) continue;
        const dependency = ts.resolveModuleName(specifier.text, file, {}, ts.sys).resolvedModule;
        if (!dependency) throw new Error('could not resolve ' + specifier.text + ' from ' + file);
        if (dependency.resolvedFileName.replace(/\\/g, '/').endsWith('/engagement/baselines.ts')) {
          const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
          const names = bindings && ts.isNamedImports(bindings)
            ? bindings.elements.map(element => (element.propertyName ?? element.name).text) : ['*'];
          baselineImports.push({ source: canonical, names });
        }
        pending.push(dependency.resolvedFileName);
      }
    }
    return { files, baselineImports };
  }
  const bridge = graph('bridgeCandidate.ts');
  expect(Array.from(bridge.files).some(file => file.endsWith('/collaboration/store.ts'))).toBe(false);
  expect(bridge.baselineImports.find(edge => edge.source.endsWith('/collaboration/bridgeCandidate.ts'))?.names).toContain('recordAcceptance');
  const store = graph('store.ts');
  expect(store.baselineImports).toHaveLength(2);
  expect(store.baselineImports).toEqual(expect.arrayContaining([
    { source: expect.stringMatching(/\/engagement\/packages\/projection\.ts$/), names: ['verifyBaseline'] },
    { source: expect.stringMatching(/\/engagement\/authoring\.ts$/), names: ['verifyBaseline'] },
  ]));
});
