#!/usr/bin/env node
/**
 * IA-Core project runtime — one dependency-free file.
 * Shipped twice: imported by the Core CLI (dist/project.mjs) and vendored into every project as
 * `.ia-core/bin/ia-core.mjs`, so Claude Code hooks, git hooks and CI run it without the Core checkout.
 * It never calls a model: it reads records, transcripts and git, and answers with text and exit codes.
 */
import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.10.0';
export const EXIT = { ok: 0, error: 1, usage: 2, outdated: 3, ignored: 4, overBudget: 5, updated: 6 } as const;

// ---------------------------------------------------------------- helpers

export function slash(path: string): string { return path.replaceAll('\\', '/'); }
export function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
export function readJson<T>(path: string): T { return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')) as T; }
function run(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  return { ok: !result.error && result.status === 0, stdout: (result.stdout ?? '').replace(/\s+$/, '') };
}
export function compact(value: number): string {
  return value < 1000 ? String(Math.round(value)) : value < 1e6 ? `${(value / 1e3).toFixed(1)}k` : `${(value / 1e6).toFixed(2)}M`;
}
const percent = (part: number, whole: number): string => whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';

export function frontmatter(markdown: string): Record<string, string> {
  const match = markdown.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out: Record<string, string> = {};
  if (!match) return out;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (pair) out[pair[1]] = pair[2].replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
export function markdownSection(markdown: string, heading: string): string {
  const match = markdown.match(new RegExp(`^## ${heading}\\s*\\r?\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'));
  return match?.[1] ?? '';
}
const listLines = (section: string): string[] => section.match(/^\s*-\s+\S.*$/gm) ?? [];

// ---------------------------------------------------------------- project config and records

export type Mode = 'off' | 'warn' | 'block';
export type Price = { input: number; output: number; cacheWrite: number; cacheRead: number };
export type ProjectConfig = { enforcement: { mode: Mode; exempt: string[] }; budget: { tokensPerIssue: number; orchestratorContext: number; orchestratorTokens: number }; pricing: Record<string, Price>; defaultPricing: boolean; memory: { maxNotes: number } };
export const MODES: readonly Mode[] = ['off', 'warn', 'block'];
/** Context size (tokens) of the main session above which the orchestrator is warned; 0 turns the warning off. */
export const DEFAULT_ORCHESTRATOR_CONTEXT = 150_000;
/** Learned notes kept in .ia-core/memory.md (about 1k tokens at 40); older ones move to the archive. 0 turns memory off. */
export const DEFAULT_MEMORY_NOTES = 40;
/** Tokens the orchestrator may spend on one issue before `usage` reports it (a note, not an over-budget exit); 0 turns it off. */
export const DEFAULT_ORCHESTRATOR_TOKENS = 20_000_000;
/**
 * Anthropic list prices, USD per million tokens, used when ia-core.json has no `pricing` (a `pricing` table replaces this one).
 * Cache writes at the 5-minute rate; Haiku 5.5 at its price for prompts up to 100k tokens. Source: platform.claude.com pricing.
 */
export const PRICING_AS_OF = '2026-12-24';
const list = (input: number, cacheRead: number, output: number): Price => ({ input, output, cacheWrite: input * 1.25, cacheRead });
export const DEFAULT_PRICING: Record<string, Price> = {
  'fable-5-2': list(8, 0.2, 40), 'mythos-5-2': list(8, 0.2, 40), 'fable-5-1': list(10, 0.25, 50), 'mythos-5-1': list(10, 0.25, 50), 'fable-5': list(10, 1, 50), 'mythos-5': list(10, 1, 50),
  'opus-5-6': list(4, 0.2, 20), 'opus-5-5': list(4, 0.2, 20), 'opus-5': list(5, 0.5, 25), 'opus-4-8': list(5, 0.5, 25), 'opus-4-7': list(5, 0.5, 25), 'opus-4-6': list(5, 0.5, 25), 'opus-4-5': list(5, 0.5, 25), 'opus-4-1': list(15, 1.5, 75), 'opus-4': list(15, 1.5, 75),
  'sonnet-5-6': list(2, 0.1, 10), 'sonnet-5-5': list(2, 0.1, 10), 'sonnet-5': list(2, 0.2, 10), 'sonnet-4-6': list(3, 0.3, 15), 'sonnet-4-5': list(3, 0.3, 15), 'sonnet-4': list(3, 0.3, 15),
  'haiku-5-5': list(0.1, 0.01, 0.5), 'haiku-4-5': list(1, 0.1, 5),
};

/** ia-core.json settings this runtime reads; anything missing or malformed falls back to the default. */
export function projectConfig(root: string): ProjectConfig {
  const config: ProjectConfig = { enforcement: { mode: 'warn', exempt: [] }, budget: { tokensPerIssue: 0, orchestratorContext: DEFAULT_ORCHESTRATOR_CONTEXT, orchestratorTokens: DEFAULT_ORCHESTRATOR_TOKENS }, pricing: {}, defaultPricing: false, memory: { maxNotes: DEFAULT_MEMORY_NOTES } };
  try {
    const data = readJson<Record<string, unknown>>(join(root, 'ia-core.json'));
    if (isRecord(data.enforcement)) {
      if (MODES.includes(data.enforcement.mode as Mode)) config.enforcement.mode = data.enforcement.mode as Mode;
      if (Array.isArray(data.enforcement.exempt)) config.enforcement.exempt = data.enforcement.exempt.filter((value): value is string => typeof value === 'string' && value.length > 0).map(slash);
    }
    if (isRecord(data.budget) && typeof data.budget.tokensPerIssue === 'number' && data.budget.tokensPerIssue > 0) config.budget.tokensPerIssue = data.budget.tokensPerIssue;
    if (isRecord(data.budget) && typeof data.budget.orchestratorContext === 'number' && data.budget.orchestratorContext >= 0) config.budget.orchestratorContext = data.budget.orchestratorContext;
    if (isRecord(data.budget) && typeof data.budget.orchestratorTokens === 'number' && data.budget.orchestratorTokens >= 0) config.budget.orchestratorTokens = data.budget.orchestratorTokens;
    if (isRecord(data.memory) && typeof data.memory.maxNotes === 'number' && data.memory.maxNotes >= 0) config.memory.maxNotes = Math.floor(data.memory.maxNotes);
    if (isRecord(data.pricing)) {
      const number = (value: unknown): number => typeof value === 'number' && value >= 0 ? value : 0;
      for (const [model, price] of Object.entries(data.pricing)) if (isRecord(price)) config.pricing[model.toLowerCase()] = { input: number(price.input), output: number(price.output), cacheWrite: number(price.cacheWrite), cacheRead: number(price.cacheRead) };
    }
  } catch { /* missing or unreadable ia-core.json: defaults */ }
  if (!Object.keys(config.pricing).length) { config.pricing = { ...DEFAULT_PRICING }; config.defaultPricing = true; }
  return config;
}

/** Files IA-Core installs or owns: changing them never needs an issue. */
const TOOLING = ['.ia-core/', '.claude/', '.codex/', '.agents/', 'ia-core.json', 'README.ia-core.md', 'CLAUDE.md', 'AGENTS.md'];
/** The enforcement machinery itself: in block mode the coding tool may not edit these without a bypass. */
const PROTECTED = ['.ia-core/bin/', '.claude/settings.json', '.agents/hooks.json', 'ia-core.json'];
const BYPASS_FILE = '.ia-core/bypass.json';
const under = (path: string, prefixes: string[]): boolean => prefixes.some((prefix) => prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`));
/** True when a project-relative path is outside the pipeline's scope (tooling, or listed in enforcement.exempt). */
export function isExempt(path: string, config: ProjectConfig): boolean { return under(path, TOOLING) || under(path, config.enforcement.exempt); }

export type IssueRecord = { id: string; file: string; markdown: string; meta: Record<string, string> };
export function issueRecords(root: string): IssueRecord[] {
  const directory = join(root, '.ia-core', 'issues');
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((file) => file.endsWith('.md') && !file.endsWith('.design.md')).sort().map((file) => {
    const markdown = readFileSync(join(directory, file), 'utf8');
    const meta = frontmatter(markdown);
    return { id: meta.id ?? basename(file, '.md'), file: join(directory, file), markdown, meta };
  });
}
export function issueRecord(root: string, id: string): IssueRecord | null {
  if (!/^[\w.-]+$/.test(id) || /^\.+$/.test(id)) return null;
  const file = join(root, '.ia-core', 'issues', `${id}.md`);
  if (!existsSync(file)) return null;
  const markdown = readFileSync(file, 'utf8');
  return { id, file, markdown, meta: frontmatter(markdown) };
}
const PENDING = ['draft', 'awaiting-plan-approval'];
const FINISHED = ['ready-for-human-review', 'done'];
const STATUSES = [...PENDING, 'in-progress', 'needs-human-decision', ...FINISHED];

function currentBranch(root: string): string | null {
  const result = run(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return result.ok && result.stdout ? result.stdout : null;
}
/** The issue being worked in this checkout: `in-progress` (plan approved) on the current branch; `pending` still waits for the human. */
export function activeIssue(root: string): { active?: IssueRecord; pending?: IssueRecord } {
  const branch = currentBranch(root);
  const here = issueRecords(root).filter((record) => !record.meta.branch || record.meta.branch === 'none' || !branch || record.meta.branch === branch);
  return { active: here.find((record) => record.meta.status === 'in-progress'), pending: here.find((record) => PENDING.includes(record.meta.status)) };
}

export type Bypass = { reason: string; by: string; at: string; until: string };
export function activeBypass(root: string): Bypass | null {
  try {
    const bypass = readJson<Bypass>(join(root, BYPASS_FILE));
    if (typeof bypass.reason === 'string' && bypass.reason && Date.parse(bypass.until) > Date.now()) return bypass;
  } catch { /* no bypass */ }
  return null;
}

// ---------------------------------------------------------------- usage: tokens per issue, from Claude Code transcripts

export type Tokens = { input: number; output: number; cacheWrite: number; cacheRead: number };
export type UsageRow = Tokens & { v: number; at: string; key: string; run: string; agent: string; model: string; session: string; calls: number; unknown: number };
const zero = (): Tokens => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
export const totalTokens = (tokens: Tokens): number => tokens.input + tokens.output + tokens.cacheWrite + tokens.cacheRead;
function add(target: Tokens, source: Tokens): void { target.input += source.input; target.output += source.output; target.cacheWrite += source.cacheWrite; target.cacheRead += source.cacheRead; }

const RUN_REF = /\.ia-core[\\/]+runs[\\/]+([A-Za-z0-9][\w.-]*)[\\/]+(\d\d-[\w.-]+?)\.md/;
const RECORD_PATH = /(?:^|[\\/])\.ia-core[\\/]+issues[\\/]+([A-Za-z0-9][\w.-]*?)(?:\.design)?\.md$/;
const HANDOFF_WRITE = /\busage\b[^\n]*--issue[\s=]+([A-Za-z0-9][\w.-]*)[^\n]*--write|\busage\b[^\n]*--write[^\n]*--issue[\s=]+([A-Za-z0-9][\w.-]*)/;
type Call = { tokens: Tokens | null; model: string; issue: string | null };

/**
 * The issue a main-session tool call claims, if any. Only pipeline work claims: handing a run file to an agent
 * (the first run path in the prompt, the same rule as for subagents) or editing the issue's own record.
 * Reading, searching or shell commands that merely mention an issue never claim it.
 */
function claimOf(block: Record<string, unknown>): string | null {
  const input = isRecord(block.input) ? block.input : {};
  if (block.name === 'Agent' || block.name === 'Task') return String(input.prompt ?? '').match(RUN_REF)?.[1] ?? null;
  if (EDIT_TOOLS.includes(String(block.name))) return String(input.file_path ?? input.notebook_path ?? '').match(RECORD_PATH)?.[1] ?? null;
  return null;
}
/** A pipeline run starts here: the human typed /ia-core-issue, or the model loaded the skill. Its calls wait for the first claim. */
function startsPipeline(entry: Record<string, unknown>, message: Record<string, unknown>): boolean {
  if (entry.type === 'user') return /ia-core-issue/.test(typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''));
  return Array.isArray(message.content) && message.content.some((block) => isRecord(block) && block.type === 'tool_use' && block.name === 'Skill' && isRecord(block.input) && /ia-core-issue/.test(String(block.input.skill ?? block.input.command ?? '')));
}
/** A prompt the human typed (not a tool result handed back to the model). */
function humanPrompt(entry: Record<string, unknown>, message: Record<string, unknown>): boolean {
  if (entry.type !== 'user' || entry.isMeta === true) return false;
  if (typeof message.content === 'string') return true;
  return Array.isArray(message.content) && message.content.some((block) => isRecord(block) && block.type === 'text');
}

function callTokens(message: Record<string, unknown>): Tokens | null {
  const usage = message.usage;
  if (!isRecord(usage)) return null;
  const fields = [usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens];
  // A call whose usage was not recorded is unknown, never zero.
  if (fields.every((value) => typeof value !== 'number')) return null;
  const [input, output, cacheWrite, cacheRead] = fields.map((value) => typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return { input, output, cacheWrite, cacheRead };
}

/**
 * Reads a Claude Code transcript (JSON Lines) into one entry per model call.
 * Claude Code writes one line per content block and repeats the call's usage on each, so calls are keyed by message id.
 * `run` is the first `.ia-core/runs/<ID>/<file>.md` the transcript mentions — the run file the orchestrator handed to a subagent.
 * With `isIssue` (main session), each call is attributed to the issue its tool calls last referenced; ids that are not issues are ignored.
 */
export function readTranscript(path: string, isIssue?: (id: string) => boolean): { calls: Call[]; run: { id: string; file: string } | null } {
  const followIssue = Boolean(isIssue);
  const calls = new Map<string, Call>();
  let runRef: { id: string; file: string } | null = null;
  // Main session: `issue` is the last claimed issue; it ends at another claim, or at the first human prompt after
  // that issue's handoff (`usage --issue <ID> --write`). `pending` holds the calls of a pipeline run not claimed yet.
  let issue: string | null = null;
  let pending: Call[] | null = null;
  let closing = false;
  let anonymous = 0;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!isRecord(entry)) continue;
    if (!runRef) { const match = line.match(RUN_REF); if (match) runRef = { id: match[1], file: match[2] }; }
    const message = entry.message;
    if (!isRecord(message)) continue;
    if (followIssue && entry.isSidechain === true) continue;
    if (entry.type === 'user') {
      if (followIssue && humanPrompt(entry, message)) {
        if (closing) { issue = null; closing = false; }
        if (startsPipeline(entry, message)) { issue = null; closing = false; pending = []; }
      }
      continue;
    }
    if (entry.type !== 'assistant') continue;
    const model = typeof message.model === 'string' ? message.model : '';
    if (model === '<synthetic>') continue;
    if (followIssue && Array.isArray(message.content)) {
      if (startsPipeline(entry, message) && !pending) { issue = null; closing = false; pending = []; }
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== 'tool_use') continue;
        const claim = claimOf(block);
        if (claim && isIssue?.(claim)) {
          if (pending) for (const call of pending) call.issue = claim;
          pending = null; issue = claim; closing = false;
        } else if ((block.name === 'Bash' || block.name === 'PowerShell') && issue && isRecord(block.input)) {
          const handoff = String(block.input.command ?? '').match(HANDOFF_WRITE);
          if (handoff && (handoff[1] ?? handoff[2]) === issue) closing = true;
        }
      }
    }
    const id = typeof message.id === 'string' && message.id ? message.id : `anonymous-${anonymous++}`;
    const tokens = callTokens(message);
    const known = calls.get(id);
    if (!known) {
      const call: Call = { tokens, model, issue };
      calls.set(id, call);
      if (!issue && pending) pending.push(call);
    } else {
      if (issue) known.issue = issue;
      if (tokens) known.tokens = known.tokens ? { input: Math.max(known.tokens.input, tokens.input), output: Math.max(known.tokens.output, tokens.output), cacheWrite: Math.max(known.tokens.cacheWrite, tokens.cacheWrite), cacheRead: Math.max(known.tokens.cacheRead, tokens.cacheRead) } : tokens;
    }
  }
  return { calls: [...calls.values()], run: runRef };
}

