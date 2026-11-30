import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { Harness } from '../config.js'
import type { Activity } from '../progress.js'
import { claudeArgs, claudeEvents, claudeFinalMessage } from './claude.js'
import { codexArgs, codexEvents } from './codex.js'
import { piArgs, piEvents, piFinalMessage } from './pi.js'

export interface AdapterInput {
    model:string;
    /** Reasoning level; unset adds no flag. */
    effort?:string;
    prompt:string;
}

export interface RunContext {
    /** Absolute path of the harness binary. */
    binary:string;
    /** Working directory for the child, the repository root. */
    cwd:string;
    /** Kill the child's process group after this many ms. */
    timeoutMs:number;
    /** Kill the child's process group when this aborts. */
    signal?:AbortSignal;
    /** Called for each activity parsed from stdout, as it arrives. */
    onActivity?:(activity:Activity) => void;
}

/**
 * The agent's final message, a timeout, or a failure. `stdout` and
 * `stderr` are the raw streams, kept for `--debug`.
 */
export type AdapterResult =
    | { kind:'ok', text:string, stdout:string, stderr:string }
    | { kind:'timeout', stdout:string, stderr:string }
    | { kind:'failure', error:string, stdout:string, stderr:string }

/**
 * argv for one harness. With `lastMessageFile`, the harness writes its
 * final message there instead of the CLI reading it from stdout.
 */
interface Adapter {
    lastMessageFile:boolean;
    args(
        model:string,
        effort:string|undefined,
        lastMessageFile:string
    ):string[];
    /**
     * Activity in one stdout line, with paths under `cwd` made relative;
     * adapters without one report none.
     */
    events?:(line:string, cwd:string) => Activity[];
    /**
     * The final message taken from the whole stdout, `null` when it has
     * none. Without one (and no `lastMessageFile`), stdout is the
     * message.
     */
    finalMessage?:(stdout:string) => string|null;
}

const ADAPTERS:Record<Harness, Adapter> = {
    claude: {
        lastMessageFile: false,
        args: claudeArgs,
        events: claudeEvents,
        finalMessage: claudeFinalMessage
    },
    codex: { lastMessageFile: true, args: codexArgs, events: codexEvents },
    pi: {
        lastMessageFile: false,
        args: piArgs,
        events: piEvents,
        finalMessage: piFinalMessage
    }
}

/** Process groups of every child still running. */
const live = new Set<number>()

/**
 * Run one harness process: argv from the harness adapter, the prompt
 * over stdin, the final message from stdout or, for adapters that ask
 * for one, from a private temp file. The child gets its own process
 * group so it can be killed with its descendants.
 */
export function runHarness (
    harness:Harness,
    input:AdapterInput,
    ctx:RunContext
):Promise<AdapterResult> {
    if (ctx.signal?.aborted) {
        return Promise.resolve({
            kind: 'failure',
            error: 'interrupted',
            stdout: '',
            stderr: ''
        })
    }
    const adapter = ADAPTERS[harness]
    // outside the session directory: agents never write there
    const tmpDir = adapter.lastMessageFile ?
        fs.mkdtempSync(path.join(os.tmpdir(), 'adversary-last-')) :
        null
    const lastFile = tmpDir ? path.join(tmpDir, 'last-message.md') : ''

    const argv = adapter.args(input.model, input.effort, lastFile)
    const child = spawn(ctx.binary, argv, {
        cwd: ctx.cwd,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe']
    })
    const pid = child.pid
    if (pid !== undefined) live.add(pid)

    let stdout = ''
    let stderr = ''
    const lines = lineReader(line => {
        if (!adapter.events || !ctx.onActivity) return
        for (const activity of adapter.events(line, ctx.cwd)) {
            ctx.onActivity(activity)
        }
    })
    child.stdout.setEncoding('utf8').on('data', (d:string) => {
        stdout += d
        lines.push(d)
    })
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d })
    // a child that exits before reading stdin must not crash the CLI
    child.stdin.on('error', () => {})
    child.stdin.end(input.prompt)

    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        if (pid !== undefined) killGroup(pid)
    }, ctx.timeoutMs)
    const onAbort = () => {
        if (pid !== undefined) killGroup(pid)
    }
    ctx.signal?.addEventListener('abort', onAbort)

    return new Promise(resolve => {
        const done = (result:AdapterResult) => {
            clearTimeout(timer)
            ctx.signal?.removeEventListener('abort', onAbort)
            if (pid !== undefined) live.delete(pid)
            if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
            resolve(result)
        }
        child.on('error', err => {
            done({
                kind: 'failure',
                error: err.message,
                stdout,
                stderr
            })
        })
        child.on('close', (code, signal) => {
            lines.end()
            if (timedOut) return done({ kind: 'timeout', stdout, stderr })
            if (code !== 0) {
                return done({
                    kind: 'failure',
                    error: `exited with ${code ?? signal}`,
                    stdout,
                    stderr
                })
            }
            if (!tmpDir) {
                const text = adapter.finalMessage ?
                    adapter.finalMessage(stdout) :
                    stdout
                if (text === null) {
                    return done({
                        kind: 'failure',
                        error: 'no final message in the event stream',
                        stdout,
                        stderr
                    })
                }
                return done({ kind: 'ok', text, stdout, stderr })
            }
            let text:string
            try {
                text = fs.readFileSync(lastFile, 'utf8')
            } catch {
                return done({
                    kind: 'failure',
                    error: 'no final message file was written',
                    stdout,
                    stderr
                })
            }
            done({ kind: 'ok', text, stdout, stderr })
        })
    })
}

/**
 * Split streamed text into lines, calling `onLine` for each complete
 * one; `end` flushes a last line with no newline.
 */
function lineReader (onLine:(line:string) => void) {
    let rest = ''
    return {
        push (chunk:string) {
            const parts = (rest + chunk).split('\n')
            rest = parts.pop() ?? ''
            for (const line of parts) onLine(line)
        },
        end () {
            if (rest) onLine(rest)
            rest = ''
        }
    }
}

function killGroup (pid:number):void {
    try {
        process.kill(-pid, 'SIGKILL')
    } catch {
        // already gone
    }
}

/** Kill every running child process group. */
export function killAllHarnesses ():void {
    for (const pid of live) killGroup(pid)
    live.clear()
}
