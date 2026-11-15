# Tech lead: from purpose to issue

`ia-core-spec` is a skill for the tech lead only. It comes before the pipeline: it turns a purpose into a refined story, and the developer receives nothing but the resulting GitHub issue.

This folder is **not** in the published npm package (`package.json.files` leaves it out) and nothing that reaches a project mentions it. It lives only in the IA-Core source repository — keep that repository private, or move this folder out of it, if developers must not read the prompt.

```sh
node templates/tech-lead/install.mjs      # once per machine; installs into Claude Code's user folder (~/.claude/skills/)
```

Then, in Claude Code, in any project: `/ia-core-spec <purpose>`.

1. **Context** — inside a project it reads the glossary, the code the purpose touches (through a read-only search subagent) and recent issues, before asking anything.
2. **Interview** — questions in batches of at most four, most scope-changing first; what the code already answers is stated as a fact instead of asked.
3. **Neutral spec** — context, objective, out of scope, numbered acceptance criteria each with how to verify it, open questions, technical facts. Saved to `~/.claude/ia-core/specs/<project>/`, outside every repository. The tech lead approves it.
4. **GitHub issue** — after approval it checks `gh`, reads the repository's issue templates, validation workflows and recent open issues, formats the issue the same way, shows it, and creates it only when approved.

It does not plan the implementation — that stays with the architect — and it only creates issues; it never edits one. Every run creates a new spec.

## Design

| Decision | Why |
| --- | --- |
| Installed per machine, into Claude Code's user folder (`CLAUDE_CONFIG_DIR` or `~/.claude`) | A skill inside a project's `.claude/` is versioned and reaches every developer. It is outside every project manifest; `init`, `update` and `check` ignore it |
| Not in the npm package | Developers install the package; this is the tech lead's tool |
| The interview runs in the main session; only the code search goes to a read-only subagent | The interview is a conversation with the human; searching code in the main session would fill its context |
| Batches of at most four questions, ordered by impact on scope | Fewer round trips than one question at a time, without burying the human |
| The spec is neutral and private (`~/.claude/ia-core/specs/<project>/<slug>.md`) | Each company has its own issue format; the spec is the tech lead's working document and the issue is the only thing published |
| Two approvals: the spec, then the issue text | Nothing reaches the repository without the human reading exactly what will be posted |
| Issue format is read from the repository each time: `.github/ISSUE_TEMPLATE/`, workflows on `issues` / `issue_comment`, bot comments, recent open issues | No per-company template to maintain |
| `disable-model-invocation: true`; the phase 4 steps live in `reference/github-issue.md` | It runs only when invoked, and the interview does not carry the issue instructions in context |

Phase 4 requires `gh` installed and authenticated; when either is missing the skill prints the command and stops. Claude Code only. The install script is tested; the interview itself is a prompt and has not been run in a Claude Code session yet.
