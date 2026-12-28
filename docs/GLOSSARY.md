# Glossary

The canonical vocabulary for this project. When code and the glossary
disagree on a name, the code should be renamed. Decisions live in
[ADRs](adr/INDEX.md).

## Product

Words a user of the tool would say.

**Adversary** -- This tool: a CLI that runs an adversarial code review and
reports findings. It never changes code. Command `npx adversary`, config
file `.adversary.jsonc`. Not the name of a persona; see *Red-team*.

**Scope** -- What a session reviews: a directory, a git ref to compare
against, or both. Defaults to the working tree vs. the last commit.

**Mode** -- How a session sees its scope. *Diff*: the change from the
ref to the working tree, including untracked files. *Full*: every
reviewable file in the scope, used when the diff is empty.

**Manifest** -- What agents get in place of inline code when the input
is too large: a file list and a diff stat. Agents then read the files
themselves.

**Session** -- One run of the CLI, stored at `<outDir>/review_NN/`. Holds
up to *budget* iterations. See
[ADR-004](adr/ADR-004-session-and-iteration-layout.md).

**Budget** -- The maximum number of iterations in a session. Set in
`.adversary.jsonc` or with `--budget`.

**Iteration** -- One reviewer pass followed by one verifier pass:
`reviewer_NN/` plus `verifier_NN.md`.

**Role** -- One of the three jobs in a session: *Reviewer*, *Verifier*,
*Reporter*. Each role has its own harness, model, and optional effort
(reasoning level) in config. See
[ADR-001](adr/ADR-001-reviewer-verifier-indexer-roles.md).

**Reviewer** -- The role that looks for defects in the scope. Runs as
three personas.

**Verifier** -- The role that rules on every open finding. A single
process that reads the persona reports directly. Should use a different
model, and preferably a different provider, than the reviewer.

**Reporter** -- The role that writes the *Overview* of the session
summary, once per session. Defaults to the verifier's harness and model.
Summarizes; does not decide whether the loop continues, does not decide
any finding's status, and never adds findings. Formerly called
*Indexer*.

**Persona** -- One of the reviewer's three lenses, each run as its own
process. See [ADR-002](adr/ADR-002-three-reviewer-personas.md).

**Auditor** -- The persona whose lens is technical correctness: logic,
edge cases, resource handling. Finding prefix `AUD`.

**Red-team** -- The persona whose lens is security, abuse, and trust
boundaries. Finding prefix `RED`. Called "Adversary" in
addyosmani/adverse; renamed so the word names only this tool.

**Pragmatist** -- The persona whose lens is maintainability and design
fit. Finding prefix `PRA`.

**Report** -- Any markdown file the CLI writes into a session. Has YAML
frontmatter that the CLI reads. See
[ADR-005](adr/ADR-005-report-format-and-loop-termination.md).

**Persona report** -- One persona's report for one iteration, for example
`reviewer_01/auditor.md`.

**Reviewer index** -- `reviewer_NN/README.md`: the CLI's index of an
iteration's persona reports, built from the ledger. No model writes it.

**Verifier report** -- `verifier_NN.md`: the verifier's rulings for one
iteration.

**Session summary** -- The session's top-level `README.md` and the primary
artifact of a session: every finding from every iteration with its final
status, taken from the *Ledger*, plus the reporter's *Overview*. Finding
text is copied from the reports, never paraphrased.

**Overview** -- The reporter's short narrative at the top of the session
summary: what the change does, the main themes, a suggested order of
fixes, and what the user must decide.

**Finding** -- One claimed defect in a persona report, with severity, file,
line, detail, and an optional *Fix*.

**Fix** -- A finding's proposed change, in words or a short snippet.
Adversary proposes fixes; it never applies them.

**Finding ID** -- A finding's permanent name within a session: persona
prefix plus number, such as `AUD-03`. Never changes or gets reused.

**Severity** -- How bad a finding is: `critical`, `warning`, or `info`.
Each persona prompt defines what the levels mean for its lens.

