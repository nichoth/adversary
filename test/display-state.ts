import { test } from '@substrate-system/tapzero'
import {
    heartbeatLine,
    initialState,
    reduce,
    type DisplayState
} from '../src/display-state.js'
import type { ProgressEvent, RoleLabel } from '../src/progress.js'

const PERSONAS:RoleLabel[] = ['auditor', 'red-team', 'pragmatist']

/** Fold events into a state, one second apart. */
function play (events:ProgressEvent[], from = initialState()):DisplayState {
    return events.reduce((s, e, i) => reduce(s, e, i * 1000), from)
}

function start (role:RoleLabel, retry = false):ProgressEvent {
    return {
        kind: 'role-start',
        role,
        harness: 'codex',
        model: 'm',
        retry,
    }
}

function finish (role:RoleLabel, result = '1 finding'):ProgressEvent {
    return { kind: 'role-finish', role, elapsedMs: 1000, result }
}

function fail (role:RoleLabel):ProgressEvent {
    return { kind: 'role-failure', role, elapsedMs: 1000, error: 'boom' }
}

function sessionStart (budget:number):ProgressEvent {
    return {
        kind: 'session-start',
        budget,
        files: 3,
        mode: 'diff',
        input: 'inline',
    }
}

/** One iteration where every persona and the verifier succeed. */
function iteration (n:number, budget:number):ProgressEvent[] {
    return [
        { kind: 'iteration-start', iteration: n, budget },
        ...PERSONAS.map(p => start(p)),
        ...PERSONAS.map(p => finish(p)),
        start('verifier'),
        finish('verifier', '1 confirmed, 0 refuted, 0 unproven'),
        { kind: 'verifier-tally', confirmed: 1, refuted: 0, unproven: 0 },
    ]
}

function statuses (s:DisplayState):Record<string, string> {
    return Object.fromEntries(s.rows.map(r => [r.role, r.status]))
}

test('converged at iteration 2 of 3: two green dots, one empty', t => {
    const s = play([
        sessionStart(3),
        ...iteration(1, 3),
        ...iteration(2, 3),
        {
            kind: 'loop-end',
            outcome: 'converged',
            iteration: 2,
            budget: 3,
            unresolved: 0,
        },
    ])
    t.equal(s.iteration, 2, 'on iteration 2')
    t.deepEqual(s.dots, ['done', 'done', 'empty'], 'dots')
})

test('budget exhausted: every budget dot green', t => {
    const s = play([
        sessionStart(2),
        ...iteration(1, 2),
        ...iteration(2, 2),
        {
            kind: 'loop-end',
            outcome: 'budget-exhausted',
            iteration: 2,
            budget: 2,
            unresolved: 1,
        },
    ])
    t.deepEqual(s.dots, ['done', 'done'], 'dots')
})

test('a persona failure turns its row red, the iteration stays green', t => {
    const s = play([
        sessionStart(1),
        { kind: 'iteration-start', iteration: 1, budget: 1 },
        ...PERSONAS.map(p => start(p)),
        finish('auditor'),
        finish('red-team'),
        fail('pragmatist'),
        start('verifier'),
        finish('verifier', '1 confirmed, 0 refuted, 0 unproven'),
        { kind: 'verifier-tally', confirmed: 1, refuted: 0, unproven: 0 },
    ])
    t.deepEqual(statuses(s), {
        auditor: 'done',
        'red-team': 'done',
        pragmatist: 'failed',
        verifier: 'done',
    }, 'rows')
    t.deepEqual(s.dots, ['done'], 'iteration dot green')
})

test('a verifier failure turns its row and the iteration dot red', t => {
    const s = play([
        sessionStart(2),
        { kind: 'iteration-start', iteration: 1, budget: 2 },
        ...PERSONAS.map(p => start(p)),
        ...PERSONAS.map(p => finish(p)),
        start('verifier'),
        fail('verifier'),
    ])
    t.equal(statuses(s).verifier, 'failed', 'verifier row red')
    t.deepEqual(s.dots, ['failed', 'empty'], 'iteration dot red')
})

test('a retry keeps the row yellow and sets its retry flag', t => {
    const before = play([
        sessionStart(1),
        { kind: 'iteration-start', iteration: 1, budget: 1 },
        start('auditor'),
    ])
    const auditor = (s:DisplayState) => s.rows.find(r => r.role === 'auditor')
    t.equal(auditor(before)?.retry, false, 'no retry flag at first')
    const rejected = reduce(before,
        { kind: 'role-retry', role: 'auditor', error: 'bad yaml' }, 5000)
    t.equal(auditor(rejected)?.status, 'running', 'running after rejection')
    t.equal(auditor(rejected)?.retry, true, 'retry flag after rejection')
    const retrying = reduce(rejected, start('auditor', true), 6000)
    t.equal(auditor(retrying)?.status, 'running', 'running during retry')
    t.equal(auditor(retrying)?.retry, true, 'retry flag during retry')
})

test('an interrupt turns every yellow row and budget dot red', t => {
    const s = play([
        sessionStart(3),
        ...iteration(1, 3),
        { kind: 'iteration-start', iteration: 2, budget: 3 },
        ...PERSONAS.map(p => start(p)),
        finish('auditor'),
        { kind: 'interrupt' },
    ])
    t.deepEqual(statuses(s), {
        auditor: 'done',
        'red-team': 'failed',
        pragmatist: 'failed',
        verifier: 'empty',
    }, 'running rows turn red, others keep their state')
    t.deepEqual(s.dots, ['done', 'failed', 'empty'], 'running dot red')
})

