import type { Harness } from './config.js'

/**
 * Effort (reasoning) levels each harness accepts. Config validation
 * checks `effort` against these. Update them here when a harness
 * changes its levels.
 */
export const EFFORTS:Record<Harness, readonly string[]> = {
    claude: ['low', 'medium', 'high', 'xhigh', 'max'],
    codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
}

/**
 * Full Claude model IDs offered by `adversary init` for the claude
 * harness. Update by hand when Claude models are released.
 */
export const CLAUDE_MODELS:readonly string[] = [
    'claude-fable-5-2',
    'claude-opus-5-6',
    'claude-opus-5-5',
    'claude-sonnet-5-6',
    'claude-sonnet-5-5',
    'claude-haiku-5-5'
]
