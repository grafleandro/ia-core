// Flow as data. A flow describes the pipeline; the ia-core-issue SKILL.md is generated from it, and /ia-core-issue follows it.
// Two shapes:
//  - v1 (the package default and 0.5.0 clones): a step list rendered through the curated skill.template.md.
//  - v2 (open flow, edited in `ia-core studio`): a graph of blocks (start, agent, approval, end) linked by results,
//    rendered by renderGraphSkill. Agents themselves (prompt, tools, tier, models, effort) live in agent files, shared by flows.
// Dependency-free.
import { readFileSync } from 'node:fs';

export interface FlowStep {
  id: string;
  n?: string;
  title: string;
  kind?: 'agent' | 'gate' | 'system' | 'parallel' | 'sequence';
  agent?: string;
  tier?: 'strong' | 'medium' | 'cheap';
  mode?: string;
  runFile?: string;
  blocking?: boolean;
  gate?: string;
  note?: string;
  condition?: string;
  parallelN?: boolean;
  parallel?: FlowStep[];
  sequence?: FlowStep[];
}

export type NodeType = 'start' | 'agent' | 'approval' | 'end';
/** Per-step limits. 0 or absent = no limit. Checked by the orchestrator (calls, lines) and by `ia-core usage` (tokens, calls). */
export interface NodeLimits { maxTokens?: number; maxCalls?: number; maxLines?: number }
export interface FlowNode {
  id: string;
  type: NodeType;
  title: string;
  x: number;
  y: number;
  agent?: string;
  mode?: string;
  /** Run-file stem, e.g. `05-security`. Empty = generated from the step order and the agent name. */
  runFile?: string;
  /** What the orchestrator does at this step, in its own words (the agent's prompt is in the agent file). */
  instructions?: string;
  /** Possible results of the step; the first is the normal path. Approval blocks have fixed results. */
  outcomes?: string[];
  condition?: string;
  /** One call per group of independent tasks (disjoint files), all in one message. */
  parallel?: boolean;
  limits?: NodeLimits;
}
/** A link from one result of a block to another block. `outcome` is the result name, `next` for the start, `limite` for the limit exit. */
export interface FlowEdge { id: string; from: string; to: string; outcome: string }
export interface FlowGraph { nodes: FlowNode[]; edges: FlowEdge[] }

export interface Flow {
  name: string;
  version?: number;
  readOnly?: boolean;
  description?: string;
  pipelineSummary?: string;
  loop: { maxRemediation: number; blocking: string };
  runFileOrder?: string[];
  steps?: FlowStep[];
  /** v1 default only: the same pipeline drawn as a graph, so the studio can show it and clones start from it. */
  graph?: FlowGraph;
  /** v2: the IA-Core version of the default this flow was cloned from (its copy is in .ia-core/flows/.defaults). */
  basedOn?: string;
  /** v2: the open flow. */
  nodes?: FlowNode[];
  edges?: FlowEdge[];
}

export const APPROVAL_OUTCOMES = ['aprovado', 'devolvido', 'reprovado'];
export const LIMIT_OUTCOME = 'limite';
export const START_OUTCOME = 'next';
export const PROMPT_LIMITS = { max: 4000, idealMin: 800, idealMax: 1600 };
export const NAME_RULE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const OUTCOME_RULE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

/** Load a flow spec from a JSON file. */
export function loadFlow(path: string): Flow {
  return JSON.parse(readFileSync(path, 'utf8')) as Flow;
}

export const isGraphFlow = (flow: Flow): boolean => Array.isArray(flow.nodes) && Array.isArray(flow.edges);

/** Every run-file a v1 flow declares, in document order (nested parallel/sequence steps included). */
export function flowRunFiles(flow: Flow): string[] {
  const out: string[] = [];
  const visit = (step: FlowStep): void => {
    if (step.runFile) out.push(step.runFile);
    for (const child of step.parallel ?? []) visit(child);
    for (const child of step.sequence ?? []) visit(child);
  };
  for (const step of flow.steps ?? []) visit(step);
  return out;
}

/** Render a v1 flow into the ia-core-issue SKILL.md, filling the curated template's placeholders. */
export function renderSkill(flow: Flow, template: string): string {
  return template
    .split('{{pipelineSummary}}').join(flow.pipelineSummary ?? '')
    .split('{{maxRemediation}}').join(String(flow.loop.maxRemediation))
    .split('{{blocking}}').join(flow.loop.blocking);
}

