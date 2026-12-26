# Changelog

## 0.10.0 — 2026-12-26

Memória do projeto igual em toda ferramenta, o `CLAUDE.md`/`AGENTS.md` de volta para o time, e o Obsidian fora. Base: avaliação das páginas de memória e de boas práticas do Claude Code.

### Added
- **Memória do projeto em `.ia-core/memory.md`**, a mesma no Claude Code, no Codex e no Antigravity, com qualquer modelo.
  - Todo agente (os seis do IA-Core, os personalizados e os do Studio) recebe uma seção "Project memory" no prompt: ler o arquivo antes de começar e, quando aprendeu algo que o código e o record não mostram, deixar até duas linhas `Memory: <fato>` no run file.
  - No handoff, `usage --issue <ID> --write` move essas linhas para `## Aprendidas`, com data, issue e papel, sem repetir o que já está no arquivo, no arquivo morto ou o que esta issue já deu (uma nota que você apagou não volta). Imprime quantas entraram; o orquestrador repassa essa linha. O orquestrador nunca lê a memória.
  - `## Fixas` é sua. Acima de `memory.maxNotes` (padrão 40, cerca de 1k tokens por chamada de agente) as notas mais antigas vão para `.ia-core/memory-archive.md`, que nenhum agente lê. `0` desliga.
  - O `init` e o `update` criam o arquivo uma vez; ele é do projeto e nunca é sobrescrito.

### Changed
- **`CLAUDE.md` e `AGENTS.md` são do time.** O IA-Core mantém só um bloco marcado no topo (`<!-- ia-core:start -->` … `<!-- ia-core:end -->`, comentários que o Claude Code não carrega), e o `update` reescreve só esse bloco.
  - Antes, um projeto que já tinha `CLAUDE.md` ou `AGENTS.md` nunca recebia as instruções do IA-Core, e o `check` dizia "up to date". Agora o bloco entra no topo do arquivo e o `check` acusa bloco ausente ou desatualizado.
  - Projetos da 0.9 (arquivo inteiro do IA-Core): o `update` guarda o arquivo no backup e o recomeça só com o bloco. Se você tinha editado, ele avisa: copie suas linhas de volta, fora do bloco.
- **`CLAUDE.md` e `AGENTS.md` mais curtos** (250 → 176 e 256 → 194 palavras): saíram regras que a skill já dá. São pagos em toda sessão e em toda chamada de subagente.
- **`README.ia-core.md` passa a ser gerenciado**, então dicas novas chegam aos projetos existentes. O `update` assume o arquivo com backup. Dicas novas: memória, o bloco do `CLAUDE.md`, `/doctor prompt-audit` e um reporter de testes silencioso em `commands.test`.

### Removed
- **Componente Obsidian.** Saem a nota `IA-Core.md`, a visão `IA-Core.base`, a chave `components` do `ia-core.json` e a caixa no Studio. O `update` remove as duas notas (com backup em `.ia-core/updates/backups/`), tira `components` do `ia-core.json`, apaga a linha `.obsidian/workspace*.json` do `.ia-core/.gitignore` e apaga `.ia-core/.obsidian/` quando só tem o `app.json` que o IA-Core criou. Um vault que você abriu fica como está.

## 0.9.0 — 2026-12-24

O Antigravity passa a ser medido e guardado como o Claude Code. Base: o levantamento de um dev que usa o plugin do Antigravity no VS Code, conferido com a página oficial de hooks.

