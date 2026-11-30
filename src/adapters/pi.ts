import type { Activity } from '../progress.js'
import { isObject, parseJson, relative } from './json.js'

/**
 * argv for `pi` in print mode with a JSON event stream on stdout
 * (`--mode json`): the configured model, read-only tools, no session
 * saved, and no MCP, extensions, or skills. Project context files
 * (AGENTS.md, CLAUDE.md) stay enabled. The prompt goes over stdin.
 * With `effort`, `--thinking <level>`.
 */
export function piArgs (model:string, effort?:string):string[] {
    return [
        '--print',
        '--mode', 'json',
        '--model', model,
        '--tools', 'read,grep,find,ls',
        '--no-session',
        '--no-mcp',
        '--no-extensions',
        '--no-skills',
        ...(effort ? ['--thinking', effort] : [])
    ]
}

/**
 * Activity from one line of pi's `--mode json` output. A
 * `tool_execution_start` event is a tool call (`read <path>`, `grep
 * "<pattern>" [path]`, `find [path/]<pattern>`, `list <path>`, or the
 * tool name); paths under `cwd` are made relative to it. The start of
 * a thinking or text block is a thinking marker, its text is dropped.
 * Anything that is not JSON or not a known event gives no events.
 */
export function piEvents (line:string, cwd?:string):Activity[] {
    const event = parseJson(line)
    if (!isObject(event)) return []
    if (event.type === 'message_update') {
        const update = event.assistantMessageEvent
        if (!isObject(update)) return []
        const starts = update.type === 'thinking_start' ||
            update.type === 'text_start'
        return starts ? [THINKING] : []
    }
    if (event.type === 'tool_execution_start') {
        if (typeof event.toolName !== 'string') return []
        return [toolActivity(event.toolName, event.args, cwd)]
    }
    return []
}

/**
 * The final message of a `--mode json` run: the text blocks of the
 * last assistant `message_end`, joined. `null` when there is none, it
 * ended in an error or an abort (pi still exits 0 then), or it has no
 * text.
 */
export function piFinalMessage (stdout:string):string|null {
    const lines = stdout.split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
        const event = parseJson(lines[i] ?? '')
        if (!isObject(event) || event.type !== 'message_end') continue
        const message = event.message
        if (!isObject(message) || message.role !== 'assistant') continue
        if (message.stopReason === 'error') return null
        if (message.stopReason === 'aborted') return null
        if (!Array.isArray(message.content)) return null
        const text = message.content
            .filter(isObject)
            .filter(item => item.type === 'text')
            .map(item => item.text)
            .filter((t):t is string => typeof t === 'string')
            .join('')
        return text || null
    }
    return null
}

const THINKING:Activity = { kind: 'thinking' }

function toolActivity (
    name:string,
    input:unknown,
    cwd:string|undefined
):Activity {
    const args = isObject(input) ? input : {}
    const str = (key:string) => {
        const v = args[key]
        return typeof v === 'string' && v ? v : undefined
    }
    const p = str('path')
    const dir = p === undefined ? undefined : relative(p, cwd)
    const inDir = dir === undefined || dir === '.' ? undefined : dir
    const pattern = str('pattern')
    let tool = name
    let arg:string|undefined
    if (name === 'read') {
        arg = dir
    } else if (name === 'grep') {
        arg = pattern === undefined ?
            undefined :
            [`"${pattern}"`, inDir].filter(Boolean).join(' ')
    } else if (name === 'find') {
        arg = pattern === undefined || inDir === undefined ?
            pattern :
            `${inDir}/${pattern}`
    } else if (name === 'ls') {
        tool = 'list'
        arg = dir ?? '.'
    }
    return arg === undefined ?
        { kind: 'tool', tool } :
        { kind: 'tool', tool, arg }
}
