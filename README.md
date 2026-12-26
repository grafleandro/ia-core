# IA Engineering Core

**Version:** 0.3.0 · **Phase 1:** the pipeline a junior/mid developer runs when they pick up a task · **Phase 2 (started):** what the tech lead needs to govern it — cost per issue, attribution, enforcement, team metrics.

IA-Core installs an engineering pipeline into a project so that a coding tool (Claude Code, Codex or Antigravity) implements issues **fast, with quality and safety, spending as few tokens as possible** — including on cheaper models. The Core itself never calls a model; it ships instructions, specialist agents, one skill and hooks, and keeps one short, git-versioned record per issue.

## The pipeline

```
Architect (blocking) ─► HUMAN APPROVES PLAN ─► Tester: write failing tests ┐ parallel
                                               Designer (only if UI)       ┘
                                            ─► Implementer ×N (parallel, disjoint files, TDD)
                                            ─► Security ─► Reviewer ─► Tester: run checks ─► Handoff
                                                  └── blockers → implementer → re-run that agent (max 3 cycles)
```

Terminal states: `ready-for-human-review` or `needs-human-decision`. The human reviews, runs the app, accepts and commits.

Engineering practices built in: TDD (tests written red before code, green proof per task), Definition of Done checklist, disjoint-file task split for parallel implementers, risk-based blocking (only unmet criteria, failing checks, regressions, critical/high security, scope breaks), OpenAPI kept current when endpoints change, Conventional Commits (optional), short ADR-style decisions in the record.

Model tiers: `ia-core.json.models` maps `strong`/`medium`/`cheap` to a model per tool. The architect runs on `strong` (once, high leverage), tester/security/reviewer on `medium`, designer and implementers on `cheap` — where most tokens go and the work is already bounded by red tests. Defaults: Claude Code `opus` / `sonnet` / `haiku`; Codex `gpt-6-astra` / `gpt-6.1-sol` / `gpt-6-luna`; Antigravity `pro` / session model / `flash` (its agents take a tier, not a model id).

Token practices built in: agents get only their inputs, answer in fixed formats with line limits, the skill uses progressive disclosure (`reference/` files load only when needed), quality gates are shell commands (`ia-core.json.commands`) instead of prompt text, and the record is a summary — never pasted agent output. Traceability costs the orchestrator one line per call: each agent saves its own full report to `.ia-core/runs/<ID>/`.

## Studio: draw your own pipeline

```sh
ia-core studio .                   # local editor on http://127.0.0.1:4517
```

The default pipeline above is read-only. Clone it (or start empty) and draw your own: drag blocks, link each result of a step to the next block, set per step the agent, its profile, tier or a model per tool, prompt (counter: ideal 800–1,600 characters, max 4,000), tools, effort, and limits (tokens per call, calls per issue, lines per answer). **Use in /ia-core-issue** selects the flow and generates the skill and agents from it. The studio never runs anything: `/ia-core-issue` runs, following the selected flow, and every run's `ia-core check` regenerates the files when the flow changed. A flow with errors cannot be selected.

**Jumps.** A step can have up to five results; linking an extra result to a later block skips the steps in between (e.g. implementers return `so-texto` and go straight to review). The validator warns when a jump lets an agent that edits files (has `Edit`) run without passing any human approval, because the hook only allows product edits after `aprovado`.

**Your flows are yours.** An update never changes or loses a flow someone built; IA-Core only controls the default. A clone remembers the default it came from (`basedOn`, with a copy in `.ia-core/flows/.defaults/`), and the studio's **Origem** section lists what the default changed since, so you bring over what you want by hand. Every editing session, restore and delete keeps the earlier version in `.ia-core/flows/.history/<name>/` (up to 30 per flow): **Restaurar** in the studio puts one back, and **Fluxos excluídos → Recuperar** brings back a deleted flow. If the selected flow goes missing or becomes invalid, `check` and `update` keep its last generated `SKILL.md` and warn, instead of running the default in its place.

