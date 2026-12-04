import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type { InputKind, Mode } from './types.js'

export interface DiffInput {
    /** The sha diffed against. */
    base:string;
    /** Unified diff text, tracked changes then untracked files. */
    diff:string;
}

/**
 * The change from `base` to the working tree: staged and unstaged edits,
 * plus untracked non-ignored files as new-file diffs, limited to `scope`
 * (relative to `root`). `outDir` (relative to `root`) is always excluded.
 */
export function collectDiff (
    root:string,
    outDir:string,
    base:string,
    scope:string
):DiffInput {
    const pathspec = scopePathspec(root, outDir, scope)
    const tracked = git(root, ['diff', '--no-color', base, ...pathspec])
    const untracked = git(root, [
        'ls-files', '-z', '--others', '--exclude-standard', ...pathspec
    ]).split('\0').filter(Boolean)

    const added = untracked.map(file => newFileDiff(root, file))
    return { base, diff: [tracked, ...added].filter(Boolean).join('') }
}

export interface ReviewMaterial {
    mode:Mode;
    input:InputKind;
    /** How many files the input covers. */
    files:number;
    /**
     * Inline input: a unified diff, or the full text of every file.
     * Manifest input: the file list, plus a diff stat in diff mode.
     */
    text:string;
}

/**
 * What a session reviews: the diff from `base`, or, with `full` or when
 * that diff is empty, every reviewable file under the scope (full mode).
 * `null` when full mode finds nothing to review. When the inline text would exceed
 * `maxChars`, the result is a manifest instead, and agents read the
 * files with their own tools.
 */
export function collectInput (
    root:string,
    outDir:string,
    base:string,
    scope:string,
    maxChars:number,
    full = false
):ReviewMaterial|null {
    const diff = full ? '' : collectDiff(root, outDir, base, scope).diff
    if (diff) {
        // one `diff --git` header per file, tracked or untracked
        const count = diff.match(/^diff --git /gm)?.length ?? 0
        if (diff.length <= maxChars) {
            return { mode: 'diff', input: 'inline', files: count, text: diff }
        }
        return {
            mode: 'diff',
            input: 'manifest',
            files: count,
            text: diffManifest(root, outDir, base, scope)
        }
    }
    const files = collectFull(root, outDir, scope)
    if (!files.length) return null
    const text = files.map(renderFile).join('\n')
    const count = files.length
    if (text.length <= maxChars) {
        return { mode: 'full', input: 'inline', files: count, text }
    }
    return {
        mode: 'full',
        input: 'manifest',
        files: count,
        text: fileList(files.map(f => f.file))
    }
}

/**
 * Diff-mode manifest: the changed files, then a diff stat (lines added
 * and removed per file). Untracked files count every line as added.
 */
function diffManifest (
    root:string,
    outDir:string,
    base:string,
    scope:string
):string {
    const pathspec = scopePathspec(root, outDir, scope)
    const numstat = git(root, [
        'diff', '--numstat', '-z', '--no-renames', base, ...pathspec
    ])
    // with -z each record is "added\tremoved\tpath\0"
    const rows = numstat.split('\0').filter(Boolean).map(rec => {
        const [added, removed, ...rest] = rec.split('\t')
        return { file: rest.join('\t'), added, removed }
    })
    const untracked = git(root, [
        'ls-files', '-z', '--others', '--exclude-standard', ...pathspec
    ]).split('\0').filter(Boolean)
    for (const file of untracked) {
        rows.push({ file, added: addedLines(root, file), removed: '0' })
    }
    const stat = rows.map(r => `${r.added}\t${r.removed}\t${r.file}`)
    return [
        fileList(rows.map(r => r.file)),
        '',
        '## Diff stat',
        '',
        'Lines added, lines removed, and path, one file per line ' +
            '(`-` for binary files).',
        '',
        '```',
        ...stat,
        '```'
    ].join('\n')
}

