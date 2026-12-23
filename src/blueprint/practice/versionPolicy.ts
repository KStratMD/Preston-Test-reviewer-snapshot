// Version tuples are explicit; public D starts also require a closed scenario/version/path/mode catalog below.
export const VERSION_POLICIES = {
  c1: { scenarioSchemaVersion: 1, practiceSchemaVersion: 1, curriculumVersion: 1, graderVersion: 1 },
  d2: { scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 },
} as const;

export type PolicyId = keyof typeof VERSION_POLICIES;
export interface VersionTuple {
  scenarioSchemaVersion?: unknown;
  practiceSchemaVersion?: unknown;
  curriculumVersion?: unknown;
  graderVersion?: unknown;
}

/** Dispatch only a complete, exact tuple; never coerce or migrate a version. */
export function policyForVersions(tuple: VersionTuple): PolicyId | undefined {
  return (Object.keys(VERSION_POLICIES) as PolicyId[]).find(id => {
    const policy = VERSION_POLICIES[id];
    return tuple.scenarioSchemaVersion === policy.scenarioSchemaVersion
      && tuple.practiceSchemaVersion === policy.practiceSchemaVersion
      && tuple.curriculumVersion === policy.curriculumVersion
      && tuple.graderVersion === policy.graderVersion;
  });
}

export type VersionPolicy = typeof VERSION_POLICIES[PolicyId];

/** Core D starts retain their closed practice catalog. Optional and maintainer starts use the separate mode catalog. */
export const CORE_D_SCENARIOS = {
  'd-orientation': 'shared', 'd-profile-comparison': 'shared', 'd-discovery': 'discovery',
  'd-scope-delivery': 'discovery', 'd-landscape': 'technical', 'd-mappings': 'technical',
  'd-handoff': 'technical', 'd-import': 'technical', 'd-review': 'reviewer',
  'd-capstone-discovery': 'discovery', 'd-capstone-technical': 'technical', 'd-capstone-combined': 'combined',
} as const;
export function isCoreDScenario(id: string, version: number, path: string): boolean {
  return version === 1 && Object.prototype.hasOwnProperty.call(CORE_D_SCENARIOS, id)
    && CORE_D_SCENARIOS[id as keyof typeof CORE_D_SCENARIOS] === path;
}

/** Optional learning activities have their own closed launch modes; a path is never permission. */
export const OPTIONAL_D_MODES = {
  'd-optional-ai': 'simulation', 'd-optional-connectors': 'simulation', 'd-optional-customer': 'practice',
  'd-optional-reconciliation': 'simulation', 'd-optional-workflow': 'simulation', 'd-maintainer-v1': 'simulation',
} as const;
export function dScenarioMode(id: string, version: number, path: string): 'practice' | 'simulation' | undefined {
  if (isCoreDScenario(id, version, path)) return 'practice';
  if (version !== 1 || !Object.prototype.hasOwnProperty.call(OPTIONAL_D_MODES, id) || path !== (id === 'd-maintainer-v1' ? 'maintainer' : 'optional')) return undefined;
  return OPTIONAL_D_MODES[id as keyof typeof OPTIONAL_D_MODES];
}

/** c1 keeps its single discovery path; d2 paths are grouping labels, never permissions on their own. */
export const C1_PATHS = ['discovery'] as const;
export const D_PATHS = ['shared', 'discovery', 'technical', 'reviewer', 'combined', 'optional', 'maintainer'] as const;
export type C1Path = typeof C1_PATHS[number];
export type DPath = typeof D_PATHS[number];

/** c1's command table is frozen at C's five commands; only d2 adds acceptance, v1 projection and legacy exports. */
export const C1_COMMANDS = ['edit', 'questionBank', 'baseline', 'packages', 'testMappings'] as const;
export const D2_COMMANDS = [...C1_COMMANDS, 'acceptance', 'v1Projection', 'legacyExports'] as const;
export type C1Command = typeof C1_COMMANDS[number];
export type D2Command = typeof D2_COMMANDS[number];

/** d2 scenarios carry at most six tasks (plan D §4); C's public maximum of 12 is unchanged. */
export const D2_LIMITS = Object.freeze({ tasks: 6 });

/** Learning-report schemas: c1 keeps schema 1, d2 reports are schema 2. */
export const REPORT_SCHEMA_VERSIONS = { c1: 1, d2: 2 } as const;
export const OUTCOME_GROUPS = ['discovery', 'technical', 'combined', 'lesson', 'optional', 'maintainer'] as const;
export type OutcomeGroup = typeof OUTCOME_GROUPS[number];

/** The policy whose scenario schema version equals `version`, or undefined. */
export function policyForScenarioSchema(version: unknown): PolicyId | undefined {
  return (Object.keys(VERSION_POLICIES) as PolicyId[]).find(id => VERSION_POLICIES[id].scenarioSchemaVersion === version);
}
