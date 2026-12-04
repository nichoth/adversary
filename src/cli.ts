#!/usr/bin/env node
import { preflight, PreflightError } from './preflight.js'
import { ConfigError } from './config.js'
import { init, InitError } from './init.js'
import { runSession } from './session.js'
import { killAllHarnesses } from './adapters/index.js'
import { logLine, plainDisplay } from './plain-display.js'
import { terminalDisplay, type TerminalDisplay } from './terminal-display.js'
import { SHOW_CURSOR } from './terminal.js'

function log (line:string):void {
    process.stderr.write(logLine(line))
}

/** A bad command-line argument. */
class UsageError extends Error {
    name = 'UsageError'
}

/**
 * Split the arguments into the `--budget N` (or `--budget=N`) value,
 * `null` when absent, the `--debug`, `--quiet` and `--full` switches,
 * and the remaining positionals. The budget must be an integer of at
 * least 1.
 */
function parseArgs (args:string[]):{
    budget:number|null;
    debug:boolean;
    quiet:boolean;
    full:boolean;
    positionals:string[];
} {
    let raw:string|undefined
    let debug = false
    let quiet = false
    let full = false
    const positionals:string[] = []
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--budget') {
            raw = args[i + 1]
            if (raw === undefined) {
                throw new UsageError('--budget needs a value')
            }
            i += 1
        } else if (arg.startsWith('--budget=')) {
            raw = arg.slice('--budget='.length)
        } else if (arg === '--debug') {
            debug = true
        } else if (arg === '--quiet') {
            quiet = true
        } else if (arg === '--full') {
            full = true
        } else {
            positionals.push(arg)
        }
    }
    if (raw === undefined) {
        return { budget: null, debug, quiet, full, positionals }
    }
    if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new UsageError(
            `--budget must be an integer of at least 1, got ${
                JSON.stringify(raw)}`
        )
    }
    return { budget: Number(raw), debug, quiet, full, positionals }
}

async function main (args:string[]):Promise<number> {
    let setup
    let debug = false
    let quiet = false
    try {
        if (args[0] === 'init') return await runInit(args.slice(1))
        const parsed = parseArgs(args)
        const { budget, positionals, full } = parsed
        debug = parsed.debug
        quiet = parsed.quiet
        setup = preflight(
            process.cwd(),
            process.env.PATH ?? '',
            positionals,
            full
        )
        if (budget !== null) {
            setup = { ...setup, config: { ...setup.config, budget } }
        }
    } catch (err) {
        if (
            err instanceof UsageError ||
            err instanceof PreflightError ||
            err instanceof ConfigError ||
            err instanceof InitError
        ) {
            log(err.message)
            return 1
        }
        // Ctrl-C at an interactive prompt
        if ((err as Error).name === 'ExitPromptError') return 130
        throw err
    }

    // Ctrl-C: the session kills its children and writes the summary
    const interrupt = new AbortController()
    const onSigint = () => interrupt.abort()
    process.on('SIGINT', onSigint)
    const live = chooseLive(quiet)
    try {
        const { summaryPath, exitCode } = await runSession({
            ...setup,
            progress: live ?
                live.progress :
                plainDisplay(text => process.stderr.write(text), { quiet }),
            debug,
            signal: interrupt.signal
        })
        live?.stop()
        // a session that started always has a summary, whatever the code
        if (summaryPath) process.stdout.write(summaryPath + '\n')
        return exitCode
    } finally {
        // also on an uncaught error, before it is logged
        live?.stop()
        process.off('SIGINT', onSigint)
    }
}

/**
 * The live view when stderr is a terminal and `--quiet` is off, else
 * `null` (plain lines). Its cursor is restored on any exit.
 */
function chooseLive (quiet:boolean):TerminalDisplay|null {
    if (quiet || !process.stderr.isTTY) return null
    process.on('exit', () => process.stderr.write(SHOW_CURSOR))
    return terminalDisplay(process.stderr, {
        color: !process.env.NO_COLOR
    })
}

async function runInit (args:string[]):Promise<number> {
    const unknown = args.filter(arg => arg !== '--force')
    if (unknown.length) {
        throw new InitError(
            `unexpected argument ${JSON.stringify(unknown[0])}; ` +
            'usage: adversary init [--force]'
        )
    }
    await init({ cwd: process.cwd(), force: args.includes('--force') })
    return 0
}

process.on('exit', killAllHarnesses)

main(process.argv.slice(2)).then(code => {
    process.exitCode = code
}, err => {
    log(err instanceof Error ? (err.stack ?? err.message) : String(err))
    process.exitCode = 1
})
