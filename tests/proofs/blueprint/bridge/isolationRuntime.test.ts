import { controlNames, classifyProof, buildProofArgs, launchProof } from './runtimeLauncher.cjs';
import { classifyScenarioError } from './runtimeBootstrap.cjs';

const nonce = 'a'.repeat(64);
function validReport() {
 return { schemaVersion: 1, nonce, controls: Object.fromEntries(controlNames.map((name: string) => [name,2])),
  states: ['prepared','bound','reviewed','staged','active','deactivated'], canariesAbsent: true };
}
function expectClean(result: unknown) { expect(result).toEqual({ kind: 'clean', report: expect.any(Object) }); }
it('completes a synthetic lifecycle with every named control exercised before and after it', () => {
 const result = launchProof();
 // A blocked harness is a failed proof gate, never a product verdict or pass.
 expectClean(result);
});
it('strict result framing rejects missing controls, wrong nonce, extra output and unknown fields', () => {
 const clean = { status: 0, stdout: JSON.stringify(validReport()), stderr: '' };
 expect(classifyProof(clean,nonce).kind).toBe('clean');
 const missing = validReport(); delete missing.controls.network;
 for (const stdout of [JSON.stringify(missing),JSON.stringify({ ...validReport(),nonce: 'b'.repeat(64) }),
  JSON.stringify({ ...validReport(),extra: true }),clean.stdout + '\nextra',JSON.stringify({ ...validReport(),canariesAbsent: false })]) {
  expect(classifyProof({ ...clean,stdout },nonce).kind).toBe('protocol_invalid');
 }
 expect(classifyProof({ ...clean,stderr: 'unexpected warning' },nonce).kind).toBe('protocol_invalid');
});
it('standing denial, timeout and incomplete execution remain blocked evidence without fallback', () => {
 for (const result of [{ error: { code: 'EACCES' } },{ status: null },{ status: 2,stderr: 'P5_PROOF_INFRASTRUCTURE_BLOCKED' },
  { status: 2,stderr: 'P5_PROOF_EXECUTION_INCOMPLETE' }]) expect(classifyProof(result,nonce).kind).toBe('infrastructure_blocked');
 expect(classifyProof({ status: 1,stderr: 'P5_PROOF_ASSERTION_FAILED' },nonce).kind).toBe('assertion_failed');
});
it('preserves policy-bearing parent flags verbatim without inspecting any policy file', () => {
 const flags = ['--require','synthetic-policy.cjs','--import=synthetic-policy.mjs','--permission','--allow-fs-read=synthetic-allowlist'];
 expect(buildProofArgs(flags,'bootstrap.cjs',nonce)).toEqual([...flags,'bootstrap.cjs',nonce]);
 for (const flag of ['--eval=synthetic','-e','--inspect=0','--watch','--test']) expect(buildProofArgs([flag],'bootstrap.cjs',nonce)).toBeUndefined();
});
it.each(['EACCES','EPERM','ENOENT','ETIMEDOUT','ENOBUFS','OTHER'])('reports only bounded synthetic spawn diagnostics for %s', code => {
 const result = classifyProof({ status: null, error: { code, message: 'unprinted-diagnostic-sentinel' }, stderr: 'unprinted-diagnostic-sentinel' },nonce);
 expect(result).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'spawn', code, exitStatus: null, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
 expect(JSON.stringify(result)).not.toContain('unprinted-diagnostic-sentinel');
});
it.each(['register_ts','load_guard','load_scenario','run_scenario','write_report'])('recognizes only the fixed synthetic bootstrap diagnostic phase %s', phase => {
 expect(classifyProof({ status: 2, stdout: '', stderr: `P5_PROOF_INFRASTRUCTURE_BLOCKED:${phase}\n` },nonce)).toEqual({
  kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: phase, bootstrapFailure: null, readCategory: null },
 });
});
it('keeps malformed diagnostics failed and never serializes unknown errors or streams', () => {
 const error = { code: 'unprinted-diagnostic-sentinel', message: 'unprinted-diagnostic-sentinel', stack: 'unprinted-diagnostic-sentinel' };
 expect(classifyProof({ status: null, error },nonce)).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'spawn', code: 'OTHER', exitStatus: null, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
 for (const stderr of ['P5_PROOF_INFRASTRUCTURE_BLOCKED:unprinted-diagnostic-sentinel', 'P5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard\nextra', 'extra\nP5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard', 'P5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard:extra', 'P5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard\n\n']) {
  const result = classifyProof({ status: 2, stdout: 'unprinted-diagnostic-sentinel', stderr },nonce);
  expect(result).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
  expect(JSON.stringify(result)).not.toContain('unprinted-diagnostic-sentinel');
 }
 expect(classifyProof({ status: 999999, stderr: 'P5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard\n' },nonce)).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: null, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
 const hostile = Object.defineProperty({},'code',{ get() { throw new Error('unprinted-diagnostic-sentinel'); } });
 expect(classifyProof({ status: null, error: hostile },nonce)).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'spawn', code: 'OTHER', exitStatus: null, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
});
it('keeps diagnostic framing out of success and shares the closed bootstrap phase inventory', () => {
 expect(classifyProof({ status: 0, stdout: JSON.stringify(validReport()), stderr: '' },nonce)).toEqual({ kind: 'clean', report: validReport() });
 expect(classifyProof({ status: 0, stdout: JSON.stringify(validReport()), stderr: 'P5_PROOF_INFRASTRUCTURE_BLOCKED:load_guard\n' },nonce).kind).toBe('protocol_invalid');
 expect(require('./runtimeBootstrap.cjs').bootstrapPhases).toEqual(['register_ts','load_guard','load_scenario','run_scenario','write_report']);
});
it('shows bounded diagnostic enums in assertion output without showing discarded sentinel data', () => {
 const result = classifyProof({ status: null, error: { code: 'EACCES', message: 'unprinted-diagnostic-sentinel' } },nonce);
 let message = '';
 try { expectClean(result); } catch (error) { message = error instanceof Error ? error.message : ''; }
 expect(message).toContain('diagnostic'); expect(message).toContain('EACCES');
 expect(message).not.toContain('unprinted-diagnostic-sentinel');
});
it('classifies only exact known own-guard sentinels and allowlisted child codes without leaking data', () => {
 const bootstrap = require('./runtimeBootstrap.cjs');
 expect(bootstrap.classifyBootstrapFailure).toEqual(expect.any(Function));
 const classify = bootstrap.classifyBootstrapFailure;
 for (const name of [...controlNames,'protected_read']) {
  expect(classify(new Error('P5_RUNTIME_DENIED:' + name))).toBe('guard_' + name);
  expect(classifyProof({ status: 2, stderr: `P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_${name}\n` },nonce)).toEqual({
   kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: 'load_scenario', bootstrapFailure: 'guard_' + name, readCategory: null },
  });
 }
 for (const code of ['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ERR_ACCESS_DENIED','EACCES','EPERM','ERR_INVALID_ARG_TYPE']) expect(classify({ code, message: 'unprinted-diagnostic-sentinel' })).toBe(code);
 for (const error of [new Error('P5_RUNTIME_DENIED:protected_read\nextra'), new Error('P5_RUNTIME_DENIED:unprinted-diagnostic-sentinel'), { code: 'unprinted-diagnostic-sentinel', message: 'unprinted-diagnostic-sentinel' }, undefined]) expect(classify(error)).toBe('OTHER');
 const hostile = Object.defineProperty(new Error(),'message',{ get() { throw new Error('unprinted-diagnostic-sentinel'); } });
 expect(classify(hostile)).toBe('OTHER'); expect(() => classifyScenarioError(hostile)).not.toThrow();
 expect(classifyScenarioError(hostile)).toBe('infrastructure_blocked');
 for (const stderr of ['P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:unprinted-diagnostic-sentinel\n','P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_protected_read:extra\n','P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_protected_read\nextra']) {
  const result = classifyProof({ status: 2, stderr },nonce);
  expect(result).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
  expect(JSON.stringify(result)).not.toContain('unprinted-diagnostic-sentinel');
 }
});
it('reports only closed categories for an already denied read and never trusts unknown metadata', () => {
 const classify = require('./runtimeBootstrap.cjs').classifyReadCategory;
 expect(classify).toEqual(expect.any(Function));
 for (const location of ['inside_repo','outside_repo']) for (const input of ['string','url','buffer','fd','other']) for (const syntax of ['plain','file_url','windows_namespace']) {
  const error = Object.assign(new Error('P5_RUNTIME_DENIED:protected_read'), { p5ReadCategory: { location, input, syntax } });
  expect(classify(error)).toBe(`${location}:${input}:${syntax}`);
  expect(classifyProof({ status: 2, stderr: `P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_protected_read:${location}:${input}:${syntax}\n` },nonce)).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: 'load_scenario', bootstrapFailure: 'guard_protected_read', readCategory: `${location}:${input}:${syntax}` } });
 }
 const valid = { location: 'inside_repo', input: 'url', syntax: 'file_url' };
 for (const metadata of [undefined, { ...valid, extra: 'unprinted-diagnostic-sentinel' }, { ...valid, location: 'unprinted-diagnostic-sentinel' }, Object.defineProperty({}, 'location', { get() { throw new Error('unprinted-diagnostic-sentinel'); } })]) {
  expect(classify(Object.assign(new Error('P5_RUNTIME_DENIED:protected_read'), { p5ReadCategory: metadata }))).toBeNull();
 }
 expect(classify(Object.assign(new Error('other'), { p5ReadCategory: valid }))).toBeNull();
 for (const stderr of ['P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:OTHER:inside_repo:url:file_url\n','P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_protected_read:inside_repo:url:unprinted-diagnostic-sentinel\n','P5_PROOF_INFRASTRUCTURE_BLOCKED:load_scenario:guard_protected_read:inside_repo:url:file_url:extra\n']) {
  const result = classifyProof({ status: 2, stderr },nonce);
  expect(result).toEqual({ kind: 'infrastructure_blocked', diagnostic: { phase: 'classify', code: 'OTHER', exitStatus: 2, bootstrapPhase: null, bootstrapFailure: null, readCategory: null } });
  expect(JSON.stringify(result)).not.toContain('unprinted-diagnostic-sentinel');
 }
});
it('distinguishes explicit proof assertions from arbitrary asynchronous framework or policy rejection', () => {
 expect(classifyScenarioError(new Error('P5_PROOF_ASSERTION_FAILED'))).toBe('assertion_failed');
 for (const error of [new Error('standing policy denial'),new Error('framework error'),undefined,{ message: 'P5_PROOF_ASSERTION_FAILED' }]) {
  expect(classifyScenarioError(error)).toBe('infrastructure_blocked');
 }
});
