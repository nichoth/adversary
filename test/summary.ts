import { test } from '@substrate-system/tapzero'
import { validateConfig } from '../src/config.js'
import { buildLedger, type LedgerEvent } from '../src/ledger.js'
import { renderSummary } from '../src/summary.js'
import type {
    FindingFrontmatter,
    Severity,
    VerifierRuling,
} from '../src/types.js'

const BASE = {
    iteration: 1,
    budget: 1,
    re: null,
    scope: '.',
    mode: 'diff' as const,
}

function finding (id:string, severity:Severity):FindingFrontmatter {
    return { id, severity, title: `title ${id}`, file: 'src/a.ts', line: 1 }
}

/** The summary of a one-iteration session with one auditor report. */
function summaryOf (
    findings:FindingFrontmatter[],
    rulings:Record<string, VerifierRuling>
):string {
    const events:LedgerEvent[] = [
        {
            kind: 'persona',
            report: {
                ...BASE,
                persona: 'auditor',
                verdict: 'conditional',
                findings,
                defended: [],
                withdrawn: [],
            },
        },
        { kind: 'verifier', report: { ...BASE, rulings } },
    ]
    return renderSummary({
        ledger: buildLedger(events),
        events,
        sections: { filed: new Map(), persona: new Map(), verifier: new Map() },
        config: validateConfig({
            reviewer: { harness: 'claude', model: 'a' },
            verifier: { harness: 'claude', model: 'b' },
        }),
        scope: '.',
        ref: null,
        base: 'abc',
        mode: 'diff',
        input: 'inline',
        iterations: 1,
        outcome: 'converged',
        degraded: false,
    })
}

/** The `## Confirmed` section, split into one block per finding. */
function confirmedBlocks (summary:string):{ id:string, text:string }[] {
    const section = summary.split('\n## Confirmed')[1].split('\n## ')[0]
    return section.split('\n### ').slice(1).map(text => {
        return { id: text.split(':')[0], text }
    })
}

test('confirmed findings are listed by likelihood, then severity', t => {
    const summary = summaryOf([
        finding('AUD-01', 'critical'),
        finding('AUD-02', 'info'),
        finding('AUD-03', 'warning'),
        finding('AUD-04', 'warning'),
        finding('AUD-05', 'critical'),
        finding('AUD-06', 'warning'),
    ], {
        'AUD-01': { ruling: 'confirmed', likelihood: 'contrived' },
        'AUD-02': { ruling: 'confirmed', likelihood: 'likely' },
        'AUD-03': { ruling: 'confirmed', likelihood: 'rare' },
        'AUD-04': { ruling: 'confirmed', likelihood: 'likely' },
        'AUD-05': { ruling: 'confirmed', likelihood: 'rare' },
        'AUD-06': { ruling: 'confirmed', likelihood: 'likely' },
    })
    t.deepEqual(confirmedBlocks(summary).map(b => b.id), [
        'AUD-04', 'AUD-06', 'AUD-02',  // likely: warnings, then info
        'AUD-05', 'AUD-03',  // rare: critical, then warning
        'AUD-01',  // contrived
    ])
})

test('a confirmed finding shows its likelihood', t => {
    const summary = summaryOf([
        finding('AUD-01', 'warning'),
        finding('AUD-02', 'warning'),
    ], {
        'AUD-01': { ruling: 'confirmed', likelihood: 'contrived' },
        'AUD-02': { ruling: 'confirmed', likelihood: 'rare' },
    })
    const [first, second] = confirmedBlocks(summary)
    t.ok(first.text.includes('rare'), 'the rare finding')
    t.ok(second.text.includes('contrived'), 'the contrived finding')
})
