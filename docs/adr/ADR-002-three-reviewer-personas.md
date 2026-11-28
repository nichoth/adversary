# ADR-002: Reviewer runs as three orthogonal personas

**Date:** 2026-11-27

## Context

A general "find all the bugs" prompt spreads attention thin and tends to
report the same easy issues every time. adverse gets better coverage from a
single model by giving three reviewers sharply separated lenses, each told
to stay in its lane.

adverse also runs a second round where each persona validates or challenges
the other personas' findings, and counts those edges as the consensus
signal. In this project the verifier already plays that checking role
([ADR-001](ADR-001-reviewer-verifier-indexer-roles.md)).

The tool is named `adversary`, and adverse's security persona is also
named "Adversary". One word with two meanings would make the docs and the
logs ambiguous.

## Decision

The reviewer role runs three personas in parallel, each with one lens:

- **Auditor** -- technical correctness. Finding ID prefix `AUD`.
- **Red-team** -- security, abuse, and trust boundaries. Finding ID prefix
  `RED`. This is adverse's "Adversary" persona, renamed.
- **Pragmatist** -- maintainability and design fit. Finding ID prefix `PRA`.

Persona prompts live in `src/prompts/personas/` (see
[ADR-006](ADR-006-prompt-composition.md)).

There is no persona cross-review round. Personas never see each other's
reports. The verifier is the only checker.

All three personas run in every iteration. From iteration 2 on, each
persona receives the verifier's rulings on its own findings, must defend or
withdraw every disputed one, and may add new findings.

## Consequences

- Persona prompts must stay orthogonal. Adding a fourth persona only buys
  signal if its lens does not overlap the existing three.
- Two personas can report the same defect from different lenses. The
  reporter may note the overlap but must not merge or drop findings.
- Re-running all three personas each iteration costs more than re-running
  only those with disputed findings, but lets a persona with nothing
  disputed still find something new.
- `src/prompts/adversary.md` must be renamed to
  `src/prompts/personas/red-team.md`, and the other persona prompts that
  name "Adversary" as out of scope must be updated.
