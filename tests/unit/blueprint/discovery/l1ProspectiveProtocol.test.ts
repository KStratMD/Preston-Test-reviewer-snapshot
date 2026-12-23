import { contentDigest } from '../../../../src/blueprint/discovery/canonical';
import { clone, draftFixture, H, rebindScopeFixture, refFixture, scopeFixture } from './l1ProspectiveFixtures';
import * as p from '../../../../src/blueprint/discovery/l1ProspectiveProtocol';
import { ComparisonRefusal, parseScope, presentationMapSha256For } from '../../../../src/blueprint/discovery/l1ComparisonProtocol';

function scopeWithRepeatedPassage(passageId: string, includeSecondSource: boolean) {
  const raw = scopeFixture();
  const [packet] = raw.packets;
  const [original] = packet.sources;
  const repeated = original.passages.filter(passage => passage.passageId === passageId);
  packet.sources.push({ ...original, sourceId: 's02', passages: repeated });
  if (includeSecondSource) raw.briefs[0].eligibleSourceIds.push('s02');
  return rebindScopeFixture(raw);
}

it('does not admit comparison and prospective scopes interchangeably', () => {
  const comparison = {
    format: 'blueprint-l1-comparison-fixture-scope',
    schemaVersion: 1,
    corpus: { packets: [{ packetId: 'p01', families: [{ familyId: 'f01', pairIds: ['f01-pair-1'] }] }] },
    arms: ['manual_screen', 'llm_screen'],
    presentationArms: ['llm_screen'],
    orderSeedSha256: H,
    roles: { operator: 'M1', reviewers: ['R1', 'R2'] },
    rubricSha256: H,
    presentationMapSha256: H,
    timingSchemaVersion: 1,
    preregistrationSha256: null,
  };
  comparison.presentationMapSha256 = presentationMapSha256For(comparison);
  expect(parseScope(comparison).scope.format).toBe(comparison.format);
  const prospective = scopeFixture();
  expect(p.validateProspectiveFixtureScopeV1(prospective).format).toBe(prospective.format);
  expect(() => p.validateProspectiveFixtureScopeV1(comparison)).toThrow('invalid_input');
  expect(() => parseScope(prospective)).toThrow(ComparisonRefusal);
});

it('refuses accessor-bearing scopes and refs without evaluating those accessors', () => {
  const trap = jest.fn(() => { throw new Error('caller property read'); });
  const scope = scopeFixture();
  const admitted = p.validateProspectiveFixtureScopeV1(scope);
  Object.defineProperty(scope, 'format', { enumerable: true, get: trap });
  const ref = Object.defineProperty(refFixture(), 'passageId', { enumerable: true, get: trap });
  expect(() => p.validateProspectiveFixtureScopeV1(scope)).toThrow('noncanonical_input');
  expect(() => p.validateFamilySourceRefV1(admitted, 'family-01', ref)).toThrow('noncanonical_input');
  expect(trap).not.toHaveBeenCalled();
});

describe('prospective exact fixture scope and family boundaries', () => {
  test('retains exact 12/38/120 membership and never grants start authority', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture());
    expect(s.families).toHaveLength(38);
    expect(s.families.flatMap(f => f.pairIds)).toHaveLength(120);
    expect(s).toMatchObject({ qualityEvidence: 'contract_only', startAuthority: 'no_start' });
    expect(Object.isFrozen(s.families[0])).toBe(true);
    expect(() => p.requireProspectiveFixtureScopeV1(clone(s))).toThrow('unverified_scope');
  });
  test.each(['families', 'packets', 'briefs', 'cueApprovals'] as const)('refuses missing %s rather than shrinking denominators', key => {
    const raw = scopeFixture(); raw[key].pop();
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow();
  });
  test('refuses changed frozen development tuple and a seventh new fixed pair', () => {
    const raw = scopeFixture(); raw.developmentTuple.keySha256 = H;
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow('development_tuple');
    const overflow = scopeFixture(); overflow.families[26].pairIds.push('overflow-a', 'overflow-b', 'overflow-c');
    expect(() => p.validateProspectiveFixtureScopeV1(overflow)).toThrow();
  });
  test('refuses duplicate pair IDs across families and split/source-map drift', () => {
    const raw = scopeFixture(); raw.families[1].pairIds[0] = raw.families[0].pairIds[0];
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow('duplicate_id');
    const wrong = scopeFixture(); wrong.briefs[0].eligiblePassageIds = ['absent'];
    wrong.cueApprovals[0].briefSha256 = contentDigest(wrong.briefs[0]);
    expect(() => p.validateProspectiveFixtureScopeV1(wrong)).toThrow('source_scope');
  });
  test('refuses an unsealed cue decision and unknown answer-bearing properties', () => {
    const raw = scopeFixture(); raw.cueApprovals[0].briefSha256 = H;
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow('cue_approval');
    expect(() => p.validateProspectiveFixtureScopeV1({ ...scopeFixture(), expectedAnswers: 'CANARY' })).toThrow();
  });
  test('refuses a cue timestamp which normalizes to a different calendar day', () => {
    const raw = scopeFixture();
    raw.cueApprovals[0].sealedAtUtc = '2026-02-31T01:00:00.000Z';
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow('invalid_input');
  });
  test('anchor/context must resolve within the exact selected family scope', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture());
    expect(() => p.validateFamilySourceRefV1(s, 'family-01', refFixture())).not.toThrow();
    expect(() => p.validateFamilySourceRefV1(s, 'family-01', refFixture('p-4'))).toThrow('source_scope');
    expect(() => p.validateFamilySourceRefV1(s, 'family-01', { ...refFixture(), contextPassageIds: ['p-4'] })).toThrow('source_scope');
    expect(() => p.validateFamilySourceRefV1(s, 'family-01', { ...refFixture(), anchor: { kind: 'text', start: 0, end: 18 } })).toThrow('anchor_binding');
  });
  test.each(['p-1', 'p-3'])('refuses ambiguous declared passage %s across eligible sources', passageId => {
    const raw = scopeWithRepeatedPassage(passageId, true);
    expect(() => p.validateProspectiveFixtureScopeV1(raw)).toThrow('source_scope');
  });
  test('permits repeated IDs outside a family’s eligible sources', () => {
    const scope = p.validateProspectiveFixtureScopeV1(scopeWithRepeatedPassage('p-1', false));
    expect(p.validateFamilySourceRefV1(scope, 'family-01', refFixture('p-1'))).toEqual(refFixture('p-1'));
    expect(() => p.validateFamilySourceRefV1(scope, 'family-01', {
      ...refFixture('p-1'), sourceId: 's02',
    })).toThrow('source_scope');
  });
  test('permits a context-only passage as context and refuses it as the primary', () => {
    const raw = scopeFixture();
    raw.packets[0].sources[0].passages[0].contextPassageIds = ['p-3'];
    const scope = p.validateProspectiveFixtureScopeV1(rebindScopeFixture(raw));
    const primary = { ...refFixture('p-1'), contextPassageIds: ['p-3'] };
    expect(p.validateFamilySourceRefV1(scope, 'family-01', primary)).toEqual(primary);
    expect(() => p.validateFamilySourceRefV1(scope, 'family-01', refFixture('p-3'))).toThrow('source_scope');
  });
});

