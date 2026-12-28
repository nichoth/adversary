import yaml from 'js-yaml'
import { MAX_LINE, wrapMarkdown } from './wrap.js'
import type {
    Bookkeeping,
    FindingFrontmatter,
    Likelihood,
    PersonaName,
    PersonaVerdict,
    Ruling,
    Severity,
    PersonaReportFrontmatter,
    VerifierReportFrontmatter,
    VerifierRuling,
} from './types.js'

/** Model output that is not a report the CLI can read. */
export class ReportError extends Error {
    name = 'ReportError'
}

export interface ParsedReport {
    frontmatter:Record<string, unknown>;
    body:string;
}

/**
 * Split a report into YAML frontmatter and markdown body. Text before
 * the opening `---` (and a fence wrapping the whole report) is dropped.
 */
export function parseReport (text:string):ParsedReport {
    const lines = unfence(text).split('\n')
    const open = lines.findIndex(l => l.trim() === '---')
    if (open === -1) throw new ReportError('no YAML frontmatter')
    const close = lines.findIndex((l, i) => i > open && l.trim() === '---')
    if (close === -1) throw new ReportError('frontmatter is not closed')

    let front:unknown
    try {
        // safeLoad: model output must not construct JS types
        front = yaml.safeLoad(lines.slice(open + 1, close).join('\n'))
    } catch (err) {
        throw new ReportError(
            `frontmatter does not parse: ${(err as Error).message}`
        )
    }
    if (!isRecord(front)) {
        throw new ReportError('frontmatter is not a mapping')
    }
    const body = lines.slice(close + 1).join('\n').replace(/^\n+/, '')
    return { frontmatter: front, body }
}

function unfence (text:string):string {
    const trimmed = text.trim()
    const m = trimmed.match(/^```[\w-]*\n([\s\S]*)\n```$/)
    return m ? m[1] : trimmed
}

function isRecord (v:unknown):v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const VERDICTS = ['approve', 'conditional', 'reject']
const SEVERITIES = ['critical', 'warning', 'info']
const RULINGS = ['confirmed', 'refuted', 'unproven']
const LIKELIHOODS = ['likely', 'rare', 'contrived']

function required (f:Record<string, unknown>, key:string):unknown {
    if (!(key in f) || f[key] === undefined) {
        throw new ReportError(`missing required key \`${key}\``)
    }
    return f[key]
}

function list (v:unknown, key:string):unknown[] {
    if (v === null) return []
    if (!Array.isArray(v)) throw new ReportError(`\`${key}\` is not a list`)
    return v
}

function idList (v:unknown, key:string):string[] {
    const items = list(v, key)
    for (const item of items) {
        if (typeof item !== 'string') {
            throw new ReportError(`\`${key}\` holds a non-string ID`)
        }
    }
    return items as string[]
}

function oneOf (v:unknown, allowed:string[], what:string):string {
    if (typeof v !== 'string' || !allowed.includes(v)) {
        throw new ReportError(
            `${what} must be one of ${allowed.join(', ')}, ` +
            `not ${JSON.stringify(v)}`
        )
    }
    return v
}

function findingOf (v:unknown, i:number):FindingFrontmatter {
    const where = `findings[${i}]`
    if (!isRecord(v)) throw new ReportError(`${where} is not a mapping`)
    const text = (key:string):string => {
        const value = required(v, key)
        if (typeof value !== 'string' || !value.trim()) {
            throw new ReportError(`${where}.${key} must be a non-empty string`)
        }
        return value
    }
    const id = text('id')
    const line = required(v, 'line')
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 0) {
        throw new ReportError(`${id}: \`line\` must be a line number`)
    }
    return {
        id,
        severity: oneOf(required(v, 'severity'), SEVERITIES,
            `${id}: \`severity\``) as Severity,
        title: text('title'),
        file: text('file'),
        line,
    }
}

