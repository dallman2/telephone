#!/usr/bin/env node
// docs-graph.mjs — The link graph of Docs/: every doc's metadata and the docs it links to.
// Derived at read time, never written to disk: serve.mjs serves it live at
// /_derived/docs-graph.json, and css/docs-links.js renders navigation from it (what an
// index doesn't list, what links to a page, its sprint-mates). A new doc is reachable
// from its directory, its sprint and everything that cites it without anyone having to
// remember to link it.
// Usage: node Docs/scripts/docs-graph.mjs [--stats]

import { parseHTML } from 'linkedom';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve, relative, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = resolve(__dirname, '..');

// Tooling directories, not docs. templates/ holds placeholder pages.
const SKIP_DIRS = new Set(['node_modules', 'scripts', 'css', 'templates']);

const toPosix = p => p.split('\\').join('/');

/** Every .html under root (Docs-relative, posix) and every doc directory. */
export function walkDocs(root) {
  const files = [];
  const dirs = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === root && SKIP_DIRS.has(entry.name)) continue;
        if (entry.name === 'node_modules') continue;
        dirs.push(toPosix(relative(root, full)));
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        files.push(toPosix(relative(root, full)));
      }
    }
  })(root);
  return { files: files.sort(), dirs: dirs.sort() };
}

/**
 * Resolve an href found in `fromFile` to a Docs-relative .html path, or null when it
 * is external, a fragment, leaves Docs/, or is not a doc. A directory link resolves to
 * its index.html.
 */
export function resolveHref(fromFile, href) {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return null;
  let path;
  try { path = decodeURIComponent(href.split('#')[0].split('?')[0]); } catch { return null; }
  if (!path) return null;
  let target = posix.normalize(posix.join(posix.dirname(fromFile), path));
  if (target.startsWith('..')) return null;
  if (path.endsWith('/')) target = posix.join(target, 'index.html');
  return target.endsWith('.html') ? target : null;
}

/** Metadata and outbound doc links for one file. */
export function describeDoc(file, html) {
  const { document } = parseHTML(html);
  const article = document.querySelector('article[data-doc-type]') || document.querySelector('article');
  const attr = name => article?.getAttribute(name) || undefined;
  const title = (document.querySelector('title')?.textContent || document.querySelector('h1')?.textContent || '')
    .replace(/\s+/g, ' ').trim() || posix.basename(file);
  const links = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    const target = resolveHref(file, a.getAttribute('href'));
    if (target && target !== file) links.add(target);
  }
  return {
    title,
    docType: attr('data-doc-type'),
    status: attr('data-status'),
    epic: attr('data-epic'),
    phase: attr('data-phase'),
    sprint: attr('data-sprint'),
    links: [...links].sort(),
  };
}

/**
 * Build the graph. Pass the same `cache` Map across calls and a file is re-parsed only
 * when its mtime changes, so a long-running server pays for a full parse once.
 * @returns {{ docs: Record<string, ReturnType<typeof describeDoc>>, dirs: string[] }}
 */
export function buildGraph(root = DOCS_ROOT, cache = new Map()) {
  const { files, dirs } = walkDocs(root);
  const docs = {};
  for (const file of files) {
    const mtime = statSync(join(root, file)).mtimeMs;
    let hit = cache.get(file);
    if (!hit || hit.mtime !== mtime) {
      hit = { mtime, doc: describeDoc(file, readFileSync(join(root, file), 'utf-8')) };
      cache.set(file, hit);
    }
    docs[file] = hit.doc;
  }
  for (const key of cache.keys()) if (!(key in docs)) cache.delete(key);
  return { docs, dirs };
}

/** target → the docs that link to it. */
export function backlinks(graph) {
  const inbound = {};
  for (const [file, doc] of Object.entries(graph.docs)) {
    for (const target of doc.links) (inbound[target] ||= []).push(file);
  }
  return inbound;
}

/** Children of `dir` ('' for the root) that its index.html does not link to. */
export function unlistedChildren(graph, dir) {
  const index = dir ? `${dir}/index.html` : 'index.html';
  const linked = new Set(graph.docs[index]?.links || []);
  const depth = dir ? dir.split('/').length + 1 : 1;
  const inDir = p => (dir ? p.startsWith(dir + '/') : true) && p.split('/').length === depth;
  return {
    docs: Object.keys(graph.docs).filter(p => inDir(p) && p !== index && !linked.has(p)),
    dirs: graph.dirs.filter(d => inDir(d) && !linked.has(`${d}/index.html`)),
  };
}

// CLI
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('docs-graph.mjs')) {
  const graph = buildGraph();
  if (process.argv.includes('--stats')) {
    const inbound = backlinks(graph);
    const files = Object.keys(graph.docs);
    const unreached = files.filter(f => f !== 'index.html' && !inbound[f]);
    const unlisted = ['', ...graph.dirs].reduce((n, d) => n + unlistedChildren(graph, d).docs.length, 0);
    const noIndex = graph.dirs.filter(d => !graph.docs[`${d}/index.html`]);
    console.log(`${files.length} docs, ${graph.dirs.length} dirs: ${unreached.length} with no inbound link, ${unlisted} not listed by their directory's index, ${noIndex.length} dirs with no index.html`);
  } else {
    console.log(JSON.stringify(graph));
  }
}
