import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

test('keeps the selected artifact when a replacement package finishes after selection', async () => {
  class Element {
    value = ''; textContent = ''; disabled = false; elements: Element[] = []; options: Element[] = [];
    listeners: Record<string, (event?: unknown) => unknown> = {};
    addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners[type] = listener; }
    closest() { return { querySelectorAll: () => [] }; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option: Element) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
  }
  const nodes: Record<string, Element> = {};
  const get = (id: string) => nodes[id] ??= new Element();
  const document = { querySelector: () => ({ content: 'launch' }), getElementById: get, createElement: () => new Element() };
  let finish: (result: unknown) => void = () => {};
  const life = { state: () => ({ session: { sessionId: 'session' } }), generatePackage: () => new Promise(resolve => { finish = resolve; }) };
  const adapter = { snapshot: () => ({}), subscribe: () => {} };
  const window = { fetch: () => {}, WorkbenchLifecycle: { createLifecycle: () => life }, WorkbenchOrdinaryAdapter: { create: () => adapter }, WorkbenchView: { mount: () => ({}) }, addEventListener: () => {} };
  runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), { document, window });

  const first = get('generate-package').listeners.click() as Promise<void>;
  finish({ ok: true, artifacts: { 'discovery.md': 'old', 'index.html': 'old markup' } }); await first;
  const replacement = get('generate-package').listeners.click() as Promise<void>;
  get('package-artifact').value = 'index.html'; get('package-artifact').listeners.change();
  finish({ ok: true, artifacts: { 'discovery.md': 'safe', 'index.html': '<script>synthetic()</script>' } }); await replacement;
  expect(get('package-artifact').value).toBe('index.html');
  expect(get('package-preview').textContent).toBe('<script>synthetic()</script>');
});