/** Line count of an untracked file, or `-` when it looks binary. */
function addedLines (root:string, file:string):string {
    let bytes:Buffer
    try {
        bytes = fs.readFileSync(path.join(root, file))
    } catch {
        return '-'
    }
    if (bytes.subarray(0, 8192).includes(0)) return '-'
    const text = bytes.toString('utf8')
    if (!text) return '0'
    return String(text.split('\n').length - (text.endsWith('\n') ? 1 : 0))
}

function fileList (files:string[]):string {
    return ['## Files', '', ...files.map(f => `- \`${f}\``)].join('\n')
}

export interface FileInput {
    /** Path relative to the root, `/`-separated. */
    file:string;
    content:string;
}

/**
 * Full mode: every file from `git ls-files --cached --others
 * --exclude-standard` under the scope, minus `outDir`, binary files
 * (a NUL byte in the first 8 KB), lockfiles, minified files, and empty
 * files.
 */
export function collectFull (
    root:string,
    outDir:string,
    scope:string
):FileInput[] {
    const listed = git(root, [
        'ls-files', '-z', '--cached', '--others', '--exclude-standard',
        ...scopePathspec(root, outDir, scope)
    ]).split('\0').filter(Boolean)

    const out:FileInput[] = []
    // a file both staged and present in the work tree is listed once
    for (const file of [...new Set(listed)].sort()) {
        if (isLockfile(file) || isMinified(file)) continue
        const full = path.join(root, file)
        let stat:fs.Stats
        try {
            stat = fs.lstatSync(full)
        } catch {
            continue
        }
        // skip symlinks, submodules (directories), and empty files
        if (!stat.isFile() || stat.size === 0) continue
        const bytes = fs.readFileSync(full)
        if (bytes.subarray(0, 8192).includes(0)) continue
        out.push({ file, content: bytes.toString('utf8') })
    }
    return out
}

const LOCKFILES = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lock',
    'bun.lockb',
    'deno.lock',
    'Cargo.lock',
    'Gemfile.lock',
    'poetry.lock',
    'Pipfile.lock',
    'uv.lock',
    'pdm.lock',
    'composer.lock',
    'go.sum',
    'flake.lock',
    'mix.lock',
    'pubspec.lock',
    'Podfile.lock',
    'Package.resolved',
    'packages.lock.json',
    'gradle.lockfile'
])

function isLockfile (file:string):boolean {
    return LOCKFILES.has(path.posix.basename(file))
}

function isMinified (file:string):boolean {
    return /[.-]min\.(js|mjs|cjs|css)$/i.test(file)
}

/**
 * One file as a markdown section. The fence is longer than any backtick
 * run in the content, so the content cannot close it.
 */
function renderFile (f:FileInput):string {
    const runs = f.content.match(/`+/g) ?? []
    const longest = Math.max(2, ...runs.map(r => r.length))
    const fence = '`'.repeat(longest + 1)
    return [
        `## File: ${f.file}`,
        '',
        fence,
        f.content.replace(/\n$/, ''),
        fence,
        ''
    ].join('\n')
}

/** The scope, minus `outDir`, as `git` pathspec arguments. */
function scopePathspec (root:string, outDir:string, scope:string):string[] {
    return [
        '--',
        // `:(top)` with an empty path is the whole tree; `.` matches nothing
        `:(top,literal)${scope === '.' ? '' : scope}`,
        `:(top,exclude)${toPathspec(root, outDir)}`
    ]
}

/** `outDir` relative to the root, in pathspec form. */
function toPathspec (root:string, outDir:string):string {
    const rel = path.relative(root, path.resolve(root, outDir))
    return rel.split(path.sep).join('/') || '.'
}

function newFileDiff (root:string, file:string):string {
    // `git diff --no-index` exits 1 when the files differ
    try {
        return git(root, [
            'diff', '--no-color', '--no-index', '--', '/dev/null', file
        ])
    } catch (err) {
        const out = (err as { stdout?:string }).stdout
        if (typeof out === 'string') return out
        throw err
    }
}

function git (cwd:string, args:string[]):string {
    return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 256,
        stdio: ['ignore', 'pipe', 'pipe']
    })
}
