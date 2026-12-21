// Keeping a project's flows safe across IA-Core updates. A flow someone built is theirs: an update never changes it, only the
// package default moves. Everything here is plain JSON under .ia-core/flows, versioned with the project:
//   .ia-core/flows/<name>.json                 the flow (v2 graph), with `basedOn` = the IA-Core version of the default it was cloned from
//   .ia-core/flows/.history/<name>/<stamp>.<reason>.json   earlier versions (before an editing session, a restore, a delete, a conversion)
//   .ia-core/flows/.defaults/<version>.json    the default as it was in that version, to show what changed in the default since
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isGraphFlow, toGraphFlow, type Flow, type FlowEdge, type FlowGraph, type FlowNode } from './flow.js';

/** Versions kept per flow; the oldest go first. */
export const HISTORY_KEEP = 30;
/** Autosave writes often: one snapshot per editing session, i.e. when the last one is older than this. */
const SESSION_MS = 10 * 60 * 1000;
export const BASELINE_PREFIX = 'default@';

const FLOW_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const flowsDir = (root: string): string => join(root, '.ia-core', 'flows');
export const flowFile = (root: string, name: string): string => join(flowsDir(root), `${name}.json`);
const historyDir = (root: string, name: string): string => join(flowsDir(root), '.history', name);
const defaultsDir = (root: string): string => join(flowsDir(root), '.defaults');
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const stampOf = (date = new Date()): string => date.toISOString().replace(/[:.]/g, '-');
/** 2026-12-21T03-08-19-844Z back to a Date. */
const dateOf = (id: string): Date => new Date(id.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z.*$/, '$1:$2:$3.$4Z'));

export interface HistoryEntry { id: string; at: string; reason: string }

/** Earlier versions of a flow, newest first. */
export function flowHistory(root: string, name: string): HistoryEntry[] {
  const dir = historyDir(root, name);
  if (!FLOW_NAME.test(name) || !existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => file.endsWith('.json')).sort().reverse().map((file) => {
    const id = file.slice(0, -5);
    return { id, at: dateOf(id).toISOString(), reason: id.split('.').slice(1).join('.') || 'save' };
  });
}

/**
 * Copy the flow's current file into its history. `save` snapshots once per editing session (autosave writes on every change);
 * any other reason always snapshots. Returns the entry id, or null when there was nothing to keep.
 */
export function snapshotFlow(root: string, name: string, reason = 'save'): string | null {
  const current = flowFile(root, name);
  if (!existsSync(current)) return null;
  const content = readFileSync(current, 'utf8');
  const history = flowHistory(root, name);
  const last = history[0];
  if (last) {
    if (readFileSync(join(historyDir(root, name), `${last.id}.json`), 'utf8') === content) return null;
    if (reason === 'save' && Date.now() - Date.parse(last.at) < SESSION_MS) return null;
  }
  const dir = historyDir(root, name);
  mkdirSync(dir, { recursive: true });
  let id = `${stampOf()}.${reason}`;
  for (let n = 2; existsSync(join(dir, `${id}.json`)); n++) id = `${stampOf()}-${n}.${reason}`;
  writeFileSync(join(dir, `${id}.json`), content, 'utf8');
  for (const old of flowHistory(root, name).slice(HISTORY_KEEP)) rmSync(join(dir, `${old.id}.json`));
  return id;
}

/** Put a version back (the newest when `id` is omitted). The current file, if any, goes to the history first. */
export function restoreFlow(root: string, name: string, id?: string): Flow {
  if (!FLOW_NAME.test(name)) throw new Error(`nome de fluxo inválido: ${name}`);
  const entry = id ? flowHistory(root, name).find((item) => item.id === id) : flowHistory(root, name)[0];
  if (!entry) throw new Error(id ? `versão não encontrada no histórico de ${name}: ${id}` : `o fluxo ${name} não tem histórico`);
  const content = readFileSync(join(historyDir(root, name), `${entry.id}.json`), 'utf8');
  JSON.parse(content); // never restore a broken file over a good one
  snapshotFlow(root, name, 'antes-de-restaurar');
  mkdirSync(flowsDir(root), { recursive: true });
  writeFileSync(flowFile(root, name), content, 'utf8');
  return JSON.parse(content) as Flow;
}

/** Flows that were deleted but still have a history, so they can be brought back. */
export function deletedFlows(root: string): Array<{ name: string; versions: number; last: string }> {
  const dir = join(flowsDir(root), '.history');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => FLOW_NAME.test(name) && !existsSync(flowFile(root, name)))
    .map((name) => { const history = flowHistory(root, name); return { name, versions: history.length, last: history[0]?.at ?? '' }; })
    .filter((item) => item.versions > 0).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- the default a flow was cloned from

/** The package default as a plain graph flow: what a clone starts from and what a baseline records. */
export function defaultAsGraph(defaultFlow: Flow): Flow & FlowGraph {
  const graph = toGraphFlow(defaultFlow, defaultFlow.graph as FlowGraph);
  return { name: 'default', version: 2, description: defaultFlow.description ?? '', loop: { ...graph.loop }, nodes: graph.nodes, edges: graph.edges };
}

