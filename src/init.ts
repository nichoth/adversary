import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { confirm, input, number, select } from '@inquirer/prompts'
import { CONFIG_FILE, DEFAULTS, HARNESSES, type Role } from './config.js'
import { gitRoot } from './preflight.js'

/**
 * `adversary init` could not finish: bad input, or the config exists.
 */
export class InitError extends Error {
    name = 'InitError'
}

export interface InitOptions {
    cwd:string;
    force:boolean;
}

interface PromptContext {
    input?:NodeJS.ReadableStream;
    output?:NodeJS.WritableStream;
}

type Prompt<C, T> = (config:C, context?:PromptContext) => Promise<T>
type Ask = <C, T>(prompt:Prompt<C, T>, config:C) => Promise<T>

/**
 * Ask for each role and the budget, then write `.adversary.jsonc` in the
 * repository root. Returns the path written.
 */
export async function init (opts:InitOptions):Promise<string> {
    const root = gitRoot(opts.cwd)
    const file = path.join(root, CONFIG_FILE)
    if (!opts.force && fs.existsSync(file)) throw exists(file)

    const ask = process.stdin.isTTY ?
        terminalAsk :
        pipedAsk(await readLines(process.stdin))

    const reviewer = await askRole(ask, 'reviewer')
    const verifier = await askRole(ask, 'verifier')
    if (verifier.model === reviewer.model) {
        process.stderr.write(
            'adversary: warning: reviewer and verifier both use model ' +
            `"${verifier.model}"; a different model checks findings better\n`
        )
    }
    const separate = await ask(confirm, {
        message: 'Use a separate reporter? (otherwise the verifier reports)',
        default: false
    })
    const reporter = separate ? await askRole(ask, 'reporter') : undefined
    const budget = await ask(number, {
        message: 'Budget (iterations)',
        default: DEFAULTS.budget,
        min: 1,
        step: 1,
        required: true
    })

    const config = {
        budget,
        outDir: DEFAULTS.outDir,
        timeout: DEFAULTS.timeout,
        maxChars: DEFAULTS.maxChars,
        maxFindings: DEFAULTS.maxFindings,
        reviewer,
        verifier,
        ...(reporter ? { reporter } : {})
    }

    try {
        fs.writeFileSync(file, render(config), {
            flag: opts.force ? 'w' : 'wx'
        })
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw exists(file)
        throw err
    }
    return file
}

function exists (file:string):InitError {
    return new InitError(`${file} already exists; use --force to replace it`)
}

function render (config:object):string {
    return '// adversary config, written by `adversary init`\n' +
        JSON.stringify(config, null, 4) + '\n'
}

async function askRole (ask:Ask, role:string):Promise<Role> {
    const harness = await ask(select, {
        message: `${role} harness`,
        choices: HARNESSES.map(value => ({ value }))
    })
    const model = await ask(input, {
        message: `${role} model`,
        required: true,
        validate: (value:string) => {
            return value.trim() !== '' || 'model must not be empty'
        }
    })
    return { harness, model: model.trim() }
}

/**
 * Prompts on a terminal. They render on stderr so stdout stays clean.
 */
const terminalAsk:Ask = (prompt, config) => {
    return prompt(config, { output: process.stderr })
}

/**
 * Prompts fed from piped stdin, one line per prompt. A prompt's readline
 * would otherwise consume every buffered answer at once. Each prompt
 * gets a stream holding just its line, which then ends, so an answer the
 * prompt rejects fails instead of waiting forever. Nobody reads the
 * rendered prompts, so they are discarded.
 */
function pipedAsk (lines:string[]):Ask {
    return async (prompt, config) => {
        const line = lines.shift()
        if (line === undefined) {
            throw new InitError('stdin ended before every prompt was answered')
        }
        const stream = new PassThrough()
        const answer = prompt(config, { input: stream, output: discard() })
        stream.end(line + '\n')
        try {
            return await answer
        } catch {
            throw new InitError(`invalid answer: ${JSON.stringify(line)}`)
        }
    }
}

function discard ():Writable {
    return new Writable({
        write (_chunk, _encoding, done) { done() }
    })
}

async function readLines (stream:NodeJS.ReadableStream):Promise<string[]> {
    const chunks:Buffer[] = []
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const text = Buffer.concat(chunks).toString('utf8')
    const lines = text.split(/\r?\n/)
    if (lines[lines.length - 1] === '') lines.pop()
    return lines
}
