import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { buildGraph } from './docs-graph.mjs';

// Runs Docs/css/docs-links.js (the browser script) against a real graph, with linkedom
// standing in for the browser DOM and fetch answered from buildGraph().

let tmpDir: string;
const page = (title: string, attrs: string, body = '') =>
  `<!DOCTYPE html><html><head><title>${title}</title></head><body><article ${attrs}>${body}</article></body></html>`;

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'links-test-'));
  await mkdir(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup'), { recursive: true });
  await mkdir(resolve(tmpDir, 'audits'), { recursive: true });
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup/index.html'),
    page('Sprint 0 index', 'data-doc-type="phase-index"', '<a href="sprint.html">sprint</a>'));
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup/sprint.html'),
    page('Sprint 0', 'data-doc-type="sprint-plan" data-epic="v1" data-phase="0" data-sprint="0"'));
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup/retro.html'),
    page('Retro 0', 'data-doc-type="retrospective" data-epic="v1" data-phase="0" data-sprint="0"'));
  await writeFile(resolve(tmpDir, 'audits/audit-a.html'),
    page('Audit A', 'data-doc-type="audit"', '<a href="../epics/v1/phase-0/sprint-0-setup/sprint.html">s0</a>'));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function renderAt(path: string) {
  const script = await readFile(resolve(__dirname, '../css/docs-links.js'), 'utf-8');
  const graph = buildGraph(tmpDir);
  const { window, document } = parseHTML(await readFile(resolve(tmpDir, path), 'utf-8'));
  let settle!: () => void;
  const settled = new Promise<void>(r => (settle = r));
  const fetch = (url: string) => {
    expect(url).toBe('/_derived/docs-graph.json');
    return Promise.resolve({ ok: true, json: () => graph }).finally(() => setTimeout(settle, 0));
  };
  runInNewContext(script, { window, document, location: new URL('http://docs.test/' + path), fetch, setTimeout });
  await settled;
  const sections: Record<string, string[]> = {};
  for (const d of document.querySelectorAll('details.derived-links')) {
    sections[d.querySelector('summary')!.textContent!.replace(/ \(\d+\)$/, '')] =
      [...d.querySelectorAll('li > a')].map(a => a.getAttribute('href')!);
  }
  return sections;
}

describe('docs-links.js', () => {
  it('shows an index the docs in its directory it does not link', async () => {
    const s = await renderAt('epics/v1/phase-0/sprint-0-setup/index.html');
    expect(s['Also in this directory']).toEqual(['/epics/v1/phase-0/sprint-0-setup/retro.html']);
  });

  it('shows a sprint plan what links to it and its unlinked sprint-mates', async () => {
    const s = await renderAt('epics/v1/phase-0/sprint-0-setup/sprint.html');
    expect(s['Linked from'].sort()).toEqual(['/audits/audit-a.html', '/epics/v1/phase-0/sprint-0-setup/index.html']);
    expect(s['Same sprint, not linked above']).toEqual(['/epics/v1/phase-0/sprint-0-setup/retro.html']);
  });
});