/** Record the default of `version` once, so a clone can later be compared with the default it came from. */
export function recordDefault(root: string, version: string, defaultFlow: Flow): void {
  const path = join(defaultsDir(root), `${version}.json`);
  if (existsSync(path)) return;
  mkdirSync(defaultsDir(root), { recursive: true });
  writeFileSync(path, json({ ...defaultAsGraph(defaultFlow), name: `${BASELINE_PREFIX}${version}`, readOnly: true }), 'utf8');
}

/** The recorded default of a version, or null. */
export function baselineFlow(root: string, version: string): (Flow & FlowGraph) | null {
  const path = join(defaultsDir(root), `${version}.json`);
  if (!/^\d+\.\d+\.\d+/.test(version) || !existsSync(path)) return null;
  try { return { ...(JSON.parse(readFileSync(path, 'utf8')) as Flow & FlowGraph), name: `${BASELINE_PREFIX}${version}`, readOnly: true }; } catch { return null; }
}

/** Every recorded default, oldest first. */
export function baselineVersions(root: string): string[] {
  const dir = defaultsDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => /^\d+\.\d+\.\d+.*\.json$/.test(file)).map((file) => file.slice(0, -5)).sort();
}

const nodeLabel = (node: FlowNode): string => `${node.title || node.id}${node.agent ? ` (${node.agent})` : ''}`;
const edgeKey = (edge: FlowEdge): string => `${edge.from}|${edge.outcome}|${edge.to}`;

/** What changed in the default between two versions, in plain lines ("+ bloco …", "− ligação …", "~ …"). */
export function defaultChanges(before: Flow & FlowGraph, after: Flow & FlowGraph): string[] {
  const out: string[] = [];
  const was = new Map(before.nodes.map((node) => [node.id, node]));
  const now = new Map(after.nodes.map((node) => [node.id, node]));
  const title = (id: string): string => { const node = now.get(id) ?? was.get(id); return node ? node.title || node.id : id; };
  for (const node of after.nodes) if (!was.has(node.id)) out.push(`+ bloco ${nodeLabel(node)}`);
  for (const node of before.nodes) if (!now.has(node.id)) out.push(`− bloco ${nodeLabel(node)}`);
  for (const node of after.nodes) {
    const old = was.get(node.id);
    if (!old) continue;
    if ((old.agent ?? '') !== (node.agent ?? '')) out.push(`~ ${old.title || old.id}: agente ${old.agent ?? '—'} → ${node.agent ?? '—'}`);
    if ((old.title ?? '') !== (node.title ?? '')) out.push(`~ bloco ${old.id}: título "${old.title ?? ''}" → "${node.title ?? ''}"`);
    if (JSON.stringify(old.outcomes ?? []) !== JSON.stringify(node.outcomes ?? [])) out.push(`~ ${node.title || node.id}: resultados ${(old.outcomes ?? []).join(', ') || '—'} → ${(node.outcomes ?? []).join(', ') || '—'}`);
  }
  const oldEdges = new Set(before.edges.map(edgeKey));
  const newEdges = new Set(after.edges.map(edgeKey));
  for (const edge of after.edges) if (!oldEdges.has(edgeKey(edge))) out.push(`+ ligação ${title(edge.from)} —${edge.outcome}→ ${title(edge.to)}`);
  for (const edge of before.edges) if (!newEdges.has(edgeKey(edge))) out.push(`− ligação ${title(edge.from)} —${edge.outcome}→ ${title(edge.to)}`);
  if (before.loop?.maxRemediation !== after.loop?.maxRemediation) out.push(`~ máx. ciclos de remediação ${before.loop?.maxRemediation} → ${after.loop?.maxRemediation}`);
  if ((before.loop?.blocking ?? '') !== (after.loop?.blocking ?? '')) out.push('~ texto de "o que bloqueia" mudou');
  return out;
}

// ---------------------------------------------------------------- 0.5.0 clones

/**
 * A 0.5.0 clone (v1: no graph of its own) is drawn from, and rendered with, whatever default is installed, so it changes on
 * every update. Freeze each into an open flow drawn from the default installed now; the v1 file stays in its history.
 * Returns the names converted.
 */
export function freezeLegacyFlows(root: string, version: string, defaultFlow: Flow): string[] {
  const dir = flowsDir(root);
  if (!existsSync(dir)) return [];
  const converted: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const name = file.slice(0, -5);
    if (!FLOW_NAME.test(name)) continue;
    let flow: Flow;
    try { flow = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Flow; } catch { continue; }
    if (isGraphFlow(flow)) continue;
    snapshotFlow(root, name, 'v1');
    const graph = toGraphFlow(flow, defaultFlow.graph as FlowGraph);
    recordDefault(root, version, defaultFlow);
    writeFileSync(join(dir, file), json({ name, version: 2, basedOn: version, description: flow.description ?? '', loop: graph.loop, nodes: graph.nodes, edges: graph.edges }), 'utf8');
    converted.push(name);
  }
  return converted;
}
