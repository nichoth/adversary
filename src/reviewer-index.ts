import { renderReport } from './report.js'
import type {
    Bookkeeping,
    PersonaName,
    PersonaReportFrontmatter,
} from './types.js'

/** One persona's result in an iteration: its report, or its error. */
export type PersonaResult =
    | { persona:PersonaName, report:PersonaReportFrontmatter }
    | { persona:PersonaName, error:string }

/**
 * `reviewer_NN/README.md`, generated with no model: a table of each
 * persona's verdict and counts, each failed persona with its error, and
 * links to the reports (relative to the reviewer directory).
 */
export function renderReviewerIndex (
    keys:Bookkeeping,
    results:PersonaResult[]
):string {
    const rows = [
        '| Persona | Verdict | Filed | Defended | Withdrawn | Report |',
        '| --- | --- | --- | --- | --- | --- |',
    ]
    const failed:string[] = []
    for (const r of results) {
        if ('error' in r) {
            rows.push(`| ${r.persona} | failed | | | | |`)
            failed.push(`- ${r.persona}: ${oneLine(r.error)}`)
            continue
        }
        const file = `${r.persona}.md`
        rows.push('| ' + [
            r.persona,
            r.report.verdict,
            r.report.findings.length,
            r.report.defended.length,
            r.report.withdrawn.length,
            `[${file}](${file})`,
        ].join(' | ') + ' |')
    }

    const body = [
        `# Reviewers, iteration ${keys.iteration}`,
        '',
        ...rows,
    ]
    if (failed.length) body.push('', '## Failed', '', ...failed)
    return renderReport(keys, body.join('\n'))
}

/** Text on one line, for a heading or a list item. */
export function oneLine (text:string):string {
    return text.replace(/\s+/g, ' ').trim()
}

/** Text that is safe inside one markdown table cell. */
export function cell (text:string):string {
    return oneLine(text).replace(/\|/g, '\\|')
}
