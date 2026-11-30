import { test } from '@substrate-system/tapzero'
import { formatElapsed } from '../src/progress.js'
import { plainLine } from '../src/plain-display.js'

test('formatElapsed uses 45s, 3m 05s, 1h 02m', t => {
    t.equal(formatElapsed(0), '0s', 'zero')
    t.equal(formatElapsed(999), '0s', 'under a second rounds down')
    t.equal(formatElapsed(45_000), '45s', 'seconds')
    t.equal(formatElapsed(59_999), '59s', 'just under a minute')
    t.equal(formatElapsed(60_000), '1m 00s', 'one minute')
    t.equal(formatElapsed(185_000), '3m 05s', 'minutes pad seconds')
    t.equal(formatElapsed(3_599_000), '59m 59s', 'just under an hour')
    t.equal(formatElapsed(3_600_000), '1h 00m', 'one hour')
    t.equal(formatElapsed(3_720_000), '1h 02m', 'hours pad minutes')
    t.equal(formatElapsed(-5), '0s', 'negative clamps to zero')
})

test('plainLine prints tool activity and never a thinking marker', t => {
    t.equal(plainLine({
        kind: 'role-activity',
        role: 'red-team',
        activity: { kind: 'tool', tool: 'grep', arg: '"sessionId" src/' }
    }), 'red-team: grep "sessionId" src/', 'role, tool, argument')
    t.equal(plainLine({
        kind: 'role-activity',
        role: 'auditor',
        activity: { kind: 'tool', tool: 'list' }
    }), 'auditor: list', 'a tool with no argument')
    t.equal(plainLine({
        kind: 'role-activity',
        role: 'verifier',
        activity: { kind: 'tool', tool: 'run', arg: 'echo a\n\tb\u001b[31m' }
    }), 'verifier: run echo a b [31m', 'control characters become spaces')
    t.equal(plainLine({
        kind: 'role-activity',
        role: 'auditor',
        activity: { kind: 'thinking' }
    }), null, 'thinking prints nothing')
})
