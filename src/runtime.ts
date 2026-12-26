import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { flowLimits, isGraphFlow, loadFlow, renderGraphSkill, renderSkill, validateFlow, type AgentFacts, type Flow } from './flow.js';
import { flowHistory, freezeLegacyFlows, restoreFlow } from './flowstore.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, MEMORY_FILE, MEMORY_TEMPLATE, MODES, VERSION, installGitHook, isRecord, projectConfig, readJson, slash } from './project.mjs';

export const RUNTIME_VERSION = VERSION;
export const ADAPTERS = ['claude', 'codex', 'antigravity'] as const;
export type Adapter = typeof ADAPTERS[number];
export { EXIT };

export const AGENT_NAMES = ['ia-architect', 'ia-tester', 'ia-designer', 'ia-implementer', 'ia-security', 'ia-reviewer'];
/** Step limits of the selected open flow, read by the project runtime (`ia-core usage`). Rendered, so `check` keeps it current. */
const FLOW_LIMITS = { source: join('templates', 'flows', 'flow-limits.json'), target: join('.ia-core', 'flow-limits.json') };
const SKILL_FILES = ['SKILL.md', 'reference/issue-record.md', 'reference/definition-of-done.md'];
const TEMPLATES = join('templates', 'project');
/** The project runtime, vendored so hooks, git and CI run it from the repository itself — no Core checkout, no absolute path. */
const VENDORED_RUNTIME = { source: join('dist', 'project.mjs'), target: join('.ia-core', 'bin', 'ia-core.mjs') };
/** What a project gets in ia-core.json for the settings added in 0.3. */
const DEFAULT_GOVERNANCE = { enforcement: { mode: 'warn', exempt: [] as string[] }, budget: { tokensPerIssue: 0, orchestratorContext: 150_000, orchestratorTokens: 20_000_000 }, pricing: {}, memory: { maxNotes: 40 } };
/** What `update` takes out of ia-core.json and .ia-core: the Obsidian component (removed in 0.10.0). */
const OBSIDIAN_SEED = { userIgnoreFilters: ['bin/', 'updates/', 'managed-files.json', 'config.json', 'flow-limits.json'] };
/** The `.obsidian/app.json` IA-Core seeded goes too, but only while it is untouched and alone: anything else there is the person's. */
function removeObsidianSeed(root: string): void {
  const dir = join(root, '.ia-core', '.obsidian');
  const app = join(dir, 'app.json');
  try {
    if (!existsSync(app) || readdirSync(dir).length !== 1) return;
    if (JSON.stringify(readJson<unknown>(app)) !== JSON.stringify(OBSIDIAN_SEED)) return;
    rmSync(dir, { recursive: true, force: true });
  } catch { /* unreadable: leave it */ }
}

export const TIERS = ['strong', 'medium', 'cheap'] as const;
export type Tier = typeof TIERS[number];
export type Models = Record<Adapter, Record<Tier, string>>;
/**
 * Claude Code aliases resolve to the current model of each family. Codex slugs follow the official model page
 * (gpt-6 family, 2026-11): astra = strongest, sol = balanced, luna = most efficient for high-volume bounded work.
 * Antigravity custom agents take a tier, not a model id: `pro`, `flash` or `inherit` (official subagents page, 2026-11).
 * Empty = inherit the session model.
 */
export const DEFAULT_MODELS: Models = {
  claude: { strong: 'opus', medium: 'sonnet', cheap: 'haiku' },
  codex: { strong: 'gpt-6-astra', medium: 'gpt-6.1-sol', cheap: 'gpt-6-luna' },
  antigravity: { strong: 'pro', medium: '', cheap: 'flash' },
};
/** Where each tool reads the project's instructions, custom agents and skills. Codex and Antigravity share AGENTS.md and `.agents/skills`. */
const LAYOUT: Record<Adapter, { instructions: string; agent: (name: string) => string; skills: string }> = {
  claude: { instructions: 'CLAUDE.md', agent: (name) => join('.claude', 'agents', `${name}.md`), skills: join('.claude', 'skills') },
  codex: { instructions: 'AGENTS.md', agent: (name) => join('.codex', 'agents', `${name.replaceAll('-', '_')}.toml`), skills: join('.agents', 'skills') },
  antigravity: { instructions: 'AGENTS.md', agent: (name) => join('.agents', 'agents', `${name}.md`), skills: join('.agents', 'skills') },
};
/** Claude Code tool names in the agent templates → Antigravity's (hooks page, "Supported tools"). A misspelled name hangs the subagent, so an unmapped one is an error. */
const ANTIGRAVITY_TOOLS: Record<string, string[]> = {
  Read: ['view_file'], Grep: ['grep_search'], Glob: ['find_by_name', 'list_dir'],
  Edit: ['replace_file_content', 'multi_replace_file_content'], Write: ['write_to_file'], Bash: ['run_command'],
};

type ManagedFile = { source: string; target: string; adapter: Adapter };
/** IA-Core's guide in the project root: managed since 0.10, so its tips reach existing projects (taken over with a backup). */
const PROJECT_README = { source: join(TEMPLATES, 'README.ia-core.md'), target: 'README.ia-core.md' };

/**
 * CLAUDE.md / AGENTS.md belong to the team: IA-Core keeps only a marked block in them (at the top), rewritten by `update`.
 * Block-level HTML comments are stripped before Claude Code loads the file, so the markers cost nothing there.
 */
const BLOCK_START = '<!-- ia-core:start · gerenciado pelo ia-core update; escreva o seu fora deste bloco -->';
const BLOCK_END = '<!-- ia-core:end -->';
const BLOCK = /<!-- ia-core:start[\s\S]*?<!-- ia-core:end -->[ \t]*(?:\r?\n)?/;
function instructionTargets(adapters: Adapter[]): string[] { return [...new Set(adapters.map((adapter) => LAYOUT[adapter].instructions))]; }
function instructionsBlock(target: string): string {
  return `${BLOCK_START}\n${readFileSync(join(coreRoot(), TEMPLATES, target), 'utf8').trim()}\n${BLOCK_END}\n`;
}
/** Writes (or, with write false, only lists) the instruction files whose IA-Core block is missing or out of date. */
export function mergeInstructions(root: string, adapters: Adapter[], write: boolean): string[] {
  const changed: string[] = [];
  for (const target of instructionTargets(adapters)) {
    const path = join(root, target);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const block = instructionsBlock(target);
    const next = current === null || !current.trim() ? block : BLOCK.test(current) ? current.replace(BLOCK, block) : `${block}\n${current}`;
    if (next === current) continue;
    changed.push(target);
    if (write) writeFileSync(path, next, 'utf8');
  }
  return changed;
}
type ManifestEntry = { path: string; sha256: string };
type Manifest = { schemaVersion?: number; coreVersion?: string; adapters?: string[]; files?: Array<ManifestEntry | string> };

// ---------------------------------------------------------------- helpers

function coreRoot(): string { return resolve(dirname(fileURLToPath(import.meta.url)), '..'); }
function stamp(): string { return new Date().toISOString(); }
function hash(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function relativeTo(root: string, path: string): string { return slash(path.slice(root.length + 1)); }
function writeJson(path: string, value: unknown, flag?: 'wx'): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, flag ? { encoding: 'utf8', flag } : 'utf8');
}

