<!-- redeye:start -->
## Agent skills

### Issue tracker

Issues are tracked as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout. See `docs/agents/domain.md`.
<!-- redeye:end -->

## Testing

- `npm test` builds `src/*.ts`, then runs `test/parallel.ts`, piped
  through tap-spec. Each test file must be imported from `test/index.ts`.
- `test/parallel.ts` bundles `test/index.ts` once and runs it in
  `TEST_JOBS` node processes (default: CPU count, at most 8). Each gets
  `TEST_SHARD=i/n`, and `shardTests()` (`test/helpers/shard.ts`, called
  at the end of `test/index.ts`) keeps every n-th test. The runner merges
  the TAP back into the original test order. Tests must not depend on
  one another's order or state. The last test (`cleanup.ts`) runs in
  every shard, so it is listed once per shard. `TEST_JOBS=1 npm test`
  runs serially.
- For a fast loop, bundle and run directly:
  `./node_modules/.bin/esbuild test/index.ts --platform=node --format=esm
  --bundle | node --input-type=module`. Use the local binary; `npx`
  prints an `npm notice` line to stdout that breaks the piped module.
- `npm test` leaves a `dist/` directory that is not gitignored; do not
  commit it.
- `npm run lint` fails: there is no `eslint.config.*` in the repo.

## Ledger (`src/ledger.ts`)

- `buildLedger(events)` is pure. Events are ordered `persona`,
  `persona-failure`, `verifier`, and `verifier-failure` items. Budget end
  is read from the verifier report's `budget` bookkeeping key, so the CLI
  must inject the effective budget (after `--budget`).
- `ledger.disputed` is taken before budget-end closure. At budget end it
  can be nonzero while those findings are already `unresolved`; the loop
  uses it to tell `converged` from `budget-exhausted`.
- `ledger.open[persona]` lists the IDs that persona must defend or
  withdraw next iteration. `buildLedger` ignores a defense or withdrawal
  of an ID owned by another persona; session code that consumes a
  report's `defended`/`withdrawn` (or its body sections) must filter the
  same way, by `ledger.open[persona]` or the report's own findings. A failed persona's disputes stay there and keep
  counting toward `disputed`.
- Property tests in `test/ledger.ts` use a seeded random session
  generator (`randomSession`) and no extra dependency.
## Testing the CLI (seam 1)

- `npm test` builds `dist/` first; tests run `node dist/cli.js`, so a
  change under `src/` is only visible to tests after a build.
- `test/index.ts` imports every test file; `test/cleanup.ts` must stay
  the last import (it asserts no temp dir or CLI child is left behind).
- Use `test/helpers/`: `makeTempRepo()` (throwaway git repo, git user and
  system config ignored), `installFakeHarness()` (fake `claude`, `codex`,
  `pi`, driven by a scenario file, logging argv and stdin as JSON lines),
  and `runCli()` (own process group, killed on timeout or exit). Always
  clean up in `finally`.
- Always pass `fake.path` (or `fake.pathWithoutHarnesses`) as the CLI's
  PATH. Real harness binaries live next to `node` and `git` on dev
  machines, so a PATH built from the parent process would leak them in.
- git discovery in tests stops at the system temp dir
  (`GIT_CEILING_DIRECTORIES`), so a temp dir is never inside a parent
  repository.
- No `eslint.config.*` exists, so `npm run lint` fails before linting
  anything. Use `npx tsc --noEmit -p tsconfig.json` as the static check.
- Do not test for message text on stderr; assert exit code, empty stdout,
  and which files exist.

## Interactive prompts (`src/init.ts`)

- `@inquirer/prompts` loses answers when stdin is piped all at once: the
  first prompt's readline consumes the whole buffer. With non-TTY stdin,
  `init` reads every line first and gives each prompt a stream with just
  its line, then ends it, so a rejected answer fails (exit 1) instead of
  hanging. Rendered prompts are discarded in that mode.
- Tests drive prompts with `runCli(args, { input })`, one line per
  prompt. A `select` takes a 1-based digit (its number-key shortcut).
- Each role takes three piped lines: harness digit, model, effort
  (empty for default). Adding a prompt to `askRole` shifts every piped
  `init` answer list in `test/cli.ts`, including multi-line ones.
- On a terminal only, `askRole` shows `select` lists built by the pure
  functions in `src/choices.ts` (`modelChoices`, `startModel`,
  `effortChoices`); a `null` choice value means "Other" (free-text
  model) or "default" (no `effort` key). Piped mode never shows a list,
  so the piped line order does not depend on these. Model ID lists and
  effort sets live together in `src/models.ts`. Unit-test the builders
  in `test/choices.ts`; list rendering is not tested.
- The codex model list comes from `codex debug models` (then
  `--bundled`), run only on a terminal by `codexCatalog` in `init.ts`.
  Its JSON is `{ models: [{ slug, description, visibility, priority,
  default_reasoning_level, supported_reasoning_levels: [{ effort }] }] }`
  (about 900 KB, so keep a large `maxBuffer`). `parseCodexCatalog`
  returns `[]` for anything unusable, and an empty catalog means
  fallback. Piped-mode tests prove codex is never run by asserting the
  fake harness log is empty.
