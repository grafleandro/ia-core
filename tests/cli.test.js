import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const cli = resolve('dist/cli.js');
const PACKAGE = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const VERSION = PACKAGE.version;
const onWindows = process.platform === 'win32';
const AGENTS = ['ia-architect', 'ia-tester', 'ia-designer', 'ia-implementer', 'ia-security', 'ia-reviewer'];
const gitAvailable = !spawnSync('git', ['--version'], { encoding: 'utf8' }).error;

function run(args, expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, expected, `ia-core ${args.join(' ')} → exit ${result.status}, expected ${expected}\n${output}`);
  return output;
}
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}\n${result.stdout}${result.stderr}`);
}
function workspace(fn) {
  // Use the OS temp dir: the repo may live under a synced/indexed folder (OneDrive, Documents) that briefly locks new files on Windows.
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-test-'));
  try { fn(join(tmp, 'project')); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
const read = (...parts) => readFileSync(join(...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

test('init installs the pipeline for Claude Code and detects project commands', () => workspace((project) => {
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'vitest run', lint: 'eslint .', build: 'tsc' } }));
  writeFileSync(join(project, 'CLAUDE.md'), '# user-owned\n');
  const output = run(['init', project]);
  assert.match(output, /Installed IA-Core/);
  assert.match(output, /IA-Core instructions written in CLAUDE\.md \(a marked block; the rest of the file is yours\)/);

  // The team's CLAUDE.md keeps its text; IA-Core's part is a marked block at the top (HTML comments cost Claude Code nothing).
  const instructions = read(project, 'CLAUDE.md');
  assert.match(instructions, /^<!-- ia-core:start[^\n]*-->\n# IA-Core\n[\s\S]*\n<!-- ia-core:end -->\n\n# user-owned\n$/);
  assert.match(instructions, /\/ia-core-issue <ID or request>/);
  const manifest = readJson(project, 'ia-core.json');
  assert.equal(manifest.coreVersion, VERSION);
  assert.deepEqual(manifest.commands, { test: 'npm test', lint: 'npm run lint', typecheck: '', build: 'npm run build' });
  assert.deepEqual(manifest.api, { openapi: 'openapi.yaml' });
  assert.deepEqual(manifest.git, { commitPerTask: false });

  const config = readJson(project, '.ia-core', 'config.json');
  assert.equal(config.coreVersion, VERSION);
  assert.deepEqual(Object.keys(config), ['coreVersion', 'issuesDirectory'], 'nothing machine-specific in a versioned file');
  assert.ok(existsSync(join(project, '.ia-core', 'issues', '.gitkeep')));
  assert.ok(existsSync(join(project, 'README.ia-core.md')));

  for (const name of AGENTS) assert.match(read(project, '.claude', 'agents', `${name}.md`), new RegExp(`^name: ${name}$`, 'm'));
  assert.ok(!existsSync(join(project, '.claude', 'agents', 'ia-test-planner.md')), 'retired agent is not installed');
  const skill = read(project, '.claude', 'skills', 'ia-core-issue', 'SKILL.md');
  const order = ['## 1. Architect', '## 2. Human plan approval', 'mode **write**', '`ia-designer`', '## 4. Implementers', '`ia-security`', '`ia-reviewer`', 'mode **run**'].map((marker) => skill.indexOf(marker));
  assert.ok(order.every((position, index) => position >= 0 && (index === 0 || position > order[index - 1])), `pipeline order in SKILL.md: ${order}`);
  assert.match(skill, /Run `ia-core check \.`[\s\S]*exit 6[\s\S]*exit 3[\s\S]*exit 4/, 'preflight runs the self-updating check');
  assert.match(skill, /check \.` \(global CLI, not `\.ia-core\/bin`\)/, 'preflight names the global CLI, not the vendored runtime');
  assert.ok(skill.includes(`npm install -g ${PACKAGE.name}`), 'the skill names the published package');
  assert.match(skill, /then set `status: in-progress`/, 'the guard keys on the status set at plan approval');
  assert.match(skill, /usage --issue <ID> --write[\s\S]*verify --issue <ID>/, 'handoff stamps usage, then verifies the record');
  assert.ok(existsSync(join(project, '.claude', 'skills', 'ia-core-issue', 'reference', 'issue-record.md')));
  assert.ok(existsSync(join(project, '.claude', 'skills', 'ia-core-issue', 'reference', 'definition-of-done.md')));
  assert.match(read(project, '.claude', 'agents', 'ia-implementer.md'), /OpenAPI/);
  assert.match(read(project, '.claude', 'agents', 'ia-tester.md'), /Mode: write[\s\S]*Mode: run/);

  assert.deepEqual(manifest.models, { claude: { strong: 'opus', medium: 'sonnet', cheap: 'haiku' }, codex: { strong: 'gpt-6-astra', medium: 'gpt-6.1-sol', cheap: 'gpt-6-luna' }, antigravity: { strong: 'pro', medium: '', cheap: 'flash' } });
  assert.match(read(project, '.claude', 'agents', 'ia-architect.md'), /^model: opus$/m);
  assert.match(read(project, '.claude', 'agents', 'ia-reviewer.md'), /^model: sonnet$/m);
  assert.match(read(project, '.claude', 'agents', 'ia-implementer.md'), /^model: haiku$/m);
  assert.doesNotMatch(read(project, '.claude', 'agents', 'ia-implementer.md'), /\{\{/, 'placeholders are resolved');

  const managed = readJson(project, '.ia-core', 'managed-files.json');
  assert.equal(managed.coreVersion, VERSION);
  assert.deepEqual(managed.adapters, ['claude']);
  assert.ok(!managed.files.some((file) => file.path === 'CLAUDE.md'), 'skipped file is not managed');
  assert.equal(managed.files.length, AGENTS.length + 5, 'runtime, README.ia-core.md, skill files, agents');
  assert.deepEqual(Object.keys(managed), ['schemaVersion', 'coreVersion', 'adapters', 'files'], 'no timestamp: the same version gives the same file on every machine');
  assert.ok(managed.files.some((file) => file.path === '.ia-core/bin/ia-core.mjs'), 'the project runtime is vendored and managed');
  assert.equal(spawnSync(process.execPath, [join(project, '.ia-core', 'bin', 'ia-core.mjs'), 'version'], { encoding: 'utf8' }).stdout.trim(), VERSION, 'the vendored runtime runs without the Core');
  assert.deepEqual([manifest.enforcement, manifest.budget, manifest.pricing], [{ mode: 'warn', exempt: [] }, { tokensPerIssue: 0, orchestratorContext: 150000, orchestratorTokens: 20000000 }, {}]);
  assert.equal(read(project, '.ia-core', '.gitignore'), '# Local state, never versioned.\nbypass.json\nupdates/\nruns/.live.json\nruns/*/events.jsonl\nruns/*/.warned.json\n');
  assert.match(output, /Claude Code hooks installed in \.claude\/settings\.json/);
  const hooks = readJson(project, '.claude', 'settings.json').hooks;
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'PreToolUse', 'SubagentStop', 'Stop']);
  assert.deepEqual(hooks.PreToolUse, [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Agent|Task|Read|Grep|Glob|Skill', hooks: [{ type: 'command', command: 'node', args: ['-e', "const f=process.argv[1];if(!require('fs').existsSync(f))process.exit(0);import(require('url').pathToFileURL(f).href)", '${CLAUDE_PROJECT_DIR}/.ia-core/bin/ia-core.mjs', 'hook'] }] }]);
  assert.equal(hooks.SubagentStop[0].matcher, '^ia-');

  run(['validate', project]);
  assert.match(run(['check', project]), /up to date/);

  // The project memory: the project's file, read by every agent (one section in its prompt, every tool).
  assert.deepEqual(manifest.memory, { maxNotes: 40 });
  assert.match(read(project, '.ia-core', 'memory.md'), /^# Memória do projeto\n[\s\S]*## Fixas\n\n## Aprendidas\n$/);
  for (const name of AGENTS) assert.match(read(project, '.claude', 'agents', `${name}.md`), /\n## Project memory\nIf `\.ia-core\/memory\.md` exists, read it before you start[\s\S]*`Memory: <fact>`/);

  // The block is IA-Core's and the rest the team's: update rewrites only the block, and check notices a stale one.
  writeFileSync(join(project, 'CLAUDE.md'), `${instructions.replace('# IA-Core\n', '# IA-Core antigo\n')}- use pnpm\n`);
  assert.match(run(['check', project, '--no-update'], 3), /CLAUDE\.md \(IA-Core block missing or out of date\)/);
  run(['update', project]);
  assert.equal(read(project, 'CLAUDE.md'), `${instructions}- use pnpm\n`);

  // Fail open: on a branch that predates the vendored runtime, the hook must no-op, not crash with MODULE_NOT_FOUND.
  const guard = hooks.PreToolUse[0].hooks[0].args[1];
  const missing = spawnSync(process.execPath, ['-e', guard, join(project, 'no', 'ia-core.mjs'), 'hook'], { encoding: 'utf8', input: '{"hook_event_name":"PreToolUse"}' });
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.equal(missing.stderr.trim(), '', 'no error output when the runtime is absent');
}));

test('init --adapters antigravity installs Antigravity custom agents, sharing AGENTS.md and the skill with Codex', () => workspace((project) => {
  run(['init', project, '--adapters', 'antigravity']);
  assert.ok(!existsSync(join(project, '.claude')) && !existsSync(join(project, '.codex')) && !existsSync(join(project, 'CLAUDE.md')));
  assert.match(read(project, 'AGENTS.md'), /^<!-- ia-core:start[\s\S]*\.agents\/skills\/ia-core-issue\/SKILL\.md[\s\S]*subagent mechanism[\s\S]*<!-- ia-core:end -->\n$/);
  assert.match(read(project, '.agents', 'skills', 'ia-core-issue', 'SKILL.md'), /^name: ia-core-issue$/m);
  const architect = read(project, '.agents', 'agents', 'ia-architect.md');
  assert.match(architect, /^---\nname: ia-architect\ndescription: .+\ntools:\n  - view_file\n  - grep_search\n  - find_by_name\n  - list_dir\n  - write_to_file\nsubagent: true\nmainAgent: false\nmodel: pro\n---\n\nYou are/);
  assert.doesNotMatch(architect, /run_command|replace_file_content/, 'the architect keeps its read-and-report tools');
  assert.match(read(project, '.agents', 'agents', 'ia-implementer.md'), /  - replace_file_content\n  - multi_replace_file_content\n  - write_to_file\n  - run_command\nsubagent: true\nmainAgent: false\nmodel: flash\n/);
  assert.match(read(project, '.agents', 'agents', 'ia-reviewer.md'), /^model: inherit$/m, 'empty tier → the session model');
  for (const name of AGENTS) assert.doesNotMatch(read(project, '.agents', 'agents', `${name}.md`), /\{\{|^tools: /m);
  assert.deepEqual(readJson(project, '.ia-core', 'managed-files.json').adapters, ['antigravity']);
  assert.match(run(['check', project, '--no-update']), /up to date/);

  // Antigravity workspace hooks: one named entry, other hooks kept; the command finds the runtime from .agents/ through the shell.
  const hooks = readJson(project, '.agents', 'hooks.json');
  assert.deepEqual(Object.keys(hooks['ia-core']), ['SessionStart', 'PreToolUse', 'Stop']);
  assert.match(hooks['ia-core'].PreToolUse[0].matcher, /^read_file\|write_file\|edit_file\|run_command\|invoke_subagent\|/);
  writeFileSync(join(project, '.agents', 'hooks.json'), JSON.stringify({ 'my-linter': { PostToolUse: [] }, 'ia-core': {} }));
  assert.match(run(['check', project, '--no-update'], 3), /\.agents\/hooks\.json \(IA-Core hooks missing\)/);
  run(['update', project]);
  assert.deepEqual(Object.keys(readJson(project, '.agents', 'hooks.json')), ['my-linter', 'ia-core']);
  const command = readJson(project, '.agents', 'hooks.json')['ia-core'].PreToolUse[0].hooks[0].command;
  const shell = (cwd, payload) => spawnSync(command, { shell: true, cwd, encoding: 'utf8', input: JSON.stringify(payload) });
  const answer = shell(join(project, '.agents'), { hookEventName: 'PreToolUse', conversationId: 'a', rootConversationId: 'a', toolCall: { name: 'read_file', args: { Path: 'x' } } });
  assert.equal(answer.status, 0, answer.stderr);
  assert.deepEqual(JSON.parse(answer.stdout), { decision: 'allow' });
  assert.deepEqual(JSON.parse(shell(tmpdir(), { hookEventName: 'Stop' }).stdout), {}, 'no runtime above the directory: no decision');

  // Adding Codex later reuses AGENTS.md and the skill, and only adds its own agents.
  run(['update', project, '--adapters', 'codex']);
  const managed = readJson(project, '.ia-core', 'managed-files.json');
  assert.deepEqual(managed.adapters, ['antigravity', 'codex']);
  assert.equal(managed.files.length, 1 + 1 + 3 + AGENTS.length * 2, 'runtime, README.ia-core.md, skill files, agents of both tools');
  assert.match(run(['init', join(project, '..', 'all-adapters'), '--adapters', 'all']), /adapters: claude, codex, antigravity/);
}));

test('init --adapters codex installs Codex custom agents with tiered models, creating the directory', () => workspace((project) => {
  assert.ok(!existsSync(project));
  assert.match(run(['init', project, '--adapters', 'codex']), /Created project directory/);
  assert.ok(!existsSync(join(project, 'CLAUDE.md')));
  assert.ok(!existsSync(join(project, '.claude')));
  assert.match(read(project, 'AGENTS.md'), /subagent mechanism/);
  assert.match(read(project, '.codex', 'agents', 'ia_tester.toml'), /## Project memory/);
  const architect = read(project, '.codex', 'agents', 'ia_architect.toml');
  assert.match(architect, /^name = "ia_architect"$/m);
  assert.match(architect, /^description = "/m);
  assert.match(architect, /^model = "gpt-6-astra"$/m);
  assert.match(architect, /^developer_instructions = "/m);
  assert.match(read(project, '.codex', 'agents', 'ia_reviewer.toml'), /^model = "gpt-6\.1-sol"$/m);
  assert.match(read(project, '.codex', 'agents', 'ia_implementer.toml'), /^model = "gpt-6-luna"$/m);
  assert.ok(existsSync(join(project, '.agents', 'skills', 'ia-core-issue', 'reference', 'definition-of-done.md')));
  assert.deepEqual(readJson(project, '.ia-core', 'managed-files.json').adapters, ['codex']);
  assert.ok(existsSync(join(project, '.ia-core', 'bin', 'ia-core.mjs')), 'the project runtime is installed for every adapter');
  assert.ok(!existsSync(join(project, '.claude', 'settings.json')), 'Claude Code hooks are only installed with the claude adapter');
  run(['init', project, '--adapters', 'opencode'], 1);
  run(['init', project, '--adapters', 'bogus'], 1);
}));

test('update turns a 0.9 whole-file CLAUDE.md into the marked block and takes over README.ia-core.md', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project]);
  const manifestPath = join(project, '.ia-core', 'managed-files.json');
  const manifest = readJson(manifestPath);
  // What 0.9 left: CLAUDE.md managed whole (here with a line the team added), README.ia-core.md written once and not managed.
  const old = '# IA-Core\n\nOld IA-Core text.\n';
  writeFileSync(join(project, 'CLAUDE.md'), `${old}- our rule\n`);
  manifest.files.push({ path: 'CLAUDE.md', sha256: createHash('sha256').update(old).digest('hex') });
  manifest.files = manifest.files.filter((file) => file.path !== 'README.ia-core.md');
  manifest.coreVersion = '0.9.0';
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  writeFileSync(join(project, 'README.ia-core.md'), '# old guide\n');

  const check = run(['check', project, '--no-update'], 3);
  assert.match(check, /CLAUDE\.md \(IA-Core block missing or out of date\)/);
  assert.match(check, /README\.ia-core\.md \(new\)/);
  assert.doesNotMatch(check, /CLAUDE\.md \(no longer shipped\)/);
  const update = run(['update', project]);
  assert.match(update, /CLAUDE\.md had edits/);
  assert.match(read(project, 'CLAUDE.md'), /^<!-- ia-core:start[\s\S]*<!-- ia-core:end -->\n$/, 'the block alone; the edits are in the backup');
  const backups = join(project, '.ia-core', 'updates', 'backups', update.match(/backups\/([^/]+)\//)[1]);
  assert.equal(read(backups, 'CLAUDE.md'), `${old}- our rule\n`);
  assert.equal(read(backups, 'README.ia-core.md'), '# old guide\n');
  assert.equal(read(project, 'README.ia-core.md'), read('templates', 'project', 'README.ia-core.md'));
  const after = readJson(manifestPath).files.map((file) => file.path);
  assert.ok(after.includes('README.ia-core.md') && !after.includes('CLAUDE.md'));
  assert.match(run(['check', project]), /up to date/);
}));

test('check reports outdated installs and update migrates them with backups', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project]);
  const manifestPath = join(project, '.ia-core', 'managed-files.json');

  // Simulate an install made by an older IA-Core: old version, a retired agent still managed, a stale hash.
  const manifest = readJson(manifestPath);
  manifest.coreVersion = '0.1.0';
  manifest.files.find((file) => file.path === '.claude/agents/ia-reviewer.md').sha256 = 'stale';
  manifest.files.push({ path: '.claude/agents/ia-test-planner.md', sha256: 'old' });
  writeFileSync(join(project, '.claude', 'agents', 'ia-test-planner.md'), '# retired\n');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  writeFileSync(join(project, '.claude', 'agents', 'ia-security.md'), '# edited locally\n');
  const project2 = readJson(project, 'ia-core.json'); delete project2.commands; delete project2.enforcement; delete project2.budget; delete project2.pricing; project2.coreVersion = '0.1.0';
  writeFileSync(join(project, 'ia-core.json'), JSON.stringify(project2));

  const check = run(['check', project, '--no-update'], 3);
  assert.match(check, /outdated \(installed 0\.1\.0/);
  assert.match(check, /ia-reviewer\.md/);
  assert.match(check, /ia-test-planner\.md \(no longer shipped\)/);
  assert.match(check, /modified locally.*ia-security\.md/);
  assert.match(check, /update/);
  run(['validate', project], 1);

  const update = run(['update', project]);
  assert.match(update, /Updated IA-Core 0\.1\.0 -> /);
  assert.match(update, /Removed \(no longer shipped\): \.claude\/agents\/ia-test-planner\.md/);
  assert.ok(!existsSync(join(project, '.claude', 'agents', 'ia-test-planner.md')));
  assert.match(read(project, '.claude', 'agents', 'ia-security.md'), /IA-Core Security Reviewer/, 'local edit replaced by template');
  const log = JSON.parse(read(project, '.ia-core', 'updates', update.match(/backups\/([^/]+)\//)[1] + '.json'));
  assert.ok(log.backups.some((path) => path.endsWith('ia-security.md')), 'local edit was backed up');
  assert.ok(log.backups.some((path) => path.endsWith('ia-test-planner.md')), 'removed file was backed up');
  assert.deepEqual(readJson(project, 'ia-core.json').commands, { test: '', lint: '', typecheck: '', build: '' }, 'missing commands block is added');
  assert.deepEqual(readJson(project, 'ia-core.json').models.claude, { strong: 'opus', medium: 'sonnet', cheap: 'haiku' }, 'missing models block is added');
  assert.equal(readJson(project, 'ia-core.json').coreVersion, VERSION);
  assert.deepEqual(readJson(project, 'ia-core.json').enforcement, { mode: 'warn', exempt: [] }, 'settings added in 0.3 are migrated in, non-blocking by default');
  assert.deepEqual(readJson(project, 'ia-core.json').budget, { tokensPerIssue: 0, orchestratorContext: 150000, orchestratorTokens: 20000000 }, 'budget keys added later are migrated in');
  assert.equal(readJson(manifestPath).coreVersion, VERSION);
  run(['validate', project]);
  assert.match(run(['check', project]), /up to date/);

  run(['update', project, '--adapters', 'codex']);
  assert.ok(existsSync(join(project, '.codex', 'agents', 'ia_implementer.toml')));
  assert.deepEqual(readJson(manifestPath).adapters, ['claude', 'codex']);
  assert.match(run(['check', project]), /up to date/);

  // An install made with the retired opencode adapter: ignore the adapter, remove its files with backup.
  const withOpencode = readJson(manifestPath);
  withOpencode.adapters.push('opencode');
  withOpencode.files.push({ path: '.opencode/agents/ia-architect.md', sha256: 'x' });
  writeFileSync(manifestPath, JSON.stringify(withOpencode, null, 2));
  mkdirSync(join(project, '.opencode', 'agents'), { recursive: true });
  writeFileSync(join(project, '.opencode', 'agents', 'ia-architect.md'), '# old\n');
  const legacyCheck = run(['check', project, '--no-update'], 3);
  assert.match(legacyCheck, /no longer supported.*opencode/);
  assert.match(legacyCheck, /\.opencode\/agents\/ia-architect\.md \(no longer shipped\)/);
  const migrated = run(['update', project]);
  assert.match(migrated, /Removed \(no longer shipped\): \.opencode\/agents\/ia-architect\.md/);
  assert.ok(!existsSync(join(project, '.opencode')), 'emptied directories are removed too');
  assert.deepEqual(readJson(manifestPath).adapters, ['claude', 'codex']);
  assert.match(run(['check', project]), /up to date/);
}));

test('changing ia-core.json models marks agents outdated and update re-renders them per adapter', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project, '--adapters', 'all']);
  const path = join(project, 'ia-core.json');
  const manifest = readJson(path);
  manifest.models = {
    claude: { strong: 'claude-opus-5-5', medium: 'sonnet', cheap: '' },
    codex: { strong: 'gpt-6.1-sol', medium: '' },
  };
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  run(['validate', project]);

  const check = run(['check', project, '--no-update'], 3);
  assert.match(check, /ia-architect\.md/);
  assert.match(check, /ia_reviewer\.toml/);
  assert.doesNotMatch(check, /ia_implementer\.toml/, 'unchanged tier (missing key keeps the default) is not reported');
  assert.doesNotMatch(check, /SKILL\.md/, 'non-agent files are unaffected');

  run(['update', project]);
  assert.match(read(project, '.claude', 'agents', 'ia-architect.md'), /^model: claude-opus-5-5$/m);
  assert.match(read(project, '.claude', 'agents', 'ia-implementer.md'), /^model: inherit$/m, 'empty tier → inherit');
  assert.match(read(project, '.codex', 'agents', 'ia_architect.toml'), /^model = "gpt-6\.1-sol"$/m);
  assert.doesNotMatch(read(project, '.codex', 'agents', 'ia_reviewer.toml'), /^model = /m, 'empty tier → no model line → inherits session');
  assert.match(read(project, '.codex', 'agents', 'ia_implementer.toml'), /^model = "gpt-6-luna"$/m, 'missing tier key → default');
  assert.match(run(['check', project]), /up to date/);
}));

