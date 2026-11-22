import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Paths below are relative to the package folder, also when the IA-Core root suite picks this file up.
process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
const cli = resolve('install.mjs');
const { install, parseAdapters, ADAPTERS, VERSION } = await import(pathToFileURL(cli).href);
const PACKAGE = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const read = (...parts) => readFileSync(join(...parts), 'utf8');

function home(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-tl-'));
  try { fn(join(tmp, '.claude')); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
// The user's home is the parent of the Claude folder, so every tool's folder lands in the temporary directory.
function run(args, claudeHome, expected = 0) {
  const userHome = dirname(claudeHome);
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome, HOME: userHome, USERPROFILE: userHome } });
  assert.equal(result.status, expected, result.stdout + result.stderr);
  return result.stdout + result.stderr;
}

test('install writes the skill into the user folder and is idempotent', () => home((claudeHome) => {
  assert.match(run([], claudeHome), /Installed the ia-core-spec skill/);
  const skillFile = join(claudeHome, 'skills', 'ia-core-spec', 'SKILL.md');
  assert.equal(read(skillFile), read('ia-core-spec', 'SKILL.md'), 'the installed skill matches the bundled source');
  for (const file of ['spec-format.md', 'github-issue.md']) assert.ok(existsSync(join(claudeHome, 'skills', 'ia-core-spec', 'reference', file)));
  assert.ok(existsSync(join(claudeHome, 'ia-core', 'specs')), 'the private specs folder is created');
  assert.match(run([], claudeHome), /already current/, 'a second run changes nothing');
}));

test('a local edit is backed up before the skill is refreshed', () => home((claudeHome) => {
  install(claudeHome);
  const skillFile = join(claudeHome, 'skills', 'ia-core-spec', 'SKILL.md');
  writeFileSync(skillFile, '# edited by hand\n');
  const backup = run([], claudeHome).match(/Previous versions saved under (.+)/)[1].trim();
  assert.equal(read(backup, 'SKILL.md'), '# edited by hand\n', 'the edit is preserved');
  assert.match(read(skillFile), /^name: ia-core-spec$/m, 'the skill is restored from the package');
}));

test('the bundled skill carries the agreed contract', () => {
  const skill = read('ia-core-spec', 'SKILL.md');
  assert.match(skill, /^disable-model-invocation: true$/m);
  assert.match(skill, /batches of \*\*at most four\*\* questions/);
  assert.match(skill, /~\/\.claude\/ia-core\/specs\/<project>\/<slug>\.md/);
  const issue = read('ia-core-spec', 'reference', 'github-issue.md');
  assert.match(issue, /gh --version[\s\S]*gh auth status[\s\S]*gh auth login/);
  assert.match(issue, /never edits, closes or comments on an existing one/);
});

test('without --adapters only Claude Code is touched', () => home((claudeHome) => {
  run([], claudeHome);
  const userHome = dirname(claudeHome);
  for (const folder of ['.agents', '.cursor', '.gemini', '.ia-core']) assert.ok(!existsSync(join(userHome, folder)), `${folder} must not be created`);
}));

test('each adapter gets the skill in its own folder, with the neutral specs folder', () => home((claudeHome) => {
  const userHome = dirname(claudeHome);
  const output = run(['--adapters', 'codex,antigravity,cursor'], claudeHome);
  const roots = { codex: join(userHome, '.agents', 'skills'), antigravity: join(userHome, '.gemini', 'config', 'skills') };
  for (const [adapter, root] of Object.entries(roots)) {
    const skill = read(root, 'ia-core-spec', 'SKILL.md');
    assert.match(skill, /~\/\.ia-core\/specs\/<project>\/<slug>\.md/, `${adapter}: neutral specs path`);
    assert.doesNotMatch(skill, /\.claude\/ia-core|disable-model-invocation/, `${adapter}: no Claude-only path or key`);
    assert.match(skill, /^name: ia-core-spec$/m);
    assert.equal(read(root, 'ia-core-spec', 'reference', 'github-issue.md'), read('ia-core-spec', 'reference', 'github-issue.md'));
  }
  assert.match(read(roots.codex, 'ia-core-spec', 'agents', 'openai.yaml'), /allow_implicit_invocation: false/, 'Codex: manual invocation only');
  assert.ok(!existsSync(join(userHome, '.cursor')), 'Cursor reads ~/.agents/skills: no second copy');
  assert.match(output, /Cursor: no copy needed — it already reads the Codex skills folder/);
  assert.match(output, /\$ia-core-spec <purpose>/);
  assert.ok(existsSync(join(userHome, '.ia-core', 'specs')));
  assert.ok(!existsSync(claudeHome), 'Claude Code was not requested');
  assert.match(run(['--adapters=codex,antigravity'], claudeHome), /already current for Codex[\s\S]*already current for Antigravity/);
}));

test('Cursor alone gets its own copy and keeps manual invocation', () => home((claudeHome) => {
  const [result] = install({ adapters: ['cursor'], home: dirname(claudeHome), claudeHome });
  const skill = read(result.target, 'SKILL.md');
  assert.equal(result.target, join(dirname(claudeHome), '.cursor', 'skills', 'ia-core-spec'));
  assert.match(skill, /^disable-model-invocation: true$/m);
  assert.match(skill, /~\/\.ia-core\/specs\//);
}));

test('all installs every adapter; an unknown one is refused', () => home((claudeHome) => {
  assert.deepEqual(parseAdapters('all'), ADAPTERS);
  assert.deepEqual(parseAdapters(''), ['claude']);
  const output = run(['--adapters', 'all'], claudeHome);
  assert.equal(read(claudeHome, 'skills', 'ia-core-spec', 'SKILL.md'), read('ia-core-spec', 'SKILL.md'), 'Claude Code gets the bundled file unchanged');
  assert.match(output, /for Claude Code[\s\S]*for Codex[\s\S]*for Antigravity[\s\S]*Cursor: no copy needed/);
  assert.match(run(['--adapters', 'opencode'], claudeHome, 1), /Unknown adapter "opencode"/);
  assert.match(run(['--adapters'], claudeHome, 1), /needs a value/);
}));

test('version and help', () => home((claudeHome) => {
  assert.equal(run(['version'], claudeHome).trim(), VERSION);
  assert.equal(VERSION, PACKAGE.version);
  const help = run(['--help'], claudeHome);
  assert.match(help, /\/ia-core-spec <purpose>/);
  for (const adapter of ADAPTERS) assert.match(help, new RegExp(`^  ${adapter} `, 'm'));
}));

test('the package ships only the installer and the skill, under the right name', () => {
  // `npm` is npm.cmd on Windows, which only runs through a shell.
  const packed = spawnSync('npm pack --dry-run --json', { encoding: 'utf8', shell: true });
  assert.equal(packed.status, 0, packed.stderr);
  const files = JSON.parse(packed.stdout)[0].files.map((file) => file.path);
  for (const required of ['install.mjs', 'ia-core-spec/SKILL.md', 'ia-core-spec/reference/spec-format.md', 'ia-core-spec/reference/github-issue.md', 'package.json', 'LICENSE']) assert.ok(files.includes(required), `missing: ${required}`);
  assert.deepEqual(files.filter((file) => /^tests\//.test(file)), [], 'tests are not shipped');
  assert.equal(PACKAGE.name, 'ia-core-tech-lead');
  assert.equal(PACKAGE.bin['ia-core-tech-lead'], 'install.mjs');
});
