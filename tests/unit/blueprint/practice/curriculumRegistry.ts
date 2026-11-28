// Test support: the registry of deterministic d2 scenario builders and their per-task real-domain solutions.
import { parseScenario, type Scenario } from '../../../../src/blueprint/practice/scenario';
import fs from 'node:fs';
import path from 'node:path';
import { Author, T_L, deps, emptyEvidence, packageEvidence, simulationEvidence, technicalEvidence, type Json, type Solved, type TaskSolver } from './curriculumAuthoring';
import { ORIENTATION_SOLUTIONS, PROFILE_SOLUTIONS, buildOrientation, buildProfileComparison } from './scenarios/shared';
import { DISCOVERY_SOLUTIONS, SCOPE_SOLUTIONS, buildDiscovery, buildScopeDelivery } from './scenarios/discovery';
import { K1_SOLUTIONS, K2_SOLUTIONS, K3_SOLUTIONS, REVIEW_SOLUTIONS, buildCapstoneCombined, buildCapstoneDiscovery, buildCapstoneTechnical, buildReview } from './scenarios/capstones';
import { HANDOFF_SOLUTIONS, IMPORT_SOLUTIONS, LANDSCAPE_SOLUTIONS, MAPPINGS_SOLUTIONS, buildHandoff, buildImport, buildLandscape, buildMappings } from './scenarios/technical';

