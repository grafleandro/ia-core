import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The project runtime is tested the way projects run it: as the vendored copy .ia-core/bin/ia-core.mjs.
const built = resolve('dist/project.mjs');
const { shellDenial, VERSION } = await import(pathToFileURL(built).href);
const gitAvailable = !spawnSync('git', ['--version'], { encoding: 'utf8' }).error;
const skipGit = !gitAvailable && 'git not available';
const DAY = 86400;
const IDENTITY = { GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test' };
// Tests run inside coding tools too; a bypass must look like it comes from a human terminal unless a test says otherwise.
const humanEnv = () => { const env = { ...process.env, ...IDENTITY }; delete env.CLAUDECODE; delete env.CODEX_SANDBOX; delete env.CODEX_THREAD_ID; delete env.CLAUDE_PROJECT_DIR; return env; };

function workspace(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-project-'));
  try { fn(join(tmp, 'project'), tmp); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
/** A project with the vendored runtime and an ia-core.json; `settings` is merged into ia-core.json. */
function install(project, settings = {}) {
  mkdirSync(join(project, '.ia-core', 'bin'), { recursive: true });
  mkdirSync(join(project, '.ia-core', 'issues'), { recursive: true });
  copyFileSync(built, join(project, '.ia-core', 'bin', 'ia-core.mjs'));
  writeFileSync(join(project, 'ia-core.json'), JSON.stringify({ name: 'demo', version: '0.1.0', coreVersion: VERSION, description: 'demo', ...settings }, null, 2));
}
function core(project, args, { expected = 0, input, env } = {}) {
  const result = spawnSync(process.execPath, [join(project, '.ia-core', 'bin', 'ia-core.mjs'), ...args], { encoding: 'utf8', input, env: env ?? humanEnv(), cwd: project });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, expected, `ia-core ${args.join(' ')} → exit ${result.status}, expected ${expected}\n${output}`);
  return output;
}
function hook(project, payload, expected = 0) {
  return core(project, ['hook'], { expected, input: JSON.stringify(payload), env: { ...humanEnv(), CLAUDE_PROJECT_DIR: project } });
}
function git(cwd, args, { env = {}, expected = 0 } = {}) {
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: { ...humanEnv(), ...env } });
  assert.equal(result.status, expected, `git ${args.join(' ')} → exit ${result.status}\n${result.stdout}${result.stderr}`);
  return result.stdout + result.stderr;
}
function record(project, id, { status = 'in-progress', phase = 'implementation', branch = 'none', remediation = 0, extra = '', body } = {}) {
  const text = body ?? `## Plano\n- [x] T01 — cliente · \`src/a.js\`\n\n## Critérios de aceite\n- [x] CA1 — retorna cinco → \`tests/a.test.js::five\`\n\n## Verificação\n- \`npm test\` — 3/3 pass — 2026-11-10\n\n## Achados\n- [x] S1 (alta) — corrigido\n\n## Histórico\n- 2026-11-10 · 01 · ia-architect (opus) · ok · runs/${id}/01-architect.md\n- 2026-11-10 · 02 · humano · plano v1 aprovado\n\n## Limitações e handoff\n- Humano revisa e aceita.\n`;
  writeFileSync(join(project, '.ia-core', 'issues', `${id}.md`), `---\nid: ${id}\ntitle: Issue ${id}\nstatus: ${status}\nphase: ${phase}\nbranch: ${branch}\nremediation: ${remediation}\nupdated: 2026-11-10\n${extra}---\n\n# ${id}\n\n${text}`);
}
const read = (...parts) => readFileSync(join(...parts), 'utf8');
/** One transcript line per content block, as Claude Code writes them: the call's usage repeats on every line. */
function call(id, model, usage, blocks = [{ type: 'text', text: 'ok' }], extra = {}) {
  return blocks.map((block) => JSON.stringify({ type: 'assistant', isSidechain: false, ...extra, message: { id, model, role: 'assistant', content: [block], usage: usage && { input_tokens: usage[0], output_tokens: usage[1], cache_creation_input_tokens: usage[2], cache_read_input_tokens: usage[3] } } })).join('\n');
}
const user = (text) => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: text } });
const toolUse = (input, name = 'Write') => ({ type: 'tool_use', id: 'toolu_1', name, input });

