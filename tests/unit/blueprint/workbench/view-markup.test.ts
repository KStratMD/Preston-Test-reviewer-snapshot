import { readFileSync } from 'node:fs';
import path from 'node:path';

it('keeps authoring markup in a trusted fragment referenced by the shell', () => {
  const dir = path.resolve('src/blueprint/workbench/ui');
  const fragmentPath = path.join(dir, 'view.html');
  expect(require('node:fs').existsSync(fragmentPath)).toBe(true);
  const fragment = readFileSync(fragmentPath, 'utf8');
  const shell = readFileSync(path.join(dir, 'index.html'), 'utf8');
  expect(fragment).toContain('id="context-form"');
  expect(fragment).toContain('id="readiness-list"');
  expect(shell).toContain('<!-- WORKBENCH_VIEW -->');
  expect(shell).not.toContain('id="context-form"');
  const assembled = shell.replace('<!-- WORKBENCH_VIEW -->', fragment);
  expect(assembled.match(/\bid="status"/g)).toHaveLength(1);
});
