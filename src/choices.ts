import type { Harness } from './config.js'
import { EFFORTS } from './models.js'

/**
 * Pure builders for the `adversary init` choice lists. Prompting lives
 * in `init.ts`; these only decide what the lists contain.
 */

/**
 * A `select` choice. A `null` value is the "Other" model entry, or the
 * "default" effort entry (write no `effort` key).
 */
export interface Choice {
    value:string|null;
    name:string;
    description?:string;
}

/**
 * Model choices: each model, labelled with the exact value written to
 * the config, then "Other" (value `null`), which opens free text.
 */
export function modelChoices (models:readonly string[]):Choice[] {
    return [
        ...models.map(value => ({ value, name: value })),
        { value: null, name: 'Other' }
    ]
}

/**
 * Where the model list's cursor starts: the first model that is not
 * `avoid` (the reviewer's model, when the verifier shares its harness).
 */
export function startModel (
    models:readonly string[],
    avoid?:string
):string|undefined {
    return models.find(model => model !== avoid)
}

/**
 * Effort choices: "default" (value `null`, write no `effort` key)
 * first, then `levels` (the model's own levels, when known) or else the
 * harness's fixed set. `defaultLevel`, when known, is shown on the
 * default choice, e.g. "default (low)".
 */
export function effortChoices (
    harness:Harness,
    levels?:readonly string[],
    defaultLevel?:string
):Choice[] {
    return [
        {
            value: null,
            name: defaultLevel ? `default (${defaultLevel})` : 'default'
        },
        ...(levels ?? EFFORTS[harness]).map(value => ({ value, name: value }))
    ]
}

/**
 * One listed model from the codex catalog (`codex debug models`).
 */
export interface CodexModel {
    slug:string;
    description?:string;
    priority:number;
    defaultLevel?:string;
    levels:string[];
}

/**
 * Parse `codex debug models` output into its listed models
 * (`visibility: "list"`), ordered by `priority`. Output that is not a
 * catalog yields an empty list, which makes `init` fall back.
 */
export function parseCodexCatalog (text:string):CodexModel[] {
    let data:unknown
    try {
        data = JSON.parse(text)
    } catch {
        return []
    }
    const models = (data as { models?:unknown } | null)?.models
    if (!Array.isArray(models)) return []
    return models.flatMap((raw:unknown):CodexModel[] => {
        if (!isObject(raw)) return []
        const { slug, visibility, priority } = raw
        if (typeof slug !== 'string' || slug === '') return []
        if (visibility !== 'list') return []
        const levels = Array.isArray(raw.supported_reasoning_levels) ?
            raw.supported_reasoning_levels.flatMap((level:unknown) => {
                return isObject(level) && typeof level.effort === 'string' ?
                    [level.effort] :
                    []
            }) :
            []
        return [{
            slug,
            priority: typeof priority === 'number' ? priority : Infinity,
            levels,
            ...(typeof raw.description === 'string' ?
                { description: raw.description } :
                {}),
            ...(typeof raw.default_reasoning_level === 'string' ?
                { defaultLevel: raw.default_reasoning_level } :
                {})
        }]
    }).sort((a, b) => a.priority - b.priority)
}

/**
 * Codex model choices: each catalog model (value = slug, with its
 * description), then "Other". An empty catalog yields no choices.
 */
export function codexModelChoices (catalog:readonly CodexModel[]):Choice[] {
    if (catalog.length === 0) return []
    return [
        ...catalog.map(model => ({
            value: model.slug,
            name: model.slug,
            ...(model.description ? { description: model.description } : {})
        })),
        { value: null, name: 'Other' }
    ]
}

/**
 * Effort choices for a codex model: its catalog levels and default
 * level, or codex's fixed set when the model is not in the catalog
 * ("Other", or an unreadable catalog). Catalog levels outside the fixed
 * set are dropped, since config validation would reject them; when none
 * are left, the fixed set is used.
 */
export function codexEffortChoices (
    catalog:readonly CodexModel[],
    slug:string
):Choice[] {
    const model = catalog.find(m => m.slug === slug)
    const levels = (model?.levels ?? []).filter(level => {
        return EFFORTS.codex.includes(level)
    })
    return effortChoices(
        'codex',
        levels.length ? levels : undefined,
        model?.defaultLevel
    )
}

/**
 * A value computed by `load` on the first read and reused after, even
 * when it is empty. `init` reads the codex catalog this way so every
 * codex role shares one `codex debug models` run (and one warning).
 */
export function lazy<T> (load:() => T):() => T {
    let loaded = false
    let value:T
    return () => {
        if (!loaded) {
            value = load()
            loaded = true
        }
        return value
    }
}

function isObject (value:unknown):value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}
