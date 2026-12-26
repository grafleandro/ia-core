# IA-Core architecture (0.3.0)

## Goal

Let a developer hand an issue to a coding tool and get back working, tested, reviewed code — on cheap models, with few tokens — while the human keeps the two decisions that matter: the plan and the acceptance.

## Design rules

1. **Mechanical before verbal.** Anything a script can verify (tests, lint, typecheck, build, install freshness, gitignore) is a command with an exit code, not an instruction the model must remember.
2. **One source of truth per issue.** `.ia-core/issues/<ID>.md` — short, versioned, human-readable. No JSON state. Traceability comes from the record's Histórico (one line per agent call) plus one run file per call in `.ia-core/runs/<ID>/`, written by the agent itself, so it costs the orchestrator nothing beyond the index line.
3. **Narrow inputs, fixed outputs.** Each agent receives only what its step needs and answers in a fixed format with a line limit. The orchestrator summarizes; it never forwards transcripts.
4. **Progressive disclosure.** The skill is ~600 words; record format and Definition of Done live in `reference/` and are read only when the step needs them.
5. **Risk-based blocking.** Only unmet criteria, failing required checks, regressions, critical/high security findings, weakened tests and scope breaks block. Everything else is a limitation, recorded and moved on.
6. **Tool-neutral core.** Prompts are Markdown; adapters only translate file locations and frontmatter for Claude Code, Codex and Antigravity.
7. **Measured and enforced by scripts.** Cost, attribution and the rules of the pipeline are recorded and checked by hooks and commands, never by asking a model to remember. A value that was not recorded is unknown, never zero.

## Pipeline

| Step | Agent | Mode | Parallel | Writes | Run file |
| --- | --- | --- | --- | --- | --- |
| 1 | `ia-architect` | read-only code | no (blocking) | orchestrator writes Decisões, Plano, CAs, flags into the record | `01-architect[-vN].md` |
| 2 | human | — | — | approval line under Decisões and Histórico | — |
| 3a | `ia-tester` | **write** | with 3b | failing tests (red proof) | `02-tester-write.md` |
| 3b | `ia-designer` | if `design: yes` | with 3a | `<ID>.design.md` | `03-designer.md` |
| 4 | `ia-implementer` ×N | TDD | yes, disjoint files | code, OpenAPI if `api: yes` | `04-implementer-<group>[-cN].md` |
| 5 | `ia-security` | read-only code | no | findings → Achados | `05-security[-cN].md` |
| 6 | `ia-reviewer` | read-only code + DoD | no | findings → Achados | `06-reviewer[-cN].md` |
| 7 | `ia-tester` | **run** | no | Verificação | `07-tester-run[-cN].md` |
| 8 | orchestrator | — | — | Limitações e handoff, status | — |

Every call adds one Histórico line to the record: `- date · NN · agent (model) · result · runs/<ID>/file.md`. Read-only agents hold `Write` only for their run file. `summary` shows STEPS and LAST from this section.

Remediation: blockers go back to the affected implementer; only the agent that raised them re-runs, then verification. Max 3 cycles → `needs-human-decision`.

## Engineering practices and where they live

| Practice | Location |
| --- | --- |
| TDD red → green → refactor | `ia-tester` (write), `ia-implementer` steps 1–3, DoD item 2 |
| Definition of Done | `reference/definition-of-done.md`, enforced by `ia-reviewer` |
| Executable acceptance criteria | `ia-architect` output; each CA → test in the record |
| Disjoint-file task split (≤ ~200 lines) | `ia-architect` Plano; enables parallel implementers |
| ADR-style decisions | Decisões section: decision · why · rejected option |
| OpenAPI contract | `ia-core.json.api.openapi`; `ia-implementer` step 4; DoD |
| Conventional Commits | `git.commitPerTask`; implementer commits per task when true |
| Shift-left security | `ia-security` after implementation, checklist of common classes, audit when available |
| Quality gates as commands | `ia-core.json.commands` run by `ia-tester` (run) and implementers |

## Model tiers

Agent templates declare `model: {{strong|medium|cheap}}`; the CLI resolves the placeholder from `ia-core.json.models[adapter][tier]` when rendering (`init`, `update`, `check`). Empty value → `inherit` (Claude Code, Antigravity) or no `model` line (Codex inherits the session model).

| Adapter | strong | medium | cheap | Source |
| --- | --- | --- | --- | --- |
| Claude Code | `opus` | `sonnet` | `haiku` | aliases resolve to the current model of each family |
| Antigravity | `pro` | *(session model)* | `flash` | custom agents accept only `inherit`, `flash` or `pro` (official subagents page, 2026-11) |
| Codex | `gpt-6-astra` | `gpt-6.1-sol` | `gpt-6-luna` | official Codex model page, 2026-11: Astra "sustained reasoning", Sol "near-Astra at lower cost", Luna "high-volume tasks when you know what a good result looks like" |

