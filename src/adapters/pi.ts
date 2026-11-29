/**
 * argv for `pi` in print mode: the configured model, read-only tools,
 * no session saved, and no MCP, extensions, or skills. Project context
 * files (AGENTS.md, CLAUDE.md) stay enabled. The prompt goes over stdin.
 * With `effort`, `--thinking <level>`.
 */
export function piArgs (model:string, effort?:string):string[] {
    return [
        '--print',
        '--model', model,
        '--tools', 'read,grep,find,ls',
        '--no-session',
        '--no-mcp',
        '--no-extensions',
        '--no-skills',
        ...(effort ? ['--thinking', effort] : [])
    ]
}
