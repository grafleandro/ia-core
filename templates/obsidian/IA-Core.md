---
tags: [ia-core]
---
# IA-Core

Esta pasta (`.ia-core`) é um vault do Obsidian. Abra-a em **Obsidian → Abrir pasta como vault** para acompanhar os issues do projeto.

![[IA-Core.base]]

## Onde está cada coisa

- `issues/` — um record por issue (`<ID>.md`): pedido, decisões, plano, critérios de aceite, verificação, achados e histórico. As propriedades (status, fase, tokens, custo) alimentam a tabela acima.
- `runs/<ID>/` — o relatório completo de cada chamada de agente, na ordem do histórico do record.
- `flows/` — os fluxos desenhados no `ia-core studio`; o `flow` do `ia-core.json` diz qual o `/ia-core-issue` segue.
- `agents/` — os agentes criados ou personalizados no Studio.

## Regras

- Quem escreve os records é o `/ia-core-issue`. Mudar o `status` à mão vale só para o que é da pessoa: `done` depois de revisar.
- Esta nota e o `IA-Core.base` são gerenciados: o `ia-core update` os reescreve. Para visões suas, crie outras notas ou outro `.base`.
- Para desligar este componente: `"components": { "obsidian": false }` no `ia-core.json` (ou no Studio).
