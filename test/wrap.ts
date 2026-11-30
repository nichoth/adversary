import { test } from '@substrate-system/tapzero'
import yaml from 'js-yaml'
import { renderReport } from '../src/report.js'
import { wrapMarkdown, MAX_LINE } from '../src/wrap.js'
import { mulberry32 } from './helpers/random.js'

/** Text that would start a new block if it began a line. */
const BLOCK_START = new RegExp([
    '#{1,6}(\\s|$)',
    '>',
    '[-+*](\\s|$)',
    '\\d{1,9}[.)](\\s|$)',
    '`{3,}',
    '~{3,}',
    '\\|',
    '<',
    '=+\\s*$',
    '([-*_])\\s*(\\2\\s*){2,}$',
].map(p => '(?:' + p + ')').join('|').replace(/^/, '^(?:') + ')')

const WORDS = [
    'the', 'ledger', 'verifier', 'persona', 'iteration', 'finding',
    'session', 'cleanup', 'archive', 'recipient', 'generator', 'a', 'is',
]

/** A paragraph of plain words, `n` words long. */
function prose (n:number, offset = 0):string {
    const out:string[] = []
    for (let i = 0; i < n; i++) out.push(WORDS[(i + offset) % WORDS.length])
    return out.join(' ')
}

/** Long enough that the next word must go on a new line. */
const FILL = prose(13)

function lines (text:string):string[] {
    return text.split('\n')
}

function longest (text:string):number {
    return Math.max(...lines(text).map(l => [...l].length))
}

test('text with no line over the limit is unchanged', t => {
    const text = [
        '# Title',
        '',
        prose(10),
        '',
        '- ' + prose(8),
        '',
        '> ' + prose(8),
    ].join('\n')
    t.equal(wrapMarkdown(text), text, 'same text')
})

test('a long paragraph breaks only at spaces, under the limit', t => {
    const text = prose(60)
    const out = wrapMarkdown(text)
    t.ok(lines(out).length > 1, 'more than one line')
    t.ok(longest(out) <= MAX_LINE, 'every line fits')
    t.equal(lines(out).join(' '), text, 'joining the lines gives the input')
})

test('bold text that crosses a break keeps its delimiters', t => {
    const text = '**Cleanup on failure paths.** ' + prose(10) +
        ' **one bold span that is long enough to be split across ' +
        'the line break here** ' + prose(12)
    const out = wrapMarkdown(text)
    t.ok(longest(out) <= MAX_LINE, 'every line fits')
    t.equal(lines(out).join(' '), text, 'only spaces became breaks')
    for (const line of lines(out)) {
        t.ok(!/^\*\*\s/.test(line), 'no line starts with a bare `**`')
        t.ok(!/\s\*\*$/.test(line), 'no line ends with a bare `**`')
    }
})

test('a code span is never split', t => {
    const span = '`for (let i = 0; i <= items.length; i++) use(items)`'
    const text = prose(9) + ' ' + span + ' ' + prose(20)
    const out = wrapMarkdown(text)
    t.ok(lines(out).some(l => l.includes(span)), 'span on one line')
    t.equal(lines(out).join(' '), text, 'only spaces became breaks')
})

test('a link destination is never split', t => {
    const link = '[the report](reviewer_01/auditor.md "Auditor report")'
    // the first space that would fit is inside the link title
    const text = 'x'.repeat(40) + ' ' + link + ' ' + prose(20)
    const out = wrapMarkdown(text)
    t.ok(lines(out).some(l => l.includes('](reviewer_01/auditor.md ' +
        '"Auditor report")')), 'destination and title on one line')
    t.equal(lines(out).join(' '), text, 'only spaces became breaks')
})

test('no new line starts with text that would open a block', t => {
    const risky = [
        '-', '+', '*', '1.', '2)', '#', '##', '>', '|', '<div>',
        '===', '---', '***', '```', '~~~',
    ]
    for (const word of risky) {
        const text = FILL + ' ' + word + ' ' + prose(12)
        const out = wrapMarkdown(text)
        t.equal(lines(out).join(' '), text, `${word}: only spaces broke`)
        const starts = lines(out).slice(1).filter(l => BLOCK_START.test(l))
        t.deepEqual(starts, [], `${word}: no line opens a block`)
    }
})

test('no break after a backslash, which would be a hard break', t => {
    // `a\\` ends at column 79, so the natural break is right after it
    const text = 'x'.repeat(76) + ' a\\ ' + prose(20)
    const out = wrapMarkdown(text)
    t.equal(lines(out).join(' '), text, 'only spaces became breaks')
    t.ok(lines(out).every(l => !l.endsWith('\\')),
        'no line ends with a backslash')
})

test('a trailing hard break stays on the last piece only', t => {
    const text = prose(30) + '  \n' + prose(5)
    const out = lines(wrapMarkdown(text))
    const hard = out.filter(l => / {2}$/.test(l))
    t.equal(hard.length, 1, 'one hard break')
    t.ok(out[out.indexOf(hard[0]) + 1] === prose(5),
        'it is before the next input line')
    t.ok(out.every(l => !/[^ ] $/.test(l)), 'no single trailing space')
})

test('list item lines continue at the content column', t => {
    const cases:[string, string][] = [
        ['- ', '  '],
        ['* ', '  '],
        ['1. ', '   '],
        ['10. ', '    '],
        ['  - ', '    '],
        ['- [ ] ', '  '],
    ]
    for (const [marker, indent] of cases) {
        const out = lines(wrapMarkdown(marker + prose(40)))
        t.ok(out.length > 1, `${marker}: wrapped`)
        t.ok(out[0].startsWith(marker), `${marker}: first line kept`)
        t.ok(out.slice(1).every(l => {
            return l.startsWith(indent) && l[indent.length] !== ' '
        }), `${marker}: continuation at column ${indent.length}`)
        t.ok(out.every(l => l.length <= MAX_LINE), `${marker}: fits`)
    }
})

