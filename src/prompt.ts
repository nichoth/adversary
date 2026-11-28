import auditor from './prompts/personas/auditor.md'
import redTeam from './prompts/personas/red-team.md'
import pragmatist from './prompts/personas/pragmatist.md'
import reviewer from './prompts/reviewer.md'
import verifier from './prompts/verifier.md'
import reporter from './prompts/reporter.md'
import type { InputKind, Mode, PersonaName } from './types.js'

export const PERSONAS:PersonaName[] = ['auditor', 'red-team', 'pragmatist']

export const PREFIX:Record<PersonaName, string> = {
    auditor: 'AUD',
    'red-team': 'RED',
    pragmatist: 'PRA'
}

const PERSONA_PROMPTS:Record<PersonaName, string> = {
    auditor,
    'red-team': redTeam,
    pragmatist
}

const SEPARATOR = '\n\n---\n\n'

/** What is under review, shared by every prompt in an iteration. */
export interface ReviewInput {
    scope:string;
    mode:Mode;
    inputKind:InputKind;
    /**
     * Inline: the diff, or every file's text in full mode. Manifest:
     * the file list, plus a diff stat in diff mode.
     */
    input:string;
    iteration:number;
    budget:number;
}

/** A disputed finding the persona must defend or withdraw. */
export interface OpenFinding {
    id:string;
    /** The persona's last section for this ID. */
    finding:string;
    /** The verifier's last section for this ID. */
    ruling:string;
}

export interface PersonaPromptOptions extends ReviewInput {
    persona:PersonaName;
    /** Number of the persona's next free finding ID. */
    nextId:number;
    maxFindings:number;
    /** From iteration 2 on: this persona's disputed findings. */
    open?:OpenFinding[];
    /** From iteration 2 on: this persona's confirmed IDs. */
    confirmed?:string[];
}

/** A finding ID: persona prefix and a number of at least two digits. */
export function findingId (persona:PersonaName, n:number):string {
    return `${PREFIX[persona]}-${String(n).padStart(2, '0')}`
}

function inputSection (r:ReviewInput):string {
    return [
        '# Under review',
        '',
        `Scope: ${r.scope}`,
        `Mode: ${r.mode}`,
        `Input: ${r.inputKind}`,
        `Iteration: ${r.iteration} of ${r.budget}`,
        '',
        inputBody(r)
    ].join('\n')
}

function inputBody (r:ReviewInput):string {
    const input = r.input.replace(/\n$/, '')
    if (r.inputKind === 'manifest') {
        return [
            'The input is too large to include here. Read the listed ' +
                'files with your own tools.' +
                (r.mode === 'diff' ?
                    ' Review only what changed; the diff stat shows ' +
                        'where.' :
                    ''),
            '',
            input
        ].join('\n')
    }
    // full-mode input is already one fenced section per file
    return r.mode === 'diff' ? '```diff\n' + input + '\n```' : input
}

/** Persona prompt, reviewer instructions, scope, mode, input, next ID. */
export function personaPrompt (o:PersonaPromptOptions):string {
    const ids = [
        '# Finding IDs',
        '',
        `Next free finding ID: ${findingId(o.persona, o.nextId)}`,
        `Maximum new findings: ${o.maxFindings}`
    ].join('\n')
    const later = o.iteration > 1 ?
        [openSection(o.open ?? []), confirmedSection(o.confirmed ?? [])] :
        []
    return [
        PERSONA_PROMPTS[o.persona].trim(),
        reviewer.trim(),
        inputSection(o),
        ...later,
        ids
    ].join(SEPARATOR) + '\n'
}

/** Demote `## ` headings so a quoted section nests under ours. */
function nest (section:string):string {
    return section.replace(/^## /gm, '#### ')
}

function openSection (open:OpenFinding[]):string {
    if (!open.length) {
        return '# Open findings\n\nNone. You have nothing to defend.'
    }
    return [
        '# Open findings',
        'The verifier disputed these findings. Defend each one with new ' +
            'evidence, or withdraw it.',
        ...open.map(f => [
            `## ${f.id}: your last section`,
            nest(f.finding),
            `## ${f.id}: the verifier's ruling`,
            nest(f.ruling)
        ].join('\n\n'))
    ].join('\n\n')
}

function confirmedSection (ids:string[]):string {
    return [
        '# Confirmed findings',
        ids.length ?
            `Already confirmed; never re-file these: ${ids.join(', ')}` :
            'None.'
    ].join('\n\n')
}

export interface VerifierPromptOptions extends ReviewInput {
    /** This iteration's persona reports, as written to disk. */
    reports:{ persona:PersonaName, text:string }[];
    /** For each defended ID, the verifier's own previous section. */
    previous?:{ id:string, section:string }[];
}

/**
 * Verifier instructions, each persona's severity calibration, scope and
 * input, and this iteration's persona reports.
 */
export function verifierPrompt (o:VerifierPromptOptions):string {
    const calibration = [
        '# Severity calibration, by persona',
        ...PERSONAS.map(p => {
            return `## ${p}\n\n${severitySection(PERSONA_PROMPTS[p])}`
        })
    ].join('\n\n')
    const reports = [
        '# Persona reports',
        ...o.reports.map(r => `## Report: ${r.persona}\n\n${r.text.trim()}`)
    ].join('\n\n')
    const previous = o.previous?.length ?
        [[
            '# Your previous rulings on defended findings',
            ...o.previous.map(p => nest(p.section))
        ].join('\n\n')] :
        []
    return [
        verifier.trim(),
        calibration,
        inputSection(o),
        reports,
        ...previous
    ].join(SEPARATOR) + '\n'
}

/**
 * The "Calibrate severity" paragraph of a persona prompt: its heading
 * line and the list that follows, up to the next blank line.
 */
export function severitySection (prompt:string):string {
    const lines = prompt.split('\n')
    const start = lines.findIndex(l => l.startsWith('Calibrate severity'))
    if (start === -1) return ''
    const end = lines.findIndex((l, i) => i > start && l.trim() === '')
    return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

/** A finding's final text, for the reporter. */
export interface FinalFinding {
    id:string;
    /** The persona's latest section for this ID. */
    finding?:string;
    /** The verifier's latest section for this ID, when it ruled. */
    ruling?:string;
}

export interface ReporterPromptOptions {
    scope:string;
    mode:Mode;
    /** `ledger.json`, as written. */
    ledger:string;
    findings:FinalFinding[];
}

/** Reporter instructions, the ledger, and every finding and ruling. */
export function reporterPrompt (o:ReporterPromptOptions):string {
    const findings = o.findings.length ?
        o.findings.map(f => [
            `## ${f.id}: the persona's last section`,
            f.finding === undefined ? '(none)' : nest(f.finding),
            `## ${f.id}: the verifier's last ruling`,
            f.ruling === undefined ? '(not ruled)' : nest(f.ruling)
        ].join('\n\n')) :
        ['None.']
    return [
        reporter.trim(),
        ['# Session', '', `Scope: ${o.scope}`, `Mode: ${o.mode}`]
            .join('\n'),
        '# Ledger\n\n```json\n' + o.ledger.trim() + '\n```',
        ['# Findings and rulings', ...findings].join('\n\n')
    ].join(SEPARATOR) + '\n'
}
