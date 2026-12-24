// ia-core studio: a local, dependency-free editor for flows and agents. It never runs a pipeline: /ia-core-issue does, following
// the SKILL.md generated from the selected flow. The package default is read-only; clones are open flows (a graph of blocks)
// under .ia-core/flows, and agents (the six IA-Core ones overridden, or new ones) under .ia-core/agents — both survive `update`.
// Serves a self-contained page and a small JSON API on 127.0.0.1.
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_NAMES, COMPONENTS, RUNTIME_VERSION, SKILL_RULE, agentFacts, agentSkillNames, componentsOf, customAgentNames, flowProblem, missingSkills, projectAdapters, selectedFlowName, skillDescription, skillDirs, updateWorkspace, type Component } from './runtime.js';
import { BASELINE_PREFIX, baselineFlow, baselineVersions, defaultAsGraph, defaultChanges, deletedFlows, flowHistory, flowsDir, recordDefault, restoreFlow, snapshotFlow } from './flowstore.js';
import { NAME_RULE, PROMPT_LIMITS, isGraphFlow, loadFlow, renderGraphSkill, renderSkill, runFiles, toGraphFlow, validateFlow, type Flow, type FlowGraph, type FlowIssue } from './flow.js';
import { eventsFile, issueRecord, issueRecords, readUsage, totalTokens, type LiveEvent } from './project.mjs';

const TIERS = ['strong', 'medium', 'cheap'] as const;
type Tier = typeof TIERS[number];
const EFFORTS = ['low', 'medium', 'high'];
const TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'];
/** Who draws each agent in the "Ao vivo" tab. Saved as `portrait:` in the agent's frontmatter; only the Studio reads it. */
export const PORTRAITS = ['analista', 'arquiteto', 'avaliador', 'testador', 'designer', 'dev', 'seguranca', 'revisor', 'verificador', 'orquestrador', 'generico'];
const MODEL_KEYS = ['claude', 'codex', 'antigravity'] as const;
type AgentModels = Partial<Record<typeof MODEL_KEYS[number], string>>;
const coreRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface AgentData { tier: string; effort: string; tools: string[]; description: string; body: string; models: AgentModels; skills: string[]; portrait: string }
interface AgentView extends AgentData { name: string; builtIn: boolean; overridden: boolean; chars: number; usedBy: string[]; portraitAuto: string }

function parseAgent(source: string): AgentData {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
  const front = match ? match[1] : '';
  const body = (match ? match[2] : source).trim();
  const models: AgentModels = {};
  for (const key of MODEL_KEYS) { const value = front.match(new RegExp(`^model-${key}:\\s*(\\S+)\\s*$`, 'm'))?.[1]; if (value) models[key] = value; }
  return {
    tier: front.match(/^model:\s*\{\{(\w+)\}\}\s*$/m)?.[1] ?? '',
    effort: front.match(/^effort:\s*(\w+)\s*$/m)?.[1] ?? '',
    tools: (front.match(/^tools:\s*(.*)$/m)?.[1] ?? '').split(',').map((tool) => tool.trim()).filter(Boolean),
    description: front.match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? '',
    body,
    models,
    skills: agentSkillNames(front),
    portrait: front.match(/^portrait:\s*([a-z]+)\s*$/m)?.[1] ?? '',
  };
}

const overridePath = (root: string, name: string): string => join(root, '.ia-core', 'agents', `${name}.md`);
const packagePath = (name: string): string => join(coreRoot(), 'templates', 'project', '.claude', 'agents', `${name}.md`);
function agentSource(root: string, name: string): { path: string; overridden: boolean } | null {
  if (existsSync(overridePath(root, name))) return { path: overridePath(root, name), overridden: true };
  if (AGENT_NAMES.includes(name)) return { path: packagePath(name), overridden: false };
  return null;
}

function defaultFlow(): Flow { return loadFlow(join(coreRoot(), 'templates', 'flows', 'default.json')); }
const defaultGraph = (): FlowGraph => defaultFlow().graph as FlowGraph;

function customFlows(root: string): Flow[] {
  const dir = flowsDir(root);
  if (!existsSync(dir)) return [];
  const out: Flow[] = [];
  for (const file of readdirSync(dir).sort()) if (file.endsWith('.json')) { try { out.push({ ...loadFlow(join(dir, file)), name: file.slice(0, -5) }); } catch { /* skip malformed */ } }
  return out;
}
function findFlow(root: string, name: string): Flow | null {
  if (name === 'default') return { ...defaultFlow(), name: 'default', readOnly: true };
  if (name.startsWith(BASELINE_PREFIX)) return baselineFlow(root, name.slice(BASELINE_PREFIX.length));
  return customFlows(root).find((flow) => flow.name === name) ?? null;
}

function readAgents(root: string, flows: Flow[]): AgentView[] {
  return [...AGENT_NAMES, ...customAgentNames(root)].map((name) => {
    const source = agentSource(root, name) as { path: string; overridden: boolean };
    const data = parseAgent(readFileSync(source.path, 'utf8'));
    const usedBy = flows.filter((flow) => toGraphFlow(flow, defaultGraph()).nodes.some((node) => node.agent === name)).map((flow) => flow.name);
    return { name, builtIn: AGENT_NAMES.includes(name), overridden: source.overridden, chars: data.body.length, usedBy, portraitAuto: portraitOf(name), ...data };
  });
}

