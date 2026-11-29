# Spec: model picker and effort level in `adversary init`

**Status:** ready-for-agent

## Problem Statement

`adversary init` asks for each role's model as free text. The user has
to know the exact model name their harness accepts, look it up
somewhere else, and type it without a typo. Nothing tells them which
models the installed codex offers, or the full Claude model IDs.

There is also no way to set how hard a model thinks. Each harness
supports an effort (reasoning) level, but the config has no key for it
and the agent command never passes one. For codex this is worse than
it looks: the adapter passes `--ignore-user-config`, so the user's own
`model_reasoning_effort` in `~/.codex/config.toml` is ignored and every
codex role runs at the model's built-in default, which can be `low`.

## Solution

On a terminal, `adversary init` shows a list of models for the chosen
harness when it is `codex` or `claude`. The user moves with the arrow
keys and picks with Enter, the same as the harness prompt. The codex
list comes from the installed codex; the claude list is a fixed set of
full model IDs. Every list ends with an "Other" entry that opens the
existing free-text prompt. `pi` keeps the free-text prompt.

After the model, `init` asks for an effort level from a list that
starts with "default" (write nothing; the harness decides). The choice
is stored as an optional `effort` key on the role, and the agent
command passes it to the harness with that harness's own flag. The
session summary and the progress log show the effort next to the
model.

Piped (non-TTY) `init` keeps plain text answers: one line for the
model name, one line for the effort, where an empty effort line means
default.

## User Stories

1. As a user setting up adversary with codex, I want to pick a model
   from the models my installed codex offers, so that I don't have to
   look up or type the exact name.
2. As a user setting up adversary with claude, I want to pick from the
   current Claude model IDs, so that the config pins a specific model.
3. As a user who wants a model that is not on the list, I want an
   "Other" entry that lets me type a name, so that a stale list never
   blocks me.
4. As a user without codex installed (or with a codex whose catalog
   cannot be read), I want `init` to fall back to typing the model
   name, so that `init` still works.
5. As a user choosing the verifier's model on the same harness as the
   reviewer, I want the cursor to start on a different model than the
   reviewer's, so that the recommended setup is the easy path.
6. As a user, I want to choose an effort level for each role after
   picking its model, so that I control the cost and depth of each
   role.
7. As a user, I want a "default" effort choice that writes nothing,
   so that the harness's own default applies and my config stays
   minimal.
8. As a codex user, I want the effort list to show only the levels
   the chosen model supports, and to show what "default" means for
   that model, so that I don't pick an unsupported level.
9. As a user with a hand-edited config, I want an invalid `effort`
   value to be rejected when the config loads, so that a typo fails
   before any harness process starts.
10. As a user with an existing config that has no `effort` key, I want
    it to keep working unchanged.
11. As a user reading a session, I want to see each role's effort next
    to its model in the session summary and the progress log, so that
    I can compare runs.
12. As a script or test driving `init` through piped stdin, I want to
    answer with model names and effort names as plain text, so that
    my answers don't depend on list positions that change between
    codex releases.

## Implementation Decisions

- **Model list for codex.** On a terminal, `init` runs
  `codex debug models` and parses the JSON catalog. It shows models
  whose `visibility` is `"list"`, ordered by `priority`. A model's
  `description` is shown under the highlighted item. The call has a
  10 second timeout. On failure (not installed, non-zero exit, timeout,
  unparseable output, or no listed models) it retries with
  `codex debug models --bundled`. If that also fails, `init` prints a
  one-line warning on stderr and uses the free-text model prompt.
  `codex debug models` is a debug subcommand, not a stable interface;
  the fallback chain is what keeps `init` working if it changes.
- **Model list for claude.** A constant list of full model IDs:
  `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`,
  `claude-haiku-5-5`. It is updated by hand when Claude models are
  released.
- **pi** keeps the free-text model prompt. It has hundreds of models.
- **List items.** Each item's label is the exact value written to the
  config (codex slug or Claude model ID). The last item of every model
  list is "Other", which opens the current free-text prompt with its
  current validation.
- **Interaction.** A single-choice `select` from `@inquirer/prompts`,
  moved with arrow keys and confirmed with Enter, the same as the
  harness prompt.
- **Verifier default.** When the verifier's harness equals the
  reviewer's, the verifier's model list starts with the cursor on the
  first model that is not the reviewer's model. The existing
  same-model warning stays.
- **Reporter.** A separate reporter goes through the same model and
  effort prompts as the other roles.