| Tier | Agents | Rationale |
| --- | --- | --- |
| strong | architect | runs once per issue on a small input; its mistakes multiply through five agents |
| medium | tester, security, reviewer | judgment on bounded inputs (criteria, changed files, diff) |
| cheap | designer, implementers | most tokens; work already specified by red tests and disjoint files |

Both tools are single-provider, so tiers switch within a family. Codex additionally accepts `model_reasoning_effort` per agent (`low`…`xhigh`); not wired yet — candidate for 0.2.x once token measurements exist. The orchestrator (main session) is not an agent; it uses the model the human selected in the tool.

## Governance

One file, `src/project.mts`, holds everything a project needs at run time. It is built to `dist/project.mjs`, imported by the Core CLI, and vendored into each project as `.ia-core/bin/ia-core.mjs` (a managed file), so hooks, git and CI run it with only Node — no Core checkout and no absolute path in a versioned file.

| Concern | Mechanism | Where the data lives |
| --- | --- | --- |
| Usage | Claude Code `SubagentStop` and `Stop` hooks read the transcript paths the hook receives. A subagent's transcript names its run file (`.ia-core/runs/<ID>/NN-agent.md`), which gives the issue and the step. Main-session calls go to the issue whose record or run files the orchestrator's tool calls last referenced. Calls are counted once per message id (Claude Code repeats usage on every content-block line). | `.ia-core/runs/<ID>/usage.jsonl`, append-only, last row per key wins; `usage --write` compacts it and stamps `tokens`, `cost` and `## Custo` into the record |
| Budget | `usage --issue <ID>` exits 5 at or above `budget.tokensPerIssue` (or the record's `budget:`); the skill turns that into `needs-human-decision` | `ia-core.json`, record frontmatter |
| Orchestrator context | `PreToolUse` on each hand-off to an agent warns the main session once when its context passes `budget.orchestratorContext`, or the issue passes 80% of its budget; the skill ends every human stop with `/clear` + `/ia-core-issue <ID>` | `ia-core.json`, `.ia-core/runs/<ID>/.warned.json` |
| Attribution | git `commit-msg` hook adds `IA-Core-Issue: <ID>` — from an existing trailer, the `issue/<ID>` branch, or the single issue record staged with the commit | commit trailers |
| Enforcement | `PreToolUse` hook (edits, shell) and the `commit-msg` hook apply `enforcement.mode`. In `block`: product files need an `in-progress` issue on the current branch; an unapproved plan blocks edits; `git push`, `reset --hard`, `clean -f`, `branch -D`, `checkout .` are refused; IA-Core's own setup (`ia-core.json`, `.claude/settings.json`, `.ia-core/bin/`) is protected | `ia-core.json`, record `status` and `branch` |
| Exceptions | `bypass "<reason>"`, refused when run through a coding tool; expires (default 2 h); commits carry `IA-Core-Bypass` | `.ia-core/bypass.json` (git-ignored), commit trailers |
| Audit | `verify --range A..B`: every non-merge commit with product changes names an issue with an approved record, or a bypass. `verify --issue <ID>`: the record's bookkeeping (tasks, criteria → evidence, verification, open blocking findings, run files) | git history, records |
| Quality over time | `metrics`: first-pass rate, remediation cycles, tokens by role; commits and added lines by class (pipeline, bypass, AI co-author outside the pipeline, other); turnover = lines a commit added that `git blame` no longer attributes to it at the last descendant within the window | records, usage ledgers, git history |
| Team view | `summary` and `metrics` accept several project directories and add a rollup; `--json` for dashboards | — |
| Resume | `SessionStart` hook prints one line when an issue is in progress or awaits approval on this branch, when a bypass is open, or when the clone lacks the git hook; otherwise nothing | — |

Hooks fail open: a hook that cannot read its input or its files lets the action through. They cover the Edit/Write tools and whole shell commands, not files written through the shell. `verify` in CI is the control that does not depend on a developer's machine. Usage is recorded for Claude Code and Antigravity (`.agents/hooks.json`: the same guard and live events answered as JSON with exit 0, since Antigravity ignores a failing hook; Stop reads the conversation's own log, and every subagent is a conversation with its own Stop). The Codex adapter has no hooks yet, so its issues report "not measured" and nothing guards its edits before the commit.

## Distribution and updates

