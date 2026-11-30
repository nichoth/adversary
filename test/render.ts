import { test } from '@substrate-system/tapzero'
import {
    initialState,
    reduce,
    type DisplayState
} from '../src/display-state.js'
import { renderBlock } from '../src/terminal-display.js'
import type { ProgressEvent, RoleLabel } from '../src/progress.js'

const PLAIN = { columns: 80, rows: 24, color: false }

/** Fold `[at, event]` pairs into a state. */
function play (
    events:[number, ProgressEvent][],
    from = initialState()
):DisplayState {
    return events.reduce((s, [at, e]) => reduce(s, e, at), from)
}

function start (role:RoleLabel, retry = false):ProgressEvent {
    return { kind: 'role-start', role, harness: 'codex', model: 'm', retry }
}

const SESSION:ProgressEvent = {
    kind: 'session-start',
    budget: 3,
    files: 3,
    mode: 'diff',
    input: 'inline',
}

function iteration (n:number):ProgressEvent {
    return { kind: 'iteration-start', iteration: n, budget: 3 }
}

/** A whole iteration where everyone succeeds, starting at `at`. */
function fullIteration (n:number, at:number):[number, ProgressEvent][] {
    return [
        [at, iteration(n)],
        ...(['auditor', 'red-team', 'pragmatist'] as RoleLabel[])
            .flatMap((p):[number, ProgressEvent][] => [
                [at, start(p)],
                [at + 1000, {
                    kind: 'role-finish',
                    role: p,
                    elapsedMs: 1000,
                    result: '1 finding',
                }],
            ]),
        [at + 1000, start('verifier')],
        [at + 2000, {
            kind: 'role-finish',
            role: 'verifier',
            elapsedMs: 1000,
            result: '1 confirmed, 0 refuted, 0 unproven',
        }],
        [at + 2000, {
            kind: 'verifier-tally',
            confirmed: 1,
            refuted: 0,
            unproven: 0,
        }],
    ]
}

/** Iteration 2 of 3 in progress, one row in each interesting state. */
function midIteration ():DisplayState {
    return play([
        [0, SESSION],
        ...fullIteration(1, 0),
        [10_000, iteration(2)],
        [10_000, start('auditor')],
        [10_000, start('red-team')],
        [10_000, start('pragmatist')],
        [20_000, {
            kind: 'role-activity',
            role: 'auditor',
            activity: { kind: 'tool', tool: 'read', arg: 'src/upload.ts' },
        }],
        [30_000, {
            kind: 'role-retry',
            role: 'red-team',
            error: 'bad yaml',
        }],
        [30_000, start('red-team', true)],
        [40_000, {
            kind: 'role-activity',
            role: 'red-team',
            activity: { kind: 'thinking' },
        }],
        [60_000, {
            kind: 'role-failure',
            role: 'pragmatist',
            elapsedMs: 50_000,
            error: 'timed out',
        }],
    ])
}

test('renderer: exact lines for a mid-iteration state', t => {
    const lines = renderBlock(midIteration(), 140_000, PLAIN)
    t.deepEqual(lines, [
        'iteration 2/3 ● ● ○',
        '● auditor    2m 10s read src/upload.ts',
        '● red-team   2m 10s (retry) thinking',
        '● pragmatist 50s    timed out',
        '○ verifier',
    ], 'header and rows')
})

test('renderer: a finished row shows its frozen elapsed and result', t => {
    const s = reduce(midIteration(), {
        kind: 'role-finish',
        role: 'auditor',
        elapsedMs: 70_000,
        result: '3 findings',
    }, 80_000)
    const lines = renderBlock(s, 500_000, PLAIN)
    t.equal(lines[1], '● auditor    1m 10s 3 findings', 'auditor row')
})

test('renderer: a narrow terminal clips every line to its width', t => {
    const columns = 16
    const lines = renderBlock(midIteration(), 140_000,
        { ...PLAIN, columns })
    t.ok(lines.every(l => [...l].length <= columns), 'no line too wide')
    t.deepEqual(lines, [
        'iteration 2/3 ●…',
        '● auditor    2m…',
        '● red-team   2m…',
        '● pragmatist 50…',
        '○ verifier',
    ], 'clipped lines')
})

