'use strict';

const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

let runRehearsal;

function renderRehearsalReport() {
  if (runRehearsal === undefined) {
    require('ts-node').register({ transpileOnly: true, project: resolve(__dirname, '../tsconfig.dev.json') });
    ({ runRehearsal } = require(resolve(__dirname, '../tests/unit/blueprint/collaboration/scenario.ts')));
  }
  const report = runRehearsal();
  const payload = {
    ...report.payload,
    evidence: {
      storage: 'synthetic_in_memory',
      execution: 'checkout_without_os_containment',
      containmentVerification: 'separate_linux_only',
      candidatePair: 'full_synthetic_staff_local',
      phaseEvents: 'committed_audit_actions_and_refusals',
      reserves: 'observed_use',
    },
    p2Outputs: report.payload.p2Outputs.map(output => ({
      policy: output.envelope.policy,
      rehearsalOnly: output.envelope.rehearsalOnly,
      ...output,
    })),
  };
  return JSON.stringify({ ...report, payload }, null, 2) + '\n';
}

function writeRehearsalReport(outFile) {
  if (typeof outFile !== 'string' || outFile.length === 0) throw new TypeError('An output file is required.');
  let contents;
  try {
    contents = renderRehearsalReport();
  } catch (cause) {
    throw new Error('Could not generate the rehearsal report.', { cause });
  }
  writeFileSync(resolve(outFile), contents, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}

module.exports = { writeRehearsalReport };

if (require.main === module) {
  if (process.argv.length !== 3 || process.argv[2].length === 0) {
    console.error('Usage: node scripts/blueprint-p6-rehearsal.cjs <output-file>');
    process.exitCode = 1;
  } else {
    try {
      writeRehearsalReport(process.argv[2]);
    } catch (error) {
      if (error.code === 'EEXIST') console.error('Rehearsal report destination already exists.');
      else if (error.code) console.error('Could not write the rehearsal report (' + error.code + ').');
      else console.error(error.message);
      process.exitCode = 1;
    }
  }
}