/**
 * The flow as a graph. v2 flows are returned as they are; a v1 flow (the default, or a 0.5.0 clone) is drawn with the
 * default's graph and keeps its own loop settings. `defaultGraph` is the package default's `graph`.
 */
export function toGraphFlow(flow: Flow, defaultGraph: FlowGraph): Flow & FlowGraph {
  if (isGraphFlow(flow)) return { ...flow, version: 2, nodes: flow.nodes ?? [], edges: flow.edges ?? [] };
  const graph = JSON.parse(JSON.stringify(flow.graph ?? defaultGraph)) as FlowGraph;
  return { name: flow.name, version: 2, readOnly: flow.readOnly, description: flow.description, loop: { ...flow.loop }, nodes: graph.nodes, edges: graph.edges };
}

// ---------------------------------------------------------------- graph helpers

/** Results a block offers, in order: the first is the normal path. */
export function nodeOutcomes(node: FlowNode): string[] {
  if (node.type === 'start') return [START_OUTCOME];
  if (node.type === 'end') return [];
  if (node.type === 'approval') return APPROVAL_OUTCOMES;
  const own = (node.outcomes ?? []).map((value) => value.trim()).filter(Boolean);
  return own.length ? own : ['ok'];
}
const outgoing = (graph: FlowGraph, id: string): FlowEdge[] => graph.edges.filter((edge) => edge.from === id);
const primary = (node: FlowNode): string => nodeOutcomes(node)[0] ?? '';

/**
 * Step order: breadth-first from the start, following the normal result of each block first, then the others.
 * A block joins after all its normal-path predecessors, so parallel branches line up before the join.
 */
export function stepOrder(graph: FlowGraph): FlowNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const start = graph.nodes.find((node) => node.type === 'start');
  if (!start) return [];
  // Forward (normal-path) edges define the order; Kahn's algorithm over them, seeded from the start.
  const forward = graph.edges.filter((edge) => { const from = byId.get(edge.from); return from && byId.has(edge.to) && edge.outcome === primary(from); });
  const reach = new Set<string>([start.id]);
  for (let grew = true; grew;) { grew = false; for (const edge of forward) if (reach.has(edge.from) && !reach.has(edge.to)) { reach.add(edge.to); grew = true; } }
  const indegree = new Map<string, number>();
  for (const id of reach) indegree.set(id, 0);
  const live = forward.filter((edge) => reach.has(edge.from) && reach.has(edge.to));
  for (const edge of live) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  const order: FlowNode[] = [];
  const queue = [start.id];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (node) order.push(node);
    for (const edge of live.filter((candidate) => candidate.from === id)) {
      indegree.set(edge.to, (indegree.get(edge.to) ?? 1) - 1);
      if ((indegree.get(edge.to) ?? 0) <= 0) queue.push(edge.to);
    }
  }
  // Blocks only reachable through other results (or a normal-path cycle) still get a place, in breadth-first order.
  const rest: string[] = [start.id];
  const visited = new Set(rest);
  while (rest.length) {
    const id = rest.shift() as string;
    for (const edge of outgoing(graph, id)) if (!visited.has(edge.to) && byId.has(edge.to)) { visited.add(edge.to); rest.push(edge.to); }
  }
  for (const id of visited) if (!seen.has(id)) { const node = byId.get(id); if (node) { order.push(node); seen.add(id); } }
  // Ends last, so the handoff is the final section.
  return [...order.filter((node) => node.type !== 'end'), ...order.filter((node) => node.type === 'end')];
}

const shortName = (agent: string): string => agent.replace(/^ia-/, '');
/** Run-file stem of each agent block, in step order: its own `runFile`, or `NN-<agent>[-<mode>]`. */
export function runFiles(graph: FlowGraph): Map<string, string> {
  const out = new Map<string, string>();
  const agents = stepOrder(graph).filter((node) => node.type === 'agent' && node.agent);
  // Numbers taken by explicit run files are skipped, so a generated name never shares a number with one.
  const taken = new Set(agents.map((node) => node.runFile?.trim().match(/^(\d\d)-/)?.[1]).filter(Boolean));
  let index = 0;
  for (const node of agents) {
    const own = node.runFile?.trim();
    if (own) { index = Math.max(index, Number(own.slice(0, 2)) || index); out.set(node.id, own); continue; }
    do index += 1; while (taken.has(String(index).padStart(2, '0')));
    out.set(node.id, `${String(index).padStart(2, '0')}-${shortName(node.agent as string)}${node.mode ? `-${node.mode}` : ''}`);
  }
  return out;
}

