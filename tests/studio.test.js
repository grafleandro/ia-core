import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

// Aplicar keeps a copy of the flow in the machine library: never the real ~/.ia-core during tests.
process.env.IA_CORE_HOME = mkdtempSync(join(tmpdir(), 'ia-core-library-'));
const studio = await import(pathToFileURL(resolve('dist/studio.js')).href);
const { initializeWorkspace, updateWorkspace } = await import(pathToFileURL(resolve('dist/runtime.js')).href);
const read = (...p) => readFileSync(join(...p), 'utf8');

function project(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  const root = join(tmp, 'proj');
  try { initializeWorkspace(root); fn(root); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

test('studioState lists the read-only default, the selection and the six agents', () => project((root) => {
  const s = studio.studioState(root);
  assert.equal(s.selected, 'default');
  const def = s.flows.find((f) => f.name === 'default');
  assert.ok(def && def.readOnly === true, 'default present and read-only');
  assert.equal(s.agents.length, 6);
}));

test('the default flow cannot be written', () => project((root) => {
  assert.throws(() => studio.saveFlow(root, 'default', { steps: [] }), /somente leitura/);
}));

test('clone + edit + apply regenerates the SKILL.md from the custom flow', () => project((root) => {
  const flow = studio.cloneDefault(root, 'mine');
  flow.loop.maxRemediation = 5;
  studio.saveFlow(root, 'mine', flow);
  studio.selectFlow(root, 'mine');
  assert.ok(existsSync(join(root, '.ia-core', 'flows', 'mine.json')), 'custom flow written');
  studio.applyStudio(root);
  assert.match(read(root, '.claude', 'skills', 'ia-core-issue', 'SKILL.md'), /max 5 cycles/);
  assert.ok(existsSync(join(root, '.ia-core', 'flows', 'mine.json')), 'apply keeps the custom flow');
}));

test('an agent override is written and rendered into the installed agent file', () => project((root) => {
  studio.saveAgentOverride(root, 'ia-architect', { body: 'PAPEL CUSTOMIZADO DO ARQUITETO', tier: 'medium', tools: ['Read', 'Grep'] });
  assert.ok(existsSync(join(root, '.ia-core', 'agents', 'ia-architect.md')), 'override written');
  studio.applyStudio(root);
  const agent = read(root, '.claude', 'agents', 'ia-architect.md');
  assert.match(agent, /PAPEL CUSTOMIZADO DO ARQUITETO/);
  assert.match(agent, /^model: sonnet$/m, 'tier medium maps to the claude model');
}));

test('the studio server serves the state and the page', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  const root = join(tmp, 'proj');
  try {
    initializeWorkspace(root);
    const srv = studio.studioServer(root);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(state.selected, 'default');
    assert.match(await (await fetch(`http://127.0.0.1:${port}/`)).text(), /IA-Core Studio/);
    await new Promise((r) => srv.close(r));
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('an agent effort override renders for Claude and Codex and is ignored by Antigravity', () => project((root) => {
  studio.saveAgentOverride(root, 'ia-architect', { body: 'arquiteto', tier: 'strong', tools: ['Read'], effort: 'medium' });
  updateWorkspace(root, 'all');
  assert.match(read(root, '.claude', 'agents', 'ia-architect.md'), /^effort: medium$/m);
  assert.match(read(root, '.codex', 'agents', 'ia_architect.toml'), /model_reasoning_effort = "medium"/);
  assert.doesNotMatch(read(root, '.agents', 'agents', 'ia-architect.md'), /effort|model_reasoning_effort/);
}));

test('an invalid effort value is refused', () => project((root) => {
  assert.throws(() => studio.saveAgentOverride(root, 'ia-architect', { body: 'x', tier: 'strong', tools: [], effort: 'ultra' }), /esforço inválido/);
}));

// ---------------------------------------------------------------- open flows
const { limitViolations } = await import(pathToFileURL(resolve('dist/project.mjs')).href);
const { checkWorkspace } = await import(pathToFileURL(resolve('dist/runtime.js')).href);
const quiet = (fn) => { const log = console.log; const err = console.error; console.log = () => {}; console.error = () => {}; try { return fn(); } finally { console.log = log; console.error = err; } };

test('a clone is an open flow (graph) and /ia-core-issue gets the SKILL.md generated from it', () => project((root) => {
  const flow = studio.cloneFlow(root, 'meu-fluxo');
  assert.ok(Array.isArray(flow.nodes) && Array.isArray(flow.edges), 'clone is a graph');
  const reviewer = flow.nodes.find((node) => node.id === 'reviewer');
  reviewer.title = 'Revisão do tech lead';
  assert.deepEqual(studio.saveFlow(root, 'meu-fluxo', flow).filter((issue) => issue.level === 'error'), []);
  studio.selectFlow(root, 'meu-fluxo');
  quiet(() => studio.applyStudio(root));
  const skill = read(root, '.claude', 'skills', 'ia-core-issue', 'SKILL.md');
  assert.match(skill, /flow "meu-fluxo"/);
  assert.match(skill, /## 7\. Revisão do tech lead/);
  assert.equal(studio.previewSkill(root, 'meu-fluxo').skill, skill, 'the preview is what gets installed');
}));

test('a flow with errors cannot be selected; a selected one that broke keeps its last SKILL.md, never the default', () => project((root) => {
  const flow = studio.cloneFlow(root, 'quebrado');
  flow.nodes.find((node) => node.id === 'security').title = 'Segurança do time';
  studio.saveFlow(root, 'quebrado', flow);
  studio.selectFlow(root, 'quebrado');
  quiet(() => studio.applyStudio(root));
  const skillPath = join(root, '.claude', 'skills', 'ia-core-issue', 'SKILL.md');
  const good = read(skillPath);
  assert.match(good, /Segurança do time/);
  flow.edges = flow.edges.filter((edge) => edge.from !== 'start');
  studio.saveFlow(root, 'quebrado', flow);
  assert.throws(() => studio.selectFlow(root, 'quebrado'), /erro/);
  assert.throws(() => quiet(() => studio.applyStudio(root)), /has errors/, 'the studio tells the human right away');
  const lines = []; const log = console.log; console.log = (line) => lines.push(String(line));
  try { assert.equal(checkWorkspace(root, false), 0, 'the pipeline still runs, on the last good rendering'); } finally { console.log = log; }
  assert.match(lines.join('\n'), /WARNING — the selected flow "quebrado" has errors/);
  assert.equal(read(skillPath), good, 'SKILL.md of the human flow kept, not replaced by the default');
  assert.equal(quiet(() => updateWorkspace(root)), 0, 'an update does not fail either');
  assert.equal(read(skillPath), good);
}));

test('an update never changes a flow someone built; the studio shows what the default changed since the clone', () => project((root) => {
  const flow = studio.cloneDefault(root, 'do-time');
  const version = JSON.parse(read(root, 'ia-core.json')).coreVersion;
  assert.equal(flow.basedOn, version, 'the clone remembers the default it came from');
  assert.ok(existsSync(join(root, '.ia-core', 'flows', '.defaults', `${version}.json`)), 'and a copy of that default');
  flow.nodes = flow.nodes.filter((node) => node.id !== 'designer');
  flow.edges = flow.edges.filter((edge) => edge.from !== 'designer' && edge.to !== 'designer');
  studio.saveFlow(root, 'do-time', flow);
  studio.selectFlow(root, 'do-time');
  quiet(() => studio.applyStudio(root));
  const before = read(root, '.ia-core', 'flows', 'do-time.json');
  quiet(() => updateWorkspace(root));
  assert.equal(read(root, '.ia-core', 'flows', 'do-time.json'), before, 'update leaves the flow as it was');
  assert.equal(JSON.parse(before).basedOn, version, 'saving keeps the origin');

  // Pretend the clone came from an older default that had no designer step: the studio lists what the default gained since.
  const old = JSON.parse(read(root, '.ia-core', 'flows', '.defaults', `${version}.json`));
  old.nodes = old.nodes.filter((node) => node.id !== 'designer');
  old.edges = old.edges.filter((edge) => edge.from !== 'designer' && edge.to !== 'designer');
  writeFileSync(join(root, '.ia-core', 'flows', '.defaults', '0.0.1.json'), JSON.stringify(old));
  writeFileSync(join(root, '.ia-core', 'flows', 'do-time.json'), JSON.stringify({ ...JSON.parse(before), basedOn: '0.0.1' }));
  const state = studio.studioState(root);
  const mine = state.flows.find((f) => f.name === 'do-time');
  assert.equal(mine.base.version, '0.0.1');
  assert.ok(mine.base.changes.some((line) => /^\+ bloco .*ia-designer/.test(line)), mine.base.changes.join('\n'));
  assert.ok(state.flows.some((f) => f.name === 'default@0.0.1' && f.readOnly && f.baseline), 'the old default can be opened read-only');
  assert.throws(() => studio.selectFlow(root, 'default@0.0.1'), /clone/);
  assert.equal(studio.cloneFlow(root, 'de-antes', 'default@0.0.1').basedOn, '0.0.1');
}));

test('every editing session, delete and restore keeps the earlier version, and a deleted flow comes back', () => project((root) => {
  const flow = studio.cloneDefault(root, 'hist');
  flow.description = 'primeira';
  studio.saveFlow(root, 'hist', flow);
  flow.description = 'segunda';
  studio.saveFlow(root, 'hist', flow);
  const history = studio.studioState(root).flows.find((f) => f.name === 'hist').history;
  assert.equal(history.length, 1, 'autosave keeps one version per editing session');
  assert.equal(history[0].reason, 'save');
  studio.restoreFlowVersion(root, 'hist', history[0].id);
  assert.equal(JSON.parse(read(root, '.ia-core', 'flows', 'hist.json')).description, '', 'the clone as it was before the session');
  studio.deleteFlow(root, 'hist');
  assert.deepEqual(studio.studioState(root).deleted.map((d) => d.name), ['hist']);
  studio.restoreFlowVersion(root, 'hist');
  assert.equal(JSON.parse(read(root, '.ia-core', 'flows', 'hist.json')).description, '', 'back as it was when deleted');
  assert.deepEqual(studio.studioState(root).deleted, []);
}));

test('a selected flow that went missing is restored from its history, and without history the default is never run in its place', () => project((root) => {
  const flow = studio.cloneDefault(root, 'sumiu');
  flow.nodes.find((node) => node.id === 'security').title = 'Segurança do time';
  studio.saveFlow(root, 'sumiu', flow);
  studio.selectFlow(root, 'sumiu');
  quiet(() => studio.applyStudio(root));
  const skillPath = join(root, '.claude', 'skills', 'ia-core-issue', 'SKILL.md');
  const good = read(skillPath);
  studio.saveFlow(root, 'sumiu', flow); // same content: no snapshot
  rmSync(join(root, '.ia-core', 'flows', '.history'), { recursive: true, force: true });
  rmSync(join(root, '.ia-core', 'flows', 'sumiu.json'));
  assert.equal(quiet(() => checkWorkspace(root, false)), 0);
  assert.equal(read(skillPath), good, 'no silent switch to the default');
  // With a history, update puts the file back.
  writeFileSync(join(root, '.ia-core', 'flows', 'sumiu.json'), JSON.stringify(flow));
  studio.deleteFlow(root, 'sumiu'); // snapshot + switches the selection to default
  const config = JSON.parse(read(root, 'ia-core.json')); config.flow = 'sumiu'; writeFileSync(join(root, 'ia-core.json'), JSON.stringify(config));
  quiet(() => updateWorkspace(root));
  assert.ok(existsSync(join(root, '.ia-core', 'flows', 'sumiu.json')), 'restored from history');
  assert.match(read(skillPath), /Segurança do time/);
}));

test('a 0.5.0 clone is frozen into an open flow on update, so later defaults no longer change it', () => project((root) => {
  mkdirSync(join(root, '.ia-core', 'flows'), { recursive: true });
  const v1 = { name: 'antigo', loop: { maxRemediation: 2, blocking: 'x' }, pipelineSummary: 'p', steps: [] };
  writeFileSync(join(root, '.ia-core', 'flows', 'antigo.json'), JSON.stringify(v1));
  quiet(() => updateWorkspace(root));
  const frozen = JSON.parse(read(root, '.ia-core', 'flows', 'antigo.json'));
  assert.equal(frozen.version, 2);
  assert.ok(frozen.nodes.length > 2 && frozen.edges.length > 2, 'drawn from the default installed now');
  assert.equal(frozen.loop.maxRemediation, 2, 'its own settings kept');
  assert.ok(frozen.basedOn);
  assert.equal(studio.studioState(root).flows.find((f) => f.name === 'antigo').history[0].reason, 'v1', 'the 0.5.0 file is in the history');
}));

test('editing the selected flow makes check report the project outdated, so the next run follows it', () => project((root) => {
  const flow = studio.cloneFlow(root, 'vivo');
  studio.selectFlow(root, 'vivo');
  quiet(() => studio.applyStudio(root));
  assert.equal(quiet(() => checkWorkspace(root, false)), 0);
  flow.nodes.find((node) => node.id === 'security').title = 'Segurança';
  studio.saveFlow(root, 'vivo', flow);
  assert.equal(quiet(() => checkWorkspace(root, false)), 3, 'outdated until applied');
}));

test('a new agent from the studio is installed for every tool, with a model pinned per tool', () => project((root) => {
  quiet(() => updateWorkspace(root, 'all'));
  studio.saveAgentOverride(root, 'ia-dba', { description: 'Revisa migrações e consultas de banco.', tier: 'medium', tools: ['Read', 'Grep'], body: 'Você é o DBA. Revise migrações e índices.', models: { claude: 'claude-sonnet-5-5', codex: 'gpt-6-luna' } });
  const flow = studio.cloneFlow(root, 'com-dba');
  flow.nodes.push({ id: 'dba', type: 'agent', title: 'DBA', agent: 'ia-dba', outcomes: ['ok', 'bloqueado'], x: 600, y: 760 });
  flow.edges = flow.edges.map((edge) => edge.from === 'reviewer' && edge.outcome === 'ok' ? { ...edge, to: 'dba' } : edge);
  flow.edges.push({ id: 'd1', from: 'dba', outcome: 'ok', to: 'verify' }, { id: 'd2', from: 'dba', outcome: 'bloqueado', to: 'implementers' });
  assert.deepEqual(studio.saveFlow(root, 'com-dba', flow).filter((issue) => issue.level === 'error'), []);
  studio.selectFlow(root, 'com-dba');
  quiet(() => studio.applyStudio(root));
  const claude = read(root, '.claude', 'agents', 'ia-dba.md');
  assert.match(claude, /^model: claude-sonnet-5-5$/m);
  assert.doesNotMatch(claude, /^model-/m, 'pins are resolved, not passed through');
  assert.match(read(root, '.codex', 'agents', 'ia_dba.toml'), /model = "gpt-6-luna"/);
  assert.match(read(root, '.agents', 'agents', 'ia-dba.md'), /^model: inherit$/m, 'antigravity: medium tier inherits');
  assert.match(read(root, '.claude', 'skills', 'ia-core-issue', 'SKILL.md'), /Agent `ia-dba` · run file `08-dba`/);
  assert.throws(() => studio.resetAgent(root, 'ia-dba'), /usado em: com-dba/);
}));

test('step limits drawn in the studio are enforced by ia-core usage', () => project((root) => {
  const flow = studio.cloneFlow(root, 'limitado');
  flow.nodes.find((node) => node.id === 'reviewer').limits = { maxTokens: 1000, maxCalls: 1 };
  studio.saveFlow(root, 'limitado', flow);
  studio.selectFlow(root, 'limitado');
  quiet(() => studio.applyStudio(root));
  const limits = JSON.parse(read(root, '.ia-core', 'flow-limits.json'));
  assert.deepEqual(limits.steps, [{ run: '06-reviewer', title: 'Review', maxTokens: 1000, maxCalls: 1 }]);
  const row = (run, tokens) => ({ key: run, run, input: tokens, output: 0, cacheWrite: 0, cacheRead: 0 });
  assert.deepEqual(limitViolations(root, [row('06-reviewer', 900)]), []);
  assert.deepEqual(limitViolations(root, [row('06-reviewer', 900), row('06-reviewer-c1', 1500), row('05-security', 99999)]), [
    'Review: 2 calls, limit 1',
    'Review: 06-reviewer-c1 used 1.5k tokens, limit 1.0k per call',
  ]);
}));

test('the studio server refuses cross-origin writes', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  const root = join(tmp, 'proj');
  try {
    initializeWorkspace(root);
    const srv = studio.studioServer(root);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const evil = await fetch(`http://127.0.0.1:${port}/api/select`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{"name":"default"}' });
    assert.equal(evil.status, 403);
    const form = await fetch(`http://127.0.0.1:${port}/api/apply`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(form.status, 415);
    const preview = await (await fetch(`http://127.0.0.1:${port}/api/preview?name=default`)).json();
    assert.match(preview.skill, /# IA-Core issue pipeline/);
    await new Promise((r) => srv.close(r));
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('a skill on an agent: offered from this machine, installed into the project, listed in the prompt for on-demand reading', () => {
  const home = mkdtempSync(join(tmpdir(), 'ia-core-home-'));
  const skillDir = (...p) => { const dir = join(home, ...p); mkdirSync(dir, { recursive: true }); return dir; };
  writeFileSync(join(skillDir('.claude', 'plugins', 'cache', 'mp', 'creator', '1.0.0', 'skills', 'skill-creator'), 'SKILL.md'), '---\nname: skill-creator\ndescription: >\n  Create new skills\n  and improve them.\n---\nBody.\n');
  writeFileSync(join(skillDir('.claude', 'plugins', 'cache', 'mp', 'creator', '1.0.0', 'skills', 'skill-creator', 'scripts'), 'run.py'), 'print(1)\n');
  const previous = process.env.IA_CORE_SKILLS_HOME;
  process.env.IA_CORE_SKILLS_HOME = home;
  try {
    const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
    const root = join(tmp, 'proj');
    try {
      initializeWorkspace(root, 'all');
      studio.saveAgentOverride(root, 'ia-architect', { description: 'Arquiteto.', tier: 'strong', tools: ['Read', 'Grep', 'Glob', 'Write'], body: 'Você é o arquiteto.', skills: ['skill-creator', 'ghost'] });
      const catalog = studio.studioState(root).skills;
      const creator = catalog.find((s) => s.name === 'skill-creator');
      assert.deepEqual([creator.inProject, creator.installable, creator.description], [false, true, 'Create new skills and improve them.']);
      assert.deepEqual(catalog.find((s) => s.name === 'ghost'), { name: 'ghost', description: '', inProject: false, partial: false, installable: false, from: '' });
      const flow = studio.cloneDefault(root, 'com-skill');
      const warnings = studio.saveFlow(root, 'com-skill', flow).filter((i) => i.level === 'warning').map((i) => i.message).join('\n');
      assert.match(warnings, /a skill skill-creator de ia-architect não está no projeto — o agente segue sem ela/);
      assert.throws(() => studio.installSkill(root, 'ghost'), /não foi encontrada nesta máquina/);
      assert.deepEqual(studio.installSkill(root, 'skill-creator'), ['.claude/skills/skill-creator', '.agents/skills/skill-creator']);
      assert.ok(existsSync(join(root, '.agents', 'skills', 'skill-creator', 'scripts', 'run.py')), 'the whole skill folder is copied');
      updateWorkspace(root);
      const claude = read(root, '.claude', 'agents', 'ia-architect.md');
      assert.doesNotMatch(claude, /^skills:/m, 'no preload: Claude Code would inject the whole skill');
      assert.match(claude, /## Skills\n.*\n- `skill-creator` — Create new skills and improve them\. → `\.claude\/skills\/skill-creator\/SKILL\.md`\n\n## Project memory\n/);
      assert.doesNotMatch(claude, /ghost/, 'a skill that is not installed is left out: the agent works with what it has');
      assert.match(read(root, '.codex', 'agents', 'ia_architect.toml'), /\.agents\/skills\/skill-creator\/SKILL\.md/);
      assert.match(read(root, '.agents', 'agents', 'ia-architect.md'), /\.agents\/skills\/skill-creator\/SKILL\.md/);
      assert.throws(() => studio.saveAgentOverride(root, 'ia-architect', { description: 'x', tier: 'strong', tools: [], body: 'x', skills: ['Bad Name'] }), /skill inválida/);
    } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally {
    if (previous === undefined) delete process.env.IA_CORE_SKILLS_HOME; else process.env.IA_CORE_SKILLS_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('update takes the Obsidian component (removed in 0.10) out of a project that had it', () => project((root) => {
  // What 0.9 left: the two managed notes, the switch in ia-core.json, the seeded vault settings and the ignore line.
  const manifestPath = join(root, '.ia-core', 'managed-files.json');
  const manifest = JSON.parse(read(manifestPath));
  for (const name of ['IA-Core.md', 'IA-Core.base']) { writeFileSync(join(root, '.ia-core', name), 'nota'); manifest.files.push({ path: `.ia-core/${name}`, sha256: 'x', adapter: 'claude' }); }
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const config = JSON.parse(read(root, 'ia-core.json'));
  writeFileSync(join(root, 'ia-core.json'), JSON.stringify({ ...config, components: { obsidian: true } }));
  mkdirSync(join(root, '.ia-core', '.obsidian'));
  writeFileSync(join(root, '.ia-core', '.obsidian', 'app.json'), JSON.stringify({ userIgnoreFilters: ['bin/', 'updates/', 'managed-files.json', 'config.json', 'flow-limits.json'] }));
  writeFileSync(join(root, '.ia-core', '.gitignore'), `${read(root, '.ia-core', '.gitignore')}.obsidian/workspace*.json\n`);
  assert.equal(studio.studioState(root).components, undefined);
  updateWorkspace(root);
  assert.ok(!existsSync(join(root, '.ia-core', 'IA-Core.md')) && !existsSync(join(root, '.ia-core', 'IA-Core.base')), 'managed notes removed');
  assert.ok(!existsSync(join(root, '.ia-core', '.obsidian')), 'the untouched seed goes too');
  assert.doesNotMatch(read(root, '.ia-core', '.gitignore'), /obsidian/);
  assert.equal(JSON.parse(read(root, 'ia-core.json')).components, undefined, 'the switch is dropped, so validation passes');
  // A vault the person opened keeps its settings.
  mkdirSync(join(root, '.ia-core', '.obsidian'));
  writeFileSync(join(root, '.ia-core', '.obsidian', 'app.json'), '{}');
  writeFileSync(join(root, '.ia-core', '.obsidian', 'workspace.json'), '{}');
  updateWorkspace(root);
  assert.ok(existsSync(join(root, '.ia-core', '.obsidian', 'workspace.json')));
}));

// ---------------------------------------------------------------- export, import, machine library

function twoProjects(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  try { const a = join(tmp, 'origem'); const b = join(tmp, 'destino'); quiet(() => { initializeWorkspace(a); initializeWorkspace(b); }); fn(a, b); } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
/** A clone with a new agent (with a skill) before the architect, and the architect overridden. */
function flowWithAgents(root, name = 'meu-fluxo') {
  studio.saveAgentOverride(root, 'ia-refinamento', { description: 'Refina o pedido.', tier: 'cheap', tools: ['Read', 'Grep', 'Glob', 'Write'], body: 'Você é o refinador.', skills: ['grill-me'] });
  studio.saveAgentOverride(root, 'ia-architect', { description: 'Arquiteto.', tier: 'strong', tools: ['Read', 'Grep', 'Glob', 'Write'], body: 'ARQUITETO DO PROJETO' });
  const flow = studio.cloneFlow(root, name);
  flow.nodes.push({ id: 'refinamento', type: 'agent', title: 'Refinamento', agent: 'ia-refinamento', outcomes: ['ok'], x: 600, y: 100 });
  flow.edges = flow.edges.map((edge) => edge.from === 'start' ? { ...edge, to: 'refinamento' } : edge);
  flow.edges.push({ id: 'r1', from: 'refinamento', outcome: 'ok', to: 'architect' });
  assert.deepEqual(studio.saveFlow(root, name, flow).filter((issue) => issue.level === 'error'), []);
  return flow;
}

test('export carries the flow and the project agents it uses; import brings them into another project', () => twoProjects((a, b) => {
  flowWithAgents(a);
  const pack = studio.exportFlow(a, 'meu-fluxo');
  assert.equal(pack.format, 'ia-core-flow');
  assert.deepEqual(Object.keys(pack.agents).sort(), ['ia-architect', 'ia-refinamento'], 'new agent + override; untouched IA-Core agents stay out');
  assert.deepEqual(pack.skills, ['grill-me']);
  assert.throws(() => studio.exportFlow(a, 'default'), /somente leitura/);

  const result = studio.importFlow(b, JSON.parse(JSON.stringify(pack)));
  assert.equal(result.name, 'meu-fluxo');
  assert.deepEqual(result.agentsWritten.sort(), ['ia-architect', 'ia-refinamento']);
  assert.deepEqual(result.missingSkills, ['grill-me'], 'skills are named, not carried');
  assert.deepEqual(result.issues.filter((issue) => issue.level === 'error'), []);
  assert.equal(read(b, '.ia-core', 'agents', 'ia-refinamento.md'), read(a, '.ia-core', 'agents', 'ia-refinamento.md'));
  studio.selectFlow(b, 'meu-fluxo');
  quiet(() => studio.applyStudio(b));
  assert.match(read(b, '.claude', 'skills', 'ia-core-issue', 'SKILL.md'), /## 1\. Refinamento/);
  assert.match(read(b, '.claude', 'agents', 'ia-architect.md'), /ARQUITETO DO PROJETO/);
}));

test('import never overwrites silently: same flow name or a different agent stops it with nothing written', () => twoProjects((a, b) => {
  flowWithAgents(a);
  const pack = studio.exportFlow(a, 'meu-fluxo');
  studio.saveAgentOverride(b, 'ia-refinamento', { description: 'Outro.', tier: 'medium', tools: ['Read'], body: 'OUTRO REFINADOR' });
  assert.throws(() => studio.importFlow(b, pack), /agentes com outro conteúdo: ia-refinamento/);
  assert.ok(!existsSync(join(b, '.ia-core', 'flows', 'meu-fluxo.json')), 'flow not written');
  assert.ok(!existsSync(join(b, '.ia-core', 'agents', 'ia-architect.md')), 'no agent written');
  assert.match(read(b, '.ia-core', 'agents', 'ia-refinamento.md'), /OUTRO REFINADOR/);

  const replaced = studio.importFlow(b, pack, { replaceAgents: true });
  assert.ok(replaced.agentsWritten.includes('ia-refinamento'));
  const backups = readdirSync(join(b, '.ia-core', 'agents', '.backup'));
  assert.equal(backups.length, 1);
  assert.match(read(b, '.ia-core', 'agents', '.backup', backups[0]), /OUTRO REFINADOR/, 'the replaced agent is kept');

  assert.throws(() => studio.importFlow(b, pack), /já existe um fluxo "meu-fluxo"/);
  assert.equal(studio.importFlow(b, pack, { as: 'copia' }).name, 'copia');
  const again = studio.importFlow(b, pack, { replace: true });
  assert.deepEqual(again.agentsWritten, [], 'identical agents are left alone');
  assert.ok(studio.studioState(b).flows.find((flow) => flow.name === 'meu-fluxo').history.some((entry) => entry.reason === 'antes-de-importar'), 'the replaced flow is in the history');
  assert.throws(() => studio.importFlow(b, { format: 'outra-coisa' }), /não é um fluxo exportado/);
}));

test('Aplicar keeps the flow in the machine library, so a checkout without it (a worktree) can import it', () => twoProjects((a, b) => {
  flowWithAgents(a, 'lib-fluxo');
  studio.selectFlow(a, 'lib-fluxo');
  quiet(() => studio.applyStudio(a));
  const entry = studio.libraryFlows().find((item) => item.project === 'origem' && item.name === 'lib-fluxo');
  assert.ok(entry, 'applied flow is in the library');
  assert.deepEqual(entry.agents.sort(), ['ia-architect', 'ia-refinamento']);
  assert.ok(studio.studioState(b).library.some((item) => item.name === 'lib-fluxo'), 'every project sees the library');
  const result = studio.importFromLibrary(b, 'origem', 'lib-fluxo');
  assert.equal(result.name, 'lib-fluxo');
  assert.ok(existsSync(join(b, '.ia-core', 'agents', 'ia-refinamento.md')));
  assert.throws(() => studio.importFromLibrary(b, '../fora', 'lib-fluxo'), /projeto inválido/);
}));

test('ia-core flow export / import --select / list from the command line', () => twoProjects((a, b) => {
  flowWithAgents(a, 'cli-fluxo');
  const cli = (...args) => spawnSync(process.execPath, [resolve('dist/cli.js'), 'flow', ...args], { encoding: 'utf8', env: { ...process.env, IA_CORE_NO_SELF_UPDATE: '1' } });
  const file = join(a, 'cli-fluxo.ia-flow.json');
  const exported = cli('export', 'cli-fluxo', '--project', a, '--out', file);
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /grill-me/);
  const imported = cli('import', file, '--project', b, '--select');
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(JSON.parse(read(b, 'ia-core.json')).flow, 'cli-fluxo');
  assert.match(read(b, '.claude', 'skills', 'ia-core-issue', 'SKILL.md'), /flow "cli-fluxo"/);
  assert.match(cli('list').stdout, /origem\/cli-fluxo/);
}));

// ---------------------------------------------------------------- live view ("Ao vivo")

function issue(root, id, { status = 'in-progress', title = `Issue ${id}`, history = '' } = {}) {
  mkdirSync(join(root, '.ia-core', 'issues'), { recursive: true });
  writeFileSync(join(root, '.ia-core', 'issues', `${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\nphase: implementation\nbranch: none\nremediation: 1\nupdated: 2026-12-23\n---\n\n# ${id}\n\n## Histórico\n${history}\n## Limitações e handoff\n`);
}
const events = (rows) => rows.map((row, index) => JSON.stringify({ v: 1, at: new Date(Date.UTC(2026, 11, 23, 13, 0, index)).toISOString(), ...row })).join('\n') + '\n';

test('portraits: who draws each agent in the live view, saved as portrait: and never passed to the coding tool', () => project((root) => {
  assert.equal(studio.portraitOf('ia-architect'), 'arquiteto');
  assert.equal(studio.portraitOf('ia-tester', '', 'write'), 'testador');
  assert.equal(studio.portraitOf('ia-tester', '', 'run'), 'verificador');
  assert.equal(studio.portraitOf('ia-refinamento'), 'analista', 'a studio agent is guessed from its name');
  assert.equal(studio.portraitOf('ia-avaliador'), 'avaliador');
  assert.equal(studio.portraitOf('ia-docs-writer'), 'generico');
  assert.equal(studio.portraitOf('ia-docs-writer', 'revisor'), 'revisor', 'an explicit portrait wins');
  studio.saveAgentOverride(root, 'ia-avaliador', { body: 'Avalia o risco do plano.', tier: 'medium', tools: ['Read'], description: 'Avalia o impacto', portrait: 'seguranca' });
  assert.match(read(root, '.ia-core', 'agents', 'ia-avaliador.md'), /^portrait: seguranca$/m);
  assert.equal(studio.studioState(root).agents.find((agent) => agent.name === 'ia-avaliador').portrait, 'seguranca');
  assert.throws(() => studio.saveAgentOverride(root, 'ia-avaliador', { body: 'x', tier: 'medium', tools: [], description: 'x', portrait: 'astronauta' }), /retrato inválido/);
  const flow = studio.newFlow(root, 'com-avaliador');
  flow.nodes.splice(1, 0, { id: 'aval', type: 'agent', title: 'Avaliador', agent: 'ia-avaliador', outcomes: ['ok'], x: 0, y: 0 });
  flow.edges = [{ id: 'a', from: 'start', outcome: 'next', to: 'aval' }, { id: 'b', from: 'aval', outcome: 'ok', to: flow.nodes.at(-1).id }];
  studio.saveFlow(root, 'com-avaliador', flow);
  studio.selectFlow(root, 'com-avaliador');
  studio.applyStudio(root);
  assert.doesNotMatch(read(root, '.claude', 'agents', 'ia-avaliador.md'), /portrait/, 'the coding tool never sees the portrait');
}));

test('live: the snapshot joins the flow, the portraits and what the hooks recorded; the stream pushes each change', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  const root = join(tmp, 'proj');
  try {
    initializeWorkspace(root);
    issue(root, 'WI-001', { title: 'Exportar pedidos em CSV', history: '- 2026-12-23 · 01 · ia-architect (opus) · ok · runs/WI-001/01-architect.md\n- 2026-12-23 · 02 · humano · plano v1 aprovado\n' });
    issue(root, 'WI-000', { status: 'done' });
    const runs = join(root, '.ia-core', 'runs', 'WI-001');
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, '01-architect.md'), '# plano\nResult: ok\n');
    writeFileSync(join(runs, 'events.jsonl'), events([{ ev: 'start', run: '01-architect', agent: 'ia-architect' }, { ev: 'tool', agent: 'ia-architect', agentId: 'a1', tool: 'Read', arg: 'src/a.js' }, { ev: 'stop', run: '01-architect', agent: 'ia-architect', agentId: 'a1', result: 'ok' }]) + '{torn');
    writeFileSync(join(runs, 'usage.jsonl'), JSON.stringify({ v: 1, at: 'x', key: 's:a1:opus', run: '01-architect', agent: 'ia-architect', model: 'claude-opus', session: 's', input: 10, output: 20, cacheWrite: 0, cacheRead: 70, calls: 2, unknown: 0 }) + '\n');

    const list = studio.liveIssues(root);
    assert.deepEqual(list.map((entry) => [entry.id, entry.open, entry.recorded]), [['WI-001', true, true], ['WI-000', false, false]], 'open issues first, even when a finished one changed later');
    const snap = studio.liveSnapshot(root, root, 'WI-001');
    assert.equal(snap.title, 'Exportar pedidos em CSV');
    assert.equal(snap.flowName, 'default');
    assert.equal(snap.events.length, 3, 'a torn last line is skipped');
    assert.equal(snap.runFiles[Object.keys(snap.agents).find((id) => snap.agents[id].name === 'ia-architect')], '01-architect');
    assert.deepEqual(Object.values(snap.agents).filter((agent) => agent.name === 'ia-tester').map((agent) => agent.portrait).sort(), ['testador', 'verificador'], 'the tester writes tests in one step and runs them in another');
    assert.deepEqual(snap.runs.map((run) => run.file), ['01-architect']);
    assert.deepEqual(snap.usage, [{ run: '01-architect', model: 'claude-opus', tokens: 100 }]);
    assert.equal(snap.tool, 'claude', 'the measured models say which tool ran the issue');
    writeFileSync(join(runs, 'usage.jsonl'), JSON.stringify({ v: 1, at: 'x', key: 'c:01-architect:g', run: '01-architect', agent: 'ia-architect', model: 'gemini-4-argon-medium', session: 'c', input: 10, output: 20, cacheWrite: 0, cacheRead: 70, calls: 2, unknown: 0 }) + '\n');
    assert.equal(studio.liveSnapshot(root, root, 'WI-001').tool, 'antigravity', 'an issue run in Antigravity shows its tiers and models');
    const agRoot = join(tmp, 'ag');
    initializeWorkspace(agRoot, 'antigravity');
    issue(agRoot, 'WI-002', {});
    assert.equal(studio.liveSnapshot(agRoot, agRoot, 'WI-002').tool, 'antigravity', 'nothing measured yet: the project\'s own tool');
    writeFileSync(join(runs, 'usage.jsonl'), JSON.stringify({ v: 1, at: 'x', key: 's:a1:opus', run: '01-architect', agent: 'ia-architect', model: 'claude-opus', session: 's', input: 10, output: 20, cacheWrite: 0, cacheRead: 70, calls: 2, unknown: 0 }) + '\n');
    assert.deepEqual(snap.history, [{ date: '2026-12-23', agent: 'ia-architect', model: 'opus', result: 'ok', run: '01-architect' }, { date: '2026-12-23', agent: 'humano', model: '', result: 'plano v1 aprovado', run: '' }]);
    assert.ok(snap.flow.nodes.every((node) => !('instructions' in node)), 'the orchestrator instructions stay out of the page');
    assert.throws(() => studio.liveSnapshot(root, join(tmp, 'elsewhere'), 'WI-001'), /checkout desconhecido/, 'only this project and its worktrees are read');
    assert.throws(() => studio.liveSnapshot(root, root, '../x'), /não encontrada/);

    const srv = studio.studioServer(root);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      assert.match(await (await fetch(`http://127.0.0.1:${port}/live`)).text(), /<title>/);
      assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/live`)).json()).issues[0].id, 'WI-001');
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/live/stream?id=nope`)).status, 400);
      const controller = new AbortController();
      const response = await fetch(`http://127.0.0.1:${port}/api/live/stream?id=WI-001`, { signal: controller.signal });
      assert.match(response.headers.get('content-type'), /text\/event-stream/);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const snapshots = () => text.split('\n\n').filter((chunk) => chunk.startsWith('event: snapshot')).map((chunk) => JSON.parse(chunk.slice(chunk.indexOf('data: ') + 6)));
      const until = async (count) => { while (snapshots().length < count) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); } };
      await until(1);
      assert.equal(snapshots()[0].events.length, 3);
      await new Promise((r) => setTimeout(r, 30));
      writeFileSync(join(runs, 'events.jsonl'), events([{ ev: 'start', run: '01-architect', agent: 'ia-architect' }, { ev: 'stop', run: '01-architect', result: 'ok' }, { ev: 'start', run: '02-tester-write', agent: 'ia-tester' }]));
      await until(2);
      assert.equal(snapshots()[1].events.at(-1).run, '02-tester-write', 'a change on disk reaches the page without a reload');
      controller.abort();
    } finally { srv.close(); }
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('live: an issue running in a git worktree shows up in the main checkout\'s Studio', { skip: spawnSync('git', ['--version']).error && 'git not available' }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-studio-'));
  const root = join(tmp, 'proj');
  const git = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  try {
    initializeWorkspace(root);
    git(root, ['init', '-q']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'init']);
    const wt = join(tmp, 'wt');
    git(root, ['worktree', 'add', '-q', '-b', 'issue/WI-007', wt]);
    issue(wt, 'WI-007');
    const found = studio.liveIssues(root).find((entry) => entry.id === 'WI-007');
    assert.ok(found, 'the worktree issue is listed');
    assert.deepEqual([found.branch, found.main], ['issue/WI-007', false]);
    assert.equal(studio.liveSnapshot(root, found.checkout, 'WI-007').branch, 'issue/WI-007');
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
