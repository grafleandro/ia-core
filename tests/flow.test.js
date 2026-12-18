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
