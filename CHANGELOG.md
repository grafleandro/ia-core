# Changelog

## 0.5.0 — não publicado

### Added
- **Fluxo como dado + `ia-core studio`.** O pipeline (antes só prosa no `SKILL.md`) agora é um spec estruturado (`templates/flows/default.json`): passos, agentes, tiers, paralelo/sequência, gate, condição e loop (`maxRemediation`). O `SKILL.md` é gerado desse spec (`src/flow.ts`) — idêntico ao de antes no default.
- **Camadas default/custom.** O default do pacote é **somente leitura** e atualizado pelo `update`; você clona para um fluxo custom em `.ia-core/flows/<nome>.json` e/ou sobrescreve agentes em `.ia-core/agents/<nome>.md` — ambos sobrevivem ao `update`. `ia-core.json.flow` escolhe o fluxo efetivo; `install`/`update`/`check` geram o `SKILL.md` a partir dele (fallback defensivo pro estático).
- **`ia-core studio [dir]`.** Editor local (servidor em `127.0.0.1`, Node `http` puro, sem dependência) com canvas: clicar num nó edita tier (fluxo) e prompt/tools/esforço (agente); clonar o default e **Aplicar** regenera os arquivos.
- **Esforço por agente.** Override opcional `effort` → `effort:` no Claude Code e `model_reasoning_effort` no Codex; **ignorado no Antigravity** (não há parâmetro de esforço por agente).

### Notes
- Retrocompatível: sem fluxo/agente custom, o comportamento é o de 0.4.x (o `SKILL.md` gerado do default é idêntico ao shipado).

## 0.4.3 — 2026-12-18

### Changed
- `usage`: a mensagem de "não medido" agora é precisa — tokens só são medidos no Claude Code (hooks); o **plugin do Antigravity (`google.google-antigravity`) não grava uso em disco**, então não é medido (o standalone grava `gen_metadata`, que o `usage` ainda lê). Antes a mensagem dizia que o Antigravity gravava contexto no handoff, o que não vale pro plugin.

## 0.4.2 — 2026-12-02

### Fixed
- Implementer: o passo 5 (lint/typecheck) agora avisa que esses comandos varrem o repo inteiro, que o ruído pré-existente (ex.: CRLF) não é dele, e **proíbe autofix (`--fix`/`--write`) ou rodar repo-wide**. Evita o caso em que o implementer rodava `--fix` amplo sobre ~30 mil erros de fim-de-linha pré-existentes e reformatava arquivos fora de escopo (inclusive `.ia-core/bin/ia-core.mjs`).

## 0.4.1 — 2026-12-01

### Added
- Antigravity: **contabilidade de tokens de contexto (não custo)**. O Antigravity não expõe tokens de saída nem custo — só o ledger de contexto por conversa, num SQLite local (`~/.gemini/antigravity/conversations/<uuid>.db`, mesmo schema no CLI `agy`). No handoff, `ia-core usage` lê esse banco **sem dependência** (formato SQLite + decode de protobuf, sem npm e sem `node:sqlite`), para as conversas ativas na janela da issue (correlação por tempo — o `.db` não guarda o caminho do repo de forma confiável), e grava `.ia-core/runs/<ID>/context.jsonl`: pico de contexto por conversa, split System Prompt / Tools / Chat Messages, janela do modelo e tier (`gemini-*-pro` → strong, `-flash` → cheap, `-argon` → medium).
- `ia-core usage --write` carimba uma seção separada `## Contexto (Antigravity)` no registro e `contextTokens` no frontmatter. Nunca é misturado com a tabela de Custo do Claude. `--json` ganha um bloco `antigravity`.

### Fixed
- Preflight: agentes abriam `.ia-core/bin/ia-core.mjs` (o runtime do projeto, que nunca teve `check`), concluíam que o comando não existia e travavam o pipeline. Agora o runtime do projeto responde a `check`, `init`, `update` e `validate` com o comando certo — `ia-core <comando> .`, o CLI global no PATH — e exit 2; o `--help` dele diz o mesmo. O passo 1 do preflight no skill nomeia o CLI global.
- Hook do Claude Code: numa branch que saiu da `main` antes do `.ia-core/bin/ia-core.mjs` existir (arquivo versionado, mas `.claude/settings.json` é local e não muda entre branches), o hook quebrava com `MODULE_NOT_FOUND` a cada evento. Agora o comando do hook é fail-open — carrega o runtime só se o arquivo existir, senão sai 0 em silêncio (mesmo comportamento que o hook do git já tinha). Projetos existentes passam a usar o hook protegido ao rodar `ia-core update`.