test('usage: hooks record tokens per issue and per pipeline step from Claude Code transcripts', () => workspace((project, tmp) => {
  install(project, { budget: { tokensPerIssue: 5000 }, pricing: { haiku: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 } } });
  record(project, 'WI-001');
  record(project, 'WI-002', { status: 'ready-for-human-review', phase: 'handoff' });
  const sessions = join(tmp, 'claude', 'projects', 'demo');
  mkdirSync(join(sessions, 's1', 'subagents'), { recursive: true });
  const main = join(sessions, 's1.jsonl');
  const agent = join(sessions, 's1', 'subagents', 'agent-a1.jsonl');
  writeFileSync(agent, [
    user('Tasks T01. Run file: .ia-core/runs/WI-001/04-implementer-A.md'),
    call('msg_1', 'claude-haiku-5', [10, 100, 200, 1000], [{ type: 'thinking', thinking: '…' }, { type: 'text', text: 'a' }, { type: 'tool_use', id: 't', name: 'Edit', input: {} }]),
    call('msg_2', 'claude-haiku-5', [5, 50, 0, 1500]),
    call('msg_3', 'claude-haiku-5', null),
    call('msg_4', '<synthetic>', [0, 0, 0, 0]),
    'not json',
  ].join('\n'));
  writeFileSync(main, [
    user('/ia-core-issue WI-001'),
    call('m_0', 'claude-sonnet-5', [1, 10, 0, 100]),
    call('m_1', 'claude-sonnet-5', [2, 20, 300, 400], [{ type: 'text', text: 'creating' }, toolUse({ file_path: `${project}/.ia-core/issues/WI-001.md` })]),
    call('m_2', 'claude-sonnet-5', [3, 30, 0, 500]),
    call('m_side', 'claude-haiku-5', [999, 999, 999, 999], [{ type: 'text', text: 'x' }], { isSidechain: true }),
    call('m_3', 'claude-sonnet-5', [4, 40, 0, 600], [toolUse({ prompt: 'Review. Run file: .ia-core\\runs\\WI-002\\06-reviewer.md' }, 'Agent')]),
  ].join('\n'));

  const payload = { hook_event_name: 'SubagentStop', session_id: 's1', transcript_path: main, agent_id: 'a1', agent_type: 'ia-implementer', agent_transcript_path: agent };
  assert.equal(hook(project, payload), '', 'hooks are silent');
  hook(project, payload);
  const ledger = read(project, '.ia-core', 'runs', 'WI-001', 'usage.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(ledger.length, 2, 'recording twice with unchanged numbers appends nothing');
  const implementer = ledger.find((row) => row.run === '04-implementer-A');
  assert.deepEqual([implementer.input, implementer.output, implementer.cacheWrite, implementer.cacheRead], [15, 150, 200, 2500], 'a call written on three lines counts once');
  assert.equal(implementer.calls, 3);
  assert.equal(implementer.unknown, 1, 'a call without usage is unknown, never zero');
  assert.equal(implementer.agent, 'ia-implementer');
  const orchestrator = ledger.find((row) => row.run === '00-orchestrator');
  assert.deepEqual([orchestrator.input, orchestrator.output, orchestrator.cacheWrite, orchestrator.cacheRead], [6, 60, 300, 1000], 'main-session calls from /ia-core-issue (waiting for the first claim) until another issue is claimed; sidechain lines are skipped');
  const other = read(project, '.ia-core', 'runs', 'WI-002', 'usage.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual([other.length, other[0].input, other[0].cacheRead], [1, 4, 600], 'a Windows-style path attributes to its issue too');

  // Stop refreshes the orchestrator row; a growing session replaces the row instead of adding to it.
  writeFileSync(main, `${read(main)}\n${call('m_4', 'claude-sonnet-5', [1, 1, 0, 1], [toolUse({ file_path: '.ia-core/issues/WI-001.md' })])}`);
  hook(project, { hook_event_name: 'Stop', session_id: 's1', transcript_path: main });

  const line = core(project, ['usage', '--issue', 'WI-001', '--write']);
  assert.match(line, /IA-Core usage WI-001: 4\.2k tokens · in 22 · out 211 · cache-w 500 · cache-r 3\.5k · budget 85% of 5\.0k — above 80% · 1 call\(s\) unmeasured/);
  const written = read(project, '.ia-core', 'issues', 'WI-001.md');
  assert.match(written, /^tokens: 4234$/m);
  assert.doesNotMatch(written, /^cost:/m, 'no price for sonnet → cost is unknown, not partial');
  assert.ok(written.indexOf('## Custo') > 0 && written.indexOf('## Custo') < written.indexOf('## Limitações e handoff'), 'Custo is inserted before the handoff section');
  assert.match(written, /\| 04-implementer-A \| claude-haiku-5 \| 15 \| 150 \| 200 \| 2\.5k \| 2\.9k \| \$0\.0013 \|/);
  assert.match(written, /\| 00-orchestrator \| claude-sonnet-5 \| 7 \| 61 \| 300 \| 1\.0k \| 1\.4k \| — \|/);
  assert.match(written, /Orçamento: 4\.2k de 5\.0k \(85%\)/);
  assert.equal(read(project, '.ia-core', 'runs', 'WI-001', 'usage.jsonl').trim().split('\n').length, 2, '--write compacts the ledger to one row per key');
  core(project, ['usage', '--issue', 'WI-001', '--write']);
  assert.equal(read(project, '.ia-core', 'issues', 'WI-001.md').match(/## Custo/g).length, 1, 'writing again replaces the section');

  // Over budget is an exit code the pipeline can act on; a record can carry its own budget.
  record(project, 'WI-001', { extra: 'budget: 4000\n' });
  assert.match(core(project, ['usage', '--issue', 'WI-001'], { expected: 5 }), /OVER BUDGET/);
  assert.match(core(project, ['usage', '--issue', 'WI-404'], { expected: 1 }), /No issue record/);
  record(project, 'WI-003', { status: 'draft', phase: 'architecture' });
  assert.match(core(project, ['usage', '--issue', 'WI-003']), /não medido/);
  const table = core(project, ['usage']);
  assert.match(table, /^WI-001\s+4\.2k\s+22\s+211\s+500\s+3\.5k\s+—\s+106%$/m);
  assert.match(table, /^WI-003\s+—\s+—\s+—\s+—\s+—\s+—\s+—$/m);
  assert.equal(JSON.parse(core(project, ['usage', '--json'])).issues.find((issue) => issue.id === 'WI-002').tokens, 644);

  const summary = core(project, ['summary']);
  assert.match(summary, /^ID\s+STATUS\s+PHASE\s+TASKS\s+REM\s+STEPS\s+LAST\s+TOKENS\s+UPDATED\s+TITLE$/m);
  assert.match(summary, /^WI-001\s+in-progress\s+implementation\s+1\/1\s+0\s+2\s+02 humano\s+4\.2k\s+2026-11-10\s+Issue WI-001$/m);
}));

test('summary and metrics roll several projects up for the tech lead', () => workspace((project, tmp) => {
  const other = join(tmp, 'billing');
  install(project); install(other);
  record(project, 'WI-001', { status: 'done', phase: 'handoff', extra: 'tokens: 1500\n' });
  record(project, 'WI-002', { status: 'ready-for-human-review', phase: 'handoff', remediation: 2 });
  record(other, 'BL-001', { status: 'needs-human-decision', phase: 'review', remediation: 3 });
  const output = core(project, ['summary', project, other]);
  assert.match(output, /^WI-001\s+done\s+handoff\s+1\/1\s+0\s+2\s+02 humano\s+1\.5k\s/m, 'the record snapshot is used when there is no ledger');
  assert.match(output, /IA-Core projects · 2/);
  assert.match(output, /^PROJECT\s+ISSUES\s+OPEN\s+REVIEW\s+DECISION\s+DONE\s+REM\s+TOKENS$/m);
  assert.match(output, /^project\s+2\s+0\s+1\s+0\s+1\s+2\s+—$/m);
  assert.match(output, /^billing\s+1\s+0\s+0\s+1\s+0\s+3\s+—$/m);
  assert.equal(JSON.parse(core(project, ['summary', project, other, '--json'])).projects.length, 2);
  core(project, ['summary', join(tmp, 'missing')], { expected: 1 });

  const metrics = core(project, ['metrics', project, other]);
  assert.match(metrics, /IA-Core metrics · .*project · last 90d\nIssues\s+2 total · 2 finished · first-pass 50% \(1\/2\) · 2 remediation cycle\(s\) · 0 needs-human-decision/);
  assert.match(metrics, /IA-Core metrics · 2 projects · last 90d\nIssues\s+3 total · 2 finished · first-pass 50% \(1\/2\) · 5 remediation cycle\(s\) · 1 needs-human-decision/);
  assert.match(metrics, /Tokens\s+not measured/);
}));

test('the vendored runtime points CLI-only commands (check, init, update, validate) to the global ia-core', () => workspace((project) => {
  install(project);
  for (const command of ['check', 'init', 'update', 'validate']) {
    const output = core(project, [command, '.'], { expected: 2 });
    assert.match(output, new RegExp(`Run: ia-core ${command} \\.`), command);
    assert.match(output, /npm install -g ia-core/, command);
  }
  assert.match(core(project, ['--help']), /check, validate: not here — use the global CLI/);
}));

test('shellDenial matches whole git commands, not text that mentions them', () => {
  for (const command of ['git push', 'git push origin main --force', 'npm test && git push', 'cd app; git -C . push', 'FOO=1 git reset --hard HEAD~1', 'git clean -fd', 'git branch -D old', 'git checkout .', 'git restore .', 'node .ia-core/bin/ia-core.mjs bypass "x"', 'node "D:/core/dist/cli.js" bypass urgent']) assert.ok(shellDenial(command), command);
  for (const command of ['git status', 'git commit -m "docs: explain git push"', 'echo "git reset --hard"', 'git checkout -b issue/WI-001', 'git restore --staged src/a.js', 'git branch -d merged', 'git clean -n', 'git log --oneline', 'node .ia-core/bin/ia-core.mjs usage --issue WI-001', 'grep -r bypass src']) assert.equal(shellDenial(command), null, command);
});

test('live: hooks record start, tool, stop and wait events for the Studio "Ao vivo" tab', () => workspace((project, tmp) => {
  install(project, { enforcement: { mode: 'block' } });
  record(project, 'WI-001');
  const events = () => { const file = join(project, '.ia-core', 'runs', 'WI-001', 'events.jsonl'); return existsSync(file) ? read(file).trim().split('\n').map((line) => JSON.parse(line)) : []; };
  const agent = { agent_id: 'a1', agent_type: 'ia-architect' };

  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'src', 'a.js') }, ...agent });
  assert.deepEqual(events(), [], 'no tool event before the pipeline handed out a run file');
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'ia-architect', prompt: 'Plan WI-001. Run file: .ia-core/runs/WI-001/01-architect.md' } });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'ia-x', prompt: 'Run file: .ia-core/runs/WI-404/01-x.md' } });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'src', 'a.js') }, ...agent });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'exportCsv' }, ...agent });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'API_KEY=s3cret npm test -- --token abc' }, ...agent });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'src', 'b.js') } });
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(project, 'src', 'a.js') }, ...agent });

  const transcript = join(tmp, 'agent-a1.jsonl');
  writeFileSync(transcript, [user('Plan WI-001. Run file: .ia-core/runs/WI-001/01-architect.md End with `Result: ok | duvidas`'), call('x1', 'claude-opus-5', [1, 1, 0, 0])].join('\n'));
  hook(project, { hook_event_name: 'SubagentStop', session_id: 's1', agent_transcript_path: transcript, last_assistant_message: 'Plano pronto.\nResult: duvidas', ...agent });
  hook(project, { hook_event_name: 'Stop', session_id: 's1' });

  const rows = events();
  assert.deepEqual(rows.map((row) => row.ev), ['start', 'tool', 'tool', 'tool', 'tool', 'stop', 'wait']);
  assert.deepEqual(rows[0], { v: 1, at: rows[0].at, ev: 'start', run: '01-architect', agent: 'ia-architect' });
  assert.deepEqual(rows.slice(1, 5).map((row) => [row.tool, row.arg, row.agentId]), [['Read', 'src/a.js', 'a1'], ['Grep', 'exportCsv', 'a1'], ['Bash', 'npm test', 'a1'], ['Write', 'src/a.js', 'a1']], 'paths relative to the project; a shell command keeps only its program: no secrets, no arguments');
  assert.deepEqual([rows[5].run, rows[5].result, rows[5].agentId], ['01-architect', 'duvidas', 'a1'], 'the stop carries the Result line the agent ended with');
  assert.ok(!existsSync(join(project, '.ia-core', 'runs', 'WI-404')), 'a run file of an unknown issue records nothing');
  assert.equal(JSON.parse(read(project, '.ia-core', 'runs', '.live.json')).id, 'WI-001');
  assert.match(read(project, '.ia-core', 'issues', 'WI-001.md'), /status: in-progress/, 'recording never touches the record');

  record(project, 'WI-001', { status: 'ready-for-human-review', phase: 'handoff' });
  hook(project, { hook_event_name: 'Stop', session_id: 's1' });
  assert.equal(events().length, 7, 'a finished issue no longer waits for anyone');
  writeFileSync(join(project, '.ia-core', 'runs', '.live.json'), '{not json');
  assert.equal(hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, ...agent }), '', 'a broken pointer fails open, silently');
}));