- **Effort prompt.** Asked for every role and every harness, after the
  model. The first choice is "default", which writes no `effort` key;
  the cursor starts on it. For codex, the default choice shows the
  model's `default_reasoning_level`, for example "default (low)".
  Choices after "default":
  - codex: the chosen model's `supported_reasoning_levels`, in catalog
    order, including `ultra`.
  - claude: `low`, `medium`, `high`, `xhigh`, `max`.
  - pi: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`.
  When the model's levels are unknown (the user chose "Other", or the
  codex catalog could not be read), the list is that harness's full
  fixed set, the same set config validation accepts.
- **Piped mode.** With non-TTY stdin, `init` never runs
  `codex debug models` and never shows a list. The model prompt is the
  free-text prompt, as now. The effort prompt is also free text: an
  empty line means default; any other value must be in the harness's
  fixed set, or `init` fails with exit 1 (the existing invalid-answer
  path). This adds one line per role to piped input.
- **Config schema.** `Role` gains an optional `effort` string:
  `{ harness, model, effort? }`. `validateConfig` accepts a missing
  `effort`; when present it must be a string in the harness's fixed
  set:
  - claude: `low`, `medium`, `high`, `xhigh`, `max`
  - codex: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`
  - pi: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`
  A bad value is a `ConfigError`. Model names are still not checked
  against any list.
- **Agent command.** The adapter input gains an optional effort. When
  set, each harness gets its own flag; when unset, nothing is added:
  - claude: `--effort <level>`
  - codex: `-c model_reasoning_effort=<level>`
  - pi: `--thinking <level>`
  The implementer must confirm that codex applies a `-c` override
  together with `--ignore-user-config`. If it does not, stop and ask
  before choosing another mechanism.
- **Output.** The progress log line for each harness call shows the
  effort after the model when it is set, for example
  `(codex, gpt-6.2-sol, high)`. The session summary frontmatter already
  copies each role object under `roles`, so `effort` appears there
  when set.
- **Module shape.** Building choices is pure and separate from
  prompting: one function turns codex catalog JSON into model choices,
  one returns the effort choices for a harness and model (given the
  catalog when known). `init` calls the codex command, handles the
  fallback, and drives the prompts.
- **Docs.** README config section and `docs/GLOSSARY.md` (*Role*,
  *Agent command*) mention effort. ADR-003 lists what each adapter
  passes; amend its Decision in place and add an `## Amendments` entry
  for the effort flags, per the repo's ADR conventions.

## Testing Decisions

- Test external behavior only. No assertions on prompt text, rendered
  terminal output, or stderr message text (per AGENTS.md and the
  user's global rules). Assert exit codes, empty stdout, written
  config contents, and harness argv.
- **Choice builders (unit).** Codex catalog JSON in, model choices out:
  hidden models dropped, `priority` order, values are slugs, "Other"
  last. Effort choices: "default" first; codex levels per model;
  fixed sets for claude and pi; fixed set for an unknown codex model.
  These are pure functions, so `test/ledger.ts` style plain unit tests
  apply.
- **CLI, piped `init`.** Extend the existing piped `init` tests in
  `test/cli.ts` (driven by `runCli(args, { input })`): an effort line
  is written as `effort` on the role; an empty line writes no `effort`
  key; an invalid effort exits 1 and writes no config. Existing piped
  `init` tests gain one effort line per role.
- **Config validation.** A bad `effort` for each harness is rejected
  (setup error: exit 1, empty stdout, no session directory, no harness
  calls, as `expectSetupError` does); a missing `effort` is accepted.
- **Agent command.** Through the fake harness, which logs argv: a role
  with `effort` produces the harness's flag and value; a role without
  it produces none of the three flags.
- **Not tested.** Terminal rendering of the lists, arrow-key handling,
  and the live `codex debug models` call. The fallback is covered
  through the pure functions and the piped path, which never calls
  codex.

## Out of Scope

- A model list for pi (for example a type-to-filter `search` prompt
  over `pi --list-models`).
- Checking model names in `.adversary.jsonc` against any list.
- A list-based (numbered) answer in piped mode.
- Space-to-select key handling; Enter confirms, as in the harness
  prompt.
- Changing what the harness defaults are, or setting a default effort
  in adversary.

## Further Notes

- `codex debug models --bundled` reads the catalog shipped with the
  codex binary and skips the network refresh, so it works offline but
  can be one release behind.
- Codex's catalog also marks `gpt-reserve` and `codex-auto-review` as
  `visibility: "hide"`; those are the models the filter removes today.
- The claude model ID list and the per-harness effort sets are
  constants that need updating when the harnesses change. Keep them
  together in one module so the update is one place.
