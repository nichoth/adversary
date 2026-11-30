/**
 * Line wrapping for the markdown files the CLI writes.
 *
 * Only a line longer than `MAX_LINE` is split, and only at a space, so
 * every break is a soft line break and the rendered text is the same.
 * Short lines are never joined. Fenced and indented code, tables,
 * headings, HTML blocks and link reference definitions are copied as
 * they are, since a break would change them. A line that holds a single
 * long word (a URL, say) stays over the limit.
 */

/** The longest line the wrapper writes, so lines break before col 80. */
export const MAX_LINE = 79

/** A table delimiter row, such as `| --- | :-: |` or `--- | ---`. */
const DELIMITER_ROW = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

interface Peeled {
    /** Quote markers, list markers and indent of the line itself */
    first:string;
    /** The same prefix for a continuation line: markers become spaces */
    cont:string;
    /** Indent after any leading quote markers */
    indent:number;
    /** Whether the line opens a list item */
    item:boolean;
    content:string;
}

/** Split a line into its container prefix and its content. */
function peel (line:string):Peeled {
    let rest = line
    let first = ''
    let cont = ''
    let indent = -1
    let item = false
    for (;;) {
        const quote = rest.match(/^ *> ?/)
        if (quote) {
            first += quote[0]
            cont += quote[0]
            rest = rest.slice(quote[0].length)
            continue
        }
        if (indent === -1) indent = rest.match(/^ */)![0].length
        const marker = rest.match(/^ *(?:[-+*]|\d{1,9}[.)]) +(?=\S)/)
        if (marker) {
            first += marker[0]
            cont += ' '.repeat(marker[0].length)
            rest = rest.slice(marker[0].length)
            item = true
            continue
        }
        break
    }
    const space = rest.match(/^ */)![0]
    return {
        first: first + space,
        cont: cont + space,
        indent,
        item,
        content: rest.slice(space.length),
    }
}

/** Markdown text with every line over `max` columns split at spaces. */
export function wrapMarkdown (text:string, max = MAX_LINE):string {
    const src = text.split('\n')
    const out:string[] = []
    let fence:{ char:string, len:number }|null = null
    // an HTML block or a table, which runs to the next blank line
    let verbatim = false
    // content column of the latest list item, for indented code
    let listCol = -1
    let prevBlank = true
    let inCode = false

    for (let i = 0; i < src.length; i++) {
        const line = src[i]
        const p = peel(line)

        if (fence) {
            out.push(line)
            const close = p.content.match(/^(`{3,}|~{3,})\s*$/)
            if (close && close[1][0] === fence.char &&
                close[1].length >= fence.len) {
                fence = null
            }
            continue
        }

        if (p.content.trim() === '') {
            out.push(line)
            verbatim = false
            prevBlank = true
            continue
        }

        const codeCol = (listCol >= 0 ? listCol : 0) + 4
        if (p.indent >= codeCol && (prevBlank || inCode)) {
            out.push(line)
            inCode = true
            prevBlank = false
            continue
        }
        inCode = false
        if (p.item) {
            listCol = p.first.length - p.first.match(/^(?: *> ?)*/)![0]
                .length
        } else if (p.indent === 0 && prevBlank) {
            listCol = -1
        }
        prevBlank = false

        const open = p.content.match(/^(`{3,}|~{3,})/)
        if (open) {
            fence = { char: open[1][0], len: open[1].length }
            out.push(line)
            continue
        }

        const next = i + 1 < src.length ? peel(src[i + 1]).content : ''
        if (p.content.startsWith('|') || p.content.startsWith('<') ||
            (DELIMITER_ROW.test(p.content) && p.content.includes('-')) ||
            (DELIMITER_ROW.test(next) && next.includes('|'))) {
            verbatim = true
        }

        if (verbatim || line.length <= max ||
            /^#{1,6}(\s|$)/.test(p.content) ||
            /^\[[^\]]+\]:/.test(p.content)) {
            out.push(line)
            continue
        }

        out.push(...wrapLine(p, max))
    }

    return out.join('\n')
}

