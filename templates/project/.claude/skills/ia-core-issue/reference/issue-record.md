# The issue record — `.ia-core/issues/<ID>.md`

One Markdown file per issue, versioned in the project's git. It is **documentation for the team**, not a log: short, direct, no agent prose. Update it at every phase change. Content in the team's language (template below is pt-BR); frontmatter keys and values stay in English because `ia-core summary` reads them.

## Frontmatter

| key | values |
| --- | --- |
| `id` | issue ID, e.g. `WI-003` |
| `title` | one line |
| `status` | `draft` · `awaiting-plan-approval` · `in-progress` · `ready-for-human-review` · `needs-human-decision` · `done` (set by the human) |
| `phase` | `architecture` · `plan-approval` · `tests-design` · `implementation` · `security` · `review` · `verification` · `handoff` |
| `branch` | `issue/<ID>` or `none` |
| `design` / `api` | `yes` / `no` (set by the architect) |
| `remediation` | integer, cycles used (0–3) |
| `updated` | `YYYY-MM-DD` |
| `core` | IA-Core version that ran |
| `tokens` / `cost` | written by `ia-core usage --write` at handoff: total tokens, and USD when `ia-core.json.pricing` covers every model used |
| `budget` | optional, set by the human: token budget for this issue, overriding `ia-core.json.budget.tokensPerIssue` |

## Rules

- Pedido is the human's text, not a rewrite. Max ~5 lines; link the tracker if there is one.
- Decisões: one line each, dated, with the reason. Human approvals and scope changes go here.
- Plano: checkbox per task. Files are listed so parallel implementers never overlap.
- Critérios de aceite: each points to the test (or manual step) that proves it. `(inferido)` until the human approves the plan.
- Verificação: command → result → date. Only commands actually run.
- Achados: `S*` security, `R*` review. Blocking findings are checked when fixed; minor ones stay as limitations.
- Histórico: one line per agent call or human event, in order: `- YYYY-MM-DD · NN · <agent> (<model>) · <result> · runs/<ID>/<file>.md`. `NN` is the pipeline step (01 architect … 07 tester run); `-v2` revised plan, `-c1` remediation cycle. `ia-core summary` reads this section (STEPS, LAST).
- Run files `.ia-core/runs/<ID>/NN-<agent>.md` hold each agent's full report (header: ID · agent · date · Entradas). Versioned with the record by default; a project may ignore `.ia-core/runs/` and keep only the Histórico index.
- Custo: a section written by `ia-core usage --write` at handoff, from `.ia-core/runs/<ID>/usage.jsonl` (the hooks append one row per agent call and per session). Never edit either by hand; an issue with no usage recorded is "not measured", never zero.
- No secrets, access tokens, PII or pasted logs. Trim failing output to the relevant lines.
- Detailed design, when needed, lives in `<ID>.design.md` beside the record. Nothing else is written to `.ia-core/issues/`.

## Template

```markdown
---
id: WI-001
title: Landing page da cotação do dólar
status: in-progress
phase: implementation
branch: issue/WI-001
design: yes
api: no
remediation: 0
updated: 2026-11-07
core: 0.3.0
---

# WI-001 — Landing page da cotação do dólar

## Pedido
Mostrar as cinco cotações PTAX mais recentes, compra e venda, em português. Fonte: API aprovada do BCB.

## Decisões
- 2026-11-07 — Arquiteto: usar `fetch` nativo em vez de adicionar axios. Motivo: nenhuma dependência nova para uma chamada.
- 2026-11-07 — Humano aprovou o plano v1.

## Plano
- [x] T01 — Cliente da API PTAX com cache de 1h · `src/rates/client.ts`, `tests/rates/client.test.ts`
- [ ] T02 — Componente de tabela de cotações · `src/ui/RatesTable.tsx`, `tests/ui/RatesTable.test.tsx`
- [ ] T03 — Página e rota `/cotacao` · `src/pages/cotacao.tsx`

## Critérios de aceite
- [x] CA1 — Exibe exatamente 5 registros, do mais recente ao mais antigo → `tests/rates/client.test.ts::returns five latest`
- [ ] CA2 — Mostra compra e venda com 4 casas decimais → `tests/ui/RatesTable.test.tsx::formats rates`
- [ ] CA3 — Erro da API mostra mensagem amigável, sem stack → `tests/ui/RatesTable.test.tsx::error state`

## Verificação
- `npm test` — 14/14 pass — 2026-11-07
- `npm run lint` — ok — 2026-11-07

## Achados
- [x] S1 (alta) — URL da API montada por concatenação com input do usuário · corrigido em T01
- [ ] R1 (menor) — `formatRate` duplicada em dois arquivos · deixar para follow-up

## Histórico
- 2026-11-07 · 01 · ia-architect (opus) · ok · runs/WI-001/01-architect.md
- 2026-11-07 · 02 · humano · plano v1 aprovado
- 2026-11-07 · 02 · ia-tester (sonnet) · 3 testes red · runs/WI-001/02-tester-write.md
- 2026-11-07 · 03 · ia-designer (haiku) · ok · runs/WI-001/03-designer.md
- 2026-11-07 · 04 · ia-implementer (haiku) · T01 ok · runs/WI-001/04-implementer-A.md
- 2026-11-07 · 05 · ia-security (sonnet) · S1 alta · runs/WI-001/05-security.md
- 2026-11-07 · 04 · ia-implementer (haiku) · S1 corrigido · runs/WI-001/04-implementer-A-c1.md
- 2026-11-07 · 05 · ia-security (sonnet) · ok · runs/WI-001/05-security-c1.md

## Limitações e handoff
- Testes de UI rodam em jsdom; validação visual é manual (passos: abrir `/cotacao`, conferir 5 linhas).
- Branch `issue/WI-001`, 3 commits não enviados. Humano revisa, roda local e aceita.
```
