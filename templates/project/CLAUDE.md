# IA-Core

This project runs the IA-Core issue pipeline. For any issue ID or engineering request, use `/ia-core-issue <ID or request>` and follow `.claude/skills/ia-core-issue/SKILL.md` — including the preflight check that verifies IA-Core is up to date.

## When the pipeline applies

- **Through `/ia-core-issue`:** any change to product code, tests, versioned content, configuration or deploy files — also after a handoff. Small issues are normal; open the next ID, in a fresh session (`/clear` first): the record carries everything, and a session that keeps going re-reads all of it on every turn.
- **Directly, no pipeline:** questions, reading or explaining code, research, generating material into a temporary folder, diagnostic commands, explaining the record.
- **Unsure:** ask the human in one line before editing anything.
- Never edit product files outside an issue. When the human asks for a change "fora do IA-Core", ask them to open a bypass in their own terminal first — `node .ia-core/bin/ia-core.mjs bypass "<motivo>"` — so the change is recorded. Never open a bypass yourself, and never work around a hook that refuses an edit or a command.

The record `.ia-core/issues/<ID>.md` is the single source of truth for an issue and is versioned in git; read it first when resuming and keep it short. The human approves the plan once, right after the architect, then reviews the final handoff and runs the app. Never commit, push, open a PR or deploy unless `ia-core.json` says so.

Specialists live in `.claude/agents/ia-*.md`. Pass each one only what it needs.
