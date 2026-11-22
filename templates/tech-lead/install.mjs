#!/usr/bin/env node
// ia-core-tech-lead — installs the tech lead's `ia-core-spec` skill for this user, in each coding tool's own folder.
// This folder is its own npm package, published separately from `ia-core`; the developer pipeline never carries it.
//   npm install -g ia-core-tech-lead   &&   ia-core-tech-lead [--adapters claude,codex,antigravity,cursor|all]
// From the IA-Core checkout without publishing:  node templates/tech-lead/install.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.4.0';
export const ADAPTERS = ['claude', 'codex', 'antigravity', 'cursor'];
const SKILL = 'ia-core-spec';
const SKILL_FILES = ['SKILL.md', 'reference/spec-format.md', 'reference/github-issue.md'];
const CLAUDE_SPECS = '~/.claude/ia-core/specs';
const NEUTRAL_SPECS = '~/.ia-core/specs';
const slash = (path) => path.replaceAll('\\', '/');
const packageRoot = dirname(fileURLToPath(import.meta.url));

/**
 * Where each tool reads user-level skills, and how the human invokes one. Claude Code keeps its own data folder
 * (`~/.claude/ia-core`), as in 0.3.0; the other tools share the neutral `~/.ia-core`.
 * `manualOnly`: the tool honours `disable-model-invocation` in the frontmatter. Codex takes the same rule from
 * `agents/openai.yaml`; Antigravity has no such switch, so the key is dropped for both.
 */
function adapterInfo(adapter, home, claudeHome) {
  const neutral = { data: join(home, '.ia-core'), specsText: NEUTRAL_SPECS };
  switch (adapter) {
    case 'claude': return { label: 'Claude Code', skills: join(claudeHome, 'skills'), data: join(claudeHome, 'ia-core'), specsText: CLAUDE_SPECS, invoke: `/${SKILL}`, manualOnly: true };
    case 'codex': return { label: 'Codex', skills: join(home, '.agents', 'skills'), ...neutral, invoke: `$${SKILL}`, manualOnly: false, extra: { 'agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false\n' } };
    case 'antigravity': return { label: 'Antigravity', skills: join(home, '.gemini', 'config', 'skills'), ...neutral, invoke: `/${SKILL}`, manualOnly: false };
    case 'cursor': return { label: 'Cursor', skills: join(home, '.cursor', 'skills'), ...neutral, invoke: `/${SKILL}`, manualOnly: true };
    default: throw new Error(`Unknown adapter "${adapter}". Use: ${ADAPTERS.join(', ')} or all.`);
  }
}

/** The bundled file as one tool needs it. Claude Code gets it byte for byte. */
function render(file, content, adapter, info) {
  if (adapter === 'claude' || file !== 'SKILL.md') return content;
  const text = content.replaceAll(CLAUDE_SPECS, info.specsText);
  return info.manualOnly ? text : text.replace(/^disable-model-invocation:.*\r?\n/m, '');
}

/** `--adapters claude,codex` → validated list; no value → Claude Code only. */
export function parseAdapters(value) {
  if (!value) return ['claude'];
  if (value === 'all') return [...ADAPTERS];
  const list = [...new Set(value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))];
  const unknown = list.filter((item) => !ADAPTERS.includes(item));
  if (unknown.length || !list.length) throw new Error(`Unknown adapter "${unknown.join(', ') || value}". Use: ${ADAPTERS.join(', ')} or all.`);
  return list;
}

/**
 * Installs the bundled skill for each adapter; backs up any local edit first. One result per adapter.
 * Cursor also reads `~/.claude/skills` and `~/.agents/skills`, so its own copy is skipped when one of those is installed.
 */
