import { contentDigest } from '../../../../src/blueprint/discovery/canonical';

// Newly constructed test data only; never read a real case, response or key.
export const H = 'a'.repeat(64);
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export function scopeFixture() {
  const packets = Array.from({ length: 12 }, (_, i) => ({
    packetId: `packet-${i + 1}`, split: i < 8 ? 'development' as const : 'holdout' as const,
    sources: [{ sourceId: 's01', originalSha256: H, extractionSha256: H,
      passages: Array.from({ length: 6 }, (_, j) => ({ passageId: `p-${j + 1}`,
        anchor: { kind: 'text' as const, start: j * 20, end: j * 20 + 19 },
        text: `Constructed source ${j + 1}`, contextPassageIds: [] as string[] })) }],
  }));
  const families = Array.from({ length: 38 }, (_, i) => {
    const count = i < 26 ? (i === 0 ? 7 : i <= 23 ? 3 : 2) : (i < 30 ? 4 : 3);
    const packet = i < 26 ? packets[i % 8] : packets[8 + (i - 26) % 4];
    return { familyId: `family-${String(i + 1).padStart(2, '0')}`, packetId: packet.packetId,
      pairIds: Array.from({ length: count }, (_, j) => `pair-${i + 1}-${j + 1}`) };
  });
  const sourceBindingSha256 = contentDigest(packets);
  const briefs = families.map(f => ({ schemaVersion: 1 as const, familyId: f.familyId, packetId: f.packetId,
    briefText: 'Inspect the constructed business question using the listed originals.',
    eligibleSourceIds: ['s01'], eligiblePassageIds: ['p-1', 'p-2'], contextPassageIds: ['p-3'], sourceBindingSha256 }));
  const cueApprovals = briefs.map(b => ({ familyId: b.familyId, briefSha256: contentDigest(b),
    sourceBindingSha256, reviewerSessionId: 'fixture-source-reviewer', decision: 'accepted' as const,
    sealedAtUtc: '2026-10-03T01:00:00.000Z' }));
  return { format: 'blueprint-l1-prospective-fixture-scope' as const, schemaVersion: 1 as const,
    qualityEvidence: 'contract_only' as const, startAuthority: 'no_start' as const,
    packets, families, briefs, cueApprovals, sourceBindingSha256,
    developmentTuple: { admissionSha256: '77dab111e38779d5764e2057a7335fae2204bca38c53638410fa940776e37aa2',
      evaluationSha256: '3c1e08a70f3b73f1bf7044f0132390ef19ac7ae0e190fc9f55b458ae4dfe91bc',
      keySha256: '2ab998ae062d2261e17b026f1186d06dcf9a67a79f601bf70760d47bf0edd0ec' } };
}
export function refFixture(passageId = 'p-1') {
  const index = Number(passageId.split('-')[1]) - 1;
  return { sourceId: 's01', originalSha256: H, extractionSha256: H, passageId,
    anchor: { kind: 'text' as const, start: index * 20, end: index * 20 + 19 }, contextPassageIds: [] as string[] };
}

export function rebindScopeFixture(scope: ReturnType<typeof scopeFixture>): ReturnType<typeof scopeFixture> {
  const sourceBindingSha256 = contentDigest(scope.packets);
  const briefs = scope.briefs.map(brief => ({ ...brief, sourceBindingSha256 }));
  const cueApprovals = scope.cueApprovals.map(cue => ({
    ...cue, briefSha256: contentDigest(briefs.find(brief => brief.familyId === cue.familyId)), sourceBindingSha256,
  }));
  return { ...scope, briefs, cueApprovals, sourceBindingSha256 };
}

export function draftFixture(scopeSha256: string, briefSha256: string, sourceBindingSha256: string) {
  return { schemaVersion: 1 as const, scopeSha256, familyId: 'family-01', briefSha256, sourceBindingSha256,
    formSha256: H, records: [{ recordId: 'record-1', text: 'Literal constructed statement.', handling: 'assertion' as const,
      sourceRefs: [refFixture()] }], conflicts: [] as { text: string; sourceRefs: ReturnType<typeof refFixture>[] }[],
    gaps: [] as { text: string; sourceRefs: ReturnType<typeof refFixture>[] }[] };
}