function readConfig(root: string): Record<string, unknown> {
  const path = join(root, 'ia-core.json');
  if (!existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { return {}; }
}

export function flowIssues(root: string, flow: Flow): FlowIssue[] { return validateFlow(flow, agentFacts(coreRoot(), root)); }

/** Everything the studio page needs: every flow drawn as a graph with its issues, the selection, the agents and the choices. */
export function studioState(root: string): unknown {
  const config = readConfig(root);
  const flows = [findFlow(root, 'default') as Flow, ...customFlows(root)];
  const agents = readAgents(root, flows);
  const current = defaultAsGraph(defaultFlow());
  // The default as it was in an earlier version, when some flow was cloned from it: shown read-only, to compare or clone.
  const baselines = baselineVersions(root).filter((version) => version !== RUNTIME_VERSION).map((version) => baselineFlow(root, version)).filter((flow): flow is NonNullable<typeof flow> => flow !== null);
  const base = (flow: Flow): unknown => {
    if (!flow.basedOn) return null;
    const before = flow.basedOn === RUNTIME_VERSION ? current : baselineFlow(root, flow.basedOn);
    return { version: flow.basedOn, current: RUNTIME_VERSION, recorded: before !== null, changes: before ? defaultChanges(before, current) : [] };
  };
  return {
    root,
    selected: selectedFlowName(root),
    tiers: TIERS,
    efforts: EFFORTS,
    portraits: PORTRAITS,
    tools: TOOLS,
    promptLimits: PROMPT_LIMITS,
    flows: [
      ...flows.map((flow) => ({ ...toGraphFlow(flow, defaultGraph()), name: flow.name, readOnly: flow.name === 'default', legacy: !isGraphFlow(flow) && flow.name !== 'default', issues: flowIssues(root, toGraphFlow(flow, defaultGraph())), base: base(flow), history: flow.name === 'default' ? [] : flowHistory(root, flow.name) })),
      ...baselines.map((flow) => ({ ...flow, readOnly: true, baseline: true, issues: [], base: null, history: [] })),
    ],
    deleted: deletedFlows(root),
    library: libraryFlows(),
    libraryProject: libraryProject(root),
    version: RUNTIME_VERSION,
    problem: flowProblem(root) ?? null,
    agents,
    skills: skillCatalog(root, agents.flatMap((agent) => agent.skills)),
    components: componentsOf(root),
    models: config.models ?? null,
    knobs: { enforcement: config.enforcement ?? null, budget: config.budget ?? null },
  };
}

/** The SKILL.md /ia-core-issue would follow for a flow: the curated one for the default (and 0.5.0 clones), generated for an open flow. */
export function previewSkill(root: string, name: string): { skill: string; issues: FlowIssue[] } {
  const flow = findFlow(root, name);
  if (!flow) throw new Error(`fluxo não encontrado: ${name}`);
  if (!isGraphFlow(flow)) return { skill: renderSkill(flow, readFileSync(join(coreRoot(), 'templates', 'flows', 'skill.template.md'), 'utf8')), issues: [] };
  return { skill: renderGraphSkill(flow, readFileSync(join(coreRoot(), 'templates', 'flows', 'graph.template.md'), 'utf8')), issues: flowIssues(root, flow) };
}

function checkFlowName(name: string): void {
  if (!name || name === 'default') throw new Error('o fluxo default é somente leitura — clone com outro nome antes de editar');
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error('nome do fluxo: letras minúsculas, números e hífen (até 40)');
}

/** Save an open flow. The default is read-only and cannot be written. Returns the flow's issues (saving with errors is allowed: it is a draft). */
export function saveFlow(root: string, name: string, flow: Flow): FlowIssue[] {
  checkFlowName(name);
  const graph = toGraphFlow(flow, defaultGraph());
  const path = join(flowsDir(root), `${name}.json`);
  let basedOn = typeof flow.basedOn === 'string' && /^\d+\.\d+\.\d+/.test(flow.basedOn) ? flow.basedOn : undefined;
  if (!basedOn && existsSync(path)) { try { basedOn = loadFlow(path).basedOn; } catch { /* unreadable: no origin */ } }
  const next: Flow = { name, version: 2, ...(basedOn ? { basedOn } : {}), description: graph.description ?? '', loop: graph.loop, nodes: graph.nodes, edges: graph.edges };
  mkdirSync(flowsDir(root), { recursive: true });
  snapshotFlow(root, name); // the version before this editing session, so nothing a human built is lost
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return flowIssues(root, next);
}

/** Clone a flow (the default unless `from` names another) into an editable open flow. */
export function cloneFlow(root: string, name: string, from = 'default'): Flow {
  checkFlowName(name);
  if (existsSync(join(flowsDir(root), `${name}.json`))) throw new Error(`já existe um fluxo "${name}"`);
  const source = findFlow(root, from);
  if (!source) throw new Error(`fluxo não encontrado: ${from}`);
  // Remember which default the clone came from, so the studio can show what the default changed since.
  let basedOn = source.basedOn;
  if (from === 'default') { basedOn = RUNTIME_VERSION; recordDefault(root, RUNTIME_VERSION, defaultFlow()); }
  else if (from.startsWith(BASELINE_PREFIX)) basedOn = from.slice(BASELINE_PREFIX.length);
  saveFlow(root, name, { ...toGraphFlow(source, defaultGraph()), name, basedOn });
  return loadFlow(join(flowsDir(root), `${name}.json`));
}
export function cloneDefault(root: string, name: string): Flow { return cloneFlow(root, name, 'default'); }

/** A new open flow with only the Início and the Fim, to draw from scratch. */
export function newFlow(root: string, name: string): Flow {
  checkFlowName(name);
  if (existsSync(join(flowsDir(root), `${name}.json`))) throw new Error(`já existe um fluxo "${name}"`);
  const loop = defaultFlow().loop;
  saveFlow(root, name, { name, version: 2, loop: { ...loop }, nodes: [
    { id: 'start', type: 'start', title: 'Preflight', x: 330, y: 30 },
    { id: 'end', type: 'end', title: 'Handoff', x: 330, y: 420 },
  ], edges: [] });
  return loadFlow(join(flowsDir(root), `${name}.json`));
}

export function deleteFlow(root: string, name: string): void {
  checkFlowName(name);
  const path = join(flowsDir(root), `${name}.json`);
  if (!existsSync(path)) throw new Error(`fluxo não encontrado: ${name}`);
  if (selectedFlowName(root) === name) selectFlow(root, 'default');
  snapshotFlow(root, name, 'excluido'); // a deleted flow can be brought back from the studio
  rmSync(path);
}

/** Point ia-core.json at a flow (the default, or a custom name). A flow with errors cannot be selected: /ia-core-issue would run it. */
export function selectFlow(root: string, name: string): void {
  const target = name || 'default';
  if (target.startsWith(BASELINE_PREFIX)) throw new Error(`${target} é o default de uma versão anterior, só para consulta: clone-o para usar`);
  const flow = findFlow(root, target);
  if (!flow) throw new Error(`fluxo não encontrado: ${target}`);
  const errors = flowIssues(root, flow).filter((issue) => issue.level === 'error');
  if (errors.length) throw new Error(`o fluxo "${target}" tem ${errors.length} erro(s): corrija antes de selecionar`);
  const config = readConfig(root);
  config.flow = target;
  writeFileSync(join(root, 'ia-core.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/** Write an agent under .ia-core/agents — an override of an IA-Core agent, or a new agent — in the frontmatter format the renderer reads. */
export function saveAgentOverride(root: string, name: string, data: AgentInput): void {
  const text = agentFileText(root, name, data);
  mkdirSync(join(root, '.ia-core', 'agents'), { recursive: true });
  writeFileSync(overridePath(root, name), text, 'utf8');
}

type AgentInput = { body: string; tier: string; tools: string[]; description?: string; effort?: string; models?: AgentModels; skills?: string[]; portrait?: string };
/** The agent file saveAgentOverride writes, validated: also how an imported agent is checked and compared with the project's. */
function agentFileText(root: string, name: string, data: AgentInput): string {
  if (!NAME_RULE.test(name)) throw new Error(`nome de agente inválido: ${name} (letras minúsculas, números e hífen, 3 a 40)`);
  if (!TIERS.includes(data.tier as Tier)) throw new Error(`tier inválido: ${data.tier} (use ${TIERS.join(', ')})`);
  const effort = data.effort?.trim();
  if (effort && !EFFORTS.includes(effort)) throw new Error(`esforço inválido: ${effort} (use ${EFFORTS.join(', ')}; ignorado no Antigravity)`);
  const tools = (data.tools ?? []).map((tool) => tool.trim()).filter(Boolean);
  const unknown = tools.filter((tool) => !TOOLS.includes(tool));
  if (unknown.length) throw new Error(`ferramenta desconhecida: ${unknown.join(', ')} (use ${TOOLS.join(', ')})`);
  const body = (data.body ?? '').trim();
  if (!body) throw new Error('o prompt do agente não pode ficar vazio');
  if (body.length > PROMPT_LIMITS.max) throw new Error(`o prompt tem ${body.length} caracteres (máx. ${PROMPT_LIMITS.max})`);
  const existing = agentSource(root, name);
  const description = (data.description?.trim() || (existing ? parseAgent(readFileSync(existing.path, 'utf8')).description : '')).replace(/\s+/g, ' ');
  if (!description) throw new Error('informe o perfil do agente (uma linha: quando a ferramenta deve usá-lo)');
  const lines = ['---', `name: ${name}`, `description: ${description}`, `tools: ${tools.join(', ')}`, `model: {{${data.tier}}}`];
  for (const key of MODEL_KEYS) { const value = data.models?.[key]?.trim(); if (value) { if (/\s/.test(value)) throw new Error(`modelo inválido para ${key}: ${value}`); lines.push(`model-${key}: ${value}`); } }
  if (effort) lines.push(`effort: ${effort}`);
  const skills = [...new Set((data.skills ?? []).map((skill) => String(skill).trim()).filter(Boolean))];
  const badSkill = skills.find((skill) => !SKILL_RULE.test(skill) || skill === 'ia-core-issue');
  if (badSkill) throw new Error(`skill inválida: ${badSkill} (nome da pasta da skill: letras minúsculas, números e hífen)`);
  if (skills.length > 10) throw new Error('no máximo 10 skills por agente');
  if (skills.length) lines.push(`skills: ${skills.join(', ')}`);
  const portrait = data.portrait?.trim();
  if (portrait && !PORTRAITS.includes(portrait)) throw new Error(`retrato inválido: ${portrait} (use ${PORTRAITS.join(', ')})`);
  if (portrait) lines.push(`portrait: ${portrait}`);
  lines.push('---', '', body, '');
  return lines.join('\n');
}

/** Drop an agent file: an IA-Core agent goes back to the package version; a studio agent is deleted when no flow uses it. */
export function resetAgent(root: string, name: string): void {
  if (!existsSync(overridePath(root, name))) throw new Error(`o agente ${name} não tem arquivo no projeto`);
  if (!AGENT_NAMES.includes(name)) {
    const users = customFlows(root).filter((flow) => isGraphFlow(flow) && (flow.nodes ?? []).some((node) => node.agent === name)).map((flow) => flow.name);
    if (users.length) throw new Error(`o agente ${name} é usado em: ${users.join(', ')}`);
  }
  rmSync(overridePath(root, name));
}

// ---------------------------------------------------------------- skills

/** Where this machine keeps skills, in order of preference. IA_CORE_SKILLS_HOME replaces the home folder (tests). */
function machineSkillRoots(): string[] {
  const home = process.env.IA_CORE_SKILLS_HOME || homedir();
  return [join(home, '.claude', 'skills'), join(home, '.agents', 'skills'), join(home, '.codex', 'skills'), join(home, '.claude', 'plugins', 'cache'), join(home, '.claude', 'plugins', 'marketplaces')];
}
const isDir = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };
/** Every skill folder (one with a SKILL.md) on this machine: the user's skill folders and the skills of Claude Code plugins. */
function machineSkills(): Map<string, string> {
  const found = new Map<string, string>();
  const addFrom = (dir: string): void => { for (const name of readdirSync(dir)) if (SKILL_RULE.test(name) && !found.has(name) && existsSync(join(dir, name, 'SKILL.md'))) found.set(name, join(dir, name)); };
  const walk = (dir: string, depth: number): void => {
    let entries: string[] = [];
    try { entries = readdirSync(dir); } catch { return; }
    for (const entry of entries) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue;
      const path = join(dir, entry);
      if (!isDir(path)) continue;
      if (entry === 'skills') addFrom(path);
      else if (depth > 0) walk(path, depth - 1);
    }
  };
  for (const root of machineSkillRoots()) {
    if (!isDir(root)) continue;
    if (root.endsWith('skills')) addFrom(root); else walk(root, 6);
  }
  return found;
}

export interface SkillView { name: string; description: string; inProject: boolean; partial: boolean; installable: boolean; from: string }
/** The skills an agent can be given: the project's, this machine's, and any an agent lists that exist nowhere (to warn about). */
export function skillCatalog(root: string, agentSkills: string[] = []): SkillView[] {
  const dirs = skillDirs(projectAdapters(root));
  const machine = machineSkills();
  const names = new Set<string>(agentSkills);
  for (const dir of dirs) if (isDir(join(root, dir))) for (const name of readdirSync(join(root, dir))) if (existsSync(join(root, dir, name, 'SKILL.md'))) names.add(name);
  for (const name of machine.keys()) names.add(name);
  names.delete('ia-core-issue');
  return [...names].sort().map((name) => {
    const present = dirs.filter((dir) => existsSync(join(root, dir, name, 'SKILL.md')));
    const source = present.length ? join(root, present[0], name) : machine.get(name);
    return {
      name,
      description: source ? skillDescription(readFileSync(join(source, 'SKILL.md'), 'utf8')) : '',
      inProject: present.length === dirs.length,
      partial: present.length > 0 && present.length < dirs.length,
      installable: Boolean(source) && present.length < dirs.length,
      from: present.length ? 'projeto' : source ? slash(source) : '',
    };
  });
}
const slash = (path: string): string => path.replaceAll('\\', '/');

/** Copy a skill into the project folders the installed tools read (.claude/skills, .agents/skills), so it goes with the repository. */
export function installSkill(root: string, name: string): string[] {
  if (!SKILL_RULE.test(name) || name === 'ia-core-issue') throw new Error(`skill inválida: ${name}`);
  const dirs = skillDirs(projectAdapters(root));
  const inProject = dirs.find((dir) => existsSync(join(root, dir, name, 'SKILL.md')));
  const source = inProject ? join(root, inProject, name) : machineSkills().get(name);
  if (!source) throw new Error(`a skill ${name} não foi encontrada nesta máquina: instale-a (no Claude Code: /plugin; ou npx skills add) e clique em Instalar de novo. Até lá o agente segue sem ela.`);
  const copied: string[] = [];
  for (const dir of dirs) {
    const target = join(root, dir, name);
    if (existsSync(join(target, 'SKILL.md'))) continue;
    cpSync(source, target, { recursive: true, filter: (path) => !/[\\/](?:node_modules|\.git|__pycache__)(?:[\\/]|$)/.test(path) });
    copied.push(slash(join(dir, name)));
  }
  return copied;
}

/** Switch an optional component (e.g. obsidian) in ia-core.json; Aplicar then installs or removes its files. */
export function setComponent(root: string, name: string, on: boolean): void {
  if (!COMPONENTS.includes(name as Component)) throw new Error(`componente desconhecido: ${name}`);
  const config = readConfig(root);
  config.components = { ...(typeof config.components === 'object' && config.components ? config.components as Record<string, unknown> : {}), [name]: Boolean(on) };
  writeFileSync(join(root, 'ia-core.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/** Regenerate the installed files (SKILL.md + agents + step limits) from the selected flow and the agents. */
export function applyStudio(root: string): number {
  // Check and update keep the last good rendering of a broken flow; from the studio the human is right here to fix it.
  const problem = flowProblem(root);
  if (problem) throw new Error(problem);
  const code = updateWorkspace(root);
  // Keep a copy of the applied flow outside the checkout. Best effort: a home folder that cannot be written never blocks Aplicar.
  const selected = selectedFlowName(root);
  if (selected !== 'default') { try { saveToLibrary(root, selected); } catch (error) { console.error(`IA-Core studio: cópia na biblioteca não salva: ${(error as Error).message}`); } }
  return code;
}

/** Bring back an earlier version of a flow, or a deleted flow (its newest version when `id` is omitted). */
export function restoreFlowVersion(root: string, name: string, id?: string): Flow {
  checkFlowName(name);
  return restoreFlow(root, name, id);
}

// ---------------------------------------------------------------- export, import and the machine library
// A flow lives in one checkout (.ia-core/flows). A worktree, a fresh clone or another project only has it once it is committed
// there. A pack carries the flow and the project's agent files it uses (new agents and overrides) as one JSON file, so it can be
// imported anywhere. The machine library (~/.ia-core/flows/<project>/<flow>.json) keeps the pack of every flow applied from
// the studio, so it outlives the checkout, a reinstall or an uncommitted change.

export const PACK_FORMAT = 'ia-core-flow';
export interface FlowPack { format: typeof PACK_FORMAT; formatVersion: 1; exportedAt: string; coreVersion: string; project: string; flow: Flow; agents: Record<string, string>; skills: string[] }
export interface ImportOptions { as?: string; replace?: boolean; replaceAgents?: boolean }
export interface ImportResult { name: string; agentsWritten: string[]; agentsSame: string[]; missingSkills: string[]; issues: FlowIssue[] }

/** IA_CORE_HOME replaces ~/.ia-core (tests). */
const libraryRoot = (): string => join(process.env.IA_CORE_HOME || join(homedir(), '.ia-core'), 'flows');
const LIBRARY_PART = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
const libraryProject = (root: string): string => { const name = basename(root).replace(/[^A-Za-z0-9._+-]/g, '-').replace(/^[^A-Za-z0-9]+/, ''); return name || 'projeto'; };
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');

/** A flow of this project as a pack: the flow plus every agent file of the project it uses. The default is not exported. */
export function exportFlow(root: string, name: string): FlowPack {
  checkFlowName(name);
  const path = join(flowsDir(root), `${name}.json`);
  if (!existsSync(path)) throw new Error(`fluxo não encontrado: ${name}`);
  const stored = loadFlow(path);
  const graph = toGraphFlow(stored, defaultGraph());
  const flow: Flow = { name, version: 2, ...(stored.basedOn ? { basedOn: stored.basedOn } : {}), description: stored.description ?? '', loop: graph.loop, nodes: graph.nodes, edges: graph.edges };
  const agents: Record<string, string> = {};
  for (const agent of [...new Set(graph.nodes.map((node) => node.agent).filter((value): value is string => Boolean(value)))].sort()) {
    if (existsSync(overridePath(root, agent))) agents[agent] = readFileSync(overridePath(root, agent), 'utf8');
  }
  const skills = [...new Set(Object.values(agents).flatMap((source) => parseAgent(source).skills))].sort();
  return { format: PACK_FORMAT, formatVersion: 1, exportedAt: new Date().toISOString(), coreVersion: RUNTIME_VERSION, project: libraryProject(root), flow, agents, skills };
}

function checkPack(value: unknown): FlowPack {
  const pack = value as FlowPack;
  if (!pack || typeof pack !== 'object' || pack.format !== PACK_FORMAT) throw new Error('arquivo não é um fluxo exportado do IA-Core (format "ia-core-flow")');
  if (pack.formatVersion !== 1) throw new Error(`versão do pacote não suportada: ${String(pack.formatVersion)} (atualize o IA-Core)`);
  if (!pack.flow || !isGraphFlow(pack.flow)) throw new Error('o pacote não tem um fluxo aberto (nodes/edges)');
  if (pack.agents !== undefined && (typeof pack.agents !== 'object' || Array.isArray(pack.agents))) throw new Error('agentes inválidos no pacote');
  return pack;
}

/**
 * Bring a pack into this project. Nothing is written when something conflicts: a flow with the same name (unless `replace`) or a
 * project agent file that differs (unless `replaceAgents`). Replaced flows go to their history; replaced agents to
 * .ia-core/agents/.backup. The flow is not selected: the human applies it in the studio (or `--select`).
 */
export function importFlow(root: string, value: unknown, options: ImportOptions = {}): ImportResult {
  const pack = checkPack(value);
  const name = (options.as || String(pack.flow.name ?? '')).trim();
  checkFlowName(name);
  const flowPath = join(flowsDir(root), `${name}.json`);
  if (existsSync(flowPath) && !options.replace) throw new Error(`já existe um fluxo "${name}" neste projeto: importe com outro nome ou substitua (a versão atual vai para o histórico)`);
  // Validate and normalize every agent first, so a bad or conflicting one leaves the project untouched.
  const agents = Object.entries(pack.agents ?? {}).map(([agent, source]) => {
    if (!NAME_RULE.test(agent)) throw new Error(`nome de agente inválido no pacote: ${agent}`);
    if (typeof source !== 'string') throw new Error(`agente ${agent}: conteúdo inválido no pacote`);
    let text: string;
    try { text = agentFileText(root, agent, parseAgent(source)); } catch (error) { throw new Error(`agente ${agent} do pacote: ${(error as Error).message}`); }
    const current = existsSync(overridePath(root, agent)) ? readFileSync(overridePath(root, agent), 'utf8') : null;
    return { agent, text, current };
  });
  const conflicts = agents.filter((item) => item.current !== null && item.current.replace(/\r\n/g, '\n') !== item.text).map((item) => item.agent);
  if (conflicts.length && !options.replaceAgents) throw new Error(`o projeto já tem estes agentes com outro conteúdo: ${conflicts.join(', ')} — importe substituindo os agentes (os atuais vão para .ia-core/agents/.backup)`);
  const written: string[] = [];
  const same: string[] = [];
  for (const item of agents) {
    if (item.current !== null && item.current.replace(/\r\n/g, '\n') === item.text) { same.push(item.agent); continue; }
    if (item.current !== null) {
      const backup = join(root, '.ia-core', 'agents', '.backup');
      mkdirSync(backup, { recursive: true });
      writeFileSync(join(backup, `${item.agent}.${stamp()}.md`), item.current, 'utf8');
    }
    mkdirSync(join(root, '.ia-core', 'agents'), { recursive: true });
    writeFileSync(overridePath(root, item.agent), item.text, 'utf8');
    written.push(item.agent);
  }
  if (existsSync(flowPath)) snapshotFlow(root, name, 'antes-de-importar');
  const issues = saveFlow(root, name, { ...pack.flow, name });
  return { name, agentsWritten: written, agentsSame: same, missingSkills: missingSkills(root, pack.skills ?? []), issues };
}

/** Write a pack into the machine library. Returns the file path. */
export function saveToLibrary(root: string, name: string): string {
  const pack = exportFlow(root, name);
  const dir = join(libraryRoot(), pack.project);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
  return path;
}

export interface LibraryEntry { project: string; name: string; exportedAt: string; coreVersion: string; agents: string[]; path: string }
/** Every pack in the machine library, newest first. Unreadable files are skipped. */
export function libraryFlows(): LibraryEntry[] {
  const base = libraryRoot();
  if (!isDir(base)) return [];
  const out: LibraryEntry[] = [];
  for (const project of readdirSync(base)) {
    if (!LIBRARY_PART.test(project) || !isDir(join(base, project))) continue;
    for (const file of readdirSync(join(base, project))) {
      if (!file.endsWith('.json')) continue;
      try {
        const pack = checkPack(JSON.parse(readFileSync(join(base, project, file), 'utf8')));
        out.push({ project, name: file.slice(0, -5), exportedAt: pack.exportedAt, coreVersion: pack.coreVersion, agents: Object.keys(pack.agents ?? {}), path: slash(join(base, project, file)) });
      } catch { /* not a pack */ }
    }
  }
  return out.sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
}

/** Import a pack from the machine library. */
export function importFromLibrary(root: string, project: string, name: string, options: ImportOptions = {}): ImportResult {
  if (!LIBRARY_PART.test(project)) throw new Error(`projeto inválido na biblioteca: ${project}`);
  checkFlowName(name);
  const path = join(libraryRoot(), project, `${name}.json`);
  if (!existsSync(path)) throw new Error(`não está na biblioteca: ${project}/${name}`);
  return importFlow(root, JSON.parse(readFileSync(path, 'utf8')), options);
}

// ---------------------------------------------------------------- live view ("Ao vivo")
// The Studio only reads what the hooks recorded: events.jsonl, the run files, usage.jsonl and the record. It never writes.

/** Who draws an agent: its `portrait:`, the IA-Core agent's own, or a guess from a studio agent's name. */
export function portraitOf(name: string, explicit = '', mode = ''): string {
  if (PORTRAITS.includes(explicit)) return explicit;
  if (name === 'ia-tester') return mode === 'run' ? 'verificador' : 'testador';
  const own: Record<string, string> = { 'ia-architect': 'arquiteto', 'ia-designer': 'designer', 'ia-implementer': 'dev', 'ia-security': 'seguranca', 'ia-reviewer': 'revisor' };
  if (own[name]) return own[name];
  const guesses: Array<[RegExp, string]> = [[/refin|analis|requis|grill|brief/, 'analista'], [/avali|impact|risc|risk|triag/, 'avaliador'], [/arquit|architect|planej/, 'arquiteto'], [/verif|valid/, 'verificador'], [/test|qa/, 'testador'], [/design|ux/, 'designer'], [/secur|segur/, 'seguranca'], [/review|revis/, 'revisor'], [/implement|dev|code/, 'dev']];
  return guesses.find(([rule]) => rule.test(name))?.[1] ?? 'generico';
}

export type Checkout = { path: string; branch: string; main: boolean };
const samePath = (a: string, b: string): boolean => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
/** This project and its git worktrees that have IA-Core: a session may run the pipeline in any of them. */
export function checkouts(root: string): Checkout[] {
  const out: Checkout[] = [{ path: resolve(root), branch: '', main: true }];
  const result = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) return out;
  for (const block of result.stdout.split(/\r?\n\r?\n/)) {
    const path = block.match(/^worktree (.+)$/m)?.[1]?.trim();
    if (!path) continue;
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1]?.trim() ?? '';
    const known = out.find((checkout) => samePath(checkout.path, path));
    if (known) known.branch = branch;
    else if (existsSync(join(path, '.ia-core'))) out.push({ path: resolve(path), branch, main: false });
  }
  return out;
}
const mtime = (path: string): number => { try { return statSync(path).mtimeMs; } catch { return 0; } };
const runsDir = (checkout: string, id: string): string => join(checkout, '.ia-core', 'runs', id);
const OPEN_STATUSES = ['draft', 'awaiting-plan-approval', 'in-progress', 'needs-human-decision'];

export type LiveIssue = { id: string; title: string; status: string; phase: string; checkout: string; branch: string; main: boolean; updated: string; recorded: boolean; open: boolean };
/** Every issue of every checkout: open ones first, then newest activity; an issue seen in several checkouts keeps its most recent copy. */
export function liveIssues(root: string): LiveIssue[] {
  const byId = new Map<string, LiveIssue & { ms: number }>();
  for (const checkout of checkouts(root)) {
    for (const record of issueRecords(checkout.path)) {
      const dir = runsDir(checkout.path, record.id);
      const files = existsSync(dir) ? readdirSync(dir).map((file) => mtime(join(dir, file))) : [];
      const ms = Math.max(mtime(record.file), ...files);
      const status = record.meta.status ?? '';
      const entry = { id: record.id, title: record.meta.title ?? record.id, status, phase: record.meta.phase ?? '', checkout: checkout.path, branch: checkout.branch, main: checkout.main, updated: new Date(ms).toISOString(), recorded: existsSync(eventsFile(checkout.path, record.id)), open: OPEN_STATUSES.includes(status), ms };
      const seen = byId.get(record.id);
      if (!seen || ms > seen.ms) byId.set(record.id, entry);
    }
  }
  return [...byId.values()].sort((a, b) => Number(b.open) - Number(a.open) || b.ms - a.ms).map(({ ms, ...issue }) => issue);
}

function readEvents(checkout: string, id: string): LiveEvent[] {
  const file = eventsFile(checkout, id);
  if (!existsSync(file)) return [];
  const out: LiveEvent[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const event = JSON.parse(line) as LiveEvent; if (event && typeof event.ev === 'string' && typeof event.at === 'string') out.push(event); } catch { /* a torn line while a hook writes */ }
  }
  return out;
}
/** Lines of the record's Histórico: `- YYYY-MM-DD · NN · agent (model) · result · runs/<ID>/<file>.md` (how Codex and Antigravity are followed). */
function historyOf(markdown: string): Array<{ date: string; agent: string; model: string; result: string; run: string }> {
  const section = markdown.split(/^## Histórico\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  return section.split(/\r?\n/).map((line) => line.match(/^-\s*(\d{4}-\d\d-\d\d)\s*·\s*\d+\s*·\s*([^·(]+?)\s*(?:\(([^)]*)\))?\s*·\s*([^·]+?)\s*(?:·\s*runs\/[^/]+\/([\w.-]+)\.md)?\s*$/)).filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ date: match[1], agent: match[2].trim(), model: match[3]?.trim() ?? '', result: match[4].trim(), run: match[5] ?? '' }));
}
function findCheckout(root: string, path: string): Checkout {
  const checkout = checkouts(root).find((candidate) => samePath(candidate.path, path || root));
  if (!checkout) throw new Error('checkout desconhecido');
  return checkout;
}

/** What the live view draws for one issue: its flow, who draws each step, and everything recorded so far. */
export function liveSnapshot(root: string, checkoutPath: string, id: string): unknown {
  const checkout = findCheckout(root, checkoutPath);
  const record = issueRecord(checkout.path, id);
  if (!record) throw new Error(`issue ${id} não encontrada`);
  const flowName = selectedFlowName(checkout.path);
  const flow = findFlow(checkout.path, flowName) ?? findFlow(checkout.path, 'default') as Flow;
  const graph = toGraphFlow(flow, defaultGraph());
  const agents = readAgents(checkout.path, [flow]);
  const byName = new Map(agents.map((agent) => [agent.name, agent]));
  const dir = runsDir(checkout.path, id);
  const config = readConfig(checkout.path);
  const usage = readUsage(checkout.path, id);
  const tool = issueTool(checkout.path, usage.map((row) => row.model));
  return {
    id, title: record.meta.title ?? id, status: record.meta.status ?? '', phase: record.meta.phase ?? '', remediation: Number(record.meta.remediation ?? 0) || 0,
    checkout: checkout.path, branch: checkout.branch, main: checkout.main, flowName,
    flow: { nodes: graph.nodes.map(({ instructions, limits, ...node }) => node), edges: graph.edges },
    runFiles: Object.fromEntries(runFiles(graph)),
    agents: Object.fromEntries(graph.nodes.filter((node) => node.type === 'agent' && node.agent).map((node) => {
      const agent = byName.get(node.agent as string);
      return [node.id, { name: node.agent, tier: agent?.tier ?? '', model: agent?.models[tool] ?? '', portrait: portraitOf(node.agent as string, agent?.portrait, node.mode) }];
    })),
    tool,
    models: isRecordValue(config.models) ? config.models : null,
    events: readEvents(checkout.path, id),
    runs: existsSync(dir) ? readdirSync(dir).filter((file) => /^\d\d-.+\.md$/.test(file)).map((file) => ({ file: file.slice(0, -3), at: new Date(mtime(join(dir, file))).toISOString() })) : [],
    usage: usage.map((row) => ({ run: row.run, model: row.model, tokens: totalTokens(row) })),
    history: historyOf(record.markdown),
    now: new Date().toISOString(),
  };
}
/** The tool that ran the issue, for the model names the live view shows: the measured models say it, else the project's tools do. */
function issueTool(root: string, models: string[]): typeof MODEL_KEYS[number] {
  if (models.some((model) => /^gemini-/i.test(model))) return 'antigravity';
  if (models.some((model) => /^claude-|opus|sonnet|haiku|fable/i.test(model))) return 'claude';
  const adapters = projectAdapters(root);
  return adapters.includes('claude') ? 'claude' : adapters[0] ?? 'claude';
}
const isRecordValue = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Changes when anything the snapshot reads changes: cheap enough to poll. */
export function liveSignature(root: string, checkoutPath: string, id: string): string {
  const checkout = findCheckout(root, checkoutPath);
  const dir = runsDir(checkout.path, id);
  const files = existsSync(dir) ? readdirSync(dir).sort().map((file) => `${file}:${mtime(join(dir, file))}`) : [];
  return [mtime(join(checkout.path, '.ia-core', 'issues', `${id}.md`)), mtime(join(checkout.path, 'ia-core.json')), ...files].join('|');
}

/** The read-only "Ao vivo" page; served beside the editor. */
const livePage = (): string => readFileSync(join(coreRoot(), 'templates', 'studio', 'live.html'), 'utf8');

/** The HTTP server (not yet listening), so tests can drive it on an ephemeral port. */
export function studioServer(root: string): Server {
  const html = readFileSync(join(coreRoot(), 'templates', 'studio', 'index.html'), 'utf8');
  return createServer((req, res) => {
    const send = (code: number, type: string, body: string): void => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    const json = (code: number, obj: unknown): void => send(code, 'application/json; charset=utf-8', JSON.stringify(obj));
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // Local only: refuse requests a web page on another origin could send to this port.
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return json(403, { error: 'origem não permitida' });
    if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', html);
    if (req.method === 'GET' && url.pathname === '/api/state') { try { return json(200, studioState(root)); } catch (error) { return json(500, { error: (error as Error).message }); } }
    if (req.method === 'GET' && url.pathname === '/live') { try { return send(200, 'text/html; charset=utf-8', livePage()); } catch (error) { return send(500, 'text/plain; charset=utf-8', (error as Error).message); } }
    if (req.method === 'GET' && url.pathname === '/api/live') { try { return json(200, { issues: liveIssues(root) }); } catch (error) { return json(500, { error: (error as Error).message }); } }
    if (req.method === 'GET' && url.pathname === '/api/live/issue') {
      try { return json(200, liveSnapshot(root, url.searchParams.get('wt') ?? '', url.searchParams.get('id') ?? '')); } catch (error) { return json(400, { error: (error as Error).message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/live/stream') {
      // Server-sent events: a full snapshot whenever something the snapshot reads changes, a comment every ~15 s to keep the line open.
      const wt = url.searchParams.get('wt') ?? '';
      const id = url.searchParams.get('id') ?? '';
      try { if (!issueRecord(findCheckout(root, wt).path, id)) throw new Error(`issue ${id} não encontrada`); } catch (error) { return json(400, { error: (error as Error).message }); }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      let last = '';
      let quiet = 0;
      const tick = (): void => {
        try {
          const signature = liveSignature(root, wt, id);
          if (signature !== last) { last = signature; quiet = 0; res.write(`event: snapshot\ndata: ${JSON.stringify(liveSnapshot(root, wt, id))}\n\n`); }
          else if (++quiet % 20 === 0) res.write(': ping\n\n');
        } catch (error) { res.write(`event: problem\ndata: ${JSON.stringify({ error: (error as Error).message })}\n\n`); }
      };
      tick();
      const timer = setInterval(tick, 750);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/preview') { try { return json(200, previewSkill(root, url.searchParams.get('name') ?? 'default')); } catch (error) { return json(400, { error: (error as Error).message }); } }
    if (req.method === 'GET' && url.pathname === '/api/export') {
      try {
        const name = url.searchParams.get('name') ?? '';
        const pack = exportFlow(root, name);
        try { saveToLibrary(root, name); } catch { /* the download still works */ }
        return json(200, pack);
      } catch (error) { return json(400, { error: (error as Error).message }); }
    }
    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(415, { error: 'envie application/json' });
      let data = '';
      req.on('data', (chunk) => { data += chunk; if (data.length > 2_000_000) req.destroy(); });
      req.on('end', () => {
        try {
          const body = data ? JSON.parse(data) as Record<string, unknown> : {};
          const name = String(body.name ?? '');
          if (url.pathname === '/api/clone') { const flow = cloneFlow(root, name, String(body.from ?? 'default')); return json(200, { ok: true, flow }); }
          if (url.pathname === '/api/new') { const flow = newFlow(root, name); return json(200, { ok: true, flow }); }
          if (url.pathname === '/api/flow') { const issues = saveFlow(root, name, body.flow as Flow); return json(200, { ok: true, issues }); }
          if (url.pathname === '/api/delete') { deleteFlow(root, name); return json(200, { ok: true }); }
          if (url.pathname === '/api/flow/restore') { const flow = restoreFlowVersion(root, name, body.id ? String(body.id) : undefined); return json(200, { ok: true, flow }); }
          if (url.pathname === '/api/select') { selectFlow(root, name || 'default'); return json(200, { ok: true }); }
          if (url.pathname === '/api/agent') { saveAgentOverride(root, name, body as unknown as Parameters<typeof saveAgentOverride>[2]); return json(200, { ok: true }); }
          if (url.pathname === '/api/agent/reset') { resetAgent(root, name); return json(200, { ok: true }); }
          if (url.pathname === '/api/skill/install') { return json(200, { ok: true, copied: installSkill(root, name) }); }
          if (url.pathname === '/api/component') { setComponent(root, name, body.on === true); return json(200, { ok: true }); }
          if (url.pathname === '/api/apply') { return json(200, { ok: true, code: applyStudio(root) }); }
          const importOptions: ImportOptions = { as: body.as ? String(body.as) : undefined, replace: body.replace === true, replaceAgents: body.replaceAgents === true };
          if (url.pathname === '/api/import') { return json(200, { ok: true, ...importFlow(root, body.pack, importOptions) }); }
          if (url.pathname === '/api/library/import') { return json(200, { ok: true, ...importFromLibrary(root, String(body.project ?? ''), name, importOptions) }); }
          return json(404, { error: 'not found' });
        } catch (error) { return json(400, { error: (error as Error).message }); }
      });
      return;
    }
    return json(404, { error: 'not found' });
  });
}

/** `ia-core studio [dir]` — start the local editor. Keeps running until Ctrl+C. */
export function startStudio(dir = '.'): number {
  const root = resolve(dir);
  if (!existsSync(join(root, '.ia-core'))) { console.error(`IA-Core não está instalado em ${root} (sem .ia-core). Rode "ia-core init ." primeiro.`); return 1; }
  const port = Number(process.env.IA_CORE_STUDIO_PORT) || 4517;
  const server = studioServer(root);
  server.on('error', (error) => console.error(`IA-Core studio: ${(error as Error).message}`));
  server.listen(port, '127.0.0.1', () => console.log(`IA-Core Studio: http://127.0.0.1:${port}  (projeto: ${root})\nDesenhe o fluxo e configure os agents; Aplicar gera o SKILL.md que o /ia-core-issue segue. Ctrl+C para sair.`));
  return 0;
}
