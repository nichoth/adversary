<!-- redeye:review from=b877e7eab79e392efb9e704937401cf9f90143c5 to=bb6922b054bc9b47b576e08495ce7ca06f847792 status=fixed -->
## 2026-11-29 13:56 -- review b877e7e..bb6922b -- 2 of 2 fixed
- [x] Terminal init offers codex catalog effort levels without checking them against EFFORTS.codex, so it can write a config that validateConfig rejects
    src/choices.ts:91 and src/init.ts:155 (codexEffortChoices). Suppose a future `codex debug models` lists a level outside the fixed set, such as `minimal` or `none`, in `supported_reasoning_levels`. Interactive init shows it, the user picks it, and init writes `"effort": "minimal"` and exits 0. The next `adversary` run then fails with a ConfigError (`codex` allows only low..ultra). The catalog is a debug interface that the spec calls unstable. Filter catalog levels to EFFORTS.codex, or fall back to the fixed set. Today's catalog (checked with `codex debug models --bundled`) lists only low/medium/high/xhigh/max/ultra, so nothing breaks yet.
- [x] codexCatalog() runs again for each codex role, blocking the terminal with spawnSync each time
    src/init.ts:131 (askRole). A terminal init with codex as reviewer, verifier, and reporter calls `codex debug models` three times. When codex hangs or is slow, each role can freeze the prompt for up to 20s (10s, then 10s for `--bundled`) with no feedback, and the fallback warning prints three times. Fetch the catalog once per init and reuse it.

### Fix
- attempts: 1 of 4
- effort: medium
- agent exit code: 0
- result: merged

# Notes

## Finding 1: codex catalog effort levels not checked against EFFORTS.codex
- Done. `codexEffortChoices` (src/choices.ts) filters catalog levels to
  EFFORTS.codex; if none remain, it uses the fixed set.
- Test: test/choices.ts "codex effort choices drop catalog levels config
  would reject".
- The default label still shows `default_reasoning_level` as given; it
  writes no effort key, so it cannot produce an invalid config.

## Finding 2: codexCatalog() runs once per codex role
- Done. `lazy(load)` in src/choices.ts caches the first result (even an
  empty one). `init` builds `lazy(codexCatalog)` once and passes the
  getter to every `askRole`, so `codex debug models` runs at most once
  per init and the fallback warning prints at most once.
- Tests: test/choices.ts "a lazy value loads once..." and "a lazy value
  that loaded nothing is not loaded again".
- Not tested end to end: the terminal path needs a TTY and the spec
  rules out testing the live codex call; piped init never calls codex.
---