test('check fails with exit 4 when .ia-core is ignored by git', { skip: !gitAvailable && 'git not available' }, () => workspace((project) => {
  mkdirSync(project);
  git(project, ['init', '-q']);
  writeFileSync(join(project, '.gitignore'), '.ia-core/\n');
  assert.match(run(['init', project]), /WARNING: \.ia-core is ignored by git/);
  assert.match(run(['check', project], 4), /ignored by git/);
  writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
  assert.match(run(['check', project]), /\.ia-core is versioned/);
}));

test('summary lists issue records from frontmatter and task checkboxes', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project]);
  const issues = join(project, '.ia-core', 'issues');
  assert.match(run(['summary', project]), /No issue records/);
  writeFileSync(join(issues, 'WI-001.md'), '---\nid: WI-001\ntitle: Landing page da cotação\nstatus: in-progress\nphase: implementation\nremediation: 1\nupdated: 2026-11-07\n---\n\n# WI-001\n\n## Plano\n- [x] T01 — cliente\n- [ ] T02 — tabela\n- [ ] T03 — página\n\n## Critérios de aceite\n- [x] CA1 — ignored by task count\n\n## Histórico\n- 2026-11-07 · 01 · ia-architect (opus) · ok · runs/WI-001/01-architect.md\n- 2026-11-07 · 02 · humano · plano v1 aprovado\n- 2026-11-07 · 04 · ia-implementer (haiku) · T01 ok · runs/WI-001/04-implementer-A.md\n\n## Limitações e handoff\n- nada\n');
  writeFileSync(join(issues, 'WI-002.md'), '---\nid: WI-002\ntitle: "Health endpoint"\nstatus: ready-for-human-review\nphase: handoff\nupdated: 2026-11-08\n---\n\n## Plano\n- [x] T01 — rota\n');
  writeFileSync(join(issues, 'WI-001.design.md'), '# design\n');
  const output = run(['summary', project]);
  const lines = output.trim().split('\n');
  assert.equal(lines.length, 4, output);
  assert.match(lines[1], /^ID\s+STATUS\s+PHASE\s+TASKS\s+REM\s+STEPS\s+LAST\s+TOKENS\s+UPDATED\s+TITLE$/);
  assert.match(lines[2], /^WI-001\s+in-progress\s+implementation\s+1\/3\s+1\s+3\s+04 ia-implementer\s+—\s+2026-11-07\s+Landing page da cotação$/);
  assert.match(lines[3], /^WI-002\s+ready-for-human-review\s+handoff\s+1\/1\s+0\s+—\s+—\s+—\s+2026-11-08\s+Health endpoint$/);
}));

