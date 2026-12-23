import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CSV_PARSER_POLICY } from '../../../../../src/blueprint/discovery/extraction/csv';

const root = path.resolve(__dirname, '../../../../..');
const json = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

// The lockfile stands for the installed package (npm ci installs exactly it); node_modules is not in the reviewer mirror.
test('the CSV parser policy names the Papa Parse version that is locked and pinned for the standalone kit', () => {
  const named = /^\d+\.\d+\.\d+\+papaparse-(\d+\.\d+\.\d+)$/.exec(CSV_PARSER_POLICY)?.[1];
  expect(named).toBeDefined();
  expect(json('package-lock.json').packages['node_modules/papaparse'].version).toBe(named);
  expect(json('scripts/blueprint-standalone/dependency-integrity.json').dependencies.papaparse.version).toBe(named);
});