function usageFile(root: string, id: string): string { return join(root, '.ia-core', 'runs', id, 'usage.jsonl'); }
/** Usage rows of an issue; the file is append-only (parallel agents finish together), so the last row per key wins. */
export function readUsage(root: string, id: string): UsageRow[] {
  const file = usageFile(root, id);
  if (!existsSync(file)) return [];
  const rows = new Map<string, UsageRow>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(line) as UsageRow; if (isRecord(row) && typeof row.key === 'string' && typeof row.run === 'string') rows.set(row.key, row); } catch { /* skip a torn line */ }
  }
  // A row with no calls is a tombstone left by `usage --rescan`: that session no longer claims this issue.
  return [...rows.values()].filter((row) => row.calls !== 0 || totalTokens(row) > 0).sort((a, b) => a.run.localeCompare(b.run) || a.at.localeCompare(b.at));
}
function recordCalls(root: string, id: string, calls: Call[], base: { key: string; run: string; agent: string; session: string }): void {
  if (!issueRecord(root, id)) return;
  const byModel = new Map<string, { tokens: Tokens; calls: number; unknown: number }>();
  for (const call of calls) {
    const entry = byModel.get(call.model) ?? { tokens: zero(), calls: 0, unknown: 0 };
    entry.calls += 1;
    if (call.tokens) add(entry.tokens, call.tokens); else entry.unknown += 1;
    byModel.set(call.model, entry);
  }
  const known = new Map(readUsage(root, id).map((row) => [row.key, row]));
  for (const [model, entry] of byModel) {
    const row: UsageRow = { v: 1, at: new Date().toISOString(), key: `${base.key}:${model}`, run: base.run, agent: base.agent, model, session: base.session, ...entry.tokens, calls: entry.calls, unknown: entry.unknown };
    const previous = known.get(row.key);
    if (previous && totalTokens(previous) === totalTokens(row) && previous.calls === row.calls) continue;
    mkdirSync(dirname(usageFile(root, id)), { recursive: true });
    appendFileSync(usageFile(root, id), `${JSON.stringify(row)}\n`, 'utf8');
  }
}
const home = (path: string): string => path.startsWith('~') ? join(homedir(), path.slice(1)) : path;

/** Main session: what the orchestrator itself spent, per issue it worked on. */
function recordSession(root: string, payload: Record<string, unknown>): void {
  const file = home(String(payload.transcript_path ?? ''));
  if (!file || !existsSync(file)) return;
  const session = String(payload.session_id ?? basename(file, '.jsonl'));
  const byIssue = new Map<string, Call[]>();
  const issues = new Map<string, boolean>();
  const isIssue = (id: string): boolean => { if (!issues.has(id)) issues.set(id, Boolean(issueRecord(root, id))); return issues.get(id) === true; };
  for (const call of readTranscript(file, isIssue).calls) if (call.issue) byIssue.set(call.issue, [...(byIssue.get(call.issue) ?? []), call]);
  for (const [id, calls] of byIssue) recordCalls(root, id, calls, { key: `${session}:main`, run: ORCHESTRATOR_RUN, agent: 'orchestrator', session });
}
/** Subagent finished: its transcript names the run file it was given, which names the issue and the pipeline step. */
function recordSubagent(root: string, payload: Record<string, unknown>): void {
  const file = home(String(payload.agent_transcript_path ?? ''));
  if (file && existsSync(file)) {
    const { calls, run: ref } = readTranscript(file);
    const session = String(payload.session_id ?? '');
    if (ref) recordCalls(root, ref.id, calls, { key: `${session}:${String(payload.agent_id ?? ref.file)}`, run: ref.file, agent: String(payload.agent_type ?? ''), session });
    if (ref && issueRecord(root, ref.id)) { try { liveStop(root, payload, ref, readFileSync(file, 'utf8').slice(-20000)); } catch { /* the animation is optional */ } }
  }
  recordSession(root, payload);
}

/** Claude Code keeps a session's transcript at <config>/projects/<encoded cwd>/<session>.jsonl. */
function sessionTranscript(session: string): string | null {
  const base = join(process.env.CLAUDE_CONFIG_DIR ? home(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), '.claude'), 'projects');
  if (!/^[\w.-]+$/.test(session)) return null;
  try { for (const directory of readdirSync(base)) { const file = join(base, directory, `${session}.jsonl`); if (existsSync(file)) return file; } } catch { /* no transcripts here */ }
  // An Antigravity conversation: its id is the folder name under brain/.
  for (const brain of agBrains()) { const file = agLog(join(brain, session)); if (file) return file; }
  return null;
}
/** The orchestrator's calls in a session transcript of either tool. */
function sessionCalls(file: string, isIssue: (id: string) => boolean): Call[] {
  return isAgLog(file) ? readAntigravityTranscript(file, isIssue).calls : readTranscript(file, isIssue).calls;
}
/**
 * Recomputes every issue's orchestrator rows with the current attribution rule, from the transcripts still on this
 * machine. A session that no longer claims an issue gets a tombstone row (last row per key wins); sessions whose
 * transcript is gone are left as they are.
 */
function rescanUsage(root: string, config: ProjectConfig): number {
  const issues = new Map<string, boolean>();
  const isIssue = (id: string): boolean => { if (!issues.has(id)) issues.set(id, Boolean(issueRecord(root, id))); return issues.get(id) === true; };
  const sessions = new Map<string, Call[] | null>();
  const callsOf = (session: string): Call[] | null => {
    if (!sessions.has(session)) { const file = sessionTranscript(session); sessions.set(session, file ? sessionCalls(file, isIssue) : null); }
    return sessions.get(session) ?? null;
  };
  let changed = 0; let missing = 0;
  for (const record of issueRecords(root)) {
    const rows = readUsage(root, record.id).filter((row) => row.run === ORCHESTRATOR_RUN);
    if (!rows.length) continue;
    const before = issueUsage(root, record.id, config).tokens;
    for (const session of new Set(rows.map((row) => row.session))) {
      const calls = callsOf(session);
      if (!calls) { missing += 1; continue; }
      const mine = calls.filter((call) => call.issue === record.id);
      recordCalls(root, record.id, mine, { key: `${session}:main`, run: ORCHESTRATOR_RUN, agent: 'orchestrator', session });
      for (const row of rows.filter((candidate) => candidate.session === session && !mine.some((call) => call.model === candidate.model))) {
        appendFileSync(usageFile(root, record.id), `${JSON.stringify({ ...row, at: new Date().toISOString(), ...zero(), calls: 0, unknown: 0 })}\n`, 'utf8');
      }
    }
    const after = issueUsage(root, record.id, config).tokens;
    if (after === before) continue;
    changed += 1;
    const finished = FINISHED.includes(record.meta.status) ? ` — refresh the record: ia-core usage --issue ${record.id} --write` : '';
    console.log(`IA-Core rescan ${record.id}: ${compact(before)} → ${compact(after)} tokens${finished}`);
  }
  console.log(`IA-Core rescan: ${changed} issue(s) corrected${missing ? ` · ${missing} session(s) without a transcript on this machine, left as recorded` : ''}.`);
  return EXIT.ok;
}

// ---------------------------------------------------------------- Antigravity: transcripts and hooks
// Antigravity keeps one log per conversation, and every subagent is a conversation of its own:
//   <app data>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl   (transcript.jsonl: same lines, long fields cut)
// One line per step. ("MODEL", "PLANNER_RESPONSE") is one model call: model, input_tokens, cache_read_tokens,
// output_tokens and all its tool_calls. A main conversation starts with ("USER_EXPLICIT", "USER_INPUT"); a subagent
// starts with ("SYSTEM", "SYSTEM_MESSAGE") carrying `sender=<parent id>` and the prompt with its run file. The parent can
// hand the same subagent a new run file later (send_message), which arrives as another SYSTEM_MESSAGE.
// This is an internal log, not a published format: anything not understood is skipped, never guessed.

const AG_SURFACES = ['antigravity', 'antigravity-cli', 'antigravity-ide'];
/** Edit and read tools under their current names and the retired ones Antigravity still reports for older agents. */
const AG_EDIT = ['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'];
const AG_READ = ['read_file', 'view_file'];
const SENDER = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s)/i;
const SKILL_FILE = /skills[\\/]+ia-core-issue[\\/]+SKILL\.md$/;
type AgCall = Call & { run: { id: string; file: string } | null };
export type AgTranscript = { subagent: boolean; parent: string | null; calls: AgCall[]; last: string };

function agBrains(): string[] { return AG_SURFACES.map((surface) => join(homedir(), '.gemini', surface, 'brain')); }
/** The log of one conversation folder: the full one when present, else the compact one. */
function agLog(conversationDir: string): string | null {
  const logs = join(conversationDir, '.system_generated', 'logs');
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) { const file = join(logs, name); if (existsSync(file)) return file; }
  return null;
}
const isAgLog = (file: string): boolean => /[\\/]\.system_generated[\\/]+logs[\\/]+transcript(?:_full)?\.jsonl$/.test(file);
/** The conversation id of a log: its folder under brain/. */
const agConversation = (file: string): string => basename(resolve(dirname(file), '..', '..'));
/** The compact log stores every argument as JSON text ("TypeName": "\"ia-tester\""); the full log stores values. */
function agArgs(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') { try { return agArgs(JSON.parse(value)); } catch { return {}; } }
  if (!isRecord(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && /^\s*["[{]/.test(item)) { try { out[key] = JSON.parse(item); continue; } catch { /* plain text */ } }
    out[key] = item;
  }
  return out;
}
function agToolCalls(entry: Record<string, unknown>): Array<{ name: string; args: Record<string, unknown> }> {
  return Array.isArray(entry.tool_calls) ? entry.tool_calls.filter(isRecord).map((call) => ({ name: String(call.name ?? ''), args: agArgs(call.args) })) : [];
}
/** invoke_subagent starts one subagent (Prompt, TypeName) or several (Subagents: [{Prompt, TypeName, Role}]). */
function agSubagents(args: Record<string, unknown>): Array<{ prompt: string; type: string }> {
  const list = Array.isArray(args.Subagents) ? args.Subagents.filter(isRecord) : [args];
  return list.map((item) => ({ prompt: String(item.Prompt ?? item.prompt ?? ''), type: String(item.TypeName ?? item.typeName ?? '') }));
}
const agPath = (args: Record<string, unknown>): string => String(args.Path ?? args.TargetFile ?? args.AbsolutePath ?? args.path ?? '');
/** The Claude Code tool name and input an Antigravity tool call stands for, so the guard and the live view are one code path. */
function agAsClaude(name: string, args: Record<string, unknown>): { tool: string; input: Record<string, unknown> } {
  if (AG_EDIT.includes(name)) return { tool: 'Edit', input: { file_path: agPath(args) } };
  if (AG_READ.includes(name)) return { tool: 'Read', input: { file_path: agPath(args) } };
  if (name === 'run_command') return { tool: 'Bash', input: { command: String(args.CommandLine ?? '') } };
  if (name === 'grep_search') return { tool: 'Grep', input: { pattern: String(args.Query ?? '') } };
  if (name === 'find_by_name') return { tool: 'Glob', input: { pattern: String(args.Pattern ?? '') } };
  return { tool: name, input: args };
}
function agTokens(entry: Record<string, unknown>): Tokens | null {
  const fields = [entry.input_tokens, entry.output_tokens, entry.cache_read_tokens];
  if (fields.every((value) => typeof value !== 'number')) return null;
  const [input, output, cacheRead] = fields.map((value) => typeof value === 'number' && Number.isFinite(value) ? value : 0);
  // Gemini caches prefixes implicitly: there is no cache-write count.
  return { input, output, cacheWrite: 0, cacheRead };
}
/** What the human typed: the <USER_REQUEST> part, without the metadata Antigravity appends. */
const agRequest = (content: string): string => content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? content;

/**
 * Reads one Antigravity conversation log into one entry per model call.
 * Subagent: each call belongs to the run file of the last task message it received (first run path in that message).
 * Main conversation (with `isIssue`): the same claims rule as Claude Code — handing a run file to a subagent or editing
 * the issue's record claims it; /ia-core-issue starts a run whose calls wait for the first claim; the first human
 * message after the handoff (`usage --issue <ID> --write`) ends it.
 */
export function readAntigravityTranscript(path: string, isIssue?: (id: string) => boolean): AgTranscript {
  const calls: AgCall[] = [];
  let subagent: boolean | null = null; let parent: string | null = null;
  let run: { id: string; file: string } | null = null;
  // `state.pending` holds the calls of a pipeline run not claimed yet (same rule as readTranscript).
  const state: { issue: string | null; pending: AgCall[] | null; closing: boolean } = { issue: null, pending: null, closing: false };
  let last = '';
  const claim = (id: string): void => { if (state.pending) for (const call of state.pending) call.issue = id; state.pending = null; state.issue = id; state.closing = false; };
  const start = (): void => { if (!state.pending) { state.issue = null; state.closing = false; state.pending = []; } };
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!isRecord(entry)) continue;
    const content = typeof entry.content === 'string' ? entry.content : '';
    if (subagent === null) { subagent = entry.source === 'SYSTEM' && entry.type === 'SYSTEM_MESSAGE'; if (subagent) parent = content.match(SENDER)?.[1] ?? null; }
    if (entry.source === 'SYSTEM' && entry.type === 'SYSTEM_MESSAGE') {
      // A task from the parent (sender is a conversation, not one of its background commands).
      if (subagent && SENDER.test(content)) { const match = content.match(RUN_REF); if (match) { run = { id: match[1], file: match[2] }; last = ''; } }
      continue;
    }
    if (entry.source === 'USER_EXPLICIT' && entry.type === 'USER_INPUT') {
      if (!subagent && isIssue) {
        if (state.closing) { state.issue = null; state.closing = false; }
        if (/ia-core-issue/.test(agRequest(content))) { state.pending = null; start(); }
      }
      continue;
    }
    if (entry.source !== 'MODEL' || entry.type !== 'PLANNER_RESPONSE') continue;
    const tokens = agTokens(entry);
    if (!tokens && typeof entry.status === 'string' && entry.status !== 'DONE') continue; // canceled before the model answered
    if (content) last = content;
    if (!subagent && isIssue) {
      for (const { name, args } of agToolCalls(entry)) {
        if (name === 'invoke_subagent') {
          const id = agSubagents(args).map((item) => item.prompt.match(RUN_REF)?.[1]).find(Boolean);
          if (id && isIssue(id)) claim(id);
        } else if (AG_EDIT.includes(name)) {
          const id = agPath(args).match(RECORD_PATH)?.[1];
          if (id && isIssue(id)) claim(id);
        } else if (AG_READ.includes(name) && SKILL_FILE.test(agPath(args))) start();
        else if (name === 'run_command' && state.issue) {
          const handoff = String(args.CommandLine ?? '').match(HANDOFF_WRITE);
          if (handoff && (handoff[1] ?? handoff[2]) === state.issue) state.closing = true;
        }
      }
      // A cut tool_calls field (compact log) still names the run file it hands over.
      if (typeof entry.tool_calls === 'string' && entry.tool_calls.includes('invoke_subagent')) {
        const id = entry.tool_calls.match(RUN_REF)?.[1];
        if (id && isIssue(id)) claim(id);
      }
    }
    const model = typeof entry.model === 'string' ? entry.model : '';
    const call: AgCall = subagent ? { tokens, model, issue: run?.id ?? null, run } : { tokens, model, issue: state.issue, run: null };
    calls.push(call);
    if (!subagent && !state.issue && state.pending) state.pending.push(call);
  }
  return { subagent: subagent === true, parent, calls, last };
}

