/** Helpers shared by the event-stream parsers. */

/** `p` relative to `cwd` when it is inside it, `.` for `cwd` itself. */
export function relative (p:string, cwd:string|undefined):string {
    if (!cwd) return p
    const root = cwd.replace(/\/+$/, '')
    if (p === root) return '.'
    return p.startsWith(root + '/') ? p.slice(root.length + 1) : p
}

/** The parsed line, or `null` when it is not JSON. */
export function parseJson (line:string):unknown {
    try {
        return JSON.parse(line)
    } catch {
        return null
    }
}

export function isObject (v:unknown):v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}
