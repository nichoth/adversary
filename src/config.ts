import fs from 'node:fs'
import path from 'node:path'
import { EFFORTS } from './models.js'

export const CONFIG_FILE = '.adversary.jsonc'

/**
 * A config file that is missing, does not parse, or is invalid.
 */
export class ConfigError extends Error {
    name = 'ConfigError'
}

export const HARNESSES = ['claude', 'codex', 'pi'] as const
export type Harness = typeof HARNESSES[number]

export interface Role {
    harness:Harness;
    model:string;
    /** Reasoning level; unset means the harness default. */
    effort?:string;
}

export interface Config {
    budget:number;
    outDir:string;
    /** Seconds per harness process. */
    timeout:number;
    /** Inline input cap, in characters. */
    maxChars:number;
    /** New findings per persona per iteration. */
    maxFindings:number;
    reviewer:Role;
    verifier:Role;
    /** Defaults to `verifier`. */
    reporter:Role;
}

export const DEFAULTS = {
    budget: 3,
    outDir: '.scratch',
    timeout: 600,
    maxChars: 250_000,
    maxFindings: 10
} as const

/**
 * Read and validate `.adversary.jsonc` in the repository root.
 */
export function loadConfig (root:string):Config {
    const file = path.join(root, CONFIG_FILE)
    if (!fs.existsSync(file)) {
        throw new ConfigError(
            `${CONFIG_FILE} not found in ${root}; ` +
            'run `adversary init` to create it'
        )
    }

    let raw:unknown
    try {
        raw = parseJsonc(fs.readFileSync(file, 'utf8'))
    } catch (err) {
        throw new ConfigError(
            `${CONFIG_FILE} is not valid JSONC: ${(err as Error).message}`
        )
    }

    return validateConfig(raw)
}

/**
 * Check the parsed config and fill in defaults.
 */
export function validateConfig (raw:unknown):Config {
    if (!isObject(raw)) {
        throw new ConfigError(`${CONFIG_FILE} must contain an object`)
    }

    const reviewer = parseRole(raw, 'reviewer')
    const verifier = parseRole(raw, 'verifier')
    const reporter = raw.reporter === undefined ?
        verifier :
        parseRole(raw, 'reporter')

    return {
        budget: positiveInt(raw, 'budget'),
        outDir: parseOutDir(raw),
        timeout: positiveNumber(raw, 'timeout'),
        maxChars: positiveInt(raw, 'maxChars'),
        maxFindings: positiveInt(raw, 'maxFindings'),
        reviewer,
        verifier,
        reporter
    }
}

type NumericKey = 'budget'|'timeout'|'maxChars'|'maxFindings'

function positiveInt (raw:Record<string, unknown>, key:NumericKey):number {
    const value = raw[key] === undefined ? DEFAULTS[key] : raw[key]
    if (!Number.isInteger(value) || (value as number) < 1) {
        throw new ConfigError(
            `"${key}" must be an integer of at least 1; ` +
            `got ${JSON.stringify(value)}`
        )
    }
    return value as number
}

function positiveNumber (
    raw:Record<string, unknown>,
    key:NumericKey
):number {
    const value = raw[key] === undefined ? DEFAULTS[key] : raw[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new ConfigError(
            `"${key}" must be a positive number; got ${JSON.stringify(value)}`
        )
    }
    return value
}

function parseOutDir (raw:Record<string, unknown>):string {
    const value = raw.outDir === undefined ? DEFAULTS.outDir : raw.outDir
    if (typeof value !== 'string' || value.trim() === '') {
        throw new ConfigError('"outDir" must be a non-empty string')
    }
    return value
}

function parseRole (raw:Record<string, unknown>, key:string):Role {
    const value = raw[key]
    if (!isObject(value)) {
        throw new ConfigError(
            `"${key}" must be an object like ` +
            '{ "harness": "claude", "model": "..." }'
        )
    }
    const { harness, model, effort } = value
    if (!isHarness(harness)) {
        throw new ConfigError(
            `"${key}.harness" must be one of ${HARNESSES.join(', ')}; ` +
            `got ${JSON.stringify(harness)}`
        )
    }
    if (typeof model !== 'string' || model.trim() === '') {
        throw new ConfigError(`"${key}.model" must be a non-empty string`)
    }
    if (effort === undefined) return { harness, model }
    const efforts = EFFORTS[harness]
    if (typeof effort !== 'string' || !efforts.includes(effort)) {
        throw new ConfigError(
            `"${key}.effort" for ${harness} must be one of ` +
            `${efforts.join(', ')}; got ${JSON.stringify(effort)}`
        )
    }
    return { harness, model, effort }
}

function isHarness (value:unknown):value is Harness {
    return (HARNESSES as readonly unknown[]).includes(value)
}

function isObject (value:unknown):value is Record<string, unknown> {
    return typeof value === 'object' && value !== null &&
        !Array.isArray(value)
}

/**
 * Parse JSON with comments and trailing commas.
 */
export function parseJsonc (text:string):unknown {
    return JSON.parse(stripJsonc(text))
}

/**
 * Remove `//` and block comments, and commas before `]` or `}`, leaving
 * string contents untouched.
 */
function stripJsonc (text:string):string {
    let out = ''
    let i = 0
    while (i < text.length) {
        const ch = text[i]
        const next = text[i + 1]

        if (ch === '"') {
            const start = i
            i++
            while (i < text.length && text[i] !== '"') {
                i += text[i] === '\\' ? 2 : 1
            }
            i++
            out += text.slice(start, i)
        } else if (ch === '/' && next === '/') {
            while (i < text.length && text[i] !== '\n') i++
        } else if (ch === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2)
            i = end === -1 ? text.length : end + 2
        } else if (ch === ',') {
            const j = skipBlank(text, i + 1)
            if (text[j] !== ']' && text[j] !== '}') out += ch
            i++
        } else {
            out += ch
            i++
        }
    }
    return out
}

/**
 * Index of the first character at or after `i` that is not whitespace
 * or inside a comment.
 */
function skipBlank (text:string, i:number):number {
    while (i < text.length) {
        if (/\s/.test(text[i])) {
            i++
        } else if (text.startsWith('//', i)) {
            const end = text.indexOf('\n', i)
            i = end === -1 ? text.length : end + 1
        } else if (text.startsWith('/*', i)) {
            const end = text.indexOf('*/', i + 2)
            i = end === -1 ? text.length : end + 2
        } else {
            break
        }
    }
    return i
}
