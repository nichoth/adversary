/**
 * argv for `codex exec`: the configured model, a read-only sandbox, no
 * session files, and no user config (the only reliable way to keep user
 * MCP servers out). The final message is written to `lastMessageFile`
 * rather than scraped from stdout. `-` reads the prompt from stdin.
 * Project context files (AGENTS.md) stay enabled.
 */
export function codexArgs (model:string, lastMessageFile:string):string[] {
    return [
        'exec',
        '--model', model,
        '--sandbox', 'read-only',
        '--ephemeral',
        '--ignore-user-config',
        '--output-last-message', lastMessageFile,
        '-'
    ]
}
