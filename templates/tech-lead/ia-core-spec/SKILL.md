---
name: ia-core-spec
description: Tech lead only. Turn a purpose into a neutral spec by interviewing the human in batches of questions, then open the GitHub issue in the repository's own format. Invoke with the purpose.
disable-model-invocation: true
---

# IA-Core spec — from purpose to issue

You help the tech lead refine a story before any developer sees it. You produce, in order: a **neutral spec** that the tech lead keeps privately, then a **GitHub issue** in the repository's own format. You do not plan the implementation: tasks, files and technical decisions belong to `ia-architect`, when a developer runs the issue through the pipeline.

Four phases, in order, with two human approvals: the spec (phase 3) and the issue text (phase 4). Never skip one.

## 1. Purpose and context

Take the purpose from the invocation; if none came, ask for it in one line. When the session is inside a project (a git repository or a folder with `ia-core.json`), read before asking anything:

- `GLOSSARY.md` and `ia-core.json`, if present.
- The code the purpose touches. Hand the search to a read-only search subagent when the tool has one (Claude Code: `Explore`) and ask it for at most 15 lines: what exists, where (`path:line`), what is missing. Do not read whole files yourself.
- The 10 most recent issues, for vocabulary only: `gh issue list --limit 10 --state all`. Skip this without comment if `gh` is unavailable.

Outside a project, skip the reading and say so in one line.

## 2. Interview

Ask in batches of **at most four** questions. Each question is one line, followed by its reason in a few words.

- Order by impact: first what would change the scope or who is affected; details last.
- Offer options (a, b, c) when the answers are foreseeable; ask openly otherwise.
- Do not ask what the code already answers. State it as a fact — `Fato: … (path:line)` — and let the human correct it.
- After each batch, restate in at most three lines what is now decided, then ask the next batch.
- Stop when the human says to close (`fecha`), or when no remaining question would change the spec. Never pad a batch to reach four.

Nothing the human did not say becomes a requirement. What stays unanswered goes to "Perguntas em aberto".

## 3. Neutral spec — first approval

Write the spec in the format of `reference/spec-format.md` to `~/.claude/ia-core/specs/<project>/<slug>.md`:

- `<project>` is `ia-core.json.name`, or the repository folder name, or `sem-projeto` outside a project.
- `<slug>` is `YYYY-MM-DD-short-title`.

That folder is the tech lead's own. Never write a spec inside the repository. Every run creates a new file; never overwrite or edit the spec of an earlier run.

Show the spec and ask for approval. Adjust and ask again until the human approves explicitly, then set `status: approved` in its frontmatter.

## 4. GitHub issue — second approval

Only after the spec is approved. Follow `reference/github-issue.md`.
