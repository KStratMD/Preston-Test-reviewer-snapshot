'use strict';
const path = require('node:path');
const base = require('../../../../jest.fast.config.cjs');
const { excludedSegmentPattern } = require('./proofFs.cjs');
// Match below the selected root; an authorized parent .codex worktree is allowed.
const insensitiveSegments = excludedSegmentPattern.replace(/[a-z]/g,letter => '[' + letter + letter.toUpperCase() + ']');
const ignored = '<rootDir>/(?:[^/]+/)*' + insensitiveSegments + '(?:/|$)';
module.exports = {
 ...base,
 rootDir: path.resolve(__dirname,'../../../..'),
 roots: [__dirname],
 testMatch: [
  '<rootDir>/tests/proofs/blueprint/bridge/isolation.test.ts',
  '<rootDir>/tests/proofs/blueprint/bridge/unreachable.test.ts',
  '<rootDir>/tests/proofs/blueprint/bridge/proofFs.test.ts',
  '<rootDir>/tests/proofs/blueprint/bridge/isolationRuntime.test.ts',
 ],
 testPathIgnorePatterns: [...base.testPathIgnorePatterns,ignored],
 modulePathIgnorePatterns: [...(base.modulePathIgnorePatterns ?? []),ignored],
 testTimeout: 60000,
};
