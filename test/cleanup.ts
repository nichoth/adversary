import fs from 'node:fs'
import { test } from '@substrate-system/tapzero'
import { allTempDirs, remainingTempDirs } from './helpers/tmp.js'
import { runningCount } from './helpers/run-cli.js'

// Import last: checks that earlier tests left nothing behind.
test('helpers removed every temp directory and child process', t => {
    const dirs = allTempDirs()
    t.ok(dirs.length > 0, 'tests created temp directories')
    t.equal(remainingTempDirs().length, 0, 'none are still tracked')
    t.equal(
        dirs.filter(dir => fs.existsSync(dir)).length,
        0,
        'none exist on disk'
    )
    t.equal(runningCount(), 0, 'no CLI child is running')
})
