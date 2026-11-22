#!/usr/bin/env node
// ia-core-tech-lead — installs the tech lead's `ia-core-spec` skill for this user (Claude Code's own folder).
// This folder is its own npm package, published separately from `ia-core`; the developer pipeline never carries it.
//   npm install -g ia-core-tech-lead   &&   ia-core-tech-lead
// From the IA-Core checkout without publishing:  node templates/tech-lead/install.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.3.0';
const SKILL_FILES = ['SKILL.md', 'reference/spec-format.md', 'reference/github-issue.md'];
const slash = (path) => path.replaceAll('\\', '/');
const packageRoot = dirname(fileURLToPath(import.meta.url));

/** Installs the bundled skill into Claude Code's user folder; backs up any local edit first. Returns the changed files. */
export function install(claudeHome = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'))) {
  const source = join(packageRoot, 'ia-core-spec');
  const target = join(claudeHome, 'skills', 'ia-core-spec');
  const backupRoot = join(claudeHome, 'ia-core', 'backups', `ia-core-spec-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const changed = [];
  let backedUp = false;
  for (const file of SKILL_FILES) {
    const content = readFileSync(join(source, file), 'utf8');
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
  mkdirSync(join(claudeHome, 'ia-core', 'specs'), { recursive: true });
  return { changed, backedUp, target, backupRoot, specs: join(claudeHome, 'ia-core', 'specs') };
}

function main() {
  const command = process.argv[2];
  if (command === 'version' || command === '--version' || command === '-v') { console.log(VERSION); return; }
  if (command === '--help' || command === '-h') {
    console.log(`ia-core-tech-lead ${VERSION}\n\nInstalls the ia-core-spec skill into Claude Code for this user.\n\nUsage:\n  ia-core-tech-lead            Install (or refresh) the skill in ~/.claude/skills/ia-core-spec/\n  ia-core-tech-lead version\n\nThen, in Claude Code, in any project: /ia-core-spec <purpose>`);
    return;
  }
  const result = install();
  console.log(result.changed.length ? `Installed the ia-core-spec skill (${VERSION}) in ${slash(result.target)}` : `The ia-core-spec skill is already current in ${slash(result.target)}`);
  if (result.backedUp) console.log(`Previous versions saved under ${slash(result.backupRoot)}`);
  console.log(`Specs are written to ${slash(result.specs)} — this user's folder, outside every repository.`);
  console.log('Use it in Claude Code, in any project: /ia-core-spec <purpose>. Restart open sessions to load it.');
}

// Run main() when invoked as the CLI, resolving the global-bin symlink; stay silent when imported (tests).
function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return real(fileURLToPath(import.meta.url)) === real(entry);
}
if (invokedDirectly()) main();
