import type { Config } from './config.js'
import {
    effectiveSeverity,
    type Ledger,
    type LedgerEntry,
    type LedgerEvent,
} from './ledger.js'
import { renderReport } from './report.js'
import { cell, oneLine } from './reviewer-index.js'
import type {
    InputKind,
    Likelihood,
    Mode,
    PersonaName,
    Severity,
} from './types.js'

export type Outcome =
    'converged'|'budget-exhausted'|'aborted'|'interrupted'

/** Body sections by finding ID, each with its `## <ID>` heading. */
export interface SummarySections {
    /** The section each finding was filed with */
    filed:Map<string, string>;
    /** The latest persona section (a defense, once defended) */
    persona:Map<string, string>;
    /** The latest verifier section */
    verifier:Map<string, string>;
}

export interface SummaryInput {
    ledger:Ledger;
    /** Every ledger event of the session, in order */
    events:LedgerEvent[];
    sections:SummarySections;
    config:Config;
    scope:string;
    ref:string|null;
    base:string;
    mode:Mode;
    input:InputKind;
    iterations:number;
    outcome:Outcome;
    degraded:boolean;
    /** The reporter's Overview; absent when the reporter failed. */
    overview?:string;
}

const PERSONAS:PersonaName[] = ['auditor', 'red-team', 'pragmatist']
const SEVERITY_ORDER:Severity[] = ['critical', 'warning', 'info']
const LIKELIHOOD_ORDER:Likelihood[] = ['likely', 'rare', 'contrived']

/**
 * The session summary, generated from the ledger and the reports with
 * no model involved, except the Overview, which the reporter writes. Every
 * link is relative to the session directory and names a file the
 * session wrote.
 */
export function renderSummary (s:SummaryInput):string {
    const { ledger, config } = s
    const front = {
        scope: s.scope,
        ref: s.ref,
        base: s.base,
        mode: s.mode,
        input: s.input,
        budget: config.budget,
        iterations: s.iterations,
        outcome: s.outcome,
        verdict: ledger.verdict,
        degraded: s.degraded,
        counts: ledger.counts,
        roles: {
            reviewer: config.reviewer,
            verifier: config.verifier,
            reporter: config.reporter,
        },
    }

    const body = [
        heading(s),
        '## Overview\n\n' + (s.overview ?? 'No overview was written.'),
        confirmedSection(s),
        unresolvedSection(s),
        notConfirmedSection(s),
        personasSection(s),
        iterationsSection(s),
    ]
    return renderReport(front, body.join('\n\n'))
}

function heading (s:SummaryInput):string {
    const confirmed = { critical: 0, warning: 0, info: 0 }
    const likelihood = { likely: 0, rare: 0, contrived: 0 }
    for (const f of s.ledger.findings) {
        if (f.status !== 'confirmed') continue
        confirmed[effectiveSeverity(f)] += 1
        if (f.likelihood) likelihood[f.likelihood] += 1
    }
    const line = [
        s.ledger.verdict,
        outcomeText(s),
        `confirmed: ${confirmed.critical} critical, ` +
            `${confirmed.warning} warning, ${confirmed.info} info`,
        `likelihood: ${likelihood.likely} likely, ` +
            `${likelihood.rare} rare, ${likelihood.contrived} contrived`,
    ].join(' -- ')
    return `# ${s.ledger.verdict}\n\n${line}`
}

function outcomeText (s:SummaryInput):string {
    const of = `${s.iterations}/${s.config.budget} iterations`
    switch (s.outcome) {
        case 'converged': return `converged in ${of}`
        case 'budget-exhausted': {
            const n = s.ledger.counts.unresolved
            return `budget exhausted, ${n} unresolved`
        }
        case 'aborted': return `aborted after ${of}`
        case 'interrupted': return `interrupted after ${of}`
    }
}

