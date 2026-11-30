import type { Activity } from '../progress.js'
import { isObject, parseJson, relative } from './json.js'

/**
 * argv for `claude` in print mode with a `stream-json` event stream on
 * stdout (`--verbose` is required for it): read-only built-in tools, no
 * MCP servers, project settings only, no session saved to disk. Project
 * context files (CLAUDE.md) stay enabled. The prompt goes over stdin.
 * With `effort`, `--effort <level>`.
 */
export function claudeArgs (model:string, effort?:string):string[] {
    return [
        '--print',
        '--output-format', 'stream-json',
        '--verbose',
        '--model', model,
        '--tools', 'Read,Grep,Glob',
        '--strict-mcp-config',
        '--mcp-config', '{"mcpServers":{}}',
        '--setting-sources', 'project',
        '--no-session-persistence',
        ...(effort ? ['--effort', effort] : [])
    ]
}

/**
 * Activity from one line of claude's `stream-json` output. Each
 * `tool_use` item of an assistant message is a tool call (`read
 * <path>`, `grep "<pattern>" [path]`, `glob <pattern>`, or the
 * lowercased tool name); paths under `cwd` are made relative to it.
 * Thinking and text items are only a thinking marker, their text is
 * dropped. Anything that is not JSON or not a known event gives no
 * events.
 */
export function claudeEvents (line:string, cwd?:string):Activity[] {
    const event = parseJson(line)
    if (!isObject(event) || event.type !== 'assistant') return []
    const message = event.message
    if (!isObject(message) || !Array.isArray(message.content)) return []
    return message.content.flatMap((item:unknown):Activity[] => {
        if (!isObject(item)) return []
        switch (item.type) {
            case 'thinking':
            case 'redacted_thinking':
            case 'text':
                return [THINKING]
            case 'tool_use':
                if (typeof item.name !== 'string') return []
                return [toolActivity(item.name, item.input, cwd)]
            default:
                return []
        }
    })
}

/**
 * The final message of a `stream-json` run: the `result` text of the
 * last result event, or `null` when there is none, it is an error, or
 * it carries no text.
 */
export function claudeFinalMessage (stdout:string):string|null {
    const lines = stdout.split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
        const event = parseJson(lines[i] ?? '')
        if (!isObject(event) || event.type !== 'result') continue
        if (event.is_error === true) return null
        return typeof event.result === 'string' ? event.result : null
    }
    return null
}

const THINKING:Activity = { kind: 'thinking' }

function toolActivity (
    name:string,
    input:unknown,
    cwd:string|undefined
):Activity {
    const tool = name.toLowerCase()
    const args = isObject(input) ? input : {}
    const str = (key:string) => {
        const v = args[key]
        return typeof v === 'string' && v ? v : undefined
    }
    const where = (p:string|undefined) => p === undefined ?
        undefined :
        relative(p, cwd)
    let arg:string|undefined
    if (name === 'Read') {
        arg = where(str('file_path'))
    } else if (name === 'Grep') {
        const pattern = str('pattern')
        const dir = where(str('path'))
        arg = pattern === undefined ?
            undefined :
            [`"${pattern}"`, dir === '.' ? undefined : dir]
                .filter(Boolean)
                .join(' ')
    } else if (name === 'Glob') {
        const pattern = str('pattern')
        const dir = where(str('path'))
        arg = pattern === undefined || dir === undefined || dir === '.' ?
            pattern :
            `${dir}/${pattern}`
    }
    return arg === undefined ?
        { kind: 'tool', tool } :
        { kind: 'tool', tool, arg }
}