/** Characters a backslash escapes in CommonMark. */
const ESCAPABLE = /^[!-/:-@[-`{-~]$/

interface Atom {
    /** The whitespace before the atom (empty for the first) */
    sep:string;
    text:string;
}

/**
 * Split content at the spaces where a break is possible: never inside a
 * code span, a link destination, or after a backslash escape.
 */
function atoms (content:string):Atom[] {
    const result:Atom[] = []
    let sep = ''
    let start = 0
    let i = 0
    const push = (end:number) => {
        if (end > start) result.push({ sep, text: content.slice(start, end) })
    }
    while (i < content.length) {
        const c = content[i]
        if (c === ' ') {
            push(i)
            let j = i
            while (content[j] === ' ') j++
            sep = content.slice(i, j)
            start = i = j
            continue
        }
        // an escape covers only ASCII punctuation; `\\ ` is a backslash
        if (c === '\\' && ESCAPABLE.test(content[i + 1] ?? '')) {
            i += 2
            continue
        }
        if (c === '`') {
            i = codeSpanEnd(content, i)
            continue
        }
        if (c === ']' && content[i + 1] === '(') {
            i = parenEnd(content, i + 1)
            continue
        }
        i++
    }
    push(content.length)
    return result
}

/** Index after the code span opened at `i`, or after its backticks. */
function codeSpanEnd (s:string, i:number):number {
    let n = i
    while (s[n] === '`') n++
    const run = n - i
    let j = n
    while (j < s.length) {
        if (s[j] !== '`') {
            j++
            continue
        }
        let k = j
        while (s[k] === '`') k++
        if (k - j === run) return k
        j = k
    }
    return n
}

/** Index after the `)` matching the `(` at `i`, or `i + 1`. */
function parenEnd (s:string, i:number):number {
    let depth = 0
    for (let j = i; j < s.length; j++) {
        if (s[j] === '\\') {
            j++
        } else if (s[j] === '(') {
            depth++
        } else if (s[j] === ')') {
            depth--
            if (depth === 0) return j + 1
        }
    }
    return i + 1
}

/**
 * Whether a line may start with `word`: not with a list or quote
 * marker, a heading, a fence, a table or HTML start, or a run of
 * `-`, `*`, `_`, `=` or `+` (thematic break or setext underline).
 */
function canStartLine (word:string):boolean {
    return !(/^[-*_=+]+$/.test(word) ||
        /^\d{1,9}[.)]$/.test(word) ||
        /^#{1,6}$/.test(word) ||
        /^(`{3,}|~{3,})/.test(word) ||
        /^[>|<]/.test(word))
}

function width (s:string):number {
    return [...s].length
}

/** One long line as several, each continuation under `p.cont`. */
function wrapLine (p:Peeled, max:number):string[] {
    const trail = p.content.match(/\s*$/)![0]
    const list = atoms(p.content.slice(0, p.content.length - trail.length))
    const canBreak = (k:number):boolean => {
        return k === list.length || (
            !list[k - 1].text.endsWith('\\') && canStartLine(list[k].text)
        )
    }

    const lines:string[] = []
    let start = 0
    while (start < list.length) {
        const prefix = start === 0 ? p.first : p.cont
        let used = width(prefix) + width(list[start].text)
        let best = -1
        for (let end = start + 1; end <= list.length; end++) {
            if (end > start + 1) {
                used += width(list[end - 1].sep) +
                    width(list[end - 1].text)
            }
            const fits = used <= max
            if (!fits && best !== -1) break
            if (!canBreak(end)) continue
            best = end
            if (!fits) break
        }
        if (best === -1) best = list.length
        const text = list.slice(start, best)
            .map((a, n) => (n === 0 ? '' : a.sep) + a.text)
            .join('')
        lines.push(prefix + text)
        start = best
    }
    lines[lines.length - 1] += trail
    return lines
}
