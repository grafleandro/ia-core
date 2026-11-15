# Neutral spec format

The spec does not follow any company's issue format: phase 4 maps it to the repository's. Content in the team's language (the template below is pt-BR); frontmatter keys stay in English. At most 60 lines. No secrets, no personal data.

## Rules

- **Critérios de aceite**: numbered `CA1…`. Each one is observable and says how to check it — a test, a command, a manual step. A criterion nobody can verify does not enter: turn it into an open question.
- **Fora de escopo**: what someone could reasonably expect from this story and will not be done.
- **Notas técnicas**: only facts found in the code, with `path:line`. No design, no tasks, no library choice — those are the architect's.
- **Perguntas em aberto**: everything left unanswered. An empty list is fine; an invented answer is not.

## Template

```markdown
---
title: Exportar pedidos em CSV
project: loja
date: 2026-11-14
status: draft
issue:
---

# Exportar pedidos em CSV

## Contexto e problema
Quem é afetado, o que acontece hoje e por que importa. 3 a 5 linhas.

## Objetivo
O resultado esperado, do ponto de vista de quem usa. 1 a 3 linhas.

## Fora de escopo
- Exportar em XLSX.

## Critérios de aceite
- CA1 — O botão "Exportar" baixa um CSV com os pedidos do filtro atual · verificação: teste de integração da rota de exportação
- CA2 — Sem pedidos no filtro, o arquivo tem só o cabeçalho · verificação: teste com filtro vazio

## Perguntas em aberto
- Qual o limite de linhas por exportação?

## Notas técnicas
- Fato: a listagem já aplica os filtros em `src/orders/list.ts:42`.
```

`status` is `draft` until the human approves, then `approved`. `issue` receives the issue URL at the end of phase 4.
