// ia-core studio: a local, dependency-free editor for flows and agents. It never runs a pipeline: /ia-core-issue does, following
// the SKILL.md generated from the selected flow. The package default is read-only; clones are open flows (a graph of blocks)
// under .ia-core/flows, and agents (the six IA-Core ones overridden, or new ones) under .ia-core/agents — both survive `update`.
// Serves a self-contained page and a small JSON API on 127.0.0.1.
import { createServer, type Server } from 'node:http';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_NAMES, COMPONENTS, RUNTIME_VERSION, SKILL_RULE, agentFacts, agentSkillNames, componentsOf, customAgentNames, flowProblem, projectAdapters, selectedFlowName, skillDescription, skillDirs, updateWorkspace, type Component } from './runtime.js';
import { BASELINE_PREFIX, baselineFlow, baselineVersions, defaultAsGraph, defaultChanges, deletedFlows, flowHistory, flowsDir, recordDefault, restoreFlow, snapshotFlow } from './flowstore.js';
import { NAME_RULE, PROMPT_LIMITS, isGraphFlow, loadFlow, renderGraphSkill, renderSkill, toGraphFlow, validateFlow, type Flow, type FlowGraph, type FlowIssue } from './flow.js';

const TIERS = ['strong', 'medium', 'cheap'] as const;
type Tier = typeof TIERS[number];
const EFFORTS = ['low', 'medium', 'high'];
const TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'];
const MODEL_KEYS = ['claude', 'codex', 'antigravity'] as const;
type AgentModels = Partial<Record<typeof MODEL_KEYS[number], string>>;
const coreRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface AgentData { tier: string; effort: string; tools: string[]; description: string; body: string; models: AgentModels; skills: string[] }
interface AgentView extends AgentData { name: string; builtIn: boolean; overridden: boolean; chars: number; usedBy: string[] }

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
    return { name, builtIn: AGENT_NAMES.includes(name), overridden: source.overridden, chars: data.body.length, usedBy, ...data };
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
    tools: TOOLS,
    promptLimits: PROMPT_LIMITS,
    flows: [
      ...flows.map((flow) => ({ ...toGraphFlow(flow, defaultGraph()), name: flow.name, readOnly: flow.name === 'default', legacy: !isGraphFlow(flow) && flow.name !== 'default', issues: flowIssues(root, toGraphFlow(flow, defaultGraph())), base: base(flow), history: flow.name === 'default' ? [] : flowHistory(root, flow.name) })),
      ...baselines.map((flow) => ({ ...flow, readOnly: true, baseline: true, issues: [], base: null, history: [] })),
    ],
    deleted: deletedFlows(root),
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
export function saveAgentOverride(root: string, name: string, data: { body: string; tier: string; tools: string[]; description?: string; effort?: string; models?: AgentModels; skills?: string[] }): void {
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
  lines.push('---', '', body, '');
  mkdirSync(join(root, '.ia-core', 'agents'), { recursive: true });
  writeFileSync(overridePath(root, name), lines.join('\n'), 'utf8');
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
  return updateWorkspace(root);
}

/** Bring back an earlier version of a flow, or a deleted flow (its newest version when `id` is omitted). */
export function restoreFlowVersion(root: string, name: string, id?: string): Flow {
  checkFlowName(name);
  return restoreFlow(root, name, id);
}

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
    if (req.method === 'GET' && url.pathname === '/api/preview') { try { return json(200, previewSkill(root, url.searchParams.get('name') ?? 'default')); } catch (error) { return json(400, { error: (error as Error).message }); } }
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
