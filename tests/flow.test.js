import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { loadFlow, renderSkill, flowRunFiles } = await import(pathToFileURL(resolve('dist/flow.js')).href);
const read = (...p) => readFileSync(resolve(...p), 'utf8');

const flow = loadFlow(resolve('templates/flows/default.json'));
const template = read('templates', 'flows', 'skill.template.md');
const golden = read('templates', 'project', '.claude', 'skills', 'ia-core-issue', 'SKILL.md');

test('the default flow regenerates the current SKILL.md byte-for-byte', () => {
  assert.equal(renderSkill(flow, template), golden);
});

test('default.json run files match the declared run-file order', () => {
  assert.deepEqual(flowRunFiles(flow), flow.runFileOrder);
});

test('the default flow is read-only and carries the pipeline steps', () => {
  assert.equal(flow.readOnly, true);
  assert.equal(flow.loop.maxRemediation, 3);
  assert.deepEqual(flow.steps.map((s) => s.id), ['preflight', 'architect', 'approval', 'tests-design', 'implementers', 'review-chain', 'handoff']);
});

test('the template no longer hardcodes the generated values', () => {
  assert.ok(template.includes('{{pipelineSummary}}') && template.includes('{{maxRemediation}}') && template.includes('{{blocking}}'));
});

// ---------------------------------------------------------------- open flow (graph)
const { toGraphFlow, validateFlow, renderGraphSkill, runFiles, stepOrder, graphSummary, flowLimits } = await import(pathToFileURL(resolve('dist/flow.js')).href);
const graphTemplate = read('templates', 'flows', 'graph.template.md');
const facts = Object.fromEntries(['ia-architect', 'ia-tester', 'ia-designer', 'ia-implementer', 'ia-security', 'ia-reviewer'].map((name) => [name, { promptChars: 1200 }]));
const drawn = () => toGraphFlow(structuredClone(flow), flow.graph);

test('the default drawn as a graph is valid and keeps the run-file names', () => {
  const graph = drawn();
  assert.deepEqual(validateFlow(graph, facts), []);
  const runs = runFiles(graph);
  const ordered = stepOrder(graph).filter((node) => runs.has(node.id)).map((node) => `${runs.get(node.id)}${node.parallel ? '-<group>' : ''}`);
  assert.deepEqual(ordered, flow.runFileOrder);
  assert.equal(graphSummary(graph), 'Architect → Human plan approval → Tester (write) + Designer → Implementers → Security → Review → Verification → Handoff');
});

