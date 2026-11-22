# Roadmap

## 0.2.0 — Phase 1: developer pipeline (current)

Done: six-specialist pipeline with one human gate, TDD enforced by a tester that writes red tests first, parallel implementers on disjoint files, security and review with risk-based blocking, Definition of Done, OpenAPI as a DoD item, Markdown issue record versioned in git, `check`/`update` freshness loop, model tiers per adapter (Claude Code and Codex), CLI tests.

## 0.2.1 — traceability

Done: per-call run files in `.ia-core/runs/<ID>/` written by the agents, `## Histórico` index in the record, `summary` STEPS/LAST.

## 0.2.x — measure before adding

- Run the same issue on Sonnet/GPT/Grok/open models and record tokens and outcome per step (run files give the per-step material). Decide from data which agent prompts to cut or merge.
- Greenfield rule: when the project has no test runner, the architect adds a `T00 bootstrap` task that runs before the tester; the designer may define minimal tokens when no UI exists.
- Decisões line budget; flag large binaries outside `.gitignore` during security review.
- Optional `SessionStart` hook template that runs `ia-core check` automatically for Claude Code.
- Pre-commit template: secret scan and dependency audit as commands.

## 0.3.0 — Phase 2, first part: governance

Done: usage per issue and per pipeline step from Claude Code transcripts (hooks, no tokens); token budget with a stop rule; optional USD via `pricing`; commit attribution by trailer; `enforcement.mode` off / warn / block with a human-only bypass; `verify` for CI and for the record's bookkeeping; `metrics` with first-pass rate, tokens by role, pipeline share and 30-day code turnover; `summary` and `metrics` across projects; project runtime vendored into each project; `SessionStart` resume line (the 0.2.x hook item); npm distribution with a self-updating `check`.

## 0.3.x — Phase 2, remaining

- Compose an epic into issues with record skeletons; reorder and size tasks.
- Open the PR from the issue branch using the record as PR body; map Achados to review comments.
- Usage recording for Codex, once its hook input is verified against a real session.
- Antigravity hooks (`.agents/hooks.json`: edit guard, usage, session resume), once its hook payload and transcript are verified against a real session.
- `verify`: changed files vs the files listed in the Plano (the last Definition of Done item still checked by a reviewer).
- A USD budget next to the token budget, for teams that fill `pricing`.

## Candidates from other tools — decide with `metrics` data

Each solves a problem these tools hit in practice. Adopt one when the numbers show the same problem here.

| Idea | Seen in | What it would change | Adopt when |
| --- | --- | --- | --- |
| One git worktree per issue | FirstMate, Sandcastle, Compozy | A developer runs two issues at once without the branches colliding | developers queue issues waiting for a free checkout |
| Sandboxed unattended runs | Sandcastle | An issue runs with no one watching, isolated from the developer's machine | plan approval is the only human step left in most issues |
| Investigation-only issue ("scout") | FirstMate | Architect-only run that ends in a report, no code — estimates and technical decisions | questions keep being forced through the full pipeline |
| Clarification gate before the plan | Spec Kit `/clarify` | Open questions are answered before the plan can be approved | remediation cycles trace back to misread requests |
| Vertical slices (test → code, one at a time) | Matt Pocock `tdd`, `to-tickets` | Today all failing tests are written first, then all code; slices trade parallelism for tests that follow what was learned | turnover or remediation concentrates in tests written before the code existed |
| Structured agent results (validated JSON) | Sandcastle | The CLI parses agent results; the orchestrator stops paying tokens to relay them | orchestrator share of tokens stays the largest in `metrics` |
| Retrospective on finished issues | Matt Pocock `retro` | Turns repeated reviewer findings into lint rules or tests | the same finding class shows up in several records |
| Quota-aware dispatch | FirstMate | Warns before a subscription window runs out mid-issue | issues stop on rate limits |
| Turn-end guard | FirstMate | Refuses to end a turn while an issue is mid-pipeline; costs one extra turn per interruption | issues are left `in-progress` and forgotten |

## 1.0

Stable record format with migration policy, adapter compatibility table, evidence from use on more than one project and tool.
