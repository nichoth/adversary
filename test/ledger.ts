import { test } from '@substrate-system/tapzero'
import { buildLedger, type LedgerEvent } from '../src/ledger.js'
import { mulberry32 } from './helpers/random.js'
import type {
    FindingFrontmatter,
    PersonaName,
    PersonaReportFrontmatter,
    Severity,
    VerifierReportFrontmatter,
    VerifierRuling,
} from '../src/types.js'

const BASE = { re: null, scope: '.', mode: 'diff' as const }

function finding (id:string, severity:Severity = 'warning'):FindingFrontmatter {
    return { id, severity, title: `title ${id}`, file: 'src/a.ts', line: 1 }
}

function persona (
    name:PersonaName,
    iteration:number,
    opts:Partial<PersonaReportFrontmatter> = {},
    budget = 3
):LedgerEvent {
    const report:PersonaReportFrontmatter = {
        ...BASE,
        persona: name,
        iteration,
        budget,
        verdict: 'approve',
        findings: [],
        defended: [],
        withdrawn: [],
        ...opts,
    }
    return { kind: 'persona', report }
}

function verifier (
    iteration:number,
    rulings:Record<string, VerifierRuling>,
    budget = 3
):LedgerEvent {
    const report:VerifierReportFrontmatter = {
        ...BASE,
        iteration,
        budget,
        rulings,
    }
    return { kind: 'verifier', report }
}

function statusOf (events:LedgerEvent[], id:string) {
    const entry = buildLedger(events).findings.find(f => f.id === id)
    return entry?.status
}

test('a finding confirmed in iteration 1 is confirmed', t => {
    const events = [
        persona('auditor', 1, { findings: [finding('AUD-01')] }),
        verifier(1, { 'AUD-01': { ruling: 'confirmed' } }),
    ]
    const ledger = buildLedger(events)
    t.equal(ledger.findings.length, 1, 'one finding')
    const entry = ledger.findings[0]
    t.equal(entry.id, 'AUD-01')
    t.equal(entry.persona, 'auditor')
    t.equal(entry.status, 'confirmed')
    t.deepEqual(entry.rulings, [{ iteration: 1, ruling: 'confirmed' }])
    t.equal(entry.lastReport, 'verifier_01.md')
    t.equal(statusOf(events, 'AUD-01'), 'confirmed')
})

test('a finding the persona withdraws is withdrawn', t => {
    const events = [
        persona('red-team', 1, { findings: [finding('RED-01')] }),
        verifier(1, { 'RED-01': { ruling: 'refuted' } }),
        persona('red-team', 2, { withdrawn: ['RED-01'] }),
    ]
    const ledger = buildLedger(events)
    const entry = ledger.findings.find(f => f.id === 'RED-01')
    t.equal(entry?.status, 'withdrawn')
    t.equal(entry?.dropped, false, 'not dropped')
    t.equal(entry?.lastReport, 'reviewer_02/red-team.md')
    t.deepEqual(ledger.open['red-team'], [], 'not open next iteration')
})

test('a dropped finding is withdrawn and marked dropped', t => {
    const events:LedgerEvent[] = [
        persona('red-team', 1, { findings: [finding('RED-01')] }),
        verifier(1, { 'RED-01': { ruling: 'refuted' } }),
        { ...persona('red-team', 2), dropped: ['RED-01'] } as LedgerEvent,
    ]
    const ledger = buildLedger(events)
    const entry = ledger.findings.find(f => f.id === 'RED-01')
    t.equal(entry?.status, 'withdrawn')
    t.equal(entry?.dropped, true, 'dropped')
    t.equal(entry?.lastReport, 'reviewer_02/red-team.md')
    t.deepEqual(ledger.open['red-team'], [], 'not open next iteration')
})

test('a persona cannot withdraw another persona\'s finding', t => {
    const events = [
        persona('red-team', 1, { findings: [finding('RED-01')] }),
        verifier(1, { 'RED-01': { ruling: 'refuted' } }),
        persona('auditor', 2, { withdrawn: ['RED-01'] }),
        persona('red-team', 2, { defended: ['RED-01'] }),
        verifier(2, { 'RED-01': { ruling: 'confirmed' } }),
    ]
    const ledger = buildLedger(events)
    const entry = ledger.findings.find(f => f.id === 'RED-01')
    t.equal(entry?.status, 'confirmed', 'the verifier ruling stands')
    t.equal(entry?.defenses, 1, 'one defense')
    t.equal(ledger.verdict, 'CHANGES')
})

