# 04: Codex model list from the installed codex

**What to build:** On a terminal, choosing the `codex` harness in
`adversary init` runs `codex debug models` (10 second timeout), parses
the JSON catalog, and shows models whose `visibility` is `"list"`,
ordered by `priority`, with each model's `description` under the
highlighted item and "Other" last. On any failure (not installed,
non-zero exit, timeout, unparseable output, no listed models) it
retries with `codex debug models --bundled`; if that also fails,
`init` prints a one-line warning on stderr and uses the free-text
model prompt. For a model from the catalog, the effort list shows the
model's `supported_reasoning_levels` in catalog order (including
`ultra`), and the "default" choice shows the model's
`default_reasoning_level`, for example "default (low)". For "Other"
or an unreadable catalog, the effort list is codex's fixed set. The
verifier-cursor rule from 03 applies to the codex list. Piped mode
never runs `codex debug models`. See
`.scratch/init-model-picker/spec.md` (Model list for codex, Effort
prompt, Piped mode, Further Notes).

**Blocked by:** 03

**Touches:** the choice-builder module from 03 (catalog JSON to model
choices; effort choices given the catalog), `src/init.ts` (running
codex with timeout and fallback, `askRole`), the unit test file from 03

**Status:** done

The live `codex debug models` call is not tested; the fallback is
covered through the pure functions and the piped path.

- [x] Catalog JSON in, model choices out: models with
      `visibility: "hide"` are dropped, the rest are ordered by
      `priority`, values are the slugs, and "Other" is last
- [x] A catalog with no listed models, or output that is not valid
      catalog JSON, yields no model choices (so `init` falls back)
- [x] Effort choices for a catalog model are "default" followed by its
      `supported_reasoning_levels` in catalog order, and the default
      choice carries the model's `default_reasoning_level`
- [x] Effort choices for a codex model missing from the catalog are
      "default" followed by codex's fixed set
- [x] Piped `init` with the codex harness makes no call to codex (the
      fake harness log has no entries) and writes the config as
      before