function git(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return { ok: !result.error && result.status === 0, stdout: (result.stdout ?? '').trim() };
}
export function gitInfo(root: string): { gitRoot: string | null; iaCoreIgnored: boolean } {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { gitRoot: null, iaCoreIgnored: false };
  // Probe a file inside the directory: matches `.ia-core`, `.ia-core/`, `/.ia-core` and `.ia-core/**` patterns even before the folder exists.
  return { gitRoot: top.stdout, iaCoreIgnored: git(root, ['check-ignore', '-q', '.ia-core/issues/record.md']).ok };
}

export function adaptersFrom(value: string | undefined): Adapter[] {
  if (!value) return ['claude'];
  const requested = value.split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (requested.includes('all')) return [...ADAPTERS];
  const invalid = requested.filter((name) => !ADAPTERS.includes(name as Adapter));
  if (!requested.length || invalid.length) throw new Error(`Unknown adapter(s): ${invalid.join(', ') || value}. Available: ${ADAPTERS.join(', ')}, all`);
  return [...new Set(requested as Adapter[])];
}

// ---------------------------------------------------------------- managed files

/** Agents the project created in the studio: `.ia-core/agents/<name>.md` files that are not one of the six IA-Core agents. */
export function customAgentNames(root: string | undefined): string[] {
  if (!root) return [];
  const dir = join(root, '.ia-core', 'agents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -3))
    .filter((name) => !AGENT_NAMES.includes(name) && /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(name)).sort();
}

export function managedTemplates(adapters: Adapter[], root?: string): ManagedFile[] {
  const files: ManagedFile[] = [];
  const push = (file: ManagedFile) => { if (!files.some((existing) => existing.target === slash(file.target))) files.push({ ...file, target: slash(file.target) }); };
  if (adapters.length) push({ ...VENDORED_RUNTIME, adapter: adapters[0] });
  if (adapters.length && root) {
    // A flow with a problem keeps its last limits file, like its SKILL.md: the pipeline runs on the last good rendering.
    const selected = selectedFlow(coreRoot(), root);
    if (selected.limits || (selected.problem && existsSync(join(root, FLOW_LIMITS.target)))) push({ ...FLOW_LIMITS, adapter: adapters[0] });
  }
  if (adapters.length) push({ ...PROJECT_README, adapter: adapters[0] });
  const agents = [...AGENT_NAMES, ...customAgentNames(root)];
  for (const adapter of adapters) {
    const layout = LAYOUT[adapter];
    for (const name of agents) push({ source: join(TEMPLATES, '.claude', 'agents', `${name}.md`), target: layout.agent(name), adapter });
    const skillRoot = join(layout.skills, 'ia-core-issue');
    for (const file of SKILL_FILES) push({ source: join(TEMPLATES, '.claude', 'skills', 'ia-core-issue', file), target: join(skillRoot, file), adapter });
  }
  return files;
}

/** Model tiers from the project's ia-core.json merged over the defaults; invalid or missing values fall back. */
export function projectModels(root: string): Models {
  const models: Models = JSON.parse(JSON.stringify(DEFAULT_MODELS)) as Models;
  const path = join(root, 'ia-core.json');
  if (!existsSync(path)) return models;
  try {
    const configured = readJson<{ models?: unknown }>(path).models;
    if (!isRecord(configured)) return models;
    for (const adapter of ADAPTERS) {
      const tiers = configured[adapter];
      if (!isRecord(tiers)) continue;
      for (const tier of TIERS) if (typeof tiers[tier] === 'string') models[adapter][tier] = tiers[tier].trim();
    }
  } catch { /* unreadable ia-core.json: defaults */ }
  return models;
}

// ---------------------------------------------------------------- skills of an agent

/** Adapters installed in a project (from its manifest), or Claude Code when it has none yet. */
export function projectAdapters(root: string): Adapter[] { try { return readManifest(root)?.adapters ?? ['claude']; } catch { return ['claude']; } }
/** The project folders a skill must be in for every installed tool to see it. */
export function skillDirs(adapters: Adapter[]): string[] { return [...new Set(adapters.map((adapter) => LAYOUT[adapter].skills))]; }
export const SKILL_RULE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Skills an agent file lists (`skills: a, b`). */
export function agentSkillNames(frontmatter: string): string[] {
  return (frontmatter.match(/^skills:\s*(.*)$/m)?.[1] ?? '').split(',').map((skill) => skill.trim()).filter(Boolean);
}
/** The `description` of a SKILL.md, on one line (also a folded `>` / `|` block). */
export function skillDescription(source: string): string {
  const front = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  const lines = front.split(/\r?\n/);
  const at = lines.findIndex((line) => /^description:/.test(line));
  if (at < 0) return '';
  let value = lines[at].replace(/^description:\s*/, '');
  if (/^[>|][-+]?\s*$/.test(value)) { value = ''; for (const line of lines.slice(at + 1)) { if (!/^\s+\S/.test(line)) break; value += ` ${line.trim()}`; } }
  return value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\s+/g, ' ');
}
/** Skills the agent lists that are missing from a project folder some installed tool reads. */
export function missingSkills(root: string, skills: string[], adapters = projectAdapters(root)): string[] {
  return skills.filter((skill) => skillDirs(adapters).some((dir) => !existsSync(join(root, dir, skill, 'SKILL.md'))));
}
/**
 * The "Skills" section appended to an agent's prompt: the skills this tool can open, read on demand (a skill's text costs tokens
 * only when the task needs it). A listed skill that is not in the project is left out — the agent works with what it has.
 */
function skillsSection(root: string, adapter: Adapter, skills: string[]): string {
  const lines: string[] = [];
  for (const skill of skills) {
    const path = join(LAYOUT[adapter].skills, skill, 'SKILL.md');
    if (!existsSync(join(root, path))) continue;
    const description = skillDescription(readFileSync(join(root, path), 'utf8'));
    lines.push(`- \`${skill}\`${description ? ` — ${description.length > 160 ? `${description.slice(0, 157)}…` : description}` : ''} → \`${slash(path)}\``);
  }
  return lines.length ? `\n\n## Skills\nWhen the task matches one of these skills, read its SKILL.md first and follow it; otherwise do not open it.\n${lines.join('\n')}` : '';
}

/** Appended to every agent's prompt (IA-Core's, overrides, studio agents; every tool): read the project memory, leave notes. */
function memorySection(root: string): string {
  if (projectConfig(root).memory.maxNotes <= 0) return '';
  return `\n\n## Project memory\nIf \`${MEMORY_FILE}\` exists, read it before you start: notes earlier issues left. To leave one, add up to two lines \`Memory: <fact>\` to your run file — only a fact not visible in the code or the record that would have saved you a step (a command quirk, a convention you got wrong). Usually none; never secrets.`;
}