/** The agent type a subagent was started as: the TypeName its parent gave for that run file, else the run file's role. */
function agAgentType(file: string, parent: string | null, ref: { id: string; file: string }): string {
  const parentLog = parent ? agLog(resolve(dirname(file), '..', '..', '..', parent)) : null;
  if (parentLog) {
    try {
      for (const line of readFileSync(parentLog, 'utf8').split('\n')) {
        if (!line.includes('invoke_subagent')) continue;
        let entry: unknown;
        try { entry = JSON.parse(line); } catch { continue; }
        if (!isRecord(entry)) continue;
        for (const { name, args } of agToolCalls(entry)) {
          if (name !== 'invoke_subagent') continue;
          for (const item of agSubagents(args)) { const match = item.prompt.match(RUN_REF); if (match && match[1] === ref.id && match[2] === ref.file && item.type) return item.type; }
        }
      }
    } catch { /* no parent log */ }
  }
  return agentOfRun(ref.file);
}
/** `02-tester-write` → `ia-tester`, `04-implementer-A` → `ia-implementer`. */
const agentOfRun = (runFile: string): string => { const role = runFile.replace(/^\d\d-/, '').split(/[-.]/)[0].toLowerCase(); return role ? `ia-${role}` : 'subagent'; };

/**
 * Records what one Antigravity conversation spent. A subagent's calls go to the run files it was given; a main
 * conversation's calls go to the issues it claimed, as the orchestrator. Keys match between the Stop hook and the scan
 * `usage` runs at handoff, so recording twice changes nothing. `only` limits it to one issue.
 */
function recordAntigravity(root: string, file: string, conversation: string, only?: string): AgTranscript {
  const issues = new Map<string, boolean>();
  const isIssue = (id: string): boolean => { if (!issues.has(id)) issues.set(id, (!only || id === only) && Boolean(issueRecord(root, id))); return issues.get(id) === true; };
  const log = readAntigravityTranscript(file, isIssue);
  if (log.subagent) {
    const byRun = new Map<string, { ref: { id: string; file: string }; calls: Call[] }>();
    for (const call of log.calls) {
      if (!call.run || !isIssue(call.run.id)) continue;
      const key = `${call.run.id}/${call.run.file}`;
      byRun.set(key, { ref: call.run, calls: [...(byRun.get(key)?.calls ?? []), call] });
    }
    for (const { ref, calls } of byRun.values()) recordCalls(root, ref.id, calls, { key: `${conversation}:${ref.file}`, run: ref.file, agent: agAgentType(file, log.parent, ref), session: log.parent ?? conversation });
  } else {
    const byIssue = new Map<string, Call[]>();
    for (const call of log.calls) if (call.issue) byIssue.set(call.issue, [...(byIssue.get(call.issue) ?? []), call]);
    for (const [id, calls] of byIssue) recordCalls(root, id, calls, { key: `${conversation}:main`, run: ORCHESTRATOR_RUN, agent: 'orchestrator', session: conversation });
  }
  return log;
}
/**
 * At handoff: the Antigravity conversations touched since the issue started, recorded for that issue. A backstop for
 * a machine without the hooks; inside the run_command sandbox the folders may be unreadable, and then the rows the
 * hooks wrote are what counts. Returns how many conversations had calls for the issue.
 */
function scanAntigravity(root: string, id: string, sinceMs: number): number {
  let found = 0;
  for (const brain of agBrains()) {
    let names: string[]; try { names = readdirSync(brain); } catch { continue; }
    for (const name of names) {
      const file = agLog(join(brain, name));
      if (!file) continue;
      // Attribution comes from claims and run files, so the window only skips old logs: a day of slack loses nothing.
      try { if (statSync(file).mtimeMs < sinceMs - 24 * 3600 * 1000) continue; } catch { continue; }
      try {
        const log = recordAntigravity(root, file, name, id);
        if (log.calls.some((call) => call.issue === id)) found += 1;
      } catch { /* unreadable log */ }
    }
  }
  return found;
}
/** The log a hook payload points to: the full one next to `transcriptPath`, when there is one. */
function agPayloadLog(payload: Record<string, unknown>): string | null {
  if (typeof payload.artifactDirectoryPath === 'string' && payload.artifactDirectoryPath) { const file = agLog(home(payload.artifactDirectoryPath)); if (file) return file; }
  const path = typeof payload.transcriptPath === 'string' ? home(payload.transcriptPath) : '';
  if (!path) return null;
  const full = path.replace(/transcript\.jsonl$/, 'transcript_full.jsonl');
  return existsSync(full) ? full : existsSync(path) ? path : null;
}
/** A subagent's current run file, read without parsing the whole log. */
function agCurrentRun(file: string): { id: string; file: string } | null {
  let run: { id: string; file: string } | null = null;
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('SYSTEM_MESSAGE')) continue;
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!isRecord(entry) || entry.type !== 'SYSTEM_MESSAGE' || typeof entry.content !== 'string' || !SENDER.test(entry.content)) continue;
      const match = entry.content.match(RUN_REF);
      if (match) run = { id: match[1], file: match[2] };
    }
  } catch { /* no log */ }
  return run;
}
const agIsSubagent = (payload: Record<string, unknown>): boolean => {
  const conversation = String(payload.conversationId ?? ''); const top = String(payload.rootConversationId ?? '');
  if (conversation && top) return conversation !== top;
  const file = agPayloadLog(payload);
  if (!file) return false;
  try { const first = JSON.parse(readFileSync(file, 'utf8').split('\n', 1)[0]); return isRecord(first) && first.type === 'SYSTEM_MESSAGE'; } catch { return false; }
};

