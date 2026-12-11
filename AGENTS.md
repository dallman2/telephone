# telephone

## Working rules

- Plan before acting. Write each sprint's plan (what gets built or run, the pass bar, the cost in API spend and load on the machine) in its sprint page, and agree it with the user before starting.
- Project goals, priority order and the roadmap are in `Docs/epics/llm-controller/epic-overview.html`.

<!-- Spiderweb section added by bootstrap.sh -->

## Docs and planning

Plans, decisions and project knowledge live in `Docs/` as HTML with `data-*` attributes, which the scripts in `Docs/scripts/` query and update. The `spiderweb` skills describe each workflow.

- Open work: `node Docs/scripts/query-open-tasks.mjs`
- After changing any doc: `node Docs/scripts/generate-index.mjs`, then `node Docs/scripts/validate-docs.mjs` until it reports no violations
- Browse: `node Docs/scripts/serve.mjs` (http://localhost:4040)

### No agent memory

Don't use an agent memory system; Claude Code's auto memory is turned off in `.claude/settings.json`. Record what is worth keeping in `Docs/`:

| What | Where |
| --- | --- |
| Goals, decisions, constraints | The epic overview, or `Docs/architecture/` if they span epics |
| Risks and open questions | The epic's risk registry |
| External links and sources | `Docs/references/` |
| Lessons from finished work | Sprint retrospectives |
| Low-stakes working preferences | `Docs/conventions.html` |

Critical instructions go in this file. Keep it short.
