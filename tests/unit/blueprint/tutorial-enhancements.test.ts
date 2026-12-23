import { BlueprintSpecSchema } from '../../../src/blueprint/schema/blueprintSpec';
import { QUESTIONNAIRE } from '../../../src/blueprint/schema/questionnaire';
import { validateBlueprint } from '../../../src/blueprint/validate';
import { exportBlueprint } from '../../../src/blueprint/export/exportBlueprint';
import { fixture } from './helpers';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const collections = [
  'systems',
  'objects',
  'mappings',
  'integrationPaths',
  'goals',
  'backlog',
  'risks',
  'blockers',
  'outcomes',
  'exceptions',
] as const;
const fixed = '2026-09-15T00:00:00.000Z';
const renderMarkdown = (markdown: string): { html: string; text: string } =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        '-e',
        `
  const html = require('marked').marked.parse(require('node:fs').readFileSync(0, 'utf8'));
  const fragment = require('parse5').parseFragment(html);
  const text = node => node.nodeName === '#text' ? node.value : (node.childNodes || []).map(text).join('');
  process.stdout.write(JSON.stringify({ html, text: text(fragment) }));
`,
      ],
      { input: markdown, encoding: 'utf8' },
    ),
  );

it('proves the real renderer recognizes unescaped blocks and ordinary paragraphs', () => {
  expect(renderMarkdown('-- --').html).toContain('<hr>');
  expect(renderMarkdown('    Ordinary paragraph').html).toContain('<pre><code>');
  expect(renderMarkdown('Ordinary paragraph')).toEqual({
    html: '<p>Ordinary paragraph</p>\n',
    text: 'Ordinary paragraph\n',
  });
});

it('preserves five artifact bytes for the unchanged fixed-time v1 fixture', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  const validation = await validateBlueprint(spec);
  const artifacts = exportBlueprint(
    spec,
    validation,
    [],
    {
      contentHash: validation.hash ?? '',
      headSha: 'local',
      reviewStateHash: null,
      registryHash: 'hash',
      derivedAt: fixed,
    },
    null,
    { exportedAt: fixed },
  );
  const ordered = Object.keys(artifacts)
    .sort()
    .map(name => [name, artifacts[name as keyof typeof artifacts]]);
  expect(createHash('sha256').update(JSON.stringify(ordered)).digest('hex')).toMatchInlineSnapshot(
    `"f69a9293cf5fda1e3fbfa1098fb9da361f1e35ade43ee5e697947d9dabcbfd1d"`,
  );
});

it.each(['\t---', '    ~~~', '\tOrdinary paragraph', '    Ordinary paragraph'])(
  'renders indented prose %j as a paragraph, not a code block',
  async input => {
    const spec = BlueprintSpecSchema.parse(fixture());
    spec.architecture.summary = input;
    const validation = await validateBlueprint(spec);
    const proposal = exportBlueprint(
      spec,
      validation,
      [],
      {
        contentHash: validation.hash ?? '',
        headSha: 'local',
        reviewStateHash: null,
        registryHash: 'hash',
        derivedAt: '2026-09-15T00:00:00.000Z',
      },
      null,
    )['proposal.md'];
    const paragraph = proposal.split('## Architecture\n')[1].split('\n')[0];
    // Run the installed ESM renderer through Node rather than Jest's CommonJS transform.
    const { html, text } = renderMarkdown(paragraph);
    expect(html).toMatch(/^<p>/);
    expect(html).not.toContain('<pre>');
    expect(html).not.toContain('&amp;#');
    expect(text.trimEnd()).toBe(input);
  },
);

it.each(collections)('rejects duplicate IDs within %s', async collection => {
  const spec = BlueprintSpecSchema.parse(fixture());
  spec.blockers = [{ id: 'blocker', statement: 'Pending evidence', owner: 'owner' }];
  const entries: { id: string }[] = spec[collection];
  expect(entries.length).toBeGreaterThan(0);
  entries.push(structuredClone(entries[0]));
  expect(await validateBlueprint(spec)).toMatchObject({
    ok: false,
    executable: false,
    issues: expect.arrayContaining([`${collection}: duplicate id ${entries[0].id}`]),
  });
});

