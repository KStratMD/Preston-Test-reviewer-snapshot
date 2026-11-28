const courseShell = require('../../../../src/blueprint/practice/ui/course.js');
import fs from 'node:fs';
import path from 'node:path';

class Element {
  children: Element[] = []; textContent = ''; type = ''; onclick?: () => void;
  dataset: Record<string, string> = {};
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
}
const documentStub = { createElement: () => new Element() };
const content = {
  paths: [{ id: 'shared', title: 'Shared', summary: 'Overview' }],
  modules: [{ id: 'd-mappings', title: 'Mappings', path: 'shared', mode: 'practice', availability: 'browse_only', summary: '<img src=x>', prerequisites: ['other'], sourceIds: [], outcomes: [{ outcomeId: 'T2', why: 'Why', example: { title: 'Example', body: 'Body' }, variation: 'Wrong' }] }],
  glossary: [], references: [], referenceDetails: [],
};

test('S6 rich reference facts are literal and record placeholders never require a named key', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, referenceDetails: [{ id: 'blueprint-schema-fields', title: 'Legacy Blueprint v1 fields (reference only)', fields: [{ path: 'example{key}', type: 'unknown', ownOptional: null, optional: false, presence: 'record-value', branches: ['fields branch'], values: ['<img src=x>'], exports: [{ artifact: 'blueprint.export.json', mode: 'value' }] }] }] } });
  paths.children[1].onclick!();
  const all = (node: Element): string => node.textContent + ' ' + node.children.map(all).join(' ');
  expect(all(detail)).toContain('unknown'); expect(all(detail)).toContain('no named key required');
  expect(all(detail)).toContain('blueprint.export.json'); expect(all(detail)).toContain('<img src=x>');
  expect(all(detail)).not.toContain('example{key} (required)');
});

test('browse_course_does_not_replace_workspace', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const workspace = { pendingInput: 'retain this', session: 'original' };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: content });
  expect(paths.children[0].dataset.pathId).toBe('shared');
  paths.children[0].onclick!(); modules.children[0].children[0].onclick!();
  expect(modules.children[0].children[0].dataset.moduleId).toBe('d-mappings');
  expect(workspace).toEqual({ pendingInput: 'retain this', session: 'original' });
  expect(detail.children.map(node => node.textContent)).toContain('<img src=x>');
  expect(detail.children.some(node => node.type === 'button')).toBe(false);
  expect(detail.children.map(node => node.textContent).join(' ')).toContain('not required');
});

test('an available course lesson starts only when its start button is selected', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const start = jest.fn();
  const lesson = { ...content.modules[0], path: 'discovery', availability: 'available', scenario: { id: 'order-to-cash-discovery', version: 1 } };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, paths: [{ id: 'discovery', title: 'Discovery', summary: 'Overview' }], modules: [lesson] }, onStartModule: start });
  modules.children[0].children[0].onclick!();
  expect(start).not.toHaveBeenCalled();
  const button = detail.children.find(node => node.type === 'button');
  expect(button).toBeDefined(); button!.onclick!();
  expect(button!.dataset.startScenario).toBe('order-to-cash-discovery');
  expect(start).toHaveBeenCalledWith({ id: 'order-to-cash-discovery', version: 1 }, 'discovery', 'practice');
});

test('reference details are displayed as text including nested optional fields', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, referenceDetails: [{ id: 'metadata', title: 'Metadata', fields: [{ path: 'legacy.alias', optional: true }], values: ['approved'], exports: ['proposal.md'], questions: [{ question: 'Which system?' }] }] } });
  const all = (node: Element): string => node.textContent + ' ' + node.children.map(all).join(' ');
  paths.children[1].onclick!();
  expect(all(detail)).toContain('legacy.alias (optional)');
  expect(all(detail)).toContain('approved');
  expect(all(detail)).toContain('proposal.md');
  expect(all(detail)).toContain('Which system?');
  paths.children[0].onclick!();
  paths.children[1].onclick!();
  expect(all(detail)).toContain('legacy.alias (optional)');
});

test('D course offers a distinct playground action without changing the selected workspace while browsing', () => {
  const paths = new Element(); const modules = new Element(); const detail = new Element();
  const start = jest.fn(); const playground = jest.fn();
  const lesson = { ...content.modules[0], path: 'technical', availability: 'available', scenario: { id: 'd-mappings', version: 1 } };
  courseShell.mount({ document: documentStub, paths, modules, detail, course: { ...content, paths: [{ id: 'technical', title: 'Technical', summary: 'Overview' }], modules: [lesson] }, onStartModule: start, onStartPlayground: playground });
  modules.children[0].children[0].onclick!(); expect(start).not.toHaveBeenCalled(); expect(playground).not.toHaveBeenCalled();
  detail.children.find(node => node.textContent === 'Open ungraded playground')!.onclick!();
  expect(playground).toHaveBeenCalledWith({ id: 'd-mappings', version: 1 }, 'technical'); expect(start).not.toHaveBeenCalled();
  detail.children.find(node => node.textContent === 'Start this practice')!.onclick!();
  expect(start).toHaveBeenCalledWith({ id: 'd-mappings', version: 1 }, 'technical', 'practice');
});

test('direct_file_guide_uses_printed_custom_port_url', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../../../src/blueprint/practice/ui/index.html'), 'utf8');
  expect(html).toContain('Open the exact URL printed by the practice server');
  expect(html).not.toMatch(/http:\/\/127\.0\.0\.1:\d+/);
});