/**
 * Persona frontmatter with the CLI's bookkeeping keys. Bookkeeping wins
 * over anything the model wrote under the same name. Throws a
 * `ReportError` when a required key is missing or has the wrong shape.
 */
export function personaFrontmatter (
    parsed:ParsedReport,
    persona:PersonaName,
    keys:Bookkeeping
):PersonaReportFrontmatter {
    const f = parsed.frontmatter
    return {
        persona,
        ...keys,
        verdict: oneOf(required(f, 'verdict'), VERDICTS, '`verdict`') as
            PersonaVerdict,
        findings: list(required(f, 'findings'), 'findings').map(findingOf),
        defended: idList(required(f, 'defended'), 'defended'),
        withdrawn: idList(required(f, 'withdrawn'), 'withdrawn'),
    }
}

/** What a persona report is checked against, from the ledger so far. */
export interface PersonaRules {
    /** Finding ID prefix, e.g. `AUD`. */
    prefix:string;
    /** The number new IDs must start from. */
    nextId:number;
    /** Every ID the persona filed in earlier iterations. */
    known:string[];
    /** The persona's confirmed IDs. */
    confirmed:string[];
    maxFindings:number;
}

/**
 * Check a persona report against the rules for its iteration: IDs use
 * the persona's prefix, new IDs are not reused and are numbered from
 * `nextId`, confirmed IDs are not re-filed, every frontmatter ID has a
 * body section, and new findings do not exceed `maxFindings`. Disputed
 * IDs left unaddressed are checked separately, by `unaddressed`.
 */
export function checkPersona (
    front:PersonaReportFrontmatter,
    body:string,
    rules:PersonaRules
):void {
    const pattern = new RegExp(`^${rules.prefix}-(\\d{2,})$`)
    const confirmed = new Set(rules.confirmed)
    const known = new Set(rules.known)
    const seen = new Set<string>()
    const numbers:number[] = []
    for (const { id } of front.findings) {
        const m = id.match(pattern)
        if (!m) {
            throw new ReportError(
                `${id} does not use the prefix ${rules.prefix}-`
            )
        }
        if (confirmed.has(id)) {
            throw new ReportError(`${id} is already confirmed; ` +
                'never re-file a confirmed finding')
        }
        if (known.has(id) || seen.has(id)) {
            throw new ReportError(`${id} is already used; ` +
                'number new findings from the next free ID')
        }
        seen.add(id)
        numbers.push(Number(m[1]))
    }
    if (front.findings.length > rules.maxFindings) {
        throw new ReportError(
            `${front.findings.length} new findings; ` +
            `at most ${rules.maxFindings} are allowed`
        )
    }
    numbers.sort((a, b) => a - b)
    if (numbers.some((n, i) => n !== rules.nextId + i)) {
        throw new ReportError('new finding IDs must be numbered in order ' +
            `from ${rules.prefix}-${String(rules.nextId).padStart(2, '0')}`)
    }
    const sections = extractSections(body)
    for (const id of [...seen, ...front.defended]) {
        if (!sections.has(id)) {
            throw new ReportError(`${id} has no \`## ${id}\` body section`)
        }
    }
}

/**
 * Verifier frontmatter with the CLI's bookkeeping keys. Throws a
 * `ReportError` unless `rulings` maps each ID to a valid ruling, with a
 * `likelihood` on every `confirmed` and a `severity` only on `confirmed`.
 */