test('a persona cannot defend another persona\'s finding', t => {
    const events = [
        persona('red-team', 1, { findings: [finding('RED-01')] }),
        verifier(1, { 'RED-01': { ruling: 'refuted' } }),
        persona('auditor', 2, { defended: ['RED-01'] }),
        {
            kind: 'persona-failure',
            persona: 'red-team',
            iteration: 2,
            error: 'boom',
        } as LedgerEvent,
        verifier(2, {}),
    ]
    const ledger = buildLedger(events)
    const entry = ledger.findings.find(f => f.id === 'RED-01')
    t.equal(entry?.defenses, 0, 'no defense counted')
    t.equal(entry?.status, 'refuted', 'keeps its last ruling')
    t.equal(ledger.disputed, 1, 'still disputed')
    t.deepEqual(ledger.open['red-team'], ['RED-01'],
        'still open for red-team')
})

test('still disputed after two defenses is unresolved and closed', t => {
    const B = 5
    const events = [
        persona('auditor', 1, { findings: [finding('AUD-01')] }, B),
        verifier(1, { 'AUD-01': { ruling: 'refuted' } }, B),
        persona('auditor', 2, { defended: ['AUD-01'] }, B),
        verifier(2, { 'AUD-01': { ruling: 'unproven' } }, B),
    ]
    const afterOne = buildLedger(events)
    t.deepEqual(afterOne.open.auditor, ['AUD-01'],
        'still open after one defense')
    t.equal(afterOne.findings[0].defenses, 1)

    events.push(
        persona('auditor', 3, { defended: ['AUD-01'] }, B),
        verifier(3, { 'AUD-01': { ruling: 'refuted' } }, B),
    )
    const ledger = buildLedger(events)
    const entry = ledger.findings[0]
    t.equal(entry.defenses, 2, 'two defenses')
    t.equal(entry.status, 'unresolved')
    t.deepEqual(entry.rulings.map(r => r.ruling),
        ['refuted', 'unproven', 'refuted'], 'ruling per iteration')
    t.deepEqual(ledger.open.auditor, [], 'not open in the next iteration')
})

test('a finding still disputed when the budget ends is unresolved', t => {
    const B = 2
    const events = [
        persona('pragmatist', 1, {
            findings: [finding('PRA-01'), finding('PRA-02', 'critical')],
        }, B),
        verifier(1, {
            'PRA-01': { ruling: 'unproven' },
            'PRA-02': { ruling: 'refuted' },
        }, B),
        persona('pragmatist', 2, { defended: ['PRA-01', 'PRA-02'] }, B),
        verifier(2, {
            'PRA-01': { ruling: 'unproven' },
            'PRA-02': { ruling: 'confirmed' },
        }, B),
    ]
    const ledger = buildLedger(events)
    const byId = Object.fromEntries(ledger.findings.map(f => [f.id, f]))
    t.equal(byId['PRA-01'].defenses, 1, 'defended only once')
    t.equal(byId['PRA-01'].status, 'unresolved')
    t.equal(byId['PRA-02'].status, 'confirmed')
    t.deepEqual(ledger.open.pragmatist, [], 'nothing open after budget')
})

test('a disputed info finding does not count and is not reopened', t => {
    const events = [
        persona('auditor', 1, {
            findings: [finding('AUD-01', 'info'), finding('AUD-02')],
        }),
        persona('red-team', 1, {
            findings: [finding('RED-01', 'critical')],
        }),
        verifier(1, {
            'AUD-01': { ruling: 'refuted' },
            'AUD-02': { ruling: 'unproven' },
            'RED-01': { ruling: 'refuted' },
        }),
    ]
    const ledger = buildLedger(events)
    t.equal(ledger.disputed, 2, 'only the warning and critical count')
    t.deepEqual(ledger.open.auditor, ['AUD-02'], 'info is not reopened')
    t.deepEqual(ledger.open['red-team'], ['RED-01'])
    const info = ledger.findings.find(f => f.id === 'AUD-01')
    t.equal(info?.status, 'refuted', 'info keeps its ruling')
})