function agentContent(core: string, root: string, adapter: Adapter, name: string, models: Models): string {
  const override = join(root, '.ia-core', 'agents', `${name}.md`);
  const fallback = join(core, TEMPLATES, '.claude', 'agents', `${name}.md`);
  if (!existsSync(override) && !existsSync(fallback)) throw new Error(`Agent ${name} not found: no .ia-core/agents/${name}.md`);
  const source = readFileSync(existsSync(override) ? override : fallback, 'utf8');
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
  if (!match) throw new Error(`Invalid agent template frontmatter: ${name}`);
  const tier = match[1].match(/^model:\s*\{\{(\w+)\}\}\s*$/m)?.[1];
  if (!tier || !TIERS.includes(tier as Tier)) throw new Error(`Agent template ${name} must declare model: {{strong|medium|cheap}}`);
  // A studio agent may pin a concrete model per tool (`model-claude:`, `model-codex:`, `model-antigravity:`); otherwise the tier decides.
  const pinned = match[1].match(new RegExp(`^model-${adapter}:\\s*(\\S+)\\s*$`, 'm'))?.[1];
  const model = pinned ?? models[adapter][tier as Tier];
  const effort = match[1].match(/^effort:\s*(\w+)\s*$/m)?.[1];
  const skills = skillsSection(root, adapter, agentSkillNames(match[1])) + memorySection(root);
  // Claude Code: 'effort' (if the override set it) passes through in the frontmatter; only the model is resolved. The skills line
  // is dropped: Claude Code's own `skills:` field would preload every skill's full text; the prompt lists them for on-demand reading.
  // `portrait:` is the Studio's (who draws the agent in the live view), never the tool's.
  if (adapter === 'claude') {
    const front = match[1].replace(/^(?:model-(?:claude|codex|antigravity)|skills|portrait):.*(?:\r?\n|$)/gm, '').replace(/^model:\s*\{\{\w+\}\}\s*$/m, `model: ${model || 'inherit'}`).replace(/\s+$/, '');
    return skills ? `---\n${front}\n---\n\n${match[2].trim()}${skills}\n` : source.replace(match[1], front);
  }
  const description = match[1].match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? `IA-Core ${name} role`;
  const body = `${match[2].trim()}${skills}`;
  if (adapter === 'antigravity') {
    // Antigravity custom agent: Markdown with frontmatter; subagent only, never offered as the main agent.
    const tools = (match[1].match(/^tools:\s*(.*)$/m)?.[1] ?? '').split(',').map((tool) => tool.trim()).filter(Boolean).flatMap((tool) => {
      if (!ANTIGRAVITY_TOOLS[tool]) throw new Error(`Agent template ${name}: no Antigravity tool for "${tool}"`);
      return ANTIGRAVITY_TOOLS[tool];
    });
    const lines = ['---', `name: ${name}`, `description: ${JSON.stringify(description)}`, 'tools:', ...tools.map((tool) => `  - ${tool}`), 'subagent: true', 'mainAgent: false', `model: ${model || 'inherit'}`, '---', '', body, ''];
    return lines.join('\n');
  }
  // Codex custom agent: required name/description/developer_instructions; optional model and model_reasoning_effort.
  return `name = ${JSON.stringify(name.replaceAll('-', '_'))}\ndescription = ${JSON.stringify(description)}\n${model ? `model = ${JSON.stringify(model)}\n` : ''}${effort ? `model_reasoning_effort = ${JSON.stringify(effort)}\n` : ''}developer_instructions = ${JSON.stringify(body)}\n`;
}

/** The flow named in ia-core.json (`flow`), or the default. */
export function selectedFlowName(root: string): string {
  const config = join(root, 'ia-core.json');
  if (existsSync(config)) { try { const f = (readJson<{ flow?: unknown }>(config)).flow; if (typeof f === 'string' && f.trim()) return f.trim(); } catch { /* unreadable: default */ } }
  return 'default';
}

/** Prompt length and editing rights of every agent the project can use (the six IA-Core agents, their overrides, and studio agents). */
export function agentFacts(core: string, root: string): AgentFacts {
  const facts: AgentFacts = {};
  for (const name of [...AGENT_NAMES, ...customAgentNames(root)]) {
    const override = join(root, '.ia-core', 'agents', `${name}.md`);
    const path = existsSync(override) ? override : join(core, TEMPLATES, '.claude', 'agents', `${name}.md`);
    if (!existsSync(path)) continue;
    const source = readFileSync(path, 'utf8');
    const body = source.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n([\s\S]*)$/)?.[1] ?? source;
    const front = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
    const tools = front.match(/^tools:\s*(.*)$/m)?.[1] ?? '';
    facts[name] = { promptChars: body.trim().length, packaged: !existsSync(override), edits: /\bEdit\b/.test(tools), missingSkills: missingSkills(root, agentSkillNames(front)) };
  }
  return facts;
}

/**
 * The project's selected flow and what it renders to: the SKILL.md /ia-core-issue follows and, for an open flow, its step limits.
 * The default uses the curated template; an open flow from the studio is generated from its graph.
 * A flow someone built is never swapped for another: when the selected flow is missing or no longer valid (a newer IA-Core may
 * check more), `problem` says so and the flow's files keep their last rendering until a human fixes it in the studio.
 */
export type SelectedFlow = { skill?: string; limits?: string; problem?: string };
function selectedFlow(core: string, root: string): SelectedFlow {
  const templatePath = join(core, 'templates', 'flows', 'skill.template.md');
  if (!existsSync(templatePath)) return {}; // flows not shipped (older install): fall back to the static SKILL.md
  const name = selectedFlowName(root);
  let flowPath = join(core, 'templates', 'flows', 'default.json');
  if (name !== 'default') {
    flowPath = join(root, '.ia-core', 'flows', `${name}.json`);
    if (!existsSync(flowPath)) return { problem: `the selected flow "${name}" is missing (.ia-core/flows/${name}.json)${flowHistory(root, name).length ? ' — restore it in ia-core studio (Histórico)' : ''}` };
  }
  if (!existsSync(flowPath)) return {};
  let flow: Flow;
  try { flow = loadFlow(flowPath); } catch (error) { return { problem: `the selected flow "${name}" is not valid JSON: ${(error as Error).message}` }; }
  if (!isGraphFlow(flow)) return { skill: renderSkill(flow, readFileSync(templatePath, 'utf8')) };
  const errors = validateFlow(flow, agentFacts(core, root)).filter((issue) => issue.level === 'error');
  if (errors.length) return { problem: `the selected flow "${name}" has errors — fix them in ia-core studio:\n${errors.map((issue) => `  - ${issue.message}`).join('\n')}` };
  return {
    skill: renderGraphSkill(flow, readFileSync(join(core, 'templates', 'flows', 'graph.template.md'), 'utf8')),
    limits: `${JSON.stringify({ flow: name, steps: flowLimits(flow) }, null, 2)}\n`,
  };
}
/** The selected flow's problem, if any (missing, broken JSON, errors). */
export function flowProblem(root: string): string | undefined { return selectedFlow(coreRoot(), root).problem; }

function renderManaged(core: string, root: string, file: ManagedFile, models: Models, flow: SelectedFlow): string {
  const flowFile = file.source === FLOW_LIMITS.source || slash(file.source).endsWith('/ia-core-issue/SKILL.md');
  if (flowFile && flow.problem) {
    // Keep the last rendering of the human's flow rather than run another pipeline; with none on disk there is nothing to run.
    const current = join(root, file.target);
    if (existsSync(current)) return readFileSync(current, 'utf8');
    throw new Error(flow.problem);
  }
  if (file.source === FLOW_LIMITS.source) return flow.limits ?? '';
  if (slash(file.source).includes('/.claude/agents/')) return agentContent(core, root, file.adapter, basename(file.source, '.md'), models);
  if (flow.skill !== undefined && slash(file.source).endsWith('/ia-core-issue/SKILL.md')) return flow.skill;
  const path = join(core, file.source);
  if (!existsSync(path)) throw new Error(`IA-Core template is missing: ${path}`);
  return readFileSync(path, 'utf8');
}

