#!/usr/bin/env node
import { checkWorkspace, EXIT, initializeWorkspace, RUNTIME_VERSION, updateWorkspace, validateManifest } from './runtime.js';
import { PROJECT_HELP, runProject } from './project.mjs';
import { applyStudio, exportFlow, importFlow, libraryFlows, saveToLibrary, selectFlow, startStudio } from './studio.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function help(): void {
  console.log(`IA Engineering Core ${RUNTIME_VERSION}

Usage:
  ia-core init [directory] [--adapters claude,codex,antigravity|all]
                                 Install IA-Core in an existing project (git optional)
  ia-core update <directory> [--adapters ...]
                                 Refresh IA-Core-owned files; add adapters. Backs up changed files.
  ia-core check [directory] [--no-update]
                                 Preflight of every run. Updates the CLI (npm) and this project's IA-Core files by itself.
                                 Exit 0 current · 6 updated, restart the session · 3 outdated, not fixed · 4 .ia-core ignored by git
                                 --no-update only reports. IA_CORE_NO_SELF_UPDATE=1 keeps the CLI version
  ia-core validate [directory]   Validate ia-core.json
  ia-core studio [directory]     Open the local editor for flows and agents (default is read-only; clone to edit)
  ia-core flow export <name> [--out file] [--project dir]
                                 Save a flow + the project agents it uses as one JSON file (also kept in ~/.ia-core/flows)
  ia-core flow import <file> [--as name] [--replace] [--replace-agents] [--select] [--project dir]
                                 Bring an exported flow into a project; --select uses it and regenerates the files
  ia-core flow list              Flows kept in this machine's library (~/.ia-core/flows), saved on every Aplicar
  ia-core version | --help

Project commands: ia-core <command>, or inside a project without the Core: node .ia-core/bin/ia-core.mjs <command>
${PROJECT_HELP}

IA-Core installs instructions, agents, a skill and hooks for your coding tool. It never calls a model itself:
the human starts the tool, approves the plan once, reviews the handoff and runs the app.`);
}

const [command, ...rest] = process.argv.slice(2);
const positional = rest.filter((value, index) => !value.startsWith('--') && !(index > 0 && rest[index - 1].startsWith('--')));
function option(name: string): string | undefined {
  const index = rest.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = rest[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for --${name}`);
  return value;
}

/** `ia-core flow export|import|list`: carry a flow out of one checkout and into another (or keep it in the machine library). */
function flowCommand(args: string[]): number {
  const VALUED = ['out', 'project', 'as'];
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) { words.push(arg); continue; }
    const key = arg.slice(2);
    if (VALUED.includes(key)) { const value = args[++i]; if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`); values[key] = value; } else flags.add(key);
  }
  const [action, target] = words;
  const root = resolve(values.project ?? '.');
  if (action === 'list') {
    const entries = libraryFlows();
    if (!entries.length) { console.log('Biblioteca vazia: cada Aplicar no Studio (e cada exportação) guarda o fluxo em ~/.ia-core/flows.'); return EXIT.ok; }
    for (const entry of entries) console.log(`${entry.project}/${entry.name}  ·  ${entry.exportedAt.slice(0, 16).replace('T', ' ')}  ·  IA-Core ${entry.coreVersion}  ·  agentes: ${entry.agents.join(', ') || '—'}\n  ${entry.path}`);
    return EXIT.ok;
  }
  if (!existsSync(join(root, '.ia-core'))) { console.error(`IA-Core não está instalado em ${root} (sem .ia-core).`); return EXIT.usage; }
  if (action === 'export' && target) {
    const pack = exportFlow(root, target);
    const out = resolve(values.out ?? `${target}.ia-flow.json`);
    writeFileSync(out, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    const kept = saveToLibrary(root, target);
    console.log(`Fluxo "${target}" exportado: ${out}\nAgentes junto: ${Object.keys(pack.agents).join(', ') || 'nenhum (só agentes do IA-Core)'}${pack.skills.length ? `\nSkills que os agentes usam (não vão no arquivo; instale no destino): ${pack.skills.join(', ')}` : ''}\nCópia na biblioteca: ${kept}`);
    return EXIT.ok;
  }
  if (action === 'import' && target) {
    const result = importFlow(root, JSON.parse(readFileSync(resolve(target), 'utf8')), { as: values.as, replace: flags.has('replace'), replaceAgents: flags.has('replace-agents') });
    const errors = result.issues.filter((issue) => issue.level === 'error');
    console.log(`Fluxo "${result.name}" importado em ${root}.${result.agentsWritten.length ? `\nAgentes gravados: ${result.agentsWritten.join(', ')}` : ''}${result.agentsSame.length ? `\nAgentes já iguais: ${result.agentsSame.join(', ')}` : ''}`);
    if (result.missingSkills.length) console.log(`Skills que faltam no projeto (o agente segue sem elas): ${result.missingSkills.join(', ')} — instale pelo Studio.`);
    if (errors.length) { console.error(`O fluxo tem ${errors.length} erro(s); corrija no Studio antes de usar:\n${errors.map((issue) => `  - ${issue.message}`).join('\n')}`); return EXIT.ok; }
    if (flags.has('select')) {
      selectFlow(root, result.name);
      const applied = applyStudio(root);
      console.log(`Em uso pelo /ia-core-issue. Reinicie a sessão da ferramenta.`);
      return applied;
    }
    console.log(`Para usar: abra o Studio e clique em Aplicar, ou importe com --select.`);
    return EXIT.ok;
  }
  console.error('Uso: ia-core flow export <nome> [--out arquivo] · ia-core flow import <arquivo> [--as nome] [--replace] [--replace-agents] [--select] · ia-core flow list');
  return EXIT.usage;
}

let code: number = EXIT.ok;
try {
  switch (command) {
    case 'init': code = initializeWorkspace(positional[0], option('adapters')); break;
    case 'update': code = updateWorkspace(positional[0], option('adapters')); break;
    case 'check': code = checkWorkspace(rest.find((value) => !value.startsWith('--')), !rest.includes('--no-update')); break;
    case 'validate': code = validateManifest(positional[0]); break;
    case 'studio': code = startStudio(positional[0]); break;
    case 'flow': code = flowCommand(rest); break;
    case 'version': console.log(RUNTIME_VERSION); break;
    case '--help': case '-h': case undefined: help(); break;
    default: {
      const result = runProject(command, rest);
      if (result === undefined) { console.error(`Unknown command: ${command}`); help(); code = EXIT.usage; } else code = result;
    }
  }
} catch (error) {
  console.error(`IA-Core ${command}: ${(error as Error).message}`);
  code = EXIT.error;
}
process.exitCode = code;
