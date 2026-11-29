# 02: Effort prompt in piped `init`

**What to build:** Piped (non-TTY) `adversary init` asks for each
role's effort after its model, as one free-text line. An empty line
means default and writes no `effort` key; any other value must be in
the harness's fixed set or `init` fails with exit 1 through the
existing invalid-answer path. This adds one line per role (reviewer,
verifier, and a separate reporter when chosen) to piped input. See
`.scratch/init-model-picker/spec.md` (Piped mode, Testing Decisions).

**Blocked by:** 01

**Touches:** `src/init.ts` (`askRole`, `init`), the effort-set
constants module from 01, `test/cli.ts` (the `init` helper and every
piped `init` test)

**Status:** done

- [x] An effort line with a valid level for the chosen harness is
      written as `effort` on that role in `.adversary.jsonc`
- [x] An empty effort line writes no `effort` key on that role
- [x] An effort line outside the harness's fixed set exits 1, prints
      nothing on stdout, and writes no config
- [x] A separate reporter gets its own effort line, written on
      `reporter`
- [x] Existing piped `init` tests pass with one added effort line per
      role, and a config written by piped `init` with effort still
      runs a session