function readManifest(root: string): { path: string; manifest: Manifest; files: ManifestEntry[]; adapters: Adapter[] } | null {
  const path = join(root, '.ia-core', 'managed-files.json');
  if (!existsSync(path)) return null;
  const manifest = readJson<Manifest>(path);
  if (!Array.isArray(manifest.files)) throw new Error(`Invalid managed-files manifest: ${path}`);
  const files = manifest.files.map((entry) => {
    if (typeof entry === 'string') return { path: slash(entry), sha256: '' };
    if (isRecord(entry) && typeof entry.path === 'string') return { path: slash(entry.path), sha256: typeof entry.sha256 === 'string' ? entry.sha256 : '' };
    throw new Error(`Invalid managed file entry in ${path}`);
  });
  // Adapters dropped by a newer IA-Core (e.g. opencode) are ignored; their files are then "no longer shipped" and update removes them with a backup.
  const recorded = Array.isArray(manifest.adapters) ? manifest.adapters.filter((name): name is string => typeof name === 'string') : [];
  const supported = recorded.filter((name) => ADAPTERS.includes(name as Adapter)) as Adapter[];
  const dropped = recorded.filter((name) => !ADAPTERS.includes(name as Adapter));
  if (dropped.length) console.error(`Ignoring adapters no longer supported by IA-Core ${RUNTIME_VERSION}: ${dropped.join(', ')}`);
  const adapters = supported.length ? [...new Set(supported)] : ['claude' as Adapter];
  return { path, manifest, files, adapters };
}

const CLAUDE_HOOKS: Array<{ event: string; matcher?: string }> = [
  { event: 'SessionStart' },
  { event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Agent|Task|Read|Grep|Glob|Skill' },
  { event: 'SubagentStop', matcher: '^ia-' },
  { event: 'Stop' },
];
const VENDORED_PATH = slash(VENDORED_RUNTIME.target);
// Fail open when the vendored runtime is absent — e.g. a branch that predates it, or a fresh checkout before `update`.
// `.claude/settings.json` is local and branch-independent, so without this the hook would crash (MODULE_NOT_FOUND) on
// every event in such a branch. Load the runtime only if the file exists, else exit 0. Mirrors the git commit-msg hook.
const HOOK_GUARD = "const f=process.argv[1];if(!require('fs').existsSync(f))process.exit(0);import(require('url').pathToFileURL(f).href)";
// Exec form (command + args): no shell in between, so the same entry works on Windows, macOS and Linux.
function hookEntry(matcher?: string): Record<string, unknown> {
  return { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: 'node', args: ['-e', HOOK_GUARD, `\${CLAUDE_PROJECT_DIR}/${VENDORED_PATH}`, 'hook'] }] };
}
/**
 * Adds the IA-Core hooks to .claude/settings.json and keeps everything else in the file, including other tools' hooks.
 * `current` = nothing to do · `updated` = written (or would be, when `write` is false) · `invalid` = the file is not a JSON object and was left alone.
 */
export function mergeClaudeSettings(root: string, write: boolean): 'current' | 'updated' | 'invalid' {
  const path = join(root, '.claude', 'settings.json');
  let settings: Record<string, unknown> = {};
  if (existsSync(path)) {
    try { const parsed = readJson<unknown>(path); if (!isRecord(parsed)) return 'invalid'; settings = parsed; } catch { return 'invalid'; }
  }
  if (settings.hooks !== undefined && !isRecord(settings.hooks)) return 'invalid';
  const hooks: Record<string, unknown> = { ...(settings.hooks as Record<string, unknown> | undefined) };
  for (const { event, matcher } of CLAUDE_HOOKS) {
    const existing = Array.isArray(hooks[event]) ? hooks[event] as unknown[] : [];
    hooks[event] = [...existing.filter((entry) => !JSON.stringify(entry ?? null).includes(VENDORED_PATH)), hookEntry(matcher)];
  }
  const next = { ...settings, hooks };
  if (JSON.stringify(next) === JSON.stringify(settings)) return 'current';
  if (write) writeJson(path, next);
  return 'updated';
}
/**
 * Antigravity workspace hooks (`.agents/hooks.json`, official hooks page): a map of hook names to events. The command runs
 * through cmd.exe or sh, from a directory the docs do not state (observed: `.agents/`), so it walks up to the runtime and
 * answers `{}` (no decision: allow) when there is none — a branch that predates it, or a fresh checkout before `update`.
 */
const AG_HOOK_COMMAND = "node -e \"const p=require('path'),fs=require('fs');let d=process.cwd(),f='';for(;;){const c=p.join(d,'.ia-core','bin','ia-core.mjs');if(fs.existsSync(c)){f=c;break}const u=p.dirname(d);if(u===d)break;d=u}if(!f){process.stdout.write('{}');process.exit(0)}process.argv=[process.argv[0],f,'hook'];import(require('url').pathToFileURL(f).href)\"";
/** Current tool names and the retired ones older custom agents still use (matchers compare names verbatim). */
const AG_HOOK_TOOLS = 'read_file|write_file|edit_file|run_command|invoke_subagent|view_file|write_to_file|replace_file_content|multi_replace_file_content|grep_search|find_by_name';
const AG_HOOK_NAME = 'ia-core';
function antigravityHooks(): Record<string, unknown> {
  const handler = (timeout: number): Record<string, unknown> => ({ type: 'command', command: AG_HOOK_COMMAND, timeout });
  return { SessionStart: [handler(10)], PreToolUse: [{ matcher: AG_HOOK_TOOLS, hooks: [handler(10)] }], Stop: [handler(30)] };
}
/** Adds the IA-Core entry to .agents/hooks.json and keeps every other hook in the file. Same answers as mergeClaudeSettings. */
export function mergeAntigravityHooks(root: string, write: boolean): 'current' | 'updated' | 'invalid' {
  const path = join(root, '.agents', 'hooks.json');
  let hooks: Record<string, unknown> = {};
  if (existsSync(path)) {
    try { const parsed = readJson<unknown>(path); if (!isRecord(parsed)) return 'invalid'; hooks = parsed; } catch { return 'invalid'; }
  }
  const next = { ...hooks, [AG_HOOK_NAME]: antigravityHooks() };
  if (JSON.stringify(next) === JSON.stringify(hooks)) return 'current';
  if (write) writeJson(path, next);
  return 'updated';
}
/** Per-clone and per-tool setup that is not a managed file: Claude Code hooks, the git commit hook, the local-state ignore file. */
const LOCAL_STATE = ['bypass.json', 'updates/', 'runs/.live.json', 'runs/*/events.jsonl', 'runs/*/.warned.json'];
/**
 * Returns true when something a running session loads only at start changed: the Claude Code hooks or the IA-Core block
 * of CLAUDE.md / AGENTS.md. Also writes the project memory file once (it is the project's, never managed).
 */