test('PreToolUse guard: block mode needs an approved issue before product files change', () => workspace((project, tmp) => {
  install(project);
  const edit = (file, tool = 'Write') => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file }, cwd: project });
  const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: project });
  const source = join(project, 'src', 'a.js');

  assert.equal(hook(project, edit(source)), '', 'default mode is warn: nothing is blocked');
  assert.equal(hook(project, bash('git push')), '');

  install(project, { enforcement: { mode: 'block', exempt: ['docs/notes'] } });
  assert.match(hook(project, edit(source), 2), /no issue in progress on this branch, so src\/a\.js may not be edited/);
  assert.match(hook(project, edit(join(project, 'nb.ipynb'), 'NotebookEdit'), 2), /nb\.ipynb/);
  hook(project, edit(join(project, '.ia-core', 'issues', 'WI-001.md')));
  hook(project, edit(join(project, 'docs', 'notes', 'idea.md')));
  hook(project, edit(join(tmp, 'scratch', 'draft.md')));
  hook(project, edit(join(project, 'CLAUDE.md')));
  hook(project, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: source } });
  assert.equal(hook(project, 'not an object'), '', 'unexpected input fails open');
  assert.equal(core(project, ['hook'], { input: '{broken', env: { ...humanEnv(), CLAUDE_PROJECT_DIR: project } }), '');

  record(project, 'WI-001', { status: 'awaiting-plan-approval', phase: 'plan-approval' });
  assert.match(hook(project, edit(source), 2), /WI-001 is awaiting-plan-approval: the human has not approved the plan/);
  record(project, 'WI-001');
  hook(project, edit(source));
  record(project, 'WI-001', { status: 'ready-for-human-review', phase: 'handoff' });
  assert.match(hook(project, edit(source), 2), /no issue in progress/, 'after the handoff the next change needs the next issue');

  assert.match(hook(project, edit(join(project, 'ia-core.json')), 2), /enforcement setup/);
  assert.match(hook(project, edit(join(project, '.claude', 'settings.json'), 'Edit'), 2), /enforcement setup/);
  assert.match(hook(project, edit(join(project, '.ia-core', 'bin', 'ia-core.mjs')), 2), /enforcement setup/);
  assert.match(hook(project, edit(join(project, '.ia-core', 'bypass.json')), 2), /human decision/);
  assert.match(hook(project, bash('npm test && git push origin main'), 2), /git push is the human's step/);
  assert.match(hook(project, bash('node .ia-core/bin/ia-core.mjs bypass "hotfix"'), 2), /human decision/);
  hook(project, bash('git commit -m "docs: when to git push"'));

  // The human opens a bypass in their own terminal; the coding tool cannot.
  assert.match(core(project, ['bypass', 'hotfix', 'produção'], { expected: 1, env: { ...humanEnv(), CLAUDECODE: '1' } }), /must be opened by the human/);
  assert.ok(!existsSync(join(project, '.ia-core', 'bypass.json')));
  assert.match(core(project, ['bypass']), /no active bypass/);
  assert.match(core(project, ['bypass', 'hotfix', 'produção', '--hours', '1']), /bypass open until .* — hotfix produção \(/);
  hook(project, edit(source));
  hook(project, edit(join(project, 'ia-core.json')));
  hook(project, bash('git push'));
  assert.match(hook(project, edit(join(project, '.ia-core', 'bypass.json')), 2), /human decision/, 'the bypass file itself stays out of reach');
  assert.match(hook(project, bash('node .ia-core/bin/ia-core.mjs bypass "more"'), 2), /human decision/);
  assert.match(hook(project, { hook_event_name: 'SessionStart', source: 'startup' }), /bypass active until/);
  assert.match(core(project, ['bypass', '--off']), /bypass closed/);
  hook(project, edit(source), 2);
}));