test('a graph flow renders the steps, results, parallelism, joins and loops /ia-core-issue follows', () => {
  const skill = renderGraphSkill({ ...drawn(), name: 'mine' }, graphTemplate);
  assert.match(skill, /^# IA-Core issue pipeline — flow "mine"$/m);
  assert.match(skill, /## 2\. Human plan approval \(human gate\)/);
  assert.match(skill, /`devolvido` → 1\. Architect — revise/);
  assert.match(skill, /Runs in parallel with 4\. Designer/);
  assert.match(skill, /Starts after 3\. Tester \(write\), 4\. Designer/);
  assert.match(skill, /`bloqueado` → 5\. Implementers — remediation cycle/);
  assert.match(skill, /Only when `design: yes`/);
  assert.match(skill, /## Remediation \(max 3 cycles\)/);
  assert.match(skill, /## 9\. Handoff/);
  assert.doesNotMatch(skill, /\{\{\w+\}\}/, 'every placeholder is filled');
});

test('step limits render into the skill and are exported for ia-core usage', () => {
  const graph = drawn();
  const reviewer = graph.nodes.find((node) => node.id === 'reviewer');
  reviewer.limits = { maxTokens: 50000, maxCalls: 2, maxLines: 40 };
  graph.edges.push({ id: 'lim', from: 'reviewer', outcome: 'limite', to: 'end' });
  const skill = renderGraphSkill(graph, graphTemplate);
  assert.match(skill, /Limits: at most 2 call\(s\) of this step per issue.*at most 50000 tokens per call.*at most 40 lines/);
  assert.match(skill, /- limit reached → 9\. Handoff\./);
  assert.deepEqual(flowLimits(graph), [{ run: '06-reviewer', title: 'Review', maxTokens: 50000, maxCalls: 2 }]);
});

test('validation catches a flow drawn wrong', () => {
  const messages = (graph, agents = facts) => validateFlow(graph, agents).filter((issue) => issue.level === 'error').map((issue) => issue.message).join('\n');
  const noEnd = drawn(); noEnd.nodes = noEnd.nodes.filter((node) => node.type !== 'end'); noEnd.edges = noEnd.edges.filter((edge) => edge.to !== 'end');
  assert.match(messages(noEnd), /precisa de um bloco Fim/);
  const unlinked = drawn(); unlinked.edges = unlinked.edges.filter((edge) => !(edge.from === 'security' && edge.outcome === 'ok'));
  assert.match(messages(unlinked), /"Security": o resultado "ok" precisa estar ligado/);
  const loop = drawn(); loop.edges.find((edge) => edge.from === 'verify' && edge.outcome === 'ok').to = 'implementers';
  assert.match(messages(loop), /caminho normal .* entra em loop/);
  const unknown = drawn(); unknown.nodes.find((node) => node.id === 'reviewer').agent = 'ia-ghost';
  assert.match(messages(unknown), /O agente ia-ghost não existe/);
  assert.match(messages(drawn(), { ...facts, 'ia-reviewer': { promptChars: 4500 } }), /4500 caracteres \(máx\. 4000\)/);
  const gate = drawn(); gate.edges = gate.edges.filter((edge) => !(edge.from === 'approval' && edge.outcome === 'aprovado'));
  assert.match(messages(gate), /precisa da saída "aprovado"/);
  const badOutcome = drawn(); badOutcome.edges.push({ id: 'x', from: 'architect', outcome: 'talvez', to: 'end' });
  assert.match(messages(badOutcome), /não tem o resultado "talvez"/);
});

test('a new step gets a run-file number no explicit run file uses, and a dependency is not called parallel', () => {
  const graph = drawn();
  graph.nodes.push({ id: 'dba', type: 'agent', title: 'DBA', agent: 'ia-reviewer', outcomes: ['ok'], x: 600, y: 800 });
  graph.edges.push({ id: 'a', from: 'reviewer', outcome: 'ok', to: 'dba' }, { id: 'b', from: 'dba', outcome: 'ok', to: 'verify' });
  assert.equal(runFiles(graph).get('dba'), '08-reviewer');
  const skill = renderGraphSkill(graph, graphTemplate);
  const verify = skill.slice(skill.indexOf('. Verification\n'));
  assert.doesNotMatch(verify.slice(0, verify.indexOf('Results:')), /in parallel with/);
  assert.match(verify, /Starts after 7\. Review, 8\. DBA/);
});

test('a result may jump over steps, but a jump past every human gate to an editing agent is warned', () => {
  const editors = { ...facts, 'ia-implementer': { promptChars: 1200, edits: true }, 'ia-tester': { promptChars: 1200, edits: true } };
  const warnings = (graph) => validateFlow(graph, editors).filter((issue) => issue.level === 'warning').map((issue) => issue.message).join('\n');
  assert.equal(warnings(drawn()), '');
  const skipDesign = drawn();
  skipDesign.nodes.find((node) => node.id === 'tester-write').outcomes = ['ok', 'sem-design'];
  skipDesign.edges.push({ id: 'j1', from: 'tester-write', outcome: 'sem-design', to: 'implementers' });
  assert.deepEqual(validateFlow(skipDesign, editors), []);
  assert.match(renderGraphSkill(skipDesign, graphTemplate), /`sem-design` → 5\. Implementers/);
  const skipGate = drawn();
  skipGate.nodes.find((node) => node.id === 'architect').outcomes = ['ok', 'simples'];
  skipGate.edges.push({ id: 'j2', from: 'architect', outcome: 'simples', to: 'implementers' });
  assert.equal(validateFlow(skipGate, editors).filter((issue) => issue.level === 'error').length, 0);
  assert.match(warnings(skipGate), /"Implementers" pode rodar sem passar por uma aprovação humana/);
});
