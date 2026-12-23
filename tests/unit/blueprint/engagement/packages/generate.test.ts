import { createHash } from 'node:crypto';
import { generatePackage, snapshotDocument, verifyPackage, PACKAGE_ARTIFACTS } from '../../../../../src/blueprint/engagement/packages/generate';
import { buildStoredZip, verifyPackageForAcceptance } from '../../../../../src/blueprint/engagement/packages/custody';
import { readBoundedZip } from '../../../../../src/blueprint/discovery/extraction/zipBounds';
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

const WorkbenchView = require('../../../../../src/blueprint/workbench/ui/view.js');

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
  expect(internal.artifacts['index.html'].replace(/<td data-label="[^"<>]*">/g, '<td>')).toContain(`<td>${state}</td>`);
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


// Reviewed language and reference order, with fixed IDs and timestamps.
it('ordinary artifacts retain reviewed bytes with absent or false training', () => {
 const built = build(); const document = structuredClone(built.document); const baseline = document.history.baselines[0]; baseline.externalRef = 'x-000000000123';
 const expected = {
  external_review: ['b9ac1b4c7ffcdd3f0019eb76aec3a9441888594f824f050d5e677f04fc7edcf8','6943dba7265192f3ad0ab4a4e016502918a2d6a65dc977eda35a562d68ec2100','6e4aad6ba3e956f9033b04a935bdb8b82b7c376629479a5a9338f30998cfa0b8','6dd0f3f67ccebdc6b1cbc6cc3e39bbd49a5f2acda6f2546e619267f33751e182','81c2a3c1d0af11e49dab082b44c7d06bd8ea8cc87ad9eec0cd3d8c2863acb7ed'],
  internal_full: ['e7d72c0788e7fe1e8dd7a3503b13d7904e983c25d805f5118d8b951d9062cc10','93b11a1f1eb39508e4b45f1485d589b56cd798450f2b0e89dfd5868c226e22af','7b1220c07767c7d830a1c4c54d2c743f4f1c3b44483fb94ec16b5498e7bbf27d','f654f7a1678ca0cab9cdfe10fef4f7636961d579fec6c3bcb658ef50e414da71','947a8baa2f767b3c353bc9b53e3a3789d9aee4974fc7a6380c2e72202b096cef'],
 };
 for (const audience of ['external_review','internal_full'] as const) for (const training of [undefined,false]) {
  const pkg = generatePackage(document, baseline.id, audience, {generatedAt:T0, packageId:'pkg_00000320', ...(training === false ? {training} : {})});
  expect(PACKAGE_ARTIFACTS.map(name => sha(pkg.artifacts[name]))).toEqual(expected[audience]);
 }
});

describe('package custody ZIP & verification helpers', () => {
  it('buildStoredZip + readBoundedZip round-trips exact package artifact bytes', async () => {
    const { document, baseline } = build();
    const pkg = generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_00000321' });
    const zip = buildStoredZip(pkg.artifacts);
    const extracted = await readBoundedZip(zip, name => (PACKAGE_ARTIFACTS as readonly string[]).includes(name));
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    for (const name of PACKAGE_ARTIFACTS) {
      expect(extracted.parts.get(name)?.toString('utf8')).toBe(pkg.artifacts[name]);
    }
  });

  it('verifyPackageForAcceptance accepts valid ZIP/manifest and rejects audience mismatch or tampering without override', async () => {
    const { document, baseline } = build();
    const extPkg = generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_00000322' });
    const intPkg = generatePackage(document, baseline.id, 'internal_full', { generatedAt: T0, packageId: 'pkg_00000323' });
    const extZip = buildStoredZip(extPkg.artifacts);
    const intZip = buildStoredZip(intPkg.artifacts);

    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: extZip.toString('base64') })).toMatchObject({ ok: true });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'manifest', manifestJson: extPkg.artifacts['package-manifest.json'] })).toMatchObject({ ok: true });

    // Renamed internal ZIP submitted as external_review must fail audience mismatch.
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: intZip.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_audience_mismatch',
    });

    // Edited manifest claiming external_review with internal audienceDigest fails integrity check.
    const editedAudience = { ...JSON.parse(intPkg.artifacts['package-manifest.json']), audience: 'external_review' };
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'manifest', manifestJson: JSON.stringify(editedAudience) })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // Stripped required baselineRef with forged audience also fails schema validation.
    const forgedManifest = { ...editedAudience };
    delete forgedManifest.baselineRef;
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'manifest', manifestJson: JSON.stringify(forgedManifest) })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // Forged ZIP where discovery.md AND package-manifest.json sha256/bytes are recomputed still fails baseline regeneration check.
    const tamperedDiscovery = extPkg.artifacts['discovery.md'] + '\ntampered';
    const extManifestObj = JSON.parse(extPkg.artifacts['package-manifest.json']);
    const forgedZipManifest = {
      ...extManifestObj,
      artifactChecksums: extManifestObj.artifactChecksums.map((entry: { name: string; sha256: string; bytes: number; covers: string }) =>
        entry.name === 'discovery.md'
          ? { ...entry, sha256: sha(tamperedDiscovery), bytes: Buffer.byteLength(tamperedDiscovery, 'utf8') }
          : entry),
    };
    const forgedZipArtifacts = {
      ...extPkg.artifacts,
      'discovery.md': tamperedDiscovery,
      'package-manifest.json': JSON.stringify(forgedZipManifest, null, 2) + '\n',
    };
    expect(verifyPackage(forgedZipArtifacts, 'external_review').ok).toBe(true);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: buildStoredZip(forgedZipArtifacts).toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // Standalone manifest with altered artifactChecksums or gapSummary fails integrity verification.
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'manifest', manifestJson: JSON.stringify(forgedZipManifest) })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', {
      kind: 'manifest',
      manifestJson: JSON.stringify({ ...extManifestObj, gapSummary: ['forged gap'] }),
    })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // ZIP with corrupted LFH CRC32 header fails integrity verification even when stored bytes decompress cleanly.
    const corruptCrcZip = Buffer.from(extZip);
    const lfhCrcOffset = 14;
    corruptCrcZip.writeUInt32LE((corruptCrcZip.readUInt32LE(lfhCrcOffset) ^ 1) >>> 0, lfhCrcOffset);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: corruptCrcZip.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // ZIP with corrupted Central Directory CRC32 header, flag disagreement, or uninspected gap bytes between CD and EOCD fails verification.
    const extEocdOffset = extZip.length - 22;
    const extCdOffset = extZip.readUInt32LE(extEocdOffset + 16);
    const corruptCdCrcZip = Buffer.from(extZip);
    corruptCdCrcZip.writeUInt32LE((corruptCdCrcZip.readUInt32LE(extCdOffset + 16) ^ 1) >>> 0, extCdOffset + 16);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: corruptCdCrcZip.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    const flagMismatchZip = Buffer.from(extZip);
    flagMismatchZip.writeUInt16LE(flagMismatchZip.readUInt16LE(extCdOffset + 8) | 0x0008, extCdOffset + 8);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: flagMismatchZip.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    const gappedZip = Buffer.concat([extZip.subarray(0, extEocdOffset), Buffer.from([0, 0, 0, 0]), extZip.subarray(extEocdOffset)]);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: gappedZip.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // Internal readinessSummary rejects unknown keys, invalid stage statuses, and mismatched frozen baseline stages, and lists ephemeral fields explicitly.
    const intManifestObj = JSON.parse(intPkg.artifacts['package-manifest.json']);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'internal_full', { kind: 'manifest', manifestJson: intPkg.artifacts['package-manifest.json'] })).toMatchObject({
      ok: true,
      unverifiedManifestFields: [
        'readinessSummary.scope_acceptance_recorded',
        'readinessSummary.technical_handoff_ready',
        'readinessSummary.platform_preparation',
      ],
    });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'manifest', manifestJson: extPkg.artifacts['package-manifest.json'] })).toMatchObject({
      ok: true,
      unverifiedManifestFields: [],
    });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'internal_full', {
      kind: 'manifest',
      manifestJson: JSON.stringify({ ...intManifestObj, readinessSummary: { ...intManifestObj.readinessSummary, extra: 'forged' } }),
    })).toMatchObject({ ok: false, code: 'package_integrity_mismatch' });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'internal_full', {
      kind: 'manifest',
      manifestJson: JSON.stringify({
        ...intManifestObj,
        readinessSummary: {
          ...intManifestObj.readinessSummary,
          business_review_ready: 'bogus_status',
        },
      }),
    })).toMatchObject({ ok: false, code: 'package_integrity_mismatch' });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'internal_full', {
      kind: 'manifest',
      manifestJson: JSON.stringify({
        ...intManifestObj,
        readinessSummary: {
          ...intManifestObj.readinessSummary,
          business_review_ready: intManifestObj.readinessSummary.business_review_ready === 'met' ? 'blocked' : 'met',
        },
      }),
    })).toMatchObject({ ok: false, code: 'package_integrity_mismatch' });

    // Training mode cross-check: training packages are accepted only under training: true.
    const trainPkg = generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_00000324', training: true });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: buildStoredZip(trainPkg.artifacts).toString('base64') }, { training: false })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: buildStoredZip(trainPkg.artifacts).toString('base64') }, { training: true })).toMatchObject({
      ok: true,
    });

    // Local-header-only encryption bit tampering (e.g. LFH flags 0x0801 vs CD flags 0x0800) must fail integrity verification.
    const lfhEncrypted = Buffer.from(extZip);
    lfhEncrypted.writeUInt16LE(lfhEncrypted.readUInt16LE(6) | 0x0001, 6);
    expect(await verifyPackageForAcceptance(document, baseline.id, 'external_review', { kind: 'zip', zipBase64: lfhEncrypted.toString('base64') })).toMatchObject({
      ok: false,
      code: 'package_integrity_mismatch',
    });

    // Browser WorkbenchView.buildStoredZip matches server buildStoredZip byte-for-byte, and packageZipName fails closed on unknown audiences.
    const browserZip = Buffer.from(WorkbenchView.buildStoredZip(extPkg.artifacts));
    expect(browserZip.equals(extZip)).toBe(true);
    expect(WorkbenchView.packageZipName('internal_full', 'bl_000001')).toBe('blueprint-internal-bl_000001.zip');
    expect(WorkbenchView.packageZipName('external_review', 'x-abc123')).toBe('blueprint-external-review-x-abc123.zip');
    expect(WorkbenchView.packageZipName('unknown_audience', 'bl_000001')).toBeNull();
    expect(WorkbenchView.packageZipName('', 'bl_000001')).toBeNull();
  });
});
