import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { loadFlow, renderSkill } from './flow.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, MODES, VERSION, installGitHook, isRecord, projectConfig, readJson, slash } from './project.mjs';

export const RUNTIME_VERSION = VERSION;
export const ADAPTERS = ['claude', 'codex', 'antigravity'] as const;
export type Adapter = typeof ADAPTERS[number];
export { EXIT };

const AGENT_NAMES = ['ia-architect', 'ia-tester', 'ia-designer', 'ia-implementer', 'ia-security', 'ia-reviewer'];
const SKILL_FILES = ['SKILL.md', 'reference/issue-record.md', 'reference/definition-of-done.md'];
const TEMPLATES = join('templates', 'project');
/** The project runtime, vendored so hooks, git and CI run it from the repository itself — no Core checkout, no absolute path. */
const VENDORED_RUNTIME = { source: join('dist', 'project.mjs'), target: join('.ia-core', 'bin', 'ia-core.mjs') };
/** What a project gets in ia-core.json for the settings added in 0.3. */
const DEFAULT_GOVERNANCE = { enforcement: { mode: 'warn', exempt: [] as string[] }, budget: { tokensPerIssue: 0 }, pricing: {} };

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

export function managedTemplates(adapters: Adapter[]): ManagedFile[] {
  const files: ManagedFile[] = [];
  const push = (file: ManagedFile) => { if (!files.some((existing) => existing.target === slash(file.target))) files.push({ ...file, target: slash(file.target) }); };
  if (adapters.length) push({ ...VENDORED_RUNTIME, adapter: adapters[0] });
  for (const adapter of adapters) {
    const layout = LAYOUT[adapter];
    push({ source: join(TEMPLATES, layout.instructions), target: layout.instructions, adapter });
    for (const name of AGENT_NAMES) push({ source: join(TEMPLATES, '.claude', 'agents', `${name}.md`), target: layout.agent(name), adapter });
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

function agentContent(core: string, root: string, adapter: Adapter, name: string, models: Models): string {
  const override = join(root, '.ia-core', 'agents', `${name}.md`);
  const source = readFileSync(existsSync(override) ? override : join(core, TEMPLATES, '.claude', 'agents', `${name}.md`), 'utf8');
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
  if (!match) throw new Error(`Invalid agent template frontmatter: ${name}`);
  const tier = match[1].match(/^model:\s*\{\{(\w+)\}\}\s*$/m)?.[1];
  if (!tier || !TIERS.includes(tier as Tier)) throw new Error(`Agent template ${name} must declare model: {{strong|medium|cheap}}`);
  const model = models[adapter][tier as Tier];
  const effort = match[1].match(/^effort:\s*(\w+)\s*$/m)?.[1];
  // Claude Code: 'effort' (if the override set it) passes through in the frontmatter; only the model tier is resolved.
  if (adapter === 'claude') return source.replace(/^model:\s*\{\{\w+\}\}\s*$/m, `model: ${model || 'inherit'}`);
  const description = match[1].match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? `IA-Core ${name} role`;
  const body = match[2].trim();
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

/** The ia-core-issue SKILL.md rendered from the project's selected flow: the package default, or a custom clone under .ia-core/flows. */
function skillContent(core: string, root: string): string | undefined {
  const templatePath = join(core, 'templates', 'flows', 'skill.template.md');
  if (!existsSync(templatePath)) return undefined; // flows not shipped (older install): fall back to the static SKILL.md
  let name = 'default';
  const config = join(root, 'ia-core.json');
  if (existsSync(config)) { try { const f = (readJson<{ flow?: unknown }>(config)).flow; if (typeof f === 'string' && f.trim()) name = f.trim(); } catch { /* unreadable: default */ } }
  let flowPath = join(core, 'templates', 'flows', 'default.json');
  if (name !== 'default') { const custom = join(root, '.ia-core', 'flows', `${name}.json`); if (existsSync(custom)) flowPath = custom; }
  if (!existsSync(flowPath)) return undefined;
  return renderSkill(loadFlow(flowPath), readFileSync(templatePath, 'utf8'));
}

function renderManaged(core: string, root: string, file: ManagedFile, models: Models, skill?: string): string {
  if (slash(file.source).includes('/.claude/agents/')) return agentContent(core, root, file.adapter, basename(file.source, '.md'), models);
  if (skill !== undefined && slash(file.source).endsWith('/ia-core-issue/SKILL.md')) return skill;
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
  { event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell' },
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
/** Per-clone and per-tool setup that is not a managed file: Claude Code hooks, the git commit hook, the local-state ignore file. */
const LOCAL_STATE = ['bypass.json', 'updates/'];
/** Returns true when the Claude Code hooks were (re)installed — a running session only loads them at start. */
function installGovernance(root: string, adapters: Adapter[]): boolean {
  // Local state: a bypass belongs to one person, and update logs and backups differ on every machine.
  const ignore = join(root, '.ia-core', '.gitignore');
  const current = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '# Local state, never versioned.\n';
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  const absent = LOCAL_STATE.filter((entry) => !lines.includes(entry));
  if (absent.length) { mkdirSync(dirname(ignore), { recursive: true }); writeFileSync(ignore, `${current.replace(/\s*$/, '')}\n${absent.join('\n')}\n`, 'utf8'); }
  let hooksInstalled = false;
  if (adapters.includes('claude')) {
    const state = mergeClaudeSettings(root, true);
    hooksInstalled = state === 'updated';
    if (state === 'updated') console.log('Claude Code hooks installed in .claude/settings.json (enforcement guard, usage recording, session resume).');
    if (state === 'invalid') console.error('WARNING: .claude/settings.json is not a valid JSON object; IA-Core hooks were not installed. Fix the file and run "update".');
  }
  const hook = installGitHook(root);
  if (hook.status === 'installed') console.log(`Git commit-msg hook installed: ${slash(hook.file ?? '')}`);
  if (hook.status === 'foreign' || hook.status === 'hooks-path') console.error(`Git commit-msg hook not installed (${slash(hook.file ?? '')} belongs to another tool). Add this line to it: node ${VENDORED_PATH} commit-msg "$1"`);
  return hooksInstalled;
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
    [join(root, 'README.ia-core.md'), readFileSync(join(core, TEMPLATES, 'README.ia-core.md'), 'utf8')],
  ];
  const managed = managedTemplates(adapters);
  const skill = skillContent(core, root);
  for (const file of managed) writes.push([join(root, file.target), renderManaged(core, root, file, models, skill)]);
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
  const skill = skillContent(core, root);
  const templates = managedTemplates(adapters);
  const byTarget = new Map(templates.map((file) => [file.target, file]));
  const managedPaths = found.files.map((file) => file.path);
  for (const file of templates) if (!managedPaths.includes(file.target) && !existsSync(join(root, file.target))) managedPaths.push(file.target);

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
    const content = renderManaged(core, root, template, models, skill);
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
  return { code: EXIT.ok, reload: changed.length > 0 || removed.length > 0 || hooksInstalled };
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
type Inspection = { outdated: string[]; modified: string[]; missing: string[]; gitHook: string; stale: boolean };
function inspect(root: string, found: Installed): Inspection {
  const core = coreRoot();
  const models = projectModels(root);
  const skill = skillContent(core, root);
  const templates = managedTemplates(found.adapters);
  const byTarget = new Map(templates.map((file) => [file.target, file]));
  const outdated: string[] = []; const modified: string[] = []; const missing: string[] = [];
  for (const entry of found.files) {
    const template = byTarget.get(entry.path);
    if (!template) { outdated.push(`${entry.path} (no longer shipped)`); continue; }
    if (hash(renderManaged(core, root, template, models, skill)) !== entry.sha256) outdated.push(entry.path);
    const destination = join(root, entry.path);
    if (!existsSync(destination)) missing.push(entry.path);
    else if (hash(readFileSync(destination, 'utf8')) !== entry.sha256) modified.push(entry.path);
  }
  for (const file of templates) {
    if (!found.files.some((entry) => entry.path === file.target) && !existsSync(join(root, file.target))) outdated.push(`${file.target} (new)`);
  }
  if (found.adapters.includes('claude')) {
    const settings = mergeClaudeSettings(root, false);
    if (settings === 'updated') outdated.push('.claude/settings.json (IA-Core hooks missing)');
    if (settings === 'invalid') outdated.push('.claude/settings.json (not a valid JSON object: IA-Core hooks cannot be installed)');
  }
  const enforcing = projectConfig(root).enforcement.mode !== 'off';
  const gitHook = enforcing ? installGitHook(root, true).status : 'current';
  if (gitHook === 'installed') outdated.push('git commit-msg hook (not installed in this clone)');
  return { outdated, modified, missing, gitHook, stale: found.manifest.coreVersion !== RUNTIME_VERSION || outdated.length > 0 || missing.length > 0 };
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
    if (data.budget !== undefined && (!isRecord(data.budget) || (data.budget.tokensPerIssue !== undefined && !(typeof data.budget.tokensPerIssue === 'number' && data.budget.tokensPerIssue >= 0)))) errors.push('budget.tokensPerIssue must be a number of tokens (0 = no budget)');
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
