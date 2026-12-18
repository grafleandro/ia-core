// ia-core studio: a local, dependency-free editor for flows and agents (Fase 3).
// The package default is read-only; clone it into a custom flow under .ia-core/flows, and override agents under
// .ia-core/agents — both survive `update`. Serves a self-contained page and a small JSON API on 127.0.0.1.
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateWorkspace } from './runtime.js';
import { loadFlow, type Flow } from './flow.js';

const AGENT_NAMES = ['ia-architect', 'ia-tester', 'ia-designer', 'ia-implementer', 'ia-security', 'ia-reviewer'];
const TIERS = ['strong', 'medium', 'cheap'] as const;
type Tier = typeof TIERS[number];
const coreRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface AgentView { name: string; tier: string; effort: string; tools: string[]; description: string; body: string; overridden: boolean }

function parseAgent(source: string): { tier: string; effort: string; tools: string[]; description: string; body: string } {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
  const front = match ? match[1] : '';
  const body = (match ? match[2] : source).trim();
  return {
    tier: front.match(/^model:\s*\{\{(\w+)\}\}\s*$/m)?.[1] ?? '',
    effort: front.match(/^effort:\s*(\w+)\s*$/m)?.[1] ?? '',
    tools: (front.match(/^tools:\s*(.*)$/m)?.[1] ?? '').split(',').map((tool) => tool.trim()).filter(Boolean),
    description: front.match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? '',
    body,
  };
}

function agentSource(root: string, name: string): { path: string; overridden: boolean } {
  const override = join(root, '.ia-core', 'agents', `${name}.md`);
  if (existsSync(override)) return { path: override, overridden: true };
  return { path: join(coreRoot(), 'templates', 'project', '.claude', 'agents', `${name}.md`), overridden: false };
}

function readAgents(root: string): AgentView[] {
  return AGENT_NAMES.map((name) => {
    const { path, overridden } = agentSource(root, name);
    return { name, overridden, ...parseAgent(readFileSync(path, 'utf8')) };
  });
}

function readConfig(root: string): Record<string, unknown> {
  const path = join(root, 'ia-core.json');
  if (!existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { return {}; }
}

function defaultFlow(): Flow { return loadFlow(join(coreRoot(), 'templates', 'flows', 'default.json')); }

function customFlows(root: string): Flow[] {
  const dir = join(root, '.ia-core', 'flows');
  if (!existsSync(dir)) return [];
  const out: Flow[] = [];
  for (const file of readdirSync(dir)) if (file.endsWith('.json')) { try { out.push(loadFlow(join(dir, file))); } catch { /* skip malformed */ } }
  return out;
}

/** Everything the studio page needs: the selected flow, the default (read-only) + custom flows, the agents, and config knobs. */
export function studioState(root: string): unknown {
  const config = readConfig(root);
  const selected = typeof config.flow === 'string' && config.flow ? config.flow : 'default';
  return {
    root,
    selected,
    tiers: TIERS,
    flows: [{ ...defaultFlow(), name: 'default', readOnly: true }, ...customFlows(root)],
    agents: readAgents(root),
    models: config.models ?? null,
    knobs: { enforcement: config.enforcement ?? null, budget: config.budget ?? null },
  };
}

/** Save a custom flow. The default is read-only and cannot be written. */
export function saveFlow(root: string, name: string, flow: Flow): void {
  if (!name || name === 'default') throw new Error('o fluxo default é somente leitura — clone com outro nome antes de editar');
  const dir = join(root, '.ia-core', 'flows');
  mkdirSync(dir, { recursive: true });
  const next: Flow = { ...flow, name, readOnly: false };
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

/** Clone the read-only default into an editable custom flow. */
export function cloneDefault(root: string, name: string): Flow {
  if (!name || name === 'default') throw new Error('escolha um nome diferente de "default"');
  if (existsSync(join(root, '.ia-core', 'flows', `${name}.json`))) throw new Error(`já existe um fluxo "${name}"`);
  saveFlow(root, name, defaultFlow());
  return loadFlow(join(root, '.ia-core', 'flows', `${name}.json`));
}

/** Point ia-core.json at a flow (the default, or a custom name). */
export function selectFlow(root: string, name: string): void {
  const config = readConfig(root);
  config.flow = name || 'default';
  writeFileSync(join(root, 'ia-core.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/** Write an agent override under .ia-core/agents, in the same frontmatter format the renderer expects. */
const EFFORTS = ['low', 'medium', 'high'];
export function saveAgentOverride(root: string, name: string, data: { body: string; tier: string; tools: string[]; description?: string; effort?: string }): void {
  if (!AGENT_NAMES.includes(name)) throw new Error(`agente desconhecido: ${name}`);
  if (!TIERS.includes(data.tier as Tier)) throw new Error(`tier inválido: ${data.tier} (use ${TIERS.join(', ')})`);
  const effort = data.effort?.trim();
  if (effort && !EFFORTS.includes(effort)) throw new Error(`esforço inválido: ${effort} (use ${EFFORTS.join(', ')}; ignorado no Antigravity)`);
  const description = data.description?.trim() || parseAgent(readFileSync(agentSource(root, name).path, 'utf8')).description;
  const dir = join(root, '.ia-core', 'agents');
  mkdirSync(dir, { recursive: true });
  const lines = ['---', `name: ${name}`, `description: ${description}`, `tools: ${data.tools.join(', ')}`, `model: {{${data.tier}}}`];
  if (effort) lines.push(`effort: ${effort}`);
  lines.push('---', '', data.body.trim(), '');
  writeFileSync(join(dir, `${name}.md`), lines.join('\n'), 'utf8');
}

/** Regenerate the installed files (SKILL.md + agents) from the effective flow and overrides. */
export function applyStudio(root: string): number { return updateWorkspace(root); }

/** The HTTP server (not yet listening), so tests can drive it on an ephemeral port. */
export function studioServer(root: string): Server {
  const html = readFileSync(join(coreRoot(), 'templates', 'studio', 'index.html'), 'utf8');
  return createServer((req, res) => {
    const send = (code: number, type: string, body: string): void => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    const json = (code: number, obj: unknown): void => send(code, 'application/json; charset=utf-8', JSON.stringify(obj));
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', html);
    if (req.method === 'GET' && url.pathname === '/api/state') { try { return json(200, studioState(root)); } catch (error) { return json(500, { error: (error as Error).message }); } }
    if (req.method === 'POST') {
      let data = '';
      req.on('data', (chunk) => { data += chunk; if (data.length > 2_000_000) req.destroy(); });
      req.on('end', () => {
        try {
          const body = data ? JSON.parse(data) as Record<string, unknown> : {};
          if (url.pathname === '/api/clone') { const flow = cloneDefault(root, String(body.name ?? '')); selectFlow(root, flow.name); return json(200, { ok: true, flow }); }
          if (url.pathname === '/api/flow') { saveFlow(root, String(body.name ?? ''), body.flow as Flow); return json(200, { ok: true }); }
          if (url.pathname === '/api/select') { selectFlow(root, String(body.name ?? 'default')); return json(200, { ok: true }); }
          if (url.pathname === '/api/agent') { saveAgentOverride(root, String(body.name ?? ''), body as { body: string; tier: string; tools: string[]; effort?: string }); return json(200, { ok: true }); }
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
  server.listen(port, '127.0.0.1', () => console.log(`IA-Core Studio: http://127.0.0.1:${port}  (projeto: ${root})\nEdite o fluxo/agents e clique em Aplicar. Ctrl+C para sair.`));
  return 0;
}
