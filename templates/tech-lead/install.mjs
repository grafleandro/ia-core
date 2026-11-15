#!/usr/bin/env node
// Installs the tech lead's `ia-core-spec` skill for this user on this machine (Claude Code's own folder).
// It is not part of the published npm package and is never installed into a project.
// Usage, from the IA-Core checkout:  node templates/tech-lead/install.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILES = ['SKILL.md', 'reference/spec-format.md', 'reference/github-issue.md'];
const source = join(dirname(fileURLToPath(import.meta.url)), 'ia-core-spec');
const claudeHome = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
const target = join(claudeHome, 'skills', 'ia-core-spec');
const backupRoot = join(claudeHome, 'ia-core', 'backups', `ia-core-spec-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const slash = (path) => path.replaceAll('\\', '/');

let changed = 0; let backedUp = false;
for (const file of FILES) {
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
  changed += 1;
}
mkdirSync(join(claudeHome, 'ia-core', 'specs'), { recursive: true });
console.log(changed ? `Installed the ia-core-spec skill in ${slash(target)}` : `The ia-core-spec skill is already current in ${slash(target)}`);
if (backedUp) console.log(`Previous versions saved under ${slash(backupRoot)}`);
console.log(`Specs are written to ${slash(join(claudeHome, 'ia-core', 'specs'))} — this user's folder, outside every repository.`);
console.log('Use it in Claude Code, in any project: /ia-core-spec <purpose>. Restart open sessions to load it.');