### Added
- **Uso do Antigravity pelos logs de conversa.** O Antigravity grava um log por conversa, e cada subagente é uma conversa: `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript_full.jsonl` (também `antigravity-cli` e `antigravity-ide`), com uma linha por chamada ao modelo (modelo, tokens de entrada, de cache e de saída). O IA-Core lê esse log (o compacto `transcript.jsonl` quando é o único).
  - Subagente: as chamadas vão para o run file da última tarefa que ele recebeu, então o reuso via `send_message` (`-c1`) fica separado. O nome do agente vem do `TypeName` que o pai passou; sem o log do pai, vem do run file.
  - Conversa principal: a mesma regra de reivindicação da 0.8.0 (entregar um run file com `invoke_subagent` ou editar o record), com `/ia-core-issue` abrindo a cobrança e a primeira mensagem depois do handoff fechando.
  - As linhas vão para o mesmo `usage.jsonl`, a seção `## Custo`, o orçamento e os limites por etapa. Os modelos Gemini não têm preço embutido: ponha-os em `pricing` para ter USD.
- **Hooks do Antigravity em `.agents/hooks.json`**, instalados pelo `init`/`update` com o adaptador `antigravity` (uma entrada `ia-core`; os outros hooks do arquivo ficam).
  - `PreToolUse`: a mesma trava do modo `block` (edição sem issue aprovada, `git push`, descartar trabalho, arquivos do IA-Core), respondida como `{"decision":"deny"}` com exit 0, porque o Antigravity ignora um hook que falha. Aceita os nomes atuais (`write_file`, `edit_file`, `read_file`, `run_command`) e os antigos (`write_to_file`, `replace_file_content`, `view_file`).
  - `Stop`: grava o uso da conversa que terminou (cada subagente tem o seu) e o fim da etapa no Ao vivo.
  - `SessionStart`: a mesma linha de retomada, como `injectSteps`.
  - O Ao vivo recebe início, ferramentas e fim dos subagentes do Antigravity.
  - O comando sobe da pasta em que o Antigravity o roda até achar `.ia-core/bin/ia-core.mjs`; sem ele, responde `{}`.
  - `.agents/hooks.json` entra nos arquivos protegidos do modo `block`.
- **Handoff dentro do sandbox.** O `usage --issue <ID> --write` lê os logs do Antigravity que conseguir; dentro do sandbox do `run_command`, onde a pasta `brain/` pode estar fechada, valem as linhas que os hooks já gravaram. Nada é contado duas vezes (as chaves são as mesmas).
- `usage --rescan` também acha conversas do Antigravity.
- **Studio com o Antigravity.** O Ao vivo anima as issues do Antigravity com os eventos dos hooks novos e mostra os modelos e tiers da ferramenta que rodou a issue (pelos modelos medidos; sem medição, pela ferramenta do projeto), não os do Claude Code. Os textos do Studio deixam de dizer que só o Claude Code mede tokens.

### Changed
- A seção `## Contexto (Antigravity)` (pico de contexto lido dos `.db`) só aparece quando não há log de conversa, em builds antigos do Antigravity.

## 0.8.0 — 2026-12-24

O orquestrador carrega menos contexto, e só o trabalho do pipeline é cobrado da issue. Base: o feedback de um projeto com 22 issues, em que a sessão principal (o orquestrador) somava ~82% do custo, com ~305k tokens de contexto relidos a cada volta, e em que uma sessão que só leu arquivos de uma issue fechada foi cobrada nela.

### Changed
- **Uma sessão nova a cada parada humana.** Na aprovação do plano (ou em qualquer portão humano de um fluxo aberto), em `needs-human-decision` e no handoff, o orquestrador garante que o record tem tudo e termina com `Para continuar: /clear e depois /ia-core-issue <ID> <resposta>`. A sessão nova lê o record e segue da `phase`; o texto depois do ID é a resposta do humano. Responder na mesma sessão continua funcionando. O `CLAUDE.md` e o `AGENTS.md` deixam de mandar emendar a próxima issue na mesma sessão.
- **O orquestrador não faz trabalho de especialista** (regras de token da skill): não lê código do produto, não roda testes nem build, não imprime diff nem log (`git diff --name-only` basta), e passa aos agentes caminhos (record, run files, design) e IDs de tarefa, nunca conteúdo. Testes, implementers e reviewer leem o plano e os critérios no record.
- **Contrato de retorno dos agentes.** O relatório completo fica só no run file; o agente devolve as linhas que o orquestrador registra (uma por tarefa, critério ou achado), o `Result:` e o caminho do run file. O architect continua devolvendo o plano, que o humano aprova. Agentes novos criados no Studio já nascem com esse contrato; agentes personalizados antes desta versão mantêm o texto deles.

