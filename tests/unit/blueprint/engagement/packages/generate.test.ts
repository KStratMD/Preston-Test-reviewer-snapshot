import { createHash } from 'node:crypto';
import { generatePackage, snapshotDocument, verifyPackage, PACKAGE_ARTIFACTS } from '../../../../../src/blueprint/engagement/packages/generate';
import { projectToV1 } from '../../../../../src/blueprint/engagement/interchange/v1Projection';
import { importRawV1 } from '../../../../../src/blueprint/engagement/interchange/v1Import';
import { applyEdit } from '../../../../../src/blueprint/engagement/authoring';
import { recordAcceptance } from '../../../../../src/blueprint/engagement/baselines';
import { projectBaseline, audienceProjectionDigest } from '../../../../../src/blueprint/engagement/packages/projection';
import { deriveReadiness, mappingDesignDigest, type TechnicalCheckResult } from '../../../../../src/blueprint/engagement/readiness';
import { hex, T0 } from '../fixtures';
import { freeze } from '../freeze';
import { sentinelEngagement } from './sentinels';
import { fixture } from '../../helpers';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { SENTINELS, sentinelV1 } from './sentinels';
import { contentHash } from '../../../../../src/blueprint/v1ContentHash';

const build = () => freeze(sentinelEngagement(), { newId: p => `${p}_${hex(700)}`, now: () => T0 });
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

it.each(['superseded', 'revoked'] as const)('packages a %s decision as internal history, not a current external decision', state => {
  const doc = sentinelEngagement(); const prior = doc.decisions[0];
  if (state === 'superseded') {
    prior.supersededById = 'dec_00000099';
    doc.decisions.push({ id: 'dec_00000099', status: 'active', shareable: false, statement: 'PRIVATE replacement decision', rationale: 'PRIVATE rationale', responsibleRole: 'lead', decidedAt: T0 });
  } else prior.revokedReason = 'PRIVATE withdrawal reason';
  const frozen = freeze(doc, { newId: p => `${p}_${hex(850)}`, now: () => T0 });
  const opts = { generatedAt: T0, packageId: 'pkg_00000001' };
  const external = generatePackage(frozen.document, frozen.baseline.id, 'external_review', opts);
  const internal = generatePackage(frozen.document, frozen.baseline.id, 'internal_full', opts);
  expect(external.model.decisions).toEqual([]);
  expect(JSON.stringify(external)).not.toContain(prior.statement);
  expect(JSON.stringify(external)).not.toContain('PRIVATE');
  expect(internal.artifacts['scope-proposal.md']).toContain(prior.statement);
  expect(internal.artifacts['scope-proposal.md']).toContain(`| ${state} |`);
  expect(internal.artifacts['index.html']).toContain(`<td>${state}</td>`);
  expect(verifyPackage(external.artifacts, 'external_review').ok).toBe(true);
  expect(verifyPackage(internal.artifacts, 'internal_full').ok).toBe(true);
});

