import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateDocs } from './validate-docs.mjs';

let tmpDir: string;

async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true });
}

const VALID_SPRINT = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Valid Sprint</title></head>
<body>
<article data-doc-type="sprint-plan" data-epic="sample-epic" data-phase="0" data-sprint="0" data-status="planned">
<header><h1>Sprint 0: Test</h1></header>
<section id="objective"><h2>Obj</h2></section>
<section id="execution-plan"><h2>EP</h2>
<ol><li data-task-id="0.1"><input type="checkbox"><div>Task</div></li></ol>
</section>
<section id="verification"><h2>Ver</h2></section>
</article>
<nav class="breadcrumb" aria-label="Breadcrumb"></nav>
</body></html>`;

const MISSING_SECTION = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Bad Sprint</title></head>
<body>
<article data-doc-type="sprint-plan" data-epic="sample-epic" data-phase="0" data-sprint="0" data-status="planned">
<header><h1>Sprint</h1></header>
<section id="objective"><h2>Obj</h2></section>
</article>
<nav class="breadcrumb" aria-label="Breadcrumb"></nav>
</body></html>`;

const BROKEN_LINK = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Broken Link</title></head>
<body>
<article data-doc-type="reference" data-epic="sample-epic">
<header><h1>Ref</h1></header>
<a href="nonexistent.html">broken</a>
</article>
<nav class="breadcrumb" aria-label="Breadcrumb"></nav>
</body></html>`;

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'validate-test-'));
  await ensureDir(resolve(tmpDir, 'epics/sample-epic'));

  await writeFile(resolve(tmpDir, 'valid.html'), VALID_SPRINT);
  await writeFile(resolve(tmpDir, 'missing-section.html'), MISSING_SECTION);
  await writeFile(resolve(tmpDir, 'broken-link.html'), BROKEN_LINK);
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('validateDocs', () => {
  it('returns zero violations for valid docs', async () => {
    const { violations, filesValid } = await validateDocs({ docsRoot: tmpDir });
    expect(filesValid).toBeGreaterThanOrEqual(1);
    expect(violations.filter(v => v.file === 'valid.html').length).toBe(0);
  });

  it('detects missing required sections', async () => {
    const { violations } = await validateDocs({ docsRoot: tmpDir });
    const fileViolations = violations.filter(v => v.file === 'missing-section.html');
    expect(fileViolations.length).toBeGreaterThan(0);
    expect(fileViolations.some(v => v.violation.includes('execution-plan'))).toBe(true);
    expect(fileViolations.some(v => v.violation.includes('verification'))).toBe(true);
  });

  it('detects broken links', async () => {
    const { violations } = await validateDocs({ docsRoot: tmpDir });
    const linkViolations = violations.filter(v => v.violation.includes('Broken link'));
    expect(linkViolations.length).toBeGreaterThan(0);
  });

  it('reports correct file count', async () => {
    const { filesChecked } = await validateDocs({ docsRoot: tmpDir });
    expect(filesChecked).toBe(3);
  });
});

describe('validateDocs: completed means every task is settled', () => {
  let dir: string;
  const sprint = (status: string, tasks: string, docType = 'sprint-plan') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>S</title></head><body>
<article data-doc-type="${docType}" data-epic="sample-epic" data-phase="0" data-sprint="0" data-status="${status}" data-playbook-name="p">
<header><h1>S</h1></header>
<section id="objective"><h2>O</h2></section><section id="execution-plan"><h2>E</h2><ol>${tasks}</ol></section>
<section id="verification"><h2>V</h2></section><section id="steps"><h2>St</h2></section>
</article><nav class="breadcrumb" aria-label="Breadcrumb"></nav></body></html>`;
  const done = '<li data-task-id="1.1"><input type="checkbox" checked><div>done</div></li>';
  const open = '<li data-task-id="1.2"><input type="checkbox"><div>open</div></li>';
  const struck = '<li data-task-id="1.3"><input type="checkbox"><div><del>retired</del> — superseded by 2.1</div></li>';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'validate-settled-'));
    await ensureDir(resolve(dir, 'epics/sample-epic'));
    await writeFile(resolve(dir, 'completed-open.html'), sprint('completed', done + open));
    await writeFile(resolve(dir, 'completed-struck.html'), sprint('completed', done + struck));
    await writeFile(resolve(dir, 'active-open.html'), sprint('active', done + open));
    await writeFile(resolve(dir, 'playbook-open.html'), sprint('completed', open, 'playbook'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const violationsFor = async (file: string) =>
    (await validateDocs({ docsRoot: dir })).violations.filter(v => v.file === file).map(v => v.violation);

  it('flags a completed doc with an unchecked, unstruck task, naming it', async () => {
    const v = await violationsFor('completed-open.html');
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('1.2');
  });

  it('accepts a completed doc whose open task is struck with <del>', async () => {
    expect(await violationsFor('completed-struck.html')).toEqual([]);
  });

  it('leaves docs that are not completed alone, and exempts playbook checklists', async () => {
    expect(await violationsFor('active-open.html')).toEqual([]);
    expect(await violationsFor('playbook-open.html')).toEqual([]);
  });
});

describe('validateDocs: epics are named, not versioned', () => {
  async function epicViolations(names: string[]) {
    const dir = await mkdtemp(join(tmpdir(), 'validate-epic-names-'));
    try {
      for (const n of names) await ensureDir(resolve(dir, 'epics', n));
      const { violations } = await validateDocs({ docsRoot: dir });
      return violations.filter(v => v.violation.startsWith('epic name'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('accepts plain kebab-case names', async () => {
    expect(await epicViolations(['baseline', 'local-canvas', 'derisk-2'])).toEqual([]);
  });

  it('rejects versioned or non-kebab names, naming each', async () => {
    const v = await epicViolations(['v1.0-local-canvas', 'v2-thing', 'Local_Canvas', 'ok-name']);
    expect(v.map(x => x.file).sort()).toEqual(['epics/Local_Canvas', 'epics/v1.0-local-canvas', 'epics/v2-thing']);
  });
});

describe('validateDocs: templates are not docs', () => {
  it('skips Docs/templates/, whose placeholders would otherwise fail', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'validate-templates-'));
    try {
      await ensureDir(resolve(dir, 'templates'));
      await writeFile(resolve(dir, 'templates/sprint-plan.html'),
        MISSING_SECTION.replace('data-epic="sample-epic"', 'data-epic="EPIC_NAME"'));
      const { violations, filesChecked } = await validateDocs({ docsRoot: dir });
      expect(violations).toEqual([]);
      expect(filesChecked).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