### Fixed
- **Cobrança da sessão principal.** Uma tool call só reivindica uma issue quando é trabalho do pipeline: entregar um run file a um agente (o primeiro run file do prompt) ou editar o próprio record (`issues/<ID>.md` ou `<ID>.design.md`). `Bash`, `Read`, `Grep` e `Glob` que só mencionam a issue não cobram mais nada. A conversa desde o `/ia-core-issue` até a primeira reivindicação conta para a issue; a cobrança termina na primeira mensagem do humano depois do `usage --issue <ID> --write` do handoff, ou quando outra issue é reivindicada.
- **`ia-core usage --rescan`** recalcula as linhas `00-orchestrator` de todas as issues com a regra nova, a partir dos transcripts que ainda estão na máquina. Uma sessão que não reivindica mais a issue ganha uma linha zerada (a última linha por chave vale); sessões sem transcript ficam como estavam. Para uma issue já fechada, ele lembra de rodar `usage --issue <ID> --write` de novo.

### Added
- **Aviso de contexto e de orçamento durante a issue.** No `PreToolUse` de cada entrega a um agente (só na sessão principal), o hook lê o último uso do transcript e, uma vez por sessão, avisa o orquestrador quando o contexto passa de `budget.orchestratorContext` (padrão 150k; `0` desliga). Também avisa, uma vez por issue, quando o gasto chega a 80% do orçamento. Só avisa (`additionalContext`), nunca bloqueia; o estado fica em `.ia-core/runs/<ID>/.warned.json`, local.
- **Nota de gasto do orquestrador:** `ia-core usage --issue` diz quando o próprio orquestrador passou de `budget.orchestratorTokens` (padrão 20M; `0` desliga). É uma nota, não exit 5.
- **Tabela de preços padrão.** Com `pricing` vazio, o custo em USD sai dos preços de lista da Anthropic embutidos no runtime (de 2026-12-24; cache write a 1,25× e Haiku 5.5 na faixa até 100k). A seção Custo diz quando usou essa tabela; um `pricing` no `ia-core.json` substitui a tabela inteira.
- O `update` acrescenta as chaves novas de `budget` sem mudar valores que o projeto já escolheu; o `validate` confere as três.

## 0.7.0 — 2026-12-23

O Studio mostra o pipeline trabalhando e o fluxo sai do projeto.

### Added
- **Exportar e importar um fluxo; biblioteca da máquina.** Um fluxo só existe no checkout onde o Studio o salvou: um worktree, um clone novo ou outro projeto não o têm até ele ser commitado lá. Agora ele sai do projeto num arquivo só.
  - **Exportar** (Studio) ou `ia-core flow export <nome> [--out arquivo]`: um JSON (`format: "ia-core-flow"`) com o fluxo e os arquivos de agente do projeto que ele usa (agentes novos e personalizações dos do IA-Core). As skills vão só pelo nome; o destino avisa as que faltam.
  - **Importar** (Studio) ou `ia-core flow import <arquivo> [--as nome] [--replace] [--replace-agents] [--select]`. Nunca sobrescreve sem perguntar: fluxo com o mesmo nome pede outro nome ou substituir (o atual vai para o histórico), e agente diferente pede substituir (o atual vai para `.ia-core/agents/.backup`). Com conflito, nada é gravado. Os agentes passam pela mesma validação do Studio.
  - **Biblioteca da máquina:** cada **Aplicar** e cada **Exportar** guarda o pacote em `~/.ia-core/flows/<projeto>/<fluxo>.json` (`IA_CORE_HOME` troca a pasta). O Studio lista a biblioteca com **Importar**; `ia-core flow list` também. Se a pasta da home não puder ser gravada, o Aplicar segue e só avisa.