it('generates five artifacts whose byte checksums change with generation time while the audience digest does not', () => {
  const { document, baseline } = build();
  const first = generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_' + hex(1) });
  const later = generatePackage(document, baseline.id, 'external_review', { generatedAt: '2027-01-01T00:00:00.000Z', packageId: 'pkg_' + hex(2) });
  expect(Object.keys(first.artifacts).sort()).toEqual([...PACKAGE_ARTIFACTS].sort());
  expect(first.manifest.audienceProjectionDigest.value).toBe(later.manifest.audienceProjectionDigest.value);
  expect(first.manifest.artifactChecksums.find(a => a.name === 'discovery.md')?.sha256).toBe(sha(first.artifacts['discovery.md']));
  expect(first.manifest.artifactChecksums.map(a => a.name).sort()).toEqual(['discovery.md', 'index.html', 'scope-proposal.md', 'technical-handoff.md']); // manifest excluded from its own checksums
  for (const name of ['discovery.md', 'scope-proposal.md', 'technical-handoff.md', 'index.html', 'package-manifest.json'] as const) expect(first.artifacts[name]).not.toBe(later.artifacts[name]); // generation time is in every artifact
  expect(first.manifest.artifactChecksums.map(a => a.sha256)).not.toEqual(later.manifest.artifactChecksums.map(a => a.sha256));
  expect(first.artifacts['discovery.md'].replace(T0, 'X')).toBe(later.artifacts['discovery.md'].replace('2027-01-01T00:00:00.000Z', 'X')); // only the generation time differs
  expect(first.manifest).toMatchObject({ manifestVersion: 1, audience: 'external_review', baselineRef: baseline.externalRef, generatorVersion: 1, templateVersion: 1, projectionVersion: 1, generatedAt: T0 });
  expect(first.manifest.audienceProjectionDigest.covers).toContain('excludes generation time');
  expect(JSON.stringify(first.manifest)).not.toContain(baseline.digest);
  expect(generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_' + hex(1) }).artifacts).toEqual(first.artifacts); // deterministic with fixed inputs
});
it('internal packages disclose snapshot-derived master, projection and readiness evidence with distinct coverage descriptions', () => {
  const { document, baseline } = build();
  const pkg = generatePackage(document, baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(3) });
  expect(pkg.manifest.masterBaselineDigest).toEqual({ value: baseline.digest, covers: expect.stringContaining('covered engagement content') });
  expect(pkg.manifest.v1ProjectionDigest).toBeUndefined(); expect(pkg.manifest.v1ProjectionUnavailable).toEqual(expect.arrayContaining([expect.stringContaining('metadata.id')])); // the authored fixture cannot project; the limitation is stated, never invented
  expect(pkg.manifest.readinessSummary).toMatchObject({ business_review_ready: 'blocked', platform_preparation: 'unavailable', evidence: 'derived from this frozen baseline; synthetic test results count only when their design digest matches the snapshot' });
});
it('an older baseline package never attests to the newer working draft (Codex R15)', async () => {
  let n = 710; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const imported = await importRawV1(JSON.stringify(fixture()), deps); if (imported.ok === false) throw new Error(imported.errors.join('; '));
  const mappingId = imported.document.technical.mappings[0].id;
  const selected = applyEdit(imported.document, imported.document.revision.number, { op: 'update_record', type: 'mapping', id: mappingId, patch: { selectedForDelivery: true } }, deps); if (selected.ok === false) throw new Error(selected.message);
  const base = freeze(selected.document, deps); const oldHash = projectToV1(base.document); if (oldHash.ok === false) throw new Error('projection');
  const edited = applyEdit(base.document, base.document.revision.number, { op: 'update_record', type: 'mapping', id: mappingId, patch: { fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: false }] } }, deps); if (edited.ok === false) throw new Error(edited.message);
  const newHash = projectToV1(edited.document); if (newHash.ok === false) throw new Error('projection'); expect(newHash.hash).not.toBe(oldHash.hash);
  const staleCheck: Record<string, TechnicalCheckResult> = { [mappingId]: { ok: true, issues: [], goldenPassed: 2, goldenTotal: 2, coveredDesignDigest: mappingDesignDigest(edited.document.technical.mappings[0]) } }; // passes for the DRAFT design, not the frozen one
  const pkg = generatePackage(edited.document, base.baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(5), technicalChecks: staleCheck });
  expect(pkg.manifest.v1ProjectionDigest?.value).toBe(oldHash.hash); // the frozen snapshot's projection, not the draft's
  for (const field of ['securityRequirements', 'rules', 'operatingNotes', 'implementationNotes', 'notApplicable', 'importDispositions']) expect(pkg.manifest.outsideV1Contract).toContain(`technical.${field}`);
  expect(pkg.artifacts['technical-handoff.md']).toContain('| name | externalId | direct | true |'); // frozen content (isRequired true), not the edited row
  const snapshotCodes = deriveReadiness(snapshotDocument(edited.document, base.baseline), { technicalChecks: staleCheck }).stages.technical_handoff_ready.findings.map(f => f.code);
  expect(snapshotCodes).toContain('synthetic_tests_stale'); expect(snapshotCodes).not.toContain('synthetic_tests_failed'); // the draft's passing result is not evidence for the frozen design
  expect(pkg.manifest.readinessSummary?.technical_handoff_ready).toBe('blocked');
  const fresh = { [mappingId]: { ...staleCheck[mappingId], coveredDesignDigest: mappingDesignDigest(base.document.technical.mappings[0]) } };
  expect(deriveReadiness(snapshotDocument(edited.document, base.baseline), { technicalChecks: fresh }).stages.technical_handoff_ready.findings.map(f => f.code)).not.toContain('synthetic_tests_stale'); // matching evidence is retained
});
it('each exported baseline reports only its own acceptance context (Codex R22)', () => {
  let n = 720; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const doc = sentinelEngagement(); doc.discovery.contradictions[0].state = 'resolved';
  const a = freeze(doc, deps); const digestA = audienceProjectionDigest(projectBaseline(a.baseline, 'external_review'));
  const accepted = recordAcceptance(a.document, { baselineId: a.baseline.id, audience: 'external_review', audienceDigest: digestA, actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted', conditions: [] }, deps); if (accepted.ok === false) throw new Error(accepted.message);
  const edited = applyEdit(accepted.document, accepted.document.revision.number, { op: 'set_context', patch: { purpose: 'scope changed after acceptance' } }, deps); if (edited.ok === false) throw new Error(edited.message);
  const b = freeze(edited.document, deps); const current = b.document;
  const pkgA = generatePackage(current, a.baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(6) });
  const pkgB = generatePackage(current, b.baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(7) });
  expect(pkgA.manifest.masterBaselineDigest?.value).toBe(a.baseline.digest); expect(pkgA.manifest.readinessSummary?.scope_acceptance_recorded).toBe('met'); // A: its own recorded acceptance, content unchanged since A
  expect(pkgB.manifest.masterBaselineDigest?.value).toBe(b.baseline.digest); expect(pkgB.manifest.readinessSummary?.scope_acceptance_recorded).toBe('blocked'); // B: no acceptance was ever recorded for B
  expect(pkgA.artifacts['discovery.md']).not.toContain('scope changed after acceptance'); expect(pkgB.artifacts['discovery.md']).toContain('scope changed after acceptance');
});
it('leaks no sentinel into any external byte, file name, manifest or diagnostic', () => {
  const built = build(); const { baseline } = built;
  // Plant the history sentinel in recorded acceptance history (actor, source and a condition), so the history assertion below is not vacuous.
  const accepted = recordAcceptance(built.document, { baselineId: baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'PRIVATE-HISTORY-SENTINEL', sourceRef: 'PRIVATE-HISTORY-SENTINEL', disposition: 'accepted_with_conditions', conditions: [{ statement: 'PRIVATE-HISTORY-SENTINEL condition' }] }, { newId: p => `${p}_${hex(701)}`, now: () => T0 });
  if (accepted.ok === false) throw new Error(accepted.message); const document = accepted.document;
  expect(JSON.stringify(document.history)).toContain('PRIVATE-HISTORY-SENTINEL');
  const pkg = generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_' + hex(4) });
  const everything = Object.entries(pkg.artifacts).map(([name, bytes]) => name + bytes).join('\n') + JSON.stringify(pkg.manifest) + JSON.stringify(pkg.model);
  for (const s of ['PRIVATE-NOTE-SENTINEL', 'PRIVATE-PRICE-SENTINEL', 'PRIVATE-URL-SENTINEL', 'PRIVATE-REF-SENTINEL', 'PRIVATE-HISTORY-SENTINEL', 'PRIVATE-V1-SENTINEL', document.engagementId, baseline.id, baseline.digest]) expect(everything).not.toContain(s);
  expect(everything).not.toMatch(/\b(req|del|dec|ac|inc|exc|out|bl|resp|q|ev)_[0-9a-f]{8}\b/);
  expect(pkg.manifest.readinessSummary).toBeUndefined(); expect(pkg.manifest.v1ProjectionUnavailable).toBeUndefined(); // internal diagnostics are not copied outward
  expect(pkg.manifest.gapSummary).toEqual(pkg.model.gaps);
  expect(pkg.artifacts['index.html']).not.toMatch(/<script|href=|src=/);
});
it('refuses an unknown baseline and never mutates the document', () => {
  const { document, baseline } = build(); const before = JSON.stringify(document);
  expect(() => generatePackage(document, 'bl_ffffffff', 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(5) })).toThrow('baseline bl_ffffffff not found');
  generatePackage(document, baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_' + hex(5) });
  expect(JSON.stringify(document)).toBe(before);
});

