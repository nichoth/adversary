import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { type Config, type Harness, loadConfig } from './config.js'

/**
 * A setup problem found before any session directory exists.
 */
export class PreflightError extends Error {
    name = 'PreflightError'
}

export interface PreflightResult {
    root:string;
    config:Config;
    /** Absolute path of each configured harness binary. */
    binaries:Partial<Record<Harness, string>>;
    target:Target;
}

/**
 * What a session reviews: the scope and the base it is diffed from, or,
 * with `full`, every reviewable file under the scope.
 */
export interface Target {
    /** Scope relative to the repository root, `/`-separated; `.` is all. */
    scope:string;
    /** The ref as the user gave it, or null for `HEAD`. */
    ref:string|null;
    /** The sha actually diffed against; `HEAD` with `full`. */
    base:string;
    /** Review every file under the scope, not the diff (`--full`). */
    full:boolean;
}

/**
 * Check everything a session needs before it creates any directory.
 * Throws `PreflightError` or `ConfigError`.
 */
export function preflight (
    cwd:string,
    envPath:string = process.env.PATH ?? '',
    positionals:string[] = [],
    full = false
):PreflightResult {
    const root = gitRoot(cwd)
    const config = loadConfig(root)
    const binaries = findHarnesses(config, envPath)
    const target = full ?
        resolveFullTarget(cwd, root, positionals) :
        resolveTarget(cwd, root, positionals)
    return { root, config, binaries, target }
}

/**
 * Read `[scope] [ref]`. With one positional, an existing path is the
 * scope and otherwise a revision is the ref; a name that is both, or
 * neither, is an error. With two, always scope then ref.
 */
export function resolveTarget (
    cwd:string,
    root:string,
    positionals:string[]
):Target {
    if (positionals.length > 2) {
        throw new PreflightError(
            `unexpected argument ${JSON.stringify(positionals[2])}; ` +
            'usage: adversary [--full] [scope] [ref]'
        )
    }

    let scopeArg:string|null = null
    let ref:string|null = null
    if (positionals.length === 2) {
        [scopeArg, ref] = positionals
    } else if (positionals.length === 1) {
        const name = positionals[0]
        const isPath = fs.existsSync(path.resolve(cwd, name))
        const isRef = resolveRevision(root, name) !== null
        if (isPath && isRef) {
            throw new PreflightError(
                `"${name}" is both a path and a git revision; ` +
                `use ./${name} for the path`
            )
        }
        if (!isPath && !isRef) {
            throw new PreflightError(
                `"${name}" is neither an existing path nor a git revision`
            )
        }
        if (isPath) scopeArg = name
        else ref = name
    }

    const scope = scopeArg === null ? '.' : toScope(cwd, root, scopeArg)
    return { scope, ref, base: resolveBase(root, ref), full: false }
}

/**
 * Read `[scope]` for `--full`. There is nothing to diff, so a ref is an
 * error, and a single name must be an existing path.
 */
export function resolveFullTarget (
    cwd:string,
    root:string,
    positionals:string[]
):Target {
    if (positionals.length > 1) {
        throw new PreflightError(
            `unexpected argument ${JSON.stringify(positionals[1])}; ` +
            '--full takes no ref; usage: adversary --full [scope]'
        )
    }
    const scope = positionals.length ?
        toScope(cwd, root, positionals[0]) :
        '.'
    return { scope, ref: null, base: resolveBase(root, null), full: true }
}

function toScope (cwd:string, root:string, arg:string):string {
    const full = path.resolve(cwd, arg)
    if (!fs.existsSync(full)) {
        throw new PreflightError(`scope "${arg}" does not exist`)
    }
    const rel = path.relative(root, full)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new PreflightError(`scope "${arg}" is outside the repository`)
    }
    return rel.split(path.sep).join('/') || '.'
}

/**
 * The sha to diff against. A named ref (a branch, for example) is diffed
 * from `merge-base(HEAD, ref)`; a sha is used as given; no ref is `HEAD`.
 */
function resolveBase (root:string, ref:string|null):string {
    const head = resolveRevision(root, 'HEAD')
    if (head === null) throw new PreflightError('HEAD does not resolve')
    if (ref === null) return head
    const sha = resolveRevision(root, ref)
    if (sha === null) {
        throw new PreflightError(`ref "${ref}" does not resolve`)
    }
    if (!isNamedRef(root, ref)) return sha
    try {
        return git(root, ['merge-base', head, sha]).trim()
    } catch {
        throw new PreflightError(`"${ref}" has no merge-base with HEAD`)
    }
}

/** The commit sha `name` resolves to, or null. */
function resolveRevision (root:string, name:string):string|null {
    if (!name || name.startsWith('-')) return null
    try {
        return git(root, [
            'rev-parse', '--verify', '--quiet', `${name}^{commit}`
        ]).trim() || null
    } catch {
        return null
    }
}

function isNamedRef (root:string, name:string):boolean {
    try {
        return git(root, [
            'rev-parse', '--symbolic-full-name', name
        ]).trim() !== ''
    } catch {
        return false
    }
}

function git (cwd:string, args:string[]):string {
    return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
    })
}

export function gitRoot (cwd:string):string {
    try {
        return execFileSync('git', ['rev-parse', '--show-toplevel'], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        }).trim()
    } catch {
        throw new PreflightError('not inside a git repository')
    }
}

function findHarnesses (
    config:Config,
    envPath:string
):Partial<Record<Harness, string>> {
    const binaries:Partial<Record<Harness, string>> = {}
    const roles = [config.reviewer, config.verifier, config.reporter]
    for (const { harness } of roles) {
        if (binaries[harness]) continue
        const found = which(harness, envPath)
        if (!found) {
            throw new PreflightError(
                `harness binary "${harness}" was not found on PATH`
            )
        }
        binaries[harness] = found
    }
    return binaries
}

/**
 * The first executable file named `name` in the PATH directories.
 */
export function which (name:string, envPath:string):string|null {
    for (const dir of envPath.split(path.delimiter)) {
        if (!dir) continue
        const full = path.join(dir, name)
        try {
            if (!fs.statSync(full).isFile()) continue
            fs.accessSync(full, fs.constants.X_OK)
            return full
        } catch {
            // not here
        }
    }
    return null
}