/** PreToolUse in Antigravity: the same guard and live events as Claude Code, answered as JSON on stdout. */
function agPreToolUse(root: string, payload: Record<string, unknown>): Record<string, unknown> {
  const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
  const name = String(toolCall.name ?? ''); const args = agArgs(toolCall.args);
  const conversation = String(payload.conversationId ?? '');
  const { tool, input } = agAsClaude(name, args);
  const subagent = agIsSubagent(payload);
  let warning: string | null = null;
  try {
    if (subagent) {
      const log = agPayloadLog(payload);
      const run = log ? agCurrentRun(log) : null;
      if (run && issueRecord(root, run.id)) appendEvent(root, run.id, { ev: 'tool', run: run.file, agent: agentOfRun(run.file), agentId: conversation, tool, arg: toolArg(root, tool, input) });
    } else if (name === 'invoke_subagent') {
      const transcript = agPayloadLog(payload) ?? '';
      for (const item of agSubagents(args)) {
        const claude = { tool_name: 'Agent', tool_input: { prompt: item.prompt, subagent_type: item.type || agentOfRun(item.prompt.match(RUN_REF)?.[2] ?? '') }, session_id: conversation, transcript_path: transcript };
        livePreTool(root, claude);
        warning = warning ?? orchestratorWarning(root, claude);
      }
    }
  } catch { /* the animation and the warning are optional */ }
  const reason = toolDenial(root, tool, input);
  if (reason) return { decision: 'deny', reason: `IA-Core: ${reason}` };
  return warning ? { decision: 'allow', reason: warning } : { decision: 'allow' };
}
/** Stop in Antigravity: every conversation, subagents included, ends its own loop with a Stop. */
function agStop(root: string, payload: Record<string, unknown>): void {
  const file = agPayloadLog(payload);
  if (!file) return;
  const conversation = String(payload.conversationId ?? '') || agConversation(file);
  if (!agIsSubagent(payload)) {
    try { liveWait(root); } catch { /* the animation is optional */ }
    if (!issueOpenOrToday(root)) return;
  }
  const log = recordAntigravity(root, file, conversation);
  const ref = log.subagent ? log.calls.at(-1)?.run : null;
  if (!ref || !issueRecord(root, ref.id)) return;
  try {
    // A subagent may stop more than once (it waits for its parent, then works again): one stop per run file.
    const events = existsSync(eventsFile(root, ref.id)) ? readFileSync(eventsFile(root, ref.id), 'utf8') : '';
    if (events.split('\n').some((line) => line.includes('"ev":"stop"') && line.includes(`"run":${JSON.stringify(ref.file)}`) && line.includes(`"agentId":${JSON.stringify(conversation)}`))) return;
    const result = [...log.last.matchAll(RESULT_LINE)].at(-1)?.[1]?.toLowerCase();
    appendEvent(root, ref.id, { ev: 'stop', run: ref.file, agent: agAgentType(file, log.parent, ref), agentId: conversation, result });
  } catch { /* the animation is optional */ }
}
/** Entry point for Antigravity hooks: always exit 0 with JSON on stdout (anything else is logged and ignored). */
function antigravityHook(root: string, payload: Record<string, unknown>): void {
  let answer: Record<string, unknown> = {};
  try {
    switch (payload.hookEventName) {
      case 'SessionStart': { const lines = sessionLines(root); if (lines.length) answer = { injectSteps: [{ systemMessage: { systemMessage: lines.join('\n') } }] }; break; }
      case 'PreToolUse': answer = agPreToolUse(root, payload); break;
      case 'Stop': agStop(root, payload); break;
    }
  } catch { answer = payload.hookEventName === 'PreToolUse' ? { decision: 'allow' } : {}; }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

// ---------------------------------------------------------------- live: what the Studio "Ao vivo" tab animates
// Append-only `.ia-core/runs/<ID>/events.jsonl`, local to the clone (never versioned). Only records, never blocks.
//   start — the orchestrator hands a run file to a subagent (PreToolUse on the Agent tool)
//   tool  — a subagent uses a tool (PreToolUse inside a subagent: payload carries agent_id / agent_type)
//   stop  — a subagent finished (SubagentStop), with the `Result:` it ended its report with
//   wait  — the main turn ended while the issue is still open: the pipeline waits for the human
export type LiveEvent = { v: 1; at: string; ev: 'start' | 'tool' | 'stop' | 'wait'; run?: string; agent?: string; agentId?: string; tool?: string; arg?: string; result?: string };
const LIVE_POINTER = ['.ia-core', 'runs', '.live.json'];
const LIVE_HOURS = 12;
export function eventsFile(root: string, id: string): string { return join(root, '.ia-core', 'runs', id, 'events.jsonl'); }
function appendEvent(root: string, id: string, event: Omit<LiveEvent, 'v' | 'at'>): void {
  const file = eventsFile(root, id);
  mkdirSync(dirname(file), { recursive: true });
  const row: Record<string, unknown> = { v: 1, at: new Date().toISOString() };
  for (const [key, value] of Object.entries(event)) if (value !== undefined && value !== '') row[key] = value;
  appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
}
/** The issue a pipeline last handed work for in this clone, if recent and still recorded. */
function liveIssueId(root: string): string | null {
  try {
    const pointer = readJson<{ id?: unknown; at?: unknown }>(join(root, ...LIVE_POINTER));
    const id = typeof pointer.id === 'string' ? pointer.id : '';
    if (id && Date.now() - Date.parse(String(pointer.at)) < LIVE_HOURS * 3600 * 1000 && issueRecord(root, id)) return id;
  } catch { /* no live issue */ }
  return null;
}
/** What the balloon shows: a project path, a search pattern, a skill, or only the program of a shell command (its arguments may hold secrets). */
function toolArg(root: string, tool: string, input: Record<string, unknown>): string {
  const clip = (text: string): string => text.length > 80 ? `${text.slice(0, 79)}…` : text;
  const file = input.file_path ?? input.notebook_path ?? input.path;
  if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool) && typeof file === 'string') {
    const path = slash(relative(root, resolve(root, file)));
    return clip(path.startsWith('..') || isAbsolute(path) ? basename(file) : path);
  }
  if (tool === 'Grep' || tool === 'Glob') return clip(String(input.pattern ?? ''));
  if (tool === 'Skill') return clip(String(input.skill ?? input.name ?? ''));
  if (tool === 'Bash' || tool === 'PowerShell') return String(input.command ?? '').trim().replace(/^(?:[A-Za-z_]\w*=\S*\s+)*/, '').split(/\s+/).slice(0, 2).join(' ').replace(/[^\w ./:@+-]/g, '').slice(0, 40);
  return '';
}
function livePreTool(root: string, payload: Record<string, unknown>): void {
  const tool = String(payload.tool_name ?? '');
  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  if (tool === 'Agent' || tool === 'Task') {
    const ref = String(input.prompt ?? '').match(RUN_REF);
    if (!ref || !issueRecord(root, ref[1])) return;
    appendEvent(root, ref[1], { ev: 'start', run: ref[2], agent: String(input.subagent_type ?? '') });
    const pointer = join(root, ...LIVE_POINTER);
    mkdirSync(dirname(pointer), { recursive: true });
    writeFileSync(pointer, `${JSON.stringify({ id: ref[1], at: new Date().toISOString() })}\n`, 'utf8');
    return;
  }
  // The orchestrator's own tool calls carry no agent_id: only subagents animate a station.
  if (typeof payload.agent_id !== 'string' || !payload.agent_id) return;
  const id = liveIssueId(root);
  if (id) appendEvent(root, id, { ev: 'tool', agent: String(payload.agent_type ?? ''), agentId: payload.agent_id, tool, arg: toolArg(root, tool, input) });
}
const RESULT_LINE = /Result:\s*`?([a-z0-9][a-z0-9_-]{0,23})/gi;
function liveStop(root: string, payload: Record<string, unknown>, ref: { id: string; file: string }, transcript: string): void {
  const text = typeof payload.last_assistant_message === 'string' && payload.last_assistant_message ? payload.last_assistant_message : transcript;
  const result = [...text.matchAll(RESULT_LINE)].at(-1)?.[1]?.toLowerCase();
  appendEvent(root, ref.id, { ev: 'stop', run: ref.file, agent: String(payload.agent_type ?? ''), agentId: typeof payload.agent_id === 'string' ? payload.agent_id : undefined, result });
}
function liveWait(root: string): void {
  const id = liveIssueId(root);
  const record = id ? issueRecord(root, id) : null;
  if (id && record && !FINISHED.includes(record.meta.status)) appendEvent(root, id, { ev: 'wait' });
}

function priceOf(model: string, pricing: Record<string, Price>): Price | null {
  const name = model.toLowerCase();
  const key = Object.keys(pricing).filter((candidate) => name.includes(candidate)).sort((a, b) => b.length - a.length)[0];
  return key ? pricing[key] : null;
}
/** USD for a row, or null when its model has no entry in ia-core.json.pricing (USD per million tokens). */
function rowCost(row: UsageRow, pricing: Record<string, Price>): number | null {
  if (totalTokens(row) === 0) return 0;
  const price = priceOf(row.model, pricing);
  return price ? (row.input * price.input + row.output * price.output + row.cacheWrite * price.cacheWrite + row.cacheRead * price.cacheRead) / 1e6 : null;
}
export type IssueUsage = { rows: UsageRow[]; total: Tokens; tokens: number; unknown: number; cost: number | null; costs: Map<string, number | null> };
export function issueUsage(root: string, id: string, config: ProjectConfig): IssueUsage {
  const rows = readUsage(root, id);
  const total = zero();
  const costs = new Map<string, number | null>();
  let unknown = 0; let cost: number | null = rows.length && Object.keys(config.pricing).length ? 0 : null;
  for (const row of rows) {
    add(total, row); unknown += row.unknown ?? 0;
    const value = rowCost(row, config.pricing);
    costs.set(row.key, value);
    cost = cost === null || value === null ? null : cost + value;
  }
  return { rows, total, tokens: totalTokens(total), unknown, cost, costs };
}
/**
 * Step limits of the open flow drawn in the studio (`.ia-core/flow-limits.json`, generated with the SKILL.md).
 * A run file belongs to a step when it is the step's stem or the stem plus a suffix (`-A`, `-v2`, `-c1`).
 */
type StepLimit = { run: string; title: string; maxTokens: number; maxCalls: number };
const ORCHESTRATOR_RUN = '00-orchestrator';
/** The orchestrator's own spend on an issue, when above budget.orchestratorTokens: a note for the human, not a stop. */
function orchestratorNote(rows: UsageRow[], config: ProjectConfig): string | null {
  const limit = config.budget.orchestratorTokens;
  const spent = rows.filter((row) => row.run === ORCHESTRATOR_RUN).reduce((sum, row) => sum + totalTokens(row), 0);
  return limit > 0 && spent > limit ? `the orchestrator itself used ${compact(spent)} tokens (reference ${compact(limit)}): its context grew too long — /clear at each human stop and leave the work to the agents` : null;
}
function stepLimits(root: string): StepLimit[] {
  const file = join(root, '.ia-core', 'flow-limits.json');
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { steps?: unknown };
    if (!Array.isArray(data.steps)) return [];
    return data.steps.filter((step): step is StepLimit => isRecord(step) && typeof step.run === 'string')
      .map((step) => ({ run: step.run, title: String(step.title ?? step.run), maxTokens: Number(step.maxTokens) || 0, maxCalls: Number(step.maxCalls) || 0 }));
  } catch { return []; }
}
export function limitViolations(root: string, rows: UsageRow[]): string[] {
  const out: string[] = [];
  for (const limit of stepLimits(root)) {
    const perRun = new Map<string, number>();
    for (const row of rows) if (row.run === limit.run || row.run.startsWith(`${limit.run}-`)) perRun.set(row.run, (perRun.get(row.run) ?? 0) + totalTokens(row));
    if (limit.maxCalls && perRun.size > limit.maxCalls) out.push(`${limit.title}: ${perRun.size} calls, limit ${limit.maxCalls}`);
    if (limit.maxTokens) for (const [run, tokens] of perRun) if (tokens > limit.maxTokens) out.push(`${limit.title}: ${run} used ${compact(tokens)} tokens, limit ${compact(limit.maxTokens)} ${run === ORCHESTRATOR_RUN ? 'for the issue' : 'per call'}`);
  }
  return out;
}
function issueBudget(record: IssueRecord | null, config: ProjectConfig): number {
  const own = Number.parseInt(record?.meta.budget ?? '', 10);
  return own > 0 ? own : config.budget.tokensPerIssue;
}
const money = (value: number): string => value.toFixed(value >= 1 || value === 0 ? 2 : 4);
const usd = (value: number | null): string => value === null ? '—' : `$${money(value)}`;

function setFrontmatter(markdown: string, values: Record<string, string>): string {
  const match = markdown.match(/^(﻿?---\r?\n)([\s\S]*?)(\r?\n---)/);
  if (!match) return markdown;
  const eol = match[1].endsWith('\r\n') ? '\r\n' : '\n';
  const lines = match[2].split(/\r?\n/);
  for (const [key, value] of Object.entries(values)) {
    const index = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (index >= 0) lines[index] = `${key}: ${value}`; else lines.push(`${key}: ${value}`);
  }
  return match[1] + lines.join(eol) + match[3] + markdown.slice(match[0].length);
}
function setSection(markdown: string, heading: string, body: string, before: string): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const block = `## ${heading}${eol}${body.split('\n').join(eol)}${eol}${eol}`;
  const existing = new RegExp(`^## ${heading}[^\\n]*\\n[\\s\\S]*?(?=^## |$(?![\\s\\S]))`, 'm');
  if (existing.test(markdown)) return markdown.replace(existing, () => block);
  const anchor = markdown.search(new RegExp(`^## ${before}`, 'm'));
  return anchor >= 0 ? markdown.slice(0, anchor) + block + markdown.slice(anchor) : `${markdown.replace(/\s*$/, '')}${eol}${eol}${block}`;
}
function costSection(usage: IssueUsage, budget: number, pricedByDefault = false): string {
  const lines = [
    'Gerado por `ia-core usage --write` no handoff — não editar. Tokens por chamada de modelo, somados por etapa.',
    '',
    '| Etapa | Modelo | Entrada | Saída | Cache escrita | Cache leitura | Total | USD |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const row of usage.rows) lines.push(`| ${row.run} | ${row.model || '—'} | ${compact(row.input)} | ${compact(row.output)} | ${compact(row.cacheWrite)} | ${compact(row.cacheRead)} | ${compact(totalTokens(row))} | ${usd(usage.costs.get(row.key) ?? null)} |`);
  lines.push(`| **Total** | | ${compact(usage.total.input)} | ${compact(usage.total.output)} | ${compact(usage.total.cacheWrite)} | ${compact(usage.total.cacheRead)} | **${compact(usage.tokens)}** | ${usd(usage.cost)} |`);
  if (budget) lines.push('', `Orçamento: ${compact(usage.tokens)} de ${compact(budget)} (${percent(usage.tokens, budget)}).`);
  if (usage.unknown) lines.push('', `${usage.unknown} chamada(s) sem uso registrado: o total é um piso.`);
  if (pricedByDefault) lines.push('', `USD pela tabela de preços de lista do IA-Core (${PRICING_AS_OF}); defina \`pricing\` no ia-core.json para usar os seus.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- Antigravity: context-token accounting (no cost)
// Antigravity exposes no output tokens or cost — only the context ledger (input side), per generation, in a local
// SQLite DB per conversation. This reads that ledger dependency-free: SQLite file format + protobuf wire decode.
// It is accounting of CONTEXT size (System Prompt / Tools / Chat Messages), never money, and is kept apart from the
// Claude cost ledger. Fields are community-reverse-engineered protobuf; a decode that does not add up is dropped.

type AgSection = { name: string; tokens: number };
type AgGeneration = { total: number; window: number | null; sections: AgSection[] };
export type ContextRow = { v: number; at: string; db: string; mtime: string; total: number; window: number | null; system: number; tools: number; messages: number; other: number; models: string[]; gens: number; partial: boolean };

/** Minimal SQLite reader: every row of one table as arrays of column values. Returns [] on an unreadable/foreign file. */
function sqliteTable(buf: Buffer, table: string): (number | string | Buffer | null)[][] {
  if (buf.length < 100 || buf.toString('latin1', 0, 16) !== 'SQLite format 3\u0000') return [];
  const pageSize = (() => { const v = buf.readUInt16BE(16); return v === 1 ? 65536 : v; })();
  const usable = pageSize - buf[20];
  const pageAt = (n: number): Buffer => buf.subarray((n - 1) * pageSize, n * pageSize);
  const varint = (b: Buffer, i: number): [bigint, number] => { let r = 0n; for (let k = 0; k < 9; k += 1) { const x = b[i + k]; if (k === 8) return [(r << 8n) | BigInt(x), i + 9]; r = (r << 7n) | BigInt(x & 0x7f); if (!(x & 0x80)) return [r, i + k + 1]; } return [r, i + 9]; };
  const assemble = (local: Buffer, payloadLen: number, overflow: number): Buffer => {
    if (local.length >= payloadLen || overflow === 0) return local.subarray(0, payloadLen);
    const parts = [local]; let got = local.length; let pg = overflow;
    while (pg !== 0 && got < payloadLen) { const p = pageAt(pg); const next = p.readUInt32BE(0); const take = Math.min(usable - 4, payloadLen - got); parts.push(p.subarray(4, 4 + take)); got += take; pg = next; }
    return Buffer.concat(parts).subarray(0, payloadLen);
  };
  const decode = (payload: Buffer): (number | string | Buffer | null)[] => {
    let [hdr, i] = varint(payload, 0); const hdrLen = Number(hdr); const serials: number[] = []; let p = i;
    while (p < hdrLen) { const [s, np] = varint(payload, p); serials.push(Number(s)); p = np; }
    const cols: (number | string | Buffer | null)[] = []; let b = hdrLen;
    for (const s of serials) {
      if (s === 0 || s === 8) cols.push(s === 0 ? null : 0);
      else if (s === 9) cols.push(1);
      else if (s === 1) { cols.push(payload.readInt8(b)); b += 1; }
      else if (s === 2) { cols.push(payload.readInt16BE(b)); b += 2; }
      else if (s === 3) { cols.push((payload.readInt8(b) << 16) | payload.readUInt16BE(b + 1)); b += 3; }
      else if (s === 4) { cols.push(payload.readInt32BE(b)); b += 4; }
      else if (s === 5) { let v = payload.readUIntBE(b, 6); if (v >= 2 ** 47) v -= 2 ** 48; cols.push(v); b += 6; }
      else if (s === 6) { cols.push(Number(payload.readBigInt64BE(b))); b += 8; }
      else if (s === 7) { cols.push(payload.readDoubleBE(b)); b += 8; }
      else if (s >= 12 && s % 2 === 0) { const n = (s - 12) / 2; cols.push(payload.subarray(b, b + n)); b += n; }
      else if (s >= 13) { const n = (s - 13) / 2; cols.push(payload.toString('utf8', b, b + n)); b += n; }
      else cols.push(null);
    }
    return cols;
  };
  const rows: (number | string | Buffer | null)[][] = [];
  const walk = (pageNum: number, isPage1: boolean): void => {
    const page = pageAt(pageNum); if (!page.length) return;
    const hdr = isPage1 ? 100 : 0; const type = page[hdr]; const nCells = page.readUInt16BE(hdr + 3);
    const base = hdr + (type === 5 || type === 2 ? 12 : 8);
    if (type === 5) { for (let c = 0; c < nCells; c += 1) walk(page.readUInt32BE(page.readUInt16BE(base + c * 2)), false); walk(page.readUInt32BE(hdr + 8), false); }
    else if (type === 13) {
      for (let c = 0; c < nCells; c += 1) {
        const ptr = page.readUInt16BE(base + c * 2);
        const [pl, i] = varint(page, ptr); const payloadLen = Number(pl); const [, i2] = varint(page, i);
        const maxLocal = usable - 35; let localLen = payloadLen; let overflow = 0;
        if (payloadLen > maxLocal) { const minLocal = ((usable - 12) * 32 / 255 | 0) - 23; const K = minLocal + (payloadLen - minLocal) % (usable - 4); localLen = K <= maxLocal ? K : minLocal; overflow = page.readUInt32BE(i2 + localLen); }
        rows.push(decode(assemble(page.subarray(i2, i2 + localLen), payloadLen, overflow)));
      }
    }
  };
  try {
    walk(1, true);
    const master = rows.splice(0);
    const root = master.find((r) => r[0] === 'table' && r[1] === table)?.[3];
    if (typeof root !== 'number') return [];
    walk(root, false);
    return rows;
  } catch { return []; }
}

function pbParse(b: Buffer): [number, number, number | Buffer][] | null {
  const out: [number, number, number | Buffer][] = []; let i = 0;
  const rv = (): number => { let s = 0, r = 0; for (;;) { const x = b[i++]; r |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return r >>> 0; };
  try {
    while (i < b.length) {
      const tag = rv(); const fn = tag >> 3; const wt = tag & 7;
      if (wt === 0) out.push([fn, 0, rv()]);
      else if (wt === 2) { const ln = rv(); if (i + ln > b.length) return null; out.push([fn, 2, b.subarray(i, i + ln)]); i += ln; }
      else if (wt === 1) { out.push([fn, 1, Number(b.readBigUInt64LE(i))]); i += 8; }
      else if (wt === 5) { out.push([fn, 5, b.readUInt32LE(i)]); i += 4; }
      else return null;
    }
  } catch { return null; }
  return out;
}
const pbLen = (f: [number, number, number | Buffer][] | null, fn: number): Buffer | undefined => f?.find((x) => x[0] === fn && x[1] === 2)?.[2] as Buffer | undefined;
const pbInt = (f: [number, number, number | Buffer][] | null, fn: number): number | undefined => f?.find((x) => x[0] === fn && x[1] === 0)?.[2] as number | undefined;
const pbAll = (f: [number, number, number | Buffer][] | null, fn: number): Buffer[] => (f ?? []).filter((x) => x[0] === fn && x[1] === 2).map((x) => x[2] as Buffer);

/** One gen_metadata.data blob → its context ledger (field path 1.9.10: total, window, and the section breakdown). */
function ledgerOf(data: Buffer): AgGeneration | null {
  const f1 = pbLen(pbParse(data), 1); if (!f1) return null;
  const f9 = pbLen(pbParse(f1), 9); if (!f9) return null;
  const f10 = pbLen(pbParse(f9), 10); if (!f10) return null;
  const f = pbParse(f10); const total = pbInt(f, 1); if (total == null) return null;
  const sections: AgSection[] = [];
  const ledger = pbLen(f, 3);
  if (ledger) for (const sec of pbAll(pbParse(ledger), 1)) { const sf = pbParse(sec); const name = pbLen(sf, 1); sections.push({ name: name ? name.toString('utf8') : '', tokens: pbInt(sf, 4) ?? 0 }); }
  return { total, window: pbInt(f, 4) ?? null, sections };
}

const AG_CONVERSATIONS = [join('.gemini', 'antigravity', 'conversations'), join('.gemini', 'antigravity-cli', 'conversations')];
const sectionTokens = (g: AgGeneration, match: RegExp): number => g.sections.find((s) => match.test(s.name))?.tokens ?? 0;

/** One conversation DB → the peak-context row (largest generation), models used, and whether a -wal file may hide newer data. */
function readConversationDb(path: string): ContextRow | null {
  let buf: Buffer; try { buf = readFileSync(path); } catch { return null; }
  const gens: AgGeneration[] = [];
  for (const row of sqliteTable(buf, 'gen_metadata')) { const data = row[1]; if (Buffer.isBuffer(data)) { const g = ledgerOf(data); if (g) gens.push(g); } }
  if (!gens.length) return null;
  const peak = gens.reduce((a, b) => (b.total > a.total ? b : a));
  const known = peak.sections.reduce((n, s) => n + s.tokens, 0);
  const models = [...new Set((buf.toString('latin1').match(/gemini-[a-z0-9.]+-[a-z]+-(?:low|medium|high)/gi) ?? []).map((s) => s.toLowerCase()))];
  return {
    v: 1, at: new Date().toISOString(), db: basename(path), mtime: new Date(statSync(path).mtimeMs).toISOString(),
    total: peak.total, window: peak.window,
    system: sectionTokens(peak, /system/i), tools: sectionTokens(peak, /tool/i), messages: sectionTokens(peak, /message|chat/i),
    other: Math.max(0, peak.total - known), models, gens: gens.length, partial: existsSync(`${path}-wal`),
  };
}

const contextFile = (root: string, id: string): string => join(root, '.ia-core', 'runs', id, 'context.jsonl');
export function readContext(root: string, id: string): ContextRow[] {
  const file = contextFile(root, id); if (!existsSync(file)) return [];
  const rows = new Map<string, ContextRow>();
  for (const line of readFileSync(file, 'utf8').split('\n')) { if (!line.trim()) continue; try { const r = JSON.parse(line) as ContextRow; if (isRecord(r) && typeof r.db === 'string') rows.set(r.db, r); } catch { /* torn line */ } }
  return [...rows.values()].sort((a, b) => a.mtime.localeCompare(b.mtime));
}

/** Scan Antigravity conversation DBs touched during the issue window and record their context rows. Returns what it found. */
export function captureAntigravity(root: string, id: string, sinceMs: number, persist: boolean): ContextRow[] {
  if (!issueRecord(root, id)) return [];
  const found: ContextRow[] = [];
  for (const dir of AG_CONVERSATIONS.map((d) => join(homedir(), d))) {
    if (!existsSync(dir)) continue;
    let names: string[]; try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.db')) continue;
      const file = join(dir, name);
      let mtime: number; try { mtime = statSync(file).mtimeMs; } catch { continue; }
      if (mtime < sinceMs) continue;
      const row = readConversationDb(file);
      if (row) found.push(row);
    }
  }
  found.sort((a, b) => a.mtime.localeCompare(b.mtime));
  if (persist && found.length) { mkdirSync(dirname(contextFile(root, id)), { recursive: true }); writeFileSync(contextFile(root, id), found.map((r) => `${JSON.stringify(r)}\n`).join(''), 'utf8'); }
  return found;
}

/** When the issue started, approximated by the oldest file in its run dir; falls back to the last 24h so we never grab unrelated conversations. */
function issueSince(root: string, id: string): number {
  const dir = join(root, '.ia-core', 'runs', id);
  let since = Infinity;
  if (existsSync(dir)) for (const f of readdirSync(dir)) { try { since = Math.min(since, statSync(join(dir, f)).mtimeMs); } catch { /* skip */ } }
  return Number.isFinite(since) ? since : Date.now() - 24 * 3600 * 1000;
}

const AG_TIER: Record<string, string> = { pro: 'strong', argon: 'medium', flash: 'cheap' };
const tierOf = (model: string): string => AG_TIER[Object.keys(AG_TIER).find((k) => model.includes(`-${k}`)) ?? ''] ?? 'medium';
const contextPeak = (rows: ContextRow[]): number => rows.reduce((n, r) => Math.max(n, r.total), 0);
const contextModels = (rows: ContextRow[]): string[] => [...new Set(rows.flatMap((r) => r.models))].sort();

function contextSection(rows: ContextRow[]): string {
  const lines = [
    'Gerado por `ia-core usage --write` no handoff — não editar. **Contabilidade de tokens de contexto do Antigravity, não custo:**',
    'o Antigravity não expõe tokens de saída nem custo, só o tamanho do contexto (lado da entrada) por conversa. Pico por conversa.',
    '',
    '| Conversa | Modelos (tier) | System | Tools | Mensagens | Pico contexto | Janela |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const r of rows) {
    const models = r.models.map((m) => `${m} (${tierOf(m)})`).join(', ') || '—';
    lines.push(`| ${r.db.replace(/\.db$/, '')}${r.partial ? ' ⚠️' : ''} | ${models} | ${compact(r.system)} | ${compact(r.tools)} | ${compact(r.messages)} | ${compact(r.total)} | ${r.window ? compact(r.window) : '—'} |`);
  }
  lines.push(`| **Pico** | ${contextModels(rows).map((m) => tierOf(m)).filter((t, i, a) => a.indexOf(t) === i).join(', ') || '—'} | | | | **${compact(contextPeak(rows))}** | |`);
  if (rows.some((r) => r.partial)) lines.push('', '⚠️ conversa com arquivo `-wal` aberto no momento da leitura: a última geração pode não estar contabilizada.');
  return lines.join('\n');
}

// ---------------------------------------------------------------- memory: what one issue's agents learned, for the next issues

export const MEMORY_FILE = '.ia-core/memory.md';
export const MEMORY_ARCHIVE = '.ia-core/memory-archive.md';
/** Same file for every tool and model: each agent reads it (one line in its prompt), the handoff fills it, the human prunes it. */
export const MEMORY_TEMPLATE = '# Memória do projeto\n\n<!-- Todo agente do IA-Core lê este arquivo antes de começar. "Fixas" é sua. "Aprendidas" o handoff preenche com as linhas `Memory:` dos run files; apague o que deixou de valer e transforme o que vale sempre em teste, lint ou CODING_STANDARDS.md. -->\n\n## Fixas\n\n## Aprendidas\n';
const MEMORY_LINE = /^[ \t>*-]*\**(?:Memory|Memória)\**:\**[ \t]*(.+?)[ \t]*$/gim;
const MEMORY_MAX_CHARS = 200;
/** A note's text without the `date · issue · role ·` stamp, folded for comparison. */
const noteKey = (line: string): string => line.replace(/^\s*-\s*/, '').replace(/^\d{4}-\d\d-\d\d · [^·]+ · [^·]+ · /, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
/** True for what an agent writes when it has nothing to leave. */
const emptyNote = (text: string): boolean => /^(?:<.*>|-|—|none|nenhum[a]?|n\/a|nada)\.?$/i.test(text.trim());

/**
 * Moves the `Memory:` lines of an issue's run files into the "Aprendidas" section of .ia-core/memory.md, stamped with the date,
 * the issue and the role. Runs at handoff (usage --write); a note already in the file, in the archive or harvested from this
 * issue before (so one the human deleted does not come back) is skipped. Past `maxNotes`, the oldest move to the archive.
 */
export function collectMemory(root: string, id: string, maxNotes: number, today = new Date().toISOString().slice(0, 10)): { added: number; archived: number } {
  const result = { added: 0, archived: 0 };
  const dir = join(root, '.ia-core', 'runs', id);
  if (maxNotes <= 0 || !existsSync(dir)) return result;
  const harvestedPath = join(dir, '.memory-harvested');
  const harvested = new Set(existsSync(harvestedPath) ? readFileSync(harvestedPath, 'utf8').split(/\r?\n/).filter(Boolean) : []);
  const file = join(root, MEMORY_FILE);
  const archiveFile = join(root, MEMORY_ARCHIVE);
  const current = existsSync(file) ? readFileSync(file, 'utf8') : MEMORY_TEMPLATE;
  const archive = existsSync(archiveFile) ? readFileSync(archiveFile, 'utf8') : '';
  const known = new Set([...current.split(/\r?\n/), ...archive.split(/\r?\n/)].filter((line) => /^\s*-\s+\S/.test(line)).map(noteKey));
  const fresh: string[] = [];
  for (const name of readdirSync(dir).filter((entry) => /^\d\d-.*\.md$/.test(entry)).sort()) {
    const role = agentOfRun(name).replace(/^ia-/, '');
    for (const match of readFileSync(join(dir, name), 'utf8').matchAll(MEMORY_LINE)) {
      let text = match[1].replace(/\s+/g, ' ').trim();
      if (!text || emptyNote(text)) continue;
      if (text.length > MEMORY_MAX_CHARS) text = `${text.slice(0, MEMORY_MAX_CHARS - 1)}…`;
      const key = noteKey(text);
      if (!key || known.has(key) || harvested.has(key)) continue;
      known.add(key); harvested.add(key);
      fresh.push(`- ${today} · ${id} · ${role} · ${text}`);
    }
  }
  if (!fresh.length) return result;
  // The notes live under "## Aprendidas" (added at the end when the human removed the heading); "## Fixas" is never touched.
  const lines = current.replace(/\s*$/, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let start = lines.findIndex((line) => /^##\s+Aprendidas\s*$/i.test(line));
  if (start < 0) { lines.push('', '## Aprendidas'); start = lines.length - 1; }
  let end = lines.findIndex((line, index) => index > start && /^#{1,2}\s/.test(line));
  if (end < 0) end = lines.length;
  const section = lines.slice(start + 1, end).filter((line) => line.trim());
  const notes = [...section, ...fresh];
  const bullets = notes.filter((line) => /^\s*-\s+\S/.test(line));
  const overflow = Math.max(0, bullets.length - maxNotes);
  const moved = bullets.slice(0, overflow);
  const kept = notes.filter((line) => !moved.includes(line));
  const next = [...lines.slice(0, start + 1), '', ...kept, ...(end < lines.length ? ['', ...lines.slice(end)] : [])].join('\n').replace(/\n{3,}/g, '\n\n');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${next.replace(/\s*$/, '')}\n`, 'utf8');
  if (moved.length) {
    const head = archive || '# Memória do projeto · arquivo\n\nNotas que saíram de memory.md por idade. Nenhum agente lê este arquivo.\n';
    writeFileSync(archiveFile, `${head.replace(/\s*$/, '')}\n${moved.join('\n')}\n`, 'utf8');
  }
  writeFileSync(harvestedPath, `${[...harvested].join('\n')}\n`, 'utf8');
  return { added: fresh.length, archived: moved.length };
}

function usageCommand(root: string, options: Options): number {
  const config = projectConfig(root);
  if (options.flags.has('rescan')) return rescanUsage(root, config);
  const id = options.values.get('issue');
  if (!id) {
    const records = issueRecords(root);
    const rows = records.map((record) => ({ id: record.id, usage: issueUsage(root, record.id, config), budget: issueBudget(record, config) }));
    if (options.flags.has('json')) { console.log(JSON.stringify({ root: slash(root), issues: rows.map((row) => ({ id: row.id, tokens: row.usage.tokens, ...row.usage.total, unknown: row.usage.unknown, costUsd: row.usage.cost, budget: row.budget || null })) }, null, 2)); return EXIT.ok; }
    if (!records.length) { console.log(`No issue records in ${slash(join(root, '.ia-core', 'issues'))}`); return EXIT.ok; }
    console.log(`IA-Core usage · ${slash(root)}`);
    console.log(`${'ID'.padEnd(12)}${'TOTAL'.padEnd(10)}${'INPUT'.padEnd(10)}${'OUTPUT'.padEnd(10)}${'CACHE-W'.padEnd(10)}${'CACHE-R'.padEnd(10)}${'USD'.padEnd(10)}BUDGET`);
    for (const row of rows) {
      const measured = row.usage.rows.length > 0;
      const cell = (value: number): string => (measured ? compact(value) : '—').padEnd(10);
      console.log(`${row.id.padEnd(12)}${cell(row.usage.tokens)}${cell(row.usage.total.input)}${cell(row.usage.total.output)}${cell(row.usage.total.cacheWrite)}${cell(row.usage.total.cacheRead)}${usd(row.usage.cost).padEnd(10)}${row.budget && measured ? percent(row.usage.tokens, row.budget) : '—'}`);
    }
    return EXIT.ok;
  }

  const record = issueRecord(root, id);
  if (!record) { console.error(`No issue record for ${id} in ${slash(join(root, '.ia-core', 'issues'))}`); return EXIT.error; }
  // Antigravity conversation logs on this machine (the hooks already recorded them when installed; same keys, no double count).
  const since = issueSince(root, id);
  const agConversations = scanAntigravity(root, id, since);
  const usage = issueUsage(root, id, config);
  const budget = issueBudget(record, config);
  const limits = limitViolations(root, usage.rows);
  const over = (budget > 0 && usage.tokens >= budget) || limits.length > 0;
  // Older Antigravity builds keep no conversation log: then only the context ledger of its SQLite DBs is left.
  const context = agConversations ? [] : captureAntigravity(root, id, since, options.flags.has('write'));
  let memory: { added: number; archived: number } | null = null;
  if (options.flags.has('write')) {
    let markdown = record.markdown;
    const values: Record<string, string> = {};
    if (usage.rows.length) {
      // Handoff is single-threaded: compact the append-only ledger to one row per key.
      writeFileSync(usageFile(root, id), usage.rows.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8');
      values.tokens = String(usage.tokens);
      if (usage.cost !== null) values.cost = money(usage.cost);
      markdown = setSection(markdown, 'Custo', costSection(usage, budget, config.defaultPricing && usage.cost !== null), 'Limitações e handoff');
    }
    if (context.length) {
      values.contextTokens = String(contextPeak(context));
      markdown = setSection(markdown, 'Contexto (Antigravity)', contextSection(context), 'Limitações e handoff');
    }
    if (markdown !== record.markdown || Object.keys(values).length) writeFileSync(record.file, setFrontmatter(markdown, values), 'utf8');
    memory = collectMemory(root, id, config.memory.maxNotes);
  }
  if (options.flags.has('json')) console.log(JSON.stringify({ id, tokens: usage.tokens, ...usage.total, unknown: usage.unknown, costUsd: usage.cost, budget: budget || null, overBudget: over, limits, rows: usage.rows, antigravity: context.length ? { contextPeak: contextPeak(context), models: contextModels(context), rows: context } : null }, null, 2));
  else {
    if (usage.rows.length) {
      const parts = [`IA-Core usage ${id}: ${compact(usage.tokens)} tokens`, `in ${compact(usage.total.input)} · out ${compact(usage.total.output)} · cache-w ${compact(usage.total.cacheWrite)} · cache-r ${compact(usage.total.cacheRead)}`];
      if (usage.cost !== null) parts.push(usd(usage.cost));
      if (budget) parts.push(`budget ${percent(usage.tokens, budget)} of ${compact(budget)}${over ? ' — OVER BUDGET' : usage.tokens >= budget * 0.8 ? ' — above 80%' : ''}`);
      if (usage.unknown) parts.push(`${usage.unknown} call(s) unmeasured (total is a floor)`);
      console.log(parts.join(' · '));
    }
    for (const line of limits) console.log(`IA-Core limit reached · ${line}`);
    if (memory?.added) console.log(`IA-Core memory: ${memory.added} nota(s) nova(s) em ${MEMORY_FILE} — revise no diff${memory.archived ? ` · ${memory.archived} antiga(s) movida(s) para ${MEMORY_ARCHIVE}` : ''}`);
    const note = orchestratorNote(usage.rows, config);
    if (note) console.log(`IA-Core note · ${note}`);
    if (context.length) console.log(`IA-Core context ${id}: Antigravity ${compact(contextPeak(context))} tokens de contexto (pico) · ${context.length} conversa(s) · ${contextModels(context).join(', ') || 'modelo desconhecido'} · contabilidade de contexto, não custo`);
    else if (!usage.rows.length) console.log(`IA-Core usage ${id}: não medido. Claude Code e Antigravity gravam o uso pelos hooks que o \`ia-core update\` instala (e no handoff este comando lê os logs de conversa do Antigravity desta máquina); o Codex ainda não é medido.`);
  }
  return over ? EXIT.overBudget : EXIT.ok;
}

// ---------------------------------------------------------------- summary

type SummaryRow = { id: string; status: string; phase: string; tasks: string; remediation: string; steps: string; last: string; tokens: string; updated: string; title: string };
function summaryRows(root: string, config: ProjectConfig): SummaryRow[] {
  return issueRecords(root).map((record) => {
    const { meta, markdown } = record;
    const plan = markdownSection(markdown, 'Plano');
    const done = (plan.match(/^\s*-\s+\[[xX]\]/gm) ?? []).length;
    const total = (plan.match(/^\s*-\s+\[[ xX]\]/gm) ?? []).length;
    // Histórico lines: `- YYYY-MM-DD · <step> · <agent> (<model>) · <result> · <run file>`
    const history = listLines(markdownSection(markdown, 'Histórico'));
    const lastParts = (history.at(-1) ?? '').replace(/^\s*-\s+/, '').split(/\s+·\s+/);
    const last = lastParts.length >= 3 ? `${lastParts[1]} ${lastParts[2].replace(/\s*\(.*\)\s*$/, '')}` : '—';
    const usage = issueUsage(root, record.id, config);
    // The ledger is fresher than the record's snapshot; the snapshot covers projects that do not version .ia-core/runs/.
    const tokens = usage.rows.length ? compact(usage.tokens) : /^\d+$/.test(meta.tokens ?? '') ? compact(Number(meta.tokens)) : '—';
    return { id: record.id, status: meta.status ?? '—', phase: meta.phase ?? '—', tasks: total ? `${done}/${total}` : '—', remediation: meta.remediation ?? '0', steps: history.length ? String(history.length) : '—', last, tokens, updated: meta.updated ?? '—', title: meta.title ?? '—' };
  });
}
export function summarizeIssues(directories: string[], json = false): number {
  const roots = (directories.length ? directories : ['.']).map((directory) => resolve(directory));
  const missing = roots.find((root) => !existsSync(join(root, '.ia-core', 'issues')));
  if (missing) { console.error(`No issues directory at ${join(missing, '.ia-core', 'issues')}. Run "init" first.`); return EXIT.error; }
  const projects = roots.map((root) => ({ root, rows: summaryRows(root, projectConfig(root)) }));
  if (json) { console.log(JSON.stringify({ projects: projects.map((project) => ({ root: slash(project.root), issues: project.rows })) }, null, 2)); return EXIT.ok; }

  const clip = (value: string, size: number) => value.length > size ? `${value.slice(0, size - 1)}…` : value;
  const line = (r: SummaryRow) => `${clip(r.id, 11).padEnd(12)}${clip(r.status, 25).padEnd(26)}${clip(r.phase, 15).padEnd(16)}${r.tasks.padEnd(8)}${r.remediation.padEnd(5)}${r.steps.padEnd(7)}${clip(r.last, 19).padEnd(20)}${r.tokens.padEnd(9)}${r.updated.padEnd(12)}${r.title}`;
  for (const project of projects) {
    const directory = slash(join(project.root, '.ia-core', 'issues'));
    if (!project.rows.length) { console.log(`No issue records in ${directory}`); continue; }
    console.log(`IA-Core issues · ${directory}`);
    console.log(line({ id: 'ID', status: 'STATUS', phase: 'PHASE', tasks: 'TASKS', remediation: 'REM', steps: 'STEPS', last: 'LAST', tokens: 'TOKENS', updated: 'UPDATED', title: 'TITLE' }));
    for (const row of project.rows) console.log(line(row));
  }
  if (projects.length > 1) {
    console.log(`IA-Core projects · ${projects.length}`);
    console.log(`${'PROJECT'.padEnd(28)}${'ISSUES'.padEnd(8)}${'OPEN'.padEnd(6)}${'REVIEW'.padEnd(8)}${'DECISION'.padEnd(10)}${'DONE'.padEnd(6)}${'REM'.padEnd(5)}TOKENS`);
    for (const project of projects) {
      const count = (...statuses: string[]) => String(project.rows.filter((row) => statuses.includes(row.status)).length);
      const records = issueRecords(project.root);
      const config = projectConfig(project.root);
      const tokens = records.reduce((sum, record) => sum + issueUsage(project.root, record.id, config).tokens, 0);
      const remediation = project.rows.reduce((sum, row) => sum + (Number.parseInt(row.remediation, 10) || 0), 0);
      console.log(`${clip(basename(project.root), 27).padEnd(28)}${String(project.rows.length).padEnd(8)}${count(...PENDING, 'in-progress').padEnd(6)}${count('ready-for-human-review').padEnd(8)}${count('needs-human-decision').padEnd(10)}${count('done').padEnd(6)}${String(remediation).padEnd(5)}${tokens ? compact(tokens) : '—'}`);
    }
  }
  return EXIT.ok;
}

// ---------------------------------------------------------------- verify: the mechanical part of the Definition of Done

/** Bookkeeping a script can check, so no reviewer spends tokens on it. Only finished records are held to the full list. */
export function recordProblems(root: string, record: IssueRecord): string[] {
  const problems: string[] = [];
  const { meta, markdown } = record;
  for (const key of ['id', 'title', 'status', 'phase', 'updated']) if (!meta[key]) problems.push(`frontmatter: ${key} is missing`);
  if (meta.status && !STATUSES.includes(meta.status)) problems.push(`frontmatter: unknown status "${meta.status}"`);
  if (!FINISHED.includes(meta.status)) return problems;

  const tasks = listLines(markdownSection(markdown, 'Plano')).filter((line) => /^\s*-\s+\[[ xX]\]/.test(line));
  if (!tasks.length) problems.push('Plano: no tasks');
  for (const task of tasks) if (/^\s*-\s+\[ \]/.test(task)) problems.push(`Plano: task not done — ${task.replace(/^\s*-\s+\[ \]\s*/, '').slice(0, 60)}`);
  const criteria = listLines(markdownSection(markdown, 'Critérios de aceite'));
  if (!criteria.length) problems.push('Critérios de aceite: none');
  for (const criterion of criteria) {
    const label = criterion.replace(/^\s*-\s+(\[[ xX]\]\s*)?/, '').slice(0, 60);
    if (/^\s*-\s+\[ \]/.test(criterion)) problems.push(`Critérios de aceite: not met — ${label}`);
    else if (!/→\s*\S/.test(criterion)) problems.push(`Critérios de aceite: no evidence (→ test or manual step) — ${label}`);
  }
  if (!listLines(markdownSection(markdown, 'Verificação')).length) problems.push('Verificação: no command result recorded');
  for (const finding of listLines(markdownSection(markdown, 'Achados'))) {
    if (/^\s*-\s+\[ \]/.test(finding) && /(cr[ií]tic|critical|\balta\b|\bhigh\b|blocking|bloque)/i.test(finding)) problems.push(`Achados: blocking finding still open — ${finding.replace(/^\s*-\s+\[ \]\s*/, '').slice(0, 60)}`);
  }
  const history = listLines(markdownSection(markdown, 'Histórico'));
  if (!history.length) problems.push('Histórico: no agent call recorded');
  const runsIgnored = run(root, ['check-ignore', '-q', `.ia-core/runs/${record.id}/run.md`]).ok;
  if (!runsIgnored) for (const entry of history) {
    const file = entry.match(/runs\/[\w.-]+\/[\w.-]+\.md/)?.[0];
    if (file && !existsSync(join(root, '.ia-core', file))) problems.push(`Histórico: run file missing — ${file}`);
  }
  if (!markdownSection(markdown, 'Limitações e handoff').trim()) problems.push('Limitações e handoff: empty');
  return problems;
}

type Commit = { hash: string; time: number; body: string; files: Array<{ path: string; added: number }> };
/** Non-merge commits with their message and per-file added lines, paths relative to the project root. */
function commits(root: string, selector: string[]): Commit[] | null {
  const log = run(root, ['log', '--no-merges', '-M', '--numstat', '--relative', '--format=%x1e%H%x1f%ct%x1f%B%x1f', ...selector]);
  if (!log.ok) return null;
  return log.stdout.split('\x1e').filter((chunk) => chunk.trim()).map((chunk) => {
    const [hash, time, body, stat = ''] = chunk.split('\x1f');
    const files = stat.split('\n').map((line) => line.split('\t')).filter((cells) => cells.length === 3 && cells[2]).map(([added, , path]) => ({ path: slash(renamedTo(path)), added: Number.parseInt(added, 10) || 0 }));
    return { hash: hash.trim(), time: Number(time), body, files };
  });
}
/** numstat prints a rename as `old => new` or `dir/{old => new}/file`; the new path is the one that exists afterwards. */
function renamedTo(path: string): string {
  if (!path.includes(' => ')) return path;
  return path.includes('{') ? path.replace(/\{[^{}]* => ([^{}]*)\}/, '$1').replace(/\/{2,}/g, '/') : path.split(' => ')[1];
}
const trailer = (body: string, key: string): string | null => body.match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'mi'))?.[1].trim() ?? null;
const AI_AUTHOR = /^co-authored-by:.*\b(claude|anthropic|codex|openai|copilot|cursor|gemini|devin|aider)\b/im;
type CommitClass = 'pipeline' | 'bypass' | 'aiOutside' | 'other';
function classify(commit: Commit): CommitClass {
  if (trailer(commit.body, 'IA-Core-Issue')) return 'pipeline';
  if (trailer(commit.body, 'IA-Core-Bypass')) return 'bypass';
  return AI_AUTHOR.test(commit.body) ? 'aiOutside' : 'other';
}

