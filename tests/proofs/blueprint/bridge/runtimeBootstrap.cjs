'use strict';
// Use ordinary permitted APIs. No environment/preload removal or parent hooks.
const path = require('node:path');
const bootstrapPhases = Object.freeze(['register_ts','load_guard','load_scenario','run_scenario','write_report']);
const guardFailures = Object.freeze(['network','child','dotenv','worker','cluster','inspector','undici','vm','module','filesystem','service','connector','inversify','middleware','fetch','websocket','dlopen','binding','builtin','file_read','file_write','environment','protected_read']);
const childErrorCodes = new Set(['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ERR_ACCESS_DENIED','EACCES','EPERM','ERR_INVALID_ARG_TYPE']);
function classifyScenarioError(error) {
 try { return error instanceof Error && error.message === 'P5_PROOF_ASSERTION_FAILED' ? 'assertion_failed' : 'infrastructure_blocked'; }
 catch { return 'infrastructure_blocked'; }
}
function classifyBootstrapFailure(error) {
 try {
  const message = error && typeof error === 'object' ? error.message : undefined;
  const own = guardFailures.find(name => message === 'P5_RUNTIME_DENIED:' + name);
  if (own) return 'guard_' + own;
  const code = error && typeof error === 'object' ? error.code : undefined;
  return childErrorCodes.has(code) ? code : 'OTHER';
 } catch { return 'OTHER'; }
}
function classifyReadCategory(error) {
 try {
  if (!error || typeof error !== 'object' || error.message !== 'P5_RUNTIME_DENIED:protected_read') return null;
  const value = error.p5ReadCategory;
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join(',') !== 'input,location,syntax') return null;
  const { location, input, syntax } = value;
  if (!['inside_repo','outside_repo'].includes(location) || !['string','url','buffer','fd','other'].includes(input) || !['plain','file_url','windows_namespace'].includes(syntax)) return null;
  return [location,input,syntax].join(':');
 } catch { return null; }
}
function failed(error,phase) {
 const assertion = classifyScenarioError(error) === 'assertion_failed';
 const category = assertion ? null : classifyReadCategory(error);
 process.stderr.write(assertion ? 'P5_PROOF_ASSERTION_FAILED\n' : 'P5_PROOF_INFRASTRUCTURE_BLOCKED:' + phase + ':' + classifyBootstrapFailure(error) + (category ? ':' + category : '') + '\n');
 process.exitCode = assertion ? 1 : 2;
}
function main() { let phase = 'register_ts'; try {
 const repo = path.resolve(__dirname,'../../../..');
 require('ts-node').register({ project: path.join(repo,'tsconfig.dev.json'), transpileOnly: true });
 phase = 'load_guard';
 const guard = require('./runtimeGuard.cjs');
 phase = 'load_scenario';
 const scenario = require('./runtimeScenario.cjs');
 phase = 'run_scenario';
 Promise.resolve(scenario.run(guard,process.argv[2])).then(report => {
  phase = 'write_report';
  process.stdout.write(JSON.stringify(report) + '\n');
 }).catch(error => failed(error,phase));
} catch (error) { failed(error,phase); } }
if (require.main === module) main();
module.exports = Object.freeze({ classifyScenarioError, bootstrapPhases, classifyBootstrapFailure, classifyReadCategory });
