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
- A `confirmed` ruling carries a `likelihood` (`likely`, `rare`,
  `contrived`), copied to `LedgerEntry.likelihood`. A `contrived`
  finding is still `confirmed` in `counts` but is skipped by
  `verdictOf`. `verifierFrontmatter` rejects a `confirmed` ruling
  without one, so a fake verifier in `test/cli.ts` must use `CONFIRMED`
  or `CONFIRMED_CRITICAL`, never a bare `{ ruling: 'confirmed' }`. The
  type keeps `likelihood` optional, so ledger unit tests may omit it.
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
- Do not test for setup or error message text on stderr; assert exit
  code, empty stdout, and which files exist. Carve-out: progress output
  (renderer lines and plain-mode progress lines) is a deliberate,
  user-facing format and may be asserted on exactly. Tests pipe stderr,
  so CLI tests see plain mode (`stderrLines` and `lineFor` in
  `test/cli.ts`).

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
  `runSession`: it emits the `role-start` event and, with `--debug`,
  writes `debug/NN-<label>.{prompt.md,stdout.txt,stderr.txt}`. `NN` is
  taken when the call starts, so parallel calls and retries never share
  a name. `AdapterResult` carries raw `stdout` on every kind for this.

## Progress output (`src/progress.ts`, `src/plain-display.ts`)

- `runSession` never writes text. It calls `o.progress(event)` with a
  `ProgressEvent`; the CLI picks the display. `plainLine` maps one event
  to one line (no `[adversary] ` prefix) or `null`. One-off warnings use
  the `note` event.
- `withRetry` emits `role-finish` only after `read` accepts a reply,
  with its `summarize(value)` as the result, and `role-failure` after
  the retry fails; a rejected first attempt emits `role-retry`. A new
  stage passes its own `summarize`. Elapsed covers both attempts.
- Every elapsed value goes through `formatElapsed` (`45s`, `3m 05s`,
  `1h 02m`).
- `ReviewMaterial.files` is the file count for the input line (diff
  mode counts `diff --git` headers).
- `src/display-state.ts` holds the display state: a pure
  `reduce(state, event, now)` (events carry no timestamps, so the
  caller passes `now`) and `heartbeatLine(state, now, lastLineAt)`.
  Displays fold every event through `reduce`; test dot and row rules
  there (`test/display-state.ts`), never through a display's timer.
- Dot statuses are `empty`/`running`/`done`/`failed`. An iteration's
  dot turns `done` on `verifier-tally`, `failed` on a verifier
  `role-failure`, and a still-running dot turns `failed` when the
  reporter row is added (every persona failed, so the loop aborted).
- `plainDisplay` arms an unref'd heartbeat timer only while a row is
  running, so it never keeps the process alive.
- The terminal view (`src/terminal-display.ts`) is chosen in `cli.ts`
  only when stderr is a TTY and `--quiet` is off. `renderBlock(state,
  now, { columns, rows, color })` is pure and returns the block's
  lines; `terminalDisplay` is the untested shell (erase, log line,
  redraw; 1s repaint; resize; cursor; `stop()` for the final draw and
  outcome line). Test the block in `test/render.ts` with exact lines
  (`color: false`); a row's frozen elapsed comes from `Row.endedAt`.
  ANSI and dot helpers live in `src/terminal.ts`. Lines are clipped on
  their plain text, then dots are coloured, so escapes never count
  toward the width.
- `loop-end` is emitted for every loop exit except an interrupt
  (`converged`, `budget-exhausted`, or `aborted` with a `reason`); the
  terminal view's final outcome line comes from it or `interrupt`, so a
  new way to stop the loop must emit one of them.
- Row text in the live block (activity, result, failure reason) is
  flattened to one line before fitting; a row must never span two
  terminal lines or the erase count goes wrong.