it('permits an ID reused in different collections', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  spec.goals[0].id = spec.systems[0].id;
  expect((await validateBlueprint(spec)).ok).toBe(true);
});

it('rejects ownership entities that do not resolve to an object', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  spec.ownership.push({ ...spec.ownership[0], entity: 'missing-object' });
  expect(await validateBlueprint(spec)).toMatchObject({
    ok: false,
    executable: false,
    issues: expect.arrayContaining([`ownership[${spec.ownership.length - 1}]: unknown object missing-object`]),
  });
});

it('explains that v1 transformations are recorded and not executed', () => {
  expect(QUESTIONNAIRE.find(q => q.path === 'transformations')?.question).toMatch(/recorded.*not executed.*v1/i);
});

it('keeps declared business rules out of golden mapping execution', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  const baseline = await validateBlueprint(spec);
  spec.transformations.push({ operation: 'intentionally-not-an-executable-operation' });
  const declared = await validateBlueprint(spec);
  expect(declared.ok).toBe(baseline.ok);
  expect(declared.reasons).toEqual(baseline.reasons);
  expect(declared.hash).not.toBe(baseline.hash);
});

it.each([
  ['~~~', '&#126;~~'],
  ['---', '&#45;--'],
  ['- item', '&#45; item'],
  ['-- --', '&#45;- --'],
  ['--  --', '&#45;-  --'],
  ['  --\t--', '  &#45;-\t--'],
  ['+ item', '&#43; item'],
  ['1. item', '1&#46; item'],
  ['===', '&#61;=='],
  ['  ~~~', '  &#126;~~'],
  ['   - item', '   &#45; item'],
  ['\t---', '&#9;&#45;--'],
  ['  + item', '  &#43; item'],
  ['  12. item', '  12&#46; item'],
  ['   ===', '   &#61;=='],
  ['-', '&#45;'],
  ['+', '&#43;'],
  ['1.', '1&#46;'],
  ['  -', '  &#45;'],
  ['   +', '   &#43;'],
  ['  1.', '  1&#46;'],
])('escapes the bare block marker %j in standalone proposal text', async (input, escaped) => {
  const spec = BlueprintSpecSchema.parse(fixture());
  spec.architecture.summary = input;
  spec.proposalInputs.pricingPlaceholder = input;
  const validation = await validateBlueprint(spec);
  const proposal = exportBlueprint(
    spec,
    validation,
    [],
    {
      contentHash: validation.hash ?? '',
      headSha: 'local',
      reviewStateHash: null,
      registryHash: 'hash',
      derivedAt: '2026-09-15T00:00:00.000Z',
    },
    null,
  )['proposal.md'];
  expect(proposal).toContain(`## Architecture\n${escaped}\n`);
  expect(proposal).toContain(`## Pricing\n${escaped}\n`);
  expect(proposal).toContain('```mermaid\n');
  expect(proposal).toContain('| System | Role |');
  for (const heading of ['Architecture', 'Pricing']) {
    const paragraph = proposal.split(`## ${heading}\n`)[1].split('\n')[0];
    const rendered = renderMarkdown(paragraph);
    expect(rendered.html).toMatch(/^<p>/);
    expect(rendered.html).not.toMatch(/<(?:hr|pre|ul|ol|h[1-6])\b/);
    expect(rendered.text.trim()).toBe(input.trim());
  }
});

it('retains intentional tables and the Mermaid fence in rendered proposals', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  const validation = await validateBlueprint(spec);
  const proposal = exportBlueprint(
    spec,
    validation,
    [],
    {
      contentHash: validation.hash ?? '',
      headSha: 'local',
      reviewStateHash: null,
      registryHash: 'hash',
      derivedAt: fixed,
    },
    null,
  )['proposal.md'];
  const rendered = renderMarkdown(proposal);
  expect(rendered.html).toContain('<table>');
  expect(rendered.html).toContain('class="language-mermaid"');
});
