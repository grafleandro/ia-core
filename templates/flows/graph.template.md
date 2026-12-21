---
name: ia-core-issue
description: Run the IA-Core pipeline for an issue ID or a new engineering request. {{pipelineSummary}}.
---

# IA-Core issue pipeline — flow "{{flowName}}"

The human owns scope. You orchestrate; specialists do the work. This pipeline was drawn in `ia-core studio`: follow the numbered steps and the result of each one exactly; do not add, skip or reorder steps. The **record** `.ia-core/issues/<ID>.md` is the single source of truth and is versioned in git — format and rules in `reference/issue-record.md`. Each agent call leaves a **run file** in `.ia-core/runs/<ID>/` (the agent writes it) and one line under the record's Histórico (you write it). Everything else stays in chat.

`ia-core` below means `node .ia-core/bin/ia-core.mjs`. When a hook refuses an edit or a command, it says why: do what it says. Never work around it — no writing files through the shell, no bypass.

## Run files and Histórico (every agent call)

When invoking an agent, pass the run file path `.ia-core/runs/<ID>/NN-<agent>.md`: {{runFiles}}. Parallel steps add `-<group>` (A, B, …). Suffixes: `-v2`, `-v3` for a step revised after a human gate, `-c1`, `-c2`… for remediation cycles. The agent writes its full report there and returns the same report to you.

After each call, append one line to `## Histórico` in the record:
`- YYYY-MM-DD · NN · <agent> (<the agent's model>) · <result> · runs/<ID>/<file>.md`
Result is short: `ok`, `bloqueado: <why>`, `T01–T03 ok`, `S1 alta`, `needs-human-decision`. Human events use the same line without a file: `- YYYY-MM-DD · 02 · humano · plano v2 aprovado`.

## 0. Preflight (every run)

1. Run `ia-core check .` (global CLI, not `.ia-core/bin`) — it updates IA-Core itself.
   - exit 6 (project updated): ask the human to restart the session. Stop.
   - exit 3 (outdated, not fixed): show its output. Stop.
   - exit 4 (`.ia-core` ignored by git): the record would not be versioned. Ask the human to remove it from `.gitignore`. Stop.
   - command not found: tell the human to run `npm install -g ia-core`; continue with a warning.
2. Read `ia-core.json` → `commands` (test/lint/typecheck/build), `api.openapi`, `git.commitPerTask`.
3. Resolve the issue. Given an ID: load its text from the prompt or repo; ask if missing. No ID: the request is a draft; infer the next ID from `.ia-core/issues/` (keep prefix, separator and zero-padding; default `WI-001`). If `<ID>.md` already exists, resume from its `phase`. Create the record now.

## Steps

Start at 1. After each step, go where its result points (`→ N`). A step with no link for a result stops the issue as written there.

{{steps}}

## Remediation (max {{maxRemediation}} cycles)

Blocking = {{blocking}}. Everything else is a limitation, not a loop.

A result of an agent step that goes back to an earlier step is a remediation cycle (going back from a human gate is a revision, not a cycle): send only the blockers to that step, then come forward again re-running only the steps that raised blockers and the last verification step before the handoff. Increment `remediation` in the frontmatter. After cycle {{maxRemediation}} with blockers left: `status: needs-human-decision`, list the blockers and the exact decision needed. Never loop for polish. When the human decides on a stopped issue, record the decision under Decisões and set `status: in-progress` before continuing.

## {{handoffNumber}}. Handoff

Fill Limitações e handoff. Set `status: ready-for-human-review` when every criterion has evidence, all defined commands pass, and no blocker remains. Then run, in order:
1. `ia-core usage --issue <ID> --write` — writes `tokens` and the Custo section into the record; never write them yourself.
2. `ia-core verify --issue <ID>` — checks the record. Fix every problem it lists; if one cannot be fixed, the issue is not ready.

The human reviews, runs the app and accepts; you do not. Do not commit (unless `git.commitPerTask`), push, open a PR, merge or deploy. Finish by telling the human the status and the record path.

## Token rules

Pass each agent only what it needs — never the whole conversation. Agents answer in their fixed format within their line limit. Summarize into the record; never paste agent output into it — the run file already holds it. Do not re-read run files you just received. Read files only when a decision depends on them.
