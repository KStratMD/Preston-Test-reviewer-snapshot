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
  for (const id of ['repair-panel', 'repair-preview', 'repair-preview-meta', 'repair-before', 'repair-after', 'repair-confirm', 'repair-cancel', 'ai-evidence-review']) {
    expect(assembled.match(new RegExp(`\\bid="${id}"`, 'g'))).toHaveLength(1);
  }
  expect(shell).toContain('<button type="button" id="repair-confirm" class="bp-primary">Apply this repair</button>');
  expect(shell).toContain('<button type="button" id="repair-cancel">Cancel repair</button>');
  expect(shell).toContain('<pre id="repair-before" class="bp-repair-value" tabindex="0"></pre>');
  expect(shell).toContain('<pre id="repair-after" class="bp-repair-value" tabindex="0"></pre>');
});