test('disputed is zero when only info findings are disputed', t => {
    const ledger = buildLedger([
        persona('auditor', 1, { findings: [finding('AUD-01', 'info')] }),
        verifier(1, { 'AUD-01': { ruling: 'unproven' } }),
    ])
    t.equal(ledger.disputed, 0)
})

test('disputed at budget end still reports the last pass', t => {
    const ledger = buildLedger([
        persona('auditor', 1, { findings: [finding('AUD-01')] }, 1),
        verifier(1, { 'AUD-01': { ruling: 'refuted' } }, 1),
    ])
    t.equal(ledger.disputed, 1, 'so the loop sees budget exhaustion')
    t.equal(ledger.findings[0].status, 'unresolved')
})

test('a finding the verifier never ruled on is unruled', t => {
    const events:LedgerEvent[] = [
        persona('auditor', 1, { findings: [finding('AUD-01')] }),
        persona('red-team', 1, { findings: [finding('RED-01')] }),
        verifier(1, {
            'AUD-01': { ruling: 'refuted' },
            'RED-01': { ruling: 'confirmed' },
        }),
        persona('auditor', 2, {
            findings: [finding('AUD-02')],
            defended: ['AUD-01'],
        }),
        {
            kind: 'persona-failure',
            persona: 'red-team',
            iteration: 2,
            error: 'timeout'
        },
        { kind: 'verifier-failure', iteration: 2, error: 'exit 1' },
    ]
    const ledger = buildLedger(events)
    const byId = Object.fromEntries(ledger.findings.map(f => [f.id, f]))
    t.equal(byId['AUD-02'].status, 'unruled', 'new finding is unruled')
    t.equal(byId['AUD-01'].status, 'unruled',
        'defended finding with no ruling this iteration is unruled')
    t.equal(byId['RED-01'].status, 'confirmed', 'earlier ruling stands')
    t.deepEqual(ledger.open.auditor, [], 'nothing open after abort')
})

test('verifier severity overrides persona severity for the verdict', t => {
    const down = buildLedger([
        persona('auditor', 1, {
            findings: [finding('AUD-01', 'critical')],
        }),
        verifier(1, {
            'AUD-01': { ruling: 'confirmed', severity: 'warning' },
        }),
    ])
    t.equal(down.findings[0].severity, 'critical', 'persona severity kept')
    t.equal(down.findings[0].verifierSeverity, 'warning')
    t.equal(down.verdict, 'CHANGES', 'downgraded critical does not block')

    const up = buildLedger([
        persona('auditor', 1, { findings: [finding('AUD-01', 'info')] }),
        verifier(1, {
            'AUD-01': { ruling: 'confirmed', severity: 'critical' },
        }),
    ])
    t.equal(up.verdict, 'BLOCK', 'upgraded info blocks')
})

test('session verdict follows confirmed severities, not personas', t => {
    const block = buildLedger([
        persona('auditor', 1, {
            verdict: 'approve',
            findings: [finding('AUD-01', 'critical'), finding('AUD-02')],
        }),
        verifier(1, {
            'AUD-01': { ruling: 'confirmed' },
            'AUD-02': { ruling: 'confirmed' },
        }),
    ])
    t.equal(block.verdict, 'BLOCK', 'confirmed critical blocks')

    const changes = buildLedger([
        persona('red-team', 1, {
            verdict: 'reject',
            findings: [finding('RED-01', 'critical'), finding('RED-02')],
        }),
        verifier(1, {
            'RED-01': { ruling: 'refuted' },
            'RED-02': { ruling: 'confirmed' },
        }),
    ])
    t.equal(changes.verdict, 'CHANGES',
        'refuted critical and a reject verdict do not block')

    const approve = buildLedger([
        persona('pragmatist', 1, {
            verdict: 'reject',
            findings: [finding('PRA-01', 'info'), finding('PRA-02')],
        }),
        verifier(1, {
            'PRA-01': { ruling: 'confirmed' },
            'PRA-02': { ruling: 'unproven' },
        }),
        persona('pragmatist', 2, { verdict: 'reject', withdrawn: ['PRA-02'] }),
        verifier(2, {}),
    ])
    t.equal(approve.verdict, 'APPROVE', 'only info confirmed approves')

    const empty = buildLedger([
        persona('auditor', 1, { verdict: 'conditional' }),
        verifier(1, {}),
    ])
    t.equal(empty.verdict, 'APPROVE', 'no findings approves')
})

