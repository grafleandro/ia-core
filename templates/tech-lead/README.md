# ia-core-tech-lead

Tech lead companion for [IA-Core](https://www.npmjs.com/package/ia-core). It installs the **`ia-core-spec`** skill for the current user, in the coding tool they use — Claude Code (default), Codex, Antigravity or Cursor: turn a purpose into a refined, neutral spec, then open the GitHub issue in the repository's own format.

It is published separately from `ia-core` on purpose — the developer pipeline never carries it, so only whoever installs this package gets the skill. The source lives in the IA-Core repository under `templates/tech-lead/`, so there is one git history for both.

## Install

```sh
npm install -g ia-core-tech-lead
ia-core-tech-lead                              # Claude Code
ia-core-tech-lead --adapters codex,cursor      # the tools you name
ia-core-tech-lead --adapters all               # all four
```

| Adapter | Skill folder | Invoke | Specs folder |
| --- | --- | --- | --- |
| `claude` (default) | `~/.claude/skills/ia-core-spec/` | `/ia-core-spec <purpose>` | `~/.claude/ia-core/specs/` |
| `codex` | `~/.agents/skills/ia-core-spec/` | `$ia-core-spec <purpose>` | `~/.ia-core/specs/` |
| `antigravity` | `~/.gemini/config/skills/ia-core-spec/` | `/ia-core-spec <purpose>` | `~/.ia-core/specs/` |
| `cursor` | `~/.cursor/skills/ia-core-spec/` | `/ia-core-spec <purpose>` | `~/.ia-core/specs/` |

- The skill runs only when you invoke it in Claude Code, Codex and Cursor. Antigravity has no such setting: there the agent may also pick it up from the description.
- Cursor also reads the Claude Code and Codex skill folders. When one of them is installed in the same run, Cursor gets no copy of its own, so the skill is not listed twice.
- Claude Code keeps the specs folder it had in 0.3.0; the other tools share `~/.ia-core/specs/`.

Or, without publishing, from the IA-Core checkout: `node templates/tech-lead/install.mjs`.

Restart open sessions of the tool afterwards so the skill loads. Run it again any time to refresh the skill (a local edit is backed up first). Phase 4 (opening the issue) needs the GitHub CLI installed and authenticated (`gh auth login`); the skill checks this and stops with the command to run if it is missing.

## Use

In any project, invoke the skill with the purpose (see the table above for your tool):

```
/ia-core-spec <purpose>
```

1. **Context** — inside a project it reads the glossary, the code the purpose touches, and recent issues before asking anything.
2. **Interview** — questions in batches of at most four, most scope-changing first; what the code already answers is stated as a fact.
3. **Neutral spec** — context, objective, out of scope, numbered acceptance criteria each with how to verify it, open questions, technical facts. Saved to the specs folder of your tool, under `<project>/`, outside every repository. You approve it.
4. **GitHub issue** — after approval it reads the repository's issue templates, validation workflows and recent open issues, formats the issue the same way, shows it, and creates it only when you approve.

It does not plan the implementation — that stays with the architect in the IA-Core pipeline — and it only creates issues; it never edits one. Every run creates a new spec.

## Publishing (maintainer)

From this folder: bump `version` in `package.json`, then `npm publish`. The IA-Core package (`ia-core`) excludes this folder, so the two are published independently.

MIT.
