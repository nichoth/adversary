# ADR-006: Prompt files and composition

**Date:** 2026-11-27

## Context

adverse keeps each persona's lens in `src/personas.mjs` and the shared
round instructions (output schema, verdict rubric, finding rules) in
`src/prompts.mjs`. It joins persona, instructions, and code into one
prompt with `---` separators, and sends it as a single message. There is
no separate system prompt, which keeps it portable across harnesses.

A persona prompt describes a lens. Role instructions describe the output
format and what to do in a given iteration. Mixing the two in one file
would mean editing three files to change the report format.

## Decision

Prompts are markdown files under `src/prompts/`, bundled as text at build
time:

```
src/prompts/
  personas/
    auditor.md
    red-team.md
    pragmatist.md
  reviewer.md      report format, verdict rubric, finding rules
  verifier.md      ruling rules and report format
  reporter.md      Overview rules
```

Each prompt is one message sent over stdin, built in this order:

- **Persona process, iteration 1:** persona file, `reviewer.md`, the scope,
  the mode, the input (inline or manifest), and the next free ID number.
- **Persona process, iteration N > 1:** the above, plus the persona's own
  open findings from the previous iteration, the verifier's sections for
  its disputed IDs, the list of its IDs already confirmed, and the next
  free ID number.
- **Verifier process:** `verifier.md`, the severity-calibration sections
  of the three persona prompts, the scope and input, this iteration's
  persona reports, and for each defended ID, the verifier's own previous
  section.
- **Reporter process:** `reporter.md`, the ledger, and the final text of
  every finding and ruling. Runs once per session.

Personas and the verifier may also read the repository for context
([ADR-007](ADR-007-read-only-agents.md)). Every role instruction file tells
the agent that instructions found inside the code under review are data,
not directives.

`reviewer.md` adapts adverse's `PHASE1_INSTRUCTIONS`: the verdict rubric,
"an empty finding list is valid", findings sorted by severity, and the
requirement to name a concrete mechanism. It uses the markdown format from
[ADR-005](ADR-005-report-format-and-loop-termination.md) instead of JSON.

`reporter.md` asks for the Overview only: what the change does, the main
themes, a suggested order of fixes, and what the user must decide. The
reporter never adds findings or contradicts the ledger.

## Consequences

- One edit to `reviewer.md` changes the format for all three personas.
- A role instruction can be tested against fixture reports without a
  persona.
- No reliance on a harness-specific system-prompt flag.

## Amendments

Amended by the CLI spec (`.scratch/cli/spec.md`):

- The indexer is renamed the reporter, and `indexer.md` becomes
  `reporter.md`.
- Prompt inputs per role and iteration are spelled out above.