test('usage: only pipeline work claims an issue for the main session; --rescan corrects old ledgers', () => workspace((project, tmp) => {
  install(project, { budget: { orchestratorTokens: 10 } });
  record(project, 'WI-001');
  record(project, 'WI-013', { status: 'done', phase: 'handoff' });
  const sessions = join(tmp, 'claude', 'projects', 'demo');
  mkdirSync(sessions, { recursive: true });
  const env = { ...humanEnv(), CLAUDE_CONFIG_DIR: join(tmp, 'claude') };
  const opus = 'claude-opus-5-5';
  const ledger = (id) => existsSync(join(project, '.ia-core', 'runs', id, 'usage.jsonl')) ? read(project, '.ia-core', 'runs', id, 'usage.jsonl').trim().split('\n').map((line) => JSON.parse(line)) : [];

  // An analysis session reads a closed issue's files: reading, searching and shell commands never claim it.
  const analysis = join(sessions, 's2.jsonl');
  writeFileSync(analysis, [
    user('quanto custou a issue 13?'),
    call('a_0', opus, [1, 1, 0, 1000], [toolUse({ command: 'head -3 .ia-core/runs/WI-013/usage.jsonl' }, 'Bash')]),
    call('a_1', opus, [1, 1, 0, 1000], [toolUse({ file_path: '.ia-core/issues/WI-013.md' }, 'Read')]),
    call('a_2', opus, [1, 1, 0, 1000], [toolUse({ pattern: 'tokens', path: '.ia-core/runs/WI-013' }, 'Grep')]),
  ].join('\n'));
  hook(project, { hook_event_name: 'Stop', session_id: 's2', transcript_path: analysis });
  assert.deepEqual(ledger('WI-013'), [], 'a session that only reads an issue is not billed to it');

  // A pipeline session: from /ia-core-issue to its handoff, then the human moves on.
  const main = join(sessions, 's3.jsonl');
  writeFileSync(main, [
    user('<command-name>/ia-core-issue</command-name>\n<command-args>WI-001</command-args>'),
    call('b_0', opus, [1, 1, 0, 100], [{ type: 'text', text: 'preflight' }]),
    call('b_1', opus, [1, 1, 0, 100], [toolUse({ file_path: '.ia-core/issues/WI-001.md', old_string: 'a', new_string: 'b' }, 'Edit')]),
    call('b_2', opus, [1, 1, 0, 100], [toolUse({ command: 'cat .ia-core/runs/WI-013/06-reviewer.md' }, 'Bash')]),
    call('b_3', opus, [1, 1, 0, 100], [toolUse({ prompt: 'Run file: .ia-core/runs/WI-001/05-security.md (see also .ia-core/runs/WI-013/05-security.md)' }, 'Agent')]),
    call('b_4', opus, [1, 1, 0, 100], [toolUse({ command: 'node .ia-core/bin/ia-core.mjs usage --issue WI-001 --write' }, 'Bash')]),
    call('b_5', opus, [1, 1, 0, 100], [{ type: 'text', text: 'Pronto para revisão.' }]),
    user('valeu! e o que mais tem no backlog?'),
    call('b_6', opus, [1, 1, 0, 100], [{ type: 'text', text: 'olhando' }]),
    call('b_7', opus, [1, 1, 0, 100], [toolUse({ file_path: '.ia-core/issues/WI-001.md' }, 'Read')]),
  ].join('\n'));
  hook(project, { hook_event_name: 'Stop', session_id: 's3', transcript_path: main });
  const orchestrator = ledger('WI-001').filter((row) => row.run === '00-orchestrator');
  assert.deepEqual(orchestrator.map((row) => row.calls), [6], 'preflight waits for the first claim; another issue mentioned (or second in an Agent prompt) does not take over; the handoff ends the claim at the next human prompt');
  assert.deepEqual(ledger('WI-013'), []);

  // Built-in list prices when ia-core.json has none; the orchestrator's own spend gets a note, not an over-budget exit.
  const line = core(project, ['usage', '--issue', 'WI-001', '--write']);
  assert.match(line, /\$0\.00\d+/);
  assert.match(line, /IA-Core note · the orchestrator itself used 612 tokens \(reference 10\)/);
  assert.match(read(project, '.ia-core', 'issues', 'WI-001.md'), /USD pela tabela de preços de lista do IA-Core \(\d{4}-\d\d-\d\d\)/);

  // A ledger written by the old rule (a mention billed the analysis session to WI-013) is corrected from the transcript.
  mkdirSync(join(project, '.ia-core', 'runs', 'WI-013'), { recursive: true });
  writeFileSync(join(project, '.ia-core', 'runs', 'WI-013', 'usage.jsonl'), `${JSON.stringify({ v: 1, at: '2026-12-23T22:15:00Z', key: `s2:main:${opus}`, run: '00-orchestrator', agent: 'orchestrator', model: opus, session: 's2', input: 3, output: 3, cacheWrite: 0, cacheRead: 3000, calls: 3, unknown: 0 })}\n${JSON.stringify({ v: 1, at: '2026-12-23T22:15:00Z', key: 'gone:main:x', run: '00-orchestrator', agent: 'orchestrator', model: 'x', session: 'gone', input: 1, output: 0, cacheWrite: 0, cacheRead: 0, calls: 1, unknown: 0 })}\n`);
  const rescan = core(project, ['usage', '--rescan'], { env });
  assert.match(rescan, /IA-Core rescan WI-013: 3\.0k → 1 tokens — refresh the record: ia-core usage --issue WI-013 --write/);
  assert.match(rescan, /1 issue\(s\) corrected · 1 session\(s\) without a transcript on this machine/);
  assert.equal(JSON.parse(core(project, ['usage', '--issue', 'WI-013', '--json'])).tokens, 1);
  assert.match(core(project, ['usage', '--rescan'], { env }), /0 issue\(s\) corrected/, 'rescanning again changes nothing');
}));