- `--quiet` reaches `plainDisplay(write, { quiet })`, which drops
  `role-activity` lines and never arms the heartbeat. A new display
  (e.g. the terminal view) must honour the same switch. CLI tests for
  it reuse `codexActivitySession(ctx, args, budget)`.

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
- Adapters stream: an `Adapter` may have `events(line, cwd)`, a pure
  parser from one stdout line to `Activity[]` (`codexEvents`,
  `claudeEvents`); `cwd` is the harness cwd, for making paths relative.
  `runHarness` feeds it complete lines as they arrive and calls
  `RunContext.onActivity`; `runSession`'s `run` turns each into a
  `role-activity` event. Parsers must never throw: non-JSON and unknown
  events give `[]`. Only tool calls print (`<role>: <tool> <arg>`); a
  `thinking` marker never does.
- codex runs `exec --json`; its tool calls are `command_execution`
  items whose `command` is a `/bin/zsh -lc '...'` wrapper, so
  `codexEvents` unwraps the shell and maps the first command to `read`,
  `grep`, `list`, or `run`. Parser tests use recorded JSONL fixtures in
  `test/fixtures/` (read via `process.cwd()`, since tests are bundled
  in memory), with home paths and command output scrubbed.
- An `Adapter` with `finalMessage(stdout)` (claude:
  `claudeFinalMessage`, the last `result` event's text) takes its report
  from the whole stream; `null` is an adapter failure, so it is retried.
  claude runs `--output-format stream-json --verbose`, so every claude
  `stdout.txt` under `--debug` is JSONL, not the report.
- pi runs `--print --mode json` (`piEvents`, `piFinalMessage`). Tool
  calls are `tool_execution_start` events (`toolName`, `args`); the
  thinking marker comes from `message_update` `thinking_start` /
  `text_start`. pi exits 0 after a model error (the last assistant
  `message_end` has `stopReason: "error"`, after internal auto
  retries), so the extractor returns `null` for it. Shared JSON
  helpers for parsers live in `src/adapters/json.ts`.
- To record a pi fixture with no provider logged in, point
  `PI_CODING_AGENT_DIR` at a dir with a `models.json` custom provider
  (`api: "openai-completions"`, `baseUrl` on 127.0.0.1) and serve
  scripted SSE chat-completion chunks (tool_calls, then text) from a
  small local server. pi runs the tools for real.
- A scenario response's `events` (`{ command }`, `{ tool, input }`
  (claude and pi native tools), `{ reasoning }`, `{ text }`) is emitted
  only in a harness's event mode (codex `--json`, claude `stream-json`,
  pi `--mode json`), wrapped around `stdout` as the stream's final
  message. `noResult: true` drops claude's result event and pi's final
  assistant message. Native claude tool paths are absolute; the CLI runs
  harnesses in the git root, so build them from
  `fs.realpathSync(repo.dir)` (macOS temp dirs are symlinked).
  `FAKE_SOURCE` is a template literal: write `'\\n'` for a newline in
  its code.
- Other worktrees often run their suites at the same time; CLI tests
  near their timeout can fail under that load. Re-run before debugging.
  Check `uptime` first. The hang test (`a persona that hangs past
  timeout`, `timeout: 5`) fails as "invoked once, 0 hung pids" when
  the fake is killed before it starts; that is load, not a bug.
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
- Input mode: `collectInput` in `input.ts` returns the diff, or (with
  `--full`, i.e. `Target.full`, or when the diff is empty) every
  reviewable file under the scope as full mode, or
  `null`, which makes `runSession` return exit 2 before any session
  directory exists. Full-mode filters (lockfile names, minified, binary,
  empty, non-regular files) live in `collectFull`.
- A full-mode test must commit `.adversary.jsonc` (`cleanTree` in
  `test/cli.ts`): `writeConfig` leaves it untracked, which is a diff.
  A `--full` test need not: the diff is never collected.
- `--full` targets come from `resolveFullTarget` in `preflight.ts`:
  `[scope]` only (a ref is a setup error), `ref: null`, `base` is
  `HEAD`, so the summary keeps its keys.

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
- `renderReport` wraps every written `.md` file to `MAX_LINE` (79)
  columns: the body through `wrapMarkdown` (`src/wrap.ts`), the
  frontmatter through `safeDump`'s `lineWidth`. The wrapper only splits
  long lines at spaces (never joins), never inside a code span or link
  destination, never before a word that would open a block, and copies
  code, tables, headings and HTML as they are. Tests in `test/wrap.ts`
  check invariants (fit, same words, idempotent, no new block), not
  exact output.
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
