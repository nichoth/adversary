import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { gitEnv } from './repo.js'

export const CLI_PATH = path.resolve('dist', 'cli.js')

export interface RunResult {
    code:number|null;
    signal:NodeJS.Signals|null;
    stdout:string;
    stderr:string;
}

export interface RunOptions {
    cwd:string;
    /** PATH for the CLI. Required, so tests never see real harnesses. */
    path:string;
    env?:Record<string, string>;
    /** Text written to the CLI's stdin, which is then closed. */
    input?:string;
    /** Kill the CLI after this many ms (default 30000). */
    timeoutMs?:number;
    /** Called with the CLI's pid once it is spawned. */
    onSpawn?:(pid:number) => void;
}

const running = new Set<ChildProcess>()

/**
 * Run the built CLI with `node dist/cli.js`. The child runs in its own
 * process group, which `killAll` (or process exit) kills.
 */
export function runCli (args:string[], opts:RunOptions):Promise<RunResult> {
    const env = {
        ...gitEnv(),
        ...opts.env,
        PATH: opts.path
    }

    const child = spawn(process.execPath, [CLI_PATH, ...args], {
        cwd: opts.cwd,
        env,
        detached: true,
        stdio: [
            opts.input === undefined ? 'ignore' : 'pipe',
            'pipe',
            'pipe'
        ]
    })
    running.add(child)
    if (child.pid !== undefined) opts.onSpawn?.(child.pid)
    if (opts.input !== undefined) child.stdin!.end(opts.input)

    let stdout = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8').on('data', d => { stdout += d })
    child.stderr!.setEncoding('utf8').on('data', d => { stderr += d })

    const timer = setTimeout(() => {
        killGroup(child)
    }, opts.timeoutMs ?? 30_000)

    return new Promise((resolve, reject) => {
        child.on('error', err => {
            clearTimeout(timer)
            running.delete(child)
            reject(err)
        })
        child.on('close', (code, signal) => {
            clearTimeout(timer)
            running.delete(child)
            resolve({ code, signal, stdout, stderr })
        })
    })
}

function killGroup (child:ChildProcess):void {
    if (child.pid === undefined) return
    try {
        process.kill(-child.pid, 'SIGKILL')
    } catch {
        // already gone
    }
}

export function killAll ():void {
    for (const child of running) killGroup(child)
    running.clear()
}

export function runningCount ():number {
    return running.size
}

process.on('exit', killAll)
