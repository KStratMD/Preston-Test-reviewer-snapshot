import fs from 'node:fs';
import path from 'node:path';
import { getHeapStatistics } from 'node:v8';

// Launch probe for the Blueprint CI coverage profile. Under scripts/ci/run-coverage-profiles.mjs it records, from
// inside the running Jest process, the node arguments, NODE_OPTIONS and heap limit this profile really ran with; the
// runner then checks them (no heap-size option, parent arguments forwarded). Outside a profile run it records nothing.
const TREE = 'blueprint';
it('records the launch of the coverage profile it runs in', () => {
  const dir = process.env.COVERAGE_PROFILE_PROBE_DIR, name = process.env.COVERAGE_PROFILE_NAME;
  const record = { profile: name, tree: TREE, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS, heapSizeLimit: getHeapStatistics().heap_size_limit };
  expect(record.heapSizeLimit).toBeGreaterThan(0);
  if (dir && name) fs.writeFileSync(path.join(dir, `probe-${name}.json`), JSON.stringify(record), { flag: 'wx' });
});
