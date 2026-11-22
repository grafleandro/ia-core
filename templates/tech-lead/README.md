# ia-core-tech-lead

Tech lead companion for [IA-Core](https://www.npmjs.com/package/ia-core). It installs the **`ia-core-spec`** skill into Claude Code for the current user: turn a purpose into a refined, neutral spec, then open the GitHub issue in the repository's own format.

It is published separately from `ia-core` on purpose — the developer pipeline never carries it, so only whoever installs this package gets the skill. The source lives in the IA-Core repository under `templates/tech-lead/`, so there is one git history for both.

## Install

```sh
npm install -g ia-core-tech-lead
ia-core-tech-lead            # copies the skill into ~/.claude/skills/ia-core-spec/
```

Or, without publishing, from the IA-Core checkout: `node templates/tech-lead/install.mjs`.

Restart open Claude Code sessions afterwards so the skill loads. Run it again any time to refresh the skill (a local edit is backed up first). Phase 4 (opening the issue) needs the GitHub CLI installed and authenticated (`gh auth login`); the skill checks this and stops with the command to run if it is missing.

## Use

In Claude Code, in any project:

```
/ia-core-spec <purpose>
```

1. **Context** — inside a project it reads the glossary, the code the purpose touches, and recent issues before asking anything.
2. **Interview** — questions in batches of at most four, most scope-changing first; what the code already answers is stated as a fact.
3. **Neutral spec** — context, objective, out of scope, numbered acceptance criteria each with how to verify it, open questions, technical facts. Saved to `~/.claude/ia-core/specs/<project>/`, outside every repository. You approve it.
4. **GitHub issue** — after approval it reads the repository's issue templates, validation workflows and recent open issues, formats the issue the same way, shows it, and creates it only when you approve.

It does not plan the implementation — that stays with the architect in the IA-Core pipeline — and it only creates issues; it never edits one. Every run creates a new spec.

## Publishing (maintainer)

From this folder: bump `version` in `package.json`, then `npm publish`. The IA-Core package (`ia-core`) excludes this folder, so the two are published independently.

MIT.
