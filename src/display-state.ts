import {
    formatElapsed,
    type Activity,
    type ProgressEvent,
    type RoleLabel
} from './progress.js'

/** Silence, in ms, before plain mode prints a heartbeat line. */
export const HEARTBEAT_MS = 30_000

/** The rows each iteration starts with, in display order. */
export const ITERATION_ROLES:readonly RoleLabel[] = [
    'auditor',
    'red-team',
    'pragmatist',
    'verifier',
]

/**
 * A dot's state: not started, in progress (yellow), complete (green),
 * or failed (red).
 */
export type DotStatus = 'empty'|'running'|'done'|'failed'

/** One role's row in the detail section. */
export interface Row {
    role:RoleLabel;
    status:DotStatus;
    /** Set once a reply is rejected; stays set through the retry. */
    retry:boolean;
    /** The latest tool call (`read src/a.ts`) or `thinking`. */
    activity?:string;
    /** When the first attempt started (ms); a retry keeps it. */
    startedAt?:number;
    /** When the row finished or failed (ms); freezes its elapsed time. */
    endedAt?:number;
    /** Once finished: the result summary, or the failure reason. */
    result?:string;
}

/** What a display shows: the iteration, budget dots, and role rows. */
export interface DisplayState {
    /** The current iteration, 1-based; 0 before the first. */
    iteration:number;
    /** One dot per budget iteration. */
    dots:DotStatus[];
    rows:Row[];
}

export function initialState ():DisplayState {
    return { iteration: 0, dots: [], rows: [] }
}

/**
 * The display state after one progress event, received at `now` (ms).
 * Pure: never mutates `state`.
 */
export function reduce (
    state:DisplayState,
    e:ProgressEvent,
    now:number
):DisplayState {
    switch (e.kind) {
        case 'session-start':
            return { ...state, dots: Array(e.budget).fill('empty') }
        case 'iteration-start':
            return {
                ...state,
                iteration: e.iteration,
                dots: setDot(state.dots, e.iteration, 'running'),
                rows: ITERATION_ROLES.map(emptyRow),
            }
        case 'loop-end':
            return endLoop(state)
        case 'role-start':
            return updateRow(e.role === 'reporter' ? endLoop(state) : state,
                e.role, {
                    status: 'running',
                    retry: e.retry,
                    ...(e.retry ? {} : { startedAt: now }),
                })
        case 'role-activity':
            return updateRow(state, e.role, {
                activity: describe(e.activity),
            })
        case 'role-retry':
            return updateRow(state, e.role, { retry: true })
        case 'role-finish':
            return updateRow(state, e.role, {
                status: 'done',
                result: e.result,
                endedAt: now,
            })
        case 'role-failure': {
            const next = updateRow(state, e.role, {
                status: 'failed',
                result: e.error,
                endedAt: now,
            })
            // the verifier failing after its retry aborts the iteration
            return e.role === 'verifier' ?
                {
                    ...next,
                    dots: setDot(next.dots, next.iteration, 'failed'),
                } :
                next
        }
        case 'verifier-tally':
            return {
                ...state,
                dots: setDot(state.dots, state.iteration, 'done'),
            }
        case 'interrupt':
            return {
                ...state,
                dots: state.dots.map(failIfRunning),
                rows: state.rows.map(r => r.status === 'running' ?
                    {
                        ...r,
                        status: 'failed',
                        result: 'interrupted',
                        endedAt: now,
                    } :
                    r),
            }
        default:
            return state
    }
}

/**
 * The plain-mode heartbeat, without the `[adversary] ` prefix: every
 * running role and its elapsed time, or `null` when nothing is running
 * or a line was printed less than `HEARTBEAT_MS` before `now`.
 */
export function heartbeatLine (
    state:DisplayState,
    now:number,
    lastLineAt:number
):string|null {
    if (now - lastLineAt < HEARTBEAT_MS) return null
    const running = state.rows.filter(r => r.status === 'running')
    if (!running.length) return null
    return 'still running: ' + running
        .map(r => `${r.role} ${formatElapsed(now - (r.startedAt ?? now))}`)
        .join(', ')
}

function setDot (
    dots:DotStatus[],
    iteration:number,
    status:DotStatus
):DotStatus[] {
    return dots.map((d, i) => i === iteration - 1 ? status : d)
}

function emptyRow (role:RoleLabel):Row {
    return { role, status: 'empty', retry: false }
}

function updateRow (
    state:DisplayState,
    role:RoleLabel,
    change:Partial<Row>
):DisplayState {
    return {
        ...state,
        rows: state.rows.map(r => r.role === role ? { ...r, ...change } : r),
    }
}

function failIfRunning (status:DotStatus):DotStatus {
    return status === 'running' ? 'failed' : status
}

/**
 * The loop is over: add the reporter row. An iteration still running
 * here never got a ruling (every persona failed), so it aborted.
 */
function endLoop (state:DisplayState):DisplayState {
    if (state.rows.some(r => r.role === 'reporter')) return state
    return {
        ...state,
        dots: state.dots.map(failIfRunning),
        rows: [...state.rows, emptyRow('reporter')],
    }
}

/** `read src/a.ts` for a tool call, `thinking` for reasoning. */
function describe (a:Activity):string {
    if (a.kind === 'thinking') return 'thinking'
    return a.arg ? `${a.tool} ${a.arg}` : a.tool
}