- `init` loads the codex catalog once per run (`lazy` in `choices.ts`)
  and shares it across roles. `codexEffortChoices` keeps only catalog
  levels in `EFFORTS.codex`, so a list choice always passes
  `validateConfig`; widen `EFFORTS` when codex adds a level.
- Piped `init` prints nothing on success, so stderr is empty unless a
  warning fires; tests can assert on that without matching text.
## Session pipeline (`src/session.ts` and friends)

- Flow: `cli.ts` -> `preflight` -> `runSession`. `input.ts` collects the
  diff (outDir excluded by pathspec), `prompt.ts` composes prompts,
  `adapters/index.ts` spawns the harness (own process group, prompt on
  stdin), `report.ts` parses model output and injects bookkeeping keys,
  `summary.ts` renders the session `README.md`.
- Prompt markdown is imported as text (`--loader:.md=text` in
  `build-esm`). Type declarations for `*.md` and `js-yaml` live in
  `src/types/modules.d.ts`; keep `.d.ts` files out of `src/*.ts`, which
  is the esbuild entry glob.
- Parse model YAML with `yaml.safeLoad`, never `load`.
- A passing preflight runs a whole session, so a CLI test that expects
  exit 0 must give the fake harness a scenario with valid reports. The
  verifier is matched by a phrase only `verifier.md` contains (`You are
  the verifier`); list it first in a scenario, since its prompt also
  contains the persona reports.
- The fake harness runs concurrently (three personas at once). Its
  `times` state file is written atomically; keep it that way.
- Spawn every harness process through the `run` helper in
  `runSession`: it logs the start and finish lines and, with `--debug`,
  writes `debug/NN-<label>.{prompt.md,stdout.txt,stderr.txt}`. `NN` is
  taken when the call starts, so parallel calls and retries never share
  a name. `AdapterResult` carries raw `stdout` on every kind for this.

## Harness adapters (`src/adapters/`)

- One file per harness exports its argv builder; `index.ts` maps each
  harness to `{ lastMessageFile, args }`. Flag names were checked against
  the locally installed `codex exec --help` and `pi --help`.
- Per-harness effort levels live in `src/models.ts` (`EFFORTS`);
  `parseRole` validates `effort` against them. Each adapter's argv
  builder takes `(model, effort, lastMessageFile)` and adds its effort
  flag only when set. codex applies `-c key=value` overrides even with
  `--ignore-user-config` (checked on codex-cli 0.172.0), so `-c` is how
  to pass codex settings.
- `expectSetupError(t, ctx, args, config?)` in `test/cli.ts` takes an
  optional config for invalid-config tests.
- `npx tsc --noEmit -p tsconfig.json` lists every file it reads; filter
  its output with `grep error`.
- codex writes its final message to `--output-last-message`. The CLI
  passes a file in a fresh `mkdtemp` dir under the OS temp dir (never
  the session dir) and removes it after reading. Exit 0 with no file is
  an adapter failure.
- The fake harness writes `lastMessage` (or `stdout` when unset) to the
  `--output-last-message` file. Give codex different `stdout` and
  `lastMessage` to prove the report came from the file.
- Other worktrees often run their suites at the same time; CLI tests
  near their timeout can fail under that load. Re-run before debugging.
- `preflight` resolves `[scope] [ref]` into a `Target` (`scope` relative
  to the repo root, `/`-separated, `.` for all; `ref` as typed; `base`
  sha). A named ref (non-empty `rev-parse --symbolic-full-name`) uses
  `merge-base(HEAD, ref)`; a bare sha is used as given.
- Pathspecs in `input.ts` use `:(top,...)` magic. `:(top).` matches
  nothing; the whole tree is `:(top)` with an empty path.
- Setup-error tests: assert exit 1, empty stdout, no `outDir`, and no
  fake-harness calls (`expectSetupError` in `test/cli.ts`).
- The session loops: each iteration runs all three personas, then the
  verifier, until `disputed: 0` (converged) or `config.budget`
  iterations (budget-exhausted). `--budget` replaces `config.budget`
  before `runSession`, so reports and the ledger see the effective
  value. Iteration N > 1 prompt inputs come from the latest ledger plus
  the latest persona and verifier body section per ID.
- Prompts carry an `Iteration: N of M` line. Scenarios pick a
  per-iteration response with a list `match` (every item must be a
  substring), e.g. `[persona phrase, 'Iteration: 2 of']`. Avoid `times`
  on concurrent persona responses: the fake's state file is a shared
  read-modify-write, so concurrent counts can be lost.
- A scenario whose verifier disputes a warning loops to the budget; use
  a budget-1 config when a test means a single iteration.
- Input mode: `collectInput` in `input.ts` returns the diff, or (when the
  diff is empty) every reviewable file under the scope as full mode, or
  `null`, which makes `runSession` return exit 2 before any session
  directory exists. Full-mode filters (lockfile names, minified, binary,
  empty, non-regular files) live in `collectFull`.
