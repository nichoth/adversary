import type { Activity } from '../progress.js'

/**
 * argv for `codex exec --json` (JSONL events on stdout, read by
 * `codexEvents`): the configured model, a read-only sandbox, no
 * session files, and no user config (the only reliable way to keep user
 * MCP servers out). The final message is written to `lastMessageFile`
 * rather than scraped from stdout. `-` reads the prompt from stdin.
 * Project context files (AGENTS.md) stay enabled. With `effort`, a
 * `-c model_reasoning_effort=<level>` override, which codex applies
 * even with `--ignore-user-config`.
 */
export function codexArgs (
    model:string,
    effort:string|undefined,
    lastMessageFile:string
):string[] {
    return [
        'exec',
        '--json',
        '--model', model,
        '--sandbox', 'read-only',
        '--ephemeral',
        '--ignore-user-config',
        ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
        '--output-last-message', lastMessageFile,
        '-'
    ]
}

/**
 * Activity from one line of `codex exec --json`. A started
 * `command_execution` item is a tool call, described by the shell
 * command it runs; reasoning and model text are only a thinking marker,
 * their text is dropped. Anything that is not JSON or not a known event
 * gives no events.
 */
export function codexEvents (line:string):Activity[] {
    const event = parseJson(line)
    if (!isObject(event)) return []
    if (event.type === 'turn.started') return [THINKING]
    if (typeof event.type !== 'string' || !event.type.startsWith('item.')) {
        return []
    }
    const item = event.item
    if (!isObject(item)) return []
    switch (item.type) {
        case 'reasoning':
        case 'agent_message':
            return [THINKING]
        case 'command_execution':
            if (event.type !== 'item.started') return []
            if (typeof item.command !== 'string') return []
            return [shellActivity(item.command)]
        case 'web_search':
            if (event.type !== 'item.started') return []
            return typeof item.query === 'string' ?
                [{ kind: 'tool', tool: 'search', arg: item.query }] :
                []
        default:
            return []
    }
}

const THINKING:Activity = { kind: 'thinking' }

function parseJson (line:string):unknown {
    try {
        return JSON.parse(line)
    } catch {
        return null
    }
}

function isObject (v:unknown):v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const SHELLS = new Set(['sh', 'bash', 'zsh'])
const READERS = new Set([
    'cat', 'head', 'tail', 'sed', 'nl', 'less', 'more', 'bat', 'wc'
])
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag'])
const LISTERS = new Set(['ls', 'find', 'fd', 'tree'])
/** grep and rg flags that take the next word as their value. */
const VALUE_FLAGS = new Set([
    '-e', '-f', '-m', '-A', '-B', '-C', '-g', '-t', '-T',
    '--glob', '--type', '--type-not', '--max-count', '--regexp'
])

/**
 * The tool and main argument of a shell command: `read <path>`,
 * `grep "<pattern>" [paths]`, `list <dir>`, or `run <command>`. A
 * `<shell> -lc '<script>'` wrapper is unwrapped, and only the first
 * command of a pipeline or list is described.
 */
function shellActivity (command:string):Activity {
    let words = firstCommand(command)
    const shell = words[0]?.split('/').pop() ?? ''
    if (SHELLS.has(shell) && /^-\w*c$/.test(words[1] ?? '') && words[2]) {
        command = words[2]
        words = firstCommand(command)
    }
    if (words[0] === 'git' && words[1] === 'grep') words = words.slice(1)
    const name = words[0]?.split('/').pop() ?? ''
    const rest = words.slice(1)

    if (READERS.has(name)) {
        const args = operands(rest)
        const file = args[args.length - 1]
        if (file) return { kind: 'tool', tool: 'read', arg: file }
    }
    if (name === 'rg' && rest.includes('--files')) {
        return { kind: 'tool', tool: 'list', arg: operands(rest)[0] ?? '.' }
    }
    if (SEARCHERS.has(name)) {
        const explicit = rest.indexOf('-e')
        const args = operands(rest)
        const pattern = explicit !== -1 ? rest[explicit + 1] : args.shift()
        if (pattern !== undefined) {
            const paths = args.length ? ' ' + args.join(' ') : ''
            return { kind: 'tool', tool: 'grep', arg: `"${pattern}"${paths}` }
        }
    }
    if (LISTERS.has(name)) {
        return { kind: 'tool', tool: 'list', arg: operands(rest)[0] ?? '.' }
    }
    const firstLine = command.trim().split('\n')[0] ?? ''
    return { kind: 'tool', tool: 'run', arg: firstLine }
}

/** Words that are not flags, skipping the values of known flags. */
function operands (words:string[]):string[] {
    const out:string[] = []
    for (let i = 0; i < words.length; i++) {
        const w = words[i]!
        if (VALUE_FLAGS.has(w)) {
            i += 1
            continue
        }
        if (w.startsWith('-') && w !== '-') continue
        out.push(w)
    }
    return out
}

/**
 * The words of the first command in `script`: split on blanks, with
 * single quotes, double quotes, and backslashes honoured, stopping at
 * an unquoted `|`, `&`, `;`, or newline.
 */
function firstCommand (script:string):string[] {
    const words:string[] = []
    let word = ''
    let inWord = false
    let quote:'"'|'\''|null = null
    for (let i = 0; i < script.length; i++) {
        const c = script[i]!
        if (quote === '\'') {
            if (c === '\'') quote = null
            else word += c
            continue
        }
        if (quote === '"') {
            if (c === '"') quote = null
            else if (c === '\\' && i + 1 < script.length) word += script[++i]
            else word += c
            continue
        }
        if (c === '\'' || c === '"') {
            quote = c
            inWord = true
        } else if (c === '\\' && i + 1 < script.length) {
            word += script[++i]
            inWord = true
        } else if ('|&;\n'.includes(c)) {
            break
        } else if (c === ' ' || c === '\t') {
            if (inWord) words.push(word)
            word = ''
            inWord = false
        } else {
            word += c
            inWord = true
        }
    }
    if (inWord) words.push(word)
    return words
}