test('renderer: a short terminal keeps the block above the cursor', t => {
    const lines = renderBlock(midIteration(), 140_000, { ...PLAIN, rows: 3 })
    t.deepEqual(lines, [
        'iteration 2/3 ● ● ○',
        '● auditor    2m 10s read src/upload.ts',
    ], 'header and as many rows as fit')
})

test('renderer: with colour on, each status maps to its dot', t => {
    const lines = renderBlock(midIteration(), 140_000,
        { ...PLAIN, color: true })
    const yellow = '\x1b[33m●\x1b[39m'
    const green = '\x1b[32m●\x1b[39m'
    const red = '\x1b[31m●\x1b[39m'
    t.equal(lines[0], `iteration 2/3 ${green} ${yellow} ○`,
        'budget dots: done green, running yellow, not started empty')
    t.ok(lines[1].startsWith(yellow + ' auditor'), 'running row yellow')
    t.ok(lines[3].startsWith(red + ' pragmatist'), 'failed row red')
    t.equal(lines[4], '○ verifier', 'empty row uncoloured')
})

const CONVERGED_AT_2:ProgressEvent = {
    kind: 'loop-end',
    outcome: 'converged',
    iteration: 2,
    budget: 3,
    unresolved: 0,
}

test('renderer: the reporter row renders only after the loop ends', t => {
    const looping = play([
        [0, SESSION],
        ...fullIteration(1, 0),
        ...fullIteration(2, 10_000),
    ])
    const during = renderBlock(looping, 20_000, PLAIN)
    t.ok(!during.some(l => l.includes('reporter')),
        'no reporter line during the loop')
    const ended = play([
        [20_000, CONVERGED_AT_2],
        [20_000, start('reporter')],
    ], looping)
    const lines = renderBlock(ended, 25_000, PLAIN)
    t.equal(lines[lines.length - 1],
        '● reporter   5s', 'reporter line last once the loop ends')
})

test('renderer: converged at 2 of 3 shows two green dots, one empty', t => {
    const s = play([
        [0, SESSION],
        ...fullIteration(1, 0),
        ...fullIteration(2, 10_000),
        [20_000, CONVERGED_AT_2],
    ])
    const green = '\x1b[32m●\x1b[39m'
    t.equal(renderBlock(s, 20_000, { ...PLAIN, color: true })[0],
        `iteration 2/3 ${green} ${green} ○`, 'header')
})

test('renderer: an interrupted row shows red with its reason', t => {
    const s = reduce(midIteration(), { kind: 'interrupt' }, 100_000)
    t.equal(renderBlock(s, 200_000, PLAIN)[1],
        '● auditor    1m 30s interrupted', 'auditor row')
    const red = '\x1b[31m●\x1b[39m'
    t.equal(renderBlock(s, 200_000, { ...PLAIN, color: true })[0],
        `iteration 2/3 \x1b[32m●\x1b[39m ${red} ○`, 'running dot red')
})

test('renderer: a multi-line failure or activity stays on one line', t => {
    const s = play([
        [60_000, {
            kind: 'role-failure',
            role: 'pragmatist',
            elapsedMs: 50_000,
            error: 'frontmatter does not parse: missed comma at line 2,' +
                ' column 1:\n    b: 2\n    ^',
        }],
        [70_000, {
            kind: 'role-activity',
            role: 'auditor',
            activity: { kind: 'tool', tool: 'grep', arg: 'a\n\tb' },
        }],
    ], midIteration())
    const lines = renderBlock(s, 140_000, { ...PLAIN, columns: 200 })
    t.ok(lines.every(l => !/[\u0000-\u001f]/.test(l)),
        'no control characters in any line')
    t.equal(lines[1], '● auditor    2m 10s grep a b', 'activity row')
    t.equal(lines[3], '● pragmatist 50s    frontmatter does not parse: ' +
        'missed comma at line 2, column 1: b: 2 ^', 'failure row')
})