function confirmedSection (s:SummaryInput):string {
    const found = byLikelihood(s.ledger.findings
        .filter(f => f.status === 'confirmed'))
    if (!found.length) return '## Confirmed\n\nNone.'
    const parts = found.map(f => {
        const severity = effectiveSeverity(f)
        const origin = severity === f.severity ?
            `from ${f.persona}` :
            `from ${f.persona}, filed as ${f.severity}`
        const history = f.rulings.map(r => {
            const sev = r.severity ? ` (${r.severity})` : ''
            return `iteration ${r.iteration} ${r.ruling}${sev}`
        }).join(', ')
        const rating = f.likelihood ?
            `${severity}, ${f.likelihood}` :
            severity
        return [
            `### ${f.id}: ${oneLine(f.title)}`,
            `${rating}, \`${location(f)}\`, ${origin}`,
            '#### Finding',
            sectionBody(s.sections.filed.get(f.id)),
            '#### Evidence',
            sectionBody(s.sections.verifier.get(f.id)),
            `Rulings: ${history}`,
            `Reports: ${reportsOf(s, f).map(link).join(', ')}`,
        ].join('\n\n')
    })
    return ['## Confirmed', ...parts].join('\n\n')
}

function unresolvedSection (s:SummaryInput):string {
    const found = bySeverity(s.ledger.findings
        .filter(f => f.status === 'unresolved'))
    if (!found.length) return '## Unresolved\n\nNone.'
    const parts = found.map(f => {
        const last = f.rulings[f.rulings.length - 1]
        const personaReport = personaReportsOf(s, f.id).pop()
        const lines = [
            `### ${f.id}: ${oneLine(f.title)}`,
            `${effectiveSeverity(f)}, \`${location(f)}\`, from ${f.persona}`,
            'Last defense' +
                (personaReport ? ` (${link(personaReport)})` : '') + ':',
            excerpt(s.sections.persona.get(f.id)),
        ]
        if (last) {
            lines.push(
                `Last ruling, ${last.ruling} ` +
                    `(${link(verifierReport(last.iteration))}):`,
                excerpt(s.sections.verifier.get(f.id))
            )
        }
        return lines.join('\n\n')
    })
    return ['## Unresolved', ...parts].join('\n\n')
}

const NOT_CONFIRMED = ['refuted', 'unproven', 'withdrawn', 'unruled']

function notConfirmedSection (s:SummaryInput):string {
    const found = s.ledger.findings
        .filter(f => NOT_CONFIRMED.includes(f.status))
        .sort((a, b) => a.id.localeCompare(b.id))
    if (!found.length) return '## Not confirmed\n\nNone.'
    const rows = found.map(f => '| ' + [
        f.id,
        f.status === 'withdrawn' && f.dropped ?
            'withdrawn (dropped)' :
            f.status,
        effectiveSeverity(f),
        cell(f.title),
        f.persona,
        link(f.lastReport),
    ].join(' | ') + ' |')
    return [
        '## Not confirmed',
        '',
        '| ID | Status | Severity | Title | Persona | Last report |',
        '| --- | --- | --- | --- | --- | --- |',
        ...rows,
    ].join('\n')
}

function personasSection (s:SummaryInput):string {
    const rows = PERSONAS.map(persona => {
        const verdicts:string[] = []
        const failed:number[] = []
        for (let i = 1; i <= s.iterations; i++) {
            const ev = s.events.find(e => {
                return (e.kind === 'persona' &&
                    e.report.persona === persona &&
                    e.report.iteration === i) ||
                    (e.kind === 'persona-failure' &&
                    e.persona === persona &&
                    e.iteration === i)
            })
            if (!ev) {
                verdicts.push(`${i}: -`)
            } else if (ev.kind === 'persona') {
                verdicts.push(`${i}: ${ev.report.verdict}`)
            } else {
                verdicts.push(`${i}: failed`)
                failed.push(i)
            }
        }
        const mine = s.ledger.findings.filter(f => f.persona === persona)
        return '| ' + [
            persona,
            verdicts.join(', '),
            mine.length,
            mine.filter(f => f.status === 'confirmed').length,
            failed.length ? failed.join(', ') : 'none',
        ].join(' | ') + ' |'
    })
    return [
        '## Personas',
        '',
        '| Persona | Verdict by iteration | Filed | Confirmed | Failed |',
        '| --- | --- | --- | --- | --- |',
        ...rows,
    ].join('\n')
}