export function verifierFrontmatter (
    parsed:ParsedReport,
    keys:Bookkeeping
):VerifierReportFrontmatter {
    const raw = required(parsed.frontmatter, 'rulings') ?? {}
    if (!isRecord(raw)) {
        throw new ReportError('`rulings` is not a mapping')
    }
    const rulings:Record<string, VerifierRuling> = {}
    for (const [id, value] of Object.entries(raw)) {
        if (!isRecord(value)) {
            throw new ReportError(`${id}: ruling is not a mapping`)
        }
        const ruling = oneOf(value.ruling, RULINGS, `${id}: \`ruling\``) as
            Ruling
        if (ruling !== 'confirmed') {
            for (const name of ['severity', 'likelihood']) {
                if (value[name] === undefined || value[name] === null) {
                    continue
                }
                throw new ReportError(
                    `${id}: \`${name}\` is allowed only on \`confirmed\``
                )
            }
            rulings[id] = { ruling }
            continue
        }
        const entry:VerifierRuling = { ruling }
        if (value.severity !== undefined && value.severity !== null) {
            entry.severity = oneOf(value.severity, SEVERITIES,
                `${id}: \`severity\``) as Severity
        }
        if (value.likelihood === undefined || value.likelihood === null) {
            throw new ReportError(
                `${id}: a \`confirmed\` ruling needs a \`likelihood\`: ` +
                `one of ${LIKELIHOODS.join(', ')}`
            )
        }
        entry.likelihood = oneOf(value.likelihood, LIKELIHOODS,
            `${id}: \`likelihood\``) as Likelihood
        rulings[id] = entry
    }
    return { ...keys, rulings }
}

/**
 * Check that a verifier report rules on every open ID and only on open
 * IDs, and that every ruled ID has a body section.
 */
export function checkVerifier (
    front:VerifierReportFrontmatter,
    body:string,
    open:string[]
):void {
    const ruled = Object.keys(front.rulings)
    const missing = open.filter(id => !(id in front.rulings))
    if (missing.length) {
        throw new ReportError(`no ruling for open ${missing.join(', ')}`)
    }
    const extra = ruled.filter(id => !open.includes(id))
    if (extra.length) {
        throw new ReportError(
            `${extra.join(', ')} not open; rule only on open IDs`
        )
    }
    const sections = extractSections(body)
    for (const id of ruled) {
        if (!sections.has(id)) {
            throw new ReportError(`${id} has no \`## ${id}\` body section`)
        }
    }
}

/**
 * A report as the CLI writes it: frontmatter, blank line, body, with
 * lines wrapped to `MAX_LINE` columns.
 */
export function renderReport (front:object, body:string):string {
    const text = yaml.safeDump(front, { lineWidth: MAX_LINE, noRefs: true })
    return `---\n${text}---\n\n${wrapMarkdown(body.trim())}\n`
}

/**
 * Body sections keyed by finding ID, from `## <ID>` or `## <ID>: title`
 * headings. A section runs to the next `## ` heading.
 */
export function extractSections (body:string):Map<string, string> {
    const sections = new Map<string, string>()
    let id:string|null = null
    let buf:string[] = []
    const flush = () => {
        if (id) sections.set(id, buf.join('\n').trim())
    }
    for (const line of body.split('\n')) {
        const m = line.match(/^## +([A-Z]+-\d+)\b/)
        if (m || line.startsWith('## ')) {
            flush()
            id = m ? m[1] : null
            buf = [line]
        } else {
            buf.push(line)
        }
    }
    flush()
    return sections
}

/** Disputed IDs a persona report neither defends nor withdraws. */
export function unaddressed (
    front:PersonaReportFrontmatter,
    open:string[]
):string[] {
    const addressed = new Set([...front.defended, ...front.withdrawn])
    return open.filter(id => !addressed.has(id))
}

/**
 * Check the reporter's Overview: it is not empty, and every finding ID
 * it names is in the ledger. Returns the trimmed text.
 */
export function checkOverview (text:string, known:string[]):string {
    const overview = text.trim()
    if (!overview) throw new ReportError('the Overview is empty')
    const ids = new Set(known)
    const named = overview.match(/\b(?:AUD|RED|PRA)-\d+\b/g) ?? []
    const unknown = [...new Set(named)].filter(id => !ids.has(id))
    if (unknown.length) {
        throw new ReportError('the Overview names IDs that are not in ' +
            `the ledger: ${unknown.join(', ')}`)
    }
    return overview
}
