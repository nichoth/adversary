# ADR-007: Agents are read-only in v1

**Date:** 2026-11-27

## Context

Personas and the verifier are more useful when they can read the whole
repository: callers, tests, and configuration, not only the diff. The
strongest evidence a verifier could produce is running the existing tests
or a small reproduction script.

Running commands inside someone else's repository is a real risk: the code
under review may be hostile, and prompt injection inside it can steer an
agent that has shell access. Each harness sandboxes differently.

## Decision

In v1, every agent (personas, verifier, reporter) runs read-only. Agents
may read files in the repository. They may not write files. The CLI
writes every file from captured output
([ADR-003](ADR-003-independent-harness-processes.md)).

Agents are given no command-execution tool, with one exception: if a
harness can run commands at all, those commands must run inside a
read-only sandbox that the harness itself enforces. Today that applies to
`codex`, which runs with a read-only sandbox. `claude` and `pi` get only
read, search, and list tools.

Letting the verifier run tests or reproduction scripts is a deliberate
future extension. Enabling it requires a new ADR that supersedes this one
and states the sandbox model for each supported harness.

## Consequences

- The verifier's evidence is limited to reading code. Some findings will
  end as `unproven` that execution could have settled.
- The CLI must pass each harness's read-only settings (a tool allowlist
  for `claude` and `pi`, a read-only sandbox for `codex`).
- A later change cannot quietly grant execution; it has to replace this
  record.

## Amendments

Amended by the CLI spec (`.scratch/cli/spec.md`):

- The rule is stated as "agents may not write". Any command execution
  must run inside a harness-enforced read-only sandbox (codex).
- The indexer is renamed the reporter.
