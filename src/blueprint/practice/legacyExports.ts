// Practice-only, lossless v1 export. No input files, attestations, registry or caller bytes are accepted.
import { createHash } from 'node:crypto';
import type { EngagementDocument } from '../engagement/document';
import { projectToV1 } from '../engagement/interchange/v1Projection';
import { exportBlueprint } from '../export/exportBlueprint';
import type { BlueprintVerification } from '../export/exportSchema';
import { validateBlueprint } from '../validate';

export const LEGACY_ARTIFACT_NAMES = ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md'] as const;
export type LegacyArtifactName = typeof LEGACY_ARTIFACT_NAMES[number];
export const LEGACY_EXPORT_STATEMENT = 'Synthetic practice export does not approve execution. No attestations or execution permission are granted. After any covered edit, regenerate and inspect all five artifacts again.';
export interface LegacyExportMarker { revision: number; coveredDigest: string; inspected: LegacyArtifactName[] }
export type LegacyExportResult = { ok: true; artifacts: Record<LegacyArtifactName, string> } | { ok: false };

/** Runs only in bounded practice compute. Missing declarations are refused, never synthesized. */
export async function generateLegacyExports(document: EngagementDocument, generatedAt: string): Promise<LegacyExportResult> {
  const projection = projectToV1(document);
  if (!projection.ok) return { ok: false };
  const validation = await validateBlueprint(projection.spec);
  if (!validation.ok || validation.executable) return { ok: false };
  const verification: BlueprintVerification = { contentHash: projection.hash, headSha: 'local', reviewStateHash: null,
    registryHash: createHash('sha256').update(JSON.stringify({ approvers: [] })).digest('hex'), derivedAt: generatedAt };
  return { ok: true, artifacts: exportBlueprint(projection.spec, validation, [], verification, null, { exportedAt: generatedAt }) };
}