**Watch it run.** **● Ao vivo** in the studio (`/live`) draws the running issue as an isometric studio floor: each step of the flow is a workstation with a character of the agent's type (pick it with **Retrato** on the agent; `portrait:` in its frontmatter, read only by the studio). The agent at work shows the tool it is using, the run file travels the track of the result it chose, loops back show in red, and a raised hand means the pipeline waits for you. Any issue can be replayed. Claude Code and Antigravity hooks feed it through `.ia-core/runs/<ID>/events.jsonl` (start, tool, stop, wait; record only, never block; a shell command keeps only its program, never its arguments); worktrees of the project are read too. Codex has no such hooks, so the view follows its run files and the record's Histórico.

**Take a flow anywhere.** A flow lives in the checkout where the studio saved it: a worktree, a fresh clone or another project only has it once it is committed there. **Exportar** (or `ia-core flow export <name>`) writes one JSON file with the flow and the project's agent files it uses (new agents and overrides); skills are named, not carried. **Importar** (or `ia-core flow import <file> [--select]`) brings it into another project and never overwrites silently: a flow with the same name needs another name or "replace" (the current one goes to its history), and an agent that differs needs "replace agents" (the current one goes to `.ia-core/agents/.backup`). Every **Aplicar** and **Exportar** also keeps the pack in this machine's library, `~/.ia-core/flows/<project>/<flow>.json`, listed in the studio and by `ia-core flow list`, so the flow outlives the checkout.