### Notas
- O layout SQLite do Antigravity é engenharia reversa da comunidade (campos de protobuf sem rótulo): uma leitura que não fecha é descartada, não reportada errada. Um update do Antigravity pode exigir ajuste do leitor — há teste com fixture (`tests/antigravity.test.js`) que fixa o decode.
- Sem tokens de saída, não há custo em USD para o Antigravity; é contabilidade do tamanho do contexto (lado da entrada).

## 0.4.0 — 2026-11-22

### Added
- Antigravity adapter: `init`/`update --adapters antigravity` (also part of `all`). It installs `AGENTS.md`, the skill in `.agents/skills/ia-core-issue/` and the six specialists as custom agents in `.agents/agents/ia-*.md` (subagent only, tools mapped to Antigravity's names). Run the pipeline with `/ia-core-issue <ID or request>`.
- `ia-core.json.models.antigravity`: Antigravity agents take a tier, not a model id — defaults `pro` (strong), session model (medium), `flash` (cheap).

### Changed
- `AGENTS.md` names the custom agents of both Codex and Antigravity. Codex projects receive the new text on their next `check`.

### Not included
- Hooks for Antigravity: no edit guard, no usage recording, no session-resume line. As with Codex, its issues report "not measured" and enforcement rests on the git `commit-msg` hook and `verify` in CI.

## 0.3.0 — 2026-11-14

Governance: what a tech lead needs to run the pipeline with a team. Nothing here spends tokens — it is hooks, git and commands.

### Cost
- Claude Code `SubagentStop` and `Stop` hooks record tokens per pipeline step and per session in `.ia-core/runs/<ID>/usage.jsonl`, read from the transcripts (counted once per model call; a call with no recorded usage is unknown, not zero).
- `usage [--issue ID] [--write] [--json]`: per issue or per step. `--write` stamps `tokens`, `cost` and a `## Custo` section into the record at handoff.
- `ia-core.json.budget.tokensPerIssue` (or `budget:` in a record): `usage --issue` exits 5 when the issue reaches it and the skill stops with `needs-human-decision`.
- `ia-core.json.pricing` (optional, USD per million tokens by model-name fragment) adds USD. No prices are shipped: they go stale.
- `summary` gains a TOKENS column.

### Attribution and enforcement
- git `commit-msg` hook, installed per clone by `init`, `update` and `hooks`: adds `IA-Core-Issue: <ID>` from the `issue/<ID>` branch, the staged record, or an existing trailer.
- `ia-core.json.enforcement.mode`: `warn` (default, also for upgraded projects) reports commits made outside an issue; `block` makes the Claude Code `PreToolUse` hook refuse product-file edits without an `in-progress` issue on the branch, edits before plan approval, `git push` and destructive git commands, and makes git refuse unattributed commits; `off` disables the checks. `enforcement.exempt` lists paths that never need an issue.
- `bypass "<reason>" [--hours N]`: the human's exception, refused when run through a coding tool; commits made meanwhile carry `IA-Core-Bypass`.
- `verify --range A..B` audits commit attribution (for CI; fails in `block` mode or with `--strict`). `verify --issue <ID>` checks the record's bookkeeping, replacing two Definition of Done items a reviewer used to check by reading.
- The skill sets `status: in-progress` at plan approval and again after a human decision on a stopped issue — the guard keys on it.

### Metrics and team view
- `metrics [dir ...] [--since 90] [--window 30] [--json]`: first-pass rate, remediation cycles, tokens by role, commits and added lines by class (pipeline, bypass, AI co-author outside the pipeline, other), and code turnover within the window, pipeline vs outside.
- `summary` and `metrics` accept several project directories and add a rollup.

### Install
- New managed file `.ia-core/bin/ia-core.mjs`: the project runtime, vendored so hooks, git and CI need only Node. `init` and `update` merge four hook entries into `.claude/settings.json` (existing content kept), install the git hook and add `.ia-core/.gitignore`; `check` treats missing hooks as outdated.
- `SessionStart` hook prints one line when an issue is in progress or awaiting approval on the branch, a bypass is open, or the clone lacks the git hook — nothing otherwise.
- `validate` and the JSON Schema cover `enforcement`, `budget` and `pricing`; `update` adds them to existing `ia-core.json` files.

### Prompts
- Architect uses `GLOSSARY.md` terms when the file exists; reviewer applies `CODING_STANDARDS.md` when it exists (standards are enforced at review, where context is cheapest); tester takes expected values from the criterion, never recomputed the way the code computes them.
- `CLAUDE.md` / `AGENTS.md`: a change "fora do IA-Core" now goes through a bypass the human opens, so it is recorded.
- Tests: word ceilings for `CLAUDE.md`, `AGENTS.md`, the skill and every agent prompt.

### Distribution
- Published as the npm package `ia-core`: `npm install -g ia-core` gives the `ia-core` command. The package ships `dist/`, `templates/project/`, `schemas/` and the docs.
- `check` now repairs instead of reporting. It updates the CLI through npm when the registry (asked at most once a day) or the project has a newer version, then runs `update` on the project, and exits 6 when files the session loaded changed so the agent asks for a restart. `--no-update` keeps the old report-only behaviour; `IA_CORE_NO_SELF_UPDATE=1` keeps the CLI version. A source checkout never updates itself.
- Never a downgrade: `check` and `update` refuse to write this CLI's files over a project updated with a newer IA-Core.
- Versioned files are the same on every machine: `.ia-core/config.json` no longer records `coreSource` (a local path), `managed-files.json` has no timestamp, and `.ia-core/updates/` (logs and backups) is git-ignored. Two developers updating to the same version produce no git conflict.
- The skill's preflight runs `ia-core check .` from PATH.

### Not in this version
- Usage for Codex (reported as "not measured"); a USD budget; checking changed files against the Plano.
- Not published yet, and the self-update was tested against a stand-in for npm, not the real registry. Run on Linux only so far. The Windows paths (git hook under Git for Windows, hook entries in exec form) follow the documented behaviour but were not executed on Windows.

## 0.2.1 — 2026-11-08

Traceability restored after the 0.2.0 rewrite dropped the per-step run files.

- Every agent call writes its full report to `.ia-core/runs/<ID>/NN-<agent>[-vN|-cN].md` (the agent writes it; read-only agents gained `Write` for that file only). Numbering follows the pipeline step; suffixes mark revised plans and remediation cycles.
- Record gains `## Histórico`: one line per agent call or human event — date, step, agent, model, result, run file. The orchestrator writes only this line.
- `summary` adds STEPS (Histórico lines) and LAST (last step and agent).
- Definition of Done: Histórico complete and every line points to an existing run file.
- Run files are versioned with the record by default; ignoring only `.ia-core/runs/` is a documented option.
- `CLAUDE.md` / `AGENTS.md` now state when the pipeline applies: any change to product code, tests, versioned content, config or deploy goes through an issue (also after a handoff); questions, research, temporary material and diagnostics run directly; when unsure, ask first.

## 0.2.0 — 2026-11-07

Rewrite focused on fast, safe, low-token implementation on cheap models.

### Pipeline
- New order: architect (blocking) → human plan approval → tester **writes failing tests** + designer (parallel, designer only for UI) → implementers (parallel on disjoint files, TDD) → security → reviewer → tester **runs checks** → handoff.
- `ia-test-planner` retired; `ia-tester` has write/run modes. New `ia-designer`. Documentation agent dropped: the issue record is the living documentation.
- Implementers must update the OpenAPI file when an HTTP endpoint changes (`ia-core.json.api.openapi`, flag `api: yes` from the architect).
- Definition of Done (`reference/definition-of-done.md`) used by implementers and the reviewer.
- Remediation still capped at 3 cycles; only the agent that raised a blocker re-runs.
- Every agent has a fixed output format and a line limit; the skill passes each agent only its inputs.

### Model tiers
- `ia-core.json.models` maps `strong`/`medium`/`cheap` to a model per adapter. Architect → strong; tester, security, reviewer → medium; designer, implementers → cheap. Defaults: Claude `opus`/`sonnet`/`haiku`; Codex `gpt-6-astra`/`gpt-6.1-sol`/`gpt-6-luna` (official Codex model page, 2026-11). `check` flags agents as outdated when `models` changes; `update` re-renders them.
- OpenCode adapter removed; Claude Code and Codex remain.

### Record
- `.ia-core/state.json` and `events.jsonl` replaced by one short Markdown record per issue, `.ia-core/issues/<ID>.md`, versioned in the project's git. Format in `reference/issue-record.md`.

### CLI
- New `check`: exit 3 when the install is behind this checkout or files are missing, exit 4 when `.ia-core` is git-ignored. The skill runs it as step 0 of every run.
- `init` detects `commands` from `package.json`, records `coreSource`, warns when `.ia-core` is ignored.
- `update` removes files no longer shipped (with backup) and migrates `ia-core.json` (`commands`, `api`, `git`).
- `summary` rewritten to read record frontmatter and Plano checkboxes.
- Removed the legacy state-machine commands (`advance`, `approve`, `packet`, `agent-run`, `handoff`, `evidence`, `review`, `accept`, `learning`), the demo script and the duplicated operating-model docs (`agents/`, `skills/`, `workflows/`, `policies/`, `contracts/`, `adapters/`).
- Tests rewritten: 8 CLI tests covering install, adapters, model tiers, check/update migration, gitignore detection, summary, validate.

## 0.1.0 — 2026-10-31

- Initial architecture, operating-model documents, JSON-state issue workflow, six agents, Claude/Codex/OpenCode adapters, legacy manual pilot runtime.