test('a confirmed finding records the verifier\'s likelihood', t => {
    const ledger = buildLedger([
        persona('auditor', 1, {
            findings: [finding('AUD-01'), finding('AUD-02')],
        }),
        verifier(1, {
            'AUD-01': { ruling: 'confirmed', likelihood: 'rare' },
            'AUD-02': { ruling: 'refuted' },
        }),
    ])
    const [confirmed, refuted] = ledger.findings
    t.equal(confirmed.likelihood, 'rare', 'likelihood kept')
    t.equal(confirmed.rulings[0].likelihood, 'rare',
        'in the ruling history too')
    t.equal(refuted.likelihood, null, 'none on a refuted finding')
})

test('a contrived finding does not count toward the verdict', t => {
    const contrived = buildLedger([
        persona('red-team', 1, {
            findings: [finding('RED-01', 'critical'), finding('RED-02')],
        }),
        verifier(1, {
            'RED-01': { ruling: 'confirmed', likelihood: 'contrived' },
            'RED-02': { ruling: 'confirmed', likelihood: 'contrived' },
        }),
    ])
    t.equal(contrived.verdict, 'APPROVE', 'only contrived findings approve')
    t.equal(contrived.counts.confirmed, 2, 'still counted as confirmed')

    const rare = buildLedger([
        persona('red-team', 1, {
            findings: [finding('RED-01', 'critical'), finding('RED-02')],
        }),
        verifier(1, {
            'RED-01': { ruling: 'confirmed', likelihood: 'contrived' },
            'RED-02': { ruling: 'confirmed', likelihood: 'rare' },
        }),
    ])
    t.equal(rare.verdict, 'CHANGES', 'a rare warning still counts')

    const likely = buildLedger([
        persona('red-team', 1, {
            findings: [finding('RED-01', 'critical')],
        }),
        verifier(1, {
            'RED-01': { ruling: 'confirmed', likelihood: 'likely' },
        }),
    ])
    t.equal(likely.verdict, 'BLOCK', 'a likely critical blocks')
})

// ---- properties over random session histories ----

const STATUSES = [
    'confirmed', 'refuted', 'unproven', 'withdrawn', 'unresolved', 'unruled',
]
const PERSONAS:[PersonaName, string][] = [
    ['auditor', 'AUD'], ['red-team', 'RED'], ['pragmatist', 'PRA'],
]
const SEVERITIES:Severity[] = ['critical', 'warning', 'info']
const RULINGS = ['confirmed', 'refuted', 'unproven'] as const
const LIKELIHOODS = ['likely', 'rare', 'contrived'] as const
const RUNS = 500

/**
 * Drive a session the way the CLI loop does: personas answer what the
 * ledger says is open, the verifier rules on every open ID, and the loop
 * stops at `disputed: 0`, at budget end, on verifier failure, or on an
 * interrupt.
 */