**Verdict** -- A persona's overall call on the scope: `approve`,
`conditional`, or `reject`.

**Ruling** -- The verifier's decision on one finding: *Confirmed*,
*Refuted*, or *Unproven*.

**Confirmed** -- Ruling: the defect is real, with evidence. Closes the
finding. The verifier may change the finding's severity when it
confirms; the verifier's severity is the one that counts. Every
confirmed finding also gets a *Likelihood*.

**Likelihood** -- Whether real use of the code will reach a confirmed
defect, set by the verifier: `likely` (ordinary use reaches it), `rare`
(an unusual but plausible trigger), or `contrived` (a trigger no real
user is expected to produce). Judged apart from *Severity*. The summary
lists confirmed findings by likelihood first.

**Refuted** -- Ruling: the claim is wrong, with evidence. The persona must
defend or withdraw it next iteration.

**Unproven** -- Ruling: plausible, but not shown. The persona must defend
it with better evidence or withdraw it.

**Withdrawn** -- Status of a finding its persona gave up after a
*Refuted* or *Unproven* ruling. Closes the finding. A disputed finding
the persona ignored, even after a retry, is also recorded as withdrawn
and marked *dropped*.

**Disputed** -- A `critical` or `warning` finding ruled *Refuted* or
*Unproven* that is not yet *Unresolved*. The verifier report's
`disputed` count is what ends the session when it reaches zero. A
disputed `info` finding is recorded but does not keep the session going.
Persona verdicts never end a session.

**Unresolved** -- Status of a finding the persona and verifier could not
settle: still disputed after the persona defended it twice, or when the
budget ran out. Closes the finding. The session summary shows both
sides; the user decides.

**Unruled** -- Status of a finding the verifier never ruled on because
the session ended early.

**Final status** -- Where a finding ended: *Confirmed*, *Refuted*,
*Unproven*, *Withdrawn*, *Unresolved*, or *Unruled*.

**Session verdict** -- The one-line call at the top of the session
summary, computed from the ledger: `BLOCK` if any confirmed `critical`,
`CHANGES` if any confirmed `warning`, else `APPROVE`. A confirmed
finding whose likelihood is `contrived` does not count. Persona verdicts
do not feed it.

**Outcome** -- How a session ended: `converged` (nothing disputed),
`budget-exhausted`, `aborted` (the verifier failed), or `interrupted`
(the user stopped it).

**Degraded** -- A session in which at least one persona failed in some
iteration and was left out.

**Ledger** -- The record of every finding in a session: ID, persona,
severity, likelihood, the ruling it got in each iteration, and its final
status.
Built by the CLI from report frontmatter, never by a model.

## Internals

Words only contributors say.

**Orchestrator** -- The TS CLI's control loop: spawns processes, writes
reports, and decides whether another iteration runs. Always code, never a
model. The reporter is not the orchestrator.

**Harness** -- A coding-agent program that runs a model with tools. v1
supports a closed set: `claude` (Claude Code), `codex` (Codex), and `pi`.
Config names one per role with the key `harness`.

**Agent command** -- The headless invocation of a harness that the CLI
builds for a role, such as `claude -p` or `codex exec`. The CLI owns the
flags (model, effort, read-only tools); config names only the harness,
model, and effort. Effort maps to `--effort` (claude),
`-c model_reasoning_effort=` (codex), or `--thinking` (pi), and adds no
flag when unset. Reads the prompt from stdin and writes the report to
stdout. See
[ADR-003](adr/ADR-003-independent-harness-processes.md).

**Lens** -- The slice of concerns a persona owns, and the reason personas
stay out of each other's lanes.

**Persona prompt** -- A file in `src/prompts/personas/` that describes one
lens. See [ADR-006](adr/ADR-006-prompt-composition.md).

**Role instructions** -- `src/prompts/{reviewer,verifier,reporter}.md`: the
report format and iteration rules for a role, appended after the persona
prompt.