- **Studio: aba Ao vivo** (`/live`, botão **● Ao vivo** no editor). Mostra a issue rodando como um estúdio isométrico: cada passo do fluxo é uma estação com um personagem do tipo do agente. Quem está com a tarefa trabalha e mostra a ferramenta que está usando; o run file corre pelo trilho do resultado escolhido; voltas (`duvidas`, `bloqueado`) ficam em vermelho; a espera por você aparece com a mão levantada. Tem câmera que segue o trabalho, **Andar inteiro**, linha do tempo, eventos, tokens por modelo e replay de qualquer issue (1×/4×/16×).
  - Os hooks do Claude Code gravam `.ia-core/runs/<ID>/events.jsonl`: `start` (o orquestrador entrega um run file, `PreToolUse` na ferramenta Agent), `tool` (ferramenta usada por um subagente), `stop` (com o `Result:` do agente) e `wait` (o turno terminou com a issue aberta). Só registram, nunca bloqueiam; se falharem, o pipeline segue sem animação. De um comando de shell fica só o programa (`npm test`), nunca os argumentos. `events.jsonl` e `runs/.live.json` são locais (ficam no `.ia-core/.gitignore`).
  - O matcher do `PreToolUse` passa a incluir `Agent|Task|Read|Grep|Glob|Skill`: o hook roda em mais chamadas (sai rápido quando não há issue).
  - O Studio lê também os worktrees do projeto (`git worktree list`): uma issue rodando num worktree aparece no Studio do checkout principal.
  - Codex e Antigravity não têm esses hooks: a aba anda pelos run files e pelo Histórico do record, com menos detalhe.
  - **Retrato** no perfil do agente (`portrait:` no frontmatter): analista, arquiteto, avaliador, testador, designer, dev, segurança, revisor, verificador, orquestrador ou genérico. Vazio = o do agente do IA-Core ou um palpite pelo nome (`ia-refinamento` → analista). Só o Studio lê; o agente instalado não muda.

## 0.6.0 — 2026-12-21

O Studio vira um editor de fluxo aberto, no estilo do harness da Ágata: você desenha o pipeline arrastando e ligando blocos, e o `/ia-core-issue` segue o que foi desenhado. O Studio não executa nada; continua sendo o `/ia-core-issue` que roda.