function installGovernance(root: string, adapters: Adapter[]): boolean {
  // Local state: a bypass belongs to one person, and update logs and backups differ on every machine.
  const ignore = join(root, '.ia-core', '.gitignore');
  const current = (existsSync(ignore) ? readFileSync(ignore, 'utf8') : '# Local state, never versioned.\n').replace(/^\.obsidian\/workspace\*\.json\r?\n/m, '');
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  const absent = LOCAL_STATE.filter((entry) => !lines.includes(entry));
  const next = absent.length ? `${current.replace(/\s*$/, '')}\n${absent.join('\n')}\n` : current;
  if (!existsSync(ignore) || next !== readFileSync(ignore, 'utf8')) { mkdirSync(dirname(ignore), { recursive: true }); writeFileSync(ignore, next, 'utf8'); }
  removeObsidianSeed(root);
  const memory = join(root, MEMORY_FILE);
  if (projectConfig(root).memory.maxNotes > 0 && !existsSync(memory)) { mkdirSync(dirname(memory), { recursive: true }); writeFileSync(memory, MEMORY_TEMPLATE, 'utf8'); }
  const instructions = mergeInstructions(root, adapters, true);
  if (instructions.length) console.log(`IA-Core instructions written in ${instructions.join(', ')} (a marked block; the rest of the file is yours)`);
  let hooksInstalled = false;
  if (adapters.includes('claude')) {
    const state = mergeClaudeSettings(root, true);
    hooksInstalled = state === 'updated';
    if (state === 'updated') console.log('Claude Code hooks installed in .claude/settings.json (enforcement guard, usage recording, session resume, live view).');
    if (state === 'invalid') console.error('WARNING: .claude/settings.json is not a valid JSON object; IA-Core hooks were not installed. Fix the file and run "update".');
  }
  if (adapters.includes('antigravity')) {
    const state = mergeAntigravityHooks(root, true);
    hooksInstalled = hooksInstalled || state === 'updated';
    if (state === 'updated') console.log('Antigravity hooks installed in .agents/hooks.json (enforcement guard, usage recording, session resume, live view).');
    if (state === 'invalid') console.error('WARNING: .agents/hooks.json is not a valid JSON object; IA-Core hooks were not installed. Fix the file and run "update".');
  }
  const hook = installGitHook(root);
  if (hook.status === 'installed') console.log(`Git commit-msg hook installed: ${slash(hook.file ?? '')}`);
  if (hook.status === 'foreign' || hook.status === 'hooks-path') console.error(`Git commit-msg hook not installed (${slash(hook.file ?? '')} belongs to another tool). Add this line to it: node ${VENDORED_PATH} commit-msg "$1"`);
  return hooksInstalled || instructions.length > 0;
}

function detectCommands(root: string): Record<string, string> {
  const commands: Record<string, string> = { test: '', lint: '', typecheck: '', build: '' };
  const packagePath = join(root, 'package.json');
  if (!existsSync(packagePath)) return commands;
  try {
    const scripts = readJson<{ scripts?: Record<string, unknown> }>(packagePath).scripts ?? {};
    const pick = (...names: string[]) => names.find((name) => typeof scripts[name] === 'string');
    if (pick('test')) commands.test = 'npm test';
    const lint = pick('lint'); if (lint) commands.lint = `npm run ${lint}`;
    const typecheck = pick('typecheck', 'type-check', 'check-types', 'tsc'); if (typecheck) commands.typecheck = `npm run ${typecheck}`;
    if (pick('build')) commands.build = 'npm run build';
  } catch { /* unreadable package.json: leave commands empty for the human to fill */ }
  return commands;
}

// ---------------------------------------------------------------- init

export function initializeWorkspace(targetArg = '.', adapterArg?: string): number {
  const root = resolve(targetArg);
  const created = !existsSync(root);
  if (created) mkdirSync(root, { recursive: true });
  const core = coreRoot();
  const adapters = adaptersFrom(adapterArg);
  const { gitRoot, iaCoreIgnored } = gitInfo(root);
  const models = projectModels(root); // defaults unless an ia-core.json already exists

  const writes: Array<[string, string]> = [
    [join(root, 'ia-core.json'), `${JSON.stringify({ name: basename(root), version: '0.1.0', coreVersion: RUNTIME_VERSION, description: 'Project running the IA-Core issue pipeline.', commands: detectCommands(root), models, api: { openapi: 'openapi.yaml' }, git: { commitPerTask: false }, flow: 'default', ...DEFAULT_GOVERNANCE }, null, 2)}\n`],
    [join(root, '.ia-core', 'config.json'), `${JSON.stringify({ coreVersion: RUNTIME_VERSION, issuesDirectory: '.ia-core/issues' }, null, 2)}\n`],
    [join(root, '.ia-core', 'issues', '.gitkeep'), ''],
  ];
  const managed = managedTemplates(adapters, root);
  const flow = selectedFlow(core, root);
  for (const file of managed) writes.push([join(root, file.target), renderManaged(core, root, file, models, flow)]);
  const managedTargets = new Set(managed.map((file) => file.target));

  const installed: string[] = [];
  for (const [path, content] of writes) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) { console.error(`Skipped existing file: ${relativeTo(root, path)}`); continue; }
    writeFileSync(path, content, { encoding: 'utf8', flag: 'wx' });
    const relative = relativeTo(root, path);
    if (managedTargets.has(relative)) installed.push(relative);
  }
  const manifestPath = join(root, '.ia-core', 'managed-files.json');
  if (!existsSync(manifestPath)) {
    const files = installed.map((path) => ({ path, sha256: hash(readFileSync(join(root, path), 'utf8')) }));
    writeJson(manifestPath, { schemaVersion: 2, coreVersion: RUNTIME_VERSION, adapters, files }, 'wx');
  }
  installGovernance(root, adapters);

  if (created) console.log(`Created project directory: ${root}`);
  console.log(`Installed IA-Core ${RUNTIME_VERSION} in ${root} (adapters: ${adapters.join(', ')})`);
  console.log(gitRoot ? `Git repository: ${gitRoot}` : 'No git repository detected; the pipeline runs without branches.');
  if (iaCoreIgnored) console.error('WARNING: .ia-core is ignored by git. Remove it from .gitignore so issue records are versioned.');
  console.log('Next: review ia-core.json (commands, models per tier, enforcement, budget), then run the issue skill in your coding tool.');
  return EXIT.ok;
}

// ---------------------------------------------------------------- update

export function updateWorkspace(targetArg = '.', adapterArg?: string): number { return applyUpdate(targetArg, adapterArg).code; }

