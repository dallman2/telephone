---
name: spiderweb-serve
description: Use when the user asks to browse the docs, "show me the docs", "start the docs server", or wants to view HTML documentation in a web browser.
---

# spiderweb-serve — Browse Docs Locally

Starts a static file server that serves the `Docs/` directory tree as HTML. The human can then browse at `http://localhost:4040`.

## Tools

- **Script**: `Docs/scripts/serve.mjs`
- **Runtime**: Node.js + `linkedom` (already a Docs/scripts dependency; run `npm install` in `Docs/scripts/` if it is missing). The link graph comes from `Docs/scripts/docs-graph.mjs`.

## Flags

| Flag | Purpose |
|------|---------|
| `--port <num>` | Override the default port (4040) |

## Workflow

1. Run `node Docs/scripts/serve.mjs [--port <num>]`
2. The server starts and logs: `Docs server running at http://localhost:4040/`
3. Tell the user the URL. The server runs indefinitely — the user opens their browser.
4. The agent does NOT browse via HTTP. The agent reads docs via file reads, not the server.
5. To stop: `Ctrl+C` (the user can stop when done).

## Read-time navigation

Every HTML page is served with `css/docs-links.js` injected. From the live link graph at `/_derived/docs-graph.json` it renders, below the page's `<article>`:

- **Also in this directory** (index pages): docs and subdirectories the index doesn't link;
- **Linked from**: every doc that links to this page;
- **Same sprint, not linked above**: docs sharing this page's `data-epic`, `data-phase` and `data-sprint`.

A directory without an `index.html` is served a generated listing instead of a 404. Nothing is written to disk. The graph rebuilds incrementally (only changed files are re-parsed), so new or edited docs appear on the next page load.

## Served URLs

| URL | Content |
|-----|---------|
| `/` | Root index (auto-generated) |
| `/_derived/docs-graph.json` | The link graph (JSON), built live |
| `/epics/<epic>/` | Epic phase listing |
| `/epics/<epic>/phase-<N>/` | Phase sprint listing |
| `/epics/<epic>/phase-<N>/sprint-<N>-<name>/sprint.html` | Sprint plan |
| `/architecture/<name>.html` | Architecture doc |
| `/audits/<name>.html` | Audit report |
| `/references/<name>.html` | Reference doc |
| `/playbooks/` | Playbook inventory |

## MIME Types Supported

`.html` → `text/html`, `.css` → `text/css`, `.js`/`.mjs` → `text/javascript`, `.json` → `application/json`, `.png`/`.jpg`/`.svg`/`.wasm`/`.woff2` (correct types for each)

## Key Behaviors

- Serves from `Docs/` (the parent directory of the `scripts/` directory)
- Default directory requests (`/`, `/epics/`, etc.) resolve to `index.html`
- Path traversal protection: ensures resolved paths stay within `Docs/`
- If a file is missing: returns 404
- The server blocks the terminal — use a separate terminal or background the process

## Files Referenced
- `Docs/scripts/serve.mjs`
- All `Docs/**/*` files (served, not modified)
