/* eslint-env node */
/* eslint-disable no-undef */

/**
 * CI coverage profile: every unit suite except Blueprint's. Run only through scripts/ci/run-coverage-profiles.mjs,
 * which gives this profile the 6 GB heap allowance, merges its coverage with the Blueprint profile's and applies the
 * global thresholds from jest.ci.config.cjs to the merged result (so none are applied here).
 * @type {import('jest').Config}
 */
const ci = require('./jest.ci.config.cjs');

const { coverageThreshold: _unused, ...rest } = ci;
module.exports = {
  ...rest,
  testPathIgnorePatterns: [...ci.testPathIgnorePatterns, '<rootDir>/tests/unit/blueprint/', '<rootDir>/src/blueprint/'],
  // Jest leaves a test file out of coverage only while testPathIgnorePatterns does not ignore it. Ignoring Blueprint
  // suites here would otherwise instrument any src/blueprint test file, so test and spec sources are excluded
  // explicitly, which reproduces the original single-profile inventory.
  coveragePathIgnorePatterns: [...(ci.coveragePathIgnorePatterns ?? ['/node_modules/']), '<rootDir>/src/.*\\.(test|spec)\\.ts$'],
  coverageReporters: ['json'],
};
