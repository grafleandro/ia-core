import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const runtime = resolve('dist/project.mjs');
const fixture = resolve('tests/fixtures/antigravity-conversation.db');

// A temp HOME with an Antigravity conversation DB, and a temp project with one in-progress issue.
function scene(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'ia-core-ag-'));
  try {
    const home = join(tmp, 'home');
    const conversations = join(home, '.gemini', 'antigravity', 'conversations');
    const project = join(tmp, 'project');
    mkdirSync(conversations, { recursive: true });
    mkdirSync(join(project, '.ia-core', 'issues'), { recursive: true });
    mkdirSync(join(project, '.ia-core', 'runs', 'WI-1'), { recursive: true });
    writeFileSync(join(project, '.ia-core', 'issues', 'WI-1.md'), '---\nid: WI-1\nstatus: in-progress\n---\n\n# WI-1\n\n## Limitações e handoff\n- x\n');
    writeFileSync(join(project, '.ia-core', 'runs', 'WI-1', 'run.md'), 'run\n');
    fn({ home, conversations, project });
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
function usage(project, home, extra = []) {
  const result = spawnSync(process.execPath, [runtime, 'usage', '--issue', 'WI-1', '--dir', project, ...extra], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } }); // os.homedir() reads USERPROFILE on Windows
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout + result.stderr;
}
const ageDays = (file, days) => { const t = Date.now() / 1000 - days * 86400; utimesSync(file, t, t); };

test('captures Antigravity context tokens (not cost) from the conversation DB', () => scene(({ home, conversations, project }) => {
  const db = join(conversations, 'conv.db');
  copyFileSync(fixture, db);
  ageDays(db, 0); // copyFileSync keeps the fixture's old mtime on Windows; the conversation is "now"
  ageDays(join(project, '.ia-core', 'runs', 'WI-1', 'run.md'), 1); // issue started before the conversation
  const out = JSON.parse(usage(project, home, ['--json']));
  assert.ok(out.antigravity, 'antigravity block present');
  assert.equal(out.antigravity.contextPeak, 1200);
  assert.deepEqual(out.antigravity.models, ['gemini-3.1-pro-low']);
  const row = out.antigravity.rows[0];
  assert.deepEqual([row.system, row.tools, row.messages, row.total, row.window], [800, 300, 100, 1200, 128000]);
  assert.equal(out.antigravity.rows.length, 1);
  // never a monetary cost for Antigravity
  assert.equal(out.costUsd, null);
}));

test('--write stamps a separate "Contexto (Antigravity)" section and a context.jsonl, with the model tier', () => scene(({ home, conversations, project }) => {
  copyFileSync(fixture, join(conversations, 'conv.db'));
  ageDays(join(conversations, 'conv.db'), 0); // see above: Windows keeps the fixture's mtime
  ageDays(join(project, '.ia-core', 'runs', 'WI-1', 'run.md'), 1);
  usage(project, home, ['--write']);
  assert.ok(existsSync(join(project, '.ia-core', 'runs', 'WI-1', 'context.jsonl')), 'context.jsonl written');
  const record = readFileSync(join(project, '.ia-core', 'issues', 'WI-1.md'), 'utf8');
  assert.match(record, /^## Contexto \(Antigravity\)/m);
  assert.match(record, /^contextTokens: 1200$/m);
  assert.match(record, /gemini-3\.1-pro-low \(strong\)/); // pro → strong tier
  assert.doesNotMatch(record, /\$\d/, 'no monetary cost in the context section');
}));

test('a conversation older than the issue window is not attributed to it', () => scene(({ home, conversations, project }) => {
  const db = join(conversations, 'conv.db');
  copyFileSync(fixture, db);
  ageDays(db, 3); // the conversation predates the issue by 3 days
  // run.md stays "now" → issue started after the conversation → excluded
  const out = JSON.parse(usage(project, home, ['--json']));
  assert.equal(out.antigravity, null);
}));

test('no Antigravity data is a silent no-op, not an error', () => scene(({ home, project }) => {
  const out = JSON.parse(usage(project, home, ['--json']));
  assert.equal(out.antigravity, null);
  assert.match(usage(project, home), /not measured/);
}));
