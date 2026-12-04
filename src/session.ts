import fs from 'node:fs'
import path from 'node:path'
import type { Config, Role } from './config.js'
import type { Harness } from './config.js'
import type { Target } from './preflight.js'
import { runHarness, type AdapterResult } from './adapters/index.js'
import { collectInput } from './input.js'
import { buildLedger, type LedgerEvent } from './ledger.js'
import {
    PERSONAS,
    PREFIX,
    personaPrompt,
    reporterPrompt,
    verifierPrompt,
    type ReviewInput
} from './prompt.js'
import {
    ReportError,
    checkOverview,
    checkPersona,
    checkVerifier,
    parseReport,
    personaFrontmatter,
    unaddressed,
    extractSections,
    renderReport,
    verifierFrontmatter,
} from './report.js'
import {
    renderReviewerIndex,
    type PersonaResult
} from './reviewer-index.js'
import { renderSummary, type Outcome } from './summary.js'
import {
    formatTally,
    type ProgressEvent,
    type RoleLabel,
    type Tally
} from './progress.js'
import type {
    Bookkeeping,
    PersonaName,
    VerifierRuling
} from './types.js'

export interface SessionOptions {
    root:string;
    config:Config;
    binaries:Partial<Record<Harness, string>>;
    target:Target;
    /** Receives every progress event; a display turns them into output. */
    progress:(event:ProgressEvent) => void;
    /** Keep every prompt and raw output in the session's `debug/`. */
    debug?:boolean;
    /**
     * Aborted on Ctrl-C: every child is killed, nothing is retried, and
     * the summary is written from the ledger with `outcome: interrupted`.
     */
    signal?:AbortSignal;
}

export interface SessionResult {
    /**
     * Absolute path of the session `README.md`; `null` when there was
     * nothing to review and no session was created.
     */
    summaryPath:string|null;
    exitCode:number;
}

function pad (n:number):string {
    return String(n).padStart(2, '0')
}

/**
 * Create `<outDir>/review_NN/` for the next free number: one past the
 * highest existing session. `mkdir` is atomic, so on a collision with a
 * concurrent run, try the next number.
 */
export function createSessionDir (outDir:string):string {
    fs.mkdirSync(outDir, { recursive: true })
    let n = 1
    for (const name of fs.readdirSync(outDir)) {
        const m = name.match(/^review_(\d+)$/)
        if (m) n = Math.max(n, Number(m[1]) + 1)
    }
    for (;;) {
        const dir = path.join(outDir, `review_${pad(n)}`)
        try {
            fs.mkdirSync(dir)
            return dir
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
            n += 1
        }
    }
}

/**
 * Run a session: each iteration runs the three personas in parallel,
 * then the verifier. The loop ends when the verifier disputes nothing or
 * the budget is spent. The CLI writes every report from captured output;
 * agents never write.
 */
