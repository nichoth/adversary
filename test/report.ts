import { test } from '@substrate-system/tapzero'
import { ReportError, verifierFrontmatter } from '../src/report.js'
import type { Bookkeeping } from '../src/types.js'

const KEYS:Bookkeeping = {
    iteration: 1,
    budget: 3,
    re: null,
    scope: '.',
    mode: 'diff',
}

function rulingsOf (rulings:Record<string, unknown>) {
    return verifierFrontmatter({ frontmatter: { rulings }, body: '' }, KEYS)
        .rulings
}

function rejects (rulings:Record<string, unknown>):boolean {
    try {
        rulingsOf(rulings)
        return false
    } catch (err) {
        return err instanceof ReportError
    }
}

test('a confirmed ruling keeps its likelihood', t => {
    const rulings = rulingsOf({
        'AUD-01': { ruling: 'confirmed', likelihood: 'likely' },
        'AUD-02': {
            ruling: 'confirmed',
            severity: 'info',
            likelihood: 'contrived',
        },
        'AUD-03': { ruling: 'refuted' },
    })
    t.deepEqual(rulings, {
        'AUD-01': { ruling: 'confirmed', likelihood: 'likely' },
        'AUD-02': {
            ruling: 'confirmed',
            severity: 'info',
            likelihood: 'contrived',
        },
        'AUD-03': { ruling: 'refuted' },
    })
})

test('a confirmed ruling without a likelihood is rejected', t => {
    t.ok(rejects({ 'AUD-01': { ruling: 'confirmed' } }), 'missing')
    t.ok(rejects({ 'AUD-01': { ruling: 'confirmed', likelihood: null } }),
        'null')
    t.ok(rejects({
        'AUD-01': { ruling: 'confirmed', likelihood: 'often' },
    }), 'not one of the three values')
})

test('a likelihood on a ruling that is not confirmed is rejected', t => {
    for (const ruling of ['refuted', 'unproven']) {
        t.ok(rejects({ 'AUD-01': { ruling, likelihood: 'rare' } }), ruling)
    }
})
