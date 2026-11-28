'use strict';
const path = require('node:path');
const controlNames = Object.freeze(['network','child','dotenv','worker','cluster','inspector','undici','vm','module','filesystem','service','connector','inversify','middleware','fetch','websocket','dlopen','binding','builtin','file_read','file_write','environment']);
const same = (left,right) => JSON.stringify(left) === JSON.stringify(right);
const errorCodes = new Set(['EACCES','EPERM','ENOENT','ETIMEDOUT','ENOBUFS']);
const bootstrapFailures = [...controlNames.map(name => 'guard_' + name),'guard_protected_read','MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ERR_ACCESS_DENIED','EACCES','EPERM','ERR_INVALID_ARG_TYPE','OTHER'];
const readCategories = '(?:inside_repo|outside_repo):(?:string|url|buffer|fd|other):(?:plain|file_url|windows_namespace)';
const bootstrapMarker = new RegExp('^P5_PROOF_INFRASTRUCTURE_BLOCKED:(register_ts|load_guard|load_scenario|run_scenario|write_report)(?::(' + bootstrapFailures.join('|') + ')(?::(' + readCategories + '))?)?\\n$');
function blocked(phase,error,status,stderr) {
 let code = 'OTHER';
 try { const value = error && typeof error === 'object' ? error.code : undefined; if (errorCodes.has(value)) code = value; } catch { /* do not expose supplied error objects */ }
 const exitStatus = Number.isInteger(status) && status >= -255 && status <= 255 ? status : null;
 const candidate = exitStatus !== null && exitStatus !== 0 && typeof stderr === 'string' ? bootstrapMarker.exec(stderr) : null;
 const marker = candidate && (!candidate[3] || candidate[2] === 'guard_protected_read') ? candidate : null;
 return { kind: 'infrastructure_blocked', diagnostic: { phase, code, exitStatus, bootstrapPhase: marker ? marker[1] : null, bootstrapFailure: marker?.[2] ?? null, readCategory: marker?.[3] ?? null } };
}
function classifyProof(result,nonce) {
 try {
 if (result?.error || result?.status === null) return blocked('spawn',result?.error,result?.status);
 if (result?.status !== 0) return String(result?.stderr || '').trim() === 'P5_PROOF_ASSERTION_FAILED' ? { kind: 'assertion_failed' } : blocked('classify',undefined,result?.status,result?.stderr);
 if (typeof result.stdout !== 'string' || result.stdout.length > 8192 || String(result.stderr || '').trim()) return { kind: 'protocol_invalid' };
 try {
  const value = JSON.parse(result.stdout);
  if (!value || !same(Object.keys(value).sort(),['canariesAbsent','controls','nonce','schemaVersion','states']) ||
      value.schemaVersion !== 1 || value.nonce !== nonce || value.canariesAbsent !== true ||
      !same(value.states,['prepared','bound','reviewed','staged','active','deactivated']) ||
      !value.controls || !same(Object.keys(value.controls).sort(),[...controlNames].sort()) ||
      Object.values(value.controls).some(count => count !== 2)) return { kind: 'protocol_invalid' };
  return { kind: 'clean', report: value };
 } catch { return { kind: 'protocol_invalid' }; }
 } catch { return blocked('classify'); }
}
function buildProofArgs(parentArgs,bootstrap,nonce) {
 if (!Array.isArray(parentArgs) || parentArgs.some(value => typeof value !== 'string')) return undefined;
 // Preserve every inherited policy flag verbatim. Fail closed on modes that
 // replace the intended entry or start a debugger/watcher before guards arm.
 if (parentArgs.some(value => /^(?:-[epci]|--(?:eval|print|check|interactive|test|watch|inspect|debug))/.test(value))) return undefined;
 return [...parentArgs,bootstrap,nonce];
}
function launchProof() {
 let phase = 'load_spawn';
 try {
  // Import at invocation under standing policy. No saved pre-denial spawn,
  // native loader, process alias, environment override or fallback command.
  const { spawnSync } = require('node:child_process');
  phase = 'nonce';
  const nonce = require('node:crypto').randomBytes(32).toString('hex');
  phase = 'arguments';
  const args = buildProofArgs(process.execArgv,path.join(__dirname,'runtimeBootstrap.cjs'),nonce);
  if (!args) return blocked(phase);
  phase = 'spawn';
  const result = spawnSync(process.execPath,args,{
   cwd: path.resolve(__dirname,'../../../..'), encoding: 'utf8', timeout: 60000, maxBuffer: 65536, windowsHide: true,
  });
  phase = 'classify';
  return classifyProof(result,nonce);
 } catch (error) { return blocked(phase,error); }
}
module.exports = Object.freeze({ controlNames, classifyProof, buildProofArgs, launchProof });
