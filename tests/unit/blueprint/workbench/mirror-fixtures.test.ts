import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const fixtures = [
  'tests/fixtures/blueprint-tutorial/busy-worker.cjs',
  'tests/fixtures/blueprint-workbench/timeout-preload.cjs',
  'tests/fixtures/blueprint-workbench/never-ready.cjs',
  'tests/fixtures/blueprint-workbench/synthetic-closure.cjs',
  'tests/fixtures/blueprint-workbench/synthetic-edge.cjs',
  'tests/fixtures/blueprint-practice/worker-preload.cjs',
];
const allowlistPath='scripts/reviewer-mirror.allowlist.json';
const configPath='playwright.blueprint-workbench.config.cjs';
const builderPath='scripts/build-reviewer-mirror.mjs';
const checkerPath='scripts/check-mirror-reproducibility.mjs';
const manifestPath='scripts/reviewer-mirror.test-manifest.json';
const cleanup = (root:string) => { if(path.dirname(root)!==path.resolve(os.tmpdir()) || !path.basename(root).startsWith('p2c-mirror-')) throw new Error('unexpected temp path'); fs.rmSync(root,{recursive:true,force:true}); };
const paths = (root:string, allowlist:unknown):string[] => {
  const source=`import {selectFiles} from ${JSON.stringify(pathToFileURL(path.resolve(builderPath)).href)}; process.stdout.write(JSON.stringify(selectFiles(process.argv[1],JSON.parse(process.argv[2]))));`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',source,root,JSON.stringify(allowlist)],{encoding:'utf8',timeout:10000});
  if(child.status!==0) throw new Error('synthetic selection failed'); return JSON.parse(child.stdout);
};
it('selects exact Blueprint fixtures and ordinary closure while excluding a synthetic private sentinel', () => {
  const allowlist=JSON.parse(fs.readFileSync(allowlistPath,'utf8')); const root=fs.mkdtempSync(path.join(os.tmpdir(),'p2c-mirror-'));
  try {
    const excluded=[['tests','e2e','private-synthetic.spec.ts'].join('/'),['public','Squire-Executive-Package-v2','private-synthetic.txt'].join('/')];
    const sample=[...fixtures,'scripts/blueprint-workbench.cjs','src/blueprint/workbench/compute.ts','tests/unit/blueprint/workbench/compute.test.ts','tests/unit/blueprint/helpers.ts',configPath,...excluded];
    for(const name of sample){const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'synthetic');}
    const selected=paths(root,allowlist); for(const name of sample.slice(0,fixtures.length+5)) expect(selected).toContain(name);
    for(const name of excluded) expect(selected).not.toContain(name);
    for(const omitted of [fixtures[0],fixtures[1]]) {const reduced={...allowlist,include:allowlist.include.filter((entry:string)=>entry!==omitted)}; expect(paths(root,reduced)).not.toContain(omitted);}
  } finally {cleanup(root);}
});
it('requires the timeout preload and the other exact fixture files at their configured paths', () => {
  for(const fixture of fixtures) expect(fs.existsSync(fixture)).toBe(true);
  const config=fs.readFileSync(configPath,'utf8'); expect(config).toContain("require('./tests/fixtures/blueprint-workbench/timeout-preload.cjs')");
  const preload=fs.readFileSync(fixtures[1],'utf8'); expect(preload).toContain('../blueprint-tutorial/busy-worker.cjs');
  const worker=fs.readFileSync(fixtures[2],'utf8'); expect(worker).toContain('./synthetic-edge.cjs');
  const closure=fs.readFileSync(fixtures[3],'utf8'); expect(closure).toContain('tests/fixtures/blueprint-workbench/never-ready.cjs');
  const edge=fs.readFileSync(fixtures[4],'utf8'); expect(edge).toContain("'.' + 'env-' + 'obviously-fake'");
});
it('selects worker and launcher probes even when the dynamic-read detector misses them', () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'p2c-mirror-')); const allowlist=fs.readFileSync(allowlistPath,'utf8'); const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  const probes=['tests/unit/blueprint/workbench/compute.test.ts','tests/unit/blueprint/workbench/launcher.test.ts'];
  const gate='tests/unit/blueprint/workbench/mirror-fixtures.test.ts';
  const write=(name:string,contents:string) => {const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,contents);};
  const list=() => {const result=spawnSync(process.execPath,[path.resolve(checkerPath),'--root',root,'--list'],{encoding:'utf8',timeout:10000});if(result.status!==0) throw new Error('synthetic detector failed');return result.stdout.split(/\r?\n/).filter(Boolean);};
  try {
    write(allowlistPath,allowlist); write(manifestPath,JSON.stringify(manifest));
    for(const probe of probes) write(probe,fs.readFileSync(probe,'utf8'));
    write(gate,fs.readFileSync(gate,'utf8')); expect(list()).toContain(gate);
    for(const probe of probes) expect(list()).toContain(probe);
    manifest.additionalProbes=manifest.additionalProbes.filter((probe:string)=>!probes.includes(probe)); write(manifestPath,JSON.stringify(manifest));
    for(const probe of probes) expect(list()).not.toContain(probe);
  } finally {cleanup(root);}
});