export async function runSession (o:SessionOptions):Promise<SessionResult> {
    const { root, config } = o
    const note = (text:string) => o.progress({ kind: 'note', text })
    const { scope, ref, base, full } = o.target
    const material = collectInput(root, config.outDir, base, scope,
        config.maxChars, full)
    if (!material) {
        note(full ?
            'nothing to review: the scope has no reviewable files' :
            'nothing to review: the diff is empty and the scope has ' +
                'no reviewable files')
        return { summaryPath: null, exitCode: 2 }
    }
    o.progress({
        kind: 'session-start',
        budget: config.budget,
        files: material.files,
        mode: material.mode,
        input: material.input,
    })
    const sessionDir = createSessionDir(path.resolve(root, config.outDir))

    const debugDir = path.join(sessionDir, 'debug')
    if (o.debug) fs.mkdirSync(debugDir)
    let invocations = 0

    const run = async (
        label:RoleLabel,
        retry:boolean,
        role:Role,
        prompt:string
    ) => {
        // numbered at start, so concurrent processes never share a name
        invocations += 1
        const name = retry ? `${label}-retry` : label
        const debugBase = path.join(debugDir, `${pad(invocations)}-${name}`)
        if (o.debug) fs.writeFileSync(debugBase + '.prompt.md', prompt)
        o.progress({
            kind: 'role-start',
            role: label,
            harness: role.harness,
            model: role.model,
            effort: role.effort,
            retry,
        })
        const result = await runHarness(role.harness, {
            model: role.model,
            effort: role.effort,
            prompt,
        }, {
            binary: o.binaries[role.harness] ?? role.harness,
            cwd: root,
            timeoutMs: config.timeout * 1000,
            signal: o.signal,
            onActivity: activity => o.progress({
                kind: 'role-activity',
                role: label,
                activity,
            }),
        })
        if (o.debug) {
            fs.writeFileSync(debugBase + '.stdout.txt', result.stdout)
            fs.writeFileSync(debugBase + '.stderr.txt', result.stderr)
        }
        if (o.signal?.aborted) throw new Interrupted()
        return result
    }

    /**
     * Run a process and read its output with `read`. On a timeout, a
     * non-zero exit, or output `read` rejects, run it once more with the
     * error appended to the original prompt. The role finishes, with
     * `summarize` of what was read, only once a reply is accepted.
     */
    const withRetry = async <T>(
        label:RoleLabel,
        role:Role,
        prompt:string,
        read:(text:string, final:boolean) => T,
        summarize:(value:T) => string
    ):Promise<Attempt<T>> => {
        const started = Date.now()
        let error = ''
        for (const final of [false, true]) {
            const result = await run(label, final, role,
                final ? retryPrompt(prompt, error) : prompt)
            let value:T
            try {
                value = read(outputOf(result), final)
            } catch (err) {
                error = (err as Error).message
                if (!final) {
                    o.progress({ kind: 'role-retry', role: label, error })
                }
                continue
            }
            o.progress({
                kind: 'role-finish',
                role: label,
                elapsedMs: Date.now() - started,
                result: summarize(value),
            })
            return { ok: true, value }
        }
        o.progress({
            kind: 'role-failure',
            role: label,
            elapsedMs: Date.now() - started,
            error,
        })
        return { ok: false, error }
    }

    const writeLedger = () => {
        const ledger = buildLedger(events)
        fs.writeFileSync(path.join(sessionDir, 'ledger.json'),
            JSON.stringify(ledger, null, 2) + '\n')
        return ledger
    }

    const events:LedgerEvent[] = []
    // the latest body section per finding ID, from either side
    const personaSections = new Map<string, string>()
    const verifierSections = new Map<string, string>()
    // the section each finding was filed with, for the summary
    const filedSections = new Map<string, string>()
    let ledger = buildLedger(events)
    let degraded = false
    let outcome:Outcome = 'aborted'
    let abortReason = ''
    let exitCode = 0
    let iteration = 0

    try {
        while (iteration < config.budget) {
            iteration += 1
            o.progress({
                kind: 'iteration-start',
                iteration,
                budget: config.budget,
            })
            const review:ReviewInput = {
                scope,
                mode: material.mode,
                inputKind: material.input,
                input: material.text,
                iteration,
                budget: config.budget,
            }
            const keys = (re:string|null):Bookkeeping => ({
                iteration,
                budget: config.budget,
                re,
                scope,
                mode: review.mode,
            })
            const reviewerDir = path.join(sessionDir,
                `reviewer_${pad(iteration)}`)
            fs.mkdirSync(reviewerDir)

            const personaRe = iteration === 1 ?
                null :
                `verifier_${pad(iteration - 1)}.md`
            const outcomes = await Promise.all(PERSONAS.map(persona => {
                const mine = ledger.findings.filter(f => f.persona === persona)
                const known = mine.map(f => f.id)
                const nextId = nextIdOf(known)
                const confirmed = mine
                    .filter(f => f.status === 'confirmed')
                    .map(f => f.id)
                const open = ledger.open[persona]
                const prompt = personaPrompt({
                    ...review,
                    persona,
                    nextId,
                    maxFindings: config.maxFindings,
                    open: open.map(id => ({
                        id,
                        finding: personaSections.get(id) ?? '',
                        ruling: verifierSections.get(id) ?? '',
                    })),
                    confirmed,
                })
                const read = (text:string, final:boolean) => {
                    const parsed = parseReport(text)
                    const front = personaFrontmatter(parsed, persona,
                        keys(personaRe))
                    checkPersona(front, parsed.body, {
                        prefix: PREFIX[persona],
                        nextId,
                        known,
                        confirmed,
                        maxFindings: config.maxFindings,
                    })
                    // checked last: after a retry, an otherwise valid report
                    // drops what it leaves unaddressed
                    const dropped = unaddressed(front, open)
                    if (dropped.length && !final) {
                        throw new ReportError('disputed findings neither ' +
                            `defended nor withdrawn: ${dropped.join(', ')}`)
                    }
                    return { parsed, front, dropped }
                }
                const count = (v:ReturnType<typeof read>) => {
                    return plural(v.front.findings.length, 'finding')
                }
                return withRetry(persona, config.reviewer, prompt, read, count)
                    .then(outcome => ({ persona, outcome }))
            }))

            const reports:{ persona:PersonaName, text:string }[] = []
            const defended:string[] = []
            // what the verifier must rule on: new findings and defenses
            const toRule:string[] = []
            const results:PersonaResult[] = []
            for (const { persona, outcome } of outcomes) {
                if (!outcome.ok) {
                    results.push({ persona, error: outcome.error })
                    degraded = true
                    events.push({
                        kind: 'persona-failure',
                        persona,
                        iteration,
                        error: outcome.error
                    })
                    continue
                }
                const { parsed, front, dropped } = outcome.value
                if (dropped.length) {
                    note(`${persona} dropped ${dropped.join(', ')}`)
                }
                const rendered = renderReport(front, parsed.body)
                fs.writeFileSync(path.join(reviewerDir, `${persona}.md`),
                    rendered)
                events.push({ kind: 'persona', report: front, dropped })
                results.push({ persona, report: front })
                reports.push({ persona, text: rendered })
                // a defense counts only for a finding that was disputed
                const disputed = new Set(ledger.open[persona])
                const sections = extractSections(parsed.body)
                // only this persona's own IDs; a heading for another
                // persona's ID must not replace that persona's text
                const own = new Set([
                    ...front.findings.map(f => f.id),
                    ...[...front.defended, ...front.withdrawn]
                        .filter(id => disputed.has(id)),
                ])
                for (const [id, section] of sections) {
                    if (own.has(id)) personaSections.set(id, section)
                }
                for (const f of front.findings) {
                    const section = sections.get(f.id)
                    if (section !== undefined) {
                        filedSections.set(f.id, section)
                    }
                }
                defended.push(...front.defended.filter(id => disputed.has(id)))
                toRule.push(...front.findings.map(f => f.id))
            }

            fs.writeFileSync(path.join(reviewerDir, 'README.md'),
                renderReviewerIndex(keys(personaRe), results))

            if (reports.length === 0) {
                outcome = 'aborted'
                abortReason = 'every persona failed'
                exitCode = 1
                break
            }

            const previous = defended
                .filter(id => verifierSections.has(id))
                .map(id => ({ id, section: verifierSections.get(id) ?? '' }))
            const re = `reviewer_${pad(iteration)}/README.md`
            const verdict = await withRetry('verifier', config.verifier,
                verifierPrompt({ ...review, reports, previous }), text => {
                    const parsed = parseReport(text)
                    const front = verifierFrontmatter(parsed, keys(re))
                    checkVerifier(front, parsed.body, [...toRule, ...defended])
                    return { parsed, front }
                }, v => formatTally(tally(v.front.rulings)))
            if (!verdict.ok) {
                events.push({
                    kind: 'verifier-failure',
                    iteration,
                    error: verdict.error
                })
                outcome = 'aborted'
                abortReason = 'verifier failed'
                exitCode = 1
                break
            }
            const { parsed, front } = verdict.value
            o.progress({ kind: 'verifier-tally', ...tally(front.rulings) })
            const disputed = buildLedger([
                ...events,
                { kind: 'verifier', report: front },
            ]).disputed
            const report = { ...front, disputed }
            fs.writeFileSync(
                path.join(sessionDir, `verifier_${pad(iteration)}.md`),
                renderReport(report, parsed.body)
            )
            events.push({ kind: 'verifier', report })
            for (const [id, section] of extractSections(parsed.body)) {
                verifierSections.set(id, section)
            }

            ledger = writeLedger()
            if (disputed === 0) {
                outcome = 'converged'
                break
            }
            outcome = 'budget-exhausted'
        }
    } catch (err) {
        if (!(err instanceof Interrupted)) throw err
        o.progress({ kind: 'interrupt' })
        outcome = 'interrupted'
        exitCode = 130
    }

    ledger = writeLedger()
    if (outcome === 'converged' || outcome === 'budget-exhausted') {
        o.progress({
            kind: 'loop-end',
            outcome,
            iteration,
            budget: config.budget,
            unresolved: ledger.findings
                .filter(f => f.status === 'unresolved').length,
        })
    } else if (outcome === 'aborted') {
        o.progress({
            kind: 'loop-end',
            outcome,
            iteration,
            budget: config.budget,
            reason: abortReason,
        })
    }

    // the reporter runs once, at the end, unless the user interrupted
    let overview:string|undefined
    if (outcome !== 'interrupted') {
        const known = ledger.findings.map(f => f.id)
        const prompt = reporterPrompt({
            scope,
            mode: material.mode,
            ledger: JSON.stringify(ledger, null, 2),
            findings: known.map(id => ({
                id,
                finding: personaSections.get(id),
                ruling: verifierSections.get(id),
            })),
        })
        try {
            const written = await withRetry('reporter', config.reporter,
                prompt, text => checkOverview(text, known),
                () => 'overview written')
            if (written.ok) overview = written.value
        } catch (err) {
            if (!(err instanceof Interrupted)) throw err
            o.progress({ kind: 'interrupt' })
            outcome = 'interrupted'
            exitCode = 130
        }
    }

    const summaryPath = path.join(sessionDir, 'README.md')
    fs.writeFileSync(summaryPath, renderSummary({
        ledger,
        config,
        scope,
        ref,
        base,
        mode: material.mode,
        input: material.input,
        iterations: iteration,
        outcome,
        degraded,
        overview,
        events,
        sections: {
            filed: filedSections,
            persona: personaSections,
            verifier: verifierSections,
        },
    }))

    return { summaryPath, exitCode }
}

