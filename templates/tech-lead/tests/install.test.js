import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const cli = resolve('install.mjs');
const { install, VERSION } = await import(pathToFileURL(cli).href);
const PACKAGE = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const read = (...parts) => readFileSync(join(...parts), 'utf8');

function home(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-tl-'));
  try { fn(join(tmp, '.claude')); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
function run(args, claudeHome) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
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

test('version and help', () => home((claudeHome) => {
  assert.equal(run(['version'], claudeHome).trim(), VERSION);
  assert.equal(VERSION, PACKAGE.version);
  assert.match(run(['--help'], claudeHome), /\/ia-core-spec <purpose>/);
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
