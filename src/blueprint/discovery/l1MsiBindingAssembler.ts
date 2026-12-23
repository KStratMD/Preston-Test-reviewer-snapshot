import { canonicalJson, contentDigest } from './canonical';
import { bindingFields, bindingInputFields, literalInputFields, parseBindingInputs, pinLiteralInputs } from './l1MsiBindingInputs';
import { FINAL_FORMAT, FinalSchema, LiteralManifestSchema, MAX_LITERAL_ROWS } from './l1MsiBindingContract';
import type {
  AssembleInput, AuthoritySlot, BoundSourceRef, FinalBinding, FinalCase, LiteralAssembleInput, LiteralBindingRow, SourceLocator,
} from './l1MsiBindingContract';
import { FIXTURE_AUTHORITY, strict, unique, validateFamilySourceRefV1, validateProspectiveFixtureScopeV1 } from './l1ProspectiveProtocol';
import type { SourceRefV1, VerifiedProspectiveScopeV1 } from './l1ProspectiveProtocol';
import { deny } from './l1ProspectiveRefusal';

function single<T>(items: readonly T[]): T {
  if (items.length !== 1) return deny('locator_unresolved');
  return items[0];
}

/** Resolves one typed locator against the pinned scope. Zero, several or a cross-packet match stops; nothing is inferred. */
function resolveRef(scope: VerifiedProspectiveScopeV1, slot: AuthoritySlot, locator: SourceLocator): SourceRefV1 {
  if (locator.packetId !== slot.packetId) deny('locator_packet');
  const packet = single(scope.packets.filter(p => p.packetId === locator.packetId));
  const source = single(packet.sources.filter(s => s.sourceId === locator.sourceId));
  const passage = single(source.passages.filter(p => p.passageId === locator.passageId));
  return validateFamilySourceRefV1(scope, slot.familyId, {
    sourceId: source.sourceId, originalSha256: source.originalSha256, extractionSha256: source.extractionSha256,
    passageId: passage.passageId, anchor: passage.anchor, contextPassageIds: passage.contextPassageIds,
  });
}

/** Typed copy of a validated ref: the bounded pipe output types anchor/contextPassageIds as optional under this config; the strict schema already requires them. */
function bindRef(ref: SourceRefV1): BoundSourceRef {
  return {
    sourceId: ref.sourceId, originalSha256: ref.originalSha256, extractionSha256: ref.extractionSha256,
    passageId: ref.passageId, anchor: ref.anchor, contextPassageIds: ref.contextPassageIds,
  };
}

/** Pure in-memory assembly from pinned authority, scope and the original draft. The result satisfies the strict final schema. Every fault stops before any file is touched. */
export function assembleBindingFinal(input: AssembleInput): FinalBinding {
  return enforceFinalSchema(buildBindingFinal(input));
}

function buildBindingFinal(input: AssembleInput): FinalBinding {
  const { pins, scope, authority, draft } = parseBindingInputs(bindingFields(input, bindingInputFields), validateProspectiveFixtureScopeV1);
  if (authority.scopeSha256 !== contentDigest(scope) || authority.sourceBindingSha256 !== scope.sourceBindingSha256) deny('authority_binding');

  const holdout = new Set(scope.packets.filter(p => p.split === 'holdout').map(p => p.packetId));
  const cohort = scope.families.filter(f => holdout.has(f.packetId))
    .flatMap(f => f.pairIds.map(pairId => ({ familyId: f.familyId, packetId: f.packetId, pairId })));
  if (cohort.length !== authority.slots.length) deny('slot_layout');
  authority.slots.forEach((slot, i) => {
    const want = cohort[i];
    if (slot.slotIndex !== i || slot.familyId !== want.familyId || slot.packetId !== want.packetId || slot.pairId !== want.pairId) deny('slot_layout');
  });
  unique(authority.slots.map(s => s.layoutId));
  unique(authority.slots.map(s => String(s.orderIndex)));

  const cases: FinalCase[] = authority.slots.map((slot, i) => {
    const authored = draft.cases[i];
    if (authored.caseLocator.familyId !== slot.familyId || authored.caseLocator.pairId !== slot.pairId) deny('case_order');
    const sourceRefs: BoundSourceRef[] = authored.sourceLocators.map(locator => bindRef(resolveRef(scope, slot, locator)));
    unique(sourceRefs.map(ref => contentDigest(ref)));
    const cue = single(scope.cueApprovals.filter(c => c.familyId === slot.familyId));
    return {
      slotIndex: slot.slotIndex, familyId: slot.familyId, packetId: slot.packetId, pairId: slot.pairId,
      layoutId: slot.layoutId, orderIndex: slot.orderIndex, briefSha256: cue.briefSha256,
      humanLabel: slot.humanLabel, humanRationale: slot.humanRationale,
      text: authored.text, judgment: authored.judgment, rationale: authored.rationale,
      sourceLocators: authored.sourceLocators, sourceRefs,
    };
  });

  return {
    format: FINAL_FORMAT, schemaVersion: 1, ...FIXTURE_AUTHORITY,
    pins: {
      authorityRawSha256: pins.authorityRawSha256, scopeRawSha256: pins.scopeRawSha256, draftRawSha256: pins.draftRawSha256,
      authorityCanonicalSha256: contentDigest(authority), draftCanonicalSha256: contentDigest(draft),
    },
    scopeSha256: authority.scopeSha256, sourceBindingSha256: authority.sourceBindingSha256,
    rubricSha256: authority.rubricSha256, materialReferenceSha256: authority.materialReferenceSha256,
    instructions: authority.instructions, cases,
  };
}

/** Confirm the generated value satisfies the final contract before returning it. */
function enforceFinalSchema(value: FinalBinding): FinalBinding {
  const parsed = strict(FinalSchema, value);
  if (canonicalJson(parsed) !== canonicalJson(value)) deny('final_mismatch');
  return value;
}

/** Keep the original manifest order and project only the required row fields. */
export function assembleLiteralBindings(input: LiteralAssembleInput): LiteralBindingRow[] {
  const fields = bindingFields(input, literalInputFields);
  const manifests = pinLiteralInputs(fields);
  const rows = manifests.flatMap(manifest => strict(LiteralManifestSchema, manifest.parseJson()).cases);
  if (rows.length > MAX_LITERAL_ROWS) deny('literal_bound');
  unique(rows.map(row => row.id));
  return rows;
}