function iterationsSection (s:SummaryInput):string {
    const lines:string[] = []
    for (let i = 1; i <= s.iterations; i++) {
        const reviewed = s.events.some(e => {
            return (e.kind === 'persona' && e.report.iteration === i) ||
                (e.kind === 'persona-failure' && e.iteration === i)
        })
        const verified = s.events.some(e => {
            return e.kind === 'verifier' && e.report.iteration === i
        })
        const links:string[] = []
        if (reviewed) links.push(link(reviewerIndex(i)))
        if (verified) links.push(link(verifierReport(i)))
        if (links.length) lines.push(`- Iteration ${i}: ${links.join(', ')}`)
    }
    return ['## Iterations', '', ...lines].join('\n')
}

/** Sorted by effective severity, then ID. */
function bySeverity (findings:LedgerEntry[]):LedgerEntry[] {
    return [...findings].sort((a, b) => {
        const d = SEVERITY_ORDER.indexOf(effectiveSeverity(a)) -
            SEVERITY_ORDER.indexOf(effectiveSeverity(b))
        return d || a.id.localeCompare(b.id)
    })
}

/**
 * Sorted by likelihood (a finding without one goes last), then by
 * effective severity, then ID.
 */
function byLikelihood (findings:LedgerEntry[]):LedgerEntry[] {
    const rank = (f:LedgerEntry):number => {
        return f.likelihood ?
            LIKELIHOOD_ORDER.indexOf(f.likelihood) :
            LIKELIHOOD_ORDER.length
    }
    return bySeverity(findings).sort((a, b) => rank(a) - rank(b))
}

/** Persona reports that filed or defended `id`, in session order. */
function personaReportsOf (s:SummaryInput, id:string):string[] {
    const reports:string[] = []
    for (const e of s.events) {
        if (e.kind !== 'persona') continue
        const r = e.report
        const mentions = r.findings.some(f => f.id === id) ||
            r.defended.includes(id)
        if (mentions) reports.push(personaReport(r.iteration, r.persona))
    }
    return reports
}

/** Every report a finding appeared in: persona, then verifier. */
function reportsOf (s:SummaryInput, f:LedgerEntry):string[] {
    return [
        ...personaReportsOf(s, f.id),
        ...f.rulings.map(r => verifierReport(r.iteration)),
    ]
}

function location (f:LedgerEntry):string {
    return `${f.file}:${f.line}`
}

/** A section without its `## ` heading line, as written in the report. */
function sectionBody (section:string|undefined):string {
    if (section === undefined) return '(no section in the report)'
    return section.split('\n').slice(1).join('\n').trim() ||
        '(empty section)'
}

/** The first three non-blank lines of a section body, quoted. */
function excerpt (section:string|undefined):string {
    const lines = sectionBody(section).split('\n')
        .filter(l => l.trim() !== '')
        .slice(0, 3)
    return lines.map(l => `> ${l}`).join('\n')
}

function link (file:string):string {
    return `[${file}](${file})`
}

function pad (n:number):string {
    return String(n).padStart(2, '0')
}

function personaReport (iteration:number, persona:PersonaName):string {
    return `reviewer_${pad(iteration)}/${persona}.md`
}

function reviewerIndex (iteration:number):string {
    return `reviewer_${pad(iteration)}/README.md`
}

function verifierReport (iteration:number):string {
    return `verifier_${pad(iteration)}.md`
}