/** `reload` = files a running coding-tool session has already loaded (skill, agents, instructions, hooks) changed. */
function applyUpdate(targetArg = '.', adapterArg?: string): { code: number; reload: boolean } {
  const root = resolve(targetArg);
  const core = coreRoot();
  const found = readManifest(root);
  if (!found) { console.error(`IA-Core is not installed in ${root} (no .ia-core/managed-files.json). Run "init" first.`); return { code: EXIT.error, reload: false }; }
  if (newer(found.manifest.coreVersion, RUNTIME_VERSION)) {
    // Another machine already updated this project with a newer IA-Core: never write older files over it.
    console.error(`This project was updated with IA-Core ${found.manifest.coreVersion}, newer than this CLI (${RUNTIME_VERSION}). Update the CLI first: ${cliUpdateCommand()}`);
    return { code: EXIT.error, reload: false };
  }

  let adapters = found.adapters;
  if (adapterArg) adapters = [...new Set([...adapters, ...adaptersFrom(adapterArg)])];
  const models = projectModels(root);
  // The human's flows are theirs: freeze 0.5.0 clones (drawn from whatever default is installed) and bring a selected flow
  // that went missing back from its history, before anything is rendered from them.
  const frozen = freezeLegacyFlows(root, RUNTIME_VERSION, loadFlow(join(core, 'templates', 'flows', 'default.json')));
  if (frozen.length) console.log(`IA-Core: 0.5.0 flow(s) frozen as open flows, so the default no longer changes them: ${frozen.join(', ')} (previous version in .ia-core/flows/.history)`);
  const selectedName = selectedFlowName(root);
  if (selectedName !== 'default' && !existsSync(join(root, '.ia-core', 'flows', `${selectedName}.json`)) && flowHistory(root, selectedName).length) {
    restoreFlow(root, selectedName);
    console.log(`IA-Core: the selected flow "${selectedName}" was missing; restored its latest version from .ia-core/flows/.history.`);
  }
  const flow = selectedFlow(core, root);
  if (flow.problem) console.log(`IA-Core: WARNING — ${flow.problem}\n  The pipeline keeps the last SKILL.md generated from it until this is fixed.`);
  const templates = managedTemplates(adapters, root);
  const byTarget = new Map(templates.map((file) => [file.target, file]));
  // Up to 0.9 CLAUDE.md / AGENTS.md were managed whole; they now hold a marked block (installGovernance writes it).
  const instructionFiles = new Set(Object.values(LAYOUT).map((layout) => layout.instructions));
  const wholeInstructions = found.files.filter((file) => instructionFiles.has(file.path));
  const managedPaths = found.files.map((file) => file.path).filter((path) => !instructionFiles.has(path));
  for (const file of templates) if (!managedPaths.includes(file.target) && (!existsSync(join(root, file.target)) || file.target === PROJECT_README.target)) managedPaths.push(file.target);

  const updateId = stamp().replace(/[:.]/g, '-');
  const backupRoot = join(root, '.ia-core', 'updates', 'backups', updateId);
  const backup = (relative: string): void => {
    const target = join(backupRoot, relative);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, relative), target);
    backups.push(relativeTo(root, target));
  };
  const changed: string[] = []; const unchanged: string[] = []; const removed: string[] = []; const backups: string[] = [];
  const records: ManifestEntry[] = [];
  for (const entry of wholeInstructions) {
    const path = join(root, entry.path);
    if (!existsSync(path) || BLOCK.test(readFileSync(path, 'utf8'))) continue;
    // The file is IA-Core's old text (edited or not): back it up and start it over as the block alone.
    backup(entry.path); rmSync(path);
    if (hash(readFileSync(join(backupRoot, entry.path), 'utf8')) !== entry.sha256) console.log(`IA-Core: ${entry.path} had edits; IA-Core's part is now a marked block. Your previous version is in the backup — copy your lines back outside the block.`);
  }
  for (const relative of managedPaths) {
    const template = byTarget.get(relative);
    const destination = join(root, relative);
    if (!template) {
      // Managed in an earlier IA-Core version, no longer shipped: back up, remove, and drop directories left empty.
      if (existsSync(destination)) {
        backup(relative); rmSync(destination);
        for (let dir = dirname(destination); dir.length > root.length && readdirSync(dir).length === 0; dir = dirname(dir)) rmSync(dir, { recursive: true });
      }
      removed.push(relative);
      continue;
    }
    const content = renderManaged(core, root, template, models, flow);
    const digest = hash(content);
    if (existsSync(destination) && hash(readFileSync(destination, 'utf8')) === digest) unchanged.push(relative);
    else {
      if (existsSync(destination)) backup(relative);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, content, 'utf8');
      changed.push(relative);
    }
    records.push({ path: relative, sha256: digest });
  }

  const configPath = join(root, '.ia-core', 'config.json');
  const config = existsSync(configPath) ? readJson<Record<string, unknown>>(configPath) : {};
  delete config.coreSource; // 0.2 recorded this machine's checkout path; the CLI is now found on PATH
  writeJson(configPath, { ...config, coreVersion: RUNTIME_VERSION, issuesDirectory: config.issuesDirectory ?? '.ia-core/issues' });
  mkdirSync(join(root, '.ia-core', 'issues'), { recursive: true });

  const projectManifest = join(root, 'ia-core.json');
  if (existsSync(projectManifest)) {
    const project = readJson<Record<string, unknown>>(projectManifest);
    project.coreVersion = RUNTIME_VERSION;
    if (!isRecord(project.commands)) project.commands = detectCommands(root);
    if (!isRecord(project.models)) project.models = models;
    if (!isRecord(project.api)) project.api = { openapi: 'openapi.yaml' };
    if (!isRecord(project.git)) project.git = { commitPerTask: false };
    for (const [key, value] of Object.entries(DEFAULT_GOVERNANCE)) if (!isRecord(project[key])) project[key] = value;
    delete project.components;
    // Settings added later inside an existing block: add the key, never change a value the project chose.
    const budget = project.budget as Record<string, unknown>;
    for (const [key, value] of Object.entries(DEFAULT_GOVERNANCE.budget)) if (budget[key] === undefined) budget[key] = value;
    writeJson(projectManifest, project);
  }
  const hooksInstalled = installGovernance(root, adapters);

  // No timestamp: two developers updating to the same version must produce the same file.
  writeJson(found.path, { schemaVersion: 2, coreVersion: RUNTIME_VERSION, adapters, files: records });
  writeJson(join(root, '.ia-core', 'updates', `${updateId}.json`), { updateId, source: slash(core), previousCoreVersion: found.manifest.coreVersion ?? null, coreVersion: RUNTIME_VERSION, changed, unchanged, removed, backups }, 'wx');

  console.log(`Updated IA-Core ${found.manifest.coreVersion ?? 'unknown'} -> ${RUNTIME_VERSION} in ${root}`);
  console.log(changed.length ? `Updated: ${changed.join(', ')}` : 'All managed files were already current.');
  if (removed.length) console.log(`Removed (no longer shipped): ${removed.join(', ')}`);
  if (backups.length) console.log(`Previous versions saved under .ia-core/updates/backups/${updateId}/`);
  console.log('Project source, issue records and ia-core.json settings were preserved.');
  // The Obsidian notes (removed in 0.10.0) were never loaded by a coding-tool session: taking them out asks for no restart.
  const sessionFile = (path: string): boolean => !['.ia-core/IA-Core.md', '.ia-core/IA-Core.base', PROJECT_README.target].includes(path);
  return { code: EXIT.ok, reload: changed.some(sessionFile) || removed.some(sessionFile) || hooksInstalled };
}

// ---------------------------------------------------------------- self-update (npm)