function defaultRange(root: string): string | null {
  for (const base of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const resolved = run(root, ['rev-parse', '--verify', '-q', `${base}^{commit}`]);
    if (resolved.ok && resolved.stdout !== run(root, ['rev-parse', 'HEAD']).stdout) return `${base}..HEAD`;
  }
  return null;
}
function verifyCommand(root: string, options: Options): number {
  const config = projectConfig(root);
  const id = options.values.get('issue');
  if (id) {
    const record = issueRecord(root, id);
    if (!record) { console.error(`No issue record for ${id}`); return EXIT.error; }
    const problems = recordProblems(root, record);
    if (!problems.length) { console.log(`IA-Core verify ${id}: record ok (${record.meta.status})`); return EXIT.ok; }
    console.log(`IA-Core verify ${id}: ${problems.length} problem(s)\n- ${problems.join('\n- ')}`);
    return EXIT.error;
  }

  const range = options.values.get('range') ?? defaultRange(root);
  if (!range) { console.error('IA-Core verify: no base branch found (origin/main, main, …). Pass --range <base>..HEAD or --issue <ID>.'); return EXIT.usage; }
  const list = commits(root, [range]);
  if (!list) { console.error(`IA-Core verify: git log ${range} failed (not a repository, or unknown revision).`); return EXIT.error; }
  const violations: string[] = []; const bypasses: string[] = []; const issues = new Set<string>();
  let checked = 0;
  for (const commit of list) {
    if (!commit.files.some((file) => !isExempt(file.path, config))) continue;
    checked += 1;
    const subject = `${commit.hash.slice(0, 8)} ${commit.body.split('\n')[0].slice(0, 60)}`;
    const issue = trailer(commit.body, 'IA-Core-Issue');
    const bypass = trailer(commit.body, 'IA-Core-Bypass');
    if (issue) {
      const record = issueRecord(root, issue);
      if (!record) violations.push(`${subject} — IA-Core-Issue: ${issue} has no record in .ia-core/issues/`);
      else if (PENDING.includes(record.meta.status)) violations.push(`${subject} — ${issue}: plan not approved (status ${record.meta.status})`);
      else issues.add(issue);
    } else if (bypass) bypasses.push(`${subject} — ${bypass}`);
    else violations.push(`${subject} — no IA-Core-Issue trailer (change made outside the pipeline)`);
  }
  for (const issue of issues) {
    const record = issueRecord(root, issue);
    if (record) for (const problem of recordProblems(root, record)) violations.push(`${issue} record — ${problem}`);
  }
  const strict = options.flags.has('strict') || config.enforcement.mode === 'block';
  console.log(`IA-Core verify ${range}: ${checked} commit(s) with product changes · ${issues.size} issue(s) · ${bypasses.length} bypass(es) · ${violations.length} violation(s)`);
  for (const line of bypasses) console.log(`  bypass: ${line}`);
  for (const line of violations) console.log(`  violation: ${line}`);
  if (violations.length && !strict) console.log('  enforcement.mode is not "block": reporting only (use --strict to fail).');
  return violations.length && strict ? EXIT.error : EXIT.ok;
}