- A full-mode test must commit `.adversary.jsonc` (`cleanTree` in
  `test/cli.ts`): `writeConfig` leaves it untracked, which is a diff.

## Validation and retries (`src/report.ts`, `src/session.ts`)

- `personaFrontmatter` / `verifierFrontmatter` check shape and required
  keys; `checkPersona` / `checkVerifier` check the report against the
  ledger so far. Each throws `ReportError`; the message is what the
  retry prompt carries.
- Every harness call that produces a report goes through `withRetry` in
  `runSession`: one retry, labelled `<label>-retry`, with the error
  appended under `# Your previous reply was rejected`. Scenarios match
  a retry by that heading (`RETRY_MATCH` in `test/cli.ts`); list the
  retry response before the plain one.
- The verifier must rule on exactly the open IDs, so a fake verifier
  that rules on a finding no persona filed this iteration (or a failed
  persona's finding) is rejected, retried, and aborts the session.
- Fake `hang: true` also starts a descendant and logs both pids to
  `<log>.pids` (`fake.hungPids()`), so tests can check the whole
  process group was killed.
- Undoing a mutation check with `git checkout <file>` also drops your
  uncommitted edits to it; commit first.
- To run one CLI test: `npm run build`, change its `test(` to
  `test.only(`, bundle `test/cli.ts` alone with the local esbuild and
  pipe to node, then change it back.


## Generated markdown (`src/summary.ts`, `src/reviewer-index.ts`)

- The reviewer index and the session summary are rendered by the CLI
  from the ledger events and the per-ID section maps `runSession` keeps
  (`filed`, latest `persona`, latest `verifier`). No model writes them.
- Links are relative to the file's directory. Build a link only from an
  event (a `persona` or `verifier` event means that report was written),
  so a failed persona or aborted verifier never leaves a dangling link.
- Sections are copied as the body after the `## <ID>` heading line,
  trimmed, which is exactly the text in the written report. Tests check
  this with `sectionBody` + `includes`, and check links with
  `relativeLinks` in `test/cli.ts`.
- Use `cell` for table cells (escapes `|`), `oneLine` for headings and
  list items.
- The session file-list test (`only the CLI writes into the session
  directory`) lists every file exactly; update it when adding one.
- Manifest input: `collectInput(..., maxChars)` returns `input:
  'manifest'` when the inline text is longer than `maxChars`. The
  manifest is a `## Files` list, plus (diff mode only) a numstat-style
  diff stat (`added\tremoved\tpath`, untracked files counted from
  their lines). `ReviewInput.inputKind` picks the prompt rendering;
  the summary's `input` key comes from the same value. Tests force it
  with a tiny `maxChars` in the config.

## Interrupts (`src/cli.ts`, `src/session.ts`, `src/adapters/index.ts`)

- SIGINT aborts an `AbortController` whose signal reaches `runSession`
  and every `runHarness` call. The adapter kills its process group on
  abort and never spawns once aborted; the session's `run` helper throws
  `Interrupted` after any call that ends while aborted, so killed calls
  are not retried. The loop's catch writes ledger and summary with
  `outcome: interrupted` and exit 130.
- New stages (for example the reporter) must go through `run` and must
  be skipped when the outcome is `interrupted`.
- Test an interrupt with `runCli(args, { onSpawn })` for the CLI pid:
  wait until `fake.hungPids()` has two pids per hung fake, then
  `process.kill(pid, 'SIGINT')` (the CLI pid only, as a terminal would;
  fakes run in their own groups). See `interruptedSession` in
  `test/cli.ts`.

## Reporter (`src/prompts/reporter.md`, `src/session.ts`)

- The reporter runs once after the loop, through `withRetry` on
  `config.reporter` (which `validateConfig` defaults to the verifier),
  and is skipped when the outcome is `interrupted`. An interrupt during
  the reporter itself also ends as `interrupted` with exit 130.
- `checkOverview` in `report.ts` rejects an empty Overview or one that
  names an `AUD-`/`RED-`/`PRA-` ID missing from the ledger. On failure
  the summary keeps its placeholder Overview.
- Tests: the reporter prompt is matched by `REPORTER_MATCH` (`You are
  the reporter`). `cannedScenario` and `loopScenario` include a
  reporter response, so a session has one extra call. Count persona and
  verifier calls with `reviewCalls(ctx)`, the reporter's with
  `reporterCalls(ctx)`. A scenario with no reporter response makes the
  reporter fail twice (empty output), which still exits 0.
## ADR conventions

- When a decision changes, edit the ADR's Decision in place and list the
  change in an `## Amendments` section at the end of that ADR. Write a
  new superseding ADR only for a reversal (for example, ADR-007 and agent
  command execution).
- ADR filenames are stable link targets (GLOSSARY.md and other ADRs link
  to them). Rename the title, not the file. `ADR-001-...-indexer-roles.md`
  keeps its old name; the role is now the reporter.
- Keep `docs/adr/INDEX.md` titles in sync with ADR headings.
