---
name: ia-core-issue
description: Run the IA-Core pipeline for an issue ID or a new engineering request. Architect → human plan approval → tests + design → implementers → security → review → verification → handoff.
---

# IA-Core issue pipeline

The human owns scope and approves the plan once. You orchestrate; specialists do the work. The **record** `.ia-core/issues/<ID>.md` is the single source of truth and is versioned in git — format and rules in `reference/issue-record.md`. Each agent call leaves a **run file** in `.ia-core/runs/<ID>/` (the agent writes it) and one line under the record's Histórico (you write it). Everything else stays in chat.

`ia-core` below means `node .ia-core/bin/ia-core.mjs`. When a hook refuses an edit or a command, it says why: do what it says. Never work around it — no writing files through the shell, no bypass.

## Run files and Histórico (every agent call)

When invoking an agent, pass the run file path `.ia-core/runs/<ID>/NN-<agent>.md`: `01-architect`, `02-tester-write`, `03-designer`, `04-implementer-<group>` (A, B, …), `05-security`, `06-reviewer`, `07-tester-run`. Suffixes: `-v2` for a revised architect plan, `-c1`/`-c2`/`-c3` for remediation cycles. The agent writes its full report there and returns the same report to you.

After each call, append one line to `## Histórico` in the record:
`- YYYY-MM-DD · NN · <agent> (<model from ia-core.json.models>) · <result> · runs/<ID>/<file>.md`
Result is short: `ok`, `bloqueado: <why>`, `T01–T03 ok`, `S1 alta`, `needs-human-decision`. Human events use the same line without a file: `- YYYY-MM-DD · 02 · humano · plano v2 aprovado`.

## 0. Preflight (every run)

1. Run `ia-core check .` (global CLI, not `.ia-core/bin`) — it updates IA-Core itself.
   - exit 6 (project updated): ask the human to restart the session. Stop.
   - exit 3 (outdated, not fixed): show its output. Stop.
   - exit 4 (`.ia-core` ignored by git): the record would not be versioned. Ask the human to remove it from `.gitignore`. Stop.
   - command not found: tell the human to run `npm install -g ia-core`; continue with a warning.
2. Read `ia-core.json` → `commands` (test/lint/typecheck/build), `api.openapi`, `git.commitPerTask`.
3. Resolve the issue. Given an ID: load its text from the prompt or repo; ask if missing. No ID: the request is a draft; infer the next ID from `.ia-core/issues/` (keep prefix, separator and zero-padding; default `WI-001`). If `<ID>.md` already exists, resume from its `phase`. Create the record now.

## 1. Architect (blocking)

Invoke `ia-architect` with the request text and the issue ID. Write its output into the record: Decisões, Plano (tasks with disjoint files), Critérios de aceite, `design`/`api` flags, Riscos.

Branch: if the project is a git repo with a clean worktree and a local `main`, create `issue/<ID>` from it (no pull, no remote). Otherwise set `branch: none` and continue — git is optional.

## 2. Human plan approval (the only gate)

Set `status: awaiting-plan-approval`, `phase: plan-approval`. Show the plan to the human. Wait for explicit approval; record it under Decisões with the date, then set `status: in-progress` — product files cannot be edited before that. Revise on request and ask again. After approval there are no more approval stops.

## 3. Tests and design (parallel)

Send both in one message:
- `ia-tester` in mode **write**: the acceptance criteria and the tasks. Returns one failing test per criterion with the red run as proof.
- `ia-designer` only when `design: yes`: the request, the plan, and the ID. Writes `.ia-core/issues/<ID>.design.md`.

Record the `CA → test` mapping.

## 4. Implementers (parallel when tasks are independent)

Group tasks by disjoint files. Invoke one `ia-implementer` per group, in one message, passing only: its tasks, the failing tests for them, the flags, the design file path if any. Each returns red→green proof per task. Tick the task checkboxes in Plano as they complete; record blocked tasks with the reason.

Then run `ia-core usage --issue <ID>`. Exit 5 = over the token budget: set `status: needs-human-decision`, report the printed line, stop.

## 5. Security → 6. Review → 7. Verification (sequential)

- `ia-security`: changed files. Record findings in Achados.
- `ia-reviewer`: diff + record + `reference/definition-of-done.md`. Record findings in Achados.
- `ia-tester` in mode **run**: executes the defined `commands` and maps CA → test → result. Record in Verificação.

## Remediation (max 3 cycles)

Blocking = unmet criterion, failing required check, regression or data-integrity risk, critical/high security finding, out-of-scope change, weakened or skipped test. Everything else is a limitation, not a loop.

For blockers: send them to the affected `ia-implementer` only, then re-run **only the agent that raised them**, then verification. Increment `remediation` in the frontmatter. After cycle 3 with blockers left: `status: needs-human-decision`, list the blockers and the exact decision needed. Never loop for polish. When the human decides on a stopped issue, record the decision under Decisões and set `status: in-progress` before continuing.

## 8. Handoff

Fill Limitações e handoff. Set `status: ready-for-human-review` when every criterion has evidence, all defined commands pass, and no blocker remains. Then run, in order:
1. `ia-core usage --issue <ID> --write` — writes `tokens` and the Custo section into the record; never write them yourself.
2. `ia-core verify --issue <ID>` — checks the record. Fix every problem it lists; if one cannot be fixed, the issue is not ready.

The human reviews, runs the app and accepts; you do not. Do not commit (unless `git.commitPerTask`), push, open a PR, merge or deploy. Finish by telling the human the status and the record path.

## Token rules

Pass each agent only what it needs — never the whole conversation. Agents answer in their fixed format within their line limit. Summarize into the record; never paste agent output into it — the run file already holds it. Do not re-read run files you just received. Read files only when a decision depends on them.
