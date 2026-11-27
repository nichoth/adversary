# Adversary

This is an
[adversarial review](https://gist.github.com/dollspace-gay/45c95ebfb5a3a3bae84d8bebd662cc25)
tool.

>
> [!NOTE]
> This is for the "review" stage only. It does not fix anything.
>

<details><summary><h2>Contents</h2></summary>

<!-- toc -->

- [Install](#install)
- [Examples](#examples)
- [How It Works](#how-it-works)
- [See Also](#see-also)

<!-- tocstop -->

</details>


## Install

```sh
npm i -D @nichoth/adversary
```

### Setup

Create a `.adversary.jsonc` config file. The config file includes the models
to use for *verifier* and *reviewer* roles.

```sh
npx adversary init
```

## Examples

### Review working tree vs last commit

```sh
npx adverse
```

### Review working tree vs `main` branch

```sh
npx adverse main
```

### Review the given directory only

Review the current working tree of the given directory, compared against
the last commit.

```sh
npx adverse ./src/feature
```

### Review the given directory against the given git reference

Review the given directory in the current working tree vs the same directory
in the given git branch or sha.

```sh
npx adverse ./src/feature main
```

```sh
npx adverse ./src/feature 05c8ef5
```

### Review with the given budget

Iterate for no more than 5 iterations.

```sh
npx adverse --budget 5
```

---

## How It Works

Two roles -- "reviewer" and "verifier". It is recommended to use 2 different
models/providers for each role.

First the reviewer looks for defects in the code, then the verifier checks
the things that the reviewer found. This goes on until it reaches the maximum
budget for the session or until the verifier has no comments.

The CLI creates a directory named like `.scratch/review_01`. Each role then
writes reports in files named like `.scratch/review_01/reviewer.01.md` and
`.scratch/review_01/verifier.01.md`.

One iteration (one round) is a pair of report files -- `reviewer.NN.md` and
`verifier.NN.md`. The iterations are limited by the total budget for the
session, configured either in `.adverse.jsonc` or via CLI. That is, a budget
of `3` would result in `.scratch/review_NN/reviewer.{01..03}.md` and
`.scratch/review_NN/verifier.{01..03}.md`.

The `.md` files written by the reviewer and verifier contain frontmatter
data -- the scope of the review and the budget for the session.
The key `re` references the `.md` file that this is in response to.
So for example the verifier might write a `.md` file with `re: reviewer.01`,
which means that the file is a reponse to the `reviewer.01.md` file.

### First Round -- Reviewer

```yaml
---
# reviewer.01.md
re: null  # <-- first iteration
iteration: 1/3
---
```

### Round Two -- Verifier

```yaml
# verifier.01.md
re: reviewer.01.md  # <-- response to
iteration: 1/3
```


---

## Commands

### `init`

Create initial `.adverse.jsonc` config file.

```sh
npx adverse init
```

### `scope`

The scope for the review. Can be either a 

### `--budget`

The maximum number of review rounds to execute. A default is set in
`.adverse.jsonc` when you do `npx adverse init`.

## Config

Config goes in a mandatory `.adverse.jsonc` file. It is created when you run
`npx adverse init`.

```jsonc
{
    "reviewer": "gpt-6.1-sol",
    "verifier": "claude-opus-5-5"
}
```

## See Also

* [Verification-Driven Development (VDD)](https://gist.github.com/dollspace-gay/45c95ebfb5a3a3bae84d8bebd662cc25)
  (gist.github.com/dollspace-gay/method.md)
* [addyosmani/adverse](https://github.com/addyosmani/adverse) -- Multi-agent
  adversarial code review for any coding agent.
* [bluesky-social/roast](https://github.com/bluesky-social/roast)