test('a new iteration resets the four iteration rows to empty', t => {
    const s = play([
        sessionStart(2),
        { kind: 'iteration-start', iteration: 1, budget: 2 },
        ...PERSONAS.map(p => start(p)),
        { kind: 'role-retry', role: 'auditor', error: 'bad' },
        start('auditor', true),
        finish('auditor'),
        finish('red-team'),
        fail('pragmatist'),
        start('verifier'),
        finish('verifier', '1 confirmed, 0 refuted, 0 unproven'),
        { kind: 'verifier-tally', confirmed: 1, refuted: 0, unproven: 0 },
        { kind: 'iteration-start', iteration: 2, budget: 2 },
    ])
    t.deepEqual(s.rows, [
        { role: 'auditor', status: 'empty', retry: false },
        { role: 'red-team', status: 'empty', retry: false },
        { role: 'pragmatist', status: 'empty', retry: false },
        { role: 'verifier', status: 'empty', retry: false },
    ], 'four empty rows')
    t.deepEqual(s.dots, ['done', 'running'], 'second dot running')
})

test('the reporter row exists only after the loop ends', t => {
    const looping = play([sessionStart(1), ...iteration(1, 1)])
    t.ok(!looping.rows.some(r => r.role === 'reporter'), 'no row in loop')
    const ended = reduce(looping, {
        kind: 'loop-end',
        outcome: 'converged',
        iteration: 1,
        budget: 1,
        unresolved: 0,
    }, 20_000)
    t.deepEqual(ended.rows.map(r => r.role),
        ['auditor', 'red-team', 'pragmatist', 'verifier', 'reporter'],
        'reporter row last after loop-end')
    t.equal(statuses(ended).reporter, 'empty', 'not started yet')
    const running = reduce(ended, start('reporter'), 21_000)
    t.equal(statuses(running).reporter, 'running', 'reporter running')
})

test('an aborted loop adds the reporter row when the reporter starts', t => {
    const s = play([
        sessionStart(2),
        { kind: 'iteration-start', iteration: 1, budget: 2 },
        ...PERSONAS.map(p => start(p)),
        ...PERSONAS.map(p => fail(p)),
        start('reporter'),
    ])
    t.equal(statuses(s).reporter, 'running', 'reporter row running')
    t.deepEqual(s.dots, ['failed', 'empty'], 'aborted iteration is red')
})

test('activity events set the row activity', t => {
    const running = play([
        sessionStart(1),
        { kind: 'iteration-start', iteration: 1, budget: 1 },
        start('auditor'),
    ])
    const activity = (s:DisplayState) => {
        return s.rows.find(r => r.role === 'auditor')?.activity
    }
    t.equal(activity(running), undefined, 'no activity at start')
    const reading = reduce(running, {
        kind: 'role-activity',
        role: 'auditor',
        activity: { kind: 'tool', tool: 'read', arg: 'src/upload.ts' },
    }, 2000)
    t.equal(activity(reading), 'read src/upload.ts', 'tool call')
    const listing = reduce(reading, {
        kind: 'role-activity',
        role: 'auditor',
        activity: { kind: 'tool', tool: 'ls' },
    }, 3000)
    t.equal(activity(listing), 'ls', 'tool call with no argument')
    const thinking = reduce(listing, {
        kind: 'role-activity',
        role: 'auditor',
        activity: { kind: 'thinking' },
    }, 4000)
    t.equal(activity(thinking), 'thinking', 'thinking marker')
})

test('heartbeat lists running roles after 30 seconds of silence', t => {
    const began = [
        sessionStart(1),
        { kind: 'iteration-start', iteration: 1, budget: 1 },
    ].reduce((s, e) => reduce(s, e as ProgressEvent, 0), initialState())
    let s = reduce(began, start('auditor'), 0)
    s = reduce(s, start('red-team'), 15_000)
    s = reduce(s, start('pragmatist'), 20_000)
    s = reduce(s, finish('pragmatist'), 100_000)
    // a retry keeps the first attempt's start time
    s = reduce(s, { kind: 'role-retry', role: 'red-team', error: 'x' },
        110_000)
    s = reduce(s, start('red-team', true), 110_000)

    t.equal(heartbeatLine(s, 130_000, 100_001), null,
        'nothing before 30 seconds of silence')
    t.equal(heartbeatLine(s, 130_000, 100_000),
        'still running: auditor 2m 10s, red-team 1m 55s',
        'every running role and its elapsed time')

    const idle = reduce(reduce(s, finish('auditor'), 130_000),
        finish('red-team'), 130_000)
    t.equal(heartbeatLine(idle, 200_000, 0), null,
        'nothing when no role is running')
})

test('a finished row shows its result, a failed row its error', t => {
    const s = play([
        sessionStart(1),
        { kind: 'iteration-start', iteration: 1, budget: 1 },
        start('auditor'),
        start('red-team'),
        finish('auditor', '3 findings'),
        fail('red-team'),
    ])
    const row = (role:RoleLabel) => s.rows.find(r => r.role === role)
    t.equal(row('auditor')?.result, '3 findings', 'finding count')
    t.equal(row('red-team')?.result, 'boom', 'failure reason')
})
