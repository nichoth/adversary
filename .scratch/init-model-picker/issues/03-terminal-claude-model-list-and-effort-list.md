# 03: Terminal model list for claude, and effort list on a terminal

**What to build:** On a terminal, choosing the `claude` harness in
`adversary init` shows a `select` list of full Claude model IDs
(`claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`,
`claude-haiku-5-5`) with "Other" last; "Other" opens the existing
free-text model prompt with its current validation. When the
verifier's harness equals the reviewer's, the verifier's list starts
with the cursor on the first model that is not the reviewer's model
(the same-model warning stays). After the model, every role on every
harness gets an effort `select` whose first choice is "default"
(writes no `effort` key, cursor starts there), followed by that
harness's fixed set. Codex and pi keep the free-text model prompt in
this ticket; codex uses its fixed effort set until 04. Piped mode is
unchanged. See `.scratch/init-model-picker/spec.md` (Model list for
claude, List items, Interaction, Verifier default, Effort prompt,
Module shape).

**Blocked by:** 02

**Touches:** the constants module from 01 (add the claude model ID
list), new pure choice-builder functions (model choices for claude,
effort choices for a harness and model), `src/init.ts` (`askRole`,
`terminalAsk`, `init`), a new unit test file imported from
`test/index.ts` before `cleanup.js`

**Status:** done

Building choices is pure and separate from prompting. Terminal
rendering and arrow-key handling are not tested.

- [x] The claude model choices' values are exactly the four model IDs
      in order, followed by an "Other" choice last
- [x] Given the reviewer's model, the verifier's starting choice is the
      first model that is not the reviewer's model
- [x] Effort choices for any harness have "default" first, and
      choosing it yields no effort value
- [x] Effort choices after "default" are the fixed set for claude and
      for pi, and for codex when the model's levels are unknown
- [x] Piped `init` behaves as after 02 (existing tests still pass)