**Skills on an agent.** Give an agent skills (e.g. `skill-creator` on the architect). Its prompt then lists each skill with its path, to read only when the task needs it, so a skill costs tokens only when used. A skill must be in the project for every tool to see it: the studio finds it on this machine (`~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, Claude Code plugins) and offers to copy it to `.claude/skills` and `.agents/skills`, where it goes with the repository. A skill not installed is left out of the prompt, with a warning: the agent works with what it has.

## Governance (0.3)

Everything here is done by scripts and hooks, so it costs no tokens.

| Question | Answer |
| --- | --- |
| What did this issue cost? | Claude Code and Antigravity hooks read the transcripts when an agent or a turn finishes and append tokens per pipeline step to `.ia-core/runs/<ID>/usage.jsonl`. `ia-core usage` shows them (USD from built-in list prices unless `pricing` is set), `--write` stamps the record at handoff, and `budget.tokensPerIssue` stops the pipeline (exit 5) when an issue passes it. Only pipeline work bills the main session to an issue — handing a run file to an agent or editing the record, never reading about it; `usage --rescan` corrects ledgers written by older versions. A call with no recorded usage is unknown, never zero. |
| And with Antigravity? | Antigravity logs every conversation, each subagent included, to `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript_full.jsonl`: one line per model call with model, input, cached input and output tokens. The hooks in `.agents/hooks.json` record each subagent's calls under the run file it was given and the main conversation's calls by the same claims rule; at handoff `ia-core usage` also reads the logs on the machine (same keys, nothing counted twice). Gemini models have no built-in price: add them to `pricing` for USD. On an Antigravity build without these logs, `usage` falls back to the context ledger of its SQLite DBs (**context tokens, not cost**, in a separate `## Contexto (Antigravity)` section). |
| Which commits came through the pipeline? | A git `commit-msg` hook adds an `IA-Core-Issue: <ID>` trailer (from the `issue/<ID>` branch or the staged record). Exceptions carry `IA-Core-Bypass: <reason>`. |
| Is the pipeline being followed? | `enforcement.mode`: `warn` (default) reports, `block` refuses — the coding tool cannot edit product files without an approved issue, push or discard work, and git refuses unattributed commits. `ia-core verify --range` is the same audit for CI. |
| Does the pipeline learn? | `.ia-core/memory.md`, the same for every tool and model: every agent reads it first, an agent may leave up to two `Memory:` lines in its run file, and the handoff moves them into the file, stamped and deduplicated, for you to review in the diff. `memory.maxNotes` (default 40, about 1k tokens per agent call) caps it; older notes move to an archive no agent reads. |
| Is quality holding? | `ia-core metrics`: first-pass rate, remediation cycles, tokens by role, pipeline share of commits and lines, and code turnover — lines rewritten or deleted within 30 days, pipeline vs outside. |
| How is the team doing? | `ia-core summary <dir> <dir> …` and `ia-core metrics <dir> …` roll several projects up; `--json` feeds a dashboard. |

Limits, stated plainly: tokens are measured, and edits are guarded by hooks, for Claude Code and Antigravity; Codex issues still show "not measured". Antigravity's conversation log is internal, not a published format: lines it does not understand are skipped, and an Antigravity update may need the reader adjusted. The hooks stop accidents and drift, not someone determined to go around them — CI `verify` is the check that does not depend on a developer's machine; "pipeline share" counts commits attributed to an issue, not "written by AI". The older SQLite fallback is community-reverse-engineered: a reading that does not add up is dropped rather than reported wrong.

## Quick start

Requirements: Node.js 20+.

```sh
npm install -g ia-core
ia-core init .                      # in the project — Claude Code (default)
ia-core init . --adapters codex,antigravity   # the tools you name
ia-core init . --adapters all       # Claude Code + Codex + Antigravity
```

Then edit `ia-core.json` (`commands`, `api.openapi`, `git.commitPerTask`), make sure `.ia-core/` is **not** in `.gitignore`, commit, open your coding tool and run `/ia-core-issue <ID or request>`.

A developer joining a project that already has IA-Core only runs the first line. The pipeline files come with the repository.

## Updates are automatic

Every pipeline run starts with `ia-core check .`, and `check` repairs what it finds:

1. **The CLI.** When the npm registry has a newer version (asked at most once a day), or a teammate already updated the project with a newer one, it runs `npm install -g ia-core@latest` and hands over to the new CLI.
2. **The project.** When the project's IA-Core files are behind the CLI, it runs `update`: skill, agents, runtime and hooks are refreshed, with backups in `.ia-core/updates/` (git-ignored). When files the session already loaded changed, it exits 6 and the agent asks for a session restart. The developer commits the changed files; teammates get them through git.
3. **The clone.** It installs the git hook in a fresh clone.

On Claude Code, run `/doctor prompt-audit` now and then: it finds instructions in `CLAUDE.md`, rules, skills and agents that went stale, point to files that no longer exist, or contradict each other.

It never writes an older version over a newer one. `ia-core check . --no-update` only reports; `IA_CORE_NO_SELF_UPDATE=1` keeps the installed CLI version (use it where installs are controlled). Exit codes: 0 current · 6 updated, restart · 3 outdated and not fixed · 4 `.ia-core` git-ignored.

What this means for whoever publishes: a new version on npm reaches every project on its next issue, with no review step in between. Publish from an account with two-factor authentication, and treat a release as a change to every team's agents.

From a source checkout (`npm install && npm run build`, then `node dist/cli.js …`) the project update still happens, but the CLI never updates itself.

## Commands

```sh
ia-core check .                    # preflight: update the CLI and the project when needed
ia-core update .                   # refresh IA-Core-owned files and hooks by hand; backups in .ia-core/updates/
ia-core summary . ../other-project # issue tables + team rollup
ia-core usage . --issue WI-001     # tokens per pipeline step
ia-core metrics .                  # first-pass rate, tokens by role, pipeline share, turnover
ia-core verify . --range origin/main..HEAD   # CI audit of commit attribution
```

The last four also run inside a project without the CLI installed: `node .ia-core/bin/ia-core.mjs <command>` — this is what CI uses.

## What is in a project after `init`

| Path | Owner | Purpose |
| --- | --- | --- |
| `CLAUDE.md` / `AGENTS.md` | merged | IA-Core's block (between `<!-- ia-core:start -->` and `<!-- ia-core:end -->`) points the tool at the skill; the rest of the file is the team's |
| `README.ia-core.md` | IA-Core | The in-project guide, kept current by `update` |
| `.ia-core/memory.md` | project (versioned) | Project memory every agent reads: `Fixas` (yours) and `Aprendidas` (the agents' `Memory:` lines, added at handoff); older notes go to `memory-archive.md` |
| `.claude/agents/ia-*.md` (or `.codex/agents/*.toml`, `.agents/agents/ia-*.md`) | IA-Core | Six specialists: architect, tester, designer, implementer, security, reviewer |
| `.claude/skills/ia-core-issue/` (or `.agents/skills/…`) | IA-Core | The pipeline + `reference/issue-record.md` + `reference/definition-of-done.md` |
| `ia-core.json` | project | Commands, model tiers, OpenAPI path, git policy, selected `flow` |
| `.ia-core/flows/<name>.json`, `.ia-core/agents/<name>.md` | project (versioned) | Flows and agents drawn in `ia-core studio`; kept by `update` |
| `~/.ia-core/flows/<project>/<flow>.json` | this machine (outside the project) | Library: the pack of every flow applied or exported, to import elsewhere |
| `.ia-core/flows/.history/`, `.ia-core/flows/.defaults/` | project (versioned) | Earlier versions of each flow, and the default each flow was cloned from |
| `.ia-core/flow-limits.json` | IA-Core (versioned) | Step limits of the selected flow, read by `ia-core usage` |
| `.claude/skills/<name>`, `.agents/skills/<name>` | Project (versioned) | Skills given to agents in the studio, copied into the project |
| `.ia-core/issues/<ID>.md` | project (versioned) | The record: request, decisions, plan, criteria → evidence, verification, findings, history of agent calls, handoff |
| `.ia-core/runs/<ID>/NN-<agent>.md` | project (versioned) | Full report of each agent call, written by the agent; indexed by the record's Histórico |
| `.ia-core/runs/<ID>/usage.jsonl` | hooks (versioned) | Tokens per agent call and per session, appended by the hooks (Claude Code, Antigravity) |
| `.ia-core/runs/<ID>/events.jsonl` | hooks (local, not versioned) | What the studio's live view animates: agent start/stop, tools used, waits for the human (Claude Code, Antigravity) |
| `.ia-core/runs/<ID>/context.jsonl` | `usage` (versioned) | Antigravity builds without conversation logs only: context-token accounting per conversation, written at handoff — context size, not cost |
| `.ia-core/bin/ia-core.mjs` | IA-Core | Project runtime: hooks, git and CI run it from the repository |
| `.claude/settings.json` → `hooks` | merged | IA-Core's four hook entries are added; everything else in the file is kept |
| `.agents/hooks.json` → `ia-core` | merged | Antigravity: one named entry (SessionStart, PreToolUse, Stop); the other hooks in the file are kept |
| `.git/hooks/commit-msg` | per clone | Issue trailer and enforcement; each clone runs `node .ia-core/bin/ia-core.mjs hooks` once |
| `.ia-core/config.json`, `managed-files.json` | IA-Core (versioned) | Install metadata for `check` and `update`; nothing machine-specific |
| `.ia-core/updates/`, `.ia-core/bypass.json` | local (git-ignored) | Update logs and backups; the open bypass |

Files that already existed when `init` ran are preserved and never managed.

## Repository layout

`src/` CLI (dependency-free TypeScript; `project.mts` is the part vendored into projects) · `templates/project/` everything installed into a project · `tests/` CLI tests (`npm test`) · `docs/` architecture and roadmap · `schemas/` JSON Schema for `ia-core.json`.

See [architecture](docs/architecture.md), [roadmap](docs/roadmap.md), [CHANGELOG](CHANGELOG.md). MIT license.
