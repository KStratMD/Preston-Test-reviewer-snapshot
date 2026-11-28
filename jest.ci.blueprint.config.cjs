/* eslint-env node */
/* eslint-disable no-undef */

/**
 * CI coverage profile: every Blueprint unit suite, including future additions under either tree. It runs without any
 * heap-size option, because such an option overrides the Blueprint check workers' resourceLimits and the workers refuse
 * it. Run only through scripts/ci/run-coverage-profiles.mjs, which merges this profile's coverage with the main
 * profile's and applies the global thresholds from jest.ci.config.cjs to the merged result.
 * @type {import('jest').Config}
 */
const ci = require('./jest.ci.config.cjs');

const { coverageThreshold: _unused, ...rest } = ci;
module.exports = {
  ...rest,
  testMatch: ci.testMatch.filter(pattern => /^<rootDir>\/(tests\/unit|src)\/\*\*\//.test(pattern))
    .map(pattern => pattern.replace(/^<rootDir>\/(tests\/unit|src)\/\*\*\//, '<rootDir>/$1/blueprint/**/')),
  // Suites outside this profile's testMatch are no longer test files to Jest, so src test and spec sources are
  // excluded from coverage explicitly, which reproduces the original single-profile inventory.
  coveragePathIgnorePatterns: [...(ci.coveragePathIgnorePatterns ?? ['/node_modules/']), '<rootDir>/src/.*\\.(test|spec)\\.ts$'],
  coverageReporters: ['json'],
};