/** Thrown out of a harness call once the session's signal aborts. */
class Interrupted extends Error {
    name = 'Interrupted'
}

type Attempt<T> = { ok:true, value:T }|{ ok:false, error:string }

/** The original prompt with the reason its first reply was rejected. */
function retryPrompt (prompt:string, error:string):string {
    return prompt + [
        '\n---\n',
        '# Your previous reply was rejected',
        '',
        `Error: ${error}`,
        '',
        'Reply again with the complete report, following every rule ' +
            'above.',
        ''
    ].join('\n')
}

/** One past the highest number among a persona's finding IDs. */
function nextIdOf (ids:string[]):number {
    let max = 0
    for (const id of ids) {
        const m = id.match(/-(\d+)$/)
        if (m) max = Math.max(max, Number(m[1]))
    }
    return max + 1
}

function outputOf (result:AdapterResult):string {
    if (result.kind === 'ok') return result.text
    if (result.kind === 'timeout') throw new Error('timed out')
    throw new Error(result.error)
}

/** `1 finding`, `3 findings`. */
function plural (n:number, noun:string):string {
    return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/** How many rulings of each kind a verifier report gives. */
function tally (rulings:Record<string, VerifierRuling>):Tally {
    const n = { confirmed: 0, refuted: 0, unproven: 0 }
    for (const r of Object.values(rulings)) n[r.ruling] += 1
    return n
}
