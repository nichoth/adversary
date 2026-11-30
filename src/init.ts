import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { confirm, input, number, select } from '@inquirer/prompts'
import {
    CONFIG_FILE,
    DEFAULTS,
    HARNESSES,
    type Harness,
    type Role
} from './config.js'
import { CLAUDE_MODELS, EFFORTS } from './models.js'
import {
    type Choice,
    type CodexModel,
    codexEffortChoices,
    codexModelChoices,
    effortChoices,
    lazy,
    modelChoices,
    parseCodexCatalog,
    startModel
} from './choices.js'
import { gitRoot } from './preflight.js'
import { logLine } from './plain-display.js'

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

    const terminal = Boolean(process.stdin.isTTY)
    const ask = terminal ?
        terminalAsk :
        pipedAsk(await readLines(process.stdin))

    const catalog = lazy(codexCatalog)
    const reviewer = await askRole(ask, terminal, catalog, 'reviewer')
    const verifier = await askRole(
        ask,
        terminal,
        catalog,
        'verifier',
        reviewer
    )
    if (verifier.model === reviewer.model) {
        process.stderr.write(logLine(
            'warning: reviewer and verifier both use model ' +
            `"${verifier.model}"; a different model checks findings better`
        ))
    }
    const separate = await ask(confirm, {
        message: 'Use a separate reporter? (otherwise the verifier reports)',
        default: false
    })
    const reporter = separate ?
        await askRole(ask, terminal, catalog, 'reporter') :
        undefined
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

/**
 * Ask one role's harness, model, and effort. On a terminal, a harness
 * with a known model list gets a `select`; piped stdin always gets
 * free text, one line per prompt. `other` is the role this one should
 * differ from (the reviewer, for the verifier). `codex` gives the codex
 * catalog, loaded on first use and shared by every role.
 */
async function askRole (
    ask:Ask,
    terminal:boolean,
    codex:() => CodexModel[],
    role:string,
    other?:Role
):Promise<Role> {
    const harness = await ask(select, {
        message: `${role} harness`,
        choices: HARNESSES.map(value => ({ value }))
    })
    const catalog = terminal && harness === 'codex' ? codex() : []
    const choices = !terminal ? [] :
        harness === 'claude' ? modelChoices(CLAUDE_MODELS) :
            harness === 'codex' ? codexModelChoices(catalog) :
                []
    const picked = choices.length ?
        await ask(select, {
            message: `${role} model`,
            choices,
            default: startModel(
                modelValues(choices),
                other?.harness === harness ? other.model : undefined
            )
        }) :
        null
    const model = picked ?? await ask(input, {
        message: `${role} model`,
        required: true,
        validate: (value:string) => {
            return value.trim() !== '' || 'model must not be empty'
        }
    })
    const effort = terminal ?
        await ask(select, {
            message: `${role} effort`,
            choices: harness === 'codex' ?
                codexEffortChoices(catalog, model.trim()) :
                effortChoices(harness)
        }) :
        await askEffortText(ask, role, harness)
    return {
        harness,
        model: model.trim(),
        ...(effort ? { effort } : {})
    }
}

function modelValues (choices:Choice[]):string[] {
    return choices.flatMap(c => c.value === null ? [] : [c.value])
}

/**
 * The installed codex's model catalog, or `[]` (with a warning on
 * stderr) when neither `codex debug models` nor its `--bundled` form
 * gives one. Terminal only: piped `init` never runs codex.
 */
function codexCatalog ():CodexModel[] {
    const attempts = [['debug', 'models'], ['debug', 'models', '--bundled']]
    for (const args of attempts) {
        const catalog = runCodexCatalog(args)
        if (catalog.length) return catalog
    }
    process.stderr.write(logLine('warning: could not read the codex ' +
        'model list; type the model name'))
    return []
}

function runCodexCatalog (args:string[]):CodexModel[] {
    const result = spawnSync('codex', args, {
        encoding: 'utf8',
        timeout: CODEX_CATALOG_TIMEOUT,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
    })
    if (result.error || result.status !== 0) return []
    return parseCodexCatalog(result.stdout)
}

const CODEX_CATALOG_TIMEOUT = 10_000

/**
 * Piped effort answer: an empty line is the harness default (no
 * `effort` key); anything else must be in the harness's fixed set.
 */
async function askEffortText (
    ask:Ask,
    role:string,
    harness:Harness
):Promise<string|null> {
    const levels = EFFORTS[harness]
    const effort = (await ask(input, {
        message: `${role} effort (empty for the harness default: ` +
            `${levels.join(', ')})`,
        validate: (value:string) => {
            const level = value.trim()
            return level === '' || levels.includes(level) ||
                `effort must be one of ${levels.join(', ')}`
        }
    })).trim()
    return effort || null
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
