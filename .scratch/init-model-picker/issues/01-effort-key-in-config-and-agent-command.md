# 01: Effort key in config, agent command and output

**What to build:** A role in `.adversary.jsonc` can carry an optional
`effort` (reasoning level). A hand-edited config with a valid `effort`
makes the agent command pass it to the harness with that harness's own
flag; a config without `effort` behaves exactly as today; an invalid
value fails at config load, before any harness process starts. The
progress log and the session summary show the effort next to the
model. See `.scratch/init-model-picker/spec.md` (Config schema, Agent
command, Output, Docs).

**Blocked by:** None (can start immediately)

**Touches:** new constants module in `src/` holding the per-harness
effort sets (for example `src/models.ts`; ticket 03 adds the claude
model IDs to it), `src/config.ts` (`Role`, `parseRole`,
`validateConfig`), `src/adapters/index.ts` (`AdapterInput`, `Adapter`,
`ADAPTERS`), `src/adapters/claude.ts` (`claudeArgs`),
`src/adapters/codex.ts` (`codexArgs`), `src/adapters/pi.ts`
(`piArgs`), `src/session.ts` (the `run` helper's log line and
`runHarness` call), `test/cli.ts`, `README.md` (Setup and `init`
sections), `docs/GLOSSARY.md` (*Role*, *Agent command*),
`docs/adr/ADR-003-independent-harness-processes.md`

**Status:** done

First step, before any code: confirm against the installed codex that a
`-c model_reasoning_effort=<level>` override is applied when
`--ignore-user-config` is also passed. If it is not, stop and ask
before choosing another mechanism.

Fixed effort sets (one module, so updating them is one edit):

- claude: `low`, `medium`, `high`, `xhigh`, `max`
- codex: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`
- pi: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`

Flags: claude `--effort <level>`, codex
`-c model_reasoning_effort=<level>`, pi `--thinking <level>`.

- [x] A config whose role has an `effort` outside its harness's fixed
      set is a setup error for each harness (exit 1, empty stdout, no
      session directory, no harness calls, as `expectSetupError` does)
- [x] A non-string `effort` is a setup error
- [x] A config with no `effort` key runs a session as before
- [x] A claude role with `effort` produces `--effort <level>` in the
      fake harness argv
- [x] A codex role with `effort` produces
      `-c model_reasoning_effort=<level>` in the fake harness argv
- [x] A pi role with `effort` produces `--thinking <level>` in the fake
      harness argv
- [x] A role without `effort` produces none of the three flags
- [x] The session summary frontmatter's `roles` entry carries `effort`
      when set and has no `effort` key when unset
- [x] README and GLOSSARY (*Role*, *Agent command*) mention `effort`;
      ADR-003's Decision lists the effort flags and an `## Amendments`
      entry records the change