export function install(options = {}) {
  if (typeof options === 'string') options = { claudeHome: options }; // 0.3.0 signature: install(claudeHome)
  const home = resolve(options.home || homedir());
  const claudeHome = resolve(options.claudeHome || process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const adapters = options.adapters || ['claude'];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const cursorReads = adapters.find((adapter) => (adapter === 'claude' && claudeHome === join(home, '.claude')) || adapter === 'codex');
  const results = [];
  for (const adapter of adapters) {
    const info = adapterInfo(adapter, home, claudeHome);
    const target = join(info.skills, SKILL);
    const specs = join(info.data, 'specs');
    if (adapter === 'cursor' && cursorReads) {
      results.push({ adapter, label: info.label, invoke: info.invoke, skipped: adapterInfo(cursorReads, home, claudeHome).label, changed: [], backedUp: false, target, specs: join(adapterInfo(cursorReads, home, claudeHome).data, 'specs') });
      continue;
    }
    const backupRoot = join(info.data, 'backups', adapter === 'claude' ? `${SKILL}-${stamp}` : `${SKILL}-${adapter}-${stamp}`);
    const files = SKILL_FILES.map((file) => [file, render(file, readFileSync(join(packageRoot, SKILL, file), 'utf8'), adapter, info)]);
    const changed = [];
    let backedUp = false;
    for (const [file, content] of [...files, ...Object.entries(info.extra || {})]) {
      const destination = join(target, file);
      if (existsSync(destination)) {
        if (readFileSync(destination, 'utf8') === content) continue;
        mkdirSync(dirname(join(backupRoot, file)), { recursive: true });
        copyFileSync(destination, join(backupRoot, file));
        backedUp = true;
      }
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, content, 'utf8');
      changed.push(file);
    }
    mkdirSync(specs, { recursive: true });
    results.push({ adapter, label: info.label, invoke: info.invoke, changed, backedUp, target, backupRoot, specs });
  }
  // 0.3.0 callers read the result of a single install directly.
  return Object.assign(results, results[0]);
}

const HELP = `ia-core-tech-lead ${VERSION}

Installs the ia-core-spec skill for this user, in the coding tool's own skills folder.

Usage:
  ia-core-tech-lead [--adapters claude,codex,antigravity,cursor|all]    Install (or refresh) the skill
  ia-core-tech-lead version

Adapters (default: claude):
  claude        ~/.claude/skills/ia-core-spec/           /ia-core-spec <purpose>
  codex         ~/.agents/skills/ia-core-spec/           $ia-core-spec <purpose>
  antigravity   ~/.gemini/config/skills/ia-core-spec/    /ia-core-spec <purpose>
  cursor        ~/.cursor/skills/ia-core-spec/           /ia-core-spec <purpose>`;

function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  if (command === 'version' || command === '--version' || command === '-v') { console.log(VERSION); return; }
  if (command === '--help' || command === '-h') { console.log(HELP); return; }
  const flag = args.findIndex((arg) => arg === '--adapters' || arg.startsWith('--adapters='));
  let adapters;
  try {
    if (flag >= 0 && args[flag] === '--adapters' && !args[flag + 1]) throw new Error(`--adapters needs a value: ${ADAPTERS.join(', ')} or all.`);
    adapters = parseAdapters(flag < 0 ? '' : args[flag].includes('=') ? args[flag].slice('--adapters='.length) : args[flag + 1]);
  } catch (error) { console.error(error.message); process.exitCode = 1; return; }

  const results = install({ adapters });
  for (const result of results) {
    if (result.skipped) { console.log(`${result.label}: no copy needed — it already reads the ${result.skipped} skills folder.`); continue; }
    console.log(result.changed.length ? `Installed the ${SKILL} skill (${VERSION}) for ${result.label} in ${slash(result.target)}` : `The ${SKILL} skill is already current for ${result.label} in ${slash(result.target)}`);
    if (result.backedUp) console.log(`Previous versions saved under ${slash(result.backupRoot)}`);
  }
  for (const specs of new Set(results.map((result) => result.specs))) console.log(`Specs are written to ${slash(specs)} — this user's folder, outside every repository.`);
  console.log(`Use it in any project: ${results.map((result) => `${result.label} ${result.invoke} <purpose>`).join(' · ')}. Restart open sessions to load it.`);
}

// Run main() when invoked as the CLI, resolving the global-bin symlink; stay silent when imported (tests).
function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return real(fileURLToPath(import.meta.url)) === real(entry);
}
if (invokedDirectly()) main();
