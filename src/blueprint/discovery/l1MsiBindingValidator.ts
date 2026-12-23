import { canonicalJson, contentDigest } from './canonical';
import { pinBindingBytes, snapshotBindingBytes } from './l1BindingBytes';
import { bindingFields, bindingInputFields, literalInputFields, parseBindingInputs, pinLiteralInputs } from './l1MsiBindingInputs';
import { FINAL_FORMAT, FinalSchema, LiteralManifestSchema, LiteralRowsSchema, MAX_LITERAL_ROWS } from './l1MsiBindingContract';
import type { LiteralBindingRow, LiteralValidateInput, LiteralValidation, ValidateInput, ValidationReceipt } from './l1MsiBindingContract';
import { FIXTURE_AUTHORITY, parseProspectiveFixtureScopeV1, strict } from './l1ProspectiveProtocol';
import type { ProspectiveFixtureScopeV1 } from './l1ProspectiveProtocol';
import { deny } from './l1ProspectiveRefusal';

// Independent validator: it shares only the strict schemas, parser and hash utilities with the creator side.
// Cohort, slots, source refs, fixed fields and the full expected final are re-derived here from the raw pinned inputs and the original draft.

function only<T>(items: readonly T[]): T {
  if (items.length !== 1) return deny('locator_unresolved');
  return items[0];
}

type Packet = ProspectiveFixtureScopeV1['packets'][number];
type Brief = ProspectiveFixtureScopeV1['briefs'][number];
type Source = Packet['sources'][number];

function deriveSourceRules(packet: Packet, brief: Brief) {
  const eligible = new Set(brief.eligibleSourceIds);
  const primaryIds = new Set(brief.eligiblePassageIds);
  const contextIds = new Set(brief.contextPassageIds);
  const declared = new Set([...primaryIds, ...contextIds]);
  const bindings = new Map<string, { source: Source; passage: Source['passages'][number] }>();
  for (const source of packet.sources) {
    if (!eligible.has(source.sourceId)) continue;
    for (const passage of source.passages) {
      if (!declared.has(passage.passageId)) continue;
      if (bindings.has(passage.passageId)) deny('source_scope');
      bindings.set(passage.passageId, { source, passage });
    }
  }
  if (bindings.size !== declared.size) deny('source_scope');
  return { primaryIds, contextIds, bindings };
}

