import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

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
