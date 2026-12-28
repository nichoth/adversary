import { test } from '@substrate-system/tapzero'
import { CLAUDE_MODELS } from '../src/models.js'
import {
    codexEffortChoices,
    codexModelChoices,
    effortChoices,
    lazy,
    parseCodexCatalog,
    modelChoices,
    startModel
} from '../src/choices.js'

test('claude model choices are the model IDs, then Other', t => {
    const choices = modelChoices(CLAUDE_MODELS)
    t.deepEqual(choices.map(c => c.value), [
        'claude-fable-5-2',
        'claude-opus-5-6',
        'claude-opus-5-5',
        'claude-sonnet-5-6',
        'claude-sonnet-5-5',
        'claude-haiku-5-5',
        null
    ], 'values are the model IDs in order, Other (null) last')
})

test('the verifier starts on the first model not the reviewer\'s', t => {
    t.equal(startModel(CLAUDE_MODELS, 'claude-fable-5-2'),
        'claude-opus-5-6', 'skips the reviewer model when it is first')
    t.equal(startModel(CLAUDE_MODELS, 'claude-opus-5-5'),
        'claude-fable-5-2', 'first model when the reviewer used another')
    t.equal(startModel(CLAUDE_MODELS, 'custom-model'),
        'claude-fable-5-2', 'first model when the reviewer typed Other')
    t.equal(startModel(CLAUDE_MODELS), 'claude-fable-5-2',
        'first model with no reviewer to avoid')
})

test('effort choices start with default, which yields no effort', t => {
    for (const harness of ['claude', 'codex', 'pi'] as const) {
        const [first] = effortChoices(harness)
        t.equal(first.value, null, `${harness}: default yields no effort`)
    }
})

test('effort choices after default are the harness fixed set', t => {
    const after = (harness:'claude'|'codex'|'pi') => {
        return effortChoices(harness).slice(1).map(c => c.value)
    }
    t.deepEqual(after('claude'), ['low', 'medium', 'high', 'xhigh', 'max'],
        'claude')
    t.deepEqual(after('pi'),
        ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'pi')
    t.deepEqual(after('codex'),
        ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        'codex with unknown model levels')
})

/**
 * A codex catalog in the shape `codex debug models` prints, trimmed to
 * the keys `init` reads.
 */
function catalogJson ():string {
    const levels = (...efforts:string[]) => {
        return efforts.map(effort => ({ effort, description: effort }))
    }
    return JSON.stringify({
        models: [
            {
                slug: 'gpt-b',
                description: 'B model',
                default_reasoning_level: 'medium',
                supported_reasoning_levels: levels('low', 'medium', 'high'),
                visibility: 'list',
                priority: 2
            },
            {
                slug: 'gpt-hidden',
                description: 'hidden',
                default_reasoning_level: 'low',
                supported_reasoning_levels: levels('low'),
                visibility: 'hide',
                priority: 0
            },
            {
                slug: 'gpt-a',
                description: 'A model',
                default_reasoning_level: 'low',
                supported_reasoning_levels: levels(
                    'high', 'low', 'ultra', 'medium'
                ),
                visibility: 'list',
                priority: 1
            }
        ]
    })
}

test('codex model choices: listed models by priority, then Other', t => {
    const choices = codexModelChoices(parseCodexCatalog(catalogJson()))
    t.deepEqual(choices.map(c => c.value), ['gpt-a', 'gpt-b', null],
        'hidden dropped, priority order, slugs as values, Other last')
    t.deepEqual(choices.slice(0, 2).map(c => c.description),
        ['A model', 'B model'], 'each model carries its description')
})

test('a catalog with no listed models yields no model choices', t => {
    const hidden = JSON.stringify({
        models: [{ slug: 'gpt-x', visibility: 'hide', priority: 1 }]
    })
    for (const text of [
        hidden,
        JSON.stringify({ models: [] }),
        'not json',
        '',
        'null',
        JSON.stringify({ models: 'gpt-x' }),
        JSON.stringify([{ slug: 'gpt-x', visibility: 'list' }])
    ]) {
        t.deepEqual(codexModelChoices(parseCodexCatalog(text)), [],
            `no choices for ${JSON.stringify(text)}`)
    }
})

test('codex effort choices for a catalog model use its own levels', t => {
    const catalog = parseCodexCatalog(catalogJson())
    const choices = codexEffortChoices(catalog, 'gpt-a')
    t.deepEqual(choices.map(c => c.value),
        [null, 'high', 'low', 'ultra', 'medium'],
        'default, then supported_reasoning_levels in catalog order')
    t.ok(choices[0].name.includes('low'),
        'the default choice carries default_reasoning_level')
    t.ok(codexEffortChoices(catalog, 'gpt-b')[0].name.includes('medium'),
        'another model carries its own default level')
})

test('codex effort choices for an unknown model are the fixed set', t => {
    const fixed = [null, 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
    const catalog = parseCodexCatalog(catalogJson())
    t.deepEqual(codexEffortChoices(catalog, 'custom-model').map(c => c.value),
        fixed, 'a model missing from the catalog')
    t.deepEqual(codexEffortChoices([], 'gpt-a').map(c => c.value),
        fixed, 'an unreadable (empty) catalog')
})

test('codex effort choices drop catalog levels config would reject', t => {
    const catalog = parseCodexCatalog(JSON.stringify({
        models: [
            {
                slug: 'gpt-new',
                supported_reasoning_levels: [
                    { effort: 'none' },
                    { effort: 'high' },
                    { effort: 'minimal' },
                    { effort: 'low' }
                ],
                visibility: 'list',
                priority: 1
            },
            {
                slug: 'gpt-odd',
                supported_reasoning_levels: [{ effort: 'minimal' }],
                visibility: 'list',
                priority: 2
            }
        ]
    }))
    t.deepEqual(codexEffortChoices(catalog, 'gpt-new').map(c => c.value),
        [null, 'high', 'low'], 'only levels codex config accepts')
    t.deepEqual(codexEffortChoices(catalog, 'gpt-odd').map(c => c.value),
        [null, 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        'the fixed set when no catalog level is accepted')
})

test('a lazy value loads once, on first use, however often it is read', t => {
    let loads = 0
    const catalog = lazy(() => {
        loads++
        return parseCodexCatalog(catalogJson())
    })
    t.equal(loads, 0, 'nothing loads before the first read')
    const first = catalog()
    catalog()
    t.equal(catalog(), first, 'every read returns the first result')
    t.equal(loads, 1, 'three reads, one load')
})

test('a lazy value that loaded nothing is not loaded again', t => {
    let loads = 0
    const catalog = lazy(() => {
        loads++
        return parseCodexCatalog('not json')
    })
    t.deepEqual(catalog(), [], 'an unreadable catalog is empty')
    catalog()
    t.equal(loads, 1, 'the failed load is not retried')
})