// ---------------------------------------------------------------- metrics

type ClassStats = { commits: number; added: number; matured: number; survived: number };
export type Metrics = {
  root: string;
  issues: { total: number; byStatus: Record<string, number>; finished: number; firstPass: number; remediationCycles: number };
  tokens: { total: number; measuredIssues: number; perIssue: number[]; byRole: Record<string, number>; costUsd: number | null };
  git: { available: boolean; maturedCommits: number; classes: Record<CommitClass, ClassStats> };
};
const emptyClasses = (): Record<CommitClass, ClassStats> => ({ pipeline: { commits: 0, added: 0, matured: 0, survived: 0 }, bypass: { commits: 0, added: 0, matured: 0, survived: 0 }, aiOutside: { commits: 0, added: 0, matured: 0, survived: 0 }, other: { commits: 0, added: 0, matured: 0, survived: 0 } });

/** Lines a commit added that are still attributed to it `windowDays` later (git blame at the last descendant inside the window). */
function survival(root: string, commit: Commit, files: Array<{ path: string; added: number }>, windowDays: number): { added: number; survived: number } {
  const cutoff = new Date((commit.time + windowDays * 86400) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const later = run(root, ['rev-list', '-1', `--before=${cutoff}`, '--ancestry-path', `${commit.hash}..HEAD`]).stdout.trim();
  const added = files.reduce((sum, file) => sum + file.added, 0);
  if (!later) return { added, survived: added };
  const gone = new Set<string>(); const moved = new Map<string, string>();
  for (const line of run(root, ['diff', '--name-status', '-M', '--diff-filter=RD', '--relative', commit.hash, later]).stdout.split('\n')) {
    const cells = line.split('\t');
    if (cells[0] === 'D' && cells[1]) gone.add(slash(cells[1]));
    else if (cells[0]?.startsWith('R') && cells[2]) moved.set(slash(cells[1]), slash(cells[2]));
  }
  let counted = 0; let survived = 0;
  for (const file of files) {
    if (gone.has(file.path)) { counted += file.added; continue; }
    const blame = run(root, ['blame', '-l', '-s', '--root', later, '--', moved.get(file.path) ?? file.path]);
    if (!blame.ok) continue; // cannot follow this file: leave it out of both sides rather than guess
    counted += file.added;
    survived += Math.min(file.added, blame.stdout.split('\n').filter((line) => line.startsWith(commit.hash)).length);
  }
  return { added: counted, survived };
}

export function projectMetrics(root: string, sinceDays: number, windowDays: number, maxCommits: number): Metrics {
  const config = projectConfig(root);
  const records = issueRecords(root);
  const byStatus: Record<string, number> = {};
  for (const record of records) byStatus[record.meta.status ?? 'unknown'] = (byStatus[record.meta.status ?? 'unknown'] ?? 0) + 1;
  const cycles = (record: IssueRecord): number => Number.parseInt(record.meta.remediation ?? '0', 10) || 0;
  const finished = records.filter((record) => FINISHED.includes(record.meta.status));
  const tokens: Metrics['tokens'] = { total: 0, measuredIssues: 0, perIssue: [], byRole: {}, costUsd: 0 };
  for (const record of records) {
    const usage = issueUsage(root, record.id, config);
    if (!usage.rows.length) continue;
    tokens.total += usage.tokens; tokens.measuredIssues += 1; tokens.perIssue.push(usage.tokens);
    tokens.costUsd = tokens.costUsd === null || usage.cost === null ? null : tokens.costUsd + usage.cost;
    for (const row of usage.rows) { const role = row.run.match(/^\d\d-([a-z]+)/)?.[1] ?? 'other'; tokens.byRole[role] = (tokens.byRole[role] ?? 0) + totalTokens(row); }
  }
  if (!tokens.measuredIssues) tokens.costUsd = null;

  const classes = emptyClasses();
  const now = Math.floor(Date.now() / 1000);
  const list = commits(root, [`--since=${new Date((now - sinceDays * 86400) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')}`, 'HEAD']);
  let maturedCommits = 0;
  for (const commit of list ?? []) {
    const files = commit.files.filter((file) => !isExempt(file.path, config) && file.added > 0);
    if (!files.length) continue;
    const stats = classes[classify(commit)];
    stats.commits += 1; stats.added += files.reduce((sum, file) => sum + file.added, 0);
    if (commit.time <= now - windowDays * 86400 && maturedCommits < maxCommits) {
      maturedCommits += 1;
      const result = survival(root, commit, files, windowDays);
      stats.matured += result.added; stats.survived += result.survived;
    }
  }
  return {
    root: slash(root),
    issues: { total: records.length, byStatus, finished: finished.length, firstPass: finished.filter((record) => cycles(record) === 0).length, remediationCycles: records.reduce((sum, record) => sum + cycles(record), 0) },
    tokens,
    git: { available: list !== null, maturedCommits, classes },
  };
}
function mergeMetrics(all: Metrics[]): Metrics {
  const total: Metrics = { root: `${all.length} projects`, issues: { total: 0, byStatus: {}, finished: 0, firstPass: 0, remediationCycles: 0 }, tokens: { total: 0, measuredIssues: 0, perIssue: [], byRole: {}, costUsd: 0 }, git: { available: false, maturedCommits: 0, classes: emptyClasses() } };
  for (const metrics of all) {
    total.issues.total += metrics.issues.total; total.issues.finished += metrics.issues.finished; total.issues.firstPass += metrics.issues.firstPass; total.issues.remediationCycles += metrics.issues.remediationCycles;
    for (const [status, count] of Object.entries(metrics.issues.byStatus)) total.issues.byStatus[status] = (total.issues.byStatus[status] ?? 0) + count;
    total.tokens.total += metrics.tokens.total; total.tokens.measuredIssues += metrics.tokens.measuredIssues; total.tokens.perIssue.push(...metrics.tokens.perIssue);
    total.tokens.costUsd = total.tokens.costUsd === null || (metrics.tokens.measuredIssues > 0 && metrics.tokens.costUsd === null) ? null : total.tokens.costUsd + (metrics.tokens.costUsd ?? 0);
    for (const [role, value] of Object.entries(metrics.tokens.byRole)) total.tokens.byRole[role] = (total.tokens.byRole[role] ?? 0) + value;
    total.git.available ||= metrics.git.available; total.git.maturedCommits += metrics.git.maturedCommits;
    for (const name of Object.keys(total.git.classes) as CommitClass[]) for (const field of ['commits', 'added', 'matured', 'survived'] as const) total.git.classes[name][field] += metrics.git.classes[name][field];
  }
  if (!total.tokens.measuredIssues) total.tokens.costUsd = null;
  return total;
}
function printMetrics(metrics: Metrics, sinceDays: number, windowDays: number): void {
  const { issues, tokens, git } = metrics;
  const label = (text: string): string => text.padEnd(14);
  console.log(`IA-Core metrics · ${metrics.root} · last ${sinceDays}d`);
  console.log(`${label('Issues')}${issues.total} total · ${issues.finished} finished · first-pass ${percent(issues.firstPass, issues.finished)} (${issues.firstPass}/${issues.finished}) · ${issues.remediationCycles} remediation cycle(s) · ${issues.byStatus['needs-human-decision'] ?? 0} needs-human-decision`);
  if (issues.total) console.log(`${label('')}${Object.entries(issues.byStatus).map(([status, count]) => `${status} ${count}`).join(' · ')}`);
  if (!tokens.measuredIssues) console.log(`${label('Tokens')}not measured`);
  else {
    const sorted = [...tokens.perIssue].sort((a, b) => a - b);
    const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    console.log(`${label('Tokens')}${compact(tokens.total)} in ${tokens.measuredIssues} measured issue(s) · median ${compact(median)}/issue${tokens.costUsd !== null ? ` · ${usd(tokens.costUsd)}` : ''}`);
    console.log(`${label('')}${Object.entries(tokens.byRole).sort((a, b) => b[1] - a[1]).map(([role, value]) => `${role} ${percent(value, tokens.total)}`).join(' · ')}`);
  }
  if (!git.available) { console.log(`${label('Commits')}no git history`); return; }
  const names: Array<[CommitClass, string]> = [['pipeline', 'pipeline'], ['bypass', 'bypass'], ['aiOutside', 'AI outside pipeline'], ['other', 'other']];
  const allCommits = names.reduce((sum, [name]) => sum + git.classes[name].commits, 0);
  const allAdded = names.reduce((sum, [name]) => sum + git.classes[name].added, 0);
  console.log(`${label('Commits')}${names.map(([name, text]) => `${text} ${git.classes[name].commits} (${percent(git.classes[name].commits, allCommits)})`).join(' · ')}`);
  console.log(`${label('Lines added')}${names.map(([name, text]) => `${text} ${compact(git.classes[name].added)} (${percent(git.classes[name].added, allAdded)})`).join(' · ')}`);
  const turnover = (stats: ClassStats): number | null => stats.matured > 0 ? 1 - stats.survived / stats.matured : null;
  const outside: ClassStats = { commits: 0, added: 0, matured: git.classes.bypass.matured + git.classes.aiOutside.matured + git.classes.other.matured, survived: git.classes.bypass.survived + git.classes.aiOutside.survived + git.classes.other.survived };
  const show = (text: string, stats: ClassStats): string => { const value = turnover(stats); return value === null ? `${text} —` : `${text} ${(value * 100).toFixed(1)}% (${compact(stats.matured - stats.survived)} of ${compact(stats.matured)} lines)`; };
  const inside = turnover(git.classes.pipeline); const out = turnover(outside);
  const ratio = inside !== null && out !== null && out > 0 ? ` · ratio ${(inside / out).toFixed(2)}x` : '';
  console.log(`${label(`Turnover ${windowDays}d`)}${show('pipeline', git.classes.pipeline)} · ${show('outside', outside)}${ratio}${git.maturedCommits ? ` · ${git.maturedCommits} commit(s) older than ${windowDays}d` : ` · no commit older than ${windowDays}d yet`}`);
}
function metricsCommand(directories: string[], options: Options): number {
  const number = (name: string, fallback: number): number => { const value = Number.parseInt(options.values.get(name) ?? '', 10); return value > 0 ? value : fallback; };
  const sinceDays = number('since', 90); const windowDays = number('window', 30); const maxCommits = number('max-commits', 200);
  const roots = (directories.length ? directories : ['.']).map((directory) => resolve(directory));
  const missing = roots.find((root) => !existsSync(join(root, '.ia-core')));
  if (missing) { console.error(`IA-Core is not installed in ${missing}.`); return EXIT.error; }
  const all = roots.map((root) => projectMetrics(root, sinceDays, windowDays, maxCommits));
  if (options.flags.has('json')) { console.log(JSON.stringify({ sinceDays, windowDays, projects: all }, null, 2)); return EXIT.ok; }
  for (const metrics of all) printMetrics(metrics, sinceDays, windowDays);
  if (all.length > 1) printMetrics(mergeMetrics(all), sinceDays, windowDays);
  return EXIT.ok;
}

// ---------------------------------------------------------------- enforcement: Claude Code hook, git commit-msg hook, bypass

const SEGMENT = /&&|\|\||[;|\n]/;
/** Why a shell command is refused in block mode, or null. Matches whole command segments, not text inside quotes of another command. */
export function shellDenial(command: string): string | null {
  for (const raw of command.split(SEGMENT)) {
    const segment = raw.trim().replace(/^(?:[A-Za-z_]\w*=\S*\s+)*/, '');
    if (/(?:ia-core(?:\.mjs)?|cli\.js)["']?\s+bypass\b/.test(segment)) return 'a bypass is a human decision: the human runs it in their own terminal';
    const git = segment.match(/^git\s+(?:-[cC]\s+\S+\s+)*(\S+)(.*)$/);
    if (!git) continue;
    const [, verb, rest] = git;
    if (verb === 'push') return 'git push is the human\'s step (review, then push)';
    if (verb === 'reset' && /--hard\b/.test(rest)) return 'git reset --hard discards work';
    if (verb === 'clean' && /(^|\s)-[a-zA-Z]*f/.test(rest)) return 'git clean -f deletes untracked work';
    if (verb === 'branch' && /(^|\s)-D\b/.test(rest)) return 'git branch -D deletes a branch';
    if ((verb === 'checkout' || verb === 'restore') && /(^|\s)\.(\s|$)/.test(rest)) return `git ${verb} . discards work`;
  }
  return null;
}
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
function deny(reason: string): number { process.stderr.write(`IA-Core: ${reason}\n`); return 2; }

function preToolUse(root: string, payload: Record<string, unknown>): number {
  try { livePreTool(root, payload); } catch { /* the animation is optional; the guard below is not */ }
  try {
    const warning = orchestratorWarning(root, payload);
    if (warning) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: warning } })}\n`);
  } catch { /* a warning is optional */ }
  const reason = toolDenial(root, String(payload.tool_name ?? ''), isRecord(payload.tool_input) ? payload.tool_input : {});
  return reason ? deny(reason) : 0;
}
/** Why block mode refuses this tool call, or null. Tool names and inputs as Claude Code gives them. */
function toolDenial(root: string, tool: string, input: Record<string, unknown>): string | null {
  const config = projectConfig(root);
  if (config.enforcement.mode !== 'block') return null;
  if (tool === 'Bash' || tool === 'PowerShell') {
    const reason = shellDenial(String(input.command ?? ''));
    if (!reason) return null;
    return reason.startsWith('a bypass') || !activeBypass(root) ? `blocked — ${reason}.` : null;
  }
  if (!EDIT_TOOLS.includes(tool)) return null;
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== 'string' || !file) return null;
  const path = slash(relative(root, resolve(root, file)));
  if (path.startsWith('..') || isAbsolute(path)) return null; // outside the project: temporary material, other checkouts
  if (path === BYPASS_FILE) return 'blocked — a bypass is a human decision: the human runs `node .ia-core/bin/ia-core.mjs bypass "<reason>"` in their own terminal.';
  const bypass = activeBypass(root);
  if (under(path, PROTECTED)) return bypass ? null : `blocked — ${path} belongs to the IA-Core enforcement setup. The human changes it, or opens a bypass.`;
  if (isExempt(path, config) || bypass) return null;
  const { active, pending } = activeIssue(root);
  if (active) return null;
  if (pending) return `blocked — ${pending.id} is ${pending.meta.status}: the human has not approved the plan. Show the plan and wait; only .ia-core/ may be written until then.`;
  return `blocked — no issue in progress on this branch, so ${path} may not be edited. Start one with the ia-core-issue skill (after a human decision on a stopped issue, record it and set status: in-progress). For a change the human wants outside the pipeline, they run \`node .ia-core/bin/ia-core.mjs bypass "<reason>"\` in their own terminal.`;
}