test('validate rejects malformed manifests', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project]);
  const path = join(project, 'ia-core.json');
  const valid = readJson(path);
  writeFileSync(path, JSON.stringify({ ...valid, commands: { test: 1 } }));
  assert.match(run(['validate', project], 1), /commands\.test must be a string/);
  writeFileSync(path, JSON.stringify({ ...valid, git: { commitPerTask: 'yes' } }));
  assert.match(run(['validate', project], 1), /commitPerTask must be a boolean/);
  writeFileSync(path, JSON.stringify({ ...valid, models: { claude: { strong: 1 }, opencode: {}, codex: { huge: 'x' } } }));
  const output = run(['validate', project], 1);
  assert.match(output, /models\.claude\.strong must be a string/);
  assert.match(output, /models\.opencode: unknown adapter/);
  assert.match(output, /models\.codex\.huge: unknown tier/);
  writeFileSync(path, JSON.stringify({ ...valid, enforcement: { mode: 'strict', exempt: 'docs' }, budget: { tokensPerIssue: -1 }, pricing: { haiku: { input: 1 } } }));
  const governance = run(['validate', project], 1);
  assert.match(governance, /enforcement\.mode must be one of off, warn, block/);
  assert.match(governance, /enforcement\.exempt must be a list/);
  assert.match(governance, /budget\.tokensPerIssue must be a number/);
  assert.match(governance, /pricing\.haiku must have input, output, cacheWrite and cacheRead/);
  writeFileSync(path, JSON.stringify({ ...valid, enforcement: { mode: 'block', exempt: ['docs/'] }, budget: { tokensPerIssue: 2000000 }, pricing: { haiku: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 } } }));
  run(['validate', project]);
  writeFileSync(path, '{ not json');
  run(['validate', project], 1);
}));

