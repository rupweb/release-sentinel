# 🛰️ Release Sentinel

**Is this build safe to ship?** Release Sentinel is an agentic release-readiness
copilot. It aggregates the signals an engineering team checks by hand before every
production release — CI builds (TeamCity), static-analysis quality gates
(SonarQube), monitoring and incidents (Datadog), open blockers (Jira), deployment
history (Octopus Deploy), and the diff itself (GitHub) — and has **GPT-5.6**
reason *across* them to produce a go / no-go verdict with cited evidence, a
risk score, a rollback plan, and a "who to ask" list.

Built for **OpenAI Build Week** — Developer Tools track.

## Why

Release sign-off in enterprise teams is a swivel-chair job: someone opens six
dashboards, cross-references a quality-gate failure with a muted test with an
incident from last week, and makes a judgment call. The dangerous risks are the
*correlations* — a reworked subsystem **plus** muted tests covering that exact
subsystem **plus** a recent production incident in the same area. No single
dashboard shows that. An LLM reasoning over all the signals at once does.

## Quick start

Zero dependencies — just Node 20+.

```bash
node server.js
# → http://localhost:3000
```

- **Without an API key**, a deterministic rules engine produces the verdict, so
  the demo runs end-to-end offline.
- **With GPT-5.6** (the intended engine):

```bash
set OPENAI_API_KEY=sk-...        # PowerShell: $env:OPENAI_API_KEY="sk-..."
node server.js
```

Optionally set `OPENAI_MODEL` (defaults to `gpt-5.6`) and `PORT` (defaults to 3000).

## Demo scenarios

Two release candidates ship as fixtures (in `mock/`), modeled on a realistic
payments service:

| Candidate | Story | Expected verdict |
|---|---|---|
| `payments-api v2.14.0` | Settlement engine rework: failed quality gate (new SQL-injection finding, 54% coverage), 2 muted tests covering the reworked code, staging error-rate/latency regressions, an open Blocker ticket, a DB migration, and a related SEV-2 two weeks ago | **NO GO** |
| `payments-api v2.13.2` | Small, well-tested incident fix: green gates, no muted tests, monitors at baseline | **GO** |

Pick a candidate, review the raw signal cards, hit **Assess release**, and read
the verdict brief.

## Architecture

```
public/index.html    dashboard (vanilla HTML/JS, light + dark)
server.js            zero-dependency Node HTTP server + API
lib/reasoner.js      GPT-5.6 reasoning engine + deterministic fallback
mock/*.json          per-release aggregated signals (one file per candidate)
```

- `GET  /api/releases` — list release candidates
- `GET  /api/signals/:id` — aggregated signals for one candidate
- `POST /api/assess/:id` — run the reasoning engine, returns the verdict brief

**Swapping mocks for real integrations:** each `mock/*.json` file has one
top-level key per source (`github`, `teamcity`, `sonarqube`, `datadog`, `jira`,
`octopus`), matching what each vendor's REST API returns after a thin mapping.
In production these would be fetched live from each vendor's REST API (or via
an MCP gateway); the reasoner is already source-agnostic — it just receives the
aggregated JSON.

## Where Codex accelerated the workflow

This project went from idea to working demo in under a day; Codex did the heavy
lifting at each step:

1. **Scaffolding** — the zero-dependency HTTP server (routing, static files,
   MIME handling) and the full dashboard UI were generated from a short spec and
   needed only minor touch-ups.
2. **Realistic fixtures** — Codex generated the two release scenarios, including
   the correlated failure story (muted tests ↔ diff hotspots ↔ prior incident),
   which is the core of the demo.
3. **The fallback rules engine** — written by Codex as a mirror of the LLM
   prompt's reasoning rubric, so offline demos produce the same JSON shape the
   GPT-5.6 path returns.
4. **Prompt design** — the system prompt in `lib/reasoner.js` was iterated with
   Codex, including the strict JSON output contract and the "correlations matter
   more than single metrics" instruction that makes the verdicts genuinely useful.

## Judging notes

- **Codex utilization**: see above; the repo history shows the Codex-driven commits.
- **Real-world problem**: this is a daily pain point in regulated/enterprise
  software delivery; the fixtures are modeled on a real FX-payments release flow.
- **UX**: one screen, one question, one answer — with the evidence trail attached.
