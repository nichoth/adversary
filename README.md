# Adversary

This is an
[adversarial review](https://gist.github.com/dollspace-gay/45c95ebfb5a3a3bae84d8bebd662cc25)
tool. It runs a loop of two steps:

1. *review* -- three [personas](#personas) review the code in parallel.
   Each one is its own headless harness process, and each produces a
   report of the things it found.
2. *verify* -- a verifier checks every finding. The verifier should be a
   different model/provider.

The CLI keeps a ledger of findings and repeats the loop until nothing is
disputed or the [budget](#setup) runs out. Then a reporter writes a short
Overview for the session summary.

>
> [!NOTE]
> This is for finding flaws only. It does not fix anything.
>

<details><summary><h2>Contents</h2></summary>

<!-- toc -->

- [Install](#install)
  * [Setup](#setup)
- [Start](#start)
  * [Review process](#review-process)
  * [Verification process](#verification-process)
- [Skills](#skills)
- [Examples](#examples)
  * [Review uncommitted changes](#review-uncommitted-changes)
  * [Review changes since `main`](#review-changes-since-main)
  * [Review the given directory only](#review-the-given-directory-only)
  * [Review the given directory against the given git reference](#review-the-given-directory-against-the-given-git-reference)
  * [Review every file](#review-every-file)
  * [Review with the given budget](#review-with-the-given-budget)
  * [Verifier rulings](#verifier-rulings)
- [How It Works](#how-it-works)
  * [Scope](#scope)
  * [Personas](#personas)
  * [Iterations](#iterations)
  * [Files](#files)
  * [Output](#output)
- [Commands](#commands)
  * [`adversary init`](#adversary-init)
  * [`adversary` options](#adversary-options)
- [Config](#config)
- [Design Docs](#design-docs)
- [See Also](#see-also)

<!-- tocstop -->

</details>


## Install

```sh
npm i -D @nichoth/adversary
```

### Setup

Call `init`, which will create a `.adversary.jsonc` config file.
The config file names the harness and model for each role, and sets
a default budget of `3`.

```sh
npx adversary init
```

## Start

Review your uncommitted changes (staged, unstaged, and untracked files)

```sh
npx adversary
```

If there are no uncommitted changes, it reviews every file instead. Pass
[`--full`](#--full) to review every file either way. See [Scope](#scope).

This will start a loop of *review* then *verify*.

The CLI is the "orchestrator" in the sense that it handles passing messages
between the two harnesses/models and writing the correct markdown files. That
is a totally mechanical process, no intelligence needed.

### Review process

The CLI starts **three [persona processes](#personas) in parallel** -- the
[auditor](src/prompts/personas/auditor.md), the
[red team](src/prompts/personas/red-team.md), and the
[pragmatist](src/prompts/personas/pragmatist.md). Each is a separate
headless process of the configured harness, not a subagent.

The CLI writes each persona's final message to a report file, then
writes an index of the iteration's findings itself. No model combines
the reports.

### Verification process

The verifier should be a different model/provider from the reviewer.
The verifier is created with the [`verifier` prompt](./src/prompts/verifier.md).

The verifier is one more headless process. It rules on each open finding,
and the CLI writes its report and updates the ledger. See
[Verifier rulings](#verifier-rulings) for examples.



---

## Skills

The package ships agent skills in `dist/skills/`. They are separate
from the CLI.  Each one sets `disable-model-invocation: true`,
so must be called by name.

| Skill | What it does |
|-------|--------------|
| `adversary` | Puts the agent in a zero-trust review mode for the current conversation. |
| `loop` | A review loop run inside the agent: one reviewer subagent, up to 3 rounds (5 for security or data-loss issues), and a ledger of findings. Forked from [tstack's `sol-loop`](https://github.com/t3dotgg/tstack/blob/11e37a74d0a6868c121cd0910ab2b3bd9873b92a/skills/sol-loop/SKILL.md). |
| `orchestrator` | Three persona subagents review in two rounds, then a deterministic Node script synthesizes the report. Forked from addyosmani/adverse; its helper scripts (Node 20+, no dependencies) install with the skill. |


Install them with [the skills](https://github.com/vercel-labs/skills) tool:

```sh
npx skills add nichoth/adversary --skill adversary
```

```sh
npx skills add nichoth/adversary --skill loop
```

```sh
npx skills add nichoth/adversary --skill orchestrator
```

Use `--list` to see every skill in the repo, or leave off `--skill` to
choose from a prompt.


## Examples

### Review uncommitted changes

```sh
npx adversary
```

### Review changes since `main`

```sh
npx adversary main
```

### Review the given directory only

Review uncommitted changes in the given directory.

```sh
npx adversary ./src/feature
```

### Review the given directory against the given git reference

Review the given directory in the current working tree vs the same directory
in the given git branch or sha.

```sh
npx adversary ./src/feature main
```

```sh
npx adversary ./src/feature 05c8ef5
```

### Review every file

Review every file as it is now, changed or not. Takes an optional scope,
but no ref.

```sh
npx adversary --full
```

```sh
npx adversary --full ./src/feature
```

### Review with the given budget

Run no more than 5 iterations.

```sh
npx adversary --budget 5
```

### Verifier rulings

The verifier gives every open finding one ruling: `confirmed`,
`refuted`, or `unproven`. Each example below follows one finding, as if
it were the only one in the session. The reports are shortened to the
keys and sections that matter here. See [Iterations](#iterations) for
the rules.

There is no separate command to verify. Every run does it: each
iteration is a review, then a verification.

```sh
npx adversary
```

The verifier's report for each iteration is written to the session
directory, for example `.scratch/review_01/verifier_01.md`.

#### Confirmed

The auditor files a `warning` in iteration 1.

```md
---
# reviewer_01/auditor.md
findings:
  - id: AUD-01
    severity: warning
    title: Off-by-one in page count
    file: src/page.ts
    line: 42
---

## AUD-01: Off-by-one in page count

`pageCount` divides with `Math.floor(total / size)`, so 21 items at 10
per page give 2 pages, and the last item is never shown.

**Fix:** Use `Math.ceil`.
```

The verifier reads the code and agrees. It raises the severity and sets
a likelihood.

```md
---
# verifier_01.md
rulings:
  AUD-01: { ruling: confirmed, severity: critical, likelihood: likely }
disputed: 0
---

## AUD-01

`src/page.ts:42` returns `Math.floor(total / size)`. With `total = 21`
and `size = 10` that is 2, and `src/list.ts:17` renders pages 1 to 2
only. Any user whose list length is not a multiple of the page size
loses the last page.
```

`AUD-01` is closed as `confirmed`. The verifier's severity is the one
that counts, so the session verdict is `BLOCK`. Nothing is disputed, so
the loop ends after one iteration.

#### Refuted, then withdrawn

The pragmatist files a `warning`.

```md
## PRA-01: Config read errors are swallowed

`loadConfig` at `src/config.ts:18` catches every error and returns the
defaults, so a config file with a syntax error is ignored silently.
```

The verifier cites the code that contradicts the claim.

```md
---
# verifier_01.md
rulings:
  PRA-01: { ruling: refuted }
disputed: 1
---

## PRA-01

The `catch` at `src/config.ts:18` returns the defaults only when
`err.code === 'ENOENT'`. Line 21 rethrows everything else, including a
parse error.
```

`disputed: 1` keeps the loop going. In iteration 2 the pragmatist sees
the ruling and must defend the finding or withdraw it. The ruling is
right, so it withdraws.

```md
---
# reviewer_02/pragmatist.md
findings: []
defended: []
withdrawn: [PRA-01]
---
```

`PRA-01` is closed as `withdrawn`. The verifier has nothing to rule on
in iteration 2, so it reports `disputed: 0` and the loop ends. The
summary lists the finding in its *Not confirmed* table.

#### Unproven, then defended

The red team files a `warning`.

```md
## RED-01: Export name can escape the export directory

`exportFile` at `src/export.ts:30` joins `name` into the output path
without checking it.
```

The verifier finds the claim plausible, but the report does not show
it.

```md
---
# verifier_01.md
rulings:
  RED-01: { ruling: unproven }
disputed: 1
---

## RED-01

`src/export.ts:30` does join `name` into the path unchecked. The report
does not show a caller that passes a `name` it does not control.
```

In iteration 2 the red team defends the finding. A defense needs new
evidence that answers the ruling; repeating the claim is not a defense.

```md
---
# reviewer_02/red-team.md
findings: []
defended: [RED-01]
withdrawn: []
---

## RED-01: Export name can escape the export directory

`src/routes.ts:55` passes `req.query.name` straight to `exportFile`.
Nothing between the two validates it, so `?name=../../tmp/x` writes
outside the export directory.
```

The verifier is given its previous ruling, and rules again on the new
evidence.

```md
---
# verifier_02.md
rulings:
  RED-01: { ruling: confirmed, likelihood: rare }
disputed: 0
---

## RED-01

The query value at `src/routes.ts:55` reaches `path.join` at
`src/export.ts:30` unchanged. Any client that can call the export route
triggers it by sending a name that contains `../`.
```

`RED-01` is closed as `confirmed`. The ruling has no `severity` key, so
the red team's `warning` stands and the session verdict is `CHANGES`.

#### Unresolved

A persona may defend a finding twice. If the verifier still does not
confirm it, the finding is closed as `unresolved`. With a budget of 5:

| Iteration | Red team | Verifier ruling | `disputed` |
|-----------|----------|-----------------|------------|
| 1 | files `RED-02` as a `warning` | `unproven` | `1` |
| 2 | defends `RED-02` | `unproven` | `1` |
| 3 | defends `RED-02` again | `refuted` | `0` |

After iteration 3, `RED-02` is `unresolved` and no longer disputed, so
the loop ends with two iterations of the budget unused. The summary's
*Unresolved* section shows both sides: the red team's last defense and
the verifier's last ruling. An unresolved finding does not count toward
the session verdict.

The budget can close a dispute sooner. With a budget of 2, `RED-02` is
closed as `unresolved` after the ruling in iteration 2.

#### Confirmed, but contrived

The auditor files `AUD-02` as a `warning`. The verifier confirms it,
but judges that no real use of the code will reach it.

```md
---
# verifier_01.md
rulings:
  AUD-02: { ruling: confirmed, likelihood: contrived }
disputed: 0
---

## AUD-02

`src/page.ts:58` computes `page * size`, which loses precision once the
product passes `Number.MAX_SAFE_INTEGER`. The only caller,
`src/list.ts:17`, clamps `page` to the page count, so reaching it needs
a list of more than 9e15 items. No real user is expected to have one.
```

`AUD-02` is closed as `confirmed`, and the summary lists it under
*Confirmed*, after the `likely` and `rare` findings. It does not count
toward the session verdict, so the summary starts with:

```
APPROVE -- converged in 1/3 iterations -- confirmed: 0 critical, 1 warning, 0
info -- likelihood: 0 likely, 0 rare, 1 contrived
```

---

## How It Works

There are three roles:

* **reviewer** -- looks for defects in the code.
* **verifier** -- checks each thing the reviewer found.
* **reporter** -- writes the short *Overview* at the top of the session
  summary, once per session. Uses the verifier's harness and model unless
  you configure it separately.


>
> [!TIP]
> Use a different model, ideally from a different provider, for the reviewer
> and the verifier.
>


The `reviewer` and `verifier` work in a loop. The loop ends when the
verifier disputes nothing (`disputed: 0`), or when the budget runs out.

After the loop, the `reporter` writes the Overview.


### Scope

By default, the review covers the change from the base to your working
tree: staged, unstaged, and untracked files that are not ignored. This is
*diff mode*. The base is `HEAD`, or the ref you pass.

With [`--full`](#--full), or when that diff is empty, the CLI uses *full
mode*: it reviews every tracked and untracked non-ignored file in the
scope, minus binary files, lockfiles, minified files, and empty files. It
says so in one line on stderr. If full mode finds nothing to review, the
CLI exits 2.

The output directory (`outDir`) is always excluded from the review.

If the input is larger than `maxChars`, agents get a file list (and a
diff stat in diff mode) instead of the file contents, and read the files
with their own tools.

### Personas

**The reviewer runs as three personas in parallel**. Each one looks at the
code through a lens and leaves the others' concerns alone.

| Persona | Lens | Finding IDs |
|---------|------|-------------|
| auditor | correctness: logic, edge cases, resource handling | `AUD-01`, ... |
| red-team | security: injection, auth, secrets, trust boundaries | `RED-01`, ... |
| pragmatist | maintainability: complexity, error handling, test gaps | `PRA-01`, ... |

The persona prompts are in [`src/prompts/personas/`](./src/prompts/personas/).

Each persona is a separate process, not a subagent: the CLI starts its own
headless process of the configured harness for each one (for example
`claude -p` or `codex exec`) and writes the process's output to a file.
Agents can read your repository but never write to it. Any command a
harness can run happens inside that harness's read-only sandbox.

### Iterations

One *iteration* is a reviewer pass followed by a verifier pass:

1. The three personas review the code in parallel. Each writes a report.
2. The CLI writes a review index for the iteration.
3. The verifier reads the reports and rules on every open finding:
   `confirmed`, `refuted`, or `unproven`. When it confirms a finding, it
   may change its severity, and it sets a likelihood: `likely`, `rare`,
   or `contrived`.

A `critical` or `warning` finding ruled `refuted` or `unproven` is
*disputed*. In the next iteration, each persona sees the verifier's
rulings on its own disputed findings. It must defend or withdraw each
one, and it can add new findings. An `info` finding ruled `refuted` or
`unproven` is recorded, but it is not sent back and does not keep the
loop going.

A finding still disputed after two defenses, or when the budget runs out,
is closed as `unresolved`, and the summary shows both sides.

`confirmed` means a finding is true. Its likelihood says whether real
use of the code will reach it: `likely` in ordinary use, `rare` for an
unusual but plausible trigger, and `contrived` for one no real user is
expected to produce. The summary lists confirmed findings by likelihood,
then severity.

The session verdict is `BLOCK` if any confirmed finding is `critical`,
`CHANGES` if any is a `warning`, and `APPROVE` otherwise. A `contrived`
finding is listed but does not count toward the verdict.

### Files

Each run of the CLI is a *session*, written to the next free
`.scratch/review_NN/` directory. A budget of `3` could produce:

```
.scratch/review_01/
  reviewer_01/
    auditor.md
    red-team.md
    pragmatist.md
    README.md        reviewer index, generated by the CLI
  verifier_01.md
  reviewer_02/
    ...
  verifier_02.md
  reviewer_03/
    ...
  verifier_03.md
  ledger.json        every finding and its rulings
  README.md          session summary: verdict and every finding
  debug/             only with --debug
```

The session `README.md` is the file to read. It has the session verdict,
the reporter's Overview, every confirmed finding with its evidence, both
sides of each unresolved finding, and a table of everything else.

Every report has frontmatter with the scope of the review, the mode, the
iteration, and the budget. The key `re` names the file that the report
responds to, relative to the session directory.

#### Persona report, first iteration

```yaml
---
# reviewer_01/auditor.md
persona: auditor
iteration: 1
budget: 3
re: null  # <-- first iteration
scope: .
mode: diff
verdict: conditional
findings:
  - id: AUD-01
    severity: warning
    title: Off-by-one in page count
    file: src/page.ts
    line: 42
---
```

#### Verifier report

```yaml
---
# verifier_01.md
iteration: 1
budget: 3
re: reviewer_01/README.md  # <-- response to
scope: .
mode: diff
rulings:
  AUD-01: { ruling: confirmed, severity: critical, likelihood: likely }
  RED-01: { ruling: unproven }
disputed: 1
---
```

#### Persona report, second iteration

```yaml
---
# reviewer_02/red-team.md
persona: red-team
iteration: 2
budget: 3
re: verifier_01.md
scope: .
mode: diff
verdict: conditional
findings: []
defended: [RED-01]
withdrawn: []
---
```

### Output

On stdout, the CLI prints only the absolute path of the session
`README.md`, whenever a session was created, whatever the exit code.
Progress and errors go to stderr.

On a terminal, a live status block is pinned to the bottom of the
screen, with the progress log printed above it. The block's header
reads `iteration N/M` (M is the budget) and has one dot per budget
iteration. Below it is one row per role (`auditor`, `red-team`,
`pragmatist`, `verifier`, and `reporter` once the loop ends), each
with its dot, elapsed time, and what the agent is doing now, or its
result once finished. A dot is empty when not started, yellow while
running, green when complete, and red when failed. When the session
ends, the block is left in the scrollback, followed by the outcome
line. Set `NO_COLOR` to drop the colours; the filled and empty dot
shapes stay.

When stderr is not a terminal (a pipe, CI), the same log is printed as
plain lines, plus a `still running` line after 30 seconds of silence.

| Exit code | Meaning |
|-----------|---------|
| `0` | the session completed, with any verdict |
| `1` | setup error, all three personas failed, or the verifier failed |
| `2` | nothing to review |
| `130` | interrupted with Ctrl-C |

On Ctrl-C, the CLI stops every agent process and still writes the session
summary.

---

## Commands

Main command is `npx adversary`.

```
adversary [scope] [ref] [--budget N] [--debug] [--quiet]
adversary --full [scope] [--budget N] [--debug] [--quiet]
adversary init [--force]
```

### `adversary init`

Create the `.adversary.jsonc` config file. It asks for the harness,
model, and effort for each role, an optional separate reporter, and the
budget. On a terminal, the `claude` harness offers a list of full
Claude model IDs, and the `codex` harness offers the models the
installed codex lists (from `codex debug models`, or the catalog
bundled with codex if that fails). Pick "Other" to type a model name;
if codex gives no list, `init` warns and asks for the name. The effort
is a list whose first choice, "default", leaves the harness default
(no `effort` key; see [Config](#config)). For a codex model from the
list, the effort choices are that model's own levels. It warns if the
reviewer and verifier use the same model.

With piped stdin, give one answer per line: for each role, the harness
number, the model, and the effort (empty for default).

```sh
npx adversary init
```

It will not overwrite an existing config unless you pass `--force`.

```sh
npx adversary init --force
```

### `adversary` options

#### `[scope] [ref]`

The scope for the review. Both arguments are optional.

* `scope` -- a path to review. Default is the whole repository.
* `ref` -- a git branch or sha to compare against. Default is `HEAD`.
  A branch is compared from its merge base with `HEAD`. A sha is used as
  given.

With one argument, an existing path is the scope, and otherwise a git
revision is the ref. If a name is both a path and a revision, the CLI
exits with an error; write `./<name>` to mean the path. If it is neither,
the CLI exits with an error. With two arguments, the first is the scope
and the second is the ref.

#### `--full`

Review every file under the scope as it is now, not the diff. This is
[full mode](#scope), which the CLI also uses when the diff is empty. It
takes an optional scope and no ref: a ref, or a single argument that is
not an existing path, exits with an error.

#### `--budget`

The maximum number of iterations to run, an integer of at least 1.
Overrides `budget` in `.adversary.jsonc`.

#### `--debug`

Also write every composed prompt and each process's raw stdout and
stderr to `debug/` in the session directory.

#### `--quiet`

Print terse progress on stderr, with no live status block even on a
terminal: milestone lines (each iteration, each
role's start and finish, the verifier's tally, the outcome), warnings,
and errors. Activity lines and the `still running` heartbeat are
dropped. stdout is unchanged: it carries only the summary path.

## Config

Config goes in a mandatory `.adversary.jsonc` file in the root of the
repository. It is created when you run `npx adversary init`.

```jsonc
{
    "budget": 3,
    "outDir": ".scratch",
    "timeout": 600,
    "maxChars": 250000,
    "maxFindings": 10,
    "reviewer": { "harness": "codex", "model": "gpt-6.1-sol" },
    "verifier": { "harness": "claude", "model": "claude-opus-5-5" }
    // "reporter" is optional. It defaults to the "verifier" settings.
}
```

| Key | Default | Meaning |
|-----|---------|---------|
| `budget` | `3` | maximum iterations per session |
| `outDir` | `.scratch` | where sessions are written; never reviewed |
| `timeout` | `600` | seconds each agent process may run |
| `maxChars` | `250000` | above this input size, agents get a file list instead |
| `maxFindings` | `10` | new findings per persona per iteration |
| `reviewer` | required | `{ harness, model, effort? }` for the three personas |
| `verifier` | required | `{ harness, model, effort? }` for the verifier |
| `reporter` | `verifier` | `{ harness, model, effort? }` for the Overview |

`harness` is one of `claude`, `codex`, or `pi`. Each harness binary must
be in your `PATH`.

`effort` is optional: the reasoning level for that role. Without it, the
harness uses the model's default. The accepted values depend on the
harness:

| Harness | `effort` values | Passed as |
|---------|-----------------|-----------|
| `claude` | `low`, `medium`, `high`, `xhigh`, `max` | `--effort <level>` |
| `codex` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | `-c model_reasoning_effort=<level>` |
| `pi` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | `--thinking <level>` |

Any other value is a config error. A model may support only some of its
harness's levels; the harness reports that when it runs. Because codex
ignores your user config (see below), its `model_reasoning_effort` from
`~/.codex/config.toml` does not apply; set `effort` here instead.

```jsonc
"reviewer": { "harness": "codex", "model": "gpt-6.1-sol", "effort": "high" }
```

Every agent runs with your harness's own setup kept out as far as the
harness allows: no MCP servers, no session history, and read-only tools.
Project context files such as `CLAUDE.md` and `AGENTS.md` are still read.
`codex` runs with your user config ignored (this is the only reliable way
to keep user MCP servers out), so custom providers in your codex
`config.toml` are not used.

## Design Docs

* [Architecture decision records](./docs/adr/INDEX.md)
* [Glossary](./docs/GLOSSARY.md)

## See Also

* [Verification-Driven Development (VDD)](https://gist.github.com/dollspace-gay/45c95ebfb5a3a3bae84d8bebd662cc25)
  (`gist.github.com/dollspace-gay/method.md`)
* [addyosmani/adverse](https://github.com/addyosmani/adverse) -- Multi-agent
  adversarial code review for any coding agent.
* [bluesky-social/roast](https://github.com/bluesky-social/roast)
* [tstack/sol-loop](https://github.com/t3dotgg/tstack/blob/11e37a74d0a6868c121cd0910ab2b3bd9873b92a/skills/sol-loop/SKILL.md)
