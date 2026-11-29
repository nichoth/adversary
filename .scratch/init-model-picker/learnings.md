<!-- redeye:entry ticket=init-model-picker:1 attempt=1 outcome=done -->
## 2026-11-29 13:46 -- init-model-picker/01 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $1.41. Checked items: "The session summary frontmatter's `roles` entry carries `effort` when set and has no `effort` key when unset", "README and GLOSSARY (*Role*, *Agent command*) mention `effort`; ADR-003's Decision lists the effort flags and an `## Amendments` entry records the change".

### Agent notes
# Ticket 01: effort key in config, agent command and output

## Codex check (done first)
codex-cli 0.172.0: `codex exec --ignore-user-config -c model_reasoning_effort=high`
prints `reasoning effort: high` in its header; `minimal` was sent to the API
(and rejected by gpt-6.2-sol). So `-c` overrides apply with --ignore-user-config.

## Progress
- Items 1-2: `src/models.ts` holds `EFFORTS` per harness; `parseRole` in
  `src/config.ts` validates optional `effort`. Tests in test/cli.ts use
  `expectSetupError` (now takes an optional config arg). Reporter effort
  also validated (extra test).
- Items 3-7: adapters take `(model, effort, lastMessageFile)`; each adds its
  flag only when effort is set. `runSession`'s `run` passes `role.effort`
  and logs `(harness, model, effort)`. The progress-log text is not tested
  (AGENTS.md: no stderr text assertions). "No effort runs as before" is
  covered by the new no-effort argv test (exit 0 for each harness) plus all
  existing session tests, which set no effort.
- Item 8: no code change needed; summary.ts copies role objects, and
  parseRole only adds `effort` when set. Test passed on first run (green
  came from item 1); it would fail if effort were dropped or always added.
- Item 9 (docs, no test by design): README Config table + effort table and
  example, init section pointer; GLOSSARY Role and Agent command; ADR-003
  Decision lists effort flags, new Amendments entry. AGENTS.md gained
  adapter/effort notes. Full `npm test`: 988/988 passing.
- Not done here (other tickets): init prompts for effort, model lists.

---
<!-- redeye:entry ticket=init-model-picker:2 attempt=1 outcome=done -->
## 2026-11-29 13:48 -- init-model-picker/02 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $0.82. Checked items: "An effort line with a valid level for the chosen harness is written as `effort` on that role in `.adversary.jsonc`", "An empty effort line writes no `effort` key on that role", "An effort line outside the harness's fixed set exits 1, prints nothing on stdout, and writes no config", "A separate reporter gets its own effort line, written on `reporter`", "Existing piped `init` tests pass with one added effort line per role, and a config written by piped `init` with effort still runs a session".

### Agent notes
# Ticket 02: effort prompt in piped init

- `askRole` in src/init.ts asks effort after model with an `input` prompt
  (validate: empty or in `EFFORTS[harness]` from src/models.ts). Empty ->
  no `effort` key. The same `input` prompt is used on a terminal too, until
  ticket 03 replaces it with a select.
- Invalid effort goes through the existing pipedAsk invalid-answer path
  (InitError, exit 1, no config written).
- Tests (test/cli.ts): effort written for reviewer/verifier; empty line ->
  no key (raw config); invalid effort for claude/codex/reporter exits 1,
  empty stdout, no config; separate reporter effort; session test now uses
  an init config with effort ('high' on claude reviewer). All existing piped
  init answer lists gained one '' per role.
- TDD: the first test was red (ENOENT, no config). The later tests passed
  on first run because item 1's implementation covered them; I mutated
  init.ts (no validation, always write effort) and they failed, then
  restored.
- README init section documents the effort answer and the piped line order.
- All items implemented together in one commit (they share one small change).
- Full npm test: 1006/1006 passing.

---
<!-- redeye:entry ticket=init-model-picker:3 attempt=1 outcome=done -->
## 2026-11-29 13:50 -- init-model-picker/03 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $1.06. Checked items: "The claude model choices' values are exactly the four model IDs in order, followed by an "Other" choice last", "Given the reviewer's model, the verifier's starting choice is the first model that is not the reviewer's model", "Effort choices for any harness have "default" first, and choosing it yields no effort value", "Effort choices after "default" are the fixed set for claude and for pi, and for codex when the model's levels are unknown", "Piped `init` behaves as after 02 (existing tests still pass)".

### Agent notes
# Ticket 03: terminal claude model list and effort list

- New pure module src/choices.ts (choice builders); CLAUDE_MODELS added to
  src/models.ts next to EFFORTS. Unit tests in test/choices.ts (imported
  from test/index.ts before cleanup.js).
