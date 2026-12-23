import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { loadCurriculum } from '../../../../src/blueprint/practice/curriculum';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';

const root = path.resolve(__dirname, '../../../..');
const blueprint = path.join(root, 'src/blueprint');
const tutorial = path.join(blueprint, 'tutorial');

describe('legacy graded tutorial exclusion', () => {
  it('ships no historical graded tutorial modules or UI', () => {
    for (const name of ['catalog', 'grade', 'scenarios', 'simulation', 'reference', 'service', 'server']) {
      expect(fs.existsSync(path.join(tutorial, `${name}.ts`))).toBe(false);
    }
    expect(fs.existsSync(path.join(tutorial, 'ui'))).toBe(false);
    // The bound checker is deliberately retained; it is not a learning surface.
    expect(fs.readdirSync(tutorial).sort()).toEqual(['limits.ts']);
  });

  it('keeps only the pure tutorial limits imports and the practice grader in Blueprint source', () => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || /^(holdout-restricted|private-evals|\.codex|\.env.*)$/.test(entry.name)) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.(ts|js|cjs|mjs|html)$/.test(entry.name)) sources.push(file);
      }
    };
    walk(blueprint);
    const importers: string[] = [];
    for (const file of sources) {
      const text = fs.readFileSync(file, 'utf8');
      // Includes static/dynamic imports, require targets and literal route/asset paths.
      for (const match of text.matchAll(/["'`]([^"'`\r\n]*\btutorial\/[^"'`\r\n]*)["'`]/g)) {
        expect(match[1]).toMatch(/^(?:\.\.\/)+tutorial\/limits$/);
        expect(path.resolve(path.dirname(file), match[1])).toBe(path.join(tutorial, 'limits'));
        importers.push(path.relative(blueprint, file).replace(/\\/g, '/'));
      }
    }
    expect(importers.sort()).toEqual(['design/suggestions/pending.ts', 'practice/grader.ts', 'practice/practiceOperations.ts', 'workbench/worker.ts']);
    expect(sources.filter(file => /^grad(?:e|er|ing)\./.test(path.basename(file)))
      .map(file => path.relative(blueprint, file).replace(/\\/g, '/')).sort()).toEqual(['practice/grader.ts']);
  });

  it('launches graded learning only through practice and binds every course activity to a practice scenario', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(scripts['blueprint:practice']).toBe('node scripts/blueprint-practice.cjs');
    expect(Object.entries(scripts).filter(([name, command]) => /tutorial/i.test(`${name} ${command}`))).toEqual([]);
    const launch = fs.readFileSync(path.join(root, 'scripts/blueprint-practice.cjs'), 'utf8');
    expect(launch).toContain("require('../src/blueprint/standalone/launch.ts').launch('practice')");
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const course = loadCurriculum(undefined, repository).course;
    const learning = course.modules.filter(module => module.mode === 'practice' || module.mode === 'simulation');
    expect(learning.length).toBeGreaterThan(0);
    for (const module of learning) {
      if (module.mode === 'practice' || module.mode === 'simulation') {
        expect(repository.list()).toContainEqual(expect.objectContaining({ id: module.scenario.id, version: module.scenario.version }));
      }
    }
  });

  it('both shipped local hosts refuse legacy tutorial pages, assets and grading routes without dispatch', async () => {
    const handle = jest.fn(async () => ({ status: 200, body: { ok: true } }));
    for (const host of [createPracticeServer({ api: { handle } }), createWorkbenchServer({ api: { handle } })]) {
      await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
      const port = (host.address() as AddressInfo).port;
      let token = '';
      const call = (route: string, method = 'GET') => new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: {
          'X-Practice-Token': token, 'X-Workbench-Token': token,
          'X-Practice-Session': 'a'.repeat(64), 'X-Workbench-Session': 'a'.repeat(64),
          ...(method === 'POST' ? { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' } : {}),
        } }, res => {
          let text = ''; res.on('data', chunk => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        });
        req.on('error', reject); req.end(method === 'POST' ? '{}' : undefined);
      });
      try {
        const home = await call('/'); expect(home.status).toBe(200);
        token = home.text.match(/name="(?:practice|workbench)-token" content="([a-f0-9]{64})"/)?.[1] ?? '';
        expect(token).toMatch(/^[a-f0-9]{64}$/);
        handle.mockClear();
        for (const route of ['/tutorial', '/tutorial/', '/tutorial.js', '/tutorial/index.html', '/api/tutorial/catalog', '/api/tutorial/grade', '/api/blueprint/tutorial/grade', `/api/practice/sessions/${'a'.repeat(64)}/grade`]) {
          for (const method of ['GET', 'POST']) expect((await call(route, method)).status).toBe(404);
        }
        expect(handle).not.toHaveBeenCalled();
      } finally {
        host.closeAllConnections(); await new Promise<void>(resolve => host.close(() => resolve()));
      }
    }
  });
});