describe('deterministic anonymous schedule and manual rendering', () => {
  test('each reviewer receives all six holdout permutations and development precedes holdout', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture()), schedule = p.buildBlindScheduleV1(s, H);
    expect(schedule.rows).toHaveLength(38);
    for (const reviewer of ['r1', 'r2']) {
      const rows = schedule.rows.filter(r => r.reviewer === reviewer);
      expect(rows.filter(r => r.split === 'development')).toHaveLength(13);
      const held = rows.filter(r => r.split === 'holdout');
      expect(held).toHaveLength(6); expect(new Set(held.map(r => r.armOrder.join(','))).size).toBe(6);
      expect(rows.slice(0, 13).every(r => r.split === 'development')).toBe(true);
    }
    expect(p.buildBlindScheduleV1(s, H)).toEqual(schedule);
    expect(() => p.buildBlindScheduleV1(s, 'bad-seed')).toThrow();
    expect(() => p.requireBlindScheduleV1(clone(schedule))).toThrow('unverified_schedule');
  });
  test('every sorted family pair goes first to r1 then to r2', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture()), schedule = p.buildBlindScheduleV1(s, H);
    const ordered = s.families.filter(f => f.packetId.startsWith('packet-') && Number(f.packetId.split('-')[1]) <= 8)
      .map(f => ({ id: f.familyId, key: contentDigest({ seedSha256: H, split: 'development', familyId: f.familyId }) }))
      .sort((a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id));
    expect(ordered.map((f, i) => schedule.rows.find(r => r.familyId === f.id)?.reviewer)).toEqual(ordered.map((_, i) => i % 2 ? 'r2' : 'r1'));
  });
  test('blind projection preserves text/handling/refs while removing screen-origin canaries', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture());
    const raw = draftFixture(contentDigest(s), contentDigest(s.briefs[0]), s.sourceBindingSha256);
    const draft = p.validateManualDiscoveryDraftV1(raw, s);
    const view = p.buildBlindCorrectionViewV1(draft, 'anonymous-family-1');
    expect(view.records[0]).toMatchObject({ text: raw.records[0].text, handling: 'assertion', sourceRefs: raw.records[0].sourceRefs });
    expect(view.records[0].recordId).toBe('anonymous-1');
    expect(view).toMatchObject({ qualityEvidence: 'contract_only', startAuthority: 'no_start' });
    expect(JSON.stringify(view)).not.toMatch(/family-01|formSha256|sourceBindingSha256/);
    expect(() => p.validateManualDiscoveryDraftV1({ ...raw, model: 'SCREEN_ORIGIN_CANARY' }, s)).toThrow();
    expect(() => p.validateManualDiscoveryDraftV1({ ...raw, records: [{ ...raw.records[0], labels: ['supports_text'] }] }, s)).toThrow();
  });
  test('bounded correction records are not silently truncated or normalized', () => {
    const s = p.validateProspectiveFixtureScopeV1(scopeFixture());
    const raw = draftFixture(contentDigest(s), contentDigest(s.briefs[0]), s.sourceBindingSha256);
    raw.records = Array.from({ length: 65 }, (_, i) => ({ ...raw.records[0], recordId: `record-${i}` }));
    expect(() => p.validateManualDiscoveryDraftV1(raw, s)).toThrow();
  });
});
