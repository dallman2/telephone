import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildGraph, backlinks, unlistedChildren, resolveHref } from './docs-graph.mjs';

let tmpDir: string;

const page = (title: string, attrs: string, body = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>${title}</title></head>
<body><article ${attrs}>${body}</article></body></html>`;

// A phase whose index lists the sprint but not the retrospective that landed beside it,
// an audit elsewhere that cites the sprint, and a directory with no index at all.
beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'graph-test-'));
  await mkdir(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup'), { recursive: true });
  await mkdir(resolve(tmpDir, 'audits'), { recursive: true });
  await mkdir(resolve(tmpDir, 'references/notes'), { recursive: true });
  await mkdir(resolve(tmpDir, 'templates'), { recursive: true });
  await writeFile(resolve(tmpDir, 'index.html'), page('Docs', 'data-doc-type="root-index"', '<a href="epics/v1/phase-0/">phase 0</a>'));
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/index.html'),
    page('Phase 0', 'data-doc-type="phase-index" data-epic="v1" data-phase="0"', '<a href="sprint-0-setup/sprint.html#tasks">sprint</a>'));
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup/sprint.html'),
    page('Sprint 0', 'data-doc-type="sprint-plan" data-epic="v1" data-phase="0" data-sprint="0" data-status="active"'));
  await writeFile(resolve(tmpDir, 'epics/v1/phase-0/sprint-0-setup/retro.html'),
    page('Retro 0', 'data-doc-type="retrospective" data-epic="v1" data-phase="0" data-sprint="0" data-status="completed"'));
  await writeFile(resolve(tmpDir, 'audits/audit-a.html'),
    page('Audit A', 'data-doc-type="audit" data-epic="v1"', '<a href="../epics/v1/phase-0/sprint-0-setup/sprint.html">s0</a> <a href="https://example.com/x.html">ext</a>'));
  await writeFile(resolve(tmpDir, 'references/notes/n.html'), page('Note', 'data-doc-type="reference" data-epic="v1"'));
  await writeFile(resolve(tmpDir, 'templates/sprint-plan.html'), page('Template', 'data-doc-type="sprint-plan" data-epic="EPIC_NAME"'));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('resolveHref', () => {
  it('resolves relative doc links and directory links, and drops everything else', () => {
    expect(resolveHref('a/b/c.html', '../d.html#x')).toBe('a/d.html');
    expect(resolveHref('a/c.html', 'sub/')).toBe('a/sub/index.html');
    expect(resolveHref('a/c.html', 'https://example.com/y.html')).toBeNull();
    expect(resolveHref('a/c.html', 'mailto:x@example.com')).toBeNull();
    expect(resolveHref('a/c.html', '#top')).toBeNull();
    expect(resolveHref('a/c.html', 'data.json')).toBeNull();
    expect(resolveHref('c.html', '../../outside.html')).toBeNull();
  });
});

describe('buildGraph', () => {
  it('records metadata and outbound links, skipping templates', () => {
    const graph = buildGraph(tmpDir);
    expect(graph.docs['epics/v1/phase-0/sprint-0-setup/sprint.html'])
      .toMatchObject({ title: 'Sprint 0', docType: 'sprint-plan', epic: 'v1', phase: '0', sprint: '0', status: 'active' });
    expect(graph.docs['audits/audit-a.html'].links).toEqual(['epics/v1/phase-0/sprint-0-setup/sprint.html']);
    expect(Object.keys(graph.docs).some(p => p.startsWith('templates/'))).toBe(false);
  });

  it('inverts links into backlinks', () => {
    expect(backlinks(buildGraph(tmpDir))['epics/v1/phase-0/sprint-0-setup/sprint.html'].sort())
      .toEqual(['audits/audit-a.html', 'epics/v1/phase-0/index.html']);
  });

  it('finds what an index does not list', () => {
    const graph = buildGraph(tmpDir);
    expect(unlistedChildren(graph, 'epics/v1/phase-0/sprint-0-setup').docs)
      .toEqual(['epics/v1/phase-0/sprint-0-setup/retro.html', 'epics/v1/phase-0/sprint-0-setup/sprint.html']);
    expect(unlistedChildren(graph, '').dirs.sort()).toEqual(['audits', 'epics', 'references']);
  });

  it('re-parses only files whose mtime changed', () => {
    const cache = new Map();
    buildGraph(tmpDir, cache);
    const before = cache.get('audits/audit-a.html');
    buildGraph(tmpDir, cache);
    expect(cache.get('audits/audit-a.html')).toBe(before);
  });
});