function realPath(path: string): string { try { return realpathSync(path); } catch { return path; } }
/** True when version `a` is higher than `b` (major.minor.patch; anything unreadable counts as 0). */
export function newer(a: string | undefined | null, b: string): boolean {
  const parts = (version: string): number[] => version.split('.').slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a ?? ''), parts(b)];
  for (let index = 0; index < 3; index += 1) if ((left[index] ?? 0) !== (right[index] ?? 0)) return (left[index] ?? 0) > (right[index] ?? 0);
  return false;
}
function corePackage(): { name: string; version: string } {
  const fallback = { name: 'ia-core', version: RUNTIME_VERSION };
  try {
    const data = readJson<{ name?: unknown; version?: unknown }>(join(coreRoot(), 'package.json'));
    const name = typeof data.name === 'string' && /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(data.name) ? data.name : fallback.name;
    return { name, version: typeof data.version === 'string' ? data.version : fallback.version };
  } catch { return fallback; }
}
/** The folder that holds this package when it was installed by npm; null when running from a source checkout. */
function packageModules(): string | null {
  let modules = dirname(realPath(coreRoot()));
  if (basename(modules).startsWith('@')) modules = dirname(modules);
  return basename(modules) === 'node_modules' ? modules : null;
}
function npm(args: string[], cwd: string | undefined, timeout: number): { ok: boolean; stdout: string } {
  // npm is a .cmd shim on Windows, which Node only runs through a shell. Arguments are fixed words and this package's own validated name.
  const result = spawnSync('npm', args, { cwd, encoding: 'utf8', windowsHide: true, timeout, shell: process.platform === 'win32' });
  return { ok: !result.error && result.status === 0, stdout: (result.stdout ?? '').trim() };
}
/** How a person updates this CLI by hand. */
function cliUpdateCommand(): string { return packageModules() ? `npm install -g ${corePackage().name}@latest` : 'git pull && npm run build (in the IA-Core checkout)'; }
/** How a person runs this CLI. */
function cliCommand(): string { return packageModules() ? 'ia-core' : `node "${slash(join(coreRoot(), 'dist', 'cli.js'))}"`; }

const HOUR = 3600 * 1000;
/** Latest version on the npm registry, asked at most once a day (once an hour after a lookup that failed). */
function latestPublished(name: string): string | null {
  const cache = join(homedir(), '.ia-core', 'update-check.json');
  try {
    const saved = readJson<{ name?: string; checkedAt?: number; latest?: string | null }>(cache);
    if (saved.name === name && typeof saved.checkedAt === 'number' && Date.now() - saved.checkedAt < (saved.latest ? 24 * HOUR : HOUR)) return saved.latest ?? null;
  } catch { /* no cache yet */ }
  const view = npm(['view', name, 'version'], undefined, 20000);
  const latest = view.ok && /^\d+\.\d+\.\d+/.test(view.stdout) ? view.stdout.split(/\s+/)[0] : null;
  try { writeJson(cache, { name, checkedAt: Date.now(), latest }); } catch { /* cannot write the cache: ask again next time */ }
  return latest;
}
/**
 * Updates the installed CLI through npm when the registry — or the project, updated by a teammate — has a newer version,
 * then hands over to the new CLI. Returns that run's exit code, or null to carry on with this CLI.
 * A source checkout never updates itself. IA_CORE_NO_SELF_UPDATE=1 turns this off.
 */
function selfUpdate(root: string, projectVersion: string | undefined): number | null {
  if (process.env.IA_CORE_NO_SELF_UPDATE || process.env.IA_CORE_SELF_UPDATED) return null;
  const modules = packageModules();
  if (!modules) return null;
  const { name } = corePackage();
  const latest = latestPublished(name);
  if (!newer(latest, RUNTIME_VERSION) && !newer(projectVersion, RUNTIME_VERSION)) return null;

  const globalRoot = npm(['root', '-g'], undefined, 30000);
  const isGlobal = globalRoot.ok && realPath(globalRoot.stdout).toLowerCase() === modules.toLowerCase();
  const args = isGlobal ? ['install', '-g', `${name}@latest`] : ['install', `${name}@latest`];
  console.log(`IA-Core: a newer CLI is available (${newer(latest, RUNTIME_VERSION) ? latest : projectVersion}); running npm ${args.join(' ')}`);
  const install = npm(args, isGlobal ? undefined : dirname(modules), 300000);
  const installed = corePackage().version;
  if (!install.ok || !newer(installed, RUNTIME_VERSION)) {
    console.log(`IA-Core: could not update the CLI. Run it yourself: npm ${args.join(' ')}. Continuing with ${RUNTIME_VERSION}.`);
    return null;
  }
  console.log(`IA-Core: CLI updated ${RUNTIME_VERSION} -> ${installed}`);
  const next = spawnSync(process.execPath, [join(coreRoot(), 'dist', 'cli.js'), 'check', root], { stdio: 'inherit', windowsHide: true, env: { ...process.env, IA_CORE_SELF_UPDATED: '1' } });
  return next.status ?? EXIT.error;
}

// ---------------------------------------------------------------- check

type Installed = NonNullable<ReturnType<typeof readManifest>>;
type Inspection = { outdated: string[]; modified: string[]; missing: string[]; gitHook: string; problem?: string; stale: boolean };
function inspect(root: string, found: Installed): Inspection {
  const core = coreRoot();
  const models = projectModels(root);
  const flow = selectedFlow(core, root);
  const templates = managedTemplates(found.adapters, root);
  const byTarget = new Map(templates.map((file) => [file.target, file]));
  const outdated: string[] = []; const modified: string[] = []; const missing: string[] = [];
  for (const entry of found.files) {
    const template = byTarget.get(entry.path);
    if (!template) { if (!Object.values(LAYOUT).some((layout) => layout.instructions === entry.path)) outdated.push(`${entry.path} (no longer shipped)`); continue; }
    let rendered: string;
    try { rendered = renderManaged(core, root, template, models, flow); } catch { missing.push(entry.path); continue; }
    if (hash(rendered) !== entry.sha256) outdated.push(entry.path);
    const destination = join(root, entry.path);
    if (!existsSync(destination)) missing.push(entry.path);
    else if (hash(readFileSync(destination, 'utf8')) !== entry.sha256) modified.push(entry.path);
  }
  for (const file of templates) {
    if (!found.files.some((entry) => entry.path === file.target) && (!existsSync(join(root, file.target)) || file.target === PROJECT_README.target)) outdated.push(`${file.target} (new)`);
  }
  for (const target of mergeInstructions(root, found.adapters, false)) outdated.push(`${target} (IA-Core block missing or out of date)`);
  if (found.adapters.includes('claude')) {
    const settings = mergeClaudeSettings(root, false);
    if (settings === 'updated') outdated.push('.claude/settings.json (IA-Core hooks missing)');
    if (settings === 'invalid') outdated.push('.claude/settings.json (not a valid JSON object: IA-Core hooks cannot be installed)');
  }
  if (found.adapters.includes('antigravity')) {
    const hooks = mergeAntigravityHooks(root, false);
    if (hooks === 'updated') outdated.push('.agents/hooks.json (IA-Core hooks missing)');
    if (hooks === 'invalid') outdated.push('.agents/hooks.json (not a valid JSON object: IA-Core hooks cannot be installed)');
  }
  const enforcing = projectConfig(root).enforcement.mode !== 'off';
  const gitHook = enforcing ? installGitHook(root, true).status : 'current';
  if (gitHook === 'installed') outdated.push('git commit-msg hook (not installed in this clone)');
  return { outdated, modified, missing, gitHook, problem: flow.problem, stale: found.manifest.coreVersion !== RUNTIME_VERSION || outdated.length > 0 || missing.length > 0 };
}

/**
 * Preflight of every pipeline run. Unless `autoUpdate` is false it repairs what it finds: it updates the CLI through npm,
 * then this project's IA-Core files. Exit 0 = current · 6 = it updated files the session already loaded (restart) ·
 * 3 = outdated and not fixed · 4 = .ia-core is ignored by git.
 */
