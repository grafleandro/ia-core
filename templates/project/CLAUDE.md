# IA-Core

This project runs the IA-Core issue pipeline: for any issue ID or engineering request, use `/ia-core-issue <ID or request>`. Its skill holds the whole process.

## When the pipeline applies

- **Through `/ia-core-issue`:** any change to product code, tests, versioned content, configuration or deploy files — also after a handoff. Small issues are normal; open the next ID in a fresh session (`/clear` first).
- **Directly, no pipeline:** questions, reading or explaining code, research, generating material into a temporary folder, diagnostic commands, explaining an issue's record (`.ia-core/issues/<ID>.md`).
- **Unsure:** ask the human in one line before editing anything.
- Never edit product files outside an issue. When the human asks for a change "fora do IA-Core", ask them to open a bypass in their own terminal first — `node .ia-core/bin/ia-core.mjs bypass "<motivo>"` — so the change is recorded. Never open a bypass yourself, and never work around a hook that refuses an edit or a command.

Notes earlier issues left about this project are in `.ia-core/memory.md`; read it before working here outside the pipeline.
