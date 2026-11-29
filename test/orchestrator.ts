import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from '@substrate-system/tapzero'
import { makeTempRepo, gitEnv } from './helpers/repo.js'
import { makeTempDir, removeTempDir } from './helpers/tmp.js'

const SKILL_SRC = path.resolve('src', 'skills', 'orchestrator')
const PERSONAS = ['auditor', 'adversary', 'pragmatist']

/**
 * Copy the skill folder alone into a temp dir, the way `npx skills add`
 * installs it, so a script that reaches outside the folder fails.
 */
function installSkill ():string {
    const dir = makeTempDir('adversary-skill-')
    const skillDir = path.join(dir, 'orchestrator')
    fs.cpSync(SKILL_SRC, skillDir, { recursive: true })
    return skillDir
}

function script (skillDir:string, name:string, args:string[]) {
    return spawnSync(
        process.execPath,
        [path.join(skillDir, 'scripts', name), ...args],
        { encoding: 'utf8', env: gitEnv() }
    )
}

function review (persona:string, verdict:string) {
    return {
        persona,
        verdict,
        summary: 'summary',
        findings: [{
            severity: 'warning',
            file: 'src/a.js',
            line: 1,
            title: 'Unchecked input',
            detail: 'detail',
            fix: null
        }]
    }
}

test('orchestrator skill: prompt files are installed', t => {
    const skillDir = installSkill()
    const prompts = path.join(skillDir, 'scripts', 'prompts')
    try {
        for (const name of [...PERSONAS, 'round1', 'round2']) {
            const file = path.join(prompts, name + '.txt')
            t.ok(fs.statSync(file).size > 0, name + ' prompt is not empty')
        }
    } finally {
        removeTempDir(path.dirname(skillDir))
    }
})

test('orchestrator skill: scripts run from an installed copy', async t => {
    const skillDir = installSkill()
    const work = makeTempDir('adversary-work-')
    const repo = makeTempRepo()
    const out = (name:string) => path.join(work, name)
    try {
        repo.write('src/a.js', 'export const a = 1\n')
        repo.git('add', '-A')
        repo.git('commit', '-q', '-m', 'add a')

        const full = script(skillDir, 'collect.mjs', [
            '--target', repo.dir,
            '--out', out('source.txt'),
            '--files-out', out('files.json')
        ])
        t.equal(full.status, 0, 'collect a directory exits 0')
        t.ok(fs.existsSync(out('source.txt')), 'source block written')
        const files = JSON.parse(fs.readFileSync(out('files.json'), 'utf8'))
        t.ok(files.length > 0, 'file list is not empty')

        repo.write('src/a.js', 'export const a = 2\n')
        const diff = script(skillDir, 'collect.mjs', [
            '--target', repo.dir,
            '--diff',
            '--out', out('diff.txt')
        ])
        t.equal(diff.status, 0, 'bare --diff (against HEAD) exits 0')
        t.ok(fs.existsSync(out('diff.txt')), 'diff block written')

        repo.write('src/new.js', 'export const b = 1\n')
        const withNew = script(skillDir, 'collect.mjs', [
            '--target', repo.dir,
            '--diff',
            '--out', out('diff-new.txt'),
            '--files-out', out('diff-files.json')
        ])
        t.equal(withNew.status, 0, 'diff with an untracked file exits 0')
        const diffFiles:string[] = JSON.parse(
            fs.readFileSync(out('diff-files.json'), 'utf8')
        )
        t.deepEqual(diffFiles.sort(), ['src/a.js', 'src/new.js'],
            'untracked file is in the diff file list')
        t.ok(fs.readFileSync(out('diff-new.txt'), 'utf8').length >
            fs.readFileSync(out('diff.txt'), 'utf8').length,
        'untracked file adds to the diff block')

        fs.rmSync(path.join(repo.dir, 'src', 'new.js'))
        repo.git('checkout', '--', 'src/a.js')
        repo.write('src/only.js', 'export const c = 1\n')
        const onlyNew = script(skillDir, 'collect.mjs', [
            '--target', repo.dir,
            '--diff',
            '--out', out('diff-only.txt')
        ])
        t.equal(onlyNew.status, 0,
            'diff whose only change is an untracked file exits 0')

        const round1 = PERSONAS.map((p, i) => {
            const file = out(`round1-${p}.json`)
            const verdict = i === 0 ? 'conditional' : 'approve'
            fs.writeFileSync(file, JSON.stringify(review(p, verdict)))
            return file
        })
        const combined = script(skillDir, 'combine.mjs', [
            '--round1', ...round1, '--out', out('round1.json')
        ])
        t.equal(combined.status, 0, 'combine exits 0')

        const synth = script(skillDir, 'synthesize.mjs', [
            '--round1', out('round1.json'),
            '--out', out('report.md'),
            '--json-out', out('report.json'),
            '--html-out', out('report.html')
        ])
        t.equal(synth.status, 0, 'synthesize exits 0')
        for (const f of ['report.md', 'report.json', 'report.html']) {
            t.ok(fs.existsSync(out(f)), f + ' written')
        }
        const report = JSON.parse(
            fs.readFileSync(out('report.json'), 'utf8')
        )
        t.ok(Array.isArray(report.findings) && report.findings.length > 0,
            'report has findings')
    } finally {
        repo.cleanup()
        removeTempDir(work)
        removeTempDir(path.dirname(skillDir))
    }
})
