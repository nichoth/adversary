import type {
    Likelihood,
    PersonaName,
    PersonaReportFrontmatter,
    Ruling,
    Severity,
    VerifierReportFrontmatter,
} from './types.js'

export type FinalStatus =
    'confirmed'|'refuted'|'unproven'|'withdrawn'|'unresolved'|'unruled'

export type LedgerEvent =
    | {
        kind:'persona';
        report:PersonaReportFrontmatter;
        /**
         * Disputed IDs the persona left unaddressed even after a retry:
         * recorded as withdrawn and marked dropped.
         */
        dropped?:string[];
    }
    | { kind:'verifier', report:VerifierReportFrontmatter }
    | {
        kind:'persona-failure';
        persona:PersonaName;
        iteration:number;
        error:string;
    }
    | { kind:'verifier-failure', iteration:number, error:string }

export type SessionVerdict = 'BLOCK'|'CHANGES'|'APPROVE'

export interface RulingRecord {
    iteration:number;
    ruling:Ruling;
    severity?:Severity;
    likelihood?:Likelihood;
}

export interface LedgerEntry {
    id:string;
    persona:PersonaName;
    title:string;
    file:string;
    line:number;
    severity:Severity;
    verifierSeverity:Severity|null;
    /** The verifier's likelihood, once it confirmed the finding */
    likelihood:Likelihood|null;
    rulings:RulingRecord[];
    defenses:number;
    dropped:boolean;
    status:FinalStatus;
    /** Report the finding last appeared in, relative to the session dir */
    lastReport:string;
    /** Heading ID of the finding's section in `lastReport` */
    section:string;
}

export interface Ledger {
    findings:LedgerEntry[];
    /** Per persona, the IDs it must defend or withdraw next iteration */
    open:Record<PersonaName, string[]>;
    /**
     * Open `critical` and `warning` findings the latest verifier pass
     * ruled refuted or unproven and that are not unresolved. Taken before
     * budget-end closure, so a nonzero value at budget end means the
     * session ran out of budget rather than converged.
     */
    disputed:number;
    verdict:SessionVerdict;
    counts:Record<FinalStatus, number>;
}

/**
 * Where a finding stands while events are applied.
 * `open`: awaiting a ruling this iteration.
 * `pending`: disputed, awaiting a defense or withdrawal.
 * `closed`: its final status is settled.
 */
type Phase = 'open'|'pending'|'closed'

interface State {
    entry:LedgerEntry;
    phase:Phase;
}

/** Defenses a persona gets before a dispute becomes unresolved */
const MAX_DEFENSES = 2

/** The verifier's severity when it set one, else the persona's */
export function effectiveSeverity (entry:LedgerEntry):Severity {
    return entry.verifierSeverity ?? entry.severity
}

/**
 * A confirmed `contrived` finding is listed, but real use of the code is
 * not expected to reach it, so it does not count toward the verdict.
 */
function verdictOf (findings:LedgerEntry[]):SessionVerdict {
    const severities = findings
        .filter(f => f.status === 'confirmed')
        .filter(f => f.likelihood !== 'contrived')
        .map(effectiveSeverity)
    if (severities.includes('critical')) return 'BLOCK'
    if (severities.includes('warning')) return 'CHANGES'
    return 'APPROVE'
}

function countsOf (findings:LedgerEntry[]):Record<FinalStatus, number> {
    const counts:Record<FinalStatus, number> = {
        confirmed: 0,
        refuted: 0,
        unproven: 0,
        withdrawn: 0,
        unresolved: 0,
        unruled: 0,
    }
    for (const f of findings) counts[f.status] += 1
    return counts
}

function pad (n:number):string {
    return String(n).padStart(2, '0')
}

export function buildLedger (events:LedgerEvent[]):Ledger {
    const states = new Map<string, State>()
    let disputed = 0

    for (const ev of events) {
        if (ev.kind === 'persona') {
            const r = ev.report
            const report = `reviewer_${pad(r.iteration)}/${r.persona}.md`
            // a persona defends or withdraws only its own disputed IDs
            const mine = (id:string):State|null => {
                const st = states.get(id)
                if (!st || st.phase !== 'pending') return null
                return st.entry.persona === r.persona ? st : null
            }
            for (const f of r.findings) {
                states.set(f.id, {
                    phase: 'open',
                    entry: {
                        id: f.id,
                        persona: r.persona,
                        title: f.title,
                        file: f.file,
                        line: f.line,
                        severity: f.severity,
                        verifierSeverity: null,
                        likelihood: null,
                        rulings: [],
                        defenses: 0,
                        dropped: false,
                        status: 'unruled',
                        lastReport: report,
                        section: f.id,
                    }
                })
            }
            for (const id of r.defended) {
                const st = mine(id)
                if (!st) continue
                st.phase = 'open'
                st.entry.defenses += 1
                st.entry.lastReport = report
            }
            const dropped = ev.dropped ?? []
            for (const id of [...r.withdrawn, ...dropped]) {
                const st = mine(id)
                if (!st) continue
                st.phase = 'closed'
                st.entry.status = 'withdrawn'
                st.entry.dropped = dropped.includes(id)
                st.entry.lastReport = report
            }
        } else if (ev.kind === 'verifier') {
            const r = ev.report
            const report = `verifier_${pad(r.iteration)}.md`
            for (const [id, rul] of Object.entries(r.rulings)) {
                const st = states.get(id)
                if (!st || st.phase !== 'open') continue
                st.entry.rulings.push({ iteration: r.iteration, ...rul })
                st.entry.status = rul.ruling
                st.entry.lastReport = report
                if (rul.ruling === 'confirmed') {
                    st.phase = 'closed'
                    st.entry.verifierSeverity = rul.severity ?? null
                    st.entry.likelihood = rul.likelihood ?? null
                } else if (st.entry.severity === 'info') {
                    // recorded, but never sent back
                    st.phase = 'closed'
                } else if (st.entry.defenses >= MAX_DEFENSES) {
                    st.phase = 'closed'
                    st.entry.status = 'unresolved'
                } else {
                    st.phase = 'pending'
                }
            }
            disputed = [...states.values()]
                .filter(st => st.phase === 'pending').length
            if (r.iteration >= r.budget) {
                // budget spent: every dispute still standing is closed
                for (const st of states.values()) {
                    if (st.phase !== 'pending') continue
                    st.phase = 'closed'
                    st.entry.status = 'unresolved'
                }
            }
        }
    }

    // Anything still awaiting a ruling (verifier failure, interrupt) is
    // unruled. A failed persona's pending findings keep their last ruling.
    for (const st of states.values()) {
        if (st.phase !== 'open') continue
        st.phase = 'closed'
        st.entry.status = 'unruled'
    }

    const open:Record<PersonaName, string[]> = {
        auditor: [],
        'red-team': [],
        pragmatist: [],
    }
    for (const { entry, phase } of states.values()) {
        if (phase === 'pending') open[entry.persona].push(entry.id)
    }

    const findings = [...states.values()].map(st => st.entry)
    return {
        findings,
        open,
        disputed,
        verdict: verdictOf(findings),
        counts: countsOf(findings),
    }
}