test('blockquote lines continue with the quote prefix', t => {
    const cases:[string, string][] = [
        ['> ', '> '],
        ['> > ', '> > '],
        ['> - ', '>   '],
        ['- > ', '  > '],
    ]
    for (const [prefix, cont] of cases) {
        const out = lines(wrapMarkdown(prefix + prose(40)))
        t.ok(out.length > 1, `${prefix}: wrapped`)
        t.ok(out.slice(1).every(l => {
            return l.startsWith(cont) && l[cont.length] !== ' '
        }), `${prefix}: continuation starts with "${cont}"`)
        t.ok(out.every(l => l.length <= MAX_LINE), `${prefix}: fits`)
    }
})

test('code, tables, headings and HTML are copied as they are', t => {
    const long = prose(30)
    const blocks = [
        ['```ts', long, '```'].join('\n'),
        ['~~~', long, '~~~'].join('\n'),
        ['- item', '', '  ```', '  ' + long, '  ```'].join('\n'),
        ['> ```', '> ' + long, '> ```'].join('\n'),
        ['para', '', '    ' + long].join('\n'),
        ['| a | b |', '| --- | --- |', `| ${long} | x |`].join('\n'),
        ['a | b', '--- | ---', `${long} | x`].join('\n'),
        '### AUD-01: ' + long,
        ['<details>', long, '</details>'].join('\n'),
        `[ref]: https://example.com/a "${long}"`,
    ]
    for (const block of blocks) {
        t.equal(wrapMarkdown(block), block, block.split('\n')[0])
    }
})

test('text after a fenced block is wrapped again', t => {
    const text = ['```', prose(30), '```', '', prose(30)].join('\n')
    const out = lines(wrapMarkdown(text))
    t.equal(out[1], prose(30), 'code kept')
    t.ok(out.slice(4).every(l => l.length <= MAX_LINE), 'prose wrapped')
})

test('a word longer than the limit gets a line of its own', t => {
    const url = 'https://example.com/' + 'x'.repeat(90)
    const text = prose(5) + ' ' + url + ' ' + prose(5)
    const out = lines(wrapMarkdown(text))
    t.deepEqual(out, [prose(5), url, prose(5)], 'three lines')
})

test('wrapping twice is the same as wrapping once', t => {
    for (let seed = 1; seed <= 300; seed++) {
        const doc = randomDoc(seed)
        const once = wrapMarkdown(doc)
        if (wrapMarkdown(once) !== once) {
            t.fail(`seed ${seed} is not idempotent`)
            return
        }
    }
    t.ok(true, 'idempotent for every seed')
})

test('random documents: lines fit and no block opens', t => {
    for (let seed = 1; seed <= 300; seed++) {
        const doc = randomDoc(seed)
        const out = wrapMarkdown(doc)
        for (const line of lines(out)) {
            const content = line.replace(/^(?: *> ?)*(?: *[-*]|\d+\.)? */,
                '')
            const words = content.trim().split(/ +/)
            if (line.length > MAX_LINE && words.length > 1) {
                t.fail(`seed ${seed}: line too long: ${line}`)
                return
            }
        }
        if (flatten(out) !== flatten(doc)) {
            t.fail(`seed ${seed}: text changed`)
            return
        }
        if (openers(out) !== openers(doc)) {
            t.fail(`seed ${seed}: a new line opens a block`)
            return
        }
    }
    t.ok(true, 'every seed holds')
})

test('renderReport wraps the body and the frontmatter', t => {
    const title = prose(25)
    const out = renderReport({ id: 'AUD-01', title }, prose(60))
    t.ok(longest(out) <= MAX_LINE, 'every line fits')
    const m = out.match(/^---\n([\s\S]*?)\n---\n/)
    const front = yaml.safeLoad(m?.[1] ?? '') as Record<string, unknown>
    t.equal(front.title, title, 'frontmatter loads back the same')
})

/** Every word of a document, in order, without prefixes. */
function flatten (text:string):string {
    return lines(text)
        .map(l => l.replace(/^(?: *> ?)*/, ''))
        .join(' ')
        .split(/\s+/)
        .filter(w => w && w !== '>')
        .join(' ')
}

/** How many lines open a block, once their quote markers are gone. */
function openers (text:string):number {
    return lines(text).filter(l => {
        return BLOCK_START.test(l.replace(/^(?: *> ?)*\s*/, ''))
    }).length
}

const RISKY = [
    '-', '+', '*', '1.', '3)', '#', '>', '|', '<b>', '===', '---',
    '~~~', '**bold', 'text**', '`a b c`', 'ends\\', '[link text](a.md)',
]

function randomDoc (seed:number):string {
    const rand = mulberry32(seed)
    const pick = <T>(xs:T[]):T => xs[Math.floor(rand() * xs.length)]
    const para = () => {
        const n = 5 + Math.floor(rand() * 40)
        const words:string[] = []
        for (let i = 0; i < n; i++) {
            words.push(rand() < 0.2 ? pick(RISKY) : pick(WORDS))
        }
        // a paragraph must not start with a block marker itself
        return 'start ' + words.join(' ')
    }
    const blocks:string[] = []
    const count = 1 + Math.floor(rand() * 6)
    for (let i = 0; i < count; i++) {
        const prefix = pick(['', '', '- ', '1. ', '> ', '> - ', '  - '])
        blocks.push(prefix + para())
    }
    return blocks.join('\n\n')
}