// ---------------------------------------------------------------- validation

export interface FlowIssue { level: 'error' | 'warning'; message: string; node?: string; field?: string }
/** What the validator needs to know about agents: prompt length, whether it is the package's own, and whether it edits files (has the Edit tool). */
export interface AgentFacts { [name: string]: { promptChars: number; packaged?: boolean; edits?: boolean; missingSkills?: string[] } }

export function validateFlow(flow: Flow, agents: AgentFacts): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const error = (message: string, node?: string, field?: string): void => { issues.push({ level: 'error', message, node, field }); };
  const warn = (message: string, node?: string, field?: string): void => { issues.push({ level: 'warning', message, node, field }); };
  if (!isGraphFlow(flow)) return issues; // v1 flows are rendered by the curated template; nothing to draw wrong.
  const graph: FlowGraph = { nodes: flow.nodes ?? [], edges: flow.edges ?? [] };
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const label = (node: FlowNode): string => `"${node.title || node.id}"`;

  if (!(Number.isInteger(flow.loop?.maxRemediation) && flow.loop.maxRemediation >= 0 && flow.loop.maxRemediation <= 10)) error('Máximo de ciclos de remediação deve ser um inteiro de 0 a 10', undefined, 'maxRemediation');
  const starts = graph.nodes.filter((node) => node.type === 'start');
  if (starts.length !== 1) error(starts.length ? 'O fluxo tem mais de um Início' : 'O fluxo precisa de um bloco Início');
  if (!graph.nodes.some((node) => node.type === 'end')) error('O fluxo precisa de um bloco Fim (handoff)');
  if (!graph.nodes.some((node) => node.type === 'approval')) warn('Sem aprovação humana: os arquivos do produto só podem ser editados depois de um aprovado registrado no record');
  const ids = new Set<string>();
  for (const node of graph.nodes) { if (ids.has(node.id)) error(`Bloco repetido: ${node.id}`, node.id); ids.add(node.id); }

  const seenEdges = new Set<string>();
  for (const edge of graph.edges) {
    const from = byId.get(edge.from); const to = byId.get(edge.to);
    if (!from || !to) { error(`Ligação ${edge.id} aponta para um bloco que não existe`); continue; }
    const key = `${edge.from}|${edge.outcome}|${edge.to}`;
    if (seenEdges.has(key)) warn(`Ligação repetida de ${label(from)} (${edge.outcome}) para ${label(to)}`, from.id);
    seenEdges.add(key);
    const valid = edge.outcome === LIMIT_OUTCOME ? from.type === 'agent' : nodeOutcomes(from).includes(edge.outcome);
    if (!valid) error(`${label(from)} não tem o resultado "${edge.outcome}"`, from.id, 'outcomes');
    if (to.type === 'start') error(`Nada pode voltar para o Início (${label(from)})`, from.id);
  }

  const names = new Set<string>();
  for (const node of graph.nodes) {
    if (!node.title?.trim()) error('Bloco sem título', node.id, 'title');
    if (node.type === 'end' && outgoing(graph, node.id).length) error(`O Fim ${label(node)} não pode ter saídas`, node.id);
    if (node.type === 'start' && !outgoing(graph, node.id).length) error('O Início precisa estar ligado ao primeiro passo', node.id);
    if (node.type === 'approval' && !outgoing(graph, node.id).some((edge) => edge.outcome === 'aprovado')) error(`A aprovação ${label(node)} precisa da saída "aprovado"`, node.id);
    if (node.type !== 'agent') continue;
    if (!node.agent || !NAME_RULE.test(node.agent)) { error(`Escolha o agente de ${label(node)}`, node.id, 'agent'); continue; }
    const facts = agents[node.agent];
    if (!facts) error(`O agente ${node.agent} não existe: crie-o antes de usar`, node.id, 'agent');
    else if (facts.promptChars > PROMPT_LIMITS.max) error(`O prompt de ${node.agent} tem ${facts.promptChars} caracteres (máx. ${PROMPT_LIMITS.max})`, node.id, 'prompt');
    else if (!facts.packaged && (facts.promptChars < PROMPT_LIMITS.idealMin || facts.promptChars > PROMPT_LIMITS.idealMax)) warn(`O prompt de ${node.agent} tem ${facts.promptChars} caracteres (ideal ${PROMPT_LIMITS.idealMin}–${PROMPT_LIMITS.idealMax})`, node.id, 'prompt');
    for (const skill of facts?.missingSkills ?? []) warn(`${label(node)}: a skill ${skill} de ${node.agent} não está no projeto — o agente segue sem ela até você instalar (Studio → agente → Skills)`, node.id, 'skills');
    const outcomes = nodeOutcomes(node);
    if (outcomes.length > 5) error(`${label(node)} tem mais de 5 resultados`, node.id, 'outcomes');
    if (new Set(outcomes).size !== outcomes.length) error(`${label(node)} tem resultados repetidos`, node.id, 'outcomes');
    for (const outcome of outcomes) if (!OUTCOME_RULE.test(outcome) || outcome === LIMIT_OUTCOME || outcome === START_OUTCOME) error(`Resultado inválido em ${label(node)}: "${outcome}" (letras minúsculas, números, - ou _)`, node.id, 'outcomes');
    if (!outgoing(graph, node.id).some((edge) => edge.outcome === outcomes[0])) error(`${label(node)}: o resultado "${outcomes[0]}" precisa estar ligado`, node.id, 'outcomes');
    for (const [key, value] of Object.entries(node.limits ?? {})) if (value !== undefined && !(Number.isInteger(value) && value >= 0)) error(`Limite ${key} de ${label(node)} deve ser um inteiro ≥ 0`, node.id, 'limits');
    const run = node.runFile?.trim();
    if (run && !/^\d\d-[a-z0-9][a-z0-9-]*$/.test(run)) error(`Arquivo de execução inválido em ${label(node)}: use NN-nome, ex.: 05-security`, node.id, 'runFile');
    names.add(node.agent);
  }
  const runs = [...runFiles(graph).entries()];
  for (const [id, run] of runs) if (runs.some(([other, value]) => other !== id && value === run)) error(`Dois passos usam o mesmo arquivo de execução ${run}`, id, 'runFile');

  // Reachability: every block from the start, and an end from every block.
  const start = starts[0];
  if (start) {
    const reach = new Set([start.id]);
    for (let grew = true; grew;) { grew = false; for (const edge of graph.edges) if (reach.has(edge.from) && !reach.has(edge.to) && byId.has(edge.to)) { reach.add(edge.to); grew = true; } }
    for (const node of graph.nodes) if (!reach.has(node.id)) warn(`${label(node)} não é alcançado a partir do Início`, node.id);
    const toEnd = new Set(graph.nodes.filter((node) => node.type === 'end').map((node) => node.id));
    for (let grew = true; grew;) { grew = false; for (const edge of graph.edges) if (toEnd.has(edge.to) && !toEnd.has(edge.from)) { toEnd.add(edge.from); grew = true; } }
    for (const node of graph.nodes) if (reach.has(node.id) && !toEnd.has(node.id)) error(`De ${label(node)} não há caminho até o Fim`, node.id);
    // The normal path must not loop: a loop only through other results is a bounded remediation cycle.
    const normal = graph.edges.filter((edge) => { const from = byId.get(edge.from); return from && edge.outcome === primary(from); });
    const state = new Map<string, number>();
    const cyclic = (id: string): boolean => {
      state.set(id, 1);
      for (const edge of normal.filter((candidate) => candidate.from === id)) {
        const mark = state.get(edge.to);
        if (mark === 1 || (mark === undefined && cyclic(edge.to))) return true;
      }
      state.set(id, 2);
      return false;
    };
    // A result may jump over steps; it must not jump over every human gate before an agent that edits the product:
    // the IA-Core hook only allows product edits once an issue is approved (in-progress).
    if (graph.nodes.some((node) => node.type === 'approval')) {
      const ungated = new Set([start.id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const edge of graph.edges) {
          const from = byId.get(edge.from);
          if (!from || from.type === 'approval' || !ungated.has(edge.from) || ungated.has(edge.to) || !byId.has(edge.to)) continue;
          ungated.add(edge.to); grew = true;
        }
      }
      for (const node of graph.nodes) {
        if (node.type !== 'agent' || !ungated.has(node.id) || !node.agent || !agents[node.agent]?.edits) continue;
        warn(`${label(node)} pode rodar sem passar por uma aprovação humana: ${node.agent} edita arquivos e o hook do IA-Core só libera edições do produto depois de um "aprovado" (com enforcement: block a edição é negada)`, node.id);
      }
    }
    if (cyclic(start.id)) error('O caminho normal (primeiro resultado de cada bloco) entra em loop; volte só por outro resultado (ex.: bloqueado)');
  }
  return issues;
}

