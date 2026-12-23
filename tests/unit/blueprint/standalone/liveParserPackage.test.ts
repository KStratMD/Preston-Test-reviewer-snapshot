import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SourceFormatSchema } from '../../../../src/blueprint/discovery/contracts';

const root = path.resolve(__dirname, '../../../..');
const builder = new URL('scripts/blueprint-standalone/build.mjs', pathToFileURL(root + path.sep));
const worker = 'scripts/blueprint-discovery-parser.mjs';
const modules = ['papaparse', 'pdfjs-dist', 'pend', 'sax', 'xml2js', 'xmlbuilder', 'yauzl'];

function sourceProof(code: string): unknown {
  const input = `import { readFileSync } from 'node:fs';
    import * as build from ${JSON.stringify(builder.href)};
    const worker = ${JSON.stringify(worker)};
    const source = readFileSync(worker, 'utf8');
    ${code}`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', input], { cwd: root, encoding: 'utf8' }));
}

test('the declared standalone parser inventory binds every supported format and dependency to its reviewed worker', () => {
  const expected = {
    entry: worker, formats: [...SourceFormatSchema.options, 'zip'],
    dependencies: modules, runtimeImport: 'pdfjs-dist/legacy/build/pdf.mjs',
  };
  const assets = JSON.parse(readFileSync(path.join(root, 'scripts/blueprint-standalone/assets.json'), 'utf8'));
  const pins = JSON.parse(readFileSync(path.join(root, 'scripts/blueprint-standalone/dependency-integrity.json'), 'utf8'));
  expect(sourceProof('console.log(JSON.stringify(build.expectedWorkerInventory()));')).toEqual(expected);
  expect(assets.parserWorker).toBe(expected.entry);
  expect(assets.parserFormats).toEqual(expected.formats);
  expect(pins.parserWorker).toEqual({ dependencies: expected.dependencies, runtimeImport: expected.runtimeImport });
  for (const dependency of modules) expect(pins.dependencies[dependency].shipped.sha256).toMatch(/^[a-f0-9]{64}$/);
});

test('an exact worker loader is refused from another file and an added loader fails in the worker itself', () => {
  expect(sourceProof(`
    console.log(JSON.stringify([
      build.acceptsParserWorkerLoader(worker, source),
      build.acceptsParserWorkerLoader('scripts/blueprint-standalone/launcher-modes.mjs', source),
      build.acceptsParserWorkerLoader(worker, source + "\\nimport('node:http');"),
      build.acceptsParserWorkerLoader(worker, source + "\\nrequire('pdfjs-dist');"),
      build.acceptsParserWorkerLoader(worker, source + "\\nimport 'node:fs';"),
      build.acceptsParserWorkerLoader(worker, source + "\\nexport * from 'node:module';"),
      build.acceptsParserWorkerLoader(worker, source + "\\nimport fs = require('node:fs');"),
      build.acceptsParserWorkerLoader(worker, source + "\\nmodule.createRequire(import.meta.url);"),
      build.acceptsParserWorkerLoader(worker, source + "\\nprocess.getBuiltinModule('node:fs');"),
      build.acceptsParserWorkerLoader(worker, source.replace('pdfjs-dist/legacy/build/pdf.mjs', './unreviewed.mjs'))
    ]));
  `)).toEqual([true, false, false, false, false, false, false, false, false, false]);
});