export function checkWorkspace(targetArg = '.', autoUpdate = true): number {
  const root = resolve(targetArg);
  let found = readManifest(root);
  if (!found) { console.error(`IA-Core is not installed in ${root}. Run "init" first.`); return EXIT.error; }
  const projectVersion = found.manifest.coreVersion;
  if (autoUpdate) { const handedOver = selfUpdate(root, projectVersion); if (handedOver !== null) return handedOver; }
  if (newer(projectVersion, RUNTIME_VERSION)) {
    console.log(`IA-Core: this project was updated with IA-Core ${projectVersion}, newer than the installed CLI (${RUNTIME_VERSION}). Update the CLI: ${cliUpdateCommand()}`);
    return EXIT.outdated;
  }

  const { gitRoot, iaCoreIgnored } = gitInfo(root);
  let state = inspect(root, found);
  let reload = false;
  const report = (): void => {
    console.log(`IA-Core: outdated (installed ${found?.manifest.coreVersion ?? 'unknown'}, available ${RUNTIME_VERSION}; or ia-core.json models changed)`);
    for (const file of state.outdated) console.log(`  - ${file}`);
  };
  if (state.stale) report();
  if (state.stale && autoUpdate && !iaCoreIgnored) {
    console.log('IA-Core: updating this project.');
    const update = applyUpdate(root);
    if (update.code !== EXIT.ok) return update.code;
    reload = update.reload;
    found = readManifest(root);
    if (!found) return EXIT.error;
    state = inspect(root, found);
    if (state.stale) { console.log('IA-Core: the update could not fix everything:'); report(); }
  } else if (state.stale) console.log(`  Run: ${cliCommand()} update "${slash(root)}"`);
  if (!state.stale) console.log(`IA-Core: up to date (${RUNTIME_VERSION})`);
  if (state.problem) console.log(`IA-Core: WARNING — ${state.problem}\n  The pipeline runs the last SKILL.md generated from this flow; tell the human, who fixes it in ia-core studio.`);
  if (state.missing.length) console.log(`IA-Core: managed files missing (update restores them): ${state.missing.join(', ')}`);
  if (state.modified.length) console.log(`IA-Core: managed files modified locally (update backs them up and overwrites): ${state.modified.join(', ')}`);
  if (state.gitHook === 'foreign' || state.gitHook === 'hooks-path') console.log(`IA-Core: another tool owns the git commit-msg hook; commits are not attributed to issues until it runs: node ${VENDORED_PATH} commit-msg "$1"`);
  if (iaCoreIgnored) console.log('IA-Core: .ia-core is ignored by git. Remove it from .gitignore so issue records are versioned.');
  else if (gitRoot) console.log('IA-Core: .ia-core is versioned.');

  if (iaCoreIgnored) return EXIT.ignored;
  if (state.stale) return EXIT.outdated;
  if (reload) { console.log('IA-Core: this project was updated. Restart the session so the new skill, agents and hooks load; commit the changed IA-Core files.'); return EXIT.updated; }
  return EXIT.ok;
}

// ---------------------------------------------------------------- validate

export function validateManifest(targetArg = '.'): number {
  const path = resolve(targetArg, 'ia-core.json');
  let data: unknown;
  try { data = readJson(path); }
  catch (error) { console.error(`Cannot read valid JSON at ${path}: ${(error as Error).message}`); return EXIT.error; }
  const errors: string[] = [];
  if (!isRecord(data)) errors.push('root must be a JSON object');
  else {
    for (const key of ['name', 'version', 'coreVersion', 'description']) if (typeof data[key] !== 'string' || !data[key]) errors.push(`${key} must be a non-empty string`);
    if (data.coreVersion !== RUNTIME_VERSION) errors.push(`coreVersion must be ${RUNTIME_VERSION}; run "update"`);
    if (data.commands !== undefined) {
      if (!isRecord(data.commands)) errors.push('commands must be an object of command strings');
      else for (const [name, value] of Object.entries(data.commands)) if (typeof value !== 'string') errors.push(`commands.${name} must be a string (empty string = not used)`);
    }
    if (data.models !== undefined) {
      if (!isRecord(data.models)) errors.push(`models must be an object keyed by adapter (${ADAPTERS.join(', ')})`);
      else for (const [adapter, tiers] of Object.entries(data.models)) {
        if (!ADAPTERS.includes(adapter as Adapter)) { errors.push(`models.${adapter}: unknown adapter`); continue; }
        if (!isRecord(tiers)) { errors.push(`models.${adapter} must be an object with ${TIERS.join('/')}`); continue; }
        for (const [tier, value] of Object.entries(tiers)) {
          if (!TIERS.includes(tier as Tier)) errors.push(`models.${adapter}.${tier}: unknown tier (use ${TIERS.join(', ')})`);
          else if (typeof value !== 'string') errors.push(`models.${adapter}.${tier} must be a string (empty = inherit)`);
        }
      }
    }
    if (data.api !== undefined && (!isRecord(data.api) || (data.api.openapi !== undefined && typeof data.api.openapi !== 'string'))) errors.push('api.openapi must be a string path');
    if (data.git !== undefined && (!isRecord(data.git) || (data.git.commitPerTask !== undefined && typeof data.git.commitPerTask !== 'boolean'))) errors.push('git.commitPerTask must be a boolean');
    if (data.flow !== undefined && (typeof data.flow !== 'string' || !data.flow.trim())) errors.push('flow must be a non-empty string (a flow name under .ia-core/flows, or "default")');
    if (data.enforcement !== undefined) {
      if (!isRecord(data.enforcement)) errors.push('enforcement must be an object with mode and exempt');
      else {
        if (data.enforcement.mode !== undefined && !MODES.includes(data.enforcement.mode as typeof MODES[number])) errors.push(`enforcement.mode must be one of ${MODES.join(', ')}`);
        if (data.enforcement.exempt !== undefined && (!Array.isArray(data.enforcement.exempt) || data.enforcement.exempt.some((path) => typeof path !== 'string'))) errors.push('enforcement.exempt must be a list of project-relative paths');
      }
    }
    if (data.components !== undefined) errors.push('components: no longer used (the Obsidian component was removed in 0.10); run ia-core update to drop it');
    if (data.memory !== undefined && (!isRecord(data.memory) || (data.memory.maxNotes !== undefined && !(typeof data.memory.maxNotes === 'number' && data.memory.maxNotes >= 0)))) errors.push('memory.maxNotes must be a number of notes (0 = memory off)');
    if (data.budget !== undefined && !isRecord(data.budget)) errors.push('budget must be an object');
    else if (isRecord(data.budget)) for (const [key, meaning] of [['tokensPerIssue', 'no budget'], ['orchestratorContext', 'no context warning'], ['orchestratorTokens', 'no orchestrator note']]) {
      const value = data.budget[key];
      if (value !== undefined && !(typeof value === 'number' && value >= 0)) errors.push(`budget.${key} must be a number of tokens (0 = ${meaning})`);
    }
    if (data.pricing !== undefined) {
      if (!isRecord(data.pricing)) errors.push('pricing must be an object keyed by a model name fragment');
      else for (const [model, price] of Object.entries(data.pricing)) {
        if (!isRecord(price) || ['input', 'output', 'cacheWrite', 'cacheRead'].some((field) => !(typeof price[field] === 'number' && (price[field] as number) >= 0))) errors.push(`pricing.${model} must have input, output, cacheWrite and cacheRead in USD per million tokens`);
      }
    }
  }
  if (errors.length) { console.error(`Validation failed for ${path}:\n- ${errors.join('\n- ')}`); return EXIT.error; }
  console.log(`Valid IA-Core manifest: ${path}`);
  return EXIT.ok;
}
