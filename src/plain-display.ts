import {
    HEARTBEAT_MS,
    heartbeatLine,
    initialState,
    reduce
} from './display-state.js'
import {
    formatElapsed,
    formatTally,
    type ProgressEvent
} from './progress.js'

/** One stderr log line: `text` behind the `[adversary] ` prefix. */
export function logLine (text:string):string {
    return `[adversary] ${text}\n`
}

const INPUT_KIND = {
    diff: 'diff mode',
    full: 'full mode',
} as const

/**
 * The log line for one progress event, without the `[adversary] `
 * prefix; `null` for an event that prints nothing.
 */
export function plainLine (e:ProgressEvent):string|null {
    switch (e.kind) {
        case 'session-start': {
            const kind = e.input === 'manifest' ?
                'manifest' :
                INPUT_KIND[e.mode]
            const files = e.files === 1 ? '1 file' : `${e.files} files`
            return `reviewing ${files} (${kind})`
        }
        case 'iteration-start':
            return `iteration ${e.iteration}/${e.budget}`
        case 'role-start': {
            const effort = e.effort ? `, ${e.effort}` : ''
            const label = e.retry ? `${e.role}-retry` : e.role
            return `${label} started (${e.harness}, ${e.model}${effort})`
        }
        case 'role-retry':
            return `${e.role} rejected, retrying: ${e.error}`
        case 'role-activity': {
            // a thinking marker only changes a live row
            const a = e.activity
            if (a.kind !== 'tool') return null
            const arg = a.arg ? ' ' + a.arg : ''
            return `${e.role}: ${oneLine(a.tool + arg)}`
        }
        case 'role-finish':
            return `${e.role} finished in ${formatElapsed(e.elapsedMs)}: ` +
                e.result
        case 'role-failure':
            return `${e.role} failed: ${e.error}`
        case 'verifier-tally':
            return `verifier: ${formatTally(e)}`
        case 'loop-end': {
            const at = `after iteration ${e.iteration}/${e.budget}`
            if (e.outcome === 'aborted') return `aborted ${at}: ${e.reason}`
            return e.outcome === 'converged' ?
                `converged ${at}` :
                `budget exhausted ${at} (${e.unresolved} unresolved)`
        }
        case 'interrupt':
            return 'interrupted'
        case 'note':
            return e.text
    }
}

/** `text` on one line: control characters, newlines too, as spaces. */
function oneLine (text:string):string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
}

export interface PlainOptions {
    /** Milestones only: no activity lines and no heartbeat. */
    quiet?:boolean;
}

/**
 * A display that writes each event's line, prefixed, with `write`.
 * While a role runs, it also writes a heartbeat line after
 * `HEARTBEAT_MS` with no other line. The timer is unref'd and is
 * cleared once nothing is running. With `quiet`, it drops activity
 * lines and never arms the heartbeat.
 */
export function plainDisplay (
    write:(text:string) => void,
    { quiet = false }:PlainOptions = {}
):(e:ProgressEvent) => void {
    if (quiet) {
        return e => {
            if (e.kind === 'role-activity') return
            const line = plainLine(e)
            if (line !== null) write(logLine(line))
        }
    }

    let state = initialState()
    let lastLineAt = Date.now()
    let timer:ReturnType<typeof setTimeout>|undefined

    const print = (line:string) => {
        write(logLine(line))
        lastLineAt = Date.now()
    }

    const arm = () => {
        clearTimeout(timer)
        timer = undefined
        if (!state.rows.some(r => r.status === 'running')) return
        const wait = HEARTBEAT_MS - (Date.now() - lastLineAt)
        timer = setTimeout(beat, Math.max(0, wait))
        timer.unref()
    }

    function beat () {
        const line = heartbeatLine(state, Date.now(), lastLineAt)
        if (line !== null) print(line)
        arm()
    }

    return e => {
        state = reduce(state, e, Date.now())
        const line = plainLine(e)
        if (line !== null) print(line)
        arm()
    }
}