/** Context of the last main-session model call: what every next turn re-reads. Reads only the transcript's tail. */
function lastContext(file: string): number | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const length = Math.min(size, 512 * 1024);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let index = lines.length - 1; index >= (length === size ? 0 : 1); index -= 1) { // a cut first line is skipped
      let entry: unknown;
      try { entry = JSON.parse(lines[index]); } catch { continue; }
      if (isRecord(entry) && entry.type === 'PLANNER_RESPONSE') { const tokens = agTokens(entry); if (tokens) return tokens.input + tokens.cacheRead; continue; }
      if (!isRecord(entry) || entry.type !== 'assistant' || entry.isSidechain === true || !isRecord(entry.message)) continue;
      const tokens = callTokens(entry.message);
      if (tokens) return tokens.input + tokens.cacheRead + tokens.cacheWrite;
    }
  } catch { /* unreadable transcript */ } finally { if (fd !== null) closeSync(fd); }
  return null;
}
/**
 * When the orchestrator hands work to an agent: a one-time note if its own context has grown past
 * budget.orchestratorContext, and one when the issue has spent 80% of its token budget. Warns, never blocks.
 */
function orchestratorWarning(root: string, payload: Record<string, unknown>): string | null {
  if ((payload.tool_name !== 'Agent' && payload.tool_name !== 'Task') || (typeof payload.agent_id === 'string' && payload.agent_id)) return null;
  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  const id = String(input.prompt ?? '').match(RUN_REF)?.[1];
  const record = id ? issueRecord(root, id) : null;
  if (!id || !record) return null;
  const config = projectConfig(root);
  const session = String(payload.session_id ?? '');
  const stateFile = join(root, '.ia-core', 'runs', id, '.warned.json');
  let warned: string[] = [];
  try { const data = readJson<unknown>(stateFile); if (Array.isArray(data)) warned = data.filter((value): value is string => typeof value === 'string'); } catch { /* none yet */ }
  const notes: string[] = []; const keys: string[] = [];
  const limit = config.budget.orchestratorContext;
  const transcript = home(String(payload.transcript_path ?? ''));
  const context = limit > 0 && transcript && existsSync(transcript) ? lastContext(transcript) : null;
  if (context !== null && context >= limit && !warned.includes(`context:${session}`)) {
    keys.push(`context:${session}`);
    notes.push(`IA-Core: your context is ${compact(context)} tokens (warning at ${compact(limit)}) and every turn re-reads all of it. From here: delegate everything, pass agents paths instead of contents, do not read product code, diffs or test output yourself, keep the record edits short. At the next human stop, ask the human to /clear and resume with /ia-core-issue ${id}.`);
  }
  const budget = issueBudget(record, config);
  if (budget > 0 && !warned.includes('budget80')) {
    const spent = issueUsage(root, id, config).tokens;
    if (spent >= budget * 0.8) {
      keys.push('budget80');
      notes.push(`IA-Core: ${id} has used ${percent(spent, budget)} of its token budget (${compact(spent)} of ${compact(budget)}). Keep the remaining steps lean; if they cannot fit, set status: needs-human-decision and say what is left.`);
    }
  }
  if (!keys.length) return null;
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, `${JSON.stringify([...warned, ...keys])}\n`, 'utf8');
  return notes.join('\n');
}