const options = { generatedAt: T0, packageId: 'pkg_00000001' };
const externalRefusal = (run: () => unknown) => {
  expect(run).toThrow('The review package cannot be generated from these inputs.');
  try { run(); } catch (error) { for (const sentinel of Object.values(SENTINELS)) expect(String(error) + JSON.stringify(error)).not.toContain(sentinel); }
};
it('P-P2B-3: package manifest and scope links are sound', () => {
  const { document, baseline } = build(); const pkg = generatePackage(document, baseline.id, 'external_review', options);
  for (const checksum of pkg.manifest.artifactChecksums) expect(pkg.artifacts[checksum.name]).toBeDefined();
  const aliases = new Set([...pkg.model.requirements, ...pkg.model.inclusions, ...pkg.model.deliverables].map(r => r.ref));
  expect(pkg.model.links.length).toBeGreaterThan(0);
  for (const link of pkg.model.links) { expect(aliases.has(link.from)).toBe(true); expect(aliases.has(link.to)).toBe(true); }
  expect(verifyPackage(pkg.artifacts, 'external_review')).toEqual({ ok: true, errors: [] });
  const missing = structuredClone(document);
  const content = missing.history.baselines[0].coveredContent as { delivery: { deliverables: { id: string }[] } };
  content.delivery.deliverables[0].id = 'del_ffffffff'; missing.history.baselines[0].digest = digestCanonical(content);
  externalRefusal(() => generatePackage(missing, baseline.id, 'external_review', options));
});
it('P-P2B-6: package invariants and CLI remain stable', () => {
  const { document, baseline } = build(); const pkg = generatePackage(document, baseline.id, 'external_review', options);
  for (const record of pkg.manifest.artifactChecksums) expect(record.bytes).toBe(Buffer.byteLength(pkg.artifacts[record.name], 'utf8'));
  expect(verifyPackage(pkg.artifacts, 'external_review').ok).toBe(true);
  expect(verifyPackage(pkg.artifacts, 'internal_full').ok).toBe(false);
  for (const artifact of PACKAGE_ARTIFACTS) {
    const edited = { ...pkg.artifacts, [artifact]: pkg.artifacts[artifact] + 'modified' };
    expect(verifyPackage(edited, 'external_review').ok).toBe(false);
    const absent: Partial<typeof pkg.artifacts> = { ...pkg.artifacts }; delete absent[artifact];
    expect(verifyPackage(absent as typeof pkg.artifacts, 'external_review').ok).toBe(false);
  }
  expect(verifyPackage({ ...pkg.artifacts, 'extra.md': 'extra' }, 'external_review').ok).toBe(false);
  for (const alter of [
    (m: typeof pkg.manifest) => { m.artifactChecksums[0].sha256 = '0'.repeat(64); },
    (m: typeof pkg.manifest) => { m.artifactChecksums[0].bytes++; },
    (m: typeof pkg.manifest) => { m.artifactChecksums.pop(); },
    (m: typeof pkg.manifest) => { m.artifactChecksums.push({ ...m.artifactChecksums[0] }); },
    (m: typeof pkg.manifest) => { m.audience = 'internal_full'; },
  ]) {
    const manifest = structuredClone(pkg.manifest); alter(manifest);
    expect(verifyPackage({ ...pkg.artifacts, 'package-manifest.json': JSON.stringify(manifest) }, 'external_review').ok).toBe(false);
  }
  const internal = generatePackage(document, baseline.id, 'internal_full', options);
  expect(verifyPackage(internal.artifacts, 'internal_full')).toEqual({ ok: true, errors: [] });
});
it('verifies all sibling baselines before building bytes, regardless of the selected audience', () => {
  const first = build();
  const next = freeze(first.document, { newId: p => `${p}_${hex(702)}`, now: () => T0 });
  for (const corrupt of [
    (d: typeof next.document) => { (d.history.baselines[1].coveredContent as { context: { title: string } }).context.title = SENTINELS.notes; },
    (d: typeof next.document) => { d.history.baselines[1].profile = 'business_only'; },
  ]) {
    const changed = structuredClone(next.document); corrupt(changed);
    externalRefusal(() => generatePackage(changed, first.baseline.id, 'external_review', options));
    expect(() => generatePackage(changed, first.baseline.id, 'internal_full', options)).toThrow();
  }
});
it('verifies attachment associations and every current original before bytes or snapshot filtering', async () => {
  let n = 750; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const imported = await importRawV1(JSON.stringify(fixture()), deps); if (!imported.ok) throw new Error(imported.errors.join('; '));
  const frozen = freeze(imported.document, deps);
  for (const corrupt of [
    (d: typeof frozen.document) => { d.attachments = []; },
    (d: typeof frozen.document) => { d.attachments.push(structuredClone(d.attachments[0])); },
    (d: typeof frozen.document) => { d.attachments[0].findings.push(SENTINELS.notes); },
    (d: typeof frozen.document) => { const a = d.attachments[0]; const body = a.document as Parameters<typeof contentHash>[0]; body.metadata.name = 'changed original'; a.sha256 = contentHash(body); },
    (d: typeof frozen.document) => { Object.assign(d.attachments[0], { kind: 'changed_kind' }); },
    (d: typeof frozen.document) => { const b = d.history.baselines[0]; const c = b.coveredContent as { attachmentDigests: unknown[] }; c.attachmentDigests.push(structuredClone(c.attachmentDigests[0])); b.digest = digestCanonical(c); },
    (d: typeof frozen.document) => { d.attachments.push({ ...structuredClone(d.attachments[0]), id: 'att_ffffffff', sha256: '0'.repeat(64) }); },
  ]) {
    const changed = structuredClone(frozen.document); corrupt(changed); const before = JSON.stringify(changed);
    externalRefusal(() => generatePackage(changed, frozen.baseline.id, 'external_review', options));
    expect(JSON.stringify(changed)).toBe(before);
  }
  const duplicate = structuredClone(frozen.document); duplicate.attachments.push(structuredClone(duplicate.attachments[0]));
  expect(() => snapshotDocument(duplicate, duplicate.history.baselines[0])).toThrow();
  const twice = freeze(frozen.document, deps); const sibling = structuredClone(twice.document);
  const c = sibling.history.baselines[1].coveredContent as { attachmentDigests: { sha256: string }[] };
  c.attachmentDigests[0].sha256 = '0'.repeat(64); sibling.history.baselines[1].digest = digestCanonical(c);
  externalRefusal(() => generatePackage(sibling, frozen.baseline.id, 'external_review', options));
  const draftIdentity = structuredClone(frozen.document); draftIdentity.engagementId = 'eng_ffffffff';
  expect(snapshotDocument(draftIdentity, draftIdentity.history.baselines[0]).engagementId).toBe(imported.document.engagementId);
});
it('validates audience and generation options without exposing internal identity or diagnostics', () => {
  const { document, baseline } = build();
  externalRefusal(() => generatePackage(document, SENTINELS.notes, 'external_review', options));
  externalRefusal(() => generatePackage(document, baseline.id, SENTINELS.notes as 'external_review', options));
  for (const opts of [{ ...options, packageId: SENTINELS.notes }, { ...options, generatedAt: SENTINELS.url }, { ...options, generatedAt: '2026-02-31T00:00:00.000Z' }]) externalRefusal(() => generatePackage(document, baseline.id, 'external_review', opts));
});
it('keeps imported metadata sentinels out of every external byte, name, manifest and refusal', async () => {
  let n = 780; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const imported = await importRawV1(JSON.stringify(sentinelV1()), deps); if (!imported.ok) throw new Error(imported.errors.join('; '));
  const frozen = freeze(imported.document, deps);
  const pkg = generatePackage(frozen.document, frozen.baseline.id, 'external_review', options);
  const bytes = JSON.stringify(pkg);
  for (const sentinel of Object.values(SENTINELS)) expect(bytes).not.toContain(sentinel);
  expect(verifyPackage(pkg.artifacts, 'external_review').ok).toBe(true);
  const altered = structuredClone(frozen.document); altered.attachments[0].findings.push(SENTINELS.notes);
  externalRefusal(() => generatePackage(altered, frozen.baseline.id, 'external_review', options));
});