function randomSession (seed:number) {
    const rand = mulberry32(seed)
    const pick = <T>(xs:readonly T[]):T => xs[Math.floor(rand() * xs.length)]
    const budget = 1 + Math.floor(rand() * 4)
    const events:LedgerEvent[] = []
    const filed:string[] = []
    const next:Record<string, number> = { AUD: 1, RED: 1, PRA: 1 }
    let endedOnVerifier = false

    for (let i = 1; i <= budget; i++) {
        const open = buildLedger(events).open
        const toRule:string[] = []
        for (const [name, prefix] of PERSONAS) {
            if (rand() < 0.1) {
                events.push({
                    kind: 'persona-failure',
                    persona: name,
                    iteration: i,
                    error: 'x',
                })
                continue
            }
            const defended:string[] = []
            const withdrawn:string[] = []
            for (const id of open[name]) {
                (rand() < 0.7 ? defended : withdrawn).push(id)
            }
            const findings = Array.from(
                { length: Math.floor(rand() * 3) },
                () => {
                    const id = `${prefix}-${String(next[prefix]++)
                        .padStart(2, '0')}`
                    return finding(id, pick(SEVERITIES))
                }
            )
            filed.push(...findings.map(f => f.id))
            toRule.push(...defended, ...findings.map(f => f.id))
            events.push(persona(name, i, {
                findings, defended, withdrawn,
            }, budget))
        }
        if (rand() < 0.05) break  // interrupted before the verifier
        if (rand() < 0.08) {
            events.push({ kind: 'verifier-failure', iteration: i, error: 'x' })
            break
        }
        const rulings:Record<string, VerifierRuling> = {}
        for (const id of toRule) {
            const ruling = pick(RULINGS)
            if (ruling !== 'confirmed') {
                rulings[id] = { ruling }
                continue
            }
            rulings[id] = { ruling, likelihood: pick(LIKELIHOODS) }
            if (rand() < 0.3) rulings[id].severity = pick(SEVERITIES)
        }
        events.push(verifier(i, rulings, budget))
        endedOnVerifier = true
        if (buildLedger(events).disputed === 0) break
        endedOnVerifier = i === budget
    }

    return { events, filed, endedOnVerifier }
}

test('property: every finding has exactly one final status', t => {
    let bad = 0
    for (let seed = 1; seed <= RUNS; seed++) {
        const { events, filed } = randomSession(seed)
        const ledger = buildLedger(events)
        const ids = ledger.findings.map(f => f.id).sort()
        const ok = (
            JSON.stringify(ids) === JSON.stringify([...filed].sort()) &&
            ledger.findings.every(f => STATUSES.includes(f.status)) &&
            STATUSES.every(s => ledger.counts[s] ===
                ledger.findings.filter(f => f.status === s).length) &&
            Object.keys(ledger.counts).length === STATUSES.length
        )
        if (!ok) {
            bad++
            if (bad === 1) t.fail(`seed ${seed} breaks the property`)
        }
    }
    t.equal(bad, 0, `${RUNS} random sessions`)
})

test('property: disputed 0 means no open critical or warning dispute', t => {
    let bad = 0
    let checked = 0
    for (let seed = 1; seed <= RUNS; seed++) {
        const { events } = randomSession(seed)
        // check after every verifier pass, as the CLI reads it
        for (let n = 1; n <= events.length; n++) {
            if (events[n - 1].kind !== 'verifier') continue
            const prefix = events.slice(0, n)
            const ledger = buildLedger(prefix)
            if (ledger.disputed !== 0) continue
            checked++

            // from the raw events: severity, last ruling, withdrawals
            const severity = new Map<string, Severity>()
            const last = new Map<string, string>()
            const withdrawn = new Set<string>()
            for (const ev of prefix) {
                if (ev.kind === 'persona') {
                    for (const f of ev.report.findings) {
                        severity.set(f.id, f.severity)
                    }
                    ev.report.withdrawn.forEach(id => withdrawn.add(id))
                } else if (ev.kind === 'verifier') {
                    for (const [id, r] of Object.entries(ev.report.rulings)) {
                        last.set(id, r.ruling)
                    }
                }
            }
            const status = new Map(
                ledger.findings.map(f => [f.id, f.status])
            )
            const stillDisputed = [...last].filter(([id, ruling]) => (
                ruling !== 'confirmed' &&
                severity.get(id) !== 'info' &&
                !withdrawn.has(id) &&
                status.get(id) !== 'unresolved'
            ))
            const nothingOpen = PERSONAS.every(
                ([name]) => ledger.open[name].length === 0
            )
            if (stillDisputed.length > 0 || !nothingOpen) {
                bad++
                if (bad === 1) t.fail(`seed ${seed} breaks the property`)
            }
        }
    }
    t.ok(checked > 0, `checked ${checked} passes with disputed: 0`)
    t.equal(bad, 0)
})
