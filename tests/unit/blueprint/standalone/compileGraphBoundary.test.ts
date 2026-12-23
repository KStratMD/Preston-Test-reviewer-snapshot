import path from 'node:path';
import ts from 'typescript';

const intakeParserModules = [
  'admission', 'bytes', 'csv', 'docx', 'liveArchive', 'ooxml', 'operatorOriginals', 'packetBuilder',
  'pdf', 'text', 'workerHost', 'workerJob', 'xlsx', 'xml', 'xmlBounds', 'zipBounds',
].map(name => 'src/blueprint/discovery/extraction/' + name + '.ts').sort();

it('package compile closure excludes application type barrels and connector contracts', () => {
  const root = process.cwd();
  const configFile = path.join(root, 'scripts/blueprint-standalone/tsconfig.json');
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  expect(config.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configFile));
  expect(parsed.errors).toEqual([]);
  // createProgram follows the compiler's resolved imports and re-exports,
  // including type-only edges and the package's explicit worker job root.
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const closure = program.getSourceFiles()
    .map(file => path.relative(root, file.fileName).split(path.sep).join('/'))
    .filter(file => file.startsWith('src/'))
    .sort();
  expect(closure).toContain('src/domain/mapping/TransformationKernel.ts');
  expect(closure).toContain('src/domain/mapping/MappingContract.ts');
  expect(closure.filter(file => /^src\/blueprint\/discovery\/l1(?:Comparison|Binding|MsiBinding|Prospective)/.test(file))).toEqual([]);
  expect(closure.filter(file => /^src\/blueprint\/discovery\/extraction\//.test(file))).toEqual(intakeParserModules);
  expect(closure.filter(file => file.startsWith('src/types/') || file === 'src/interfaces/IConnector.ts')).toEqual([]);
  expect(closure).toEqual(expect.arrayContaining([
    'src/domain/mapping/MappingTypes.ts',
    'src/domain/mapping/MappingCardinalityTypes.ts',
  ]));
}, 30000);