const GIT_HOOK_MARK = '# ia-core commit-msg hook';
export type GitHookStatus = 'installed' | 'current' | 'foreign' | 'hooks-path' | 'no-git';
/** Installs the commit-msg hook in this clone's .git/hooks. Never overwrites someone else's hook, never touches git config. */
export function installGitHook(root: string, dryRun = false): { status: GitHookStatus; file?: string } {
  const top = run(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { status: 'no-git' };
  const hooksPath = run(root, ['config', '--get', 'core.hooksPath']).stdout.trim();
  const directory = resolve(root, run(root, ['rev-parse', '--git-path', 'hooks']).stdout.trim());
  const file = join(directory, 'commit-msg');
  const inRepository = slash(relative(realpath(top.stdout.trim()), join(realpath(root), '.ia-core', 'bin', 'ia-core.mjs')));
  const runtime = inRepository.startsWith('..') || isAbsolute(inRepository) ? '.ia-core/bin/ia-core.mjs' : inRepository;
  const script = `#!/bin/sh\n${GIT_HOOK_MARK} — adds the IA-Core-Issue trailer and applies ia-core.json enforcement.\n# Reinstall with: node .ia-core/bin/ia-core.mjs hooks\nroot="$(git rev-parse --show-toplevel)" || exit 0\n[ -f "$root/${runtime}" ] || exit 0\nexec node "$root/${runtime}" commit-msg "$1"\n`;
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8');
    if (!existing.includes(GIT_HOOK_MARK)) return { status: hooksPath ? 'hooks-path' : 'foreign', file };
    if (existing === script) return { status: 'current', file };
  } else if (hooksPath) return { status: 'hooks-path', file };
  if (dryRun) return { status: 'installed', file };
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, script, { encoding: 'utf8', mode: 0o755 });
  try { chmodSync(file, 0o755); } catch { /* Windows: git runs hooks regardless */ }
  return { status: 'installed', file };
}
function realpath(path: string): string { try { return realpathSync(path); } catch { return path; } }
function gitHookInstalled(root: string): boolean | null {
  const top = run(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return null;
  const file = join(resolve(root, run(root, ['rev-parse', '--git-path', 'hooks']).stdout.trim()), 'commit-msg');
  return existsSync(file) && readFileSync(file, 'utf8').includes('ia-core.mjs');
}
function hooksCommand(root: string): number {
  const result = installGitHook(root);
  const chain = 'add this line to it: node .ia-core/bin/ia-core.mjs commit-msg "$1"';
  switch (result.status) {
    case 'installed': console.log(`IA-Core: commit-msg hook installed at ${slash(result.file ?? '')}`); return EXIT.ok;
    case 'current': console.log('IA-Core: commit-msg hook already installed.'); return EXIT.ok;
    case 'no-git': console.log('IA-Core: not a git repository — no commit hook to install.'); return EXIT.ok;
    case 'foreign': console.log(`IA-Core: ${slash(result.file ?? '')} is another tool's hook — ${chain}`); return EXIT.error;
    case 'hooks-path': console.log(`IA-Core: this repository uses core.hooksPath (${slash(result.file ?? '')}) — create that file or ${chain}`); return EXIT.error;
  }
}

/** git commit-msg hook: attributes the commit to its issue (trailer) and applies ia-core.json enforcement. */
function commitMsgCommand(root: string, file: string | undefined): number {
  const config = projectConfig(root);
  if (config.enforcement.mode === 'off' || !file || !existsSync(file)) return 0;
  const gitDir = run(root, ['rev-parse', '--git-dir']);
  if (!gitDir.ok || existsSync(join(resolve(root, gitDir.stdout.trim()), 'MERGE_HEAD'))) return 0;
  const staged = run(root, ['diff', '--cached', '--name-only', '--no-renames', '--relative']).stdout.split('\n').map((line) => slash(line.trim())).filter(Boolean);
  if (!staged.some((path) => !isExempt(path, config))) return 0;

  const message = readFileSync(file, 'utf8');
  const stagedRecords = staged.map((path) => path.match(/^\.ia-core\/issues\/([\w.-]+?)\.md$/)?.[1]).filter((id): id is string => Boolean(id) && !id!.endsWith('.design'));
  const branchIssue = currentBranch(root)?.match(/^issue\/(.+)$/)?.[1];
  const id = trailer(message, 'IA-Core-Issue') ?? (branchIssue && issueRecord(root, branchIssue) ? branchIssue : null) ?? (stagedRecords.length === 1 ? stagedRecords[0] : null);
  const record = id ? issueRecord(root, id) : null;
  const addTrailer = (text: string): void => { run(root, ['interpret-trailers', '--in-place', '--if-exists', 'addIfDifferent', '--trailer', text, file]); };
  let problem: string;
  if (id && record && !PENDING.includes(record.meta.status)) { addTrailer(`IA-Core-Issue: ${id}`); return 0; }
  else if (id && record) problem = `${id} is ${record.meta.status}: the plan has not been approved`;
  else if (id) problem = `issue ${id} has no record in .ia-core/issues/`;
  else problem = 'this commit changes product files and belongs to no issue (expected branch issue/<ID>, a staged issue record, or an IA-Core-Issue trailer)';

  const bypass = activeBypass(root);
  if (bypass) { if (!trailer(message, 'IA-Core-Bypass')) addTrailer(`IA-Core-Bypass: ${bypass.reason} (${bypass.by})`); return 0; }
  if (config.enforcement.mode === 'block') {
    process.stderr.write(`IA-Core: commit refused — ${problem}.\nRun the change through an issue, or open a bypass: node .ia-core/bin/ia-core.mjs bypass "<reason>"\n`);
    return 1;
  }
  process.stderr.write(`IA-Core: warning — ${problem}. The commit is not attributed to the pipeline.\n`);
  return 0;
}

function bypassCommand(root: string, options: Options): number {
  const file = join(root, BYPASS_FILE);
  if (options.flags.has('off')) {
    if (existsSync(file)) writeFileSync(file, '{}\n', 'utf8');
    console.log('IA-Core: bypass closed.');
    return EXIT.ok;
  }
  const reason = options.positional.join(' ').trim();
  if (!reason) {
    const bypass = activeBypass(root);
    console.log(bypass ? `IA-Core: bypass active until ${bypass.until} — ${bypass.reason} (${bypass.by})` : 'IA-Core: no active bypass. Open one with: bypass "<reason>" [--hours N]   Close with: bypass --off');
    return EXIT.ok;
  }
  // A bypass is the human's explicit decision. Coding tools export these variables to the commands they run.
  if (process.env.CLAUDECODE || process.env.CODEX_SANDBOX || process.env.CODEX_THREAD_ID) {
    console.error('IA-Core: a bypass must be opened by the human, in their own terminal — not through the coding tool.');
    return EXIT.error;
  }
  if (!existsSync(join(root, '.ia-core'))) { console.error(`IA-Core is not installed in ${root}.`); return EXIT.error; }
  const hours = Number.parseFloat(options.values.get('hours') ?? '') || 2;
  const by = run(root, ['var', 'GIT_AUTHOR_IDENT']).stdout.match(/^(.*?)\s*</)?.[1] || process.env.USER || process.env.USERNAME || 'unknown';
  const until = new Date(Date.now() + Math.min(hours, 24) * 3600 * 1000).toISOString();
  writeFileSync(file, `${JSON.stringify({ reason, by, at: new Date().toISOString(), until }, null, 2)}\n`, 'utf8');
  console.log(`IA-Core: bypass open until ${until} — ${reason} (${by}). Commits made meanwhile carry an IA-Core-Bypass trailer. Close with: bypass --off`);
  return EXIT.ok;
}

/** SessionStart: prints only what the session must know. Silence costs no tokens. */
function sessionStart(root: string): void {
  const lines = sessionLines(root);
  if (lines.length) console.log(lines.join('\n'));
}
function sessionLines(root: string): string[] {
  const lines: string[] = [];
  const bypass = activeBypass(root);
  if (bypass) lines.push(`IA-Core: bypass active until ${bypass.until} (${bypass.reason}) — edits outside an issue are allowed and commits carry an IA-Core-Bypass trailer.`);
  const { active, pending } = activeIssue(root);
  if (active) lines.push(`IA-Core: issue ${active.id} is in progress (phase ${active.meta.phase ?? '?'}) on this branch. Resume it from .ia-core/issues/${active.id}.md before starting anything else.`);
  else if (pending) lines.push(`IA-Core: issue ${pending.id} is ${pending.meta.status} — the human has not approved its plan yet.`);
  if (projectConfig(root).enforcement.mode !== 'off' && gitHookInstalled(root) === false) lines.push('IA-Core: the git commit hook is not installed in this clone. Tell the human to run: node .ia-core/bin/ia-core.mjs hooks');
  return lines;
}
/** Main transcripts are scanned only while an issue is open or was closed today. */
function issueOpenOrToday(root: string): boolean {
  const now = new Date();
  const today = [now.toISOString().slice(0, 10), new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)];
  return issueRecords(root).some((record) => !FINISHED.includes(record.meta.status) || today.includes(record.meta.updated));
}

/**
 * Entry point for every Claude Code and Antigravity hook (Antigravity's payload is camelCase: `hookEventName`).
 * Fails open: a broken hook must never block a session; CI `verify` is the backstop.
 */
function hookCommand(root: string): number {
  let payload: unknown;
  try { payload = JSON.parse(readFileSync(0, 'utf8')); } catch { return 0; }
  if (!isRecord(payload)) return 0;
  if (typeof payload.hookEventName === 'string' && payload.hook_event_name === undefined) { antigravityHook(root, payload); return 0; }
  try {
    switch (payload.hook_event_name) {
      case 'PreToolUse': return preToolUse(root, payload);
      case 'SubagentStop': recordSubagent(root, payload); return 0;
      case 'Stop': {
        try { liveWait(root); } catch { /* the animation is optional */ }
        if (issueOpenOrToday(root)) recordSession(root, payload);
        return 0;
      }
      case 'SessionStart': sessionStart(root); return 0;
    }
  } catch { /* fail open */ }
  return 0;
}

// ---------------------------------------------------------------- command line

type Options = { positional: string[]; flags: Set<string>; values: Map<string, string> };
const FLAGS = ['write', 'json', 'strict', 'off', 'rescan'];
function parse(rest: string[]): Options {
  const options: Options = { positional: [], flags: new Set(), values: new Map() };
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (!argument.startsWith('--')) { options.positional.push(argument); continue; }
    const name = argument.slice(2);
    if (FLAGS.includes(name)) { options.flags.add(name); continue; }
    const value = rest[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${name}`);
    options.values.set(name, value); index += 1;
  }
  return options;
}

export const PROJECT_HELP = `  summary [dir ...] [--json]      Issue table per project (tasks, remediation, steps, tokens); several dirs add a team rollup
  usage [dir] [--issue ID] [--write] [--json] | --rescan
                                  Tokens per issue and per pipeline step. --write stamps the record. Exit 5 = over budget
                                  --rescan recomputes the orchestrator rows from this machine's transcripts
                                  --write also moves the agents' Memory: lines into .ia-core/memory.md
  metrics [dir ...] [--since 90] [--window 30] [--json]
                                  First-pass rate, remediation, tokens by role, pipeline share of commits, code turnover
  verify [dir] [--issue ID | --range A..B] [--strict]
                                  Record checks for one issue, or commit attribution for a range (CI). Exit 1 = violations
  hooks [dir]                     Install the git commit-msg hook in this clone
  bypass "<reason>" [--hours N] | --off [--dir path]
                                  Human only: allow work outside an issue for a while; commits get an IA-Core-Bypass trailer`;

/** Runs a project command; undefined = not a project command. `home` is the project root when the vendored copy is running. */
export function runProject(command: string | undefined, rest: string[], home?: string): number | undefined {
  const names = ['summary', 'usage', 'metrics', 'verify', 'hooks', 'bypass', 'hook', 'commit-msg'];
  if (!command || !names.includes(command)) return undefined;
  const options = parse(rest);
  const root = (index = 0): string => resolve(options.values.get('dir') ?? (command !== 'bypass' && command !== 'commit-msg' ? options.positional[index] : undefined) ?? home ?? '.');
  switch (command) {
    case 'summary': return summarizeIssues(options.positional.length ? options.positional : [home ?? '.'], options.flags.has('json'));
    case 'usage': return usageCommand(root(), options);
    case 'metrics': return metricsCommand(options.positional.length ? options.positional : [home ?? '.'], options);
    case 'verify': return verifyCommand(root(), options);
    case 'hooks': return hooksCommand(root());
    case 'bypass': return bypassCommand(root(), options);
    case 'hook': return hookCommand(resolve(home || process.env.CLAUDE_PROJECT_DIR || '.'));
    case 'commit-msg': return commitMsgCommand(root(), options.positional[0]);
  }
  return undefined;
}

/** Commands of the global CLI (`dist/cli.js`) that the vendored runtime does not have. */
const CLI_ONLY = ['init', 'update', 'check', 'validate'];

const self = fileURLToPath(import.meta.url);
const sameFile = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && sameFile(realpath(resolve(process.argv[1])), realpath(self))) {
  // Running as the vendored copy: <project>/.ia-core/bin/ia-core.mjs
  const vendored = basename(dirname(self)) === 'bin' && basename(dirname(dirname(self))) === '.ia-core';
  const home = vendored ? resolve(dirname(self), '..', '..') : undefined;
  const [command, ...rest] = process.argv.slice(2);
  let code: number;
  try {
    if (command === 'version') { console.log(VERSION); code = EXIT.ok; }
    else if (command && CLI_ONLY.includes(command)) {
      // Agents that find this file conclude the command does not exist; name the right binary instead.
      console.error(`IA-Core: "${command}" is a command of the ia-core CLI, not of this project runtime.\nRun: ia-core ${command} .   (the global CLI on PATH; install once with: npm install -g ia-core)`);
      code = EXIT.usage;
    }
    else {
      const result = runProject(command, rest, home);
      if (result === undefined) { console.log(`IA-Core project runtime ${VERSION}\n\nUsage: node .ia-core/bin/ia-core.mjs <command>\n${PROJECT_HELP}\n  version\n\n  ${CLI_ONLY.join(', ')}: not here — use the global CLI: ia-core <command> . (npm install -g ia-core)`); code = command && command !== '--help' && command !== '-h' ? EXIT.usage : EXIT.ok; }
      else code = result;
    }
  } catch (error) {
    console.error(`IA-Core ${command}: ${(error as Error).message}`);
    code = command === 'hook' ? 0 : EXIT.error;
  }
  process.exitCode = code;
}
