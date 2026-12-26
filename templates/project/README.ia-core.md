# IA-Core in this project

IA-Core is installed. Start your coding tool here and run the issue skill with an issue ID or a request:

```text
/ia-core-issue WI-001
/ia-core-issue Add a /health endpoint that reports DB status
```

Pipeline: architect → **you approve the plan** → tests written (red) + design in parallel → implementers (parallel) → security → review → tests run → handoff. Up to 3 remediation cycles; the run ends as `ready-for-human-review` or `needs-human-decision`. You review, run the app and accept.

Each issue has one short record at `.ia-core/issues/<ID>.md` — commit it with the code; it is the team's documentation of the change. Its `## Histórico` section lists every agent call (date, step, agent, model, result) and points to the agent's full report in `.ia-core/runs/<ID>/NN-<agent>.md`. Both are versioned; keep `.ia-core/` out of `.gitignore` (ignoring only `.ia-core/runs/` is allowed if the repository must stay small).

## Project memory

`.ia-core/memory.md` is read by every agent before it starts, the same way in Claude Code, Codex and Antigravity. Write what always holds under `## Fixas`: an environment quirk, a rule the code does not show. `## Aprendidas` fills itself: an agent may end its run file with up to two `Memory: <fact>` lines, and the handoff (`usage --write`) moves them there, stamped with the date, the issue and the role, and prints how many. Review them in the diff like code: delete what is wrong or stale, and turn what holds for good into a test, a lint rule or `CODING_STANDARDS.md`. Past `memory.maxNotes` (default 40, about 1k tokens per agent call) the oldest learned notes move to `.ia-core/memory-archive.md`, which no agent reads. `0` turns memory off.

## Settings

`CLAUDE.md` / `AGENTS.md` are yours: IA-Core keeps only the block between `<!-- ia-core:start -->` and `<!-- ia-core:end -->`, and `update` rewrites only that. Write your own conventions outside it. On Claude Code, `/doctor prompt-audit` now and then finds instructions that went stale or contradict each other.

Edit `ia-core.json`:
- `commands` — the exact test/lint/typecheck/build commands of this project (empty string = not used). Prefer a quiet reporter for `test` (for example `vitest run --reporter=dot`, `jest --silent`, `pytest -q`): every line of output is read by the agent that runs it.
- `models` — one model per tier, per tool. `strong` runs the architect (once per issue, high leverage); `medium` runs tester, security and reviewer; `cheap` runs designer and implementers (most tokens, well-bounded work). Defaults: Claude Code `opus`/`sonnet`/`haiku`; Codex `gpt-6-astra`/`gpt-6.1-sol`/`gpt-6-luna` (availability depends on your plan — if Astra is not offered, set `strong` to `gpt-6.1-sol`); Antigravity `pro`/session model/`flash` (it accepts only `pro`, `flash` or empty). Empty = inherit the session model. After changing models, run `ia-core update` to re-render the agents. The orchestrator itself runs on the session model you pick in the tool — medium is enough.
- `api.openapi` — where the OpenAPI file lives when the issue adds or changes an HTTP endpoint.
- `git.commitPerTask` — `true` lets implementers make one Conventional Commit per task on the issue branch.
- `enforcement.mode` — `warn` (default): nothing is refused; commits that change product files outside an issue get a warning. `block`: the coding tool cannot edit product files without an approved issue on the current branch, cannot `git push` or discard work, and git refuses unattributed commits. `off`: no checks. `enforcement.exempt` lists project-relative paths that never need an issue (for example `docs/`).
- `budget.tokensPerIssue` — token budget per issue (`0` = none; a record's `budget:` overrides it). The pipeline stops with `needs-human-decision` when an issue passes it. The total counts input, output, cache writes and cache reads; calibrate it from `metrics` (median per issue) before setting it.
- `budget.orchestratorContext` — when the orchestrator's own context passes this many tokens (default `150000`), it is warned once, the next time it hands work to an agent: delegate everything, and `/clear` at the next human stop. `0` turns it off. Every turn re-reads the whole context, so the orchestrator is where most of an issue's tokens go.
- `budget.orchestratorTokens` — `ia-core usage` adds a note when the orchestrator itself spent more than this on one issue (default `20000000`). A note, never a stop. `0` turns it off.
- `memory.maxNotes` — learned notes kept in `.ia-core/memory.md` (default `40`; `0` = off).
- `pricing` — optional, USD per million tokens, keyed by a fragment of the model name: `{ "haiku": { "input": …, "output": …, "cacheWrite": …, "cacheRead": … } }`. Empty means IA-Core's built-in Anthropic list prices (their date is printed in the Custo section). A table here replaces the built-in one: without a price for every model an issue used, its cost is shown as unknown rather than partial.

## What the hooks do

`init` and `update` install three things besides the pipeline files:

- `.ia-core/bin/ia-core.mjs` — the project runtime, versioned with the repository. Hooks, git and CI run it; nobody needs the IA-Core checkout for that.
- Claude Code hooks in `.claude/settings.json`, and Antigravity hooks in `.agents/hooks.json`: a guard on edits and shell commands (`block` mode), usage recording when an agent or a turn finishes, and a one-line reminder at session start when an issue is in progress. They make no model call.
- A git `commit-msg` hook in this clone (`.git/hooks/`). It adds an `IA-Core-Issue: <ID>` trailer when the commit is on `issue/<ID>`, stages the issue record, or already names the issue. Each clone installs it once: `node .ia-core/bin/ia-core.mjs hooks`.

A change the team decides to make outside the pipeline needs a **bypass**, opened by a person in their own terminal: `node .ia-core/bin/ia-core.mjs bypass "<motivo>" [--hours N]` (default 2 hours, `--off` closes it). Commits made meanwhile carry an `IA-Core-Bypass` trailer, so the exception stays visible in history.

## Commands in the project

```text
node .ia-core/bin/ia-core.mjs summary [dir ...]        issues: tasks, remediation, steps, tokens; several dirs add a team rollup
node .ia-core/bin/ia-core.mjs usage [--issue ID]       tokens per issue, or per pipeline step for one issue
node .ia-core/bin/ia-core.mjs metrics [dir ...]        first-pass rate, tokens by role, pipeline share of commits, code turnover
node .ia-core/bin/ia-core.mjs verify --range A..B      CI: every commit with product changes names an issue (or a bypass)
node .ia-core/bin/ia-core.mjs verify --issue ID        the record's bookkeeping is complete
```

In CI, `verify` needs the full history (`fetch-depth: 0`) and fails only in `block` mode or with `--strict`. Usage is recorded for Claude Code and Antigravity (add Gemini models to `pricing` for USD); issues run with Codex show as "not measured". The hooks stop accidents and drift, not a person determined to go around them — `verify` in CI is the check that does not depend on anyone's machine.

## Installing and updating

Each developer installs the CLI once: `npm install -g ia-core`. Nothing else is manual. Every pipeline run starts with `ia-core check .`, which:

- updates the CLI through npm when a newer version is published (the registry is asked at most once a day), or when a teammate already updated this project with a newer one;
- updates this project's IA-Core files (skill, agents, runtime, hooks, this guide, the IA-Core block of `CLAUDE.md` / `AGENTS.md`) and asks you to restart the session when they changed — commit those files with your work, so the rest of the team gets them through git;
- installs the hooks in a fresh clone.

It never writes an older version over a newer one. `ia-core check . --no-update` only reports, and `IA_CORE_NO_SELF_UPDATE=1` keeps the installed CLI version. Backups of replaced files stay in `.ia-core/updates/`, on your machine only.