// ---------------------------------------------------------------- SKILL.md generation

/** Short one-line pipeline, e.g. `Architect → Human plan approval → Tester + Designer → … → Handoff`. */
export function graphSummary(graph: FlowGraph): string {
  const order = stepOrder(graph).filter((node) => node.type !== 'start');
  const index = new Map(order.map((node, i) => [node.id, i]));
  const parts: string[] = [];
  const used = new Set<string>();
  for (const node of order) {
    if (used.has(node.id)) continue;
    // Siblings: blocks reached from the same block and result as this one, also on the normal path.
    const parents = graph.edges.filter((edge) => edge.to === node.id);
    const siblings = order.filter((other) => !used.has(other.id) && other.type !== 'end' && parents.some((parent) => graph.edges.some((edge) => edge.from === parent.from && edge.outcome === parent.outcome && edge.to === other.id)) && (index.get(other.id) ?? 0) >= (index.get(node.id) ?? 0));
    const group = siblings.length && node.type !== 'end' ? siblings : [node];
    for (const member of group) used.add(member.id);
    parts.push(group.map((member) => member.title).join(' + '));
  }
  return parts.join(' → ');
}

/** Render a v2 flow into the ia-core-issue SKILL.md, using `template` (graph.template.md) for the fixed parts. */
export function renderGraphSkill(flow: Flow, template: string): string {
  const graph: FlowGraph = { nodes: flow.nodes ?? [], edges: flow.edges ?? [] };
  const order = stepOrder(graph);
  const runs = runFiles(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const number = new Map<string, number>();
  let n = 0;
  const end = order.find((node) => node.type === 'end');
  for (const node of order) {
    if (node.type === 'start') number.set(node.id, 0);
    else if (node.type === 'end') continue;
    else number.set(node.id, ++n);
  }
  const handoffNumber = n + 1;
  for (const node of order) if (node.type === 'end') number.set(node.id, handoffNumber);
  const position = new Map(order.map((node, i) => [node.id, i]));
  const ref = (id: string): string => { const node = byId.get(id); if (!node) return '?'; return node.type === 'end' ? `${handoffNumber}. Handoff` : `${number.get(id)}. ${node.title}`; };
  const runList = order.filter((node) => runs.has(node.id)).map((node) => `\`${runs.get(node.id)}${node.parallel ? '-<group>' : ''}\``);

  const sections: string[] = [];
  for (const node of order) {
    if (node.type === 'start' || node.type === 'end') continue;
    const lines: string[] = [];
    const heading = node.type === 'approval' ? `## ${number.get(node.id)}. ${node.title} (human gate)` : `## ${number.get(node.id)}. ${node.title}`;
    lines.push(heading, '');
    // Parallel siblings and joins, from the links that reach this block.
    const incoming = graph.edges.filter((edge) => edge.to === node.id && (position.get(edge.from) ?? 0) < (position.get(node.id) ?? 0));
    const siblings = new Set<string>();
    // A sibling that leads to this step, or that this step leads to, is a dependency, not a parallel branch.
    const reaches = (from: string, to: string): boolean => { const seen = new Set([from]); const queue = [from]; while (queue.length) { const id = queue.shift() as string; if (id === to) return true; for (const edge of graph.edges) if (edge.from === id && !seen.has(edge.to) && (position.get(edge.to) ?? 0) > (position.get(id) ?? 0)) { seen.add(edge.to); queue.push(edge.to); } } return false; };
    for (const edge of incoming) for (const other of graph.edges) if (other.from === edge.from && other.outcome === edge.outcome && other.to !== node.id && byId.get(other.to)?.type !== 'end' && !reaches(other.to, node.id) && !reaches(node.id, other.to)) siblings.add(other.to);
    const sources = new Set(incoming.map((edge) => edge.from));
    if (node.type === 'agent' && node.agent) {
      const run = runs.get(node.id) ?? '';
      const meta = [`Agent \`${node.agent}\`${node.mode ? ` in mode **${node.mode}**` : ''}`, node.parallel ? `run file \`${run}-<group>\` (A, B, …)` : `run file \`${run}\``];
      lines.push(`${meta.join(' · ')}.`);
      if (node.condition?.trim()) lines.push(`Only when ${node.condition.trim()}; otherwise skip this step and follow its \`${primary(node)}\` result.`);
      if (node.parallel) lines.push(`Group the tasks by disjoint files and invoke one \`${node.agent}\` per group, all in one message.`);
    }
    if (siblings.size) lines.push(`Runs in parallel with ${[...siblings].map((id) => ref(id)).join(', ')}: send them in one message.`);
    if (sources.size > 1) lines.push(`Starts after ${[...sources].map((id) => ref(id)).join(', ')} — wait for every one of them that ran.`);
    const instructions = node.instructions?.trim() || (node.type === 'approval'
      ? 'Show the human what the previous step produced, ending with the resume line. Wait for an explicit answer; record it under Decisões with the date.'
      : `Invoke \`${node.agent}\` with only what this step needs. Record its result in the record.`);
    if (lines[lines.length - 1] !== '') lines.push('');
    lines.push(instructions, '');
    const limits = node.limits ?? {};
    const limitParts: string[] = [];
    if (limits.maxCalls) limitParts.push(`at most ${limits.maxCalls} call(s) of this step per issue, revisions and remediation included`);
    if (limits.maxTokens) limitParts.push(`at most ${limits.maxTokens} tokens per call — after the call run \`ia-core usage --issue <ID>\`; exit 5 = a limit or the budget is over`);
    if (limits.maxLines) limitParts.push(`tell the agent to answer in at most ${limits.maxLines} lines`);
    if (limitParts.length) lines.push(`Limits: ${limitParts.join('; ')}.`);
    if (node.type === 'agent' && nodeOutcomes(node).length > 1) lines.push(`Ask the agent to end its report with one line \`Result: ${nodeOutcomes(node).join(' | ')}\`, and follow that result.`);
    lines.push('Results:');
    for (const outcome of nodeOutcomes(node)) {
      const targets = graph.edges.filter((edge) => edge.from === node.id && edge.outcome === outcome).map((edge) => edge.to);
      if (!targets.length) { lines.push(`- \`${outcome}\` → stop: set \`status: needs-human-decision\`, report why.`); continue; }
      const back = targets.some((id) => (position.get(id) ?? 0) <= (position.get(node.id) ?? 0));
      const what = back ? (node.type === 'approval' ? ' — revise: run it again with the human\'s comments, run file suffix `-v2`, `-v3`…' : ` — remediation cycle (see Remediation): send only the blockers, run file suffix \`-c1\`, \`-c2\`…; then come back through this step`) : '';
      lines.push(`- \`${outcome}\` → ${targets.map((id) => ref(id)).join(' + ')}${what}.`);
    }
    if (node.type === 'agent' && (limits.maxCalls || limits.maxTokens)) {
      const limitTarget = graph.edges.find((edge) => edge.from === node.id && edge.outcome === LIMIT_OUTCOME)?.to;
      lines.push(`- limit reached → ${limitTarget ? `${ref(limitTarget)}.` : 'stop: set `status: needs-human-decision`, report the limit and the exact decision needed.'}`);
    }
    sections.push(lines.join('\n'));
  }

  return template
    .split('{{flowName}}').join(flow.name)
    .split('{{pipelineSummary}}').join(graphSummary(graph))
    .split('{{runFiles}}').join(runList.join(', '))
    .split('{{steps}}').join(sections.join('\n\n'))
    .split('{{handoffNumber}}').join(String(end ? handoffNumber : n + 1))
    .split('{{maxRemediation}}').join(String(flow.loop.maxRemediation))
    .split('{{blocking}}').join(flow.loop.blocking);
}

/** Step limits of a v2 flow by run-file stem, for `ia-core usage`. */
export function flowLimits(flow: Flow): Array<{ run: string; title: string; maxTokens: number; maxCalls: number }> {
  if (!isGraphFlow(flow)) return [];
  const graph: FlowGraph = { nodes: flow.nodes ?? [], edges: flow.edges ?? [] };
  const runs = runFiles(graph);
  return graph.nodes.filter((node) => runs.has(node.id) && (node.limits?.maxTokens || node.limits?.maxCalls))
    .map((node) => ({ run: runs.get(node.id) as string, title: node.title, maxTokens: node.limits?.maxTokens ?? 0, maxCalls: node.limits?.maxCalls ?? 0 }));
}
