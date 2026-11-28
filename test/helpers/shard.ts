import { GLOBAL_TEST_RUNNER, type Test } from '@substrate-system/tapzero'

/** `i/n`: run every n-th test, starting at index i. */
export const SHARD_ENV = 'TEST_SHARD'

/**
 * Prefix of the TAP comment lines a shard adds for `test/parallel.ts`:
 * `#@ total <n>` once, then `#@ <index>` before each test, where index
 * is the test's position in the unsharded list, and `#@ end` before
 * the last test (`cleanup.ts`), which every shard runs.
 */
export const TAG = '#@ '

/**
 * Keep this process's share of the registered tests when TEST_SHARD is
 * set. Call it after every test file is imported. The runner starts on
 * a timer, so the end of `test/index.ts` is early enough.
 */
export function shardTests (spec = process.env[SHARD_ENV]):void {
    if (!spec) return
    const m = /^(\d+)\/(\d+)$/.exec(spec)
    if (!m || Number(m[1]) >= Number(m[2])) {
        throw new Error(`invalid ${SHARD_ENV}: ${spec}`)
    }
    const index = Number(m[1])
    const count = Number(m[2])

    const runner = GLOBAL_TEST_RUNNER
    const only = runner.onlyTests.length > 0
    const all = only ? runner.onlyTests : runner.tests
    // cleanup.ts checks its own process, so every shard runs it
    const last = only ? [] : all.slice(-1)
    const rest = only ? all : all.slice(0, -1)

    runner.report(`${TAG}total ${rest.length}`)
    const kept = rest.flatMap((t, k) => {
        return k % count === index ? [tag(t, String(k))] : []
    })
    const assigned = kept.concat(last.map(t => tag(t, 'end')))
    if (only) {
        runner.onlyTests = assigned
    } else {
        runner.tests = assigned
    }
}

function tag (t:Test, label:string):Test {
    const run = t.run.bind(t)
    t.run = () => {
        GLOBAL_TEST_RUNNER.report(TAG + label)
        return run()
    }
    return t
}
