# ADR-003: Each persona runs as an independent headless harness process

**Date:** 2026-11-27

## Context

There are two ways to run several agents in parallel:

1. **In-harness subagents.** Claude Code's Agent tool and Codex subagents
   spawn child agents inside one running session. They skip process
   startup and share the session's auth. But an LLM orchestrator has to
   drive them, every child's output flows back through that orchestrator's
   context, and each harness only spawns its own vendor's models. adverse's
   Claude Code skill takes this path.
2. **Independent processes.** The CLI spawns one headless harness process
   per agent (`claude -p`, `codex exec`, ...). adverse's standalone CLI
   takes this path: prompt over stdin, parallel `Promise.all`, stdout
   parsed and validated, one retry with the error appended.

The reviewer and verifier are meant to run on different providers
([ADR-001](ADR-001-reviewer-verifier-indexer-roles.md)), and the loop must
be deterministic.

## Decision

The TS CLI spawns one headless harness process per persona, per verifier
pass, and once per session for the reporter, using `child_process.spawn`.

- The prompt is written to the child's stdin, which avoids argv length
  limits.
- The three persona processes for an iteration run in parallel under
  `Promise.allSettled`.
- The CLI captures each process's final message and writes the report
  file itself. Agents never write any file.
- Each child runs in its own process group, so the CLI can kill it and
  all of its descendants.
- Each process has a timeout (`timeout` in `.adversary.jsonc`, in
  seconds, default 600).
- Agents run read-only (see
  [ADR-007](ADR-007-read-only-agents.md)).

**Harness adapters.** There is one adapter per supported harness
(`claude`, `codex`, `pi`). Each one turns `{ model, effort, prompt }`
into a spawned process and returns the agent's final message, a timeout,
or a failure. Each adapter isolates the process from the user's own harness
setup:

- `claude`: print mode, the configured model, built-in tools limited to
  read, grep, and glob, MCP limited to an empty set, settings sources
  limited to project, no session persistence. Output is a
  `stream-json` event stream; the final message is the text of its last
  result event, and a stream without a usable one is a failure.
- `codex`: `exec` with the configured model, read-only sandbox,
  ephemeral, and user config ignored. Ignoring user config is the only
  reliable way to keep user MCP servers out. The final message is
  captured from a file with the output-last-message option, not scraped
  from stdout.
- `pi`: print mode, the configured model, tools limited to read, grep,
  find, and ls, no session, no MCP, no extensions, no skills. Output is
  a `--mode json` event stream; the final message is the text of its
  last assistant message, and a stream without one, or one that ended
  in an error or abort, is a failure (pi exits 0 after a model error).

When a role sets `effort`, its adapter adds the harness's own flag:
`--effort <level>` for claude, `-c model_reasoning_effort=<level>` for
codex, and `--thinking <level>` for pi. Without `effort`, none is added
and the harness uses the model's default. A codex `-c` override still
applies with user config ignored, so it is the way to set codex's
reasoning level.

Project context files (`CLAUDE.md`, `AGENTS.md`) stay enabled in all
harnesses.

**Failures.** On a timeout, a non-zero exit, or a report that fails
validation, the CLI retries that process once with the error appended to
the original prompt. The reporter's Overview fails validation if it names
an `AUD-`, `RED-`, or `PRA-` ID that is not in the ledger. If the retry
also fails:

- **Persona:** the iteration continues with the personas that succeeded.
  The reviewer index records each missing persona and its error, and the
  session is marked `degraded: true`. If all three personas fail, the
  iteration aborts and the CLI exits 1, writing the session summary if
  iteration 1 had started.
- **Verifier:** the session ends with `outcome: aborted` and the CLI
  exits 1. Findings the verifier never ruled on get final status
  `unruled`. The session summary is still written.
- **Reporter:** the session summary is written without an Overview.

**Ctrl-C.** On SIGINT the CLI kills every child process group, writes the
session summary from the ledger with `outcome: interrupted`, skips the
reporter, and exits 130.

Once iteration 1 has started, the session `README.md` exists when the CLI
exits, whatever the outcome, and the CLI prints its path on stdout.

`src/skills/orchestrator/SKILL.md` describes adverse's in-harness flow. It
is inspiration for the phases and failure handling, not a description of
this tool.

## Consequences

- Works only with harnesses that have an adapter. Adding a harness means
  adding an adapter, not a config string.
- Report paths and contents are exactly what the process returned; nothing
  passes through an LLM orchestrator.
- Each process pays startup cost (CLI boot, auth, loading project config
  such as CLAUDE.md). This is seconds per process and small next to the
  review itself.
- Because codex runs with user config ignored, custom codex providers in
  the user's `config.toml` are not available to the CLI.
- An in-harness mode (for example, one Claude Code custom subagent per
  persona in `.claude/agents/`) remains possible later as an alternative
  front end. It is out of scope for v1.

## Amendments

Amended by the CLI spec (`.scratch/cli/spec.md`):

- Failure rules for the verifier (`outcome: aborted`, `unruled`) and the
  reporter (summary without an Overview), and the `degraded` flag for
  persona failures.
- The reporter's Overview is validated: every finding ID it names must be
  in the ledger.
- Ctrl-C handling: kill every process group, write the summary with
  `outcome: interrupted`, exit 130.
- Harness isolation flags per adapter, with each child in its own process
  group.
- The codex final message is captured from a file with the
  output-last-message option rather than from stdout.

Amended 2026-11-28:

- A verifier failure exits 1, not 0. An aborted session did not
  complete, so a script must not read it as a finished review.
- The CLI prints the summary path on stdout whenever a session was
  created, including on exit 1, not only on exit 0 or 130.

Amended by the init model picker spec (`.scratch/init-model-picker/spec.md`):

- A role may set an optional `effort`. Each adapter passes it with the
  harness's own flag (`--effort`, `-c model_reasoning_effort=`,
  `--thinking`) and adds nothing when it is unset. Before this, codex
  roles always ran at the model's default effort, since user config
  (and its `model_reasoning_effort`) is ignored.

Amended by the live progress spec (`.scratch/live-progress/spec.md`):

- All three adapters run their harness in streaming event mode, so the
  CLI can report what each agent is doing while it runs: codex
  `exec --json`, claude `--output-format stream-json --verbose`, pi
  `--mode json`. Each adapter parses stdout line by line into activity
  (tool calls and a thinking marker); a line it cannot parse is skipped.
  Model text and reasoning text are never printed.
- The codex final message is still read from the output-last-message
  file. The claude and pi final messages are extracted from their event
  streams (the final result event, and the last assistant message).
- Raw stdout, now the event stream, is still kept for `--debug`.