it.each(['external_review', 'internal_full'] as const)('renders fixed training notice before checksumming for %s', audience => {
  const { document, baseline } = build(); const opts = { generatedAt: T0, packageId: 'pkg_00000320' };
  const ordinary = generatePackage(document, baseline.id, audience, opts);
  const trained = generatePackage(document, baseline.id, audience, { ...opts, training: true } as typeof opts);
  const notice = 'Synthetic practice \u2014 not customer acceptance or runtime authority';
  for (const name of ['discovery.md', 'scope-proposal.md', 'technical-handoff.md'] as const) {
    expect(trained.artifacts[name]).toMatch(/^# [^\n]+\n\n> Synthetic practice/);
    expect(trained.artifacts[name].split(notice)).toHaveLength(2);
  }
  expect(trained.artifacts['index.html'].split(notice)).toHaveLength(4);
  for (const item of trained.manifest.artifactChecksums) {
    expect(item.sha256).toBe(sha(trained.artifacts[item.name]));
    expect(item.bytes).toBe(Buffer.byteLength(trained.artifacts[item.name], 'utf8'));
  }
  expect(verifyPackage(trained.artifacts, audience).ok).toBe(true);
  const {artifactChecksums: _a, ...a} = trained.manifest; const {artifactChecksums: _b, ...b} = ordinary.manifest;
  expect(a).toEqual(b);
  if (audience === 'external_review') for (const sentinel of Object.values(SENTINELS)) expect(JSON.stringify(trained)).not.toContain(sentinel);
});


// SHA-256 of exact bytes produced by git show 2dfb35cc99:src/blueprint/engagement/packages/generate.ts.
it('ordinary artifacts retain base bytes with absent or false training', () => {
 const built = build(); const document = structuredClone(built.document); const baseline = document.history.baselines[0]; baseline.externalRef = 'x-000000000123';
 const expected = {
  external_review: ['1e0b005c411df3f0150617f24cdda45725e3ffe91b7fab4bf543c94875ae6e93','86019c6069e17e44a2dbdd582776ab4b1e33d127a102eec89c87b272e8d21b72','4e65b5e1d93e07db8ef624626482bfa162ed0702270c1cbdc3091725c368c401','bf0fa7b1c74a393c28b3ace5243e4b9d9833850c5288fc2a680e86d9e9d35d98','c18b7cea57c89f2cddbfba4034a8192380653c9b059158428d0b096d32ab71c8'],
  internal_full: ['d54e460e453ebd3173a891f8a57e186797dfef03976d02a290f71b63eb420b11','f39ea63a2412af09c0defd71a2970a35741954051b076fa7aa0614a64e61409b','3811eb3b136ea76db8d0d74492a374b803237dc66c0c4ea1c848f7d98ef42a73','40af48d5b8041ad942a8acde75dea20dffab4ecad4f6da942b5278fc19869379','e80c94aadc76d73f69f6e1b55715a5f1b8607765eb4b7a01418da02659aa25b4'],
 };
 for (const audience of ['external_review','internal_full'] as const) for (const training of [undefined,false]) {
  const pkg = generatePackage(document, baseline.id, audience, {generatedAt:T0, packageId:'pkg_00000320', ...(training === false ? {training} : {})});
  expect(PACKAGE_ARTIFACTS.map(name => sha(pkg.artifacts[name]))).toEqual(expected[audience]);
 }
});