- Item 1: modelChoices(models) -> each model (value = model ID) then
  "Other" with value null. askRole uses it only when stdin is a TTY and
  harness is claude; null (Other) falls through to the free-text prompt.
  TDD: test red (module missing), then green.
- Item 2: startModel(models, avoid?) -> first model !== avoid. askRole
  passes it as the select `default`, avoiding the reviewer's model only
  when the verifier's harness equals the reviewer's. Same-model warning
  left in init(). TDD: red (not exported), green.
- Items 3/4: effortChoices(harness, levels?) -> "default" (value null)
  first, then levels ?? EFFORTS[harness]. Ticket 04 passes codex catalog
  levels and can relabel default ("default (low)"); the test therefore
  asserts only that the first value is null, not its label. On a
  terminal askRole uses a select (cursor starts on the first choice,
  default); piped keeps the free-text effort line (askEffortText).
- Item 5: piped init unchanged; full npm test 1017/1017 passing.
- Docs: README init section describes the terminal lists (no test, docs).
  AGENTS.md gained a note on src/choices.ts and null choice values.
- Not done here (ticket 04): codex model list from `codex debug models`,
  codex per-model effort levels and "default (<level>)" label.
- Terminal rendering was not exercised manually (no pty test); only tsc
  and the pure-function tests cover the terminal path.

---
<!-- redeye:entry ticket=init-model-picker:4 attempt=1 outcome=done -->
## 2026-11-29 13:54 -- init-model-picker/04 attempt 1 -- done

Effort: medium. Agent exit: 0. Subagents: 0. Cost: $1.22. Checked items: "Catalog JSON in, model choices out: models with `visibility: "hide"` are dropped, the rest are ordered by `priority`, values are the slugs, and "Other" is last", "A catalog with no listed models, or output that is not valid catalog JSON, yields no model choices (so `init` falls back)", "Effort choices for a catalog model are "default" followed by its `supported_reasoning_levels` in catalog order, and the default choice carries the model's `default_reasoning_level`", "Effort choices for a codex model missing from the catalog are "default" followed by codex's fixed set", "Piped `init` with the codex harness makes no call to codex (the fake harness log has no entries) and writes the config as before".

### Agent notes
# Ticket 04: codex model list from the installed codex

- Item 1: parseCodexCatalog(text) -> listed models (visibility "list"),
  sorted by priority; codexModelChoices(catalog) -> slug choices with
  description, "Other" (null) last. In src/choices.ts; tests in
  test/choices.ts. Catalog shape checked against local
  `codex debug models --bundled` (codex-cli 0.172.0): `{ models: [{ slug,
  description, default_reasoning_level, supported_reasoning_levels:
  [{ effort, description }], visibility, priority }] }`.
- Item 2: test for empty/hidden-only/invalid catalogs passed on first run
  (item 1 code covered it); mutation check (dropping the empty-catalog
  guard) made 7 assertions fail, so the test is real.
- Item 3: effortChoices gained an optional defaultLevel (label becomes
  "default (<level>)"); codexEffortChoices(catalog, slug) wraps it with
  the model's levels. Test asserts the default label includes the level
  (the ticket's acceptance requires the label to carry it).
  Note: catalog levels are not filtered against EFFORTS.codex; a future
  codex level outside that set would be written by init and then
  rejected by validateConfig. Spec says show catalog levels, so left as is.
- Item 4: unknown model / empty catalog -> codex fixed set. Test passed on
  first run (item 3 code covered it); mutation check made it fail.
- Wiring (src/init.ts): on a terminal with harness codex, codexCatalog()
  runs `codex debug models` then `--bundled` via spawnSync (10 s timeout,
  64 MB maxBuffer -- real output is ~900 KB, stdin/stderr ignored); both
  failing prints one warning line and falls back to free text. The model
  select uses codexModelChoices; startModel gets the choice values so the
  verifier-cursor rule applies. Effort select uses
  codexEffortChoices(catalog, model). Not tested (terminal path); checked
  the parser by hand against the real `codex debug models --bundled`.
- Item 5: CLI test in test/cli.ts, all three roles on codex piped; fake
  harness log stays empty and config is as before. Passed on first run
  (piped path never called codex); mutation (run the catalog without
  the terminal check) made "no call to the fake codex" fail.
- Docs: README init section and AGENTS.md (catalog shape, fallback,
  piped-mode test approach) updated; no test (docs).
- Final: npm test 1036/1036 passing. Terminal rendering of the codex list
  not exercised manually (no pty).

---