test('PreToolUse warns the orchestrator once when its context or the issue budget runs high', () => workspace((project, tmp) => {
  install(project, { budget: { tokensPerIssue: 1000 } });
  record(project, 'WI-001');
  mkdirSync(join(project, '.ia-core', 'runs', 'WI-001'), { recursive: true });
  writeFileSync(join(project, '.ia-core', 'runs', 'WI-001', 'usage.jsonl'), `${JSON.stringify({ v: 1, at: '2026-12-24T10:00:00Z', key: 's:a1:m', run: '04-implementer-A', agent: 'ia-implementer', model: 'm', session: 's', input: 0, output: 0, cacheWrite: 0, cacheRead: 900, calls: 1, unknown: 0 })}\n`);
  const main = join(tmp, 's9.jsonl');
  writeFileSync(main, [user('/ia-core-issue WI-001'), call('c_0', 'claude-opus-5-5', [10, 5, 2000, 158000])].join('\n'));
  const agent = { hook_event_name: 'PreToolUse', session_id: 's9', transcript_path: main, tool_name: 'Agent', tool_input: { subagent_type: 'ia-reviewer', prompt: 'Run file: .ia-core/runs/WI-001/06-reviewer.md' } };
  const output = JSON.parse(hook(project, agent));
  assert.equal(output.hookSpecificOutput.permissionDecision, 'allow');
  assert.match(output.hookSpecificOutput.additionalContext, /your context is 160\.0k tokens \(warning at 150\.0k\)/);
  assert.match(output.hookSpecificOutput.additionalContext, /\/clear and resume with \/ia-core-issue WI-001/);
  assert.match(output.hookSpecificOutput.additionalContext, /WI-001 has used 90% of its token budget/);
  assert.equal(hook(project, agent), '', 'each warning is given once');
  assert.equal(hook(project, { ...agent, session_id: 's10', agent_id: 'a1', agent_type: 'ia-reviewer' }), '', 'a subagent is never warned');
  assert.match(hook(project, { ...agent, session_id: 's10' }), /your context is 160\.0k/, 'a new session is warned again about its own context');
  install(project, { budget: { orchestratorContext: 0 } });
  assert.equal(hook(project, { ...agent, session_id: 's11' }), '', '0 turns the context warning off');
}));

// Antigravity: one log per conversation (subagents included) under <home>/.gemini/antigravity/brain/<id>/, as in a real session.
const MAIN = 'f3b4be19-6da6-448e-8706-62f20451b0c8';
const TESTER = '010a96d1-f8e2-4f19-be4b-81d44d0f413a';
const IMPL = 'e46c487c-f548-4790-a309-da54340325de';
let step = 0;
const ag = (source, type, fields) => JSON.stringify({ step_index: step++, source, type, status: 'DONE', created_at: '2026-12-17T18:52:39Z', ...fields });
const agUser = (text) => ag('USER_EXPLICIT', 'USER_INPUT', { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-17T15:36:07-03:00.\n</ADDITIONAL_METADATA>` });
const agCall = (model, [input, cacheRead, output], tool_calls, content) => ag('MODEL', 'PLANNER_RESPONSE', { model, input_tokens: input, cache_read_tokens: cacheRead, output_tokens: output, ...(content ? { content } : {}), ...(tool_calls ? { tool_calls } : {}) });
const agTask = (sender, text) => ag('SYSTEM', 'SYSTEM_MESSAGE', { content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T18:56:43Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>` });
function agLog(home, conversation, lines, name = 'transcript_full.jsonl') {
  const dir = join(home, '.gemini', 'antigravity', 'brain', conversation);
  mkdirSync(join(dir, '.system_generated', 'logs'), { recursive: true });
  writeFileSync(join(dir, '.system_generated', 'logs', name), `${lines.join('\n')}\n`);
  return dir;
}
const agEnv = (home) => ({ ...humanEnv(), HOME: home, USERPROFILE: home });
const agHook = (project, home, payload) => JSON.parse(core(project, ['hook'], { input: JSON.stringify({ workspacePaths: [project], cwd: project, ...payload }), env: agEnv(home) }));

