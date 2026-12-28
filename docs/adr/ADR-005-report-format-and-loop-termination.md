# ADR-005: Report format, finding IDs, and loop termination

**Date:** 2026-11-27

## Context

adverse requires strict JSON from every agent, because a deterministic
synthesizer consumes it. In this project the main readers of a report are
other models (the verifier, the reporter, the next iteration's personas)
and people. The CLI needs enough structure to validate a report, track
every finding across iterations, decide whether another iteration runs
([ADR-001](ADR-001-reviewer-verifier-indexer-roles.md)), and build the
session summary without a model.

Findings are argued over across iterations, so each one needs a name that
does not change.

## Decision

**Format.** Every report is markdown with YAML frontmatter. The CLI
injects the bookkeeping keys; models output only the content keys.

Bookkeeping keys, injected by the CLI:

| Key | In | Meaning |
|-----|----|---------|
| `persona` | persona reports | `auditor`, `red-team`, or `pragmatist` |
| `iteration` | all | iteration number |
| `budget` | all | session budget |
| `re` | all | file this responds to ([ADR-004](ADR-004-session-and-iteration-layout.md)) |
| `scope` | all | what is under review |
| `mode` | all | `diff` or `full` |
| `disputed` | verifier report | computed by the CLI from the ledger (see Termination) |

Content keys, written by the model:

| Key | In | Meaning |
|-----|----|---------|
| `verdict` | persona reports | `approve`, `conditional`, or `reject` |
| `findings` | persona reports | list of `{ id, severity, title, file, line }` |
| `defended` | persona reports | IDs the persona defends this iteration |
| `withdrawn` | persona reports | IDs the persona withdraws this iteration |
| `rulings` | verifier report | map from ID to `{ ruling, severity?, likelihood? }` |

`severity` is `critical`, `warning`, or `info`. `ruling` is `confirmed`,
`refuted`, or `unproven`. A ruling may carry `severity` only when it is
`confirmed`. `likelihood` is `likely`, `rare`, or `contrived`; a
`confirmed` ruling must carry it, and no other ruling may.

The body has one `## <ID>: <title>` section per finding (persona) or one
`## <ID>` section per ruling (verifier). Persona sections hold the detail
and an optional `**Fix:**`. The CLI extracts per-ID sections by heading.

**Finding IDs.** The persona prefix plus a number that is unique within the
session: `AUD-01`, `RED-01`, `PRA-01`. An ID never changes or gets reused.
New findings in later iterations continue the numbering from the next
number the CLI gives the persona.

**Rulings.** The verifier rules on every open finding, and only on open
findings:

- `confirmed` -- the defect is real, with evidence. The verifier may
  re-judge the severity, and it always sets a likelihood.
- `refuted` -- the claim is wrong, with evidence.
- `unproven` -- plausible, but the report does not show it.

**Likelihood.** `confirmed` says a finding is true, not that anyone will
hit it. On every confirmed finding the verifier also says whether real use
of the code reaches the defect:

- `likely` -- ordinary use reaches it.
- `rare` -- the trigger is unusual but plausible; some real user will
  produce it.
- `contrived` -- the trigger is input or an environment no real user is
  expected to produce, or it needs an attacker who already holds a stronger
  capability than the defect gives.

Likelihood is judged apart from severity: severity is how bad the defect is
once reached, likelihood is whether it will be reached.

A finding is open if it is new in this iteration or the persona defended it
after a `refuted` or `unproven` ruling. A persona may instead withdraw a
disputed finding, which closes it with status `withdrawn`. `confirmed`
findings are closed. A persona defends or withdraws only its own findings;
a defense or withdrawal of another persona's ID is ignored.

**Effective severity** is the verifier's severity when it set one, else the
persona's.

**Ledger.** The CLI keeps a ledger of every finding, built by a pure
function from the ordered sequence of parsed report frontmatter (plus
process failures). Each entry holds the ID, persona, title, file, line,
persona severity, verifier severity, ruling per iteration, defense count,
dropped flag, final status, and the report and section it last appeared
in. The CLI writes it to `ledger.json` after every verifier pass and at
session end. No model builds it.

**Disputed.** `disputed` counts open `critical` and `warning` findings
ruled `refuted` or `unproven` that are not `unresolved`. Disputed `info`
findings are recorded but are not sent back to the persona and do not keep
the loop going.

**Unresolved.** A finding becomes `unresolved` when it is still `refuted`
or `unproven` after the persona has defended it twice, or when it is still
disputed as the budget ends. Unresolved findings are closed and not sent
again.

**Final status** is one of `confirmed`, `refuted`, `unproven`,
`withdrawn`, `unresolved`, or `unruled`. `unruled` is for findings the
verifier never ruled on because the session ended early (see
[ADR-003](ADR-003-independent-harness-processes.md)).

**Termination.** The CLI ends the session with `outcome: converged` when
`disputed` is 0, or `outcome: budget-exhausted` when the budget is spent.
Persona verdicts never end a session.

**Session verdict.** Computed by the CLI from the ledger: `BLOCK` if any
confirmed finding has effective severity `critical`, else `CHANGES` if any
has `warning`, else `APPROVE`. A confirmed finding with likelihood
`contrived` is listed in the summary but does not count toward the verdict.
Persona verdicts never feed it.

**Summary order.** The session summary lists confirmed findings by
likelihood (`likely`, `rare`, `contrived`), then effective severity, then
ID.

**Validation.** Per report: frontmatter parses; required keys are present;
IDs use the persona's prefix; new IDs are not reused and start at the given
next number; confirmed IDs are not re-filed; every frontmatter ID has a
body section; every disputed ID is defended or withdrawn; every open ID has
a ruling; new findings do not exceed `maxFindings`. On failure the CLI
retries that process once with the error appended
([ADR-003](ADR-003-independent-harness-processes.md)). If a persona retry
still leaves a disputed ID unaddressed but is otherwise valid, that ID is
recorded as `withdrawn` and marked dropped.

## Consequences

- Reports are readable as-is in an editor or on GitHub.
- Structured frontmatter lets the CLI track findings, render the reviewer
  index and the session summary, and compute the verdict with no model in
  the loop. The ledger builder is a pure function, testable on its own.
- `unproven` gives a persona a path to return with stronger evidence
  rather than repeat the same claim.
- A finding the persona keeps defending and the verifier keeps refuting is
  closed as `unresolved` after two defenses, rather than consuming the
  whole budget. The session summary shows both sides; the user decides.
- Running out of budget is not approval: findings still disputed at the
  end are `unresolved`, not dropped.

## Amendments

Amended by the CLI spec (`.scratch/cli/spec.md`):

- Findings and rulings move into structured frontmatter (`findings`,
  `defended`, `withdrawn`, `rulings`). The CLI injects the bookkeeping
  keys, including `mode`, and computes `disputed` itself.
- The ledger and `ledger.json`.
- New final statuses `unresolved` and `unruled`.
- The verifier may re-judge severity when it confirms; effective severity
  follows the verifier.
- Disputed `info` findings do not count toward `disputed`.
- The session verdict (`BLOCK`, `CHANGES`, `APPROVE`).

Amended 2026-12-27, after a review of `microtags` confirmed 16 findings
of which three were likely to be hit, with nothing in the session to tell
them apart:

- Every `confirmed` ruling carries a required `likelihood` (`likely`,
  `rare`, or `contrived`), recorded in the ledger. Severity rubrics rank
  the kind of precondition, not how probable it is, so severity alone
  could not carry this.
- A `contrived` confirmed finding does not count toward the session
  verdict.
- The summary lists confirmed findings by likelihood before severity, and
  the reporter orders its suggested fixes the same way.