The CLI is an npm package, `ia-core`, with a command of the same name. A project holds everything the pipeline needs — skill, agents, vendored runtime, hook entries — so a developer needs the CLI for one thing: keeping those files current. `check`, the preflight of every run, does it without being asked.

| Step | Trigger | Action |
| --- | --- | --- |
| CLI | registry `latest` > installed (`npm view`, cached 24 h in `~/.ia-core/update-check.json`, 1 h after a failed lookup), or the project's `coreVersion` > installed | `npm install -g <name>@latest` (or the local equivalent when installed as a dependency), then the new CLI re-runs `check` once (`IA_CORE_SELF_UPDATED` stops a loop) |
| Project | `coreVersion` behind, a managed file's hash differs from the template, a file or hook missing | `update`; exit 6 when a managed file or the Claude Code hook entries changed, because the running session loaded the old ones |
| Clone | git hook absent | installed; the run continues |

Rules: never downgrade (a project updated with a newer IA-Core is left alone and the CLI is asked to update); a failed npm update is reported and the run continues with the installed CLI; `--no-update` and `IA_CORE_NO_SELF_UPDATE=1` turn the repairs off; a source checkout (not under `node_modules`) never calls npm. Versioned files carry no machine path and no timestamp, so the same update on two machines yields the same bytes.

The trade-off is deliberate and worth knowing: a published version changes the agents and hooks of every project on its next run, with no review step. The publishing account is therefore part of every team's trust boundary.

## Runtime (CLI)

`init` installs templates, detects commands from `package.json` and records a hash manifest of the files IA-Core owns. `update` re-renders managed files from the installed package, backs up changed ones, removes files no longer shipped, migrates `ia-core.json`. `check` compares manifest hashes with the current templates and with the installed files, and tests `git check-ignore .ia-core`; and, unless `--no-update`, repairs what it finds (see Distribution and updates); its exit code drives the skill's preflight. `validate` checks `ia-core.json`. `CLAUDE.md` / `AGENTS.md` are the team's: `init` and `update` keep only IA-Core's marked block in them (`<!-- ia-core:start -->` … `<!-- ia-core:end -->`, at the top; block-level HTML comments are stripped before Claude Code loads the file), and `check` reports a missing or stale block. Up to 0.9 they were managed whole; `update` backs that file up and starts it over as the block. `init` and `update` also write `.ia-core/memory.md` once (the project's file, never managed) and merge the hook entries into `.claude/settings.json` (other content is kept; a file that is not valid JSON is left alone and reported), install the git `commit-msg` hook in the clone (never over another tool's hook) and add `.ia-core/.gitignore`; `check` treats any of these missing as outdated. The project commands (`summary`, `usage`, `metrics`, `verify`, `hooks`, `bypass`) are the ones in `src/project.mts`.

The CLI has no runtime dependencies and never calls a model, tracker or remote.

## Adapters

| Adapter | Instructions | Agents | Skill |
| --- | --- | --- | --- |
| Claude Code | `CLAUDE.md` | `.claude/agents/*.md` | `.claude/skills/ia-core-issue/` |
| Codex | `AGENTS.md` | `.codex/agents/*.toml` (`name`, `description`, `model`, `developer_instructions`) | `.agents/skills/ia-core-issue/` |
| Antigravity | `AGENTS.md` | `.agents/agents/*.md` (`name`, `description`, `tools`, `subagent: true`, `mainAgent: false`, `model`) | `.agents/skills/ia-core-issue/` |

Project memory is the same for every tool because it lives in the agents' prompts, not in a tool feature: `agentContent` appends a "Project memory" section to every agent (IA-Core's, overrides, studio agents) telling it to read `.ia-core/memory.md` and to leave up to two `Memory:` lines in its run file; `usage --write` at handoff (`collectMemory` in `src/project.mts`) moves those lines under `## Aprendidas`, stamped, deduplicated against the file, the archive and what this issue already gave (`runs/<ID>/.memory-harvested`, so a note the human deleted stays deleted), and moves the oldest past `memory.maxNotes` to `.ia-core/memory-archive.md`. The orchestrator never reads it. Each tool's native memory (Claude Code auto memory, and the others') stays per user and per machine.

OpenCode was dropped in 0.2.0 to keep the adapter surface to the two tools in use; the adapter pattern (`managedTemplates` + `agentContent`) is where another tool would plug in.

Adapters change where files go and their frontmatter, never the gate, the loop limit or the human's role.

## Out of scope in 0.3.0

Model calls, tracker integration, PR creation, usage recording and hooks for Codex, per-developer identity or ranking (metrics are per project on purpose), a USD budget, checking changed files against the Plano. The rest of Phase 2 — epic composition and PR creation — builds on the record format; see the roadmap.
