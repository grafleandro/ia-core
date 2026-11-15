# Definition of Done — per issue

Used by `ia-implementer` before reporting and by `ia-reviewer` as the checklist. An unchecked item is a blocker unless the record lists it under Limitações with the human's awareness.

- [ ] Every acceptance criterion has an automated test, or a recorded manual step, and it passes.
- [ ] Tests were red before implementation (red→green proof per task in the record).
- [ ] All non-empty `ia-core.json.commands` (test, lint, typecheck, build) pass.
- [ ] Changes stay inside the approved Plano; every new or changed file belongs to a task.
- [ ] No test was weakened, skipped or deleted to get green.
- [ ] No new dependency without a line under Decisões.
- [ ] `api: yes` → the OpenAPI file at `ia-core.json.api.openapi` describes every endpoint added or changed: path, method, params, request/response schemas, error codes.
- [ ] `design: yes` → UI implements the states (empty, loading, error, success) and accessibility items from `<ID>.design.md`.
- [ ] No secret, credential or personal data in code, tests, fixtures, logs or the record.
- [ ] Critical/high security findings fixed; medium/low recorded under Achados.
- [ ] Record is current: Plano checkboxes, Critérios → evidência, Verificação, Achados, Limitações e handoff, frontmatter `status`/`phase`/`updated`; Histórico has one line per agent call. At handoff the orchestrator proves it with `ia-core verify --issue <ID>` — a reviewer does not re-check what that command checks.
