/**
 * argv for `claude` in print mode: read-only built-in tools, no MCP
 * servers, project settings only, no session saved to disk. Project
 * context files (CLAUDE.md) stay enabled. The prompt goes over stdin.
 * With `effort`, `--effort <level>`.
 */
export function claudeArgs (model:string, effort?:string):string[] {
    return [
        '--print',
        '--model', model,
        '--tools', 'Read,Grep,Glob',
        '--strict-mcp-config',
        '--mcp-config', '{"mcpServers":{}}',
        '--setting-sources', 'project',
        '--no-session-persistence',
        ...(effort ? ['--effort', effort] : [])
    ]
}