export interface RegistryEntry { build(): { scenario: Json; names: Record<string, string> } | Promise<{ scenario: Json; names: Record<string, string> }>; solutions: Record<string, (names: Record<string, string>) => TaskSolver> }
export const CORE_SCENARIOS: Record<string, RegistryEntry> = {
  'd-orientation': { build: buildOrientation, solutions: ORIENTATION_SOLUTIONS },
  'd-profile-comparison': { build: buildProfileComparison, solutions: PROFILE_SOLUTIONS },
  'd-discovery': { build: buildDiscovery, solutions: DISCOVERY_SOLUTIONS },
  'd-scope-delivery': { build: buildScopeDelivery, solutions: SCOPE_SOLUTIONS },
  'd-landscape': { build: buildLandscape, solutions: LANDSCAPE_SOLUTIONS },
  'd-mappings': { build: buildMappings, solutions: MAPPINGS_SOLUTIONS },
  'd-handoff': { build: buildHandoff, solutions: HANDOFF_SOLUTIONS },
  'd-import': { build: buildImport, solutions: IMPORT_SOLUTIONS },
  'd-review': { build: buildReview, solutions: REVIEW_SOLUTIONS },
  'd-capstone-discovery': { build: buildCapstoneDiscovery, solutions: K1_SOLUTIONS },
  'd-capstone-technical': { build: buildCapstoneTechnical, solutions: K2_SOLUTIONS },
  'd-capstone-combined': { build: buildCapstoneCombined, solutions: K3_SOLUTIONS },
};
export type CoreScenarioId = keyof typeof CORE_SCENARIOS;
// Optional scenarios are authored synthetic fixtures. Independent real-domain solvers also enroll them in the existing
// all-scenario grading and worst-case size/time gates; production never imports this test registry.
const authored = (id: string, solutions: RegistryEntry['solutions']): RegistryEntry => ({
  build: () => ({ scenario: JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/blueprint/practice/scenarios', `${id}.scenario.json`), 'utf8')), names: {} }), solutions,
});
const unchanged = (): TaskSolver => (_scenario, state) => state;
const editOptional = (state: Solved, edit: (author: Author) => void): Solved => {
  const author = new Author(state.document, deps(0xef000001, T_L)); edit(author);
  return { ...state, document: author.doc, ops: [...state.ops, ...author.ops] };
};
const observe = (activityId: string, choices: [string, string][]): (() => TaskSolver) => () => (_scenario, state) => ({ ...state, evidence: simulationEvidence(state.document, activityId, choices, state.evidence) });
const legacyChoices: [string, string][] = [
  ['clean', 'fresh'], ['author', 'not_executable'], ['role', 'not_executable'], ['old-review', 'not_executable'], ['two-approvers', 'fresh'],
  ['withdrawn', 'verification_stale'], ['stale-head', 'verification_stale'], ['stale-content', 'verification_stale'],
  ['missing', 'blueprint_not_in_pull'], ['removed', 'blueprint_not_in_pull'], ['renamed-out', 'blueprint_not_in_pull'],
  ['unavailable', 'verification_unavailable'], ['invalid-path', 'usage_error'], ['fork', 'verification_stale'],
  ['merged-content', 'verification_stale'], ['merged-revocation', 'not_executable'], ['open-base-tip-revocation', 'fresh'],
];
export const OPTIONAL_SCENARIOS: Record<string, RegistryEntry> = {
  'd-optional-ai': authored('d-optional-ai', {
    'repair-manually': () => async (_scenario, state) => {
      const mapping = state.document.technical.mappings[0];
      const next = editOptional(state, a => a.edit({ op: 'update_record', type: 'mapping', id: mapping.id, patch: { fieldMappings: [{ ...mapping.fieldMappings[0], sourceField: 'total' }] } }));
      return { ...next, evidence: await technicalEvidence(next.document, [mapping.id], next.evidence) };
    },
    'judge-suggestions': observe('ai-suggestion', [['order-total', 'reject-and-map-manually'], ['customer-email', 'accept-after-golden-pass']]),
  }),
  'd-optional-connectors': authored('d-optional-connectors', {
    'intention-toggle': () => (_scenario, state) => editOptional(state, a => {
      a.edit({ op: 'remove_capability_intention', id: state.document.capabilities[0].id });
      a.edit({ op: 'update_record', type: 'unknown', id: state.document.scope.unknowns.find(u => u.critical)!.id, patch: { ownerRole: 'engagement_lead', resolutionCondition: 'The sponsor decides whether a connected pilot is approved' } });
      a.edit({ op: 'set_capability_intention', capability: 'suitecentral_connected_pilot', rationale: 'Proposed only, subject to separate authorization' });
    }),
    'classify-boundaries': observe('connector-boundary', [['prepare-requirement', 'record-intention-only'], ['bind-credentials', 'requires-separate-authorization'], ['review-design', 'record-intention-only'], ['stage-sandbox', 'requires-separate-authorization'], ['activate-connection', 'requires-separate-authorization'], ['unsupported-need', 'leave-unresolved']]),
  }),
  'd-optional-reconciliation': authored('d-optional-reconciliation', {
    'return-tolerance': () => (_scenario, state) => editOptional(state, a => a.edit({ op: 'update_record', type: 'unknown', id: state.document.scope.unknowns[0].id, patch: { ownerRole: 'controller', resolutionCondition: 'Finance agrees the tolerance before design' } })),
    'classify-results': observe('reconciliation-classify', [['amount-mismatch', 'return-to-discovery'], ['missing-target', 'propose-correction-for-review'], ['within-tolerance', 'no-action']]),
  }),
  'd-optional-workflow': authored('d-optional-workflow', {
    boundary: unchanged, 'classify-sequence': observe('workflow-sequence', [['correction-proposed', 'wait-for-human-approval'], ['correction-approved', 'record-approval-only'], ['status-refresh', 'no-task-created']]),
  }),
  'd-optional-customer': authored('d-optional-customer', {
    'compare-projections': () => (_scenario, state) => { const next = editOptional(state, a => { a.baseline(); }); return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) }; },
    'portal-boundary': unchanged,
  }),
  'd-maintainer-v1': authored('d-maintainer-v1', {
    approvals: observe('legacy-verification', legacyChoices.slice(0, 5)), staleness: observe('legacy-verification', [...legacyChoices.slice(5, 8), legacyChoices[13]]),
    membership: observe('legacy-verification', legacyChoices.slice(8, 11)), failures: observe('legacy-verification', legacyChoices.slice(11, 13)),
    merged: observe('legacy-verification', legacyChoices.slice(14)), 'cli-reference': unchanged,
  }),
};
export const ALL_SCENARIOS = { ...CORE_SCENARIOS, ...OPTIONAL_SCENARIOS };

const cache = new Map<string, Promise<{ scenario: Json; names: Record<string, string>; parsed: Scenario }>>();
/** Builds, then parses through the real scenario validator (cached per test file). */
export function built(id: string) {
  if (!cache.has(id)) cache.set(id, (async () => { const b = await ALL_SCENARIOS[id].build(); return { ...b, parsed: parseScenario(JSON.stringify(b.scenario)) }; })());
  return cache.get(id) as Promise<{ scenario: Json; names: Record<string, string>; parsed: Scenario }>;
}
/** Solves tasks in order through `taskId` (all when omitted), recording each state after its task. */
export async function solveThrough(id: string, taskId?: string): Promise<{ scenario: Scenario; names: Record<string, string>; states: Record<string, Solved>; final: Solved }> {
  const { parsed, names } = await built(id); const states: Record<string, Solved> = {};
  let state: Solved = { document: parsed.startDocument, evidence: emptyEvidence(), ops: [] };
  for (const task of parsed.tasks) {
    const solver = ALL_SCENARIOS[id].solutions[task.id]; if (!solver) throw new Error(`no solution for ${id}/${task.id}`);
    state = await solver(names)(parsed, state); states[task.id] = state;
    if (task.id === taskId) break;
  }
  return { scenario: parsed, names, states, final: state };
}
