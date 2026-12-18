#!/usr/bin/env node
import { checkWorkspace, EXIT, initializeWorkspace, RUNTIME_VERSION, updateWorkspace, validateManifest } from './runtime.js';
import { PROJECT_HELP, runProject } from './project.mjs';
import { startStudio } from './studio.js';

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

let code: number = EXIT.ok;
try {
  switch (command) {
    case 'init': code = initializeWorkspace(positional[0], option('adapters')); break;
    case 'update': code = updateWorkspace(positional[0], option('adapters')); break;
    case 'check': code = checkWorkspace(rest.find((value) => !value.startsWith('--')), !rest.includes('--no-update')); break;
    case 'validate': code = validateManifest(positional[0]); break;
    case 'studio': code = startStudio(positional[0]); break;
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
