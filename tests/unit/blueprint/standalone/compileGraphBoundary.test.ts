import path from 'node:path';
import ts from 'typescript';

// The nine package roots from design §6 include the shared launcher.
const roots = [
  'src/blueprint/practice/server.ts',
  'src/blueprint/practice/worker.ts',
  'src/blueprint/workbench/server.ts',
  'src/blueprint/workbench/worker.ts',
  'src/blueprint/workbench/api.ts',
  'src/blueprint/workbench/sessions.ts',
  'src/blueprint/workbench/compute.ts',
  'src/blueprint/engagement/authoring.ts',
  'src/blueprint/standalone/launch.ts',
];

it('package compile closure excludes application type barrels and connector contracts', () => {
  const root = process.cwd();
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
  expect(config.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  expect(parsed.errors).toEqual([]);
  // createProgram follows the compiler's resolved imports and re-exports,
  // including type-only edges. Use explicit roots rather than inherited include.
  const program = ts.createProgram(roots.map(file => path.join(root, file)), parsed.options);
  const closure = program.getSourceFiles()
    .map(file => path.relative(root, file.fileName).split(path.sep).join('/'))
    .filter(file => file.startsWith('src/'))
    .sort();
  expect(closure).toEqual(expect.arrayContaining(roots));
  expect(closure).toContain('src/domain/mapping/TransformationKernel.ts');
  expect(closure).toContain('src/domain/mapping/MappingContract.ts');
  expect(closure.filter(file => file.startsWith('src/types/') || file === 'src/interfaces/IConnector.ts')).toEqual([]);
  expect(closure).toEqual(expect.arrayContaining([
    'src/domain/mapping/MappingTypes.ts',
    'src/domain/mapping/MappingCardinalityTypes.ts',
  ]));
}, 30000);