export function validateBindingFinal(input: ValidateInput): ValidationReceipt {
  const fields = bindingFields(input, [...bindingInputFields, 'finalBytes'] as const);
  const final = snapshotBindingBytes(fields.finalBytes);
  const { pins, scope, authority, draft } = parseBindingInputs(fields, parseProspectiveFixtureScopeV1);
  const scopeDigest = contentDigest(scope);
  if (authority.scopeSha256 !== scopeDigest || authority.sourceBindingSha256 !== scope.sourceBindingSha256) deny('authority_binding');

  const cohort = scope.families.flatMap(family => {
    const packet = only(scope.packets.filter(value => value.packetId === family.packetId));
    const brief = only(scope.briefs.filter(value => value.familyId === family.familyId));
    const rules = deriveSourceRules(packet, brief);
    return packet.split === 'holdout'
      ? family.pairIds.map(pairId => ({ familyId: family.familyId, packetId: packet.packetId, pairId, packet, brief, rules }))
      : [];
  });
  if (cohort.length !== authority.slots.length || cohort.length !== draft.cases.length) deny('slot_layout');
  if (new Set(authority.slots.map(s => s.layoutId)).size !== cohort.length
    || new Set(authority.slots.map(s => s.orderIndex)).size !== cohort.length) deny('slot_layout');

  const cases = cohort.map((want, i) => {
    const slot = authority.slots[i], authored = draft.cases[i];
    if (slot.slotIndex !== i || slot.familyId !== want.familyId || slot.packetId !== want.packetId || slot.pairId !== want.pairId) deny('slot_layout');
    if (authored.caseLocator.familyId !== want.familyId || authored.caseLocator.pairId !== want.pairId) deny('case_order');
    const sourceRefs = authored.sourceLocators.map(locator => {
      if (locator.packetId !== want.packetId) deny('locator_packet');
      const { bindings, primaryIds, contextIds } = want.rules;
      const bound = bindings.get(locator.passageId);
      if (!bound || bound.source.sourceId !== locator.sourceId) {
        const source = want.packet.sources.find(value => value.sourceId === locator.sourceId);
        if (!source?.passages.some(passage => passage.passageId === locator.passageId)) deny('locator_unresolved');
        deny('source_scope');
      }
      const { source, passage } = bound;
      if (!primaryIds.has(passage.passageId) || passage.contextPassageIds.some(id => !contextIds.has(id)
        || bindings.get(id)?.source.sourceId !== source.sourceId)) deny('source_scope');
      return {
        sourceId: source.sourceId, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256,
        passageId: passage.passageId, anchor: passage.anchor, contextPassageIds: passage.contextPassageIds,
      };
    });
    if (new Set(sourceRefs.map(ref => contentDigest(ref))).size !== sourceRefs.length) deny('duplicate_id');
    return {
      slotIndex: i, familyId: want.familyId, packetId: want.packetId, pairId: want.pairId,
      layoutId: slot.layoutId, orderIndex: slot.orderIndex,
      briefSha256: contentDigest(want.brief),
      humanLabel: slot.humanLabel, humanRationale: slot.humanRationale,
      text: authored.text, judgment: authored.judgment, rationale: authored.rationale,
      sourceLocators: authored.sourceLocators, sourceRefs,
    };
  });

  const expected = {
    format: FINAL_FORMAT, schemaVersion: 1, ...FIXTURE_AUTHORITY,
    pins: {
      authorityRawSha256: pins.authorityRawSha256, scopeRawSha256: pins.scopeRawSha256, draftRawSha256: pins.draftRawSha256,
      authorityCanonicalSha256: contentDigest(authority), draftCanonicalSha256: contentDigest(draft),
    },
    scopeSha256: scopeDigest, sourceBindingSha256: scope.sourceBindingSha256,
    rubricSha256: authority.rubricSha256, materialReferenceSha256: authority.materialReferenceSha256,
    instructions: authority.instructions, cases,
  };

  const parsed = strict(FinalSchema, final.parseJson());
  if (canonicalJson(parsed) !== canonicalJson(expected)) deny('final_mismatch');
  if (!final.matchesCanonicalArtifact(expected)) deny('final_bytes');
  return { finalRawSha256: final.rawSha256, finalCanonicalSha256: contentDigest(parsed) };
}

/** Re-derive the literal rows independently from the two pinned manifests. */
export function validateLiteralBindings(input: LiteralValidateInput): LiteralValidation {
  const fields = bindingFields(input, [...literalInputFields, 'outputBytes', 'outputRawSha256'] as const);
  const pinnedOutput = pinBindingBytes(fields.outputBytes, fields.outputRawSha256);
  const manifests = pinLiteralInputs(fields);
  const expected: LiteralBindingRow[] = [];
  for (const manifest of manifests) {
    const parsed = strict(LiteralManifestSchema, manifest.parseJson());
    for (const row of parsed.cases) {
      expected.push({ id: row.id, family: row.family, claim: row.claim, evidence_sha256: row.evidence_sha256 });
    }
  }
  if (expected.length > MAX_LITERAL_ROWS) deny('literal_bound');
  if (new Set(expected.map(row => row.id)).size !== expected.length) deny('duplicate_id');
  const output = strict(LiteralRowsSchema, pinnedOutput.parseJson());
  if (canonicalJson(output) !== canonicalJson(expected)) deny('binding_mismatch');
  return {
    rowCount: output.length,
    outputRawSha256: pinnedOutput.rawSha256,
    outputCanonicalSha256: contentDigest(output),
  };
}