test('Antigravity: conversation logs measure every call per run file, and the orchestrator by its claims', () => workspace((project, tmp) => {
  install(project);
  record(project, '38');
  const home = join(tmp, 'home');
  step = 0;
  agLog(home, MAIN, [
    agUser('Usando o /ia-core-issue vamos resolver a 38'),
    agCall('gemini-4-argon-medium', [1000, 0, 100], [{ name: 'read_file', args: { Path: '.agents/skills/ia-core-issue/SKILL.md' } }]),
    ag('MODEL', 'GENERIC', { content: 'skill text' }),
    agCall('gemini-4-argon-medium', [500, 1000, 50], [
      { name: 'invoke_subagent', args: { Prompt: 'Mode: write\nIssue ID: 38\nRun file path to write: .ia-core/runs/38/02-tester-write.md', Role: 'IA-Core Tester (Write)', TypeName: 'ia-tester' } },
      { name: 'invoke_subagent', args: { Subagents: [{ Prompt: 'Group: A\nRun file path to write: .ia-core/runs/38/04-implementer-A.md', Role: 'Implementer A', TypeName: 'ia-implementer' }] } },
    ]),
    agCall('gemini-4-argon-medium', [200, 1500, 20], [{ name: 'run_command', args: { CommandLine: 'node .ia-core/bin/ia-core.mjs usage --issue 38 --write' } }]),
    agUser('obrigado, agora outra coisa'),
    agCall('gemini-4-argon-medium', [300, 1700, 30], [{ name: 'read_file', args: { Path: '.ia-core/issues/38.md' } }]),
  ]);
  step = 0;
  agLog(home, TESTER, [
    agTask(MAIN, 'Mode: write\nIssue ID: 38\nRun file path to write: .ia-core/runs/38/02-tester-write.md'),
    agCall('gemini-4-hydrogen-medium', [6549, 0, 347]),
    agCall('gemini-4-hydrogen-medium', [9716, 6550, 1235], null, '# 38 · ia-tester\nResult: ok'),
    agTask(`${TESTER}/task-5`, 'Command finished: wrote .ia-core/runs/38/09-other.md'),
    agTask(MAIN, 'Mode: run\nRun file path to write: .ia-core/runs/38/07-tester-run.md'),
    agCall('gemini-4-hydrogen-medium', [100, 200, 10], null, 'Result: fail'),
  ]);
  step = 0;
  // A log with only the compact file: arguments are JSON text there.
  agLog(home, IMPL, [
    agTask(MAIN, 'Group: A\nRun file path to write: .ia-core/runs/38/04-implementer-A.md'),
    agCall('gemini-4-hydrogen-medium', [50, 0, 5], [{ name: 'edit_file', args: { Path: '"src/a.js"', Target: '"x"' } }]),
  ], 'transcript.jsonl');

  // Stop of the tester subagent: its usage and its stop event are recorded from its own log.
  assert.deepEqual(agHook(project, home, { hookEventName: 'Stop', conversationId: TESTER, rootConversationId: MAIN, artifactDirectoryPath: join(home, '.gemini', 'antigravity', 'brain', TESTER), transcriptPath: join(home, '.gemini', 'antigravity', 'brain', TESTER, '.system_generated', 'logs', 'transcript.jsonl') }), {});
  const events = read(project, '.ia-core', 'runs', '38', 'events.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(events.map((e) => [e.ev, e.run, e.agent, e.agentId, e.result]), [['stop', '07-tester-run', 'ia-tester', TESTER, 'fail']]);
  agHook(project, home, { hookEventName: 'Stop', conversationId: TESTER, rootConversationId: MAIN, artifactDirectoryPath: join(home, '.gemini', 'antigravity', 'brain', TESTER) });
  assert.equal(read(project, '.ia-core', 'runs', '38', 'events.jsonl').trim().split('\n').length, 1, 'one stop per run file');

  // At handoff `usage` reads every log touched since the issue started; what the hook recorded is not counted twice.
  const usage = JSON.parse(core(project, ['usage', '--issue', '38', '--json'], { env: agEnv(home) }));
  const rows = Object.fromEntries(usage.rows.map((row) => [row.run, [row.agent, row.model, row.input + row.output + row.cacheRead, row.calls]]));
  assert.deepEqual(rows, {
    '00-orchestrator': ['orchestrator', 'gemini-4-argon-medium', 1100 + 1550 + 1720, 3],
    '02-tester-write': ['ia-tester', 'gemini-4-hydrogen-medium', 6549 + 347 + 9716 + 6550 + 1235, 2],
    '04-implementer-A': ['ia-implementer', 'gemini-4-hydrogen-medium', 55, 1],
    '07-tester-run': ['ia-tester', 'gemini-4-hydrogen-medium', 310, 1],
  });
  assert.equal(usage.tokens, 4370 + 24397 + 55 + 310);
  assert.equal(usage.cacheWrite, 0);
  assert.equal(usage.antigravity, null, 'the logs replace the SQLite context ledger');
  core(project, ['usage', '--issue', '38', '--json'], { env: agEnv(home) });
  assert.equal(JSON.parse(core(project, ['usage', '--issue', '38', '--json'], { env: agEnv(home) })).tokens, usage.tokens, 'reading again changes nothing');
  assert.match(core(project, ['usage', '--rescan'], { env: agEnv(home) }), /0 issue\(s\) corrected\.$/m, 'rescan finds the Antigravity conversation');
}));

test('Antigravity hooks: the same guard, live view and session note, answered as JSON with exit 0', () => workspace((project, tmp) => {
  install(project, { enforcement: { mode: 'block' } });
  record(project, '38', { status: 'awaiting-plan-approval', phase: 'plan' });
  const home = join(tmp, 'home');
  step = 0;
  const tester = agLog(home, TESTER, [agTask(MAIN, 'Run file path to write: .ia-core/runs/38/02-tester-write.md')]);
  const main = { conversationId: MAIN, rootConversationId: MAIN };
  const pre = (name, args, who = main) => agHook(project, home, { hookEventName: 'PreToolUse', ...who, toolCall: { id: 't1', name, args }, stepIdx: 3 });

  assert.deepEqual(pre('write_file', { Path: 'src/a.js', Content: 'x' }), { decision: 'deny', reason: 'IA-Core: blocked — 38 is awaiting-plan-approval: the human has not approved the plan. Show the plan and wait; only .ia-core/ may be written until then.' });
  assert.deepEqual(pre('edit_file', { Path: '.ia-core/issues/38.md' }), { decision: 'allow' });
  assert.match(pre('edit_file', { Path: '.agents/hooks.json' }).reason, /belongs to the IA-Core enforcement setup/);
  assert.match(pre('run_command', { CommandLine: 'git status && git push' }).reason, /git push is the human's step/);
  assert.deepEqual(pre('replace_file_content', { TargetFile: 'src/a.js' }).decision, 'deny', 'retired tool names are guarded too');

  record(project, '38', { status: 'in-progress' });
  assert.deepEqual(pre('write_file', { Path: 'src/a.js' }), { decision: 'allow' });
  assert.deepEqual(pre('invoke_subagent', { Subagents: [{ Prompt: 'Run file path to write: .ia-core/runs/38/02-tester-write.md', TypeName: 'ia-tester', Role: 'Tester' }] }), { decision: 'allow' });
  assert.deepEqual(pre('read_file', { Path: join(project, 'src', 'a.js') }, { conversationId: TESTER, rootConversationId: MAIN, artifactDirectoryPath: tester }), { decision: 'allow' });
  const events = read(project, '.ia-core', 'runs', '38', 'events.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(events.map((e) => [e.ev, e.run, e.agent, e.agentId ?? '', e.tool ?? '', e.arg ?? '']), [
    ['start', '02-tester-write', 'ia-tester', '', '', ''],
    ['tool', '02-tester-write', 'ia-tester', TESTER, 'Read', 'src/a.js'],
  ]);

  const start = agHook(project, home, { hookEventName: 'SessionStart', ...main });
  assert.match(start.injectSteps[0].systemMessage.systemMessage, /^IA-Core: issue 38 is in progress/);
  record(project, '38', { status: 'done' });
  assert.deepEqual(agHook(project, home, { hookEventName: 'SessionStart', ...main }), {}, 'nothing to say: an empty answer');
  assert.deepEqual(JSON.parse(core(project, ['hook'], { input: '{"hookEventName":"PreToolUse","toolCall":"broken"}', env: agEnv(home) })), { decision: 'allow' });
}));

test('SessionStart says nothing unless the session needs to know something', () => workspace((project) => {
  install(project);
  const start = { hook_event_name: 'SessionStart', source: 'startup' };
  assert.equal(hook(project, start), '', 'no issue, no git: silence costs no tokens');
  record(project, 'WI-007', { phase: 'security' });
  assert.match(hook(project, start), /^IA-Core: issue WI-007 is in progress \(phase security\) on this branch\. Resume it from \.ia-core\/issues\/WI-007\.md/);
  record(project, 'WI-007', { status: 'draft', phase: 'architecture' });
  assert.match(hook(project, start), /WI-007 is draft — the human has not approved its plan yet/);
}));

test('commit-msg hook attributes commits to their issue and verify audits a range', { skip: skipGit }, () => workspace((project) => {
  mkdirSync(project);
  git(project, ['init', '-q']);
  git(project, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  install(project);
  mkdirSync(join(project, 'src'));
  const commit = (file, content, message, options) => { writeFileSync(join(project, file), content); git(project, ['add', '-A']); return git(project, ['commit', '-q', '-m', message], options); };
  const lastMessage = () => git(project, ['log', '-1', '--format=%B']);

  commit('README.md', '# demo\n', 'chore: base');
  assert.match(hook(project, { hook_event_name: 'SessionStart' }), /git commit hook is not installed in this clone/);
  assert.match(core(project, ['hooks']), /commit-msg hook installed/);
  assert.match(core(project, ['hooks']), /already installed/);
  assert.equal(hook(project, { hook_event_name: 'SessionStart' }), '');

  // warn mode: nothing is refused, unattributed commits are flagged.
  assert.match(commit('src/a.js', 'export const a = 1;\n', 'feat: a outside the pipeline'), /warning — this commit changes product files and belongs to no issue/);
  assert.doesNotMatch(lastMessage(), /IA-Core/);
  git(project, ['commit', '-q', '--allow-empty', '-m', 'chore: empty']);
  commit('.ia-core/notes.md', 'x\n', 'chore: tooling only');
  assert.doesNotMatch(lastMessage(), /IA-Core/, 'tooling-only commits need no issue');

  // An issue branch carries the trailer without anyone typing it.
  git(project, ['checkout', '-q', '-b', 'issue/WI-001']);
  record(project, 'WI-001', { branch: 'issue/WI-001' });
  commit('src/b.js', 'export const b = 2;\n', 'feat(b): add b');
  assert.match(lastMessage(), /^feat\(b\): add b\n\nIA-Core-Issue: WI-001$/m);
  git(project, ['commit', '-q', '--amend', '-m', 'feat(b): add b\n\nIA-Core-Issue: WI-001']);
  assert.equal(lastMessage().match(/IA-Core-Issue/g).length, 1, 'an existing trailer is not duplicated');

  // Without an issue branch, the staged record names the issue; an unapproved plan does not count.
  git(project, ['checkout', '-q', 'main']);
  install(project, { enforcement: { mode: 'block' } });
  record(project, 'WI-002', { status: 'awaiting-plan-approval', phase: 'plan-approval' });
  assert.match(commit('src/c.js', 'export const c = 3;\n', 'feat: c too early', { expected: 1 }), /commit refused — WI-002 is awaiting-plan-approval: the plan has not been approved/);
  record(project, 'WI-002');
  commit('src/c.js', 'export const c = 3;\n', 'feat(c): add c');
  assert.match(lastMessage(), /IA-Core-Issue: WI-002/);
  assert.match(commit('src/d.js', 'export const d = 4;\n', 'feat: d with no issue', { expected: 1 }), /commit refused — this commit changes product files and belongs to no issue/);
  assert.match(git(project, ['commit', '-q', '-m', 'feat: d\n\nIA-Core-Issue: WI-404'], { expected: 1 }), /issue WI-404 has no record/);

  // The human's bypass is recorded in history.
  core(project, ['bypass', 'hotfix', 'de', 'produção']);
  git(project, ['commit', '-q', '-m', 'fix: d hotfix']);
  assert.match(lastMessage(), /IA-Core-Bypass: hotfix de produção \(Dev\)/);
  core(project, ['bypass', '--off']);

  const base = git(project, ['rev-list', '--max-parents=0', 'HEAD']).trim();
  const audit = core(project, ['verify', '--range', `${base}..HEAD`], { expected: 1 });
  assert.match(audit, /3 commit\(s\) with product changes · 1 issue\(s\) · 1 bypass\(es\) · 1 violation\(s\)/);
  assert.match(audit, /bypass: \w{8} fix: d hotfix — hotfix de produção \(Dev\)/);
  assert.match(audit, /violation: \w{8} feat: a outside the pipeline — no IA-Core-Issue trailer/);
  install(project, { enforcement: { mode: 'warn' } });
  assert.match(core(project, ['verify', '--range', `${base}..HEAD`]), /reporting only/);
  core(project, ['verify', '--range', `${base}..HEAD`, '--strict'], { expected: 1 });
  core(project, ['verify', '--range', 'nope..HEAD'], { expected: 1 });

  // Someone else's hook is never overwritten.
  const hookFile = join(project, '.git', 'hooks', 'commit-msg');
  writeFileSync(hookFile, '#!/bin/sh\nexit 0\n');
  assert.match(core(project, ['hooks'], { expected: 1 }), /another tool's hook — add this line to it: node \.ia-core\/bin\/ia-core\.mjs commit-msg "\$1"/);
  assert.equal(read(hookFile), '#!/bin/sh\nexit 0\n');
}));

test('verify --issue checks the record bookkeeping a reviewer should not spend tokens on', () => workspace((project) => {
  install(project);
  record(project, 'WI-001');
  assert.match(core(project, ['verify', '--issue', 'WI-001']), /record ok \(in-progress\)/, 'an open issue is only checked for its frontmatter');
  record(project, 'WI-001', { status: 'ready-for-human-review', phase: 'handoff' });
  assert.match(core(project, ['verify', '--issue', 'WI-001'], { expected: 1 }), /1 problem\(s\)\n- Histórico: run file missing — runs\/WI-001\/01-architect\.md/);
  mkdirSync(join(project, '.ia-core', 'runs', 'WI-001'), { recursive: true });
  writeFileSync(join(project, '.ia-core', 'runs', 'WI-001', '01-architect.md'), '# WI-001 · ia-architect\n');
  assert.match(core(project, ['verify', '--issue', 'WI-001']), /record ok \(ready-for-human-review\)/);

  record(project, 'WI-002', { status: 'done', phase: 'handoff', body: '## Plano\n- [x] T01 — a\n- [ ] T02 — b\n\n## Critérios de aceite\n- [x] CA1 — sem evidência\n- [ ] CA2 — pendente → `t::x`\n\n## Achados\n- [ ] S1 (alta) — injeção\n- [ ] R1 (menor) — nome\n\n## Limitações e handoff\n' });
  const output = core(project, ['verify', '--issue', 'WI-002'], { expected: 1 });
  for (const expected of [/Plano: task not done — T02/, /no evidence \(→ test or manual step\) — CA1/, /not met — CA2/, /Verificação: no command result recorded/, /blocking finding still open — S1 \(alta\)/, /Histórico: no agent call recorded/, /Limitações e handoff: empty/]) assert.match(output, expected);
  assert.doesNotMatch(output, /R1/, 'minor findings stay as limitations');
  assert.match(output, /7 problem\(s\)/);
  writeFileSync(join(project, '.ia-core', 'issues', 'WI-003.md'), '---\nid: WI-003\nstatus: shipped\n---\n');
  assert.match(core(project, ['verify', '--issue', 'WI-003'], { expected: 1 }), /title is missing[\s\S]*unknown status "shipped"/);
  core(project, ['verify', '--issue', 'WI-404'], { expected: 1 });
  core(project, ['verify'], { expected: 2 });
}));

test('metrics: pipeline share of commits and code turnover from git history', { skip: skipGit }, () => workspace((project) => {
  mkdirSync(project);
  git(project, ['init', '-q']);
  git(project, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  install(project);
  mkdirSync(join(project, 'src'));
  const now = Math.floor(Date.now() / 1000);
  const commit = (daysAgo, message, files) => {
    for (const [file, content] of Object.entries(files)) { if (content === null) rmSync(join(project, file)); else { mkdirSync(dirname(join(project, file)), { recursive: true }); writeFileSync(join(project, file), content); } }
    const date = `${now - daysAgo * DAY} +0000`;
    git(project, ['add', '-A']);
    git(project, ['commit', '-q', '--no-verify', '-m', message], { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  const lines = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}\n`).join('');
  record(project, 'WI-001', { status: 'done', phase: 'handoff' });
  commit(70, 'chore: base', { 'CLAUDE.md': '# demo\n' });
  commit(60, 'feat: pipeline work\n\nIA-Core-Issue: WI-001', { 'src/a.js': lines('a', 10), '.ia-core/runs/WI-001/01-architect.md': lines('report', 50) });
  commit(60, 'feat: by hand', { 'src/b.js': lines('b', 10), 'src/keep.js': lines('k', 4) });
  commit(59, 'feat: assistant outside the pipeline\n\nCo-Authored-By: Claude <noreply@anthropic.com>', { 'src/c.js': lines('c', 6) });
  // Inside the 30-day window: half of a.js is rewritten, b.js is renamed (survives), c.js is deleted.
  commit(50, 'fix: rework\n\nIA-Core-Bypass: urgente (Dev)', { 'src/a.js': lines('a', 5) + lines('z', 5), 'src/b2.js': lines('b', 10), 'src/b.js': null, 'src/c.js': null });
  // Outside the window: later changes do not count against the earlier commits.
  commit(15, 'refactor: late\n\nIA-Core-Issue: WI-001', { 'src/a.js': lines('late', 10), 'src/keep.js': lines('late', 4) });
  commit(1, 'feat: fresh\n\nIA-Core-Issue: WI-001', { 'src/new.js': lines('n', 8) });

  const { projects: [metrics] } = JSON.parse(core(project, ['metrics', '--json']));
  const { pipeline, bypass, aiOutside, other } = metrics.git.classes;
  assert.deepEqual([pipeline.commits, pipeline.added], [3, 32], 'tooling files (.ia-core/) are not product lines');
  assert.deepEqual([pipeline.matured, pipeline.survived], [10, 5], 'only the commit older than the window is judged; half its lines were rewritten in time');
  assert.deepEqual([other.commits, other.added, other.matured, other.survived], [1, 14, 14, 14], 'a rename is not turnover');
  assert.deepEqual([aiOutside.commits, aiOutside.matured, aiOutside.survived], [1, 6, 0], 'a deleted file is turnover');
  assert.deepEqual([bypass.commits, bypass.added, bypass.matured, bypass.survived], [1, 5, 5, 5], 'a rename adds no lines');
  assert.equal(metrics.git.maturedCommits, 4);

  const text = core(project, ['metrics']);
  assert.match(text, /Commits\s+pipeline 3 \(50%\) · bypass 1 \(17%\) · AI outside pipeline 1 \(17%\) · other 1 \(17%\)/);
  assert.match(text, /Lines added\s+pipeline 32 \(56%\) · bypass 5 \(9%\) · AI outside pipeline 6 \(11%\) · other 14 \(25%\)/);
  assert.match(text, /Turnover 30d\s+pipeline 50\.0% \(5 of 10 lines\) · outside 24\.0% \(6 of 25 lines\) · ratio 2\.08x · 4 commit\(s\) older than 30d/);
  assert.match(core(project, ['metrics', '--since', '10', '--window', '5']), /Commits\s+pipeline 1 \(100%\)[\s\S]*no commit older than 5d yet/);
}));

test('memory: the handoff moves the agents\' Memory: lines into .ia-core/memory.md, once, under a cap', () => workspace((project) => {
  install(project, { memory: { maxNotes: 3 } });
  record(project, 'WI-001');
  const runs = join(project, '.ia-core', 'runs', 'WI-001');
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, '02-tester-write.md'), '# WI-001 · ia-tester write\nMemory: `npm test` hangs without REDIS_URL; use `.env.test`.\n- Memory: none\n');
  writeFileSync(join(runs, '04-implementer-A.md'), '# WI-001 · ia-implementer A\n**Memory:** Dates go through `src/lib/date.ts`, never `new Date()` in handlers.\nMemory: npm test hangs without REDIS_URL — use .env.test\nMemory: <fact>\n');
  writeFileSync(join(project, '.ia-core', 'memory.md'), '# Memória do projeto\n\n## Fixas\n- Nunca rode migrations em produção.\n\n## Aprendidas\n- 2026-11-01 · WI-000 · tester · old note\n');

  const output = core(project, ['usage', '--issue', 'WI-001', '--write']);
  assert.match(output, /IA-Core memory: 2 nota\(s\) nova\(s\) em \.ia-core\/memory\.md — revise no diff/);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(read(project, '.ia-core', 'memory.md'), `# Memória do projeto\n\n## Fixas\n- Nunca rode migrations em produção.\n\n## Aprendidas\n\n- 2026-11-01 · WI-000 · tester · old note\n- ${today} · WI-001 · tester · \`npm test\` hangs without REDIS_URL; use \`.env.test\`.\n- ${today} · WI-001 · implementer · Dates go through \`src/lib/date.ts\`, never \`new Date()\` in handlers.\n`, 'stamped, the near-duplicate and the placeholders skipped, Fixas untouched');

  // A second handoff adds nothing, and a note the human deleted does not come back.
  writeFileSync(join(project, '.ia-core', 'memory.md'), read(project, '.ia-core', 'memory.md').replace(/^.*Dates go through.*\n/m, ''));
  assert.doesNotMatch(core(project, ['usage', '--issue', 'WI-001', '--write']), /IA-Core memory/);
  assert.doesNotMatch(read(project, '.ia-core', 'memory.md'), /Dates go through/);

  // Past the cap the oldest learned notes move to the archive, which no agent reads.
  record(project, 'WI-002');
  mkdirSync(join(project, '.ia-core', 'runs', 'WI-002'));
  writeFileSync(join(project, '.ia-core', 'runs', 'WI-002', '06-reviewer.md'), 'Memory: The API returns 422, not 400, on validation errors.\nMemory: Feature flags live in `config/flags.json`.\n');
  assert.match(core(project, ['usage', '--issue', 'WI-002', '--write']), /2 nota\(s\) nova\(s\)[^\n]*· 1 antiga\(s\) movida\(s\) para \.ia-core\/memory-archive\.md/);
  const memory = read(project, '.ia-core', 'memory.md');
  assert.equal(memory.match(/^- \d{4}/gm).length, 3);
  assert.doesNotMatch(memory, /old note/);
  assert.match(read(project, '.ia-core', 'memory-archive.md'), /Nenhum agente lê este arquivo\.\n- 2026-11-01 · WI-000 · tester · old note\n$/);

  // maxNotes 0 turns memory off.
  install(project, { memory: { maxNotes: 0 } });
  writeFileSync(join(project, '.ia-core', 'runs', 'WI-002', '07-tester-run.md'), 'Memory: something new\n');
  assert.doesNotMatch(core(project, ['usage', '--issue', 'WI-002', '--write']), /IA-Core memory/);
}));