### Added
- **Fluxo aberto (grafo).** Um fluxo clonado ou novo é um grafo em `.ia-core/flows/<nome>.json`: blocos Início (preflight fixo), Agente, Aprovação humana e Fim (handoff fixo), ligados por resultados. Cada agente tem até 5 resultados (o primeiro é o caminho normal, ex.: `ok`, `bloqueado`) e uma saída opcional `limite`. Vários destinos no mesmo resultado = passos em paralelo; um passo com várias entradas espera todas as que rodaram. Voltar a um passo anterior = ciclo de remediação (de uma aprovação, revisão `-v2`).
- **`SKILL.md` gerado do grafo** (`templates/flows/graph.template.md` + `renderGraphSkill`): passos numerados, para onde cada resultado vai, paralelismo, junções, condição, limites e arquivo de execução de cada passo. O preflight, o handoff, a remediação e as regras de token continuam os textos curados. O default continua com o `SKILL.md` curado, sem mudança.
- **Editor visual** (`ia-core studio`): arrastar blocos, ligar resultados arrastando a saída ● até outro bloco, adicionar e remover blocos e ligações, painel de validação (clique leva ao bloco), prévia do `SKILL.md` que será instalado e **Usar no /ia-core-issue** (seleciona + gera os arquivos).
- **Agente completo no bloco:** agente (escolher ou criar um novo), perfil (vira a `description`), tier, modelo específico por ferramenta (`model-claude`/`model-codex`/`model-antigravity`, opcional), prompt com contador (ideal 800–1.600, máx. 4.000 caracteres), ferramentas e esforço. Agentes novos são instalados para Claude Code, Codex e Antigravity.
- **Limites por passo:** tokens por chamada, chamadas por issue e linhas por resposta. Vão para o `SKILL.md` e para `.ia-core/flow-limits.json`; o `ia-core usage --issue` acusa o estouro (exit 5) e o fluxo segue a saída `limite` ou para em `needs-human-decision`.
- **Validação** (`validateFlow`): um Início e ao menos um Fim, tudo alcançável, caminho até o Fim de todo bloco, resultado normal ligado, aprovação com `aprovado`, sem loop no caminho normal, agente existente, prompt no limite, arquivos de execução sem repetição.
- **Pulo por resultado:** um resultado extra ligado a um passo mais adiante pula os passos do meio (ex.: o Tester devolve `sem-design` e vai direto para os Implementers). A validação avisa quando um pulo deixa um agente que edita arquivos (ferramenta `Edit`) alcançável sem passar por nenhuma aprovação humana, porque o hook só libera edição do produto depois do `aprovado`.
- **Skills no agente:** no Studio, cada agente pode receber skills (ex.: `skill-creator` no arquiteto). O prompt gerado lista cada skill com o caminho, para o agente ler só quando a tarefa pede: a skill só custa token quando é usada. No Claude Code não se usa o `skills:` do subagente, porque ele pré-carrega a skill inteira. Uma skill que não está no projeto é procurada nesta máquina (`~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, plugins do Claude Code), e o Studio oferece instalá-la em `.claude/skills` e `.agents/skills`, para ela ir junto com o repositório. Não instalada, ela fica fora do prompt e a validação avisa: o agente segue com o que tem.
- **Seu fluxo é seu: a atualização nunca muda nem perde um fluxo que você montou.** O IA-Core só controla o default.
  - Cada fluxo guarda de qual default foi clonado (`basedOn`), e a cópia desse default fica em `.ia-core/flows/.defaults/<versão>.json`. No Studio, a seção **Origem** lista o que o default ganhou ou perdeu desde o clone, e **Ver o padrão da X** abre o default antigo só para consulta (dá para cloná-lo).
  - **Histórico** em `.ia-core/flows/.history/<nome>/`: a versão de antes de cada sessão de edição, de cada restauração e de cada exclusão (até 30 por fluxo). No Studio, **Restaurar** volta uma versão e **Fluxos excluídos → Recuperar** traz de volta um fluxo apagado. Tudo em JSON versionado com o projeto, sem dependência nova.
  - Se o arquivo do fluxo selecionado sumir, o `update` o restaura do histórico.
- **Componente Obsidian (ligado por padrão):** `.ia-core` vira um vault do Obsidian, com a nota `IA-Core.md` e a visão `IA-Core.base` dos issues (aguardando você, em andamento, todas), montada do frontmatter dos records. Desliga com `"components": { "obsidian": false }` no `ia-core.json` ou no Studio. Projetos existentes ganham o componente no próximo `update`; essas notas não pedem reinício da sessão.

### Changed
- O fluxo selecionado é sempre o executado: `check` compara os arquivos com o fluxo e regenera quando ele mudou (exit 6, reiniciar a sessão). Um fluxo com erro não pode ser selecionado.
- Nunca mais se troca o fluxo da pessoa pelo default sem avisar. Se o fluxo selecionado sumir ou ficar com erro (por exemplo, porque uma versão nova valida mais), o `check` e o `update` mantêm o último `SKILL.md` gerado dele e avisam (`WARNING`); o Studio recusa o **Aplicar** e mostra o motivo.
- O servidor do Studio recusa escrita vinda de outra origem e corpo que não seja JSON.
- O schema do `ia-core.json` passa a aceitar `flow` (faltava desde a 0.5.0) e `components`.
- Fluxos clonados na 0.5.0 (lista de passos) eram desenhados a partir do default instalado e mudavam a cada atualização. O `update` agora os congela como fluxo aberto (o arquivo antigo fica no histórico); o `SKILL.md` deles passa a ser gerado do desenho.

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