test('Claude Code hooks are merged into an existing settings.json and restored by update', () => workspace((project) => {
  mkdirSync(join(project, '.claude'), { recursive: true });
  const settingsPath = join(project, '.claude', 'settings.json');
  const own = { permissions: { allow: ['Bash(npm test)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './guard.sh' }] }], PostToolUse: [{ hooks: [{ type: 'command', command: './fmt.sh' }] }] } };
  writeFileSync(settingsPath, JSON.stringify(own));
  run(['init', project]);
  const merged = readJson(settingsPath);
  assert.deepEqual(merged.permissions, own.permissions, 'everything else in the file is kept');
  assert.deepEqual(merged.hooks.PostToolUse, own.hooks.PostToolUse);
  assert.deepEqual(merged.hooks.PreToolUse[0], own.hooks.PreToolUse[0], 'other tools\' hooks stay first');
  assert.equal(merged.hooks.PreToolUse.length, 2);
  assert.match(run(['check', project]), /up to date/);
  const before = read(settingsPath);
  run(['update', project]);
  assert.equal(read(settingsPath), before, 'merging again changes nothing');

  merged.hooks.PreToolUse.pop(); delete merged.hooks.Stop;
  writeFileSync(settingsPath, JSON.stringify(merged, null, 2));
  assert.match(run(['check', project, '--no-update'], 3), /\.claude\/settings\.json \(IA-Core hooks missing\)/);
  assert.match(run(['update', project]), /Claude Code hooks installed/);
  assert.equal(readJson(settingsPath).hooks.PreToolUse.length, 2);
  assert.match(run(['check', project]), /up to date/);

  writeFileSync(settingsPath, '{ broken');
  assert.match(run(['check', project], 3), /not a valid JSON object/);
  assert.match(run(['update', project]), /WARNING: \.claude\/settings\.json is not a valid JSON object/);
  assert.equal(read(settingsPath), '{ broken', 'a file IA-Core cannot parse is never overwritten');
}));

test('init installs the git commit-msg hook in the clone and check notices when it is gone', { skip: !gitAvailable && 'git not available' }, () => workspace((project) => {
  mkdirSync(project);
  git(project, ['init', '-q']);
  assert.match(run(['init', project]), /Git commit-msg hook installed: .*\.git\/hooks\/commit-msg/);
  const hook = join(project, '.git', 'hooks', 'commit-msg');
  assert.match(read(hook), /^#!\/bin\/sh\n# ia-core commit-msg hook[\s\S]*exec node "\$root\/\.ia-core\/bin\/ia-core\.mjs" commit-msg "\$1"\n$/);
  assert.match(run(['check', project]), /up to date/);

  rmSync(hook);
  assert.match(run(['check', project, '--no-update'], 3), /git commit-msg hook \(not installed in this clone\)/);
  // A fresh clone: check installs the hook by itself, and nothing the session loaded changed, so the run goes on.
  assert.match(run(['check', project]), /updating this project[\s\S]*up to date/);
  assert.ok(existsSync(hook));
  assert.match(run(['check', project]), /^IA-Core: up to date/);

  // Enforcement off: the hook is not required. Another tool's hook: reported, never overwritten, never a failure.
  rmSync(hook);
  const manifest = readJson(project, 'ia-core.json');
  writeFileSync(join(project, 'ia-core.json'), JSON.stringify({ ...manifest, enforcement: { mode: 'off', exempt: [] } }));
  assert.match(run(['check', project]), /up to date/);
  writeFileSync(join(project, 'ia-core.json'), JSON.stringify(manifest));
  writeFileSync(hook, '#!/bin/sh\nexit 0\n');
  assert.match(run(['check', project]), /another tool owns the git commit-msg hook/);
  assert.match(run(['update', project]), /Git commit-msg hook not installed/);
  assert.equal(read(hook), '#!/bin/sh\nexit 0\n');
}));

test('the tech lead skill installs into the user folder, never into a project or the public CLI', () => workspace((project) => {
  const claudeHome = join(project, '..', 'claude-home');
  const install = (expected = 0) => {
    const result = spawnSync(process.execPath, [resolve('templates/tech-lead/install.mjs')], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome } });
    assert.equal(result.status, expected, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  };
  const skillFile = join(claudeHome, 'skills', 'ia-core-spec', 'SKILL.md');
  assert.match(install(), /Installed the ia-core-spec skill/);
  assert.equal(read(skillFile), read('templates', 'tech-lead', 'ia-core-spec', 'SKILL.md'));
  for (const file of ['spec-format.md', 'github-issue.md']) assert.ok(existsSync(join(claudeHome, 'skills', 'ia-core-spec', 'reference', file)));
  assert.ok(existsSync(join(claudeHome, 'ia-core', 'specs')), 'the private specs folder exists before the first run');
  assert.match(install(), /already current/);

  // A local edit is backed up before the skill is refreshed.
  writeFileSync(skillFile, '# edited\n');
  const refreshed = install();
  const backup = refreshed.match(/Previous versions saved under (.+)/)[1].trim();
  assert.equal(read(backup, 'SKILL.md'), '# edited\n');
  assert.match(read(skillFile), /^name: ia-core-spec$/m);

  // Developers' projects never receive it: not installed, not managed, not mentioned.
  run(['init', project, '--adapters', 'all']);
  assert.ok(!existsSync(join(project, '.claude', 'skills', 'ia-core-spec')));
  assert.ok(!existsSync(join(project, '.agents', 'skills', 'ia-core-spec')));
  assert.ok(!readJson(project, '.ia-core', 'managed-files.json').files.some((file) => file.path.includes('ia-core-spec')));
  for (const file of ['README.ia-core.md', 'CLAUDE.md', 'AGENTS.md']) assert.doesNotMatch(read(project, file), /ia-core-spec/);
  run(['update', project]);
  assert.ok(!existsSync(join(project, '.claude', 'skills', 'ia-core-spec')));
  assert.doesNotMatch(run([]), /spec/i, 'the CLI developers install does not mention it');
  run(['install-spec'], 2);

  // The contract of the skill, as agreed with the tech lead.
  const skill = read(skillFile);
  assert.match(skill, /^disable-model-invocation: true$/m, 'only runs when the tech lead invokes it');
  assert.match(skill, /batches of \*\*at most four\*\* questions/);
  assert.match(skill, /~\/\.claude\/ia-core\/specs\/<project>\/<slug>\.md/);
  assert.match(skill, /Never write a spec inside the repository/);
  assert.match(skill, /never overwrite or edit the spec of an earlier run/);
  const phases = ['## 1. Purpose and context', '## 2. Interview', '## 3. Neutral spec — first approval', '## 4. GitHub issue — second approval'].map((heading) => skill.indexOf(heading));
  assert.ok(phases.every((position, index) => position > 0 && (index === 0 || position > phases[index - 1])), `phase order: ${phases}`);
  const issue = read(claudeHome, 'skills', 'ia-core-spec', 'reference', 'github-issue.md');
  assert.match(issue, /gh --version[\s\S]*gh auth status[\s\S]*winget install --id GitHub\.cli[\s\S]*gh auth login/);
  assert.match(issue, /\.github\/ISSUE_TEMPLATE\/[\s\S]*Validation[\s\S]*most recent open issues/);
  assert.match(issue, /never edits, closes or comments on an existing one/);
  assert.ok(issue.indexOf('ask for approval') < issue.indexOf('gh issue create'), 'the issue text is approved before it is created');
  const words = skill.split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 520, `ia-core-spec SKILL.md: ${words} words, ceiling 520`);
}));

test('check updates an outdated project by itself, asks for a restart, and never downgrades', () => workspace((project) => {
  mkdirSync(project);
  run(['init', project]);
  const manifestPath = join(project, '.ia-core', 'managed-files.json');
  const stale = readJson(manifestPath);
  stale.coreVersion = '0.1.0';
  stale.files.find((file) => file.path === '.claude/agents/ia-reviewer.md').sha256 = 'stale';
  const outdate = () => { writeFileSync(manifestPath, JSON.stringify(stale, null, 2)); writeFileSync(join(project, '.claude', 'agents', 'ia-reviewer.md'), '# reviewer from an older IA-Core\n'); };
  outdate();
  writeFileSync(join(project, '.ia-core', 'config.json'), JSON.stringify({ coreVersion: '0.1.0', coreSource: 'D:/old/checkout', issuesDirectory: '.ia-core/issues' }));
  writeFileSync(join(project, '.ia-core', '.gitignore'), 'bypass.json\n');

  const output = run(['check', project], 6);
  assert.match(output, /outdated \(installed 0\.1\.0[\s\S]*updating this project\.[\s\S]*Updated IA-Core 0\.1\.0 -> [\s\S]*up to date[\s\S]*Restart the session/);
  assert.deepEqual(readJson(project, '.ia-core', 'config.json'), { coreVersion: VERSION, issuesDirectory: '.ia-core/issues' }, 'the old checkout path is dropped');
  assert.equal(read(project, '.ia-core', '.gitignore'), 'bypass.json\nupdates/\nruns/.live.json\nruns/*/events.jsonl\nruns/*/.warned.json\n', 'update logs and backups stay on the machine');
  assert.match(run(['check', project]), /^IA-Core: up to date/, 'the next run goes straight on');

  // Two developers updating to the same version must not produce a git conflict.
  const first = read(manifestPath);
  outdate();
  run(['check', project], 6);
  assert.equal(read(manifestPath), first);

  // Only the version stamp is behind and every file is already current: nothing the session loaded changed, so no restart.
  writeFileSync(manifestPath, JSON.stringify({ ...readJson(manifestPath), coreVersion: '0.1.0' }, null, 2));
  assert.match(run(['check', project]), /updating this project[\s\S]*All managed files were already current[\s\S]*up to date/);

  // A teammate already moved the project to a newer IA-Core: this CLI must not write its older files over it.
  const ahead = readJson(manifestPath); ahead.coreVersion = '99.0.0';
  writeFileSync(manifestPath, JSON.stringify(ahead, null, 2));
  const before = read(project, '.claude', 'agents', 'ia-architect.md');
  assert.match(run(['check', project], 3), /updated with IA-Core 99\.0\.0, newer than the installed CLI/);
  assert.match(run(['update', project], 1), /newer than this CLI/);
  assert.equal(read(project, '.claude', 'agents', 'ia-architect.md'), before);
  assert.equal(readJson(manifestPath).coreVersion, '99.0.0');
}));

/** This package as npm lays it out after `npm install -g`, plus a fake `npm` that records how it was called. */
function installedCopy(tmp, { latest, bump }) {
  const modules = join(tmp, 'prefix', 'lib', 'node_modules');
  const root = join(modules, PACKAGE.name);
  const copy = (from, to) => {
    if (statSync(from).isDirectory()) { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) copy(join(from, name), join(to, name)); }
    else copyFileSync(from, to);
  };
  for (const part of ['dist', join('templates', 'project'), 'package.json']) copy(resolve(part), join(root, part));
  const bin = join(tmp, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  const log = join(tmp, 'npm-calls.log');
  writeFileSync(join(bin, 'fake-npm.mjs'), `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
if (args[0] === 'view') { ${latest ? `console.log(${JSON.stringify(latest)});` : 'process.exit(1);'} }
if (args[0] === 'root') console.log(${JSON.stringify(modules)});
if (args[0] === 'install' && ${JSON.stringify(Boolean(bump))}) {
  const file = ${JSON.stringify(join(root, 'package.json'))};
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: ${JSON.stringify(bump ?? '')} }));
}
`);
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-npm.mjs')}" "$@"\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  writeFileSync(join(bin, 'npm.cmd'), `@"${process.execPath}" "${join(bin, 'fake-npm.mjs')}" %*\r\n`);
  const home = join(tmp, 'home');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, PATH: `${bin}${onWindows ? ';' : ':'}${process.env.PATH}`, HOME: home, USERPROFILE: home };
  delete env.IA_CORE_NO_SELF_UPDATE; delete env.IA_CORE_SELF_UPDATED;
  const installed = (args, expected = 0, extra = {}) => {
    const result = spawnSync(process.execPath, [join(root, 'dist', 'cli.js'), ...args], { encoding: 'utf8', env: { ...env, ...extra } });
    assert.equal(result.status, expected, `installed ia-core ${args.join(' ')} → exit ${result.status}\n${result.stdout}${result.stderr}`);
    return result.stdout + result.stderr;
  };
  const calls = () => existsSync(log) ? read(log).trim().split('\n') : [];
  return { installed, calls, home };
}

test('an npm-installed CLI updates itself through npm before checking the project', () => workspace((project) => {
  const tmp = join(project, '..');
  const { installed, calls, home } = installedCopy(tmp, { latest: '9.9.9', bump: '9.9.9' });
  mkdirSync(project);
  installed(['init', project]);
  assert.deepEqual(calls(), [], 'init never touches the registry');

  const output = installed(['check', project]);
  assert.match(output, /a newer CLI is available \(9\.9\.9\); running npm install -g .*@latest[\s\S]*CLI updated .* -> 9\.9\.9[\s\S]*up to date/);
  assert.deepEqual(calls(), [`view ${PACKAGE.name} version`, 'root -g', `install -g ${PACKAGE.name}@latest`], 'one lookup, one install, no loop');
  assert.equal(readJson(home, '.ia-core', 'update-check.json').latest, '9.9.9');

  // The registry answer is cached for a day: the next run asks nothing unless a reason is already known.
  installed(['check', project, '--no-update']);
  installed(['check', project], 0, { IA_CORE_NO_SELF_UPDATE: '1' });
  assert.equal(calls().length, 3, '--no-update and IA_CORE_NO_SELF_UPDATE never call npm');
}));

test('a failed npm update does not stop the run, and a source checkout never updates itself', () => workspace((project) => {
  const tmp = join(project, '..');
  const { installed, calls } = installedCopy(tmp, { latest: '9.9.9', bump: null });
  mkdirSync(project);
  installed(['init', project]);
  const output = installed(['check', project]);
  assert.match(output, /could not update the CLI\. Run it yourself: npm install -g .*@latest\. Continuing with [\s\S]*up to date/);
  assert.equal(calls().filter((line) => line.startsWith('install')).length, 1);

  // A teammate's newer project version is a reason to update even when the registry lookup is cached or fails.
  const manifestPath = join(project, '.ia-core', 'managed-files.json');
  const ahead = readJson(manifestPath); ahead.coreVersion = '99.0.0';
  writeFileSync(manifestPath, JSON.stringify(ahead));
  assert.match(installed(['check', project], 3), /a newer CLI is available[\s\S]*could not update the CLI[\s\S]*newer than the installed CLI/);

  // This repository is a checkout, not an npm install: no registry, no npm.
  const checkout = spawnSync(process.execPath, [cli, 'check', project, '--no-update'], { encoding: 'utf8', env: { ...process.env, PATH: `${join(tmp, 'fake-bin')}${onWindows ? ';' : ':'}${process.env.PATH}` } });
  assert.match(checkout.stdout, /git pull && npm run build/);
  assert.equal(calls().filter((line) => line.startsWith('view')).length, 1, 'the checkout made no npm call');
}));

test('the npm package ships the pipeline and nothing of the tech lead tooling', () => {
  const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', shell: onWindows });
  assert.equal(packed.status, 0, packed.stderr);
  const files = JSON.parse(packed.stdout)[0].files.map((file) => file.path);
  for (const required of ['dist/cli.js', 'dist/runtime.js', 'dist/project.mjs', 'templates/project/CLAUDE.md', 'templates/project/.claude/skills/ia-core-issue/SKILL.md', 'templates/project/.claude/agents/ia-architect.md', 'schemas/manifest.schema.json', 'README.md', 'LICENSE', 'docs/architecture.md', 'CHANGELOG.md']) assert.ok(files.includes(required), `missing from the package: ${required}`);
  assert.deepEqual(files.filter((file) => /tech-lead|^tests\/|^src\/|backup|node_modules/.test(file)), []);
  for (const file of files.filter((name) => /\.(md|json|js|mjs)$/.test(name))) assert.doesNotMatch(read(file), /ia-core-spec|tech-lead/, `${file} mentions the tech lead tooling`);
  assert.equal(PACKAGE.private, undefined, 'publishable');
  assert.equal(PACKAGE.bin['ia-core'], 'dist/cli.js');
});

test('always-loaded instructions stay within their word budget', () => {
  // Every word here is paid on every session or every agent call. Raise a ceiling only on purpose.
  // 0.8.0 raised the skill (950 → 1100) and the agents (300 → 330) on purpose: the fresh-session, token and return rules
  // they gained keep the orchestrator's context small, which is where most of an issue's tokens went.
  const words = (...parts) => read('templates', 'project', ...parts).split(/\s+/).filter(Boolean).length;
  const budget = [[['CLAUDE.md'], 250], [['AGENTS.md'], 270], [['.claude', 'skills', 'ia-core-issue', 'SKILL.md'], 1100]];
  for (const name of AGENTS) budget.push([['.claude', 'agents', `${name}.md`], 330]);
  for (const [parts, ceiling] of budget) assert.ok(words(...parts) <= ceiling, `${parts.join('/')}: ${words(...parts)} words, ceiling ${ceiling}`);
});

test('cli usage: version, help and unknown command', () => {
  assert.equal(run(['version']).trim(), VERSION);
  assert.match(run([]), /Usage:/);
  assert.match(run(['nope'], 2), /Unknown command: nope/);
});

test('a custom flow renders the SKILL.md and update preserves it', () => workspace((project) => {
  run(['init', project]);
  assert.equal(
    read(project, '.claude', 'skills', 'ia-core-issue', 'SKILL.md'),
    read('templates', 'project', '.claude', 'skills', 'ia-core-issue', 'SKILL.md'),
    'the default flow installs the shipped SKILL.md',
  );
  const flow = JSON.parse(read('templates', 'flows', 'default.json'));
  flow.name = 'mine'; flow.readOnly = false; flow.loop.maxRemediation = 5;
  mkdirSync(join(project, '.ia-core', 'flows'), { recursive: true });
  writeFileSync(join(project, '.ia-core', 'flows', 'mine.json'), JSON.stringify(flow, null, 2));
  const cfg = readJson(project, 'ia-core.json'); cfg.flow = 'mine';
  writeFileSync(join(project, 'ia-core.json'), JSON.stringify(cfg, null, 2));
  run(['update', project]);
  const skill = read(project, '.claude', 'skills', 'ia-core-issue', 'SKILL.md');
  assert.match(skill, /max 5 cycles/);
  assert.match(skill, /After cycle 5/);
  assert.ok(existsSync(join(project, '.ia-core', 'flows', 'mine.json')), 'update keeps the custom flow file');
  assert.match(run(['check', project]), /up to date/);
}));
