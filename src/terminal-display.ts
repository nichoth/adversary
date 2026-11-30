import {
    initialState,
    reduce,
    type DisplayState,
    type DotStatus,
    type Row
} from './display-state.js'
import { plainLine } from './plain-display.js'
import { formatElapsed, type ProgressEvent } from './progress.js'
import {
    EMPTY_DOT,
    FILLED_DOT,
    HIDE_CURSOR,
    SHOW_CURSOR,
    eraseLines,
    fitLine,
    renderDot
} from './terminal.js'

export interface RenderOptions {
    /** Terminal width; every line is clipped to it. */
    columns:number;
    /** Terminal height; the block keeps one line free for the cursor. */
    rows:number;
    /** Colour the dots. */
    color:boolean;
}

/** Width of the role column: the longest label, `pragmatist`. */
const ROLE_WIDTH = 10
/** Width of the elapsed column: `3m 05s`, `1h 02m`. */
const ELAPSED_WIDTH = 6

/** A line before fitting: text, with each dot as its status. */
type Segment = string|{ dot:DotStatus }

/**
 * The status block's lines at `now` (ms): the header, `iteration N/M`
 * and one dot per budget iteration, then one line per row. Each line is
 * clipped to `columns`; lines past `rows - 1` are dropped.
 */
export function renderBlock (
    state:DisplayState,
    now:number,
    opts:RenderOptions
):string[] {
    const header:Segment[] = [
        `iteration ${state.iteration}/${state.dots.length}`,
        ...state.dots.flatMap(dot => [' ', { dot }]),
    ]
    const lines = [header, ...state.rows.map(r => rowSegments(r, now))]
    return lines
        .slice(0, Math.max(1, opts.rows - 1))
        .map(line => fit(line, opts))
}

function rowSegments (row:Row, now:number):Segment[] {
    const dot = { dot: row.status }
    if (row.status === 'empty') return [dot, ' ' + row.role]
    const started = row.startedAt ?? now
    const elapsed = formatElapsed((row.endedAt ?? now) - started)
    const detail = row.status === 'running' ?
        [row.retry ? '(retry)' : '', row.activity ?? '']
            .filter(Boolean).join(' ') :
        row.result ?? ''
    const text = ` ${row.role.padEnd(ROLE_WIDTH)} ` +
        `${elapsed.padEnd(ELAPSED_WIDTH)} ${flatten(detail)}`
    return [dot, text.trimEnd()]
}

/**
 * `text` on one line: every run of whitespace or control characters as
 * one space, so a row is always one terminal line and the erase count
 * stays right.
 */
function flatten (text:string):string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim()
}

/**
 * Clip a line to `columns` on its plain text (a dot is one glyph), then
 * colour the dots that survive.
 */
function fit (line:Segment[], opts:RenderOptions):string {
    const plain = line.map(s => typeof s === 'string' ?
        s :
        s.dot === 'empty' ? EMPTY_DOT : FILLED_DOT).join('')
    let rest = [...fitLine(plain, opts.columns)]
    let out = ''
    for (const s of line) {
        if (!rest.length) break
        if (typeof s === 'string') {
            const n = Math.min([...s].length, rest.length)
            out += rest.slice(0, n).join('')
            rest = rest.slice(n)
        } else {
            // the clip may have put the ellipsis where this dot was
            out += rest[0] === '…' && rest.length === 1 ?
                '…' :
                renderDot(s.dot, opts.color)
            rest = rest.slice(1)
        }
    }
    return out
}

/** The stream the live view draws on: a terminal's stderr. */
export interface TerminalStream {
    write(text:string):unknown;
    columns?:number;
    rows?:number;
    on(event:'resize', listener:() => void):unknown;
    off(event:'resize', listener:() => void):unknown;
}

export interface TerminalDisplay {
    progress:(e:ProgressEvent) => void;
    /**
     * Draw the block once more in its final state, leave it in
     * scrollback, print the outcome line, and restore the cursor.
     * Safe to call more than once.
     */
    stop:() => void;
}

/** How often the block repaints while a row runs, so elapsed ticks. */
const REPAINT_MS = 1000

/**
 * The live view: a status block pinned to the bottom of `stream`, with
 * each log line written above it (erase the block, write the line,
 * redraw), so every line lands in scrollback. Repaints every second
 * while a row runs and on resize; hides the cursor until `stop`.
 */
export function terminalDisplay (
    stream:TerminalStream,
    { color }:{ color:boolean }
):TerminalDisplay {
    let state = initialState()
    let drawn = 0
    let outcome:string|null = null
    let stopped = false
    let timer:ReturnType<typeof setInterval>|undefined

    const block = ():string => {
        const lines = renderBlock(state, Date.now(), {
            columns: stream.columns ?? 80,
            rows: stream.rows ?? 24,
            color,
        })
        drawn = lines.length
        return lines.map(l => l + '\n').join('')
    }

    /** Erase the block, write `text` above it, and redraw. */
    const paintWith = (text:string) => {
        const erase = eraseLines(drawn)
        stream.write(erase + text + block())
    }

    const repaint = () => paintWith('')

    const arm = () => {
        const running = state.rows.some(r => r.status === 'running')
        if (running && !timer) {
            timer = setInterval(repaint, REPAINT_MS)
            timer.unref()
        } else if (!running && timer) {
            clearInterval(timer)
            timer = undefined
        }
    }

    stream.write(HIDE_CURSOR)
    stream.on('resize', repaint)

    return {
        progress (e) {
            if (stopped) return
            state = reduce(state, e, Date.now())
            const line = plainLine(e)
            if (e.kind === 'loop-end' || e.kind === 'interrupt') {
                outcome = line
            }
            paintWith(line === null ? '' : `adversary: ${line}\n`)
            arm()
        },
        stop () {
            if (stopped) return
            stopped = true
            clearInterval(timer)
            timer = undefined
            stream.off('resize', repaint)
            // the final block stays in scrollback, under the log
            repaint()
            drawn = 0
            const last = outcome === null ? '' : `adversary: ${outcome}\n`
            stream.write(last + SHOW_CURSOR)
        },
    }
}
