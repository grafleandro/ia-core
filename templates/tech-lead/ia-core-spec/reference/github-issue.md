# Opening the GitHub issue

Runs only on an approved spec. It creates one issue; it never edits, closes or comments on an existing one.

1. **Check `gh`.** Run `gh --version`, then `gh auth status`.
   - Not installed: show the install command for this machine and stop — Windows `winget install --id GitHub.cli` · macOS `brew install gh` · Debian/Ubuntu `sudo apt install gh`.
   - Not authenticated: show `gh auth login` and stop.
   Continue only when both pass. When the human says it is done, check again.

2. **Learn the repository's format.** Read what exists, in this order:
   - `.github/ISSUE_TEMPLATE/` — Markdown templates, `.yml` issue forms and `config.yml`: sections, required fields, default labels, title prefix.
   - Validation — workflows in `.github/workflows/` triggered by `issues` or `issue_comment`, and bot comments on two or three recent issues (`gh issue view <n> --comments`): any rule an issue must satisfy, such as a title pattern, a required label or a required section.
   - The five most recent open issues — `gh issue list --state open --limit 5 --json number,title,labels,body`: section names, labels, tone, language.

   If the repository has none of these, use the spec's own sections.

3. **Map the spec to that format.** Keep the repository's section names and order. Every acceptance criterion goes in with its meaning unchanged. Include "Notas técnicas" only if the repository's issues carry technical notes. Never mention the spec file or its path: the developer sees only the issue. Use only labels that already exist (`gh label list`).

4. **Show the issue** — title, labels, body — and ask for approval. If the spec still has open questions, list them first and ask whether to answer them before creating. Adjust until the human approves explicitly.

5. **Create it.** Write the body to a temporary file outside the repository and run `gh issue create --title "<title>" --body-file <file>`, adding `--label` for each label.

6. **Record the link.** Put the issue URL in the `issue:` field of the spec. Tell the human the URL and the spec path, and stop.
