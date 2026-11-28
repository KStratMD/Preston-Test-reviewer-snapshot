import { VERSION_POLICIES, policyForVersions } from '../../../../src/blueprint/practice/versionPolicy';

describe('version policy', () => {
  it('dispatches only complete, exact tuples without coercion', () => {
    expect(VERSION_POLICIES).toEqual({
      c1: { scenarioSchemaVersion: 1, practiceSchemaVersion: 1, curriculumVersion: 1, graderVersion: 1 },
      d2: { scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 },
    });
    for (let mask = 0; mask < 16; mask++) {
      const tuple = {
        scenarioSchemaVersion: mask & 1 ? 2 : 1,
        practiceSchemaVersion: mask & 2 ? 2 : 1,
        curriculumVersion: mask & 4 ? 2 : 1,
        graderVersion: mask & 8 ? 2 : 1,
      };
      expect(policyForVersions(tuple)).toBe(mask === 0 ? 'c1' : mask === 15 ? 'd2' : undefined);
    }
    for (const name of ['scenarioSchemaVersion', 'practiceSchemaVersion', 'curriculumVersion', 'graderVersion'] as const) {
      expect(policyForVersions({ ...VERSION_POLICIES.c1, [name]: '1' })).toBeUndefined();
      expect(policyForVersions({ ...VERSION_POLICIES.c1, [name]: undefined })).toBeUndefined();
    }
    expect(policyForVersions({ scenarioSchemaVersion: 3, practiceSchemaVersion: 3, curriculumVersion: 3, graderVersion: 3 })).toBeUndefined();
  });
});
