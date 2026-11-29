/**
 * argv for `codex exec`: the configured model, a read-only sandbox, no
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
        '--model', model,
        '--sandbox', 'read-only',
        '--ephemeral',
        '--ignore-user-config',
        ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
        '--output-last-message', lastMessageFile,
        '-'
    ]
}
