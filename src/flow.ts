// Flow as data (Fase 1). A flow spec describes the pipeline structure; the SKILL.md is generated from it.
// The package default flow is read-only; projects clone it into an editable custom flow (Fase 2). Dependency-free.
import { readFileSync } from 'node:fs';

export interface FlowStep {
  id: string;
  n?: string;
  title: string;
  kind?: 'agent' | 'gate' | 'system' | 'parallel' | 'sequence';
  agent?: string;
  tier?: 'strong' | 'medium' | 'cheap';
  mode?: string;
  runFile?: string;
  blocking?: boolean;
  gate?: string;
  note?: string;
  condition?: string;
  parallelN?: boolean;
  parallel?: FlowStep[];
  sequence?: FlowStep[];
}

export interface Flow {
  name: string;
  readOnly?: boolean;
  pipelineSummary: string;
  loop: { maxRemediation: number; blocking: string };
  runFileOrder: string[];
  steps: FlowStep[];
}

/** Load a flow spec from a JSON file. */
export function loadFlow(path: string): Flow {
  return JSON.parse(readFileSync(path, 'utf8')) as Flow;
}

/** Every run-file a flow declares, in document order (nested parallel/sequence steps included). */
export function flowRunFiles(flow: Flow): string[] {
  const out: string[] = [];
  const visit = (step: FlowStep): void => {
    if (step.runFile) out.push(step.runFile);
    for (const child of step.parallel ?? []) visit(child);
    for (const child of step.sequence ?? []) visit(child);
  };
  for (const step of flow.steps) visit(step);
  return out;
}

/** Render a flow into the ia-core-issue SKILL.md, filling the prose template's placeholders from the spec. */
export function renderSkill(flow: Flow, template: string): string {
  return template
    .split('{{pipelineSummary}}').join(flow.pipelineSummary)
    .split('{{maxRemediation}}').join(String(flow.loop.maxRemediation))
    .split('{{blocking}}').join(flow.loop.blocking);
}
